#!/usr/bin/env python3
"""vfx_budget_check.py —— three.js 3D 游戏特效预算静态审计（配合 game-vfx-budget）

零外部依赖（只用 Python 3 标准库）。读一份「特效预算 JSON」，按平台（mobile / pc）与
画质档（low / med / high）对照 DEFAULT_LIMITS，输出带 P0 / P1 / P2 分级的违规清单。

输入 JSON schema：

{
  "platform": "mobile" | "pc",          # 小写，其他值读取失败（退出 2）
  "tier": "low" | "med" | "high",
  "effects": [
    {
      "id": "sword_slash",              # 特效名
      "particles": 180,                 # 同屏粒子峰值（单个特效）
      "emitters": 3,                    # 发射器数
      "overdraw_layers": 2,             # 透明 overdraw 热点层数：第 N 高像素的层数，rasterized 计数（320×180 下 N = 64，按目标像素数
                                        #   等比缩放、至少 16；覆盖像素少于 N 时取覆盖区 p95；可选 overdraw_hot_area 只作参考，不判）
      "draw_calls": 6,                  # 该特效占用的 draw call
      "post_passes": 0,                 # 该特效额外引入的后处理 pass 数
      "texture_kb": 512,                # 该特效贴图显存合计（KB，压缩后）
      "duration_ms": 600,               # 时长
      "flash_times_ms": [0, 400],       # 【红线】闪光时间点（相对特效开始），用于 1 秒滑窗计数；没有闪光写 []
      "start_ms": 0,                    # 可选：在场景时间轴上的开始时刻；写了才参与场景级闪光合并
      "bright_coverage_pct": 6.5,       # 【红线】高亮像素屏占比峰值 %
      "fullscreen_flash": false,        # 【红线】是否全屏闪白（必须是 JSON 布尔）
      "has_low_tier_fallback": true     # 有没有 low 档降级版本
    }
  ],
  "scene": {
    "peak_concurrent_effects": 3,       # 同屏峰值特效数
    "global_particles": 520,            # 全局同屏粒子峰值
    "gpu_frame_ms": 12.0,               # GPU 帧耗时（峰值帧，ms）
    "frame_draw_calls": 120,            # 可选：整帧 draw call（renderer.info.render.calls）
    "bright_coverage_pct": 8.0          # 可选：整屏高亮占比峰值 %
  },
  "accessibility": {
    "reduced_flash": true,              # 减闪开关
    "reduced_motion": true              # 减动开关
  }
}

字段校验：
  - 红线字段（flash_times_ms / bright_coverage_pct / fullscreen_flash）缺失或类型错 → P1 `REDLINE_UNTESTED`（未测）
  - 其他数值字段类型错、NaN / Infinity、负数 → P1 `FIELD_INVALID`（未测）；缺失 → P1 `FIELD_UNTESTED`（未测），
    只有 duration_ms 缺失记 P2 `FIELD_MISSING`（没有对应上限）；scene 整个缺失或为空 → P1 `FIELD_UNTESTED`
  - effects 不是非空列表 → 读取失败（退出 2）
  - 字符串 "true" / "32" 不做宽松解析，一律按类型错处理

结论（status）：FAIL = 有 P0；INCOMPLETE = 没有 P0 但有未测项（不能判通过）；PASS = 其余。

规则码（分级）：
  P0 红线：VFX_LIGHT_POLLUTION · FLASH_RATE_EXCEEDED · FULLSCREEN_FLASH_FORBIDDEN
  NO_REDUCED_FLASH_TOGGLE：有闪光 / 全屏闪白却没有减闪开关时 P0（自定：减闪开关是光敏玩家唯一的自保手段），否则 P1
  性能类（超标 P1，超过 max(上限×1.5, 上限+1) 升 P0）：PARTICLE_BUDGET_EXCEEDED · GLOBAL_PARTICLE_POOL_OVERFLOW ·
          OVERDRAW_EXCEEDED · DRAW_CALL_EXCEEDED · POST_PASS_EXCEEDED · FRAME_TIME_EXCEEDED
  TEXTURE_MEM_EXCEEDED（超标 P2，同样规则升 P1）· NO_LOW_TIER_FALLBACK（P1）
  未测：REDLINE_UNTESTED（P1）· FIELD_INVALID（P1）· FIELD_UNTESTED（P1）
  P2：EMITTER_COUNT_EXCEEDED · CONCURRENT_EFFECTS_EXCEEDED · NO_REDUCED_MOTION_TOGGLE · FIELD_MISSING ·
      SCENE_FLASH_NOT_MERGED（多个特效有闪光但没全写 start_ms，场景级合并没做）

闪光计数：flash_times_ms 每个时间点算 1 次闪光；滑窗用闭区间 [t, t+1000ms]，
与 xianxia_array_hitfeel_budget.py 第 183 行（`t - first > 1000` 才出窗）同源。

用法：
  python vfx_budget_check.py --input budget.json [--format md|json]
  python vfx_budget_check.py --self-test [--format md|json]
退出码：0 PASS；1 FAIL 或 INCOMPLETE（不能放行；自测 FAIL 也是 1）；2 读取失败 / 参数错误。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from typing import Any

# ---------------------------------------------------------------------------
# 红线常量（与平台、画质档无关）
# 出处：game-dev-guide/skills/game-action-xianxia/scripts/xianxia_array_hitfeel_budget.py 的 DEFAULT_LIMITS；
# game-vfx-eval/scripts/vfx_probe.py 存同源副本（技能目录自包含，不跨技能 import）。
# ---------------------------------------------------------------------------
RED_LINES = {
    "max_vfx_screen_coverage_pct": 10.0,  # xianxia max_vfx_screen_coverage_pct：高亮 VFX 屏占比 <= 10%
    "max_flashes_per_sec": 3,             # xianxia max_flashes_per_sec：1 秒滑窗闪光 <= 3 次（WCAG 2.3.1）
    "fullscreen_flash_forbidden": True,   # xianxia 文档「严禁全屏白闪」
}
FLASH_WINDOW_MS = 1000.0                  # WCAG 2.3.1 的「任意 1 秒」，闭区间

# ---------------------------------------------------------------------------
# 平台 × 画质档上限
# high 档 = 平台默认预算起点：TA 平台默认表（见 references/budget-tiers.md 开头）
#   draw call 移动 <=150 / PC <=2000；单特效同屏粒子 <=200 / <=1000；透明 overdraw <=3 层 / <=5 层。
# low 档粒子 = high 的一半：TA 表「low 档数量减半」（原文只针对透明粒子）。
#   draw call、贴图、发射器的 low 档减半是【自定】：沿用粒子减半的比例，待 P3 校准。
# med 档 = high 的 75%：【自定】，low 与 high 的线性中点，留 25% 给中端机降频与场景其余负载。
# 贴图：TA 表原文是「单张贴图 <=1024² / <=2048²」；本脚本按【单特效贴图合计 KB】判，
#   口径不同于原文（自定）：上限 = 一张满尺寸贴图按 8bpp 压缩（ASTC 4x4 / BC7）折算的 KB。
# 其余项（每特效 draw call、后处理 pass、发射器、并发特效、GPU 帧耗时）均为自定，出处写在行尾。
# ---------------------------------------------------------------------------
DEFAULT_LIMITS: dict[str, dict[str, dict[str, float]]] = {
    "mobile": {
        "high": {
            "max_effect_particles": 200,        # TA 表 单特效同屏粒子 <=200
            "max_concurrent_effects": 4,        # 自定：同屏 4 个主特效（受击 + 技能 + 环境 + 拾取），待 P3 校准
            "max_global_particles": 800,        # 自定：单特效上限 × 并发特效数（200 × 4）
            "max_overdraw_layers": 3,           # TA 表 透明 overdraw <=3 层
            "max_frame_draw_calls": 150,        # TA 表 每帧 draw call <=150
            "max_effect_draw_calls": 15,        # 自定：单特效不超过整帧 draw call 的 10%
            "max_post_passes": 2,               # 自定：移动端特效最多额外 2 个 pass（如 bloom + 色差），待 P3 校准
            "max_effect_texture_kb": 1024,      # 自定口径：TA 表 单张 1024² × 8bpp 折算
            "max_emitters_per_effect": 4,       # 自定：每发射器至少 1 次 draw，限 4 个以守 draw call 预算
            "max_gpu_frame_ms": 16.7,           # 自定：60fps 帧预算 1000/60
        },
        "med": {
            "max_effect_particles": 150,        # 自定：high × 0.75
            "max_concurrent_effects": 4,        # 同 high
            "max_global_particles": 600,        # 150 × 4
            "max_overdraw_layers": 3,           # 自定：3 × 0.75 = 2.25，取 3（层数按特效最少叠层需求不降）
            "max_frame_draw_calls": 112,        # 自定：150 × 0.75（向下取整）
            "max_effect_draw_calls": 11,        # 整帧的 10%（向下取整）
            "max_post_passes": 1,               # 自定：中档只留 bloom
            "max_effect_texture_kb": 768,       # 自定：1024 × 0.75
            "max_emitters_per_effect": 3,       # 自定：4 × 0.75
            "max_gpu_frame_ms": 16.7,           # 60fps
        },
        "low": {
            "max_effect_particles": 100,        # TA 表 low 档粒子减半：200 / 2
            "max_concurrent_effects": 3,        # 自定：低档砍掉一个环境特效
            "max_global_particles": 300,        # 100 × 3
            "max_overdraw_layers": 2,           # 自定：3 / 2 = 1.5，取 2（1 层无法做加色叠光）
            "max_frame_draw_calls": 75,         # 自定：沿用粒子减半比例 150 / 2
            "max_effect_draw_calls": 7,         # 整帧的 10%（向下取整）
            "max_post_passes": 0,               # 自定：低档关后处理，高亮改用加色粒子
            "max_effect_texture_kb": 512,       # 自定：沿用粒子减半比例 1024 / 2
            "max_emitters_per_effect": 2,       # 自定：沿用粒子减半比例 4 / 2
            "max_gpu_frame_ms": 33.3,           # 自定：低端移动机目标 30fps，1000/30
        },
    },
    "pc": {
        "high": {
            "max_effect_particles": 1000,       # TA 表 单特效同屏粒子 <=1000
            "max_concurrent_effects": 4,        # 自定，待 P3 校准
            "max_global_particles": 4000,       # 1000 × 4
            "max_overdraw_layers": 5,           # TA 表 透明 overdraw <=5 层
            "max_frame_draw_calls": 2000,       # TA 表 每帧 draw call <=2000
            "max_effect_draw_calls": 200,       # 自定：整帧的 10%
            "max_post_passes": 6,               # 自定：bloom / 色差 / 径向模糊 / 热扭曲 / 暗角 / 调色，待 P3 校准
            "max_effect_texture_kb": 4096,      # 自定口径：TA 表 单张 2048² × 8bpp 折算
            "max_emitters_per_effect": 8,       # 自定
            "max_gpu_frame_ms": 16.7,           # 自定：60fps
        },
        "med": {
            "max_effect_particles": 750,        # 自定：high × 0.75
            "max_concurrent_effects": 4,
            "max_global_particles": 3000,       # 750 × 4
            "max_overdraw_layers": 4,           # 自定：5 × 0.75 = 3.75，取 4
            "max_frame_draw_calls": 1500,       # 自定：2000 × 0.75
            "max_effect_draw_calls": 150,       # 整帧的 10%
            "max_post_passes": 4,               # 自定
            "max_effect_texture_kb": 3072,      # 自定：4096 × 0.75
            "max_emitters_per_effect": 6,       # 自定：8 × 0.75
            "max_gpu_frame_ms": 16.7,
        },
        "low": {
            "max_effect_particles": 500,        # TA 表 low 档粒子减半：1000 / 2
            "max_concurrent_effects": 3,        # 自定
            "max_global_particles": 1500,       # 500 × 3
            "max_overdraw_layers": 3,           # 自定：5 / 2 = 2.5，取 3
            "max_frame_draw_calls": 1000,       # 自定：沿用粒子减半比例 2000 / 2
            "max_effect_draw_calls": 100,       # 整帧的 10%
            "max_post_passes": 2,               # 自定
            "max_effect_texture_kb": 2048,      # 自定：沿用粒子减半比例 4096 / 2
            "max_emitters_per_effect": 4,       # 自定：沿用粒子减半比例 8 / 2
            "max_gpu_frame_ms": 16.7,           # 自定：PC 低档仍守 60fps
        },
    },
}

ESCALATE_RATIO = 1.5  # 超过 max(上限 × 1.5, 上限 + 1) 时严重度升一级（上限为 0 时超 1 个不升）
SEVERITY_ORDER = ("P0", "P1", "P2")
UNTESTED_CODES = {"REDLINE_UNTESTED", "FIELD_INVALID", "FIELD_UNTESTED"}
OPTIONAL_NUM_FIELDS = {"duration_ms"}  # 只作说明，没有对应上限

EFFECT_NUM_FIELDS = (
    "particles", "emitters", "overdraw_layers", "draw_calls", "post_passes", "texture_kb", "duration_ms",
)


class InputError(ValueError):
    """输入结构无法审计（平台 / 档位非法、effects 不是列表等）。"""


def _issue(severity: str, code: str, where: str, message: str) -> dict[str, str]:
    return {"severity": severity, "code": code, "where": where, "message": message}


def _escalate(severity: str) -> str:
    idx = SEVERITY_ORDER.index(severity)
    return SEVERITY_ORDER[max(0, idx - 1)]


def _over(value: float, limit: float, base: str) -> str | None:
    """超标返回严重度（超过 max(上限×1.5, 上限+1) 升一级），未超标返回 None。"""
    if value <= limit:
        return None
    if value > max(limit * ESCALATE_RATIO, limit + 1):
        return _escalate(base)
    return base


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def max_flashes_in_window(times_ms: list[float], window_ms: float = FLASH_WINDOW_MS) -> int:
    """任意闭区间 [t, t+window_ms] 内的最大闪光次数（与 xianxia 脚本 `t - first > 1000` 出窗同源）。"""
    ts = sorted(float(t) for t in times_ms)
    best, lo = 0, 0
    for hi, t in enumerate(ts):
        while t - ts[lo] > window_ms:
            lo += 1
        best = max(best, hi - lo + 1)
    return best


def resolve_limits(platform: str, tier: str) -> dict[str, float]:
    if platform not in DEFAULT_LIMITS:
        raise InputError(f"platform 必须是 {sorted(DEFAULT_LIMITS)}（小写），收到 {platform!r}")
    if tier not in DEFAULT_LIMITS[platform]:
        raise InputError(f"tier 必须是 {sorted(DEFAULT_LIMITS[platform])}（小写），收到 {tier!r}")
    return dict(DEFAULT_LIMITS[platform][tier])


def _num(obj: dict[str, Any], key: str, where: str, issues: list[dict[str, str]]) -> float | None:
    """读非负有限数值。缺失 → P1 FIELD_UNTESTED（duration_ms 只记 P2 FIELD_MISSING）；类型错 / 非有限 / 负数 → P1 FIELD_INVALID。"""
    if key not in obj:
        if key not in OPTIONAL_NUM_FIELDS:
            issues.append(_issue("P1", "FIELD_UNTESTED", where, f"缺少数值字段 `{key}`，该项未测"))
            return None
        issues.append(_issue("P2", "FIELD_MISSING", where, f"缺少数值字段 `{key}`，该项不检查"))
        return None
    val = obj[key]
    if not _is_num(val) or val < 0:
        issues.append(_issue("P1", "FIELD_INVALID", where,
                             f"`{key}` = {val!r} 不是非负有限数值，该项未测"))
        return None
    return float(val)


def _check_count(issues: list[dict[str, str]], code: str, base: str, where: str,
                 label: str, value: float | None, limit: float) -> None:
    if value is None:
        return
    sev = _over(value, limit, base)
    if sev:
        issues.append(_issue(sev, code, where, f"{label} {value:g} > 上限 {limit:g}"))


def _redline_untested(issues: list[dict[str, str]], where: str, key: str, val: Any, want: str) -> None:
    state = "缺失" if val is _MISSING else f"= {val!r} 类型错"
    issues.append(_issue("P1", "REDLINE_UNTESTED", where, f"红线字段 `{key}` {state}（应为{want}），该红线未测"))


_MISSING = object()


def audit(data: dict[str, Any]) -> list[dict[str, str]]:
    """主判定函数：返回违规清单（每条含 severity / code / where / message）。"""
    lim = resolve_limits(str(data.get("platform")), str(data.get("tier")))
    effects = data.get("effects")
    if not isinstance(effects, list) or not effects:
        raise InputError("effects 必须是非空列表")
    issues: list[dict[str, str]] = []
    scene = data.get("scene")
    if not isinstance(scene, dict) or not scene:
        issues.append(_issue("P1", "FIELD_UNTESTED", "scene", "缺少 scene 对象或内容为空，场景级检查未测"))
        scene = {}
    acc = data.get("accessibility") if isinstance(data.get("accessibility"), dict) else {}

    max_cov = RED_LINES["max_vfx_screen_coverage_pct"]
    max_fps = RED_LINES["max_flashes_per_sec"]
    any_flash = False
    total_post = 0.0
    scene_flashes: list[float] = []
    flashing_effects = 0
    flashing_with_start = 0

    for idx, fx in enumerate(effects):
        if not isinstance(fx, dict):
            raise InputError(f"effects[{idx}] 必须是对象")
        where = f"effect `{fx.get('id', f'#{idx}')}`"
        v = {k: _num(fx, k, where, issues) for k in EFFECT_NUM_FIELDS}
        _check_count(issues, "PARTICLE_BUDGET_EXCEEDED", "P1", where, "同屏粒子",
                     v["particles"], lim["max_effect_particles"])
        _check_count(issues, "EMITTER_COUNT_EXCEEDED", "P2", where, "发射器数",
                     v["emitters"], lim["max_emitters_per_effect"])
        _check_count(issues, "OVERDRAW_EXCEEDED", "P1", where, "透明 overdraw 层数",
                     v["overdraw_layers"], lim["max_overdraw_layers"])
        _check_count(issues, "DRAW_CALL_EXCEEDED", "P1", where, "单特效 draw call",
                     v["draw_calls"], lim["max_effect_draw_calls"])
        _check_count(issues, "TEXTURE_MEM_EXCEEDED", "P2", where, "贴图 KB",
                     v["texture_kb"], lim["max_effect_texture_kb"])
        total_post += v["post_passes"] or 0.0

        # 红线 1：高亮屏占比
        cov = fx.get("bright_coverage_pct", _MISSING)
        if not _is_num(cov) or cov < 0:
            _redline_untested(issues, where, "bright_coverage_pct", cov, "非负数值 %")
        elif cov > max_cov:
            issues.append(_issue("P0", "VFX_LIGHT_POLLUTION", where, f"高亮屏占比 {cov:g}% > {max_cov:g}%"))

        # 红线 2：闪光频率
        times = fx.get("flash_times_ms", _MISSING)
        if not isinstance(times, list) or not all(_is_num(t) for t in times):
            _redline_untested(issues, where, "flash_times_ms", times, "数值列表，没有闪光写 []")
        elif times:
            any_flash = True
            flashing_effects += 1
            peak = max_flashes_in_window(times)
            if peak > max_fps:
                issues.append(_issue("P0", "FLASH_RATE_EXCEEDED", where,
                                     f"1 秒滑窗（闭区间）闪光 {peak} 次 > {max_fps} 次（WCAG 2.3.1）"))
            start = fx.get("start_ms")
            if _is_num(start):
                flashing_with_start += 1
                scene_flashes.extend(float(start) + float(t) for t in times)

        # 红线 3：全屏闪白
        ff = fx.get("fullscreen_flash", _MISSING)
        if not isinstance(ff, bool):
            _redline_untested(issues, where, "fullscreen_flash", ff, " JSON 布尔 true / false")
        elif ff:
            any_flash = True
            issues.append(_issue("P0", "FULLSCREEN_FLASH_FORBIDDEN", where,
                                 "全屏闪白属红线，改为局部高亮 + 轻度压暗"))

        if fx.get("has_low_tier_fallback") is not True:
            issues.append(_issue("P1", "NO_LOW_TIER_FALLBACK", where,
                                 "没有 low 档降级版本（粒子减半 / 关后处理）"))

    # 场景级
    sw = "scene"
    if scene_flashes:
        peak = max_flashes_in_window(scene_flashes)
        if peak > max_fps:
            issues.append(_issue("P0", "FLASH_RATE_EXCEEDED", sw,
                                 f"带 start_ms 的特效合并后 1 秒滑窗闪光 {peak} 次 > {max_fps} 次"))
    if flashing_effects >= 2 and flashing_with_start < flashing_effects:
        issues.append(_issue("P2", "SCENE_FLASH_NOT_MERGED", sw,
                             f"{flashing_effects} 个特效有闪光，只有 {flashing_with_start} 个写了 start_ms，"
                             "场景级闪光合并未做"))
    if scene:
        _check_count(issues, "CONCURRENT_EFFECTS_EXCEEDED", "P2", sw, "同屏峰值特效数",
                     _num(scene, "peak_concurrent_effects", sw, issues), lim["max_concurrent_effects"])
        _check_count(issues, "GLOBAL_PARTICLE_POOL_OVERFLOW", "P1", sw, "全局同屏粒子",
                     _num(scene, "global_particles", sw, issues), lim["max_global_particles"])
        _check_count(issues, "FRAME_TIME_EXCEEDED", "P1", sw, "GPU 帧耗时 ms",
                     _num(scene, "gpu_frame_ms", sw, issues), lim["max_gpu_frame_ms"])
        if "frame_draw_calls" in scene:
            _check_count(issues, "DRAW_CALL_EXCEEDED", "P1", sw, "整帧 draw call",
                         _num(scene, "frame_draw_calls", sw, issues), lim["max_frame_draw_calls"])
        if "bright_coverage_pct" in scene:
            cov = scene["bright_coverage_pct"]
            if not _is_num(cov) or cov < 0:
                _redline_untested(issues, sw, "bright_coverage_pct", cov, "非负数值 %")
            elif cov > max_cov:
                issues.append(_issue("P0", "VFX_LIGHT_POLLUTION", sw, f"整屏高亮占比 {cov:g}% > {max_cov:g}%"))
    _check_count(issues, "POST_PASS_EXCEEDED", "P1", sw, "特效后处理 pass 合计",
                 total_post, lim["max_post_passes"])

    # 无障碍
    aw = "accessibility"
    if acc.get("reduced_flash") is not True:
        sev = "P0" if any_flash else "P1"   # 自定：有闪光却无减闪开关定 P0
        issues.append(_issue(sev, "NO_REDUCED_FLASH_TOGGLE", aw,
                             "没有减闪开关" + ("（且存在闪光特效）" if any_flash else "")))
    if acc.get("reduced_motion") is not True:
        issues.append(_issue("P2", "NO_REDUCED_MOTION_TOGGLE", aw, "没有减动开关（震屏 / 径向模糊 / 镜头冲击）"))
    return issues


def status_of(issues: list[dict[str, str]]) -> str:
    """结论：FAIL（有 P0）/ INCOMPLETE（有未测项，不能判通过）/ PASS。"""
    if any(i["severity"] == "P0" for i in issues):
        return "FAIL"
    if any(i["code"] in UNTESTED_CODES for i in issues):
        return "INCOMPLETE"
    return "PASS"


# ---------------------------------------------------------------------------
# 自测样例
# ---------------------------------------------------------------------------
GOOD_SAMPLE: dict[str, Any] = {
    "platform": "mobile",
    "tier": "high",
    "effects": [
        {
            "id": "sword_slash", "particles": 160, "emitters": 3, "overdraw_layers": 2,
            "draw_calls": 5, "post_passes": 1, "texture_kb": 512, "duration_ms": 450,
            "flash_times_ms": [0, 420], "start_ms": 0, "bright_coverage_pct": 6.0,
            "fullscreen_flash": False, "has_low_tier_fallback": True,
        },
        {
            "id": "hit_spark", "particles": 60, "emitters": 2, "overdraw_layers": 2,
            "draw_calls": 3, "post_passes": 0, "texture_kb": 256, "duration_ms": 200,
            "flash_times_ms": [0], "start_ms": 400, "bright_coverage_pct": 2.5,
            "fullscreen_flash": False, "has_low_tier_fallback": True,
        },
    ],
    "scene": {
        "peak_concurrent_effects": 3, "global_particles": 420, "gpu_frame_ms": 13.5,
        "frame_draw_calls": 110, "bright_coverage_pct": 8.0,
    },
    "accessibility": {"reduced_flash": True, "reduced_motion": True},
}

BAD_SAMPLE: dict[str, Any] = {
    "platform": "mobile",
    "tier": "high",
    "effects": [
        {
            "id": "ultimate_nova", "particles": 450, "emitters": 7, "overdraw_layers": 6,
            "draw_calls": 28, "post_passes": 3, "texture_kb": 2048, "duration_ms": 1200,
            "flash_times_ms": [0, 150, 300, 450, 600], "bright_coverage_pct": 32.0,
            "fullscreen_flash": True, "has_low_tier_fallback": False,
        },
        {
            "id": "ambient_embers", "particles": 150, "emitters": 2, "overdraw_layers": 2,
            "draw_calls": 4, "post_passes": 0, "texture_kb": 256, "duration_ms": 5000,
            "flash_times_ms": [], "bright_coverage_pct": 1.0,
            "fullscreen_flash": False, "has_low_tier_fallback": True,
        },
    ],
    "scene": {
        "peak_concurrent_effects": 6, "global_particles": 1400, "gpu_frame_ms": 28.0,
        "frame_draw_calls": 240,
    },
    "accessibility": {"reduced_flash": False, "reduced_motion": False},
}

EXPECTED_BAD_CODES = {
    "PARTICLE_BUDGET_EXCEEDED", "GLOBAL_PARTICLE_POOL_OVERFLOW",
    "OVERDRAW_EXCEEDED", "DRAW_CALL_EXCEEDED", "POST_PASS_EXCEEDED",
    "TEXTURE_MEM_EXCEEDED", "FRAME_TIME_EXCEEDED",
    "VFX_LIGHT_POLLUTION", "FLASH_RATE_EXCEEDED", "FULLSCREEN_FLASH_FORBIDDEN",
    "NO_LOW_TIER_FALLBACK", "NO_REDUCED_FLASH_TOGGLE",
    "EMITTER_COUNT_EXCEEDED", "CONCURRENT_EFFECTS_EXCEEDED", "NO_REDUCED_MOTION_TOGGLE",
}
# 红线必须是 P0
EXPECTED_P0_CODES = {
    "VFX_LIGHT_POLLUTION", "FLASH_RATE_EXCEEDED", "FULLSCREEN_FLASH_FORBIDDEN", "NO_REDUCED_FLASH_TOGGLE",
}


def render(issues: list[dict[str, str]], fmt: str, title: str, limits: dict[str, float] | None = None) -> str:
    p0 = sum(1 for i in issues if i["severity"] == "P0")
    untested = sum(1 for i in issues if i["code"] in UNTESTED_CODES)
    status = status_of(issues)
    if fmt == "json":
        return json.dumps({"title": title, "status": status, "p0": p0, "untested": untested,
                           "limits": limits, "red_lines": RED_LINES, "issues": issues},
                          ensure_ascii=False, indent=2)
    lines = [f"### {title}", ""]
    if limits:
        lines.append("上限：" + " · ".join(f"`{k}`={v}" for k, v in limits.items()))
        lines.append("")
    if not issues:
        lines.append("无问题。")
        return "\n".join(lines)
    lines += ["| 级别 | 代码 | 位置 | 说明 |", "|---|---|---|---|"]
    for i in sorted(issues, key=lambda x: SEVERITY_ORDER.index(x["severity"])):
        lines.append(f"| {i['severity']} | `{i['code']}` | {i['where']} | {i['message']} |")
    note = {"FAIL": "", "INCOMPLETE": "，有未测项，不能判通过", "PASS": ""}[status]
    lines += ["", f"结论：{status}（P0 {p0} 条，未测 {untested} 条，共 {len(issues)} 条{note}）"]
    return "\n".join(lines)


def _fx(**over: Any) -> dict[str, Any]:
    base = dict(GOOD_SAMPLE["effects"][1])
    base.pop("start_ms", None)
    base.update(over)
    return base


def _sample(effects: list[dict[str, Any]], platform: str = "mobile", tier: str = "high") -> dict[str, Any]:
    d = json.loads(json.dumps(GOOD_SAMPLE))
    d.update(platform=platform, tier=tier, effects=effects)
    return d


def extra_cases() -> list[tuple[str, dict[str, Any], Any]]:
    """附加用例：(名称, 输入, 断言函数(issues) -> bool)。"""
    def has(code: str, where: str | None = None, sev: str | None = None):
        return lambda iss: any(i["code"] == code and (where is None or i["where"] == where)
                               and (sev is None or i["severity"] == sev) for i in iss)

    def not_pass(iss):
        return status_of(iss) != "PASS"

    return [
        ("字段缺失报 FIELD_MISSING", _sample([{"id": "bare"}]), has("FIELD_MISSING")),
        ("性能字段缺失标未测且不判通过",
         _sample([{k: v for k, v in _fx().items() if k not in ("particles", "overdraw_layers")}]),
         lambda iss: sum(i["code"] == "FIELD_UNTESTED" for i in iss) == 2 and status_of(iss) == "INCOMPLETE"),
        ("缺 scene 标未测且不判通过",
         {k: v for k, v in _sample([_fx()]).items() if k != "scene"},
         lambda iss: all(has("FIELD_UNTESTED", where="scene", sev="P1")(x) and status_of(x) == "INCOMPLETE"
                         for x in (iss, audit({**_sample([_fx()]), "scene": {}})))),
        ("只缺 duration_ms 仍可通过",
         _sample([{k: v for k, v in _fx().items() if k != "duration_ms"}]),
         lambda iss: has("FIELD_MISSING", sev="P2")(iss) and status_of(iss) == "PASS"),
        ("红线字段缺失标未测且不判通过",
         _sample([{k: v for k, v in _fx().items() if k not in ("flash_times_ms", "bright_coverage_pct")}]),
         lambda iss: has("REDLINE_UNTESTED", sev="P1")(iss) and not_pass(iss)),
        ("红线字段字符串标未测且不判通过",
         _sample([_fx(fullscreen_flash="true", bright_coverage_pct="32")]),
         lambda iss: has("REDLINE_UNTESTED", sev="P1")(iss) and not_pass(iss)),
        ("性能字段非数值 / NaN / 负数标未测",
         _sample([_fx(particles="5000"), _fx(id="n", particles=float("nan")), _fx(id="neg", draw_calls=-1)]),
         lambda iss: sum(i["code"] == "FIELD_INVALID" for i in iss) == 3 and not_pass(iss)),
        ("带 start_ms 的特效合并后场景级闪光超限",
         _sample([_fx(id="a", flash_times_ms=[0, 500], start_ms=0),
                  _fx(id="b", flash_times_ms=[0, 500], start_ms=200)]),
         has("FLASH_RATE_EXCEEDED", where="scene")),
        ("不带 start_ms 不合并，只给 P2 提示",
         _sample([_fx(id="a", flash_times_ms=[0, 500]), _fx(id="b", flash_times_ms=[0, 500])]),
         lambda iss: not has("FLASH_RATE_EXCEEDED")(iss) and has("SCENE_FLASH_NOT_MERGED", sev="P2")(iss)
         and status_of(iss) == "PASS"),
        ("上限为 0 时超 1 个只报 P1",
         _sample([_fx(post_passes=1)], tier="low"),
         has("POST_PASS_EXCEEDED", sev="P1")),
    ]


def self_test(fmt: str) -> int:
    good = audit(GOOD_SAMPLE)
    bad = audit(BAD_SAMPLE)
    bad_codes = {i["code"] for i in bad}
    bad_p0 = {i["code"] for i in bad if i["severity"] == "P0"}
    missing = sorted(EXPECTED_BAD_CODES - bad_codes)
    p0_missing = sorted(EXPECTED_P0_CODES - bad_p0)
    # 边界：闭区间 [t, t+1000]，与 xianxia_array_hitfeel_budget.py 同源（相差恰好 1000ms 也算同窗）
    window_ok = (max_flashes_in_window([0, 300, 600]) == 3
                 and max_flashes_in_window([0, 333, 666, 1000]) == 4
                 and max_flashes_in_window([0, 300, 600, 1001]) == 3
                 and max_flashes_in_window([600, 0, 300, 300]) == 4)
    extra = []
    for name, data, check in extra_cases():
        try:
            passed = bool(check(audit(data)))
        except Exception as exc:  # 红灯阶段可能直接抛错，记为失败
            passed = False
            name = f"{name}（异常 {type(exc).__name__}）"
        extra.append((name, passed))
    extra_bad = [n for n, ok_ in extra if not ok_]
    ok = (not good and status_of(good) == "PASS" and status_of(bad) == "FAIL"
          and not missing and not p0_missing and window_ok and not extra_bad)
    hit = len(EXPECTED_BAD_CODES) - len(missing)
    if fmt == "json":
        print(json.dumps({"self_test": "PASS" if ok else "FAIL", "good_issues": len(good),
                          "bad_issues": len(bad), "bad_codes_hit": hit,
                          "bad_codes_expected": len(EXPECTED_BAD_CODES), "missing": missing,
                          "p0_missing": p0_missing, "window_boundary_ok": window_ok,
                          "extra_cases": dict(extra)}, ensure_ascii=False, indent=2))
    else:
        print(render(good, "md", "合规样例（期望 0 个问题）"))
        print()
        print(render(bad, "md", "缺陷样例"))
        print()
        for n, ok_ in extra:
            print(f"- 附加用例 {'OK ' if ok_ else 'BAD'} {n}")
        print()
        print(f"自测：{'PASS' if ok else 'FAIL'} · 合规样例 {len(good)} 个问题 · "
              f"缺陷代码命中 {hit}/{len(EXPECTED_BAD_CODES)} · 滑窗边界 {'OK' if window_ok else 'BAD'} · "
              f"附加用例 {len(extra) - len(extra_bad)}/{len(extra)}"
              + (f" · 漏检 {missing}" if missing else "")
              + (f" · 应为 P0 未达 {p0_missing}" if p0_missing else ""))
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8")
            except (AttributeError, ValueError):
                pass
    p = argparse.ArgumentParser(description="three.js 3D 游戏特效预算静态审计（分平台、分三档）")
    p.add_argument("--input", help="特效预算 JSON 路径")
    p.add_argument("--self-test", action="store_true", help="用内置合规 / 缺陷样例自测")
    p.add_argument("--format", choices=["md", "json"], default="md")
    args = p.parse_args(argv)
    if args.self_test:
        return self_test(args.format)
    if not args.input:
        p.print_help()
        return 2
    try:
        with open(args.input, encoding="utf-8-sig") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            raise InputError("顶层必须是 JSON 对象")
        limits = resolve_limits(str(data.get("platform")), str(data.get("tier")))
        issues = audit(data)
    except (OSError, json.JSONDecodeError, InputError) as exc:
        print(f"读取失败：{exc}", file=sys.stderr)
        return 2
    title = f"预算审计：{args.input}（{data.get('platform')} / {data.get('tier')}）"
    print(render(issues, args.format, title, limits))
    return 0 if status_of(issues) == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
