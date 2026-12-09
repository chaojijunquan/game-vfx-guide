#!/usr/bin/env python3
"""vfx_probe.py —— 3D 游戏特效录屏取证工具（配合 game-vfx-eval）

把一段录屏（mp4 / webm / mov / gif）或一个帧图目录逐帧流式分析（不把全部帧留在内存里），查光污染、频闪与过曝：

  1. timeline.csv   每帧：平均亮度、亮度 p95、高亮屏占比、过曝占比、10° 视场内亮 / 暗跳变面积、跳变方向、1 秒滑窗闪光数
  2. summary.json   峰值指标、判定（verdicts）、阈值、可选的浏览器探针统计（p50 / p95 / 峰值）
  3. events.md      候选事件：亮暗跳变、全屏闪白帧、光污染段、判定表
  4. sheet_*.png    峰值帧附近的逐帧拼图（带帧号与时间；第二遍只解码拼图需要的帧）

判定（写进 summary.json 的 verdicts）：
  VFX_LIGHT_POLLUTION  P0  高亮屏占比峰值 > 10%
  FLASH_RATE_EXCEEDED  P0  任意 1 秒（闭区间）内闪光 > 3 次（近似 WCAG 2.3.1「一般闪光」）
  FULLSCREEN_FLASH     P0  某帧整屏高亮占比 >= 80%，且 100ms 内平均相对亮度陡升 >= 0.3（慢慢变白不算）
  HIGH_EXPOSURE        P1  过曝像素占比的逐帧 p95 > 35%

口径（与 game-playtest-guide/tools/playtest_eval/video_probe.py 的异同）：
  - 亮度：Rec.601 整数查表（第 44 行起），过曝 = 亮度 > 240（第 482 行），与 playtest 一致。
  - 高亮像素满足任一条：① Rec.601 亮度 >= 200；② HSV 明度 max(RGB) >= 240（自定：加色混合的辉光核心
    至少有一个通道接近打满，与过曝阈值 240 同档；冰蓝 (120,160,255)、浅蓝 (150,190,255)、桃色 (255,180,120)
    这类中等饱和度的亮色 Rec.601 亮度只有 159–196，靠这条补上）；③ max(RGB) >= 200 且饱和度 > 0.65
    （饱和度判据照搬 playtest 第 493 行 (mx-mn)*20 > mx*13；明度下限 playtest 用 128 统计「彩色特效」，
    这里取 200 统计「高亮」，自定）。中灰 (128,128,128)、暗红 (180,30,30) 三条都不满足。
  - 块平均：先把相对亮度按块平均（块边长 = 10° 窗口短边 / 8，自定）再判闪光，抑制编码噪声这类
    空间上不连贯的逐像素抖动（±10 码值噪声在 200 附近单像素能跨 0.13，但不是闪光）。
  - 闪光：在 WCAG 线性相对亮度（0..1）上逐块做「从上一个极值开始累计 + 滞回」：
    相对上一个极值反向变化 >= 0.10 且较暗一侧 < 0.80，才确认一次跳变（WCAG 2.3.1 定义）。
    所以正弦、三角波、「1 帧升 6 帧衰」的锯齿这类每帧变化 < 0.10 的频闪也能抓到。
  - 「同时」带容差：最近约 50ms（k = round(fps × 0.05)，60fps 为 3 帧、30fps 为 2 帧）内确认过同方向跳变、
    且之后没有反向的像素一起计入面积。软边辉光各像素幅度不同、确认帧前后错开，靠这条才能凑够面积（自定）。
  - 面积：W3C Understanding 2.3.1 以 1024×768 屏上 341×256 像素为 10° 视场，闪光面积阈值是它的 25%
    （约整屏 2.78%）。本脚本按【面积等比】缩放窗口：窗口面积恒为原始整帧面积的 341×256 / 1024×768
    ≈ 11.1%，形状保持 4:3，所以任何宽高比下阈值都是整屏面积的 2.78%（比按画宽缩放保守：16:9 下按画宽
    会放宽到约 3.7%）。窗口按【原始整帧】尺寸换算，--roi 只裁剪分析区域、不缩小窗口；窗口比 ROI 大时，
    ROI 外按无闪光计，分母仍是整个窗口面积。
  - ROI 只做排除：高亮屏占比、过曝占比、全屏闪白的分母一律是原始整屏面积，ROI 外按「不亮」计，
    所以加不加 ROI，同一处特效的屏占比与频闪结论一致。在每帧的跳变掩码上滑动取窗口内占比最大值，>= 25% 才算一次帧级跳变。
  - 计数：每个 10° 窗口位置各自判帧级跳变（同向连续合并为一次）、各自计数，取所有位置的最大值；
    不同位置的亮 / 暗变化不互相配对（物体瞬移不算闪光）。一对相反跳变 = 1 次闪光，
    任意 1 秒内闪光数 = 该位置窗口内跳变数 // 2。playtest 每次跳变记 1 次；
    本脚本按「一对」计，更贴近 WCAG 的「a pair of opposing changes」，阈值 3 次 / 秒与 WCAG 原文对齐。
  - 1 秒滑窗用闭区间（两次跳变相差恰好 1 秒也算同窗），与 xianxia_array_hitfeel_budget.py 第 183 行同源。

用法：
  python vfx_probe.py rec.mp4                          # 全片扫描，输出到 rec_vfxprobe/
  python vfx_probe.py frames_dir/ --fps 60             # 帧图目录（png / jpg 按文件名排序）
  python vfx_probe.py rec.mp4 --roi 0,120,1280,600     # 只看画面某块区域（x,y,w,h，原始像素；部分越界会警告并裁剪）
  python vfx_probe.py rec.mp4 --around 3.2 --span 24   # 额外输出 3.2s 附近 24 帧的拼图
  python vfx_probe.py rec.mp4 --stats probe.json       # 附带浏览器探针每帧数据，只做统计不分档
  python vfx_probe.py --self-test                      # 内存合成帧序列自测，不需要 ffmpeg 和外部文件

--stats JSON：每帧一个对象的列表，或 {"frames": [...]}。识别的字段（缺哪个跳过哪个）：
  draw_calls（renderer.info.render.calls）· triangles（renderer.info.render.triangles）·
  frame_ms（帧耗时）· particles（在场粒子数）；其余数值字段也一并统计（时间戳、序号除外）。分档判定是 game-vfx-budget 的事。

依赖：numpy、Pillow；读视频需要 imageio + imageio-ffmpeg（pip install imageio imageio-ffmpeg）。
退出码：0 无 P0；1 有 P0（或自测 FAIL）；2 读取失败 / 参数错误 / 缺依赖。
结论只是「候选」：亮天空、白色 UI 也会被算进高亮占比，用 --roi 排除或在暗场景下录制，最终以拼图人工核对为准。
"""
from __future__ import annotations

import sys

try:
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont
except ImportError as _exc:  # 缺依赖退出 2，不和「有 P0」的退出 1 撞码
    try:
        sys.stderr.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except (AttributeError, ValueError):
        pass
    print(f"缺少依赖 {getattr(_exc, 'name', None) or _exc}：pip install numpy pillow"
          "（读视频另需 imageio imageio-ffmpeg）", file=sys.stderr)
    raise SystemExit(2)

import argparse
import csv
import json
import math
from collections import deque
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator

# ---------------------------------------------------------------------------
# 红线常量 —— 与 game-vfx-budget/scripts/vfx_budget_check.py 的 RED_LINES 同源，
# 两者都出自 game-dev-guide/skills/game-action-xianxia/scripts/xianxia_array_hitfeel_budget.py 的 DEFAULT_LIMITS。
# 技能目录自包含，不跨技能 import，所以这里各存一份；改动时两处同步。
# ---------------------------------------------------------------------------
RED_LINES = {
    "max_vfx_screen_coverage_pct": 10.0,  # xianxia max_vfx_screen_coverage_pct：高亮 VFX 屏占比 <= 10%
    "max_flashes_per_sec": 3,             # xianxia max_flashes_per_sec：1 秒滑窗闪光 <= 3 次（WCAG 2.3.1）
    "fullscreen_flash_forbidden": True,   # xianxia 文档「严禁全屏白闪」
}

# ---------------------------------------------------------------------------
# 取证阈值（每项写明出处）
# ---------------------------------------------------------------------------
PROBE_DEFAULTS = {
    # 高亮像素：Rec.601 亮度 >= 200（约 78%）。自定：特效高光核心一般 >= 200，中灰场景（<= 180）不计入。
    "bright_luma": 200,
    # 亮色高亮：HSV 明度 max(RGB) >= 240（自定：辉光核心通道接近打满，与过曝阈值同档）
    "bright_value_min": 240,
    # 饱和高亮：max(RGB) >= 200 且饱和度 > 0.65。饱和度阈值出自 playtest video_probe.py 第 493 行，明度下限自定。
    "bright_sat_value_min": 200,
    "bright_sat_min": 0.65,
    # 过曝像素：Rec.601 亮度 > 240，出处 video_probe.py 第 482 行与 video-eval.yaml overexposed_luma_threshold。
    "overexposed_luma": 240,
    # 过曝面积 p95 上限 35%，出处 game-playtest-guide/configs/video-eval.yaml safety_redlines.overexposed_area_p95_max。
    "overexposed_area_p95_max": 0.35,
    # 闪光：相对上一个极值的反向变化 >= 0.10（WCAG 2.3.1「相对亮度变化 >= 最大值的 10%」）
    "flash_delta_rel_lum": 0.10,
    # 且较暗一侧 < 0.80（WCAG「较暗状态低于 0.80」）
    "flash_dark_rel_lum_max": 0.80,
    # 10° 视场窗口：1024×768 屏上 341×256（W3C Understanding 2.3.1），按原始整帧面积等比缩放、保持 4:3
    "field_ref_w": 1024, "field_w": 341, "field_h": 256,
    # 窗口内同向跳变像素 >= 25% 才算一次帧级跳变（WCAG：10° 视场的 25%，1024×768 时约整屏 2.78%）
    "flash_area_min": 0.25,
    # 「同时」容差：最近 50ms 内确认过同方向跳变的像素一起计入面积（自定）
    "flash_simultaneity_s": 0.05,
    # 块平均：块边长 = 10° 窗口短边 / 8（自定），先平均再做滞回，抑制空间上不连贯的编码噪声
    "flash_block_div": 8,
    # 全屏闪白：整屏高亮占比 >= 80%（自定：留 20% 给 HUD / 暗角 / 角色剪影）
    "fullscreen_bright_ratio": 0.80,
    # 且 100ms 内平均相对亮度陡升 >= 0.30（自定：区分陡变闪白与慢慢变白的转场）
    "fullscreen_steep_window_s": 0.10,
    "fullscreen_steep_rise": 0.30,
}
FLASH_WINDOW_S = 1.0  # WCAG「任意 1 秒」，闭区间

VERDICT_SEVERITY = {
    "VFX_LIGHT_POLLUTION": "P0",
    "FLASH_RATE_EXCEEDED": "P0",
    "FULLSCREEN_FLASH": "P0",
    "HIGH_EXPOSURE": "P1",
}

IMG_EXTS = {".png", ".jpg", ".jpeg", ".bmp", ".webp"}
STATS_FIELDS = ("draw_calls", "triangles", "frame_ms", "particles")
STATS_SKIP = {"t", "t_ms", "t_s", "time", "timestamp", "frame", "index"}  # 时间戳 / 序号不做统计

# sRGB 8 位 → 线性亮度查找表（IEC 61966-2-1），WCAG 相对亮度用 Rec.709 系数
_C = np.arange(256, dtype=np.float64) / 255.0
_SRGB_TO_LINEAR = np.where(_C <= 0.04045, _C / 12.92, ((_C + 0.055) / 1.055) ** 2.4).astype(np.float32)
_W709 = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
# Rec.601 整数亮度查找表，与 playtest video_probe.py 第 44–46 行逐值一致
_R601 = np.array([int(round(0.299 * i)) for i in range(256)], dtype=np.int16)
_G601 = np.array([int(round(0.587 * i)) for i in range(256)], dtype=np.int16)
_B601 = np.array([int(round(0.114 * i)) for i in range(256)], dtype=np.int16)

FrameFactory = Callable[[], Iterator[np.ndarray]]


def _first_line(exc: BaseException) -> str:
    """imageio / ffmpeg 的异常信息常带整段日志，只取首行。"""
    text = str(exc).strip()
    return text.splitlines()[0] if text else type(exc).__name__


class ProbeError(ValueError):
    """输入无法读取或参数非法。"""


# ---------------------------------------------------------------------------
# 读取（流式）
# ---------------------------------------------------------------------------
def parse_roi(text: str | None) -> tuple[int, int, int, int] | None:
    if not text:
        return None
    try:
        x, y, w, h = (int(v) for v in text.split(","))
    except ValueError as exc:
        raise ProbeError(f"--roi 格式应为 x,y,w,h，收到 {text!r}") from exc
    if w <= 0 or h <= 0 or x < 0 or y < 0:
        raise ProbeError(f"--roi 宽高须为正、起点不能为负：{text!r}")
    return x, y, w, h


class FramePrep:
    """裁 ROI（原始像素坐标）→ 等比缩到 max_w 宽 → RGB uint8。ROI 部分越界时只警告一次。"""

    def __init__(self, roi: tuple[int, int, int, int] | None, max_w: int, warn: Callable[[str], None]):
        self.roi, self.max_w, self.warn, self._warned = roi, max_w, warn, False
        self.orig_size: tuple[int, int] | None = None   # 原始整帧 (w, h)，10° 窗口按它换算
        self.scale = 1.0                                 # 分析像素 / 原始像素

    def __call__(self, rgb: Any) -> np.ndarray:
        arr = np.asarray(rgb)
        if arr.ndim == 2:
            arr = np.stack([arr] * 3, axis=-1)
        arr = arr[..., :3]
        if self.orig_size is None:
            self.orig_size = (arr.shape[1], arr.shape[0])
        if self.roi:
            x, y, w, h = self.roi
            fh, fw = arr.shape[:2]
            if x >= fw or y >= fh:
                raise ProbeError(f"--roi {self.roi} 完全超出画面 {fw}×{fh}")
            if (x + w > fw or y + h > fh) and not self._warned:
                self.warn(f"--roi {self.roi} 部分超出画面 {fw}×{fh}，已裁剪为 "
                          f"{x},{y},{min(w, fw - x)},{min(h, fh - y)}")
                self._warned = True
            arr = arr[y:y + h, x:x + w]
        if arr.dtype != np.uint8:
            arr = np.clip(arr, 0, 255).astype(np.uint8)
        h0, w0 = arr.shape[:2]
        if self.max_w and w0 > self.max_w:
            nh = max(1, round(h0 * self.max_w / w0))
            arr = np.asarray(Image.fromarray(arr).resize((self.max_w, nh), Image.BILINEAR))
            self.scale = self.max_w / w0
        return np.ascontiguousarray(arr)


def open_source(path: Path, fps: float | None, prep: FramePrep) -> tuple[FrameFactory, float]:
    """返回 (可重复调用的逐帧迭代器工厂, fps)。每次调用工厂都重新从头流式读。"""
    if path.is_dir():
        files = sorted(p for p in path.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXTS)
        if not files:
            raise ProbeError(f"目录里没有帧图（{sorted(IMG_EXTS)}）：{path}")

        def gen_dir() -> Iterator[np.ndarray]:
            for p in files:
                with Image.open(p) as im:
                    yield prep(im.convert("RGB"))
        return gen_dir, fps or 60.0
    if not path.is_file():
        raise ProbeError(f"找不到输入：{path}")
    if path.suffix.lower() == ".gif":
        durations = []
        with Image.open(path) as im:
            i = 0
            while True:
                try:
                    im.seek(i)
                except EOFError:
                    break
                durations.append(im.info.get("duration", 16) or 16)
                i += 1

        def gen_gif() -> Iterator[np.ndarray]:
            with Image.open(path) as im:
                for k in range(len(durations)):
                    im.seek(k)
                    yield prep(im.convert("RGB"))
        return gen_gif, fps or 1000.0 / float(np.median(durations))
    try:
        import imageio.v3 as iio  # type: ignore
    except ImportError as exc:
        raise ProbeError("读视频需要 imageio + imageio-ffmpeg：pip install imageio imageio-ffmpeg") from exc
    try:
        meta = iio.immeta(path)
    except Exception as exc:  # imageio 后端异常类型不统一
        raise ProbeError(f"视频读取失败：{_first_line(exc)}") from exc

    def gen_video() -> Iterator[np.ndarray]:
        try:
            for fr in iio.imiter(path):
                yield prep(fr)
        except ProbeError:
            raise
        except Exception as exc:
            raise ProbeError(f"视频解码失败：{_first_line(exc)}") from exc
    return gen_video, fps or float(meta.get("fps", 60.0) or 60.0)


# ---------------------------------------------------------------------------
# 逐帧分析
# ---------------------------------------------------------------------------
def luma601(rgb: np.ndarray) -> np.ndarray:
    """Rec.601 整数亮度（0..255），与 playtest video_probe.py 查表一致。"""
    y = _R601[rgb[..., 0]] + _G601[rgb[..., 1]] + _B601[rgb[..., 2]]
    return np.minimum(y, 255)


def rel_luminance(rgb: np.ndarray) -> np.ndarray:
    """WCAG 相对亮度（线性，0..1），用于闪光口径。"""
    return _SRGB_TO_LINEAR[rgb] @ _W709


def field_window_f(w: int, h: int, c: dict[str, Any]) -> tuple[float, float]:
    """10° 视场窗口（浮点）：面积 = 整帧面积 × 341×256 / 1024×768，形状保持 341:256。"""
    ref_h = c["field_ref_w"] * 3 / 4                      # 参考屏 1024×768
    area = w * h * (c["field_w"] * c["field_h"]) / (c["field_ref_w"] * ref_h)
    ratio = c["field_w"] / c["field_h"]
    return math.sqrt(area * ratio), math.sqrt(area / ratio)


def field_window(w: int, h: int, c: dict[str, Any], scale: float = 1.0) -> tuple[int, int]:
    """按 w×h 原始整帧换算窗口，再乘 scale 换到分析像素。窗口可以大于分析区域（ROI 时）。"""
    fw, fh = field_window_f(w, h, c)
    return max(1, round(fw * scale)), max(1, round(fh * scale))


def window_sums(mask: np.ndarray, ww: int, wh: int) -> np.ndarray:
    """所有 ww×wh 窗口位置（步长 1）内 True 的个数，返回二维数组。
    窗口比 mask 大时按 mask 尺寸裁剪（mask 外按 0 计），只有一个位置。"""
    ew, eh = min(ww, mask.shape[1]), min(wh, mask.shape[0])
    ii = np.zeros((mask.shape[0] + 1, mask.shape[1] + 1), dtype=np.int32)
    ii[1:, 1:] = mask.astype(np.int32).cumsum(0).cumsum(1)
    return ii[eh:, ew:] - ii[:-eh, ew:] - ii[eh:, :-ew] + ii[:-eh, :-ew]


class Analyzer:
    """流式逐帧分析器：feed(frame) 逐帧喂入，finish() 返回结果。不留帧，只留块级滞回状态。

    闪光链路：相对亮度 → 块平均（块边长 ≈ 10° 窗口短边 / 8，抑制编码噪声这类空间上不连贯的抖动）
    → 逐块「从上一个极值累计 + 滞回」确认跳变 → 最近 k 帧内同向且未反向的块计入面积（「同时」容差）
    → 每个 10° 窗口位置各自判帧级跳变、各自计数（不同位置的亮 / 暗变化不互相配对）→ 取各位置最大值。
    """

    def __init__(self, fps: float, cfg: dict[str, Any] | None = None, geometry: Any = None):
        self.fps = fps
        self.c = dict(PROBE_DEFAULTS, **(cfg or {}))
        self.geometry = geometry   # 带 orig_size / scale 的 FramePrep；None 时按分析帧本身算窗口
        self.sim_k = max(1, int(round(fps * self.c["flash_simultaneity_s"])))
        self.win_frames = fps * FLASH_WINDOW_S          # 闭区间：相差 <= 1 秒算同窗
        self.rows: list[dict[str, Any]] = []
        self.shape: tuple[int, int] | None = None
        self.win_px: tuple[int, int] = (1, 1)
        self.transitions: list[tuple[int, int]] = []    # 全局显示用：(帧号, 方向)
        self.peak_flashes, self.peak_flash_frame = 0, None
        self.max_pos_transitions = 0
        k = max(1, int(round(fps * self.c["fullscreen_steep_window_s"])))
        self.recent_mean_y: deque[float] = deque(maxlen=k)

    # -- 几何 ---------------------------------------------------------------
    def _reset_state(self, y: np.ndarray) -> None:
        self.shape = y.shape
        g = self.geometry
        if g is not None and getattr(g, "orig_size", None):
            sc = getattr(g, "scale", 1.0)
            self.win_px = field_window(g.orig_size[0], g.orig_size[1], self.c, sc)
            # 分析区域（ROI 裁剪后）占原始整帧的面积比：屏占比一律以原始整屏为分母，ROI 外按「不亮」计
            self.area_factor = min(1.0, (y.shape[0] * y.shape[1] / (sc * sc)) / (g.orig_size[0] * g.orig_size[1]))
        else:
            self.win_px = field_window(y.shape[1], y.shape[0], self.c)
            self.area_factor = 1.0
        ww, wh = self.win_px
        self.block = max(1, min(round(min(ww, wh) / self.c["flash_block_div"]), y.shape[0], y.shape[1]))
        self.win_blocks = (max(1, round(ww / self.block)), max(1, round(wh / self.block)))
        yb = self._pool(y)
        self.trend = np.zeros(yb.shape, dtype=np.int8)   # 0 未定 / +1 上升段 / -1 下降段
        self.ext = yb.copy()                              # 当前段的极值（上升段取最大、下降段取最小）
        self.mn = yb.copy()                               # 未定段的历史最小
        self.mx = yb.copy()                               # 未定段的历史最大
        self.flip = np.full(yb.shape, -10 ** 9, dtype=np.int64)  # 最近一次确认跳变的帧号
        n_pos = window_sums(np.zeros(yb.shape, bool), *self.win_blocks).size
        self.pos_last_dir = np.zeros(n_pos, dtype=np.int8)
        self.pos_trans: dict[int, deque[int]] = {}
        self.pos_total = np.zeros(n_pos, dtype=np.int64)

    def _pool(self, y: np.ndarray) -> np.ndarray:
        b = self.block
        hb, wb = y.shape[0] // b, y.shape[1] // b
        return y[:hb * b, :wb * b].reshape(hb, b, wb, b).mean(axis=(1, 3))

    def _hysteresis(self, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """从上一个极值开始累计：反向变化 >= delta 且较暗一侧 < dark 时确认一次跳变。"""
        d, dark = self.c["flash_delta_rel_lum"], self.c["flash_dark_rel_lum_max"]
        t0, tp, tn = self.trend == 0, self.trend == 1, self.trend == -1
        np.minimum(self.mn, y, out=self.mn, where=t0)
        np.maximum(self.mx, y, out=self.mx, where=t0)
        np.maximum(self.ext, y, out=self.ext, where=tp)
        np.minimum(self.ext, y, out=self.ext, where=tn)
        up = (t0 & (y - self.mn >= d) & (self.mn < dark)) | (tn & (y - self.ext >= d) & (self.ext < dark))
        down = ((t0 & (self.mx - y >= d)) | (tp & (self.ext - y >= d))) & (y < dark) & ~up
        self.trend[up] = 1
        self.trend[down] = -1
        moved = up | down
        self.ext[moved] = y[moved]
        return up, down

    # -- 逐帧 ---------------------------------------------------------------
    def _flash_step(self, i: int, y: np.ndarray) -> tuple[float, float, int, int]:
        """返回 (各位置最大亮跳面积, 最大暗跳面积, 本帧全局跳变方向, 本帧 1 秒滑窗最大闪光数)。"""
        if self.shape is None or self.shape != y.shape:
            self._reset_state(y)
            return 0.0, 0.0, 0, 0
        yb = self._pool(y)
        up, down = self._hysteresis(yb)
        self.flip[up | down] = i
        recent = (i - self.flip) < self.sim_k            # 「同时」容差：最近 k 帧内确认的跳变
        up_now = recent & (self.trend == 1)              # 之后反向了的块不再计入
        down_now = recent & (self.trend == -1)
        wwb, whb = self.win_blocks
        denom = float(wwb * whb)
        rise = window_sums(up_now, wwb, whb).ravel() / denom if up_now.any() else np.zeros(self.pos_last_dir.size)
        fall = window_sums(down_now, wwb, whb).ravel() / denom if down_now.any() else np.zeros(self.pos_last_dir.size)
        thr = self.c["flash_area_min"]
        dirs = np.where((rise >= thr) & (rise >= fall), 1, np.where(fall >= thr, -1, 0)).astype(np.int8)
        new = (dirs != 0) & (dirs != self.pos_last_dir)  # 同向连续（中间可夹静止帧）合并为一次跳变
        self.pos_last_dir[new] = dirs[new]
        g_dir = 0
        if new.any():
            g_dir = 1 if int(dirs[new].sum()) >= 0 else -1
            self.transitions.append((i, g_dir))
            self.pos_total[new] += 1
            for pos in np.flatnonzero(new):
                self.pos_trans.setdefault(int(pos), deque()).append(i)
        best = 0
        for pos in list(self.pos_trans):
            dq = self.pos_trans[pos]
            while dq and i - dq[0] > self.win_frames + 1e-9:
                dq.popleft()
            if not dq:
                del self.pos_trans[pos]
                continue
            best = max(best, len(dq) // 2)               # 一对相反跳变 = 1 次闪光
        if best > self.peak_flashes:
            self.peak_flashes, self.peak_flash_frame = best, i
        return float(rise.max()), float(fall.max()), g_dir, best

    def feed(self, fr: np.ndarray) -> None:
        c = self.c
        i = len(self.rows)
        lum = luma601(fr)
        y = rel_luminance(fr)
        rise, fall, g_dir, flashes = self._flash_step(i, y)
        af = self.area_factor

        mx = fr.max(axis=-1).astype(np.int32)
        mn = fr.min(axis=-1).astype(np.int32)
        sat_num = int(round(c["bright_sat_min"] * 20))  # 0.65 → (mx-mn)*20 > mx*13
        bright_mask = ((lum >= c["bright_luma"]) | (mx >= c["bright_value_min"])
                       | ((mx >= c["bright_sat_value_min"]) & ((mx - mn) * 20 > mx * sat_num)))
        bright = float(bright_mask.mean()) * af
        mean_y = float(y.mean())
        steep = (mean_y - min(self.recent_mean_y)) if self.recent_mean_y else 0.0
        self.recent_mean_y.append(mean_y)
        hist = np.bincount(lum.ravel(), minlength=256)
        p95 = int(np.searchsorted(np.cumsum(hist), 0.95 * lum.size))
        self.rows.append({
            "frame": i,
            "t_s": round(i / self.fps, 4),
            "mean_luma": round(float(lum.mean()), 3),
            "luma_p95": p95,
            "bright_ratio": round(bright, 5),
            "overexposed_ratio": round(float(np.mean(lum > c["overexposed_luma"])) * af, 5),
            "mean_rel_lum": round(mean_y, 5),
            "rise_area": round(rise, 5),
            "fall_area": round(fall, 5),
            "transition": g_dir,
            "flashes_1s": flashes,
            "fullscreen_flash": int(bright >= c["fullscreen_bright_ratio"] and steep >= c["fullscreen_steep_rise"]),
        })

    def finish(self) -> dict[str, Any]:
        rows, fps = self.rows, self.fps
        if not rows:
            raise ProbeError("没有可分析的帧")
        bright = np.array([r["bright_ratio"] for r in rows])
        over = np.array([r["overexposed_ratio"] for r in rows])
        p95s = np.array([r["luma_p95"] for r in rows])
        ww, wh = self.win_px
        h, w = self.shape or (0, 0)
        tr_frames = [f for f, _ in self.transitions]
        max_pos = int(self.pos_total.max()) if self.shape is not None else 0
        return {
            "fps": fps,
            "frames": len(rows),
            "duration_s": round(len(rows) / fps, 3),
            "analysis_size": [w, h],
            "field_window_px": [ww, wh],
            "flash_block_px": getattr(self, "block", 1),
            "flash_area_screen_pct": round(self.c["flash_area_min"] * self.c["field_w"] * self.c["field_h"]
                                           / (self.c["field_ref_w"] * self.c["field_ref_w"] * 3 / 4) * 100, 3),
            "thresholds": self.c,
            "rows": rows,
            "transitions": tr_frames,
            "metrics": {
                "peak_bright_coverage_pct": round(float(bright.max()) * 100, 3),
                "peak_bright_frame": int(np.argmax(bright)),
                "frames_over_coverage_line": int(np.sum(bright * 100 > RED_LINES["max_vfx_screen_coverage_pct"])),
                "transitions": len(tr_frames),
                "flash_events": max_pos // 2,
                "peak_flashes_1s": self.peak_flashes,
                "peak_flash_frame": self.peak_flash_frame,
                "fullscreen_flash_frames": [r["frame"] for r in rows if r["fullscreen_flash"]],
                "overexposed_area_p95": round(float(np.percentile(over, 95)), 5),
                "mean_luma": round(float(np.mean([r["mean_luma"] for r in rows])), 3),
                "luma_p95_max": int(p95s.max()),
            },
        }


def analyze(frames: Iterable[np.ndarray], fps: float, cfg: dict[str, Any] | None = None,
            geometry: Any = None) -> dict[str, Any]:
    """逐帧流式计算亮度指标与闪光跳变；不做判定（判定在 judge）。geometry 传 FramePrep 时窗口按原始整帧换算。"""
    an = Analyzer(fps, cfg, geometry)
    for fr in frames:
        an.feed(fr)
    return an.finish()


def _verdict(code: str, message: str, frames: list[int]) -> dict[str, Any]:
    return {"code": code, "severity": VERDICT_SEVERITY[code], "message": message, "frames": frames[:20]}


def judge(analysis: dict[str, Any]) -> list[dict[str, Any]]:
    """主判定函数：按红线与过曝口径返回 verdicts（每条含 code / severity / message / frames）。"""
    m = analysis["metrics"]
    rows = analysis["rows"]
    thr = analysis["thresholds"]
    out: list[dict[str, Any]] = []
    line = RED_LINES["max_vfx_screen_coverage_pct"]
    if m["peak_bright_coverage_pct"] > line:
        over = [r["frame"] for r in rows if r["bright_ratio"] * 100 > line]
        out.append(_verdict("VFX_LIGHT_POLLUTION",
                            f"高亮屏占比峰值 {m['peak_bright_coverage_pct']:.1f}% > {line:g}%"
                            f"（帧 #{m['peak_bright_frame']}，超线 {len(over)} 帧）", over))
    max_fps = RED_LINES["max_flashes_per_sec"]
    if m["peak_flashes_1s"] > max_fps:
        hot = [r["frame"] for r in rows if r["flashes_1s"] > max_fps]
        out.append(_verdict("FLASH_RATE_EXCEEDED",
                            f"1 秒滑窗闪光 {m['peak_flashes_1s']} 次 > {max_fps} 次（近似 WCAG 2.3.1，"
                            f"峰值窗口止于帧 #{m['peak_flash_frame']}）", hot))
    if RED_LINES["fullscreen_flash_forbidden"] and m["fullscreen_flash_frames"]:
        ff = m["fullscreen_flash_frames"]
        out.append(_verdict("FULLSCREEN_FLASH",
                            f"{len(ff)} 帧整屏高亮占比 >= {thr['fullscreen_bright_ratio'] * 100:g}% 且陡升"
                            f"（首帧 #{ff[0]}）", ff))
    if m["overexposed_area_p95"] > thr["overexposed_area_p95_max"]:
        hot = [r["frame"] for r in rows if r["overexposed_ratio"] > thr["overexposed_area_p95_max"]]
        out.append(_verdict("HIGH_EXPOSURE",
                            f"过曝面积（Rec.601 亮度 > {thr['overexposed_luma']:g}）p95 "
                            f"{m['overexposed_area_p95'] * 100:.1f}% > {thr['overexposed_area_p95_max'] * 100:g}%", hot))
    return out


# ---------------------------------------------------------------------------
# 浏览器探针统计
# ---------------------------------------------------------------------------
def summarize_stats(obj: Any) -> dict[str, dict[str, float]]:
    rows = obj.get("frames") if isinstance(obj, dict) else obj
    if not isinstance(rows, list):
        raise ProbeError("--stats 须是每帧对象列表或 {\"frames\": [...]}")

    def ok(v: Any) -> bool:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)

    keys: list[str] = list(STATS_FIELDS)
    for r in rows:
        if isinstance(r, dict):
            for k, v in r.items():
                if k not in keys and k not in STATS_SKIP and ok(v):
                    keys.append(k)
    out: dict[str, dict[str, float]] = {}
    for k in keys:
        vals = [float(r[k]) for r in rows if isinstance(r, dict) and ok(r.get(k))]
        if not vals:
            continue
        a = np.array(vals)
        out[k] = {"count": len(vals), "p50": round(float(np.percentile(a, 50)), 3),
                  "p95": round(float(np.percentile(a, 95)), 3), "max": round(float(a.max()), 3)}
    return out


# ---------------------------------------------------------------------------
# 拼图与输出
# ---------------------------------------------------------------------------
def sheet_range(center: int, span: int, n: int) -> list[int]:
    start = max(0, min(center - span // 2, n - span))
    return list(range(start, min(n, start + span)))


def make_sheet(frames: dict[int, np.ndarray] | list[np.ndarray], center: int, span: int, fps: float,
               cols: int = 6, thumb_w: int = 200) -> Image.Image:
    """frames 可以是完整列表，也可以是 {帧号: 帧} 的稀疏字典（流式第二遍只解码需要的帧）。"""
    lookup = frames if isinstance(frames, dict) else dict(enumerate(frames))
    n = (max(lookup) + 1) if lookup else 0
    idxs = [i for i in sheet_range(center, span, n) if i in lookup]
    if not idxs:
        raise ProbeError("拼图没有可用帧")
    h0, w0 = lookup[idxs[0]].shape[:2]
    th = max(1, round(h0 * thumb_w / w0))
    label_h = 16
    rows_n = (len(idxs) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * thumb_w, rows_n * (th + label_h)), (16, 16, 16))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for k, idx in enumerate(idxs):
        x, y = (k % cols) * thumb_w, (k // cols) * (th + label_h)
        sheet.paste(Image.fromarray(lookup[idx]).resize((thumb_w, th), Image.BILINEAR), (x, y + label_h))
        color = (255, 80, 80) if idx == center else (220, 220, 220)
        draw.text((x + 3, y + 2), f"#{idx} {idx / fps:.3f}s", fill=color, font=font)
    return sheet


def render_events(analysis: dict[str, Any], verdicts: list[dict[str, Any]], source: str) -> str:
    m = analysis["metrics"]
    rows = analysis["rows"]
    ww, wh = analysis["field_window_px"]
    lines = [f"# 特效取证事件：{source}", "",
             f"- 帧数 {analysis['frames']} · fps {analysis['fps']:g} · 时长 {analysis['duration_s']}s · "
             f"分析分辨率 {analysis['analysis_size'][0]}×{analysis['analysis_size'][1]}",
             f"- 10° 视场窗口 {ww}×{wh} 分析像素（按原始整帧换算），块平均边长 {analysis['flash_block_px']} 像素，"
             f"闪光面积阈值 = 窗口 25%（约原始整屏 {analysis['flash_area_screen_pct']}%）",
             f"- 高亮屏占比峰值 {m['peak_bright_coverage_pct']}%（帧 #{m['peak_bright_frame']}）· "
             f"超 10% 的帧 {m['frames_over_coverage_line']} 帧",
             f"- 亮暗跳变 {m['transitions']} 次（约 {m['flash_events']} 次闪光）· 1 秒滑窗闪光峰值 "
             f"{m['peak_flashes_1s']} 次"
             + (f"（窗口止于帧 #{m['peak_flash_frame']}）" if m["peak_flash_frame"] is not None else ""),
             f"- 过曝面积 p95 {m['overexposed_area_p95']:.3f} · 亮度 p95 最大 {m['luma_p95_max']}", "",
             "## 判定", ""]
    if verdicts:
        lines += ["| 级别 | 代码 | 说明 |", "|---|---|---|"]
        lines += [f"| {v['severity']} | `{v['code']}` | {v['message']} |" for v in verdicts]
    else:
        lines.append("无判定命中（候选结论，仍以拼图核对为准）。")
    lines += ["", "## 亮暗跳变（两次反向跳变 = 一次闪光）", ""]
    lines += [f"- #{f} {rows[f]['t_s']:.3f}s {'变亮' if rows[f]['transition'] > 0 else '变暗'}"
              for f in analysis["transitions"]] or ["- 无"]
    lines += ["", "## 全屏闪白帧", ""]
    lines += [f"- #{f} {rows[f]['t_s']:.3f}s" for f in m["fullscreen_flash_frames"]] or ["- 无"]
    lines += ["", "## 光污染段（高亮屏占比 > 10% 的连续帧）", ""]
    segs, start = [], None
    line = RED_LINES["max_vfx_screen_coverage_pct"] / 100.0
    for r in rows + [{"frame": len(rows), "bright_ratio": 0.0}]:
        if r["bright_ratio"] > line and start is None:
            start = r["frame"]
        elif r["bright_ratio"] <= line and start is not None:
            segs.append((start, r["frame"] - 1))
            start = None
    lines += [f"- #{a}–#{b}（{b - a + 1} 帧，峰值 "
              f"{max(rows[k]['bright_ratio'] for k in range(a, b + 1)) * 100:.1f}%）" for a, b in segs] or ["- 无"]
    return "\n".join(lines) + "\n"


def write_outputs(out: Path, factory: FrameFactory, analysis: dict[str, Any],
                  verdicts: list[dict[str, Any]], stats: dict | None, source: str,
                  around: float | None, span: int) -> list[str]:
    out.mkdir(parents=True, exist_ok=True)
    rows = analysis["rows"]
    with open(out / "timeline.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    summary = {k: analysis[k] for k in ("fps", "frames", "duration_s", "analysis_size", "field_window_px",
                                        "flash_block_px", "flash_area_screen_pct", "thresholds", "metrics")}
    summary.update({"source": source, "red_lines": RED_LINES, "verdicts": verdicts,
                    "status": "FAIL" if any(v["severity"] == "P0" for v in verdicts) else "PASS",
                    "stats": stats})
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out / "events.md").write_text(render_events(analysis, verdicts, source), encoding="utf-8")
    written = ["timeline.csv", "summary.json", "events.md"]
    fps, n = analysis["fps"], analysis["frames"]
    sheets = {"sheet_peak_bright.png": analysis["metrics"]["peak_bright_frame"]}
    if analysis["metrics"]["peak_flash_frame"] is not None:
        sheets["sheet_peak_flash.png"] = analysis["metrics"]["peak_flash_frame"]
    if around is not None:
        sheets[f"sheet_around_{around:.2f}s.png"] = min(n - 1, max(0, int(round(around * fps))))
    need = {i for c in sheets.values() for i in sheet_range(c, span, n)}
    picked: dict[int, np.ndarray] = {}
    for i, fr in enumerate(factory()):  # 第二遍：只留拼图需要的帧
        if i in need:
            picked[i] = fr
        if i >= max(need):
            break
    for name, center in sheets.items():
        make_sheet(picked, center, span, fps).save(out / name)
        written.append(name)
    return written


# ---------------------------------------------------------------------------
# 自测：内存合成帧序列
# ---------------------------------------------------------------------------
SYN_W, SYN_H, SYN_FPS = 160, 90, 60.0
BG = 30


def _gray(level: int) -> np.ndarray:
    return np.full((SYN_H, SYN_W, 3), level, dtype=np.uint8)


def synth_clean() -> list[np.ndarray]:
    """合规序列：60fps 2 秒，一个约 5% 屏占比的亮块（亮度 230）每帧右移 1 像素，无闪光。"""
    frames = []
    for i in range(int(SYN_FPS * 2)):
        fr = _gray(BG)
        x = 10 + i % 100
        fr[35:55, x:x + 36] = 230  # 20×36 = 720 像素 = 5.0%
        frames.append(fr)
    return frames


def synth_defect() -> list[np.ndarray]:
    """缺陷序列：1 秒内 4 次闪光 + 30% 屏占比高亮段 + 13% 帧过曝 60% + 1 帧全屏闪白。"""
    frames = []
    flash_on = {6, 7, 16, 17, 26, 27, 36, 37}  # 4 次 2 帧闪光，间隔 10 帧，全在 1 秒内
    for i in range(int(SYN_FPS * 2)):
        fr = _gray(BG)
        if i in flash_on:
            fr[:, :72] = 180          # 45% 面积亮到 180：触发闪光，但不算高亮（< 200）
        if 60 <= i < 90:
            fr[20:65, 30:126] = 250   # 45×96 = 4320 像素 = 30%：光污染
        if 95 <= i < 111:
            fr[:, :96] = 255          # 60% 面积纯白 16 帧（13%）：过曝 p95 > 35%
        if i == 115:
            fr[:, :] = 255            # 全屏闪白 1 帧
        frames.append(fr)
    return frames


def synth_boundary() -> list[np.ndarray]:
    """边界序列：开头一次孤立变暗 + 1 秒内恰好 3 次闪光，期望计 3 次、不报 FLASH_RATE_EXCEEDED。"""
    frames = []
    on = {30, 31, 40, 41, 50, 51}
    for i in range(90):
        fr = _gray(BG)
        if i < 10 or i in on:
            fr[:, :80] = 170          # 50% 面积 170：前 10 帧亮 → 第 10 帧孤立变暗
        frames.append(fr)
    return frames


def _lin_to_u8(v: float) -> int:
    v = min(max(v, 0.0), 1.0)
    c = v * 12.92 if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055
    return int(round(c * 255))


def _half(level: int, bg: int = BG) -> np.ndarray:
    fr = _gray(bg)
    fr[:, :SYN_W // 2] = level
    return fr


def synth_local_5hz() -> list[np.ndarray]:
    """局部 6% 屏（36×24）亮到 190、每 12 帧亮 2 帧（5Hz），整屏比例小但占 10° 视场 > 25%。"""
    frames = []
    for i in range(120):
        fr = _gray(20)
        if i % 12 in (10, 11):
            fr[30:54, 60:96] = 190
        frames.append(fr)
    return frames


def synth_sine_7p5hz() -> list[np.ndarray]:
    """7.5Hz 正弦，半屏相对亮度 0.01..0.26（Δ0.25），相邻帧变化 < 0.1。"""
    return [_half(_lin_to_u8(0.135 + 0.125 * math.cos(2 * math.pi * i / 8))) for i in range(120)]


def synth_triangle_10hz() -> list[np.ndarray]:
    """10Hz 三角波，整屏相对亮度 0.01..0.28（Δ0.27），每帧 0.09。"""
    seq = (0, 1, 2, 3, 2, 1)
    return [_gray(_lin_to_u8(0.01 + 0.09 * seq[i % 6])) for i in range(120)]


def synth_sawtooth_8p6hz() -> list[np.ndarray]:
    """1 帧升到 0.31、6 帧线性衰减回底（周期 7 帧 ≈ 8.6Hz），半屏。"""
    base = float(_SRGB_TO_LINEAR[BG])
    return [_half(_lin_to_u8(0.31 - (0.31 - base) * (i % 7) / 6.0)) for i in range(120)]


def synth_orange_glow() -> list[np.ndarray]:
    """饱和橙色 (255,120,0) 辉光占 30% 屏，Rec.601 亮度只有约 146。"""
    frames = []
    for i in range(120):
        fr = _gray(20)
        if 30 <= i < 90:
            fr[20:65, 30:126] = (255, 120, 0)
        frames.append(fr)
    return frames


def synth_slow_ramp() -> list[np.ndarray]:
    """整屏 1 秒内从 30 慢慢变白到 255 并停住：渐变不是全屏闪白。"""
    return [_gray(int(30 + 225 * min(i, 60) / 60)) for i in range(120)]


def synth_soft_glow(field_frac: float = 0.40) -> list[np.ndarray]:
    """软边辉光：高斯衰减圆斑占 10° 视场约 field_frac，三角波 4 升 4 降（7.5Hz）。
    各像素幅度不同，确认跳变的帧前后错开，单帧面积凑不到 25%。"""
    win_w, win_h = field_window(SYN_W, SYN_H, PROBE_DEFAULTS)
    r = math.sqrt(field_frac * win_w * win_h / math.pi)
    yy, xx = np.mgrid[0:SYN_H, 0:SYN_W]
    d = np.hypot(xx - SYN_W / 2, yy - SYN_H / 2)
    sigma = r / 1.8
    prof = np.where(d <= r, np.exp(-(d ** 2) / (2 * sigma ** 2)), 0.0)
    base = float(_SRGB_TO_LINEAR[20])
    lut = _SRGB_TO_LINEAR.astype(np.float64)
    tri = (0, 1, 2, 3, 4, 3, 2, 1)
    frames = []
    for i in range(120):
        lin = base + 0.40 * prof * tri[i % 8] / 4
        u8 = np.searchsorted(lut, np.clip(lin, 0, 1)).clip(0, 255).astype(np.uint8)
        frames.append(np.repeat(u8[..., None], 3, -1))
    return frames


def synth_color_block(rgb: tuple[int, int, int]) -> list[np.ndarray]:
    """某颜色色块占 30% 屏（第 30–89 帧），底色 20。"""
    frames = []
    for i in range(120):
        fr = _gray(20)
        if 30 <= i < 90:
            fr[20:65, 30:126] = rgb
        frames.append(fr)
    return frames


def synth_noise_200() -> list[np.ndarray]:
    """静态中亮画面（200）叠每帧 ±10 的编码噪声：不是闪光。"""
    rng = np.random.default_rng(7)
    return [np.repeat((200 + rng.integers(-10, 11, (SYN_H, SYN_W))).clip(0, 255).astype(np.uint8)[..., None], 3, -1)
            for _ in range(120)]


def synth_delta_below() -> list[np.ndarray]:
    """半屏 5Hz 方波，底 20、峰值取相对亮度差刚好 < 0.10 的码值：不是闪光。"""
    base = float(_SRGB_TO_LINEAR[20])
    pk = max(c for c in range(256) if float(_SRGB_TO_LINEAR[c]) - base < 0.10)
    return [_half(pk, 20) if i % 12 in (2, 3, 4, 5, 6, 7) else _gray(20) for i in range(120)]


def synth_corner(bw: int, bh: int) -> list[np.ndarray]:
    """右下角 bw×bh 小块 5Hz 闪到 190。"""
    frames = []
    for i in range(120):
        fr = _gray(20)
        if i % 12 in (10, 11):
            fr[SYN_H - bh:, SYN_W - bw:] = 190
        frames.append(fr)
    return frames


def synth_raw_640(icon: int | None) -> list[np.ndarray]:
    """640×360 原始帧：icon 给像素边长时是右下角小图标 5Hz 闪烁；None 时是左半屏 5Hz 闪烁。"""
    frames = []
    for i in range(120):
        fr = np.full((360, 640, 3), 20, np.uint8)
        if i % 12 in (10, 11):
            if icon:
                fr[290:290 + icon, 590:590 + icon] = 220
            else:
                fr[:, :320] = 190
        frames.append(fr)
    return frames


def analyze_raw(raw: list[np.ndarray], roi: tuple[int, int, int, int] | None, max_w: int = 480) -> dict[str, Any]:
    """按真实流程（FramePrep 裁 ROI + 缩放）分析原始帧，10° 窗口按原始整帧换算。"""
    prep = FramePrep(roi, max_w, lambda _m: None)
    return analyze((prep(fr) for fr in raw), SYN_FPS, geometry=prep)


EXPECTED_DEFECT_CODES = {"VFX_LIGHT_POLLUTION", "FLASH_RATE_EXCEEDED", "FULLSCREEN_FLASH", "HIGH_EXPOSURE"}


def self_test(fmt: str) -> int:
    clean = analyze(synth_clean(), SYN_FPS)
    defect_frames = synth_defect()
    defect = analyze(defect_frames, SYN_FPS)
    boundary = analyze(synth_boundary(), SYN_FPS)
    v_clean, v_defect = judge(clean), judge(defect)
    v_boundary = {v["code"] for v in judge(boundary)}
    got = {v["code"] for v in v_defect}
    missing = sorted(EXPECTED_DEFECT_CODES - got)
    sheet = make_sheet(defect_frames, defect["metrics"]["peak_bright_frame"], 12, SYN_FPS)
    stats = summarize_stats({"frames": [{"draw_calls": 100 + k, "frame_ms": 10.0 + (k % 7),
                                         "triangles": 5e4, "particles": 300} for k in range(100)]})
    def codes(frames: list[np.ndarray]) -> set[str]:
        return {v["code"] for v in judge(analyze(frames, SYN_FPS))}

    def safe(fn: Callable[[], bool]) -> bool:
        try:
            return bool(fn())
        except Exception:  # 红灯阶段接口未就绪也记为失败
            return False

    def flash(frames: list[np.ndarray]) -> bool:
        return "FLASH_RATE_EXCEEDED" in codes(frames)

    def pollution(frames: list[np.ndarray]) -> bool:
        return "VFX_LIGHT_POLLUTION" in codes(frames)

    def flash_raw(raw: list[np.ndarray], roi: tuple[int, int, int, int] | None) -> bool:
        return "FLASH_RATE_EXCEEDED" in {v["code"] for v in judge(analyze_raw(raw, roi))}

    icon14, half640 = synth_raw_640(14), synth_raw_640(None)
    round3 = {
        "roi_icon14_full_no_flash": safe(lambda: not flash_raw(icon14, None)),
        "roi_icon14_roi_no_flash": safe(lambda: not flash_raw(icon14, (560, 260, 80, 100))),
        "roi_half_full_flash": safe(lambda: flash_raw(half640, None)),
        "roi_half_roi_flash": safe(lambda: flash_raw(half640, (200, 100, 160, 120))),
        "roi_tight_icon14_no_pollution": safe(lambda: "VFX_LIGHT_POLLUTION" not in
                                              {v["code"] for v in judge(analyze_raw(icon14, (585, 285, 24, 24)))}),
        "soft_glow_40pct_field_flagged": safe(lambda: flash(synth_soft_glow(0.40))),
        "iceblue_30pct_flagged": safe(lambda: pollution(synth_color_block((120, 160, 255)))),
        "paleblue_30pct_flagged": safe(lambda: pollution(synth_color_block((150, 190, 255)))),
        "peach_30pct_flagged": safe(lambda: pollution(synth_color_block((255, 180, 120)))),
        "midgray_30pct_not_flagged": safe(lambda: not pollution(synth_color_block((128, 128, 128)))),
        "darkred_30pct_not_flagged": safe(lambda: not pollution(synth_color_block((180, 30, 30)))),
        "noise_pm10_no_flash": safe(lambda: not flash(synth_noise_200())),
        "delta_below_0p10_no_flash": safe(lambda: not flash(synth_delta_below())),
        "corner_20x20_no_flash": safe(lambda: not flash(synth_corner(20, 20))),
        "corner_30x20_flash": safe(lambda: flash(synth_corner(30, 20))),
    }
    extra = {
        **round3,
        "local_6pct_5hz_flagged": "FLASH_RATE_EXCEEDED" in codes(synth_local_5hz()),
        "sine_7p5hz_flagged": "FLASH_RATE_EXCEEDED" in codes(synth_sine_7p5hz()),
        "triangle_10hz_flagged": "FLASH_RATE_EXCEEDED" in codes(synth_triangle_10hz()),
        "sawtooth_8p6hz_flagged": "FLASH_RATE_EXCEEDED" in codes(synth_sawtooth_8p6hz()),
        "orange_glow_30pct_flagged": "VFX_LIGHT_POLLUTION" in codes(synth_orange_glow()),
        "slow_ramp_not_fullscreen_flash": "FULLSCREEN_FLASH" not in codes(synth_slow_ramp()),
    }
    checks = {
        **extra,
        "field_window_1024x768": field_window(1024, 768, PROBE_DEFAULTS) == (341, 256),
        "clean_no_verdict": not v_clean,
        "clean_no_flash": clean["metrics"]["peak_flashes_1s"] == 0,
        "clean_coverage_about_5pct": 4.0 <= clean["metrics"]["peak_bright_coverage_pct"] <= 6.0,
        "defect_all_codes": not missing,
        "defect_4_flashes_in_1s": defect["metrics"]["peak_flashes_1s"] >= 4,
        "boundary_3_flashes_not_flagged": (boundary["metrics"]["peak_flashes_1s"] == 3
                                           and "FLASH_RATE_EXCEEDED" not in v_boundary),
        "sheet_rendered": sheet.size[0] > 0 and sheet.size[1] > 0,
        "stats_p95": stats.get("draw_calls", {}).get("max") == 199.0 and "p95" in stats.get("frame_ms", {}),
    }
    ok = all(checks.values())
    payload = {"self_test": "PASS" if ok else "FAIL", "checks": checks, "missing": missing,
               "clean_metrics": clean["metrics"], "defect_metrics": defect["metrics"],
               "defect_verdicts": v_defect}
    if fmt == "json":
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        cm, dm = clean["metrics"], defect["metrics"]
        print("### 合规序列（期望 0 条判定）")
        print(f"- 屏占比峰值 {cm['peak_bright_coverage_pct']}% · 1 秒闪光峰值 {cm['peak_flashes_1s']} · "
              f"过曝 p95 {cm['overexposed_area_p95']} · 判定 {len(v_clean)} 条")
        print("### 缺陷序列")
        print(f"- 屏占比峰值 {dm['peak_bright_coverage_pct']}% · 1 秒闪光峰值 {dm['peak_flashes_1s']} · "
              f"全屏闪白帧 {dm['fullscreen_flash_frames']} · 过曝 p95 {dm['overexposed_area_p95']}")
        for v in v_defect:
            print(f"- [{v['severity']}] `{v['code']}`：{v['message']}")
        print()
        print("检查项：" + " · ".join(f"{k}={'OK' if val else 'BAD'}" for k, val in checks.items()))
        print(f"自测：{'PASS' if ok else 'FAIL'} · 缺陷规则命中 {len(got & EXPECTED_DEFECT_CODES)}/"
              f"{len(EXPECTED_DEFECT_CODES)}" + (f" · 漏检 {missing}" if missing else ""))
    return 0 if ok else 1


def _finite_pos(v: float | None) -> bool:
    return v is None or (math.isfinite(v) and v > 0)


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8")
            except (AttributeError, ValueError):
                pass
    p = argparse.ArgumentParser(description="3D 游戏特效录屏取证：光污染 / 频闪 / 全屏闪白 / 过曝")
    p.add_argument("input", nargs="?", help="录屏文件（mp4 / webm / mov / gif）或帧图目录")
    p.add_argument("--self-test", action="store_true", help="内存合成帧序列自测")
    p.add_argument("--format", choices=["md", "json"], default="md", help="自测与终端摘要的输出格式")
    p.add_argument("--out", help="输出目录（默认 <输入名>_vfxprobe/，与输入同级）")
    p.add_argument("--fps", type=float, help="覆盖帧率（帧图目录默认 60），须为正数")
    p.add_argument("--roi", help="只看画面某块区域：x,y,w,h（原始像素）")
    p.add_argument("--max-w", type=int, default=480, help="分析前等比缩到的最大宽度（默认 480，须 >= 16）")
    p.add_argument("--stats", help="浏览器探针每帧数据 JSON，只做 p50 / p95 / 峰值统计")
    p.add_argument("--around", type=float, help="额外输出该秒数附近的拼图")
    p.add_argument("--span", type=int, default=18, help="每张拼图的帧数（默认 18，须 >= 1）")
    args = p.parse_args(argv)
    if args.self_test:
        return self_test(args.format)
    if not args.input:
        p.print_help()
        return 2

    def warn(msg: str) -> None:
        print(f"警告：{msg}", file=sys.stderr)

    src = Path(args.input)
    try:
        if not _finite_pos(args.fps):
            raise ProbeError(f"--fps 须为正的有限数，收到 {args.fps}")
        if args.max_w < 16:
            raise ProbeError(f"--max-w 须 >= 16，收到 {args.max_w}")
        if args.span < 1:
            raise ProbeError(f"--span 须 >= 1，收到 {args.span}")
        if args.around is not None and not (math.isfinite(args.around) and args.around >= 0):
            raise ProbeError(f"--around 须为非负有限数，收到 {args.around}")
        roi = parse_roi(args.roi)
        stats = None
        if args.stats:
            with open(args.stats, encoding="utf-8") as fh:
                stats = summarize_stats(json.load(fh))
        prep = FramePrep(roi, args.max_w, warn)
        factory, fps = open_source(src, args.fps, prep)
        if not _finite_pos(fps):
            raise ProbeError(f"无法确定有效帧率（{fps}），请用 --fps 指定")
        analysis = analyze(factory(), fps, geometry=prep)
        verdicts = judge(analysis)
        out = Path(args.out) if args.out else src.parent / f"{src.stem if src.is_file() else src.name}_vfxprobe"
        written = write_outputs(out, factory, analysis, verdicts, stats, str(src), args.around, args.span)
    except (OSError, json.JSONDecodeError, ProbeError) as exc:
        print(f"读取失败：{exc}", file=sys.stderr)
        return 2
    m = analysis["metrics"]
    has_p0 = any(v["severity"] == "P0" for v in verdicts)
    if args.format == "json":
        print(json.dumps({"out": str(out), "files": written, "status": "FAIL" if has_p0 else "PASS",
                          "metrics": m, "verdicts": verdicts, "stats": stats}, ensure_ascii=False, indent=2))
    else:
        print(f"### 特效取证：{src}（{analysis['frames']} 帧 @ {fps:g}fps）")
        print(f"- 高亮屏占比峰值 {m['peak_bright_coverage_pct']}% · 1 秒闪光峰值 {m['peak_flashes_1s']} · "
              f"全屏闪白 {len(m['fullscreen_flash_frames'])} 帧 · 过曝 p95 {m['overexposed_area_p95']}")
        for v in verdicts:
            print(f"- [{v['severity']}] `{v['code']}`：{v['message']}")
        if stats:
            for k, s in stats.items():
                print(f"- stats `{k}`：p50 {s['p50']} · p95 {s['p95']} · 峰值 {s['max']}（{s['count']} 帧）")
        print(f"- 结论：{'FAIL' if has_p0 else 'PASS'} · 输出 {out}：{', '.join(written)}")
    return 1 if has_p0 else 0


if __name__ == "__main__":
    sys.exit(main())
