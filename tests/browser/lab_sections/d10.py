"""lab_check 第 20 节：D10 溪流冲刷石块（程序化河槽 + 水面）（FLUID-DESIGN v1.6 §13 / §14.2，ART-D10）。

严禁在任何位置导入 lab_check（含函数体内与 importlib）；所有工具通过参数 lc 调用。
共用量法统一调用 lab_sections.common。
"""
from __future__ import annotations

import io
import json
import math
import time
from pathlib import Path

from PIL import Image, ImageChops

from . import common

KEY = "D10"
NUM = 20

D10_CYCLE_S = 8.0
D10_SIM_S = 8.1
D10_QS = "fx=D10&tier=high&seed=7&paused=1&hud=0"
D10_BRIGHT_LIMIT_PCT = 8.0
D10_GLINT_AREA_MAX_PCT = 0.5
D10_FOAM_NOON_WEBER_MIN = 0.35
D10_OD_LIMIT = {"high": 4, "med": 3, "low": 2}
D10_RESIDUAL_MAX = {"high": 0.54, "med": 0.54, "low": 0.71}
D10_GOLDEN_TIMES = (0.5, 2.5, 3.5, 5.3, 6.5)
D10_PARITY_TIMES = (0.5, 2.5, 5.3, 6.5)
# WebGPU 金标（?fx=D10&tier=high&seed=7&paused=1&hud=0，5 个关键节拍时刻）
D10_GOLDEN: dict[str, tuple[str, float]] = {
    "0.5": ("8f2da17a", 0.0163),
    "2.5": ("26cdb9fc", 0.019),
    "3.5": ("89516d2d", 0.0244),
    "5.3": ("591b803e", 0.0271),
    "6.5": ("fb593550", 0.0081),
}

D10_MOBILE_NOTE = (
    "移动端降级路线：low 档关闭折射扰动网格、河床焦散贴花与涡量约束，"
    "按每米 12.5 格（100×40 速度、200×80 状态，30 Hz，1330 KB RT）运行，水珠降至 12 颗，"
    "overdraw ≤ 2 且显存与每步 pass 留足余量。"
)

JS_SEEK_SHOT = """async (t) => {
  __lab.seek(t);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo();
}"""

JS_STEP_TO_SHOT = """async (targetT) => {
  const cur = __lab.director.time;
  const dn = Math.round((targetT - cur) * 60);
  if (dn < 0) __lab.seek(targetT);
  else if (dn > 0) await __vfx.step(dn);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo();
}"""

JS_STEP_CAPTURE = """async (o) => {
  __lab.seek(0);
  const out = [];
  for (const t of o.ts) {
    const cur = __lab.director.time;
    const dn = Math.round((t - cur) * 60);
    if (dn < 0) __lab.seek(t);
    else if (dn > 0) await __vfx.step(dn);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const c = await __lab.capture(o.prefix + t);
    out.push({ t, hash: c.hash, brightPct: c.brightPct, backend: c.backend, tier: c.tier, time: c.time });
  }
  return out;
}"""

JS_SET_LAYERS_SHOT = """async (layers) => {
  __vfx.demo().setLayers(layers);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo();
}"""

JS_PROJECT_POINTS = """(pts) => {
  const cam = __lab.director.camera;
  const cv = document.querySelector('#view canvas');
  const w = cv ? cv.width : 960, h = cv ? cv.height : 540;
  cam.updateMatrixWorld(true);
  const m = cam.projectionMatrix.clone().multiply(cam.matrixWorldInverse).elements;
  return pts.map(([x, y, z]) => {
    const cx = m[0]*x + m[4]*y + m[8]*z + m[12];
    const cy = m[1]*x + m[5]*y + m[9]*z + m[13];
    const cw = m[3]*x + m[7]*y + m[11]*z + m[15];
    if (Math.abs(cw) < 1e-6) return [-1, -1];
    return [(cx / cw * 0.5 + 0.5) * w, (0.5 - cy / cw * 0.5) * h];
  });
}"""

JS_WARMUP_FRAME = """async () => {
  __lab.setPaused(false);
  const ts = [];
  await new Promise((resolve) => {
    let n = 0;
    const step = (now) => {
      ts.push(now);
      if (++n >= 24) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  __lab.setPaused(true);
  const diffs = [];
  for (let i = 1; i < ts.length; i++) diffs.push(ts[i] - ts[i - 1]);
  return {
    maxMs: diffs.length ? Math.max(...diffs) : 0,
    medianMs: diffs.length ? diffs.slice().sort((a, b) => a - b)[Math.floor(diffs.length / 2)] : 0,
  };
}"""


def add_args(ap) -> None:
    ap.add_argument("--only-d10", action="store_true", help="只跑第 20 项 D10 溪流冲刷石块检查")
    ap.add_argument("--skip-d10", action="store_true", help="跳过第 20 项 D10 检查")
    ap.add_argument("--d10-budget-out", default="", help="导出 D10 实测预算 JSON 路径")
    ap.add_argument("--d10-parts", default="", help="只跑指定子项（逗号分隔：load,wake,ring,look,safety,det,parity）")


def only(args) -> bool:
    return bool(getattr(args, "only_d10", False))


def skip(args) -> bool:
    return bool(getattr(args, "skip_d10", False))


def _grab_img(page) -> Image.Image:
    png = page.locator("#view canvas").screenshot()
    return Image.open(io.BytesIO(png)).convert("RGB")


def _seek_and_grab(page, t: float, layers: list[str] | None = None, step_from_cur: bool = False) -> tuple[Image.Image, dict]:
    if layers is not None:
        page.evaluate("(l) => __vfx.demo().setLayers(l)", layers)
    info = page.evaluate(JS_STEP_TO_SHOT if step_from_cur else JS_SEEK_SHOT, t)
    return _grab_img(page), info


def _layers_and_grab(page, layers: list[str] | None) -> tuple[Image.Image, dict]:
    info = page.evaluate(JS_SET_LAYERS_SHOT, layers)
    return _grab_img(page), info


def _quad_point(quad, u: float, v: float) -> list[float]:
    bx = quad[0][0] + (quad[1][0] - quad[0][0]) * u
    by = quad[0][1] + (quad[1][1] - quad[0][1]) * u
    tx = quad[3][0] + (quad[2][0] - quad[3][0]) * u
    ty = quad[3][1] + (quad[2][1] - quad[3][1]) * u
    return [bx + (tx - bx) * v, by + (ty - by) * v]


def _outer_border_alpha(fluid: Image.Image, clean: Image.Image, quad, frac: float = 0.03) -> float:
    w, h, al = common.alpha_map(fluid, clean)
    mx = 0.0
    samples = 24
    for i in range(samples):
        u = (i + 0.5) / samples
        for band_v in (0.005, frac * 0.55):
            for pu, pv in ((u, band_v), (u, 1.0 - band_v), (band_v, u), (1.0 - band_v, u)):
                px, py = _quad_point(quad, pu, pv)
                ix, iy = int(round(px)), int(round(py))
                if 0 <= ix < w and 0 <= iy < h:
                    mx = max(mx, al[iy * w + ix])
    return round(mx, 4)


def _img_mad(a: Image.Image, b: Image.Image) -> float:
    diff = ImageChops.difference(a.convert("RGB"), b.convert("RGB"))
    hist = diff.histogram()
    total = a.width * a.height * 3
    s = 0
    for ch in range(3):
        base = ch * 256
        for v in range(256):
            s += v * hist[base + v]
    return s / max(total, 1)


def _measure_glint_area(im_on: Image.Image, im_off: Image.Image, lum_thr: float = 0.045) -> dict:
    """同帧开/关太阳闪点对照量法（防假绿 P1-2）：统计水面因高光闪点产生的真实新增亮像素占屏比与单点连通块尺寸。"""
    w, h = im_on.size
    p0 = im_on.load()
    p1 = im_off.load()
    pts: set[tuple[int, int]] = set()
    for yy in range(h):
        for xx in range(w):
            r0, g0, b0 = p0[xx, yy]
            r1, g1, b1 = p1[xx, yy]
            if max(r0 - r1, g0 - g1, b0 - b1) >= 12:
                dl = (0.2126 * (r0 - r1) + 0.7152 * (g0 - g1) + 0.0722 * (b0 - b1)) / 255.0
                if dl >= lum_thr:
                    pts.add((xx, yy))
    visited: set[tuple[int, int]] = set()
    clusters: list[int] = []
    for pt in pts:
        if pt in visited:
            continue
        stack = [pt]
        visited.add(pt)
        sz = 0
        while stack:
            cx, cy = stack.pop()
            sz += 1
            for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                nb = (nx, ny)
                if nb in pts and nb not in visited:
                    visited.add(nb)
                    stack.append(nb)
        clusters.append(sz)
    clusters.sort()
    p90 = clusters[int(0.90 * (len(clusters) - 1))] if clusters else 0
    med = clusters[len(clusters) // 2] if clusters else 0
    return {
        "px": len(pts),
        "pct": round(100.0 * len(pts) / max(w * h, 1), 4),
        "clusters": len(clusters),
        "medianClusterPx": med,
        "p90ClusterPx": p90,
        "maxClusterPx": clusters[-1] if clusters else 0,
    }


def _seam_ok(seam_diff: float, step_diffs: list[float]) -> dict:
    """严格按 p95 * 1.5 判定循环边界无接缝（绝不加保底常数）。"""
    sd = sorted(step_diffs)
    p95 = sd[min(len(sd) - 1, int(round(0.95 * (len(sd) - 1))))] if sd else 0.0
    limit = p95 * 1.5
    return {"ok": seam_diff <= limit, "seamDiff": round(seam_diff, 4), "p95": round(p95, 4), "limit": round(limit, 4)}


def _static_sdf_py(x: float, y: float, rocks: list[dict]) -> float:
    yc = 0.11 * math.sin(0.52 * x + 0.35) + 0.05 * math.cos(1.08 * x - 0.25)
    hw = 1.08 + 0.12 * math.sin(0.82 * x + 0.85) + 0.06 * math.cos(1.55 * x - 0.45)
    dy = y - yc
    sgn = 1.0 if dy >= 0 else -1.0
    dc = 0.11 * 0.52 * math.cos(0.52 * x + 0.35) - 0.05 * 1.08 * math.sin(1.08 * x - 0.25)
    dhw = 0.12 * 0.82 * math.cos(0.82 * x + 0.85) - 0.06 * 1.55 * math.sin(1.55 * x - 0.45)
    slope = dc + sgn * dhw
    bs = (hw - abs(dy)) / math.sqrt(1.0 + slope * slope)
    rs = min(math.hypot(x - rk["x"], y - rk["y"]) - rk["r"] for rk in rocks)
    return min(bs, rs)


def run(lc, lab, page, have, primary, fq, method, results, guarded, args, out) -> None:
    raw_open = lab.open
    opened = {"done": False}

    def _open_then_clear(*open_args, **open_kwargs):
        info = raw_open(*open_args, **open_kwargs)
        if not opened["done"]:
            opened["done"] = True
            common.clear_captures(page)
        return info

    lab.open = _open_then_clear
    try:
        return _run_section(lc, lab, page, have, primary, fq, method, results, guarded, args, out)
    finally:
        lab.open = raw_open
        common.clear_captures(page)


def _run_section(lc, lab, page, have, primary, fq, method, results, guarded, args, out) -> None:
    t0_wall = time.perf_counter()
    parts_raw = getattr(args, "d10_parts", "") or ""
    want_parts = {p.strip() for p in parts_raw.split(",") if p.strip()} if parts_raw else None
    on = lambda name: (want_parts is None) or (name in want_parts)  # noqa: E731
    budget_path = getattr(args, "d10_budget_out", "") or ""

    budgets: dict = {}
    budgets_close: dict = {}
    overdraw_mid: dict = {}
    overdraw_close: dict = {}
    readings_mid: dict = {}
    readings_close: dict = {}
    fluid_rt_kb: dict[str, float] = {}
    fluid_info_tiers: dict[str, list] = {}
    flash_matrix: dict = {}
    d10_meta: dict = {}

    # 1) 载入、两后端 console、三档流体指标递减、_meta.fluid 硬门槛、残差、NaN、运行中换档、?layers= 隔离
    if on("load"):
        def load_tiers_check():
            tier_rows: dict = {}
            for tier in ("high", "med", "low"):
                lab.open(f"fx=D10&tier={tier}&seed=7&paused=1&hud=0&meter=off&residual=1{fq(primary)}")
                info = page.evaluate(JS_SEEK_SHOT, 1.5)
                nan_n = page.evaluate("async () => await __vfx.demo().probe('nan')")
                resid = page.evaluate("async () => await __vfx.demo().probe('residual')")
                pipe_opts = page.evaluate("() => __lab.pipeOptions()")
                fm = common.fluid_meta({"sims": info["fluid"]}, tier)
                fluid_rt_kb[tier] = fm["allocatedKB"]
                fluid_info_tiers[tier] = info["fluid"]
                fi = info["fluid"][0]
                tier_rows[tier] = {
                    "res": fi["res"], "stateRes": fi["stateRes"], "allocatedKB": fi["allocatedKB"],
                    "passesPerStep": fi["passesPerStep"], "vorticity": fi["vorticity"],
                    "nan": nan_n, "residual": round(float(resid), 4), "residualMax": D10_RESIDUAL_MAX[tier],
                    "distortionOn": bool(pipe_opts.get("distortion")) and tier != "low",
                    "fluidMetaOk": fm["ok"], "console": list(lab.console),
                }
            # 三档严格递减
            dec_ok = (
                tier_rows["high"]["res"][0] > tier_rows["med"]["res"][0] > tier_rows["low"]["res"][0]
                and tier_rows["high"]["allocatedKB"] > tier_rows["med"]["allocatedKB"] > tier_rows["low"]["allocatedKB"]
                and tier_rows["high"]["passesPerStep"] > tier_rows["med"]["passesPerStep"] > tier_rows["low"]["passesPerStep"]
            )
            all_ok = dec_ok and all(
                r["fluidMetaOk"] and r["nan"] == 0 and r["residual"] <= r["residualMax"] and not r["console"]
                for r in tier_rows.values()
            ) and tier_rows["low"]["vorticity"] == 0 and (not tier_rows["low"]["distortionOn"])
            d10_meta["tiers"] = tier_rows
            results.append(lc.check("20-d10-load-tiers", all_ok, method, decreasing=dec_ok, tiers=tier_rows))
        guarded("20-d10-load-tiers", load_tiers_check)

        def runtime_tier_switch_check():
            rows = {}
            for be in ([b for b in ("webgpu", "webgl") if b in have] or [primary]):
                lab.open(f"fx=D10&tier=high&seed=7&paused=1&hud=0&meter=off{fq(be)}")
                page.evaluate(JS_SEEK_SHOT, 1.5)
                page.evaluate("() => __lab.setTier('low')")
                low_tier = page.evaluate("() => __lab.director.tier")
                low_info = page.evaluate(JS_STEP_TO_SHOT, 2.2)
                low_nan = page.evaluate("async () => await __vfx.demo().probe('nan')")
                low_fm = common.fluid_meta({"sims": low_info["fluid"]}, "low")
                page.evaluate("() => __lab.setTier('high')")
                hi_tier = page.evaluate("() => __lab.director.tier")
                hi_info = page.evaluate(JS_STEP_TO_SHOT, 3.0)
                hi_nan = page.evaluate("async () => await __vfx.demo().probe('nan')")
                hi_fm = common.fluid_meta({"sims": hi_info["fluid"]}, "high")
                shared, other = lc._d8_shared_console(lab.console)
                be_ok = (
                    low_tier == "low" and hi_tier == "high"
                    and low_fm["ok"] and hi_fm["ok"]
                    and low_nan == 0 and hi_nan == 0
                    and not other
                )
                rows[be] = {
                    "ok": be_ok, "lowTier": low_tier, "hiTier": hi_tier,
                    "lowPasses": low_info["fluid"][0]["passesPerStep"], "hiPasses": hi_info["fluid"][0]["passesPerStep"],
                    "lowKB": low_fm["allocatedKB"], "hiKB": hi_fm["allocatedKB"],
                    "lowNan": low_nan, "hiNan": hi_nan, "console": other, "shared": shared,
                }
            d10_meta["runtimeSwitch"] = rows
            results.append(lc.check("20-d10-runtime-tier-switch", all(v["ok"] for v in rows.values()), method, backends=rows))
        guarded("20-d10-runtime-tier-switch", runtime_tier_switch_check)

        def layers_and_off_check():
            qs_base = f"fx=D10&tier=high&seed=7&paused=1&hud=0{fq(primary)}"
            lt_water = common.layer_toggle_identical(lab, qs_base, ["water"], 2.5)
            # 关特效后与干净无水帧比对（?layers=water,refraction,caustics,splash,wetMark 关掉全部层 vs ?d10=nowater 无水无湿痕）
            lab.open(f"fx=D10&tier=high&seed=7&paused=1&hud=0&meter=off&d10=nowater{fq(primary)}")
            clean_nowater, _ = _seek_and_grab(page, 2.5)
            lab.open(qs_base)
            _seek_and_grab(page, 2.5)
            all_off, _ = _layers_and_grab(page, [])
            off_mad = round(_img_mad(all_off, clean_nowater), 4)
            ok = lt_water["ok"] and off_mad <= 0.5
            results.append(lc.check("20-d10-layers-clean", ok, method, layerWater=lt_water, allOffMad=off_mad))
        guarded("20-d10-layers-clean", layers_and_off_check)

    # 2) 流体泡沫尾迹：石头下游/上游 ≥ 2x、石内泡沫 = 0、木棍 2.8 s V 形尾流、卡门涡街参考读数
    if on("wake"):
        def wake_check():
            lab.open(f"fx=D10&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            info0 = page.evaluate(JS_SEEK_SHOT, 1.0)
            W, H = info0["size"]
            rocks = info0["rocks"]
            rk0 = rocks[0]
            # 单趟顺序步进 1.0 -> 5.0 s：2.8 s 处量完整泡沫尾迹，整段采 9 个卡门涡街旋度参考点
            karman_curls = []
            wake_stats = None
            for idx_k, kt in enumerate((1.0, 1.5, 2.0, 2.5, 2.8, 3.0, 3.5, 4.0, 4.5, 5.0)):
                info = info0 if idx_k == 0 else page.evaluate(JS_STEP_TO_SHOT, kt)
                if abs(kt - 2.8) < 1e-4:
                    stick = info["stick"]
                    wake_stats = page.evaluate("""async ({ rocks, stick, W, H }) => {
                        const st = await __vfx.demo().probe('state');
                        const ob = await __vfx.demo().probe('obstacle');
                        const fi = __vfx.demo().fluid[0];
                        const [sx, sy] = fi.stateRes;
                        const [nx, ny] = fi.res;
                        const ds = W / sx;
                        const idx = (I, J) => (J * sx + I) * 4;
                        const rk0 = rocks[0];
                        let upSum = 0, upN = 0, dnSum = 0, dnN = 0;
                        let rockMax = 0, rockN = 0;
                        let vLeft = 0, vLeftN = 0, vRight = 0, vRightN = 0, vCenter = 0, vCenterN = 0;
                        let clearN = 0, openN = 0;
                        let nearLMax = -1, nearLY = 0, nearRMax = -1, nearRY = 0;
                        let farLMax = -1, farLY = 0, farRMax = -1, farRY = 0;
                        for (let J = 0; J < sy; J++) {
                            const y = (J + 0.5) * ds - H * 0.5;
                            const j = Math.min(ny - 1, Math.floor(J / fi.k));
                            for (let I = 0; I < sx; I++) {
                                const x = (I + 0.5) * ds - W * 0.5;
                                const i = Math.min(nx - 1, Math.floor(I / fi.k));
                                const foam = st[idx(I, J)];
                                const sdf = ob[(j * nx + i) * 4];
                                if (sdf >= 2.0 && Math.abs(x) <= 3.4) {
                                    openN++;
                                    if (foam < 0.28) clearN++;
                                }
                                for (const rk of rocks) {
                                    if (Math.hypot(x - rk.x, y - rk.y) < rk.r - fi.dx) {
                                        if (foam > rockMax) rockMax = foam;
                                        rockN++;
                                    }
                                }
                                if (Math.abs(y - rk0.y) <= rk0.r * 1.15) {
                                    if (x >= rk0.x - 1.10 && x <= rk0.x - rk0.r - 0.14) { upSum += foam; upN++; }
                                }
                                if (Math.abs(y - rk0.y) <= rk0.r * 1.35) {
                                    if (x >= rk0.x + rk0.r + 0.06 && x <= rk0.x + 1.45) { dnSum += foam; dnN++; }
                                }
                                const dxS = x - stick.x;
                                const dyS = y - stick.y;
                                if (dxS >= 0.12 && dxS <= 0.68) {
                                    if (Math.abs(dyS) <= 0.055) { vCenter += foam; vCenterN++; }
                                    else if (dyS >= 0.09 && dyS <= 0.34) { vLeft += foam; vLeftN++; }
                                    else if (dyS <= -0.09 && dyS >= -0.34) { vRight += foam; vRightN++; }
                                }
                                // 几何 V 臂张开度：近断面（dx 0.14..0.34，限制在木棍 V 尾锥 |dy| 0.05..0.22 避免串进上游主石尾迹）vs 远断面（dx 0.46..0.78，|dy| 0.07..0.36）
                                if (dxS >= 0.14 && dxS <= 0.34) {
                                    if (dyS >= 0.05 && dyS <= 0.22 && foam > nearLMax) { nearLMax = foam; nearLY = dyS; }
                                    if (dyS <= -0.05 && dyS >= -0.22 && foam > nearRMax) { nearRMax = foam; nearRY = dyS; }
                                } else if (dxS >= 0.46 && dxS <= 0.78) {
                                    if (dyS >= 0.07 && dyS <= 0.36 && foam > farLMax) { farLMax = foam; farLY = dyS; }
                                    if (dyS <= -0.07 && dyS >= -0.36 && foam > farRMax) { farRMax = foam; farRY = dyS; }
                                }
                            }
                        }
                        const upMean = upSum / Math.max(upN, 1);
                        const dnMean = dnSum / Math.max(dnN, 1);
                        const vl = vLeft / Math.max(vLeftN, 1);
                        const vr = vRight / Math.max(vRightN, 1);
                        const vc = vCenter / Math.max(vCenterN, 1);
                        const nearSpan = nearLY - nearRY;
                        const farSpan = farLY - farRY;
                        return {
                            upMean, dnMean, ratio: dnMean / Math.max(upMean, 1e-6),
                            rockMax, rockN,
                            vLeft: vl, vRight: vr, vSides: 0.5 * (vl + vr), vCenter: vc,
                            vRatio: (0.5 * (vl + vr)) / Math.max(vc, 1e-6),
                            clearWaterPct: 100.0 * clearN / Math.max(openN, 1),
                            vGeo: {
                                nearLY: +nearLY.toFixed(3), nearRY: +nearRY.toFixed(3), nearSpan: +nearSpan.toFixed(3),
                                farLY: +farLY.toFixed(3), farRY: +farRY.toFixed(3), farSpan: +farSpan.toFixed(3),
                                nearLMax: +nearLMax.toFixed(4), nearRMax: +nearRMax.toFixed(4),
                                farLMax: +farLMax.toFixed(4), farRMax: +farRMax.toFixed(4),
                            },
                            stickX: stick.x, stickY: stick.y,
                        };
                    }""", {"rocks": rocks, "stick": stick, "W": W, "H": H})
                    continue
                cval = page.evaluate("""async ({ x, y, W, H }) => {
                    const fi = __vfx.demo().fluid[0];
                    const [nx, ny] = fi.res;
                    const i = Math.min(nx - 1, Math.max(0, Math.floor((x + W * 0.5) / fi.dx)));
                    const j = Math.min(ny - 1, Math.max(0, Math.floor((y + H * 0.5) / fi.dx)));
                    const arr = await __vfx.demo().probe('curl', { rect: [i, j, 1, 1] });
                    return arr && arr.length ? arr[0] : 0;
                }""", {"x": rk0["x"] + rk0["r"] + 0.45, "y": rk0["y"], "W": W, "H": H})
                karman_curls.append(round(float(cval), 4))
            flips = 0
            prev_s = 0
            for c in karman_curls:
                if abs(c) < 0.05:
                    continue
                sg = 1 if c > 0 else -1
                if prev_s != 0 and sg != prev_s:
                    flips += 1
                prev_s = sg

            vg = wake_stats["vGeo"]
            v_geo_ok = (
                vg["nearLY"] >= 0.05 and vg["nearRY"] <= -0.05
                and vg["farLY"] >= 0.06 and vg["farRY"] <= -0.06
                and vg["nearLMax"] > 0.02 and vg["nearRMax"] > 0.02
                and vg["farSpan"] >= vg["nearSpan"] - 0.04
            )
            wake_ok = (
                wake_stats["dnMean"] > 0.015
                and wake_stats["ratio"] >= 2.0
                and wake_stats["rockMax"] <= 1e-4 and wake_stats["rockN"] > 0
                and wake_stats["vSides"] > wake_stats["vCenter"]
                and wake_stats["vLeft"] > wake_stats["vCenter"]
                and wake_stats["vRight"] > wake_stats["vCenter"]
                and v_geo_ok
                and wake_stats["clearWaterPct"] >= 60.0
            )
            d10_meta["wake"] = {**wake_stats, "vGeoOk": v_geo_ok, "karmanCurls": karman_curls, "karmanFlips": flips}
            results.append(lc.check("20-d10-foam-wake", wake_ok, method,
                                    downToUpRatio=round(wake_stats["ratio"], 3),
                                    upMean=round(wake_stats["upMean"], 5),
                                    dnMean=round(wake_stats["dnMean"], 5),
                                    rockMaxFoam=round(wake_stats["rockMax"], 6),
                                    clearWaterPct=round(wake_stats["clearWaterPct"], 2),
                                    vSides=round(wake_stats["vSides"], 5),
                                    vCenter=round(wake_stats["vCenter"], 5),
                                    vLeft=round(wake_stats["vLeft"], 5),
                                    vRight=round(wake_stats["vRight"], 5),
                                    vRatio=round(wake_stats["vRatio"], 3),
                                    vGeoOk=v_geo_ok, vGeo=vg,
                                    karmanFlipsRef=flips, karmanCurlsRef=karman_curls))
        guarded("20-d10-foam-wake", wake_check)

    # 3) 解析环波：5.3–5.8 s 环心随来流平移、半径与画面一致 ±2 格、中景可见、石内无环波
    if on("ring"):
        def ring_check():
            lab.open(f"fx=D10&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            # 同帧对比：在每个时刻 t 分别截正常水面（含解析环波）与同帧关环波显示的基准水面（零流体/泡沫漂移干扰，严守同帧干净基准）
            info0 = page.evaluate(JS_SEEK_SHOT, 5.35)
            cx0, cy0, cz0 = info0["center"]
            wy = info0["waterY"]
            dx = info0["fluid"][0]["dx"]
            rocks = info0["rocks"]
            samples_out = []
            all_ok = True
            for idx_r, t in enumerate((5.35, 5.55, 5.75)):
                im, info = _seek_and_grab(page, t, layers=["water"], step_from_cur=(idx_r > 0))
                page.evaluate("async () => { __vfx.demo().setRingDisplay(false); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
                base_im = _grab_img(page)
                page.evaluate("async () => { __vfx.demo().setRingDisplay(true); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
                px = im.load()
                base_px = base_im.load()
                w, h = im.size
                rg = info["ring"]
                if not rg["active"]:
                    all_ok = False
                    samples_out.append({"t": t, "active": False})
                    continue
                rcx, rcy = rg["center"]
                r_exp = float(rg["radius"])
                # 校验环心随环境流 1.2 m/s 精确平移
                exp_x = -0.25 + 1.2 * float(rg["age"])
                ctr_err = abs(rcx - exp_x)
                # 沿环心径向全范围扫描（0.05..1.10 m，不缩小扫描窗口），验证画面真实波峰与解析半径一致 ±2 格
                r_bins = [round(0.05 + k * (dx * 0.5), 4) for k in range(int((1.10 - 0.05) / (dx * 0.5)) + 1)]
                pts_world = []
                meta_bins = []
                n_ang = 36
                for bi, rr in enumerate(r_bins):
                    for ai in range(n_ang):
                        ang = 2.0 * math.pi * ai / n_ang
                        sx = rcx + rr * math.cos(ang)
                        sy = rcy + rr * math.sin(ang)
                        if _static_sdf_py(sx, sy, rocks) < dx * 1.5:
                            continue
                        pts_world.append([cx0 + sx, wy, cz0 - sy])
                        meta_bins.append(bi)
                scr = page.evaluate(JS_PROJECT_POINTS, pts_world) if pts_world else []
                bin_sum = [0.0] * len(r_bins)
                bin_cnt = [0] * len(r_bins)
                for (ux, uy), bi in zip(scr, meta_bins):
                    ix, iy = int(round(ux)), int(round(uy))
                    if 0 <= ix < w and 0 <= iy < h:
                        a0, a1, a2 = px[ix, iy]
                        b0, b1, b2 = base_px[ix, iy]
                        bin_sum[bi] += max(abs(a0 - b0), abs(a1 - b1), abs(a2 - b2))
                        bin_cnt[bi] += 1
                bin_mean = [bin_sum[i] / bin_cnt[i] if bin_cnt[i] >= 6 else 0.0 for i in range(len(r_bins))]
                best_i = max(range(len(r_bins)), key=lambda i: bin_mean[i])
                r_obs = r_bins[best_i]
                peak_diff = bin_mean[best_i]
                r_err = abs(r_obs - r_exp)
                # 石内无环波：检查 Rock 1 内部像素（当环波扫过 Rock 1 时）与平静帧差值
                rk1 = rocks[1]
                rk_pts = []
                for di in (-0.35, 0.0, 0.35):
                    for dj in (-0.35, 0.0, 0.35):
                        rk_pts.append([cx0 + rk1["x"] + rk1["r"] * di, wy + 0.06, cz0 - (rk1["y"] + rk1["r"] * dj)])
                rk_scr = page.evaluate(JS_PROJECT_POINTS, rk_pts)
                rk_diffs = []
                for ux, uy in rk_scr:
                    ix, iy = int(round(ux)), int(round(uy))
                    if 0 <= ix < w and 0 <= iy < h:
                        a0, a1, a2 = px[ix, iy]
                        b0, b1, b2 = base_px[ix, iy]
                        rk_diffs.append(max(abs(a0 - b0), abs(a1 - b1), abs(a2 - b2)))
                rock_diff_max = max(rk_diffs) if rk_diffs else 0.0
                row_ok = ctr_err <= 0.03 and r_err <= 2.0 * dx + 1e-4 and peak_diff >= 6.0 and rock_diff_max <= 3.0
                all_ok = all_ok and row_ok
                samples_out.append({
                    "t": t, "ok": row_ok, "center": [round(rcx, 3), round(rcy, 3)], "centerErrM": round(ctr_err, 4),
                    "rExp": round(r_exp, 4), "rObs": round(r_obs, 4), "rErrM": round(r_err, 4),
                    "rErrCells": round(r_err / dx, 2), "peakDiff255": round(peak_diff, 2),
                    "rockInteriorDiffMax": round(rock_diff_max, 2),
                })
            d10_meta["ring"] = samples_out
            results.append(lc.check("20-d10-ring-wave", all_ok, method, dx=round(dx, 5), samples=samples_out))
        guarded("20-d10-ring-wave", ring_check)

    # 4) 正午泡沫对比度 Weber ≥ 0.35、高光面积 ≤ 0.5%、折射与焦散实效、岸边/面片软边、iso/top、无 8 s 接缝、湿痕变干
    if on("look"):
        def look_noon_check():
            # 4a) 正午泡沫 Weber 对比度 + 正午高光面积
            lab.open(f"fx=D10&tier=high&seed=7&paused=1&hud=0&meter=off&bg=noon{fq(primary)}")
            noon_im, noon_info = _seek_and_grab(page, 2.8)
            noon_px = noon_im.load()
            w, h = noon_im.size
            cx0, cy0, cz0 = noon_info["center"]
            wy = noon_info["waterY"]
            W, H = noon_info["size"]
            rocks = noon_info["rocks"]
            # 读取 GPU 泡沫场，按泡沫高区（≥ 0.42）与干净水面区（≤ 0.03）投影回屏幕算 Weber 对比度
            foam_pts = page.evaluate("""async ({ W, H }) => {
                const st = await __vfx.demo().probe('state');
                const ob = await __vfx.demo().probe('obstacle');
                const fi = __vfx.demo().fluid[0];
                const [sx, sy] = fi.stateRes;
                const [nx, ny] = fi.res;
                const ds = W / sx;
                const foam = [], water = [];
                for (let J = 4; J < sy - 4; J += 2) {
                    const y = (J + 0.5) * ds - H * 0.5;
                    const j = Math.min(ny - 1, Math.floor(J / fi.k));
                    for (let I = 8; I < sx - 8; I += 2) {
                        const x = (I + 0.5) * ds - W * 0.5;
                        const i = Math.min(nx - 1, Math.floor(I / fi.k));
                        const sdf = ob[(j * nx + i) * 4];
                        if (sdf < 2.2) continue;
                        const f = st[(J * sx + I) * 4];
                        if (f >= 0.36) foam.push([x, y]);
                        else if (f <= 0.03 && sdf >= 4.0) water.push([x, y]);
                    }
                }
                return { foam: foam.slice(0, 600), water: water.slice(0, 1200) };
            }""", {"W": W, "H": H})
            f_scr = page.evaluate(JS_PROJECT_POINTS, [[cx0 + p[0], wy, cz0 - p[1]] for p in foam_pts["foam"]]) if foam_pts["foam"] else []
            w_scr = page.evaluate(JS_PROJECT_POINTS, [[cx0 + p[0], wy, cz0 - p[1]] for p in foam_pts["water"]]) if foam_pts["water"] else []
            lum = lambda rgb: (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255.0  # noqa: E731
            f_lums = [lum(noon_px[int(round(ux)), int(round(uy))]) for ux, uy in f_scr if 0 <= int(round(ux)) < w and 0 <= int(round(uy)) < h]
            w_lums = [lum(noon_px[int(round(ux)), int(round(uy))]) for ux, uy in w_scr if 0 <= int(round(ux)) < w and 0 <= int(round(uy)) < h]
            l_foam = sum(f_lums) / max(len(f_lums), 1)
            l_water = sum(w_lums) / max(len(w_lums), 1)
            weber = (l_foam - l_water) / max(l_water, 1e-4)

            # 高光闪点面积（P1-2 防假绿：同帧开/关太阳闪点像素增量 Δlum ≥ 0.045，正午与暗场均须检出真实非零微闪点且 ≤ 0.5% 屏）
            page.evaluate("async () => { __vfx.demo().setGlintDisplay(false); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            noon_noglint = _grab_img(page)
            noon_noglint2 = _grab_img(page)
            page.evaluate("async () => { __vfx.demo().setGlintDisplay(true); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            glint_noon = _measure_glint_area(noon_im, noon_noglint)
            glint_off_ctrl = _measure_glint_area(noon_noglint, noon_noglint2)
            glint_noon_pct = glint_noon["pct"]

            # 4b) 暗场：高光面积、折射/焦散差异实效、外 3% 边界软化、N13 湿痕变干、8 s 循环无接缝
            lab.open(f"fx=D10&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            dark_all, dark_info = _seek_and_grab(page, 2.8)
            page.evaluate("async () => { __vfx.demo().setGlintDisplay(false); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            dark_noglint = _grab_img(page)
            page.evaluate("async () => { __vfx.demo().setGlintDisplay(true); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            glint_dark = _measure_glint_area(dark_all, dark_noglint)
            glint_dark_pct = glint_dark["pct"]

            dark_water_only, _ = _layers_and_grab(page, ["water"])
            dark_water_ref, _ = _layers_and_grab(page, ["water", "refraction"])
            dark_water_cau, _ = _layers_and_grab(page, ["water", "caustics"])
            dark_clean, _ = _layers_and_grab(page, [])
            refract_mad = round(_img_mad(dark_water_ref, dark_water_only), 4)
            caustics_mad = round(_img_mad(dark_water_cau, dark_water_only), 4)
            border_alpha = _outer_border_alpha(dark_water_only, dark_clean, dark_info["quad"])

            # 恢复全部层后再测湿痕与 8 s 循环无接缝（避免沿用上面 dark_clean 的空层状态！）
            _layers_and_grab(page, None)
            # 湿痕 N13（5.45 s 变暗，7.8 s 变干减弱）
            wet_im54, wet_info54 = _seek_and_grab(page, 5.45, step_from_cur=True)
            wet_im78, wet_info78 = _seek_and_grab(page, 7.80, step_from_cur=True)
            wet_ok = wet_info54["wetLevel"] > 0.65 and wet_info78["wetLevel"] < wet_info54["wetLevel"] * 0.6

            # 8 s 无重置接缝：对比 7.80..7.97 正常单步差 p95 与 7.983 -> 8.000、8.000 -> 8.017 单步跨周期差
            step_diffs = []
            prev_im, _ = _seek_and_grab(page, 7.80, step_from_cur=True)
            for k in range(1, 11):
                cur_im, _ = _seek_and_grab(page, round(7.80 + k / 60.0, 4), step_from_cur=True)
                step_diffs.append(_img_mad(cur_im, prev_im))
                prev_im = cur_im
            im_pre, _ = _seek_and_grab(page, round(8.0 - 1 / 60.0, 4), step_from_cur=True)
            im_800, _ = _seek_and_grab(page, 8.0, step_from_cur=True)
            im_post, _ = _seek_and_grab(page, round(8.0 + 1 / 60.0, 4), step_from_cur=True)
            seam_diff = max(_img_mad(im_800, im_pre), _img_mad(im_post, im_800))
            seam = _seam_ok(seam_diff, step_diffs)
            seam["ok"] = seam["ok"] and seam["p95"] > 0.01

            # cam=iso 与 cam=top 视角可读性
            cam_rows = {}
            for cam in ("iso", "top"):
                lab.open(f"fx=D10&tier=high&seed=7&paused=1&hud=0&meter=off&cam={cam}{fq(primary)}")
                im_c, _ = _seek_and_grab(page, 2.8)
                im_nw, _ = _layers_and_grab(page, [])
                diff = ImageChops.difference(im_c, im_nw)
                r_d, g_d, b_d = diff.split()
                dmax = ImageChops.lighter(ImageChops.lighter(r_d, g_d), b_d)
                vis_px = sum(dmax.histogram()[12:])
                cam_rows[cam] = {"visPx": vis_px, "ok": vis_px > 4000 and not lab.console}

            glint_ok = (
                glint_noon_pct > 0.0 and glint_noon_pct <= D10_GLINT_AREA_MAX_PCT
                and glint_dark_pct > 0.0 and glint_dark_pct <= D10_GLINT_AREA_MAX_PCT
                and glint_off_ctrl["pct"] == 0.0
                and glint_noon["p90ClusterPx"] <= 6 and glint_dark["p90ClusterPx"] <= 6
            )
            ok = (
                len(f_lums) >= 20 and len(w_lums) >= 50
                and weber >= D10_FOAM_NOON_WEBER_MIN
                and glint_ok
                and refract_mad > 0.25 and caustics_mad > 0.15
                and border_alpha <= 0.02
                and wet_ok and seam["ok"]
                and all(v["ok"] for v in cam_rows.values())
            )
            d10_meta["look"] = {
                "noonWeber": round(weber, 4), "foamLum": round(l_foam, 4), "waterLum": round(l_water, 4),
                "foamN": len(f_lums), "waterN": len(w_lums),
                "glintNoonPct": glint_noon_pct, "glintDarkPct": glint_dark_pct,
                "glintNoon": glint_noon, "glintDark": glint_dark, "glintOffCtrlPct": glint_off_ctrl["pct"],
                "refractMad": refract_mad, "causticsMad": caustics_mad,
                "borderAlpha": border_alpha, "wet54": round(wet_info54["wetLevel"], 4), "wet78": round(wet_info78["wetLevel"], 4),
                "seam": seam, "cams": cam_rows,
            }
            results.append(lc.check("20-d10-look-noon", ok, method, **d10_meta["look"]))
        guarded("20-d10-look-noon", look_noon_check)

    # 5) 三档安全、预算与 overdraw（中景与近景取大）+ 光敏闪光矩阵（3 seed × 3 景别 × 2 gap）
    if on("safety"):
        for tier in ("high", "med", "low"):
            def tier_safety(tier=tier):
                lab.open(f"fx=D10&tier={tier}&meter=full&seed=1{fq(primary)}")
                got_t1 = page.evaluate("() => __lab.director.tier")
                got_s1 = page.evaluate("() => __lab.director.seed")
                r_mid = page.evaluate(lc.JS_WAIT_SIM, D10_SIM_S)
                b_mid = page.evaluate("() => __lab.budgetJson()")
                w_ms = page.evaluate(JS_WARMUP_FRAME) if tier == "high" else None
                readings_mid[tier] = r_mid
                budgets[tier] = b_mid
                if tier not in fluid_rt_kb:
                    info_t = page.evaluate("() => __vfx.demo()")
                    fm = common.fluid_meta({"sims": info_t["fluid"]}, tier)
                    fluid_rt_kb[tier] = fm["allocatedKB"]
                    fluid_info_tiers[tier] = info_t["fluid"]

                lab.open(f"fx=D10&tier={tier}&meter=full&seed=1&cam=close{fq(primary)}")
                r_close = page.evaluate(lc.JS_WAIT_SIM, D10_SIM_S)
                b_close = page.evaluate("() => __lab.budgetJson()")
                readings_close[tier] = r_close
                budgets_close[tier] = b_close

                # Overdraw（每 4 步量整轮 8 s，中景与近景取大）
                lab.open(f"fx=D10&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{fq(primary)}")
                od_m = page.evaluate(lc.JS_OVERDRAW_GPU, {"every": 4, "maxStep": int(D10_CYCLE_S * 60)})
                if od_m.get("available"):
                    pk_tmp = lc.overdraw_peaks(od_m["frames"])
                    od_m["breakdown"] = page.evaluate(lc.JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk_tmp.items() if k != "scene"})
                overdraw_mid[tier] = od_m
                lab.open(f"fx=D10&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0&cam=close{fq(primary)}")
                od_c = page.evaluate(lc.JS_OVERDRAW_GPU, {"every": 4, "maxStep": int(D10_CYCLE_S * 60)})
                if od_c.get("available"):
                    pk_tmp = lc.overdraw_peaks(od_c["frames"])
                    od_c["breakdown"] = page.evaluate(lc.JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk_tmp.items() if k != "scene"})
                overdraw_close[tier] = od_c

                pk_m = lc.overdraw_peaks(od_m["frames"]) if od_m.get("available") and od_m.get("frames") else {}
                pk_c = lc.overdraw_peaks(od_c["frames"]) if od_c.get("available") and od_c.get("frames") else {}
                od_layers = max(
                    (pk_m.get("D10-stream") or {}).get("layers", 0),
                    (pk_c.get("D10-stream") or {}).get("layers", 0),
                    (pk_m.get("scene") or {}).get("layers", 0),
                    (pk_c.get("scene") or {}).get("layers", 0),
                )
                peak_bright = max(r_mid["peakBrightPct"], r_close["peakBrightPct"])
                peak_flash = max(r_mid["peakFlashesPerS"], r_close["peakFlashesPerS"])
                alarms = r_mid["alarms"] + r_close["alarms"]
                safe_ok = (
                    got_t1 == tier and got_s1 == 1
                    and peak_bright <= D10_BRIGHT_LIMIT_PCT
                    and peak_flash <= lc.RED["flashes_per_s"]
                    and alarms == 0 and r_mid["meterSamples"] > 0 and r_close["meterSamples"] > 0
                    and (w_ms is None or w_ms["maxMs"] <= 50.0)
                )
                od_ok = od_m.get("available") and od_c.get("available") and od_layers <= D10_OD_LIMIT[tier]
                results.append(lc.check(f"20-d10-safety-{tier}", safe_ok, method,
                                        midBright=r_mid["peakBrightPct"], closeBright=r_close["peakBrightPct"],
                                        midFlash=r_mid["peakFlashesPerS"], closeFlash=r_close["peakFlashesPerS"],
                                        alarms=alarms, warmup=w_ms))
                results.append(lc.check(f"20-d10-overdraw-{tier}", od_ok, method,
                                        layers=od_layers, limit=D10_OD_LIMIT[tier],
                                        mid=pk_m.get("D10-stream"), close=pk_c.get("D10-stream")))
            guarded(f"20-d10-tier-{tier}", tier_safety)

        def flash_matrix_check():
            all_ok = True
            for seed in (3, 7, 11):
                for view_tag, view_q in (("mid", ""), ("close", "&cam=close"), ("noon", "&bg=noon")):
                    for gap in (0.8, 2.0):
                        tag = f"s{seed}-{view_tag}-g{gap}"
                        lab.open(f"fx=D10&tier=high&meter=full&seed={seed}&gap={gap}{view_q}{fq(primary)}")
                        got_seed = page.evaluate("() => __lab.director.seed")
                        got_tier = page.evaluate("() => __lab.director.tier")
                        r = page.evaluate(lc.JS_WAIT_SIM, D10_SIM_S)
                        case_ok = (
                            got_seed == seed and got_tier == "high"
                            and r["peakBrightPct"] <= D10_BRIGHT_LIMIT_PCT
                            and r["peakFlashesPerS"] <= lc.RED["flashes_per_s"]
                            and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console
                        )
                        all_ok = all_ok and case_ok
                        flash_matrix[tag] = {
                            "seed": got_seed, "tier": got_tier, "ok": case_ok,
                            "peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"],
                        }
            d10_meta["flashMatrix"] = flash_matrix
            results.append(lc.check("20-d10-flash-matrix", all_ok, method, cases=len(flash_matrix),
                                    worstBright=max(v["peakBrightPct"] for v in flash_matrix.values()),
                                    worstFlashes=max(v["peakFlashesPerS"] for v in flash_matrix.values()),
                                    matrix=flash_matrix))
        guarded("20-d10-flash-matrix", flash_matrix_check)

    # 6) 确定性（seek_twice / seek_after_realtime / reload / loadAtT）+ WebGPU 金标（0.5 / 2.5 / 3.5 / 5.3 / 6.5 s）
    if on("det"):
        def det_check():
            lab.open(D10_QS + fq(primary))
            st_twice = common.seek_twice_hash(page, 2.5, "d10-twice")
            st_rt = common.seek_after_realtime_hash(page, 2.5, 2000, "d10-rt")
            a = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D10_GOLDEN_TIMES), "prefix": "d10-"})
            b = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D10_GOLDEN_TIMES), "prefix": "d10-"})
            lab.open(D10_QS + fq(primary) + "&r=2")
            c = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D10_GOLDEN_TIMES), "prefix": "d10-"})
            lab.open(D10_QS + f"&t={D10_GOLDEN_TIMES[1]}" + fq(primary))
            d = lab.capture("d10-load")
            ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
            ok = st_twice["ok"] and st_rt["ok"] and ha == hb == hc and d["hash"] == ha[1] and len(set(ha)) == len(ha) and not lab.console
            results.append(lc.check("20-d10-determinism", ok, method, backend=a[0]["backend"],
                                    seekTwice=st_twice, seekAfterRt=st_rt,
                                    seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
            out["d10_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
            if a[0]["backend"] == "WebGPU":
                got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
                good = (bool(D10_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D10_GOLDEN.items())
                        and len(D10_GOLDEN) == len(D10_GOLDEN_TIMES))
                results.append(lc.check("20-d10-golden", good, method, backend="WebGPU",
                                        got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D10_GOLDEN.items()}))
            else:
                results.append(lc.check("20-d10-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D10 金标对照"))
        guarded("20-d10-determinism", det_check)
        guarded("20-d10-drop-caps", lambda: page.evaluate(lc.JS_DROP_CAPS, "d10-"))

    # 7) 双后端对照（WebGPU vs WebGL2，严格 6/255 与 1 pp，绝不放宽；复用单页顺序步进省墙钟）
    if on("parity"):
        if "webgpu" in have and "webgl" in have:
            def parity_all():
                lab.open(D10_QS)
                gpu_caps = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D10_PARITY_TIMES), "prefix": "d10-par-gpu-"})
                lab.open(D10_QS + "&forceWebGL=1")
                gl_caps = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D10_PARITY_TIMES), "prefix": "d10-par-gl-"})
                shared, other = lc._d8_shared_console(lab.console)
                for gc, lc_cap in zip(gpu_caps, gl_caps):
                    t = gc["t"]
                    c = lab.compare(f"d10-par-gpu-{t}", f"d10-par-gl-{t}")
                    ok = "error" not in c and c["meanAbsDiff"] <= lc.RED["parity_mad"] and c["brightPctDiff"] <= lc.RED["parity_bright_pp"] and not other
                    results.append(lc.check(f"20-d10-parity-t{t}", ok, method, compare=c, console=other, shared_console=shared))
                page.evaluate(lc.JS_DROP_CAPS, "d10-par-")
            guarded("20-d10-parity", parity_all)
        else:
            results.append(lc.check("20-d10-parity", None, method, reason="需要 WebGPU 与 WebGL2 两种后端都可用"))

    # 8) 导出 d10.budget.json（texture_kb 计入流体已分配显存，_meta.fluid 与 _meta.sprite_kb 分开列）
    if budget_path and len(budgets) == 3:
        by = (
            f"python tests/browser/lab_check.py --only-d10 --d10-budget-out {budget_path}，"
            f"{time.strftime('%Y-%m-%d')}，{method}，?fx=D10&tier=high|med|low&meter=full&seed=1{fq(primary)}，"
            f"每档 {D10_SIM_S} s，中景与近景各量一遍取大者；overdraw 每 4 步量整轮 8 s，中景与近景取大者。"
        )
        doc = lc.d1_budget(budgets, overdraw_mid, by, "high", D10_MOBILE_NOTE)
        peaks_mid = {t: lc.overdraw_peaks(o["frames"]) for t, o in overdraw_mid.items() if o and o.get("available") and o.get("frames")}
        peaks_close = {t: lc.overdraw_peaks(o["frames"]) for t, o in overdraw_close.items() if o and o.get("available") and o.get("frames")}
        peaks = lc._d4_merge_peaks(peaks_mid, peaks_close)
        lc._d4_apply_peaks(doc, peaks, "high")
        bright_table = lc._d4_apply_bright(doc, budgets, budgets_close, "high")

        sprite_kb = {}
        total_ratio = {}
        caps_85 = {t: common.FLUID_TIER_LIMITS[t]["vramCapKB"] for t in ("high", "med", "low")}
        caps_90 = {t: int(common.FLUID_TIER_LIMITS[t]["fxCapKB"] * 0.90) for t in ("high", "med", "low")}
        for t in ("high", "med", "low"):
            sp = sum(e.get("texture_kb", 0) for e in budgets[t].get("effects", []))
            sprite_kb[t] = sp
            rt = fluid_rt_kb.get(t, 0.0)
            total_ratio[t] = round((rt + sp) / common.FLUID_TIER_LIMITS[t]["fxCapKB"], 4)
        for e in doc["effects"]:
            if e["id"] == "D10-stream":
                e["texture_kb"] = int(math.ceil(e.get("texture_kb", 0) + fluid_rt_kb.get("high", 0.0)))
                e["duration_ms"] = int(D10_CYCLE_S * 1000)
                e["has_low_tier_fallback"] = True
        for t in ("high", "med", "low"):
            tr = (doc["_meta"].get("tiers") or {}).get(t) or {}
            if "D10-stream" in tr:
                tr["D10-stream"]["texture_kb"] = int(math.ceil(sprite_kb[t] + fluid_rt_kb.get(t, 0.0)))
        doc["_meta"]["fluid"] = {
            "rt_kb": fluid_rt_kb,
            "caps_85_kb": caps_85,
            "caps_90_kb": caps_90,
            "total_ratio": total_ratio,
            "sims": fluid_info_tiers,
            "wall_s": round(time.perf_counter() - t0_wall, 2),
        }
        doc["_meta"]["sprite_kb"] = sprite_kb
        doc["_meta"]["d10"] = {
            "readings": {"mid": readings_mid, "close": readings_close},
            "bright_by_cam": bright_table,
            "bright_limit_pct": D10_BRIGHT_LIMIT_PCT,
            "overdraw_limit_with_margin": D10_OD_LIMIT,
            "overdraw_by_cam": {
                t: {
                    name: {
                        "mid": (peaks_mid.get(t) or {}).get(name, {}).get("layers"),
                        "close": (peaks_close.get(t) or {}).get(name, {}).get("layers"),
                    }
                    for name in sorted(set((peaks_mid.get(t) or {}).keys()) | set((peaks_close.get(t) or {}).keys()))
                }
                for t in ("high", "med", "low")
            },
            "meta": d10_meta,
        }
        vram_ok = all(
            fluid_rt_kb.get(t, 99999) <= caps_85[t] and (fluid_rt_kb.get(t, 99999) + sprite_kb[t]) <= caps_90[t]
            for t in ("high", "med", "low")
        )
        results.append(lc.check("20-d10-vram-budget", vram_ok, method, rt_kb=fluid_rt_kb, sprite_kb=sprite_kb,
                                caps_85=caps_85, caps_90=caps_90, total_ratio=total_ratio))
        p = Path(budget_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d10_budget_written"] = str(p)
    out["d10_wall_s"] = round(time.perf_counter() - t0_wall, 2)
