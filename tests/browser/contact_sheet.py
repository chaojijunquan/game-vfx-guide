#!/usr/bin/env python3
"""接触表。按固定步截 960×540，拼成给非作者看的一组图。截图只写系统临时目录。

用法：
  python tests/browser/contact_sheet.py --demo d1 --matrix --self-check
  python tests/browser/contact_sheet.py --demo d1 --seed 1 --bg scene --cam action

退出码与 lab_check.py 相同：0 通过，1 断言或页面失败，2 只用于环境（浏览器起不来）和仓内 --out。
"""
from __future__ import annotations

import argparse
import io
import json
import math
import re
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError  # noqa: E402
from _metrics import body_crop, effect_pixel_count, frame_metrics  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
LAB = "demo/vfx-lab.html"
FRAME_W, FRAME_H = 960, 540
SHEET_COLS, SHEET_ROWS = 5, 4
CELL = (320, 180)
DETAIL_CELL = (480, 270)
DETAIL_SIZE = (2400, 1080)  # detail.png 固定尺寸（原规格）
# 20 帧分配：冲击前（预兆）4 · 冲击窗 8 · 爆炸饱满段 4 · 余韵 2 · 消散 2（P2C-ENG-1 E0：冲击前至少 4 帧，原来 2 帧看不出蓄力；
# ENG-2a：命中后 0.1–0.6 s 是爆炸最饱满的一段，原来 3 帧摊在命中后 0.1 s 到 0.35 × 时长里，0.1–0.6 s 之间常常一帧都没有，p2-notes §8.6 第 7 条）
PHASE_WEIGHTS = (4, 8, 4, 2, 2)
# 爆炸饱满段：命中后这段时间（秒）均匀取 body 段的帧，首帧正好在命中后 0.1 s
BLAST_WINDOW_S = (0.1, 0.6)
BLAST_MIN_FRAMES = 4
PRE_IMPACT_MIN_FRAMES = 4  # D1 冲击前至少几帧（manifest 核对）
PRE_IMPACT_MIN_BODY = 2    # 其中至少几帧看得到本体（body_bbox 非空）
DETAIL_MAX_ROWS = 4        # detail.png 最多 4 行，放不下就缩小格子、加列
# 冲击前的帧一半看蓄力（0.25–0.75 Th），一半看来势（命中前这段时间内）。暂定 0.2 s：D1 action 机位实测火球约在命中前 0.25 s 入画
PRE_APPROACH_S = 0.2
RESAMPLE = Image.Resampling.LANCZOS

FILES = {
    "sheet.png": (1600, 720),
    "detail.png": DETAIL_SIZE,
    "peak.png": (FRAME_W, FRAME_H),
    "peak_128.png": (128, 72),
    "strip.png": (2560, 180),
    "side.png": (FRAME_W, FRAME_H),
    "top.png": (FRAME_W, FRAME_H),
    "crowd.png": (1280, 180),
    "baseline.png": (FRAME_W, FRAME_H),
}

CAMS = ("action", "wuxia", "far", "iso", "fps", "shoulder", "side", "top", "mid", "close")
CROP_WIDE = 0.60


def js_round(x: float) -> int:
    """与 JS Math.round 一致：半数朝 +∞。"""
    return int(math.floor(float(x) + 0.5))


def snap_time(t: float) -> float:
    return js_round(float(t) * 60) / 60.0


def to_step(t: float) -> int:
    return max(0, js_round(float(t) * 60))


def phase_counts(n: int) -> tuple[int, int, int, int, int]:
    """把 PHASE_WEIGHTS 按最大余数法缩放到 n 帧。"""
    weights = PHASE_WEIGHTS
    total = sum(weights)
    if n <= 0:
        return (0, 0, 0, 0, 0)
    raw = [w * n / total for w in weights]
    base = [int(math.floor(x)) for x in raw]
    left = n - sum(base)
    order = sorted(range(len(weights)), key=lambda i: (-(raw[i] - base[i]), i))
    for i in order[:left]:
        base[i] += 1
    return (base[0], base[1], base[2], base[3], base[4])


def _uniform(a: float, b: float, k: int) -> list[float]:
    if k <= 0:
        return []
    if k == 1 or b < a:
        return [a] * k
    return [a + (b - a) * i / (k - 1) for i in range(k)]


def _strict(steps: list[int]) -> list[int]:
    out: list[int] = []
    prev = -1
    for s in steps:
        if s < 0:
            s = 0
        if s <= prev:
            s = prev + 1
        out.append(s)
        prev = s
    return out


def frame_steps(th, te, n: int = 20) -> list[int]:
    """命中时刻 Th、结束时刻 Te（秒）、帧数 → 严格递增的固定步号。

    Th 为空时从 0 到 Te 均匀取。Th、Te 先对齐到 1/60。撞步往后挪一步。
    """
    n = int(n)
    if n <= 0:
        return []
    if te is None:
        te = 0.0
    te_s = snap_time(te)
    if th is None:
        return _strict([to_step(t) for t in _uniform(0.0, te_s, n)])
    th_s = snap_time(th)
    dur = te_s - th_s
    counts = phase_counts(n)
    blast_end = th_s + BLAST_WINDOW_S[1]
    bounds = (
        None,  # 预兆：见下（蓄力一半 + 来势一半，到冲击窗前一步为止）
        (th_s - 2.0 / 60.0, th_s + 5.0 / 60.0),
        (th_s + 6.0 / 60.0, blast_end),  # 爆炸饱满段：命中后 0.1–0.6 s（6/60 s = 0.1 s）
        (max(blast_end + 1.0 / 60.0, th_s + 0.35 * dur), th_s + 0.8 * dur),
        (th_s + 0.9 * dur, te_s - 1.0 / 60.0),
    )
    k0 = counts[0]
    early = k0 // 2
    times: list[float] = _uniform(0.25 * th_s, 0.75 * th_s, early)
    times.extend(_uniform(max(0.75 * th_s, th_s - PRE_APPROACH_S), th_s - 3.0 / 60.0, k0 - early))
    for ab, k in zip(bounds[1:], counts[1:]):
        times.extend(_uniform(ab[0], ab[1], k))
    return _strict([to_step(t) for t in times])


def blast_window_problem(manifest: dict) -> str | None:
    """有命中时间的示范：命中后 BLAST_WINDOW_S 这段至少 BLAST_MIN_FRAMES 帧（p2-notes §8.6 第 7 条）。没有问题返回 None。"""
    th = manifest.get("hitTime")
    if th is None:
        return None
    lo, hi = js_round((th + BLAST_WINDOW_S[0]) * 60), js_round((th + BLAST_WINDOW_S[1]) * 60)
    steps = [f.get("step") for f in manifest.get("frames") or []]
    inside = [s for s in steps if isinstance(s, int) and lo <= s <= hi]
    if len(inside) < BLAST_MIN_FRAMES:
        return f"frames in hit+{BLAST_WINDOW_S[0]}..{BLAST_WINDOW_S[1]} s (steps {lo}..{hi}): {inside}, want >= {BLAST_MIN_FRAMES}"
    return None


def frame_phases(th, n: int = 20) -> list[str]:
    n = int(n)
    if th is None:
        return ["uniform"] * n
    names = ("telegraph", "impact", "body", "tail", "fade")
    out: list[str] = []
    for name, k in zip(names, phase_counts(n)):
        out.extend([name] * k)
    return out


def strip_indices(phases: list[str]) -> list[int]:
    """冲击条用的帧下标。有命中窗时用那 8 帧；没有命中时间时从均匀序列里另取 8 帧。"""
    impact = [i for i, name in enumerate(phases) if name == "impact"]
    if impact:
        return impact
    n = len(phases)
    if n <= 0:
        return []
    if n <= 8:
        return list(range(n))
    out: list[int] = []
    prev = -1
    for i in range(8):
        s = js_round(i * (n - 1) / 7)
        if s <= prev:
            s = prev + 1
        if s >= n:
            s = n - 1
        out.append(s)
        prev = s
    return out


def peak_index(phases: list[str], bright: list[float]) -> int:
    """有命中窗时在冲击条里挑最亮帧。没有命中时间时扫描全部帧，不限于冲击条那 8 帧。"""
    if any(name == "impact" for name in phases):
        pool = [i for i, name in enumerate(phases) if name == "impact"]
    else:
        pool = list(range(len(bright)))
    if not pool:
        return 0
    return max(pool, key=lambda i: (bright[i], -i))


# 着色器 / 程序 / 管线这类字样说明是代码错误，哪怕同一句里有 create、webgl、context。
_GPU_CODE_WORDS = ("shader", "program", "pipeline", "compile", "link", "module", "texture", "buffer", "lost")
_GPU_ADAPTER = ("unable to create webgpu adapter", "no available adapters", "no webgpu adapter", "failed to get gpu adapter")
_GPU_CONTEXT = re.compile(
    r"(?:fail\w*|unable|could not|cannot|error)\W+(?:to\W+)?(?:creat\w*|get|acquire|obtain)\W+(?:an?\W+)?(?:webgl2?|webgpu)\W+context"
    r"|(?:webgl2?|webgpu)\W+context\W+creation\W+failed"
)


def is_gpu_environment(text: str) -> bool:
    """只有「拿不到适配器」或「上下文建不起来」才算环境问题（退出码 2）。

    报文里带 gpu / webgl / create 不够：建着色器、程序、管线失败是代码错误（退出码 1）；上下文丢失也不算「建不起来」。
    """
    low = text.lower()
    if any(word in low for word in _GPU_CODE_WORDS):
        return False
    if any(key in low for key in _GPU_ADAPTER):
        return True
    return bool(_GPU_CONTEXT.search(low))


def probe_environment_error(info: dict) -> str | None:
    """设备探测结果 → 环境错误报文；有可用后端时返回 None。

    可用后端只认 WebGPU 适配器或 WebGL2 上下文（实验室的回退后端是 WebGL2，lab_check 的 1-load-webgl 也只认 WebGL2）。
    只有 WebGL1 等于没有后端。
    """
    if info.get("webgpu") or info.get("webgl2"):
        return None
    detail = info.get("detail") or ""
    if info.get("webgl1"):
        detail = (detail + "; " if detail else "") + "WebGL1 only (lab needs WebGL2)"
    return detail or "Unable to create WebGPU adapter; Unable to create WebGL2 context"


SEGMENT_NAMES = ("pre", "impact", "post")


def detail_segments(phases: list[str]) -> list[tuple[str, list[int]]]:
    """冲击窗之前 / 之中 / 之后三段的帧下标。"""
    idx = strip_indices(phases)
    n = len(phases)
    if not idx:
        return [("pre", []), ("impact", list(range(n))), ("post", [])]
    a, b = min(idx), max(idx)
    return [("pre", list(range(0, a))), ("impact", list(range(a, b + 1))), ("post", list(range(b + 1, n)))]


def segment_crops(metrics: list[dict], phases: list[str]) -> list[dict]:
    """detail.png 每段的裁框：该段各帧特效本体框（body_bbox）的并集外扩 20%（_metrics.body_crop）。

    仍按本体像素定框，被照亮的地面不进框；三段合起来覆盖全部帧，蓄力段和后期的暗烟各在自己那段的框里。
    只有框面积超过画面 60% 的那一段标 crop_wide。空段的 crop 为 None。
    """
    out = []
    for name, frames in detail_segments(phases):
        if not frames:
            out.append({"name": name, "frames": [], "range": None, "crop": None, "cropRatio": None, "crop_wide": False})
            continue
        box = body_crop([metrics[i] for i in frames], FRAME_W, FRAME_H)
        out.append({"name": name, "frames": list(frames), "range": [frames[0], frames[-1]],
                    "crop": list(box), "cropRatio": _q(crop_ratio(box)), "crop_wide": crop_is_wide(box)})
    return out


def detail_grid(n: int) -> tuple[int, int, tuple[int, int]]:
    """detail.png 固定 DETAIL_SIZE（原规格 2400×1080）。n 帧依次排（每段从新的一格开始，不换行）。

    n <= 20 时是 5 列 × 4 行、每格 480×270；放不下时缩小格子（保持 16:9）、加列，最多 DETAIL_MAX_ROWS 行，不改总尺寸。
    返回 (列数, 行数, (格宽, 格高))。
    """
    W, H = DETAIL_SIZE
    for h in range(DETAIL_CELL[1], 8, -9):
        w = h * 16 // 9
        cols = min(W // w, max(1, n))
        rows = math.ceil(n / cols) if n else 1
        if rows * h <= H and rows <= DETAIL_MAX_ROWS:
            return cols, rows, (w, h)
    raise ValueError(f"detail grid cannot fit {n} frames into {DETAIL_SIZE}")


def segment_problems(manifest: dict) -> list[str]:
    """核对 manifest 的 detailSegments：三段按序、连续、合起来正好是全部帧；每帧本体落在所属段的框里；
    crop_wide 与面积一致；D1 冲击窗那一段的框 <= 60% 且就是冲击条那 8 帧。"""
    problems: list[str] = []
    frames = manifest.get("frames") or []
    segs = manifest.get("detailSegments") or []
    if [s.get("name") for s in segs] != list(SEGMENT_NAMES):
        problems.append(f"detailSegments names {[s.get('name') for s in segs]}, want {list(SEGMENT_NAMES)}")
        return problems
    covered = [i for s in segs for i in (s.get("frames") or [])]
    if covered != list(range(len(frames))):
        problems.append(f"segments do not cover frames 0..{len(frames) - 1} exactly once in order: {covered}")
    for seg in segs:
        name, idx, crop = seg["name"], seg.get("frames") or [], seg.get("crop")
        if not idx:
            if crop is not None or seg.get("crop_wide"):
                problems.append(f"empty segment {name} has a crop")
            continue
        if seg.get("range") != [idx[0], idx[-1]]:
            problems.append(f"segment {name} range {seg.get('range')}, frames {idx[0]}..{idx[-1]}")
        if not crop or len(crop) != 4:
            problems.append(f"segment {name} has no crop")
            continue
        ratio = crop_ratio(tuple(crop))
        if seg.get("crop_wide") is not (ratio > CROP_WIDE):
            problems.append(f"segment {name} crop_wide {seg.get('crop_wide')} ratio {ratio}")
        if seg.get("cropRatio") is None or abs(seg["cropRatio"] - ratio) > 1e-6:
            problems.append(f"segment {name} cropRatio {seg.get('cropRatio')} != {ratio}")
        x, y, w, h = crop
        for i in idx:
            if i >= len(frames):
                continue
            b = frames[i].get("body_bbox", "missing")
            if b == "missing":
                problems.append(f"frame {i} has no body_bbox")
            elif b and not (x <= b[0] and y <= b[1] and b[2] < x + w and b[3] < y + h):
                problems.append(f"frame {i} body {b} outside {name} crop {crop}")
    if manifest.get("demo") == "D1":
        pre = segs[0].get("frames") or []
        visible = [i for i in pre if i < len(frames) and frames[i].get("body_bbox")]
        if len(pre) < PRE_IMPACT_MIN_FRAMES or len(visible) < PRE_IMPACT_MIN_BODY:
            problems.append(f"D1 pre-impact frames {pre} (body visible {visible}), want >= {PRE_IMPACT_MIN_FRAMES} frames "
                            f"with >= {PRE_IMPACT_MIN_BODY} showing the body")
        impact = segs[1]
        if impact.get("frames") != manifest.get("impactIndices"):
            problems.append(f"D1 impact segment {impact.get('frames')} != impact strip {manifest.get('impactIndices')}")
        crop = impact.get("crop")
        if not crop or crop_ratio(tuple(crop)) > CROP_WIDE:
            problems.append(f"D1 impact segment crop {crop} ratio > {CROP_WIDE}")
    return problems


def dissipation_end(measured: dict | None) -> tuple[float, int]:
    """measureEnd() 的读数 → (终点时刻, 终点步)。量不到就报错，不回退到循环周期。"""
    if not measured:
        raise SheetError("page has no measureEnd() reading; refusing to fall back to the demo cycle")
    if measured.get("timeout") or measured.get("active") != 0:
        raise SheetError(f"dissipation end not reached within the safety limit: {measured}")
    casts = measured.get("casts")
    if casts is not None and casts != 1:
        raise SheetError(f"casts at dissipation want 1, got {casts}")
    return measured["time"], measured["steps"]


def check_end_after_frames(steps: list[int], end_step: int) -> None:
    """末帧不能晚于消散终点。等于终点是合法的：没有命中时间的示范均匀取帧，末帧就是终点步；之后照常核对残留。"""
    if steps and steps[-1] > end_step:
        raise SheetError(f"last frame step {steps[-1]} is after the end step {end_step}")


def residual_problem(tail: dict) -> str | None:
    """末帧之后的读数 → 问题描述；没有问题返回 None。

    tail：at = 终点步活跃数；maxActive = 终点后再走一个循环周期里的最大活跃数（下一发或残留都会让它 > 0）；
    casts / castsAfter = 示范自报的发数（示范不报时为 None）；effectPixels = 终点步和一个循环后相对基准帧的特效像素数。
    """
    problems = []
    if tail.get("at") != 0:
        problems.append("effects still active at the end step")
    if tail.get("maxActive") != 0:
        problems.append("effects (next cast or residue) within one cycle after the end")
    casts, after = tail.get("casts"), tail.get("castsAfter")
    if casts is not None and casts != 1:
        problems.append(f"casts {casts}, want 1")
    if after != casts:
        problems.append(f"casts changed after the end: {casts} -> {after}")
    pixels = tail.get("effectPixels") or []
    if not pixels or any(p != 0 for p in pixels):
        problems.append(f"effect pixels after the end: {pixels}")
    return f"residual after last frame: {'; '.join(problems)} {tail}" if problems else None


def classify_capture(requested_demo: str, requested_cam: str | None, actual: dict) -> str:
    """ok：请求与页面一致。param：未知示范或机位（退出码 2）。mismatch：回退后不一致（退出码 1）。"""
    if requested_cam is not None and requested_cam not in CAMS:
        return "param"
    if not actual.get("demoKnown", False) or not actual.get("camKnown", False):
        return "param"
    if actual.get("demo") != requested_demo or actual.get("cam") != requested_cam:
        return "mismatch"
    return "ok"


def output_is_inside_repo(path: Path) -> bool:
    """resolve() 会跟着符号链接走到最终路径。"""
    try:
        path.resolve().relative_to(ROOT.resolve())
        return True
    except ValueError:
        return False


def assert_outside_repo(path: Path) -> None:
    if output_is_inside_repo(path):
        raise EnvError(f"产物落在仓库内，拒绝写入：{path}")


def _q(x: float) -> float:
    return round(float(x), 6)


def _png_bytes(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, format="PNG", compress_level=3)
    return buf.getvalue()


def _save(im: Image.Image, path: Path) -> None:
    assert_outside_repo(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    assert_outside_repo(path)
    path.write_bytes(_png_bytes(im))


def _grid(images: list[Image.Image], cols: int, cell: tuple[int, int]) -> Image.Image:
    rows = math.ceil(len(images) / cols) if images else 1
    sheet = Image.new("RGB", (cols * cell[0], rows * cell[1]), (0, 0, 0))
    for i, im in enumerate(images):
        cell_im = im if im.size == cell else im.resize(cell, RESAMPLE)
        sheet.paste(cell_im, ((i % cols) * cell[0], (i // cols) * cell[1]))
    return sheet


def _stamp(cell: Image.Image, text: str) -> None:
    """左上角白字加深色描边（只用 ASCII）。"""
    draw = ImageDraw.Draw(cell)
    x, y = 4, 3
    for ox in (-1, 0, 1):
        for oy in (-1, 0, 1):
            if ox or oy:
                draw.text((x + ox, y + oy), text, fill=(0, 0, 0))
    draw.text((x, y), text, fill=(255, 255, 255))


def _label_sheet(images: list[Image.Image], steps: list[int]) -> Image.Image:
    cells = []
    for im, step in zip(images, steps):
        cell = im.resize(CELL, RESAMPLE)
        ms = js_round(step * 1000 / 60)
        _stamp(cell, f"#{step} {ms}")
        cells.append(cell)
    return _grid(cells, SHEET_COLS, CELL)


def _detail(images: list[Image.Image], segments: list[dict], steps: list[int]) -> Image.Image:
    """按段放大，总尺寸固定 DETAIL_SIZE：每段用自己的裁框，所有格同样大小（detail_grid）；
    格子按帧序依次排，每段从新的一格开始（不换行），左上角标「段名 #步号」区分段。"""
    order = [(seg, i) for seg in segments for i in (seg.get("frames") or [])]
    cols, _rows, cell_size = detail_grid(len(order))
    cw, ch = cell_size
    sheet = Image.new("RGB", DETAIL_SIZE, (0, 0, 0))
    for k, (seg, i) in enumerate(order):
        x, y, w, h = seg["crop"]
        cell = images[i].crop((x, y, x + w, y + h)).resize(cell_size, RESAMPLE)
        _stamp(cell, f"{seg['name']} #{steps[i]}")
        sheet.paste(cell, ((k % cols) * cw, (k // cols) * ch))
    return sheet


def _row(images: list[Image.Image], cell: tuple[int, int] = CELL) -> Image.Image:
    return _grid(images, len(images) or 1, cell)


def crop_ratio(box: tuple[int, int, int, int], w: int = FRAME_W, h: int = FRAME_H) -> float:
    return (box[2] * box[3]) / (w * h) if w and h else 1.0


def crop_is_wide(box: tuple[int, int, int, int], w: int = FRAME_W, h: int = FRAME_H) -> bool:
    return crop_ratio(box, w, h) > CROP_WIDE


def _qs(fx: str, seed: int, bg: str, cam: str | None, extra: str = "") -> str:
    parts = [f"fx={fx}", f"seed={seed}", f"bg={bg}", "tier=high", "hud=0", "meter=off", "paused=1", "once=1", "evidence=1"]
    if cam:
        parts.append(f"cam={cam}")
    if extra:
        parts.append(extra)
    return "&".join(parts)


def _crowd_steps(peak: int) -> list[int]:
    """峰值步前 1 帧、峰值、后 2 帧。峰值在 0 时改成 0..3。"""
    raw = [peak - 1, peak, peak + 1, peak + 2]
    out: list[int] = []
    prev = -1
    for s in raw:
        if s < 0:
            s = 0
        if s <= prev:
            s = prev + 1
        out.append(s)
        prev = s
    return out


class SheetError(RuntimeError):
    """页面、断言或脚本失败。退出码 1。"""


def _open(page, base: str, qs: str, console) -> dict:
    console.clear()
    page.goto(f"{base}/{LAB}?{qs}", wait_until="load")
    page.wait_for_function(
        "() => (window.__lab && window.__lab.ready && window.__vfx) || /初始化失败/.test(document.getElementById('status')?.textContent || '')",
        timeout=90000,
    )
    status = page.evaluate("() => document.getElementById('status')?.textContent || ''")
    if "初始化失败" in status:
        if _gpu_environment(status):
            raise EnvError(status)
        raise SheetError(status)
    page.wait_for_timeout(200)
    _page_errors(console)
    origin = page.evaluate(
        "() => ({ frame: __lab.director.steps, t: __lab.director.time, hitTime: __vfx.hitTime, endTime: __vfx.endTime, actual: __vfx.actual() })"
    )
    if origin["frame"] != 0:
        raise SheetError(f"paused load is not at frame 0: {origin}")
    return origin


def _force_canvas(page) -> None:
    page.evaluate("""() => {
      const c = document.querySelector('#view canvas');
      if (!c) return;
      c.style.width = '960px';
      c.style.height = '540px';
      c.style.border = '0';
      c.style.maxWidth = 'none';
      c.style.boxSizing = 'content-box';
    }""")


def _gpu_environment(text: str) -> bool:
    return is_gpu_environment(text)


def _page_errors(console) -> None:
    bad = [c for c in console.snapshot() if c.get("type") in ("error", "pageerror", "http")]
    if bad:
        raise SheetError(json.dumps(bad, ensure_ascii=False)[:500])


def _require_actual(origin: dict, fx: str, cam: str | None) -> None:
    actual = origin.get("actual") or {}
    kind = classify_capture(fx, cam, actual)
    if kind == "param":
        raise EnvError(f"bad param: requested demo={fx} cam={cam} actual={actual}")
    if kind == "mismatch":
        raise SheetError(f"requested demo={fx} cam={cam} but page applied {actual}")


def _shoot(page) -> Image.Image:
    _force_canvas(page)
    page.evaluate("async () => { await window.__vfx.lockCamera(); }")
    page.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")
    raw = page.locator("#view canvas").screenshot(type="png")
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    if im.size != (FRAME_W, FRAME_H):
        info = page.evaluate("""() => {
          const c = document.querySelector('#view canvas');
          return { buf: [c.width, c.height], dpr: window.devicePixelRatio };
        }""")
        raise SheetError(f"screenshot {im.size[0]}x{im.size[1]}, want {FRAME_W}x{FRAME_H}, canvas {info}")
    return im


def _step_to(page, target: int, current: int) -> int:
    delta = target - current
    if delta < 0:
        raise SheetError(f"step went backwards: {current} -> {target}")
    if delta == 0:
        return current
    info = page.evaluate("async (n) => await window.__vfx.step(n)", delta)
    if info["frame"] != target:
        raise SheetError(f"step landed on {info['frame']}, want {target}")
    return target


def _metrics_of(frames: list[Image.Image], baseline: Image.Image) -> list[dict]:
    out = []
    previous = baseline
    for fr in frames:
        m = frame_metrics(fr, baseline, previous)
        out.append(m)
        previous = fr
    return out


def _public_metrics(m: dict) -> dict:
    return {k: _q(m[k]) for k in (
        "effect_ratio", "bright_ratio", "near_white_ratio", "mean_rel_lum", "delta_rel_lum", "blocks_brighter_ratio"
    )}


def _probe_devices(page) -> None:
    """WebGPU 适配器和 WebGL2 上下文都拿不到才是环境问题。只有 WebGPU 没有时，实验室会退回 WebGL2。

    WebGL1 单独记下但不算可用后端（probe_environment_error）。WebGL1 用另一块画布测，一块画布只能建一种上下文。
    """
    page.goto("about:blank", wait_until="load")
    info = page.evaluate("""async () => {
      const out = { webgpu: false, webgl2: false, webgl1: false, detail: '' };
      const notes = [];
      if (navigator.gpu && navigator.gpu.requestAdapter) {
        try { out.webgpu = !!(await navigator.gpu.requestAdapter()); }
        catch (e) { notes.push(String(e && e.message || e)); }
      }
      if (!out.webgpu) notes.push('Unable to create WebGPU adapter');
      try { out.webgl2 = !!document.createElement('canvas').getContext('webgl2'); }
      catch (e) { notes.push(String(e && e.message || e)); }
      if (!out.webgl2) notes.push('Unable to create WebGL2 context');
      try { out.webgl1 = !!document.createElement('canvas').getContext('webgl'); }
      catch (e) { out.webgl1 = false; }
      out.detail = notes.join('; ');
      return out;
    }""")
    problem = probe_environment_error(info)
    if problem:
        raise EnvError(problem)


def _read_dissipation(page) -> dict | None:
    return page.evaluate("() => (window.__vfx.measureEnd ? window.__vfx.measureEnd() : null)")


def _capture_frames(page, base, qs, console, fx: str, cam: str | None) -> tuple[dict, Image.Image, list[Image.Image], list[int], list[str]]:
    origin = _open(page, base, qs, console)
    _require_actual(origin, fx, cam)
    # 所有示范都按导演层活跃数归零量终点（上限 3 个循环周期）。量的时候推进了导演，量完重新加载。
    end_time, end_step = dissipation_end(_read_dissipation(page))
    origin = _open(page, base, qs, console)
    _require_actual(origin, fx, cam)
    origin["endTime"] = end_time
    origin["endStep"] = end_step
    baseline = _shoot(page)
    # 会把角色吃掉的示范（D3 溶解，__vfx.consumes）：特效结束后角色本来就不在了，残留检查改和「角色藏起来的基准帧」比（第 0 步拍，拍完还原）；
    # 逐帧读数（本体框、特效占比）仍对第 0 步的原始基准帧算。其余示范两者是同一张
    residual_base = baseline
    origin["residualBaseline"] = "start"
    if page.evaluate("() => !!(window.__vfx && window.__vfx.consumes)"):
        if not page.evaluate("() => __vfx.hideSubject(true)"):
            raise SheetError("demo says it consumes its subject but has no hideSubject()")
        residual_base = _shoot(page)
        page.evaluate("() => __vfx.hideSubject(false)")
        origin["residualBaseline"] = "subject-hidden"
    th, te = origin["hitTime"], origin["endTime"]
    steps = frame_steps(th, te, 20)
    phases = frame_phases(th, 20)
    if len(steps) != 20 or steps != _strict(list(steps)):
        raise SheetError(f"frame plan is not 20 strictly increasing steps: {steps}")
    frames: list[Image.Image] = []
    current = 0
    for step in steps:
        current = _step_to(page, step, current)
        frames.append(_shoot(page))
    # 末帧之后：终点步没有活跃特效、画面回到基准；再走一个循环周期，活跃数一直为 0（没有下一发、没有残留），画面仍是基准。
    check_end_after_frames(steps, end_step)
    current = _step_to(page, end_step, current)
    tail = page.evaluate("() => ({ at: __lab.director.kernel.activeCount, casts: __vfx.casts() })")
    pixels = [effect_pixel_count(_shoot(page), residual_base)]
    tail.update(page.evaluate("""() => {
      const d = __lab.director;
      const n = Math.max(1, Math.round(__vfx.cycle * 60));
      let maxActive = 0;
      for (let i = 0; i < n; i++) { d.step(); if (d.kernel.activeCount > maxActive) maxActive = d.kernel.activeCount; }
      return { maxActive, castsAfter: __vfx.casts(), cycleSteps: n, stepAfter: d.steps };
    }"""))
    pixels.append(effect_pixel_count(_shoot(page), residual_base))
    tail["effectPixels"] = pixels
    problem = residual_problem(tail)
    if problem:
        raise SheetError(problem)
    _page_errors(console)
    return origin, baseline, frames, steps, phases


def _write_group(page, base, console, dest: Path, fx: str, seed: int, bg: str, cam: str | None) -> dict:
    assert_outside_repo(dest)
    origin, baseline, frames, steps, phases = _capture_frames(page, base, _qs(fx, seed, bg, cam), console, fx, cam)
    metrics = _metrics_of(frames, baseline)
    impact = strip_indices(phases)
    if len(impact) != 8:
        raise SheetError(f"impact strip wants 8 frames, got {len(impact)}")
    segments = segment_crops(metrics, phases)
    peak_i = peak_index(phases, [m["bright_ratio"] for m in metrics])
    peak_step = steps[peak_i]

    frames_dir = dest / "frames"
    for i, im in enumerate(frames):
        _save(im, frames_dir / f"{i:02d}.png")
    _save(baseline, dest / "baseline.png")
    _save(_label_sheet(frames, steps), dest / "sheet.png")
    _save(_detail(frames, segments, steps), dest / "detail.png")
    _save(frames[peak_i], dest / "peak.png")
    _save(frames[peak_i].resize((128, 72), RESAMPLE), dest / "peak_128.png")
    _save(_row([frames[i] for i in impact]), dest / "strip.png")

    for preset, filename in (("side", "side.png"), ("top", "top.png")):
        opened = _open(page, base, _qs(fx, seed, bg, preset), console)
        _require_actual(opened, fx, preset)
        _step_to(page, peak_step, 0)
        _save(_shoot(page), dest / filename)
        _page_errors(console)

    crowd_steps = _crowd_steps(peak_step)
    opened = _open(page, base, _qs(fx, seed, bg, cam, "crowd=3"), console)
    _require_actual(opened, fx, cam)
    current = 0
    crowd_frames = []
    for step in crowd_steps:
        current = _step_to(page, step, current)
        crowd_frames.append(_shoot(page))
    _page_errors(console)
    _save(_row(crowd_frames), dest / "crowd.png")

    actual = origin["actual"]
    manifest = {
        "demo": actual["demo"],
        "seed": seed,
        "bg": bg,
        "cam": actual["cam"],
        "tier": "high",
        "hitTime": origin["hitTime"],
        "endTime": origin["endTime"],
        "endStep": origin["endStep"],
        "residualBaseline": origin.get("residualBaseline", "start"),
        "peakIndex": peak_i,
        "peakStep": peak_step,
        "impactIndices": impact,
        "detailSegments": segments,
        "crowdSteps": crowd_steps,
        "frames": [
            {
                "index": i,
                "phase": phases[i],
                "step": steps[i],
                "ms": js_round(steps[i] * 1000 / 60),
                "file": f"frames/{i:02d}.png",
                "body_bbox": list(metrics[i]["body_bbox"]) if metrics[i]["body_bbox"] else None,
                **_public_metrics(metrics[i]),
            }
            for i in range(20)
        ],
    }
    manifest_path = dest / "manifest.json"
    assert_outside_repo(manifest_path)
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    return manifest


def _check_group(dest: Path) -> list[str]:
    problems = []
    for name, size in FILES.items():
        path = dest / name
        if not path.is_file():
            problems.append(f"missing {name}")
            continue
        with Image.open(path) as im:
            if im.size != size:
                problems.append(f"{name} size {im.size} want {size}")
    manifest_path = dest / "manifest.json"
    if not manifest_path.is_file():
        problems.append("missing manifest.json")
        return problems
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    frames = manifest.get("frames") or []
    if len(frames) != 20:
        problems.append(f"manifest frames {len(frames)}")
    steps = [f.get("step") for f in frames]
    if steps != sorted(steps) or len(set(steps)) != len(steps):
        problems.append(f"steps not strictly increasing: {steps}")
    # 三段覆盖全部帧、每帧本体落在所属段的框里、crop_wide 只标超 60% 的段、D1 冲击窗那段 <= 60%。
    problems.extend(segment_problems(manifest))
    blast = blast_window_problem(manifest)
    if blast:
        problems.append(blast)
    for i, frame in enumerate(frames):
        rel = frame.get("file")
        if not rel or not (dest / rel).is_file():
            problems.append(f"missing frame file {rel}")
        elif i < 20:
            with Image.open(dest / rel) as im:
                if im.size != (FRAME_W, FRAME_H):
                    problems.append(f"{rel} size {im.size}")
    return problems


def _sheet_bytes(page, base, console, fx, seed, bg, cam) -> bytes:
    _origin, _baseline, frames, steps, _phases = _capture_frames(page, base, _qs(fx, seed, bg, cam), console, fx, cam)
    return _png_bytes(_label_sheet(frames, steps))


def _default_out(demo: str) -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = Path(tempfile.gettempdir()) / "vfx-sheets" / demo / stamp
    n = 0
    while dest.exists():
        n += 1
        dest = Path(tempfile.gettempdir()) / "vfx-sheets" / demo / f"{stamp}-{n}"
    return dest


def run(args) -> dict:
    from _harness import EnvError, browser_session, ConsoleLog

    demo = args.demo.strip().lower()
    fx = demo.upper()
    if args.matrix:
        cam = args.cam or "action"
        groups = [(seed, bg, cam) for seed in (1, 2) for bg in ("dark", "scene")]
    else:
        groups = [(args.seed, args.bg, args.cam)]
    out = Path(args.out) if args.out else _default_out(demo)
    assert_outside_repo(out)
    out.mkdir(parents=True, exist_ok=True)
    written = []
    with browser_session(args.channel, False) as (browser, base, info):
        ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
        page = ctx.new_page()
        console = ConsoleLog(page)
        _probe_devices(page)
        try:
            for seed, bg, cam in groups:
                dest = out / f"seed{seed}-{bg}-{cam or 'default'}"
                manifest = _write_group(page, base, console, dest, fx, seed, bg, cam)
                peak = manifest["frames"][manifest["peakIndex"]]
                written.append({
                    "dir": str(dest),
                    "seed": seed,
                    "bg": bg,
                    "cam": cam or "default",
                    "peakStep": manifest["peakStep"],
                    "bright_ratio": peak["bright_ratio"],
                    "near_white_ratio": peak["near_white_ratio"],
                    "segments": [
                        {"name": s["name"], "frames": s["range"], "cropRatio": s["cropRatio"], "crop_wide": s["crop_wide"]}
                        for s in manifest["detailSegments"]
                    ],
                })
            if args.self_check:
                for seed, bg, cam in groups:
                    dest = out / f"seed{seed}-{bg}-{cam or 'default'}"
                    problems = _check_group(dest)
                    if problems:
                        raise SheetError(f"{dest.name}: " + "; ".join(problems))
                    again = _sheet_bytes(page, base, console, fx, seed, bg, cam)
                    first = (dest / "sheet.png").read_bytes()
                    if again != first:
                        raise SheetError(f"{dest.name}: sheet.png rerun is not byte-identical")
        finally:
            ctx.close()
        info_out = dict(info)
    return {"out": str(out.resolve()), "groups": written, "server": info_out}


def main() -> int:
    from _harness import EnvError

    ap = argparse.ArgumentParser(description="VFX lab contact sheets (Playwright, headless)")
    ap.add_argument("--demo", required=True, help="示范 id，例如 d1")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--bg", choices=["dark", "scene", "noon"], default="dark")
    ap.add_argument("--cam", default=None, help="机位。--matrix 缺省 action；否则缺省为页面默认机位")
    ap.add_argument("--out", default=None, help="输出目录。必须在仓库外。缺省为系统临时目录")
    ap.add_argument("--matrix", action="store_true", help="seed {1,2} × 背景 {dark, scene}")
    ap.add_argument("--self-check", action="store_true", help="核对文件、尺寸、步号，并重跑 sheet.png")
    ap.add_argument("--channel", default="chrome")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    try:
        out = run(args)
    except EnvError as e:
        print(json.dumps({"env_error": str(e)[:500]}, ensure_ascii=False))
        return 2
    except Exception as e:
        print(json.dumps({"error": f"{type(e).__name__}: {e}"[:800]}, ensure_ascii=False))
        return 1
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
