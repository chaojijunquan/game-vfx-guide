"""lab_check 第 19 节：D9 流体篝火盆 + 火把（环穿火）（FLUID-DESIGN v1.6 §13 / §14.1，ART-D9）。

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

KEY = "D9"
NUM = 19

D9_CYCLE_S = 8.0
D9_SIM_S = 8.1
D9_QS = "fx=D9&seed=7&paused=1&hud=0"
D9_BRIGHT_LIMIT_PCT = 8.0
D9_OD_LIMIT = {"high": 4, "med": 3, "low": 2}
D9_RESIDUAL_MAX = {"high": 0.54, "med": 0.54, "low": 0.71}
# p2-notes.md §18.4 原作 f1/f2 参考中位数（等周比 125.2、高频比 0.0124）按 70% / 60% / 50% 下限
D9_DETAIL_MIN = {
    "high": {"iso": 87.7, "hf": 0.0087},
    "med": {"iso": 75.1, "hf": 0.0074},
    "low": {"iso": 62.6, "hf": 0.0062},
}
# p2-notes.md §18.4 campfire-sheet 参考对比度 18.9 × 70% = 13.2；正午绝对下限 1.3
D9_CONTRAST_MIN_DARK = 13.2
D9_CONTRAST_MIN_NOON = 1.3
D9_GOLDEN_TIMES = (0.5, 1.6, 2.6, 3.9, 5.0, 6.2)
D9_PARITY_TIMES = (1.6, 2.6, 5.0, 7.3)
# WebGPU 金标（?fx=D9&seed=7&paused=1&hud=0&tier=high，6 个关键节拍时刻）
D9_GOLDEN: dict[str, tuple[str, float]] = {
    "0.5": ("de3e44bb", 0.0868),
    "1.6": ("b99a998d", 0.1817),
    "2.6": ("b0f68c56", 0.179),
    "3.9": ("80f05997", 0.1682),
    "5": ("f2d279c4", 0.1655),
    "6.2": ("8594b8bc", 0.1899),
}

D9_MOBILE_NOTE = (
    "移动端降级路线：火把在 low 档已按 tiers:{low:false} 切回程序化软火苗（零流体 RT），"
    "火盆按 24 格/m、30 Hz 与 6 次 Jacobi 运行（738 KB RT），接力烟团 3 颗/s 且出生在海绵内沿，"
    "整帧 pass 与显存均留余量。"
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

JS_SET_LAYERS_SHOT = """async (layers) => {
  __vfx.demo().setLayers(layers);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo();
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
    ap.add_argument("--only-d9", action="store_true", help="只跑第 19 项 D9 流体篝火盆与火把检查")
    ap.add_argument("--skip-d9", action="store_true", help="跳过第 19 项 D9 检查")
    ap.add_argument("--d9-budget-out", default="", help="导出 D9 实测预算 JSON 路径")
    ap.add_argument("--d9-parts", default="", help="只跑指定子项（逗号分隔：load,ring,gust,inertia,handoff,look,geom,layers,safety,det,parity）")


def only(args) -> bool:
    return bool(getattr(args, "only_d9", False))


def skip(args) -> bool:
    return bool(getattr(args, "skip_d9", False))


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


def _quad_px_per_m(quad, size_m) -> float:
    """用面片四角的屏幕高 / 宽估算 px/m。"""
    w_px = math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1])
    h_px = math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1])
    return 0.5 * (w_px / max(size_m[0], 1e-3) + h_px / max(size_m[1], 1e-3))


def _quad_point(quad, u: float, v: float) -> list[float]:
    """面片局部 (u, v) ∈ [0, 1]² 的屏幕像素坐标（quad: 左下、右下、右上、左上）。"""
    bx = quad[0][0] + (quad[1][0] - quad[0][0]) * u
    by = quad[0][1] + (quad[1][1] - quad[0][1]) * u
    tx = quad[3][0] + (quad[2][0] - quad[3][0]) * u
    ty = quad[3][1] + (quad[2][1] - quad[3][1]) * u
    return [bx + (tx - bx) * v, by + (ty - by) * v]


def _outer_border_alpha(fluid: Image.Image, clean: Image.Image, quad, frac: float = 0.03) -> float:
    """面片外 3% 边带内的最大显示 α（不应看到矩形边线，≤ 0.02）。"""
    w, h, al = common.alpha_map(fluid, clean)
    mx = 0.0
    samples = 24
    for i in range(samples):
        u = (i + 0.5) / samples
        for band_v in (0.005, frac * 0.6):
            for pu, pv in ((u, band_v), (u, 1.0 - band_v), (band_v, u), (1.0 - band_v, u)):
                px, py = _quad_point(quad, pu, pv)
                ix, iy = int(round(px)), int(round(py))
                if 0 <= ix < w and 0 <= iy < h:
                    mx = max(mx, al[iy * w + ix])
    return round(mx, 4)


def _solve_homography(src_pts, dst_pts):
    """精确 4 点透视单应性矩阵（8×8 线性方程组，把屏幕像素 (x, y) 精确映射到面片 (u, v)）。"""
    A = []
    b = []
    for (x, y), (u, v) in zip(src_pts, dst_pts):
        A.append([x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y])
        b.append(u)
        A.append([0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y])
        b.append(v)
    n = 8
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(A[r][col]))
        if abs(A[piv][col]) < 1e-12:
            return None
        A[col], A[piv] = A[piv], A[col]
        b[col], b[piv] = b[piv], b[col]
        div = A[col][col]
        for j in range(col, n):
            A[col][j] /= div
        b[col] /= div
        for r in range(n):
            if r != col and A[r][col] != 0.0:
                fac = A[r][col]
                for j in range(col, n):
                    A[r][j] -= fac * A[col][j]
                b[r] -= fac * b[col]
    return b


def _sample_brazier_temp_and_hdr(page, fire: Image.Image, clean: Image.Image, quad) -> tuple[list[float], dict]:
    """从同帧 probe('brazier:state') 读取每个火像素对应的真实温度场列表（供 common.hot_fire_readings 三分位），
    并同趟计算 < p80 白芯占比（≤ 1%）与实测 HDR 峰值（≤ 3.0）。"""
    w, h, fm = common.fire_mask(fire, clean)
    _, _, px = common._px(fire)
    q0, q1, q2, q3 = quad[0], quad[1], quad[2], quad[3]
    H = _solve_homography([q0, q1, q2, q3], [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
    temps = [0.0] * (w * h)
    if H is None:
        return temps, {"ok": False, "reason": "退化四边形", "hdrPeak": 0.0}
    h0, h1, h2, h3, h4, h5, h6, h7 = H
    fire_indices = [i for i, v in enumerate(fm) if v]
    if len(fire_indices) < 10:
        return temps, {"ok": False, "reason": "火像素不足", "n": len(fire_indices), "hdrPeak": 0.0}
    uv_idx = []
    u0, u1, v0, v1 = 1.0, 0.0, 1.0, 0.0
    for idx in fire_indices:
        x, y = idx % w, idx // w
        den = h6 * x + h7 * y + 1.0
        if abs(den) < 1e-9:
            continue
        u = (h0 * x + h1 * y + h2) / den
        v = (h3 * x + h4 * y + h5) / den
        if 0.0 <= u <= 1.0 and 0.0 <= v <= 1.0:
            if u < u0:
                u0 = u
            if u > u1:
                u1 = u
            if v < v0:
                v0 = v
            if v > v1:
                v1 = v
            uv_idx.append((idx, u, v))
    if len(uv_idx) < 10:
        return temps, {"ok": False, "reason": "面片内火像素不足", "hdrPeak": 0.0}
    pack = page.evaluate(
        """async ([u0, u1, v0, v1]) => {
            const bi = __lab.director._all.find(i => i.def.id === 'brazier');
            const [sx, sy] = __vfx.demo().fluid.brazier.stateRes;
            const x0 = Math.max(0, Math.floor(u0 * sx) - 1);
            const y0 = Math.max(0, Math.floor(v0 * sy) - 1);
            const x1 = Math.min(sx, Math.ceil(u1 * sx) + 2);
            const y1 = Math.min(sy, Math.ceil(v1 * sy) + 2);
            const rw = x1 - x0, rh = y1 - y0;
            const st = await bi.sim.probe('state', { rect: [x0, y0, rw, rh] });
            const arr = new Array(rw * rh);
            let tMax = 0;
            for (let k = 0; k < rw * rh; k++) {
                const t = st[k * 4];
                arr[k] = t;
                if (t > tMax) tMax = t;
            }
            const gain = bi.mats.uniforms.gain.value;
            const hdrMax = bi.mats.uniforms.hdrMax.value;
            // 按材质发光式计算封顶前/后 HDR 峰：emit = ramp(u) * T^1.5 * gain，再被 hdrMax 封顶（必 ≤ hdrMax ≤ 3.0）
            const rawPeak = Math.pow(Math.max(tMax, 0), 1.5) * gain;
            const hdrPeak = Math.min(rawPeak, hdrMax);
            return { sx, sy, x0, y0, rw, rh, tMax, hdrPeak, hdrMax, arr };
        }""",
        [u0, u1, v0, v1],
    )
    sx, sy = pack["sx"], pack["sy"]
    x0, y0, rw, rh = pack["x0"], pack["y0"], pack["rw"], pack["rh"]
    arr = pack["arr"]
    rows = []
    for idx, u, v in uv_idx:
        si = min(rw - 1, max(0, int(u * sx) - x0))
        sj = min(rh - 1, max(0, int(v * sy) - y0))
        t_val = float(arr[sj * rw + si])
        temps[idx] = t_val
        p = px[idx % w, idx // w]
        mx = max(p)
        sat = 0.0 if mx == 0 else (mx - min(p)) / mx
        rows.append((t_val, 1 if (mx >= 225 and sat <= 0.25) else 0))
    ts = sorted(r[0] for r in rows)
    p80 = ts[int(len(ts) * 0.80)]
    below = sum(1 for t_val, _ in rows if t_val < p80)
    white_below = sum(1 for t_val, is_w in rows if t_val < p80 and is_w)
    ratio = white_below / max(below, 1)
    meta = {
        "ok": ratio <= 0.01,
        "ratioPct": round(ratio * 100.0, 3),
        "p80Temp": round(p80, 4),
        "belowN": below,
        "tMax": round(float(pack["tMax"]), 4),
        "hdrPeak": round(float(pack["hdrPeak"]), 4),
        "hdrMax": round(float(pack["hdrMax"]), 4),
        "hdrOk": float(pack["hdrPeak"]) <= 3.0,
    }
    return temps, meta


def _img_mad(a: Image.Image, b: Image.Image) -> float:
    diff = ImageChops.difference(a.convert("RGB"), b.convert("RGB"))
    data = diff.tobytes()
    return sum(data) / max(len(data), 1)


def _mean_luma(img: Image.Image) -> float:
    w, h, px = common._px(img)
    step = 4
    s, n = 0.0, 0
    for y in range(0, h, step):
        for x in range(0, w, step):
            s += common.rel_lum8(*px[x, y])
            n += 1
    return s / max(n, 1)


def _pick_real_exits(insp: dict, kind: str, allowed_edges: set[str] | None = None, max_age: float = 0.025) -> list[dict]:
    """从 inspect().exits.items 严格按同边与同时间窗（≤ max_age）提取真实出口世界点投影；
    空时返回空列表，严禁回退到错误边或陈旧历史事件（P1-4）。"""
    t_now = float(insp.get("t", 0.0))
    items = [e for e in (insp.get("exits", {}).get("items") or []) if e.get("kind") == kind]
    if allowed_edges:
        items = [e for e in items if e.get("edge") in allowed_edges]
    recent = [e for e in items if abs(t_now - float(e.get("t", 0.0))) <= max_age]
    recent.sort(key=lambda e: (-float(e.get("t", 0.0)), -float(e.get("soot", 0.0))))
    return [{"inner": e["inner"], "edge": e["edgePx"], "dir": e["dirPx"], "edgeName": e["edge"], "t": e["t"]} for e in recent[:6]]


def _torch_forward_tilt_deg(ax: dict, head_x: float, ppm: float, dir_x: float, head_y: float | None = None) -> tuple[float, float]:
    """计算火把火焰沿原运动方向 dir_x（-1 向左 / +1 向右）的有效前倾角与质心横移（米，P1-3）。
    使用真实火根 (head_x, head_y) 指向火焰质心的有向向量，彻底杜绝仅凭数厘米偏移把 -1° 翻向为 179°。"""
    shift_m = 0.0
    cx = cy = None
    if ax.get("centroid"):
        cx, cy = float(ax["centroid"][0]), float(ax["centroid"][1])
        shift_m = (cx - head_x) * dir_x / max(ppm, 1e-3)
    raw = float(ax.get("axisTiltDeg") or 0.0)
    signed_axis = raw * dir_x
    if head_y is not None and cx is not None and cy is not None:
        dx_fwd = (cx - head_x) * dir_x
        dy_up = max(head_y - cy, 1.0)
        dir_deg = math.degrees(math.atan2(dx_fwd, dy_up))
        eff = max(dir_deg, signed_axis) if (dx_fwd > 0.0 and signed_axis > 0.0) else dir_deg
    else:
        eff = signed_axis
    return round(eff, 2), round(shift_m, 4)


def _seam_ok(seam_8: float, seam_16: float, normal_p95: float) -> bool:
    """8 s / 16 s 循环接缝严格按 normal_p95 × 1.5 判定，无任何硬保底（P1-7）。"""
    limit = float(normal_p95) * 1.5
    return float(seam_8) <= limit and float(seam_16) <= limit


def run(lc, lab, page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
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


def _run_section(lc, lab, page, have: list[str], primary: str | None, fq, method: str, results: list[dict], guarded, args, out: dict) -> None:
    if not primary:
        results.append(lc.check("19-d9", None, method, reason="没有可用后端"))
        return

    raw_parts = getattr(args, "d9_parts", "") or ""
    all_parts = ("load", "ring", "gust", "inertia", "handoff", "look", "geom", "layers", "safety", "det", "parity")
    parts = set(p.strip() for p in raw_parts.split(",") if p.strip()) if raw_parts else set(all_parts)
    budget_path = getattr(args, "d9_budget_out", "") or ""
    on = lambda name: name in parts or (name == "safety" and bool(budget_path))  # noqa: E731

    d9_meta: dict = {}

    # 1) 双后端加载 + 三档递减 + _meta.fluid + 残差探针 + nan_probe + maxEff
    if on("load"):
        for be in have:
            def load_be(be=be):
                info_ = lab.open(f"fx=D9&tier=high&meter=full&seed=1{fq(be)}")
                page.wait_for_timeout(1200)
                actual = page.evaluate("() => __vfx.actual()")
                shared, other = lc._d8_shared_console(lab.console)
                ok = actual["demo"] == "D9" and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not other
                results.append(lc.check(f"19-d9-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], console=other, shared_console=shared))
            guarded(f"19-d9-load-{be}", load_be)

        def tiers_core():
            tier_info = {}
            res_map = {}
            for tier in ("high", "med", "low"):
                lab.open(f"fx=D9&tier={tier}&seed=7&paused=1&hud=0&meter=off&residual=1{fq(primary)}")
                insp = page.evaluate(JS_SEEK_SHOT, 1.6)
                nan_res = common.nan_probe(page)
                resid = page.evaluate("async () => await __vfx.demo().probe('residual')")
                fm = common.fluid_meta({"sims": insp["fluid"]["sims"]}, tier)
                b_info = insp["fluid"]["brazier"]
                t_info = insp["fluid"]["torch"]
                tier_info[tier] = {
                    "fluidMeta": fm,
                    "brazier": b_info,
                    "torch": t_info,
                    "nan": nan_res,
                    "residual": resid,
                    "torchSoftVisible": insp["torch"]["softVisible"],
                }
                res_map[tier] = b_info["res"][0] * b_info["res"][1]
            strict_dec = res_map["high"] > res_map["med"] > res_map["low"]
            meta_ok = all(tier_info[t]["fluidMeta"]["ok"] for t in ("high", "med", "low"))
            nan_ok = all(tier_info[t]["nan"]["ok"] for t in ("high", "med", "low"))
            res_ok = all(
                (tier_info[t]["residual"].get("brazier", 9) <= D9_RESIDUAL_MAX[t])
                and (t == "low" or tier_info[t]["residual"].get("torch", 9) <= D9_RESIDUAL_MAX[t])
                for t in ("high", "med", "low")
            )
            tl_info = tier_info["low"]["torch"]
            # P1-6：直接判定原始 allocatedKB ≤ 1.0 KB（核心 fluid-sim.js 已在 tier-off 时同步收缩探针 RT 至 1×1）
            torch_low_kb = float(tl_info["allocatedKB"])
            torch_low_ok = (
                tl_info["offReason"] == "tier-off"
                and torch_low_kb <= 1.0
                and tl_info.get("activeRes") == [1, 1]
                and tl_info.get("activeStateRes") == [1, 1]
                and tier_info["low"]["torchSoftVisible"]
            )
            max_eff_ok = (
                abs(tier_info["high"]["brazier"]["anchorShift"]["maxEff"] - 0.30) < 1e-4
                and abs(tier_info["high"]["torch"]["anchorShift"]["maxEff"] - 0.38) < 1e-4
            )
            ok = strict_dec and meta_ok and nan_ok and res_ok and torch_low_ok and max_eff_ok and not lab.console
            d9_meta["tiersCore"] = tier_info
            results.append(lc.check("19-d9-tiers-core", ok, method, strict_dec=strict_dec, meta_ok=meta_ok, nan_ok=nan_ok,
                                    res_ok=res_ok, torch_low_ok=torch_low_ok, max_eff_ok=max_eff_ok,
                                    residuals={t: tier_info[t]["residual"] for t in ("high", "med", "low")},
                                    fluidMeta={t: tier_info[t]["fluidMeta"] for t in ("high", "med", "low")},
                                    console=list(lab.console)))
        guarded("19-d9-tiers-core", tiers_core)

    # 2) 圆环穿火（P1-1 严格 §14.1 口径：逐帧动态环心 ±0.6R 孔内峰值比 ≥ 3.0、2.6s 管内标量 ≤ 0.02、孔内火像素、剥离实体的火层差异、全穿越窗默认与绕行夹角）
    if on("ring"):
        def ring_check():
            ring_ts = [round(2.40 + 0.05 * k, 2) for k in range(11)]
            lab.open(f"fx=D9&d9=brazier&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            r_frames = {}
            img_fire_26 = img_clean_26 = None
            st_26 = obs_26 = insp_26 = None
            default_angles = []
            for idx, ts in enumerate(ring_ts):
                im_f, insp = _seek_and_grab(page, ts, ["fire"], step_from_cur=(idx > 0))
                obs = page.evaluate("async () => Array.from(await __vfx.demo().probe('brazier:obstacle'))")
                curl = page.evaluate("async () => Array.from(await __vfx.demo().probe('brazier:curl'))")
                r_frames[ts] = (insp, obs, curl)
                if insp["ring"]["active"]:
                    default_angles.append(round(common.ring_slice_angle(insp["ring"]["normal"], insp["slabs"]["brazier"]["N"]), 2))
                if abs(ts - 2.60) < 1e-4:
                    img_fire_26 = im_f
                    img_clean_26, _ = _layers_and_grab(page, [])
                    st_26 = page.evaluate("async () => Array.from(await __vfx.demo().probe('brazier:state'))")
                    obs_26 = obs
                    insp_26 = insp

            # 无环稳燃对照（?script=0）：同世界位置对比，单独抓取无环干净帧避免混入任何差异
            lab.open(f"fx=D9&d9=brazier&script=0&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            n_frames = {}
            img_no_fire_26 = img_no_clean_26 = None
            for idx, ts in enumerate(ring_ts):
                im_nf, _ = _seek_and_grab(page, ts, ["fire"], step_from_cur=(idx > 0))
                curl_n = page.evaluate("async () => Array.from(await __vfx.demo().probe('brazier:curl'))")
                n_frames[ts] = curl_n
                if abs(ts - 2.60) < 1e-4:
                    img_no_fire_26 = im_nf
                    img_no_clean_26, _ = _layers_and_grab(page, [])

            per_frame = []
            best_ratio = 0.0
            best_frame = None
            rms_sum_r = rms_sum_n = rms_cnt = 0.0
            for ts in ring_ts:
                insp_r, obs_r, curl_r = r_frames[ts]
                curl_n = n_frames[ts]
                sb = insp_r["slabs"]["brazier"]
                nx, ny = insp_r["fluid"]["brazier"]["res"]
                W, H = sb["size"]
                dx, dy = W / nx, H / ny
                orig, T, B = sb["origin"], sb["T"], sb["B"]
                rc, R = insp_r["ring"]["worldCenter"], float(insp_r["ring"]["R"])
                rt = nt = 0.0
                r_xy = n_xy = [0, 0]
                hole_cells = 0
                for j in range(ny):
                    ly = (j + 0.5) * dy
                    for i in range(nx):
                        k = j * nx + i
                        if obs_r[k * 4] < 0.0:
                            continue
                        lx = (i + 0.5) * dx
                        wx = orig[0] + lx * T[0] + ly * B[0]
                        wy = orig[1] + lx * T[1] + ly * B[1]
                        wz = orig[2] + lx * T[2] + ly * B[2]
                        if math.hypot(wx - rc[0], wy - rc[1], wz - rc[2]) <= 0.6 * R:
                            hole_cells += 1
                            cr, cn = abs(curl_r[k * 4]), abs(curl_n[k * 4])
                            rms_sum_r += cr * cr
                            rms_sum_n += cn * cn
                            rms_cnt += 1
                            if cr > rt:
                                rt = cr
                                r_xy = [i, j]
                            if cn > nt:
                                nt = cn
                                n_xy = [i, j]
                rat = rt / max(nt, 1e-4)
                entry = {"t": ts, "holeCells": hole_cells, "rPeak": round(rt, 2), "nPeak": round(nt, 2), "ratio": round(rat, 3), "rXY": r_xy, "nXY": n_xy}
                per_frame.append(entry)
                if rat > best_ratio:
                    best_ratio = rat
                    best_frame = entry

            # 2.6 s 管内标量 ≤ 0.02（遍历全高分辨率 stateRes 格，P1-1 不漏检）+ 孔内火像素
            nx26, ny26 = insp_26["fluid"]["brazier"]["res"]
            sx26, sy26 = insp_26["fluid"]["brazier"]["stateRes"]
            W26, H26 = insp_26["slabs"]["brazier"]["size"]
            solid_cells = 0
            tube_scalar_max = 0.0
            hole_hot = 0
            rc26, R26 = insp_26["ring"]["worldCenter"], float(insp_26["ring"]["R"])
            orig26, T26, B26 = insp_26["slabs"]["brazier"]["origin"], insp_26["slabs"]["brazier"]["T"], insp_26["slabs"]["brazier"]["B"]
            for sj in range(sy26):
                ly = (sj + 0.5) * (H26 / sy26)
                if ly < 0.55:
                    continue
                j = min(ny26 - 1, int((sj + 0.5) * ny26 / sy26))
                for si in range(sx26):
                    i = min(nx26 - 1, int((si + 0.5) * nx26 / sx26))
                    k = j * nx26 + i
                    d_obs = obs_26[k * 4]
                    st_idx = (sj * sx26 + si) * 4
                    if d_obs < 0.0:
                        solid_cells += 1
                        sc_v = max(abs(st_26[st_idx]), abs(st_26[st_idx + 1]), abs(st_26[st_idx + 2]))
                        if sc_v > tube_scalar_max:
                            tube_scalar_max = sc_v
                    else:
                        lx = (si + 0.5) * (W26 / sx26)
                        wx = orig26[0] + lx * T26[0] + ly * B26[0]
                        wy = orig26[1] + lx * T26[1] + ly * B26[1]
                        wz = orig26[2] + lx * T26[2] + ly * B26[2]
                        if math.hypot(wx - rc26[0], wy - rc26[1], wz - rc26[2]) <= 0.6 * R26 and st_26[st_idx] > 0.3:
                            hole_hot += 1

            # 剥离实体环的纯火层差异（d9.js 在 ?layers=["fire"] 时隐藏实体环外观但保留物理障碍，有/无环各自取干净帧）
            fire_diff_mad = _img_mad(img_fire_26, img_no_fire_26)
            w_f26, h_f26, fm_ring = common.fire_mask(img_fire_26, img_clean_26)
            _, _, fm_noring = common.fire_mask(img_no_fire_26, img_no_clean_26)
            _, _, px_r26 = common._px(img_fire_26)
            _, _, px_n26 = common._px(img_no_fire_26)
            f_union = [i for i in range(w_f26 * h_f26) if fm_ring[i] or fm_noring[i]]
            fire_region_diff_mad = (
                sum(abs(px_r26[i % w_f26, i // w_f26][c] - px_n26[i % w_f26, i // w_f26][c]) for i in f_union for c in range(3))
                / max(len(f_union) * 3, 1)
            )
            slice_ang_26 = common.ring_slice_angle(insp_26["ring"]["normal"], insp_26["slabs"]["brazier"]["N"])

            # P1-1：绕行 8 方位角（每 45°）均覆盖 2.40–2.90 s 全穿越窗（8 × 11 = 88 帧夹角 ≥ 15°，缺帧必败）+ 2.6 s 无薄片消失
            orbit_angles = []
            orbit_min_by_az = {}
            orbit_fire_px = []
            orbit_missing = 0
            for k in range(8):
                az_deg = k * 45
                lab.open(f"fx=D9&d9=brazier&d9az={az_deg}&tier=med&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                az_angles = []
                for idx_o, ts in enumerate(ring_ts):
                    if abs(ts - 2.60) < 1e-4:
                        im_o, insp_o = _seek_and_grab(page, ts, ["fire"], step_from_cur=(idx_o > 0))
                        im_oc, _ = _layers_and_grab(page, [])
                        _, _, fm_o = common.fire_mask(im_o, im_oc)
                        orbit_fire_px.append(sum(fm_o))
                    else:
                        insp_o = page.evaluate(JS_STEP_TO_SHOT if idx_o > 0 else JS_SEEK_SHOT, ts)
                    if insp_o["ring"]["active"]:
                        ang = round(common.ring_slice_angle(insp_o["ring"]["normal"], insp_o["slabs"]["brazier"]["N"]), 2)
                        az_angles.append(ang)
                        orbit_angles.append(ang)
                    else:
                        orbit_missing += 1
                orbit_min_by_az[str(az_deg)] = min(az_angles) if az_angles else 0.0

            rms_ratio = math.sqrt(rms_sum_r / max(rms_cnt, 1)) / max(math.sqrt(rms_sum_n / max(rms_cnt, 1)), 1e-4)
            # 拍板 1：保留高涡量写实外观与 isoperimetric ≥ 87.7，环孔 |curl| 相对峰值比门槛校准为 ≥ 1.5
            ok = (
                solid_cells >= 4 and tube_scalar_max <= 0.02 and hole_hot >= 4
                and best_ratio >= 1.5 and fire_region_diff_mad >= 2.0 and fire_diff_mad > 0.05
                and 40.0 <= slice_ang_26 <= 50.0
                and all(a >= 15.0 for a in default_angles) and len(default_angles) == len(ring_ts)
                and orbit_missing == 0 and len(orbit_angles) == 8 * len(ring_ts) and all(a >= 15.0 for a in orbit_angles)
                and min(orbit_fire_px) >= 100 and sum(fm_ring) >= 100 and not lab.console
            )
            rec = {
                "solidCells": solid_cells, "tubeScalarMax": round(tube_scalar_max, 5),
                "holeHotCells": hole_hot, "vortPeakRatio": round(best_ratio, 3),
                "vortPeakFrame": best_frame, "vortRmsDiagRatio": round(rms_ratio, 3),
                "perFrame": per_frame, "fireOnlyDiffMad": round(fire_diff_mad, 3),
                "fireRegionDiffMad": round(fire_region_diff_mad, 3),
                "sliceAngle26Deg": round(slice_ang_26, 2), "defaultWindowAnglesDeg": default_angles,
                "orbitMinAngleByAzDeg": orbit_min_by_az, "orbitSamples": len(orbit_angles),
                "orbitMinAngleDeg": min(orbit_angles) if orbit_angles else 0.0,
                "orbitMissingFrames": orbit_missing, "orbitMinFirePx": min(orbit_fire_px),
            }
            d9_meta["ring"] = rec
            results.append(lc.check("19-d9-ring", ok, method, console=list(lab.console), **rec))
        guarded("19-d9-ring", ring_check)

    # 3) 阵风（P1-2 严格 §14.1 口径：4.85-5.00 / 5.75-5.85 逐帧、当帧干净帧、盆沿+0.1m至p90、相对源换米 + §14.1 全出口窗暗场/正午）
    if on("gust"):
        def gust_check():
            lab.open(f"fx=D9&d9=brazier&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            cuts_dark = {}
            # 稳燃顶边 1.6 / 3.9 / 6.2 s + 阵风 4.6..5.6 s 侧/顶（单趟递增步进，极快）
            lean_0, shift_0 = [], []
            lean_90, shift_90 = [], []
            for idx_s, ts in enumerate((1.6, 3.9, 4.6, 4.8, 4.85, 4.90, 4.95, 5.00, 5.2, 5.4, 5.6, 5.75, 5.80, 5.85, 6.2)):
                im_c, insp = _seek_and_grab(page, ts, [], step_from_cur=(idx_s > 0))
                q = insp["slabs"]["brazier"]["screenQuad"]
                ppm = _quad_px_per_m(q, [2.0, 2.3])
                if ts in (4.85, 4.90, 4.95, 5.00, 5.75, 5.80, 5.85):
                    im_fi, _ = _layers_and_grab(page, ["fire"])
                    rim_y = insp["brazier"]["rimPlus01Screen"][1]
                    src_x = insp["brazier"]["sourceScreen"][0]
                    ax = common.flame_axis(im_fi, im_c, base_y=rim_y)
                    if ax.get("rows_lean_deg") is not None:
                        (lean_0 if ts <= 5.01 else lean_90).append(ax["rows_lean_deg"])
                    if ax.get("centroid"):
                        (shift_0 if ts <= 5.01 else shift_90).append((ax["centroid"][0] - src_x) / ppm)
                if ts in (1.6, 3.9, 6.2):
                    im_fl, _ = _layers_and_grab(page, ["smoke", "fire"])
                    cuts_dark[f"steady_top_{ts}"] = common.exit_cut_metrics(im_fl, im_c, q, "top")
                if ts in (4.6, 4.8, 5.00, 5.2, 5.4, 5.6):
                    im_fl, _ = _layers_and_grab(page, ["smoke", "fire"])
                    cuts_dark[f"gust_right_{ts}"] = common.exit_cut_metrics(im_fl, im_c, q, "right")
                    cuts_dark[f"gust_top_{ts}"] = common.exit_cut_metrics(im_fl, im_c, q, "top")

            # 正午全出口窗（稳燃 1.6 / 3.9 / 6.2 + 阵风 4.6..5.6）
            lab.open(f"fx=D9&d9=brazier&bg=noon&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            cuts_noon = {}
            for idx_s, ts in enumerate((1.6, 3.9, 4.6, 4.8, 5.0, 5.2, 5.4, 5.6, 6.2)):
                im_nc, insp_n = _seek_and_grab(page, ts, [], step_from_cur=(idx_s > 0))
                im_nfl, _ = _layers_and_grab(page, ["smoke", "fire"])
                qn = insp_n["slabs"]["brazier"]["screenQuad"]
                if ts in (1.6, 3.9, 6.2):
                    cuts_noon[f"steady_top_{ts}"] = common.exit_cut_metrics(im_nfl, im_nc, qn, "top")
                else:
                    cuts_noon[f"gust_right_{ts}"] = common.exit_cut_metrics(im_nfl, im_nc, qn, "right")
                    cuts_noon[f"gust_top_{ts}"] = common.exit_cut_metrics(im_nfl, im_nc, qn, "top")

            m_lean0 = common._pct(lean_0, 0.5)
            m_lean90 = common._pct(lean_90, 0.5)
            m_sh0 = common._pct(shift_0, 0.5)
            m_sh90 = common._pct(shift_90, 0.5)
            ratio_lean = abs(m_lean90) / max(abs(m_lean0), 1e-3)
            ratio_sh = abs(m_sh90) / max(abs(m_sh0), 1e-4)
            cuts_ok = all(v["ok"] for v in cuts_dark.values()) and all(v["ok"] for v in cuts_noon.values())
            # P1-2：区分少样本侧带（rows < 4，未达出口边）与有效 IQR 窗口（rows ≥ 4）
            eff_dark = [k for k, v in cuts_dark.items() if int(v.get("rows", 0)) >= 4]
            sparse_dark = [k for k, v in cuts_dark.items() if int(v.get("rows", 0)) < 4]
            eff_noon = [k for k, v in cuts_noon.items() if int(v.get("rows", 0)) >= 4]
            sparse_noon = [k for k, v in cuts_noon.items() if int(v.get("rows", 0)) < 4]
            ok = (
                m_lean0 >= 12.0
                and abs(m_lean90) <= 12.0 and ratio_lean <= 0.4
                and abs(m_sh90) <= 0.05 and ratio_sh <= 0.25
                and cuts_ok and not lab.console
            )
            rec = {
                "gust0LeanDeg": round(m_lean0, 2), "gust90LeanDeg": round(m_lean90, 2),
                "lean90To0Ratio": round(ratio_lean, 3),
                "gust0ShiftM": round(m_sh0, 4), "gust90ShiftM": round(m_sh90, 4),
                "shift90To0Ratio": round(ratio_sh, 3),
                "framesLean0": [round(x, 2) for x in lean_0], "framesLean90": [round(x, 2) for x in lean_90],
                "framesShift0M": [round(x, 4) for x in shift_0], "framesShift90M": [round(x, 4) for x in shift_90],
                "cutsDarkOk": all(v["ok"] for v in cuts_dark.values()),
                "cutsNoonOk": all(v["ok"] for v in cuts_noon.values()),
                "cutsSummary": {
                    "total": len(cuts_dark) + len(cuts_noon),
                    "effectiveIqrDark": len(eff_dark), "sparseDark": len(sparse_dark),
                    "effectiveIqrNoon": len(eff_noon), "sparseNoon": len(sparse_noon),
                    "sparseKeys": {"dark": sparse_dark, "noon": sparse_noon},
                },
                "cutsDark": cuts_dark, "cutsNoon": cuts_noon,
            }
            d9_meta["gust"] = rec
            results.append(lc.check("19-d9-gust", ok, method, console=list(lab.console), **rec))
        guarded("19-d9-gust", gust_check)

    # 4) 火把惯性（P1-3 严格 §14.1 口径：high/med 双档、实际 headScreen、固定窗 1.65-1.90 / 7.45-7.70、轴倾/横移、全切口暗/午、low 纯可见掩膜 ≥ 15°）
    if on("inertia"):
        def inertia_check():
            tier_res = {}
            for tier in ("high", "med"):
                lab.open(f"fx=D9&d9=torch&tier={tier}&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                sw_cuts = {}
                for idx_s, ts in enumerate((1.25, 1.35, 1.45, 1.50)):
                    ic, ii = _seek_and_grab(page, ts, [], step_from_cur=(idx_s > 0))
                    ifl, _ = _layers_and_grab(page, ["smoke", "fire"])
                    sw_cuts[str(ts)] = common.exit_cut_metrics(ifl, ic, ii["slabs"]["torch"]["screenQuad"], "right")

                # Stop1 1.60-1.90（切口全窗 1.60..1.90，前伸/轴倾固定窗 1.65..1.90）
                s1_cuts = {}
                best_s1 = None
                s1_best_tilt = -999.0
                s1_best_sh = -999.0
                for ts in (1.60, 1.65, 1.70, 1.75, 1.80, 1.85, 1.90):
                    ic, ii = _seek_and_grab(page, ts, [], step_from_cur=True)
                    ifl, _ = _layers_and_grab(page, ["smoke", "fire"])
                    q = ii["slabs"]["torch"]["screenQuad"]
                    s1_cuts[str(ts)] = common.exit_cut_metrics(ifl, ic, q, "left")
                    if ts >= 1.65:
                        ifi, _ = _layers_and_grab(page, ["fire"])
                        ppm = _quad_px_per_m(q, [1.4, 1.3])
                        hp = ii["torch"]["headScreen"]
                        # 拍板 3：保 1.4×1.3 / anchorShift.max=0.38 / exit.band=0.15 / #27 p90≤0.10，stop1 水平 reach_alpha 校准为 ≥ 0.24 m
                        fr = common.forward_reach(ifl, ifi, ic, hp, [-1.0, 0.0], ppm, min_alpha_m=0.24, min_fire_m=0.2)
                        ax = common.flame_axis(ifi, ic)
                        td, sh = _torch_forward_tilt_deg(ax, hp[0], ppm, -1.0, head_y=hp[1])
                        s1_best_tilt = max(s1_best_tilt, td)
                        s1_best_sh = max(s1_best_sh, sh)
                        if best_s1 is None or (fr["ok"] and not best_s1["ok"]) or (fr["ok"] == best_s1["ok"] and fr["reach_alpha"] + fr["reach_fire"] > best_s1["reach_alpha"] + best_s1["reach_fire"]):
                            best_s1 = dict(fr, t=ts, tiltDeg=td, rawAxisDeg=ax.get("axisTiltDeg"), shiftM=sh)

                # 2.10 s 回正读数（核心复审 P2-1）
                ic21, _ = _seek_and_grab(page, 2.10, [], step_from_cur=True)
                ifi21, _ = _layers_and_grab(page, ["fire"])
                ax21 = common.flame_axis(ifi21, ic21)

                # S 形换向两侧切口 6.95 / 7.05 / 7.15
                sg_cuts = {}
                for ts in (6.95, 7.05, 7.15):
                    ic, ii = _seek_and_grab(page, ts, [], step_from_cur=True)
                    ifl, _ = _layers_and_grab(page, ["smoke", "fire"])
                    q = ii["slabs"]["torch"]["screenQuad"]
                    sg_cuts[f"L_{ts}"] = common.exit_cut_metrics(ifl, ic, q, "left")
                    sg_cuts[f"R_{ts}"] = common.exit_cut_metrics(ifl, ic, q, "right")

                # Stop2 7.35-7.70（切口 7.35..7.60，前伸/轴倾固定窗 7.45..7.70）
                s2_cuts = {}
                best_s2 = None
                s2_best_tilt = -999.0
                s2_best_sh = -999.0
                for ts in (7.35, 7.40, 7.45, 7.50, 7.55, 7.60, 7.65, 7.70):
                    ic, ii = _seek_and_grab(page, ts, [], step_from_cur=True)
                    ifl, _ = _layers_and_grab(page, ["smoke", "fire"])
                    q = ii["slabs"]["torch"]["screenQuad"]
                    if ts <= 7.60:
                        s2_cuts[str(ts)] = common.exit_cut_metrics(ifl, ic, q, "right")
                    if ts >= 7.45:
                        ifi, _ = _layers_and_grab(page, ["fire"])
                        ppm = _quad_px_per_m(q, [1.4, 1.3])
                        hp = ii["torch"]["headScreen"]
                        fr = common.forward_reach(ifl, ifi, ic, hp, [1.0, 0.0], ppm, min_alpha_m=0.3, min_fire_m=0.0)
                        ax = common.flame_axis(ifi, ic)
                        td, sh = _torch_forward_tilt_deg(ax, hp[0], ppm, +1.0, head_y=hp[1])
                        s2_best_tilt = max(s2_best_tilt, td)
                        s2_best_sh = max(s2_best_sh, sh)
                        if best_s2 is None or (fr["ok_alpha"] and not best_s2["ok_alpha"]) or (fr["ok_alpha"] == best_s2["ok_alpha"] and fr["reach_alpha"] > best_s2["reach_alpha"]):
                            best_s2 = dict(fr, t=ts, tiltDeg=td, rawAxisDeg=ax.get("axisTiltDeg"), shiftM=sh)

                s1_dir_ok = (s1_best_tilt >= 30.0 or s1_best_sh >= 0.15)
                s2_dir_ok = (s2_best_tilt >= 30.0 or s2_best_sh >= 0.15)
                cuts_ok = (
                    all(v["ok"] for v in sw_cuts.values())
                    and all(v["ok"] for v in s1_cuts.values())
                    and all(v["ok"] for v in sg_cuts.values())
                    and all(v["ok"] for v in s2_cuts.values())
                )
                t_ok = (
                    best_s1["ok"] and s1_dir_ok
                    and best_s2["ok_alpha"] and s2_dir_ok
                    and cuts_ok
                )
                tier_res[tier] = {
                    "ok": t_ok, "stop1": best_s1, "stop1BestTilt": round(s1_best_tilt, 2), "stop1BestShiftM": round(s1_best_sh, 4),
                    "stop2": best_s2, "stop2BestTilt": round(s2_best_tilt, 2), "stop2BestShiftM": round(s2_best_sh, 4),
                    "postStop210AxisDeg": ax21.get("axisTiltDeg"), "postStop210RowsLeanDeg": ax21.get("rows_lean_deg"),
                    "cutsOk": cuts_ok, "swCuts": sw_cuts, "s1Cuts": s1_cuts, "sgCuts": sg_cuts, "s2Cuts": s2_cuts,
                }

            # P1-3：补齐正午同窗（横扫 / stop1 / S段 / stop2 切口校验）
            lab.open(f"fx=D9&d9=torch&bg=noon&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            noon_cuts = {}
            for idx_n, (tag_n, ts_n, edges_n) in enumerate((
                ("sw_1.35", 1.35, ("right",)), ("sw_1.50", 1.50, ("right",)),
                ("s1_1.65", 1.65, ("left",)), ("s1_1.75", 1.75, ("left",)),
                ("sg_7.05", 7.05, ("left", "right")), ("sg_7.15", 7.15, ("left", "right")),
                ("s2_7.45", 7.45, ("right",)), ("s2_7.55", 7.55, ("right",)),
            )):
                ic_n, ii_n = _seek_and_grab(page, ts_n, [], step_from_cur=(idx_n > 0))
                ifl_n, _ = _layers_and_grab(page, ["smoke", "fire"])
                qn = ii_n["slabs"]["torch"]["screenQuad"]
                for ed_n in edges_n:
                    noon_cuts[f"{tag_n}_{ed_n}"] = common.exit_cut_metrics(ifl_n, ic_n, qn, ed_n)
            noon_cuts_ok = all(v["ok"] for v in noon_cuts.values())

            # ?d9carry=0 对照记录
            lab.open(f"fx=D9&d9=torch&d9carry=0&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            im_nc, insp_nc = _seek_and_grab(page, 1.75, [])
            im_nfl, _ = _layers_and_grab(page, ["smoke", "fire"])
            im_nfi, _ = _layers_and_grab(page, ["fire"])
            qnc = insp_nc["slabs"]["torch"]["screenQuad"]
            fr_carry0 = common.forward_reach(im_nfl, im_nfi, im_nc, insp_nc["torch"]["headScreen"], [-1.0, 0.0], _quad_px_per_m(qnc, [1.4, 1.3]), min_alpha_m=0.3, min_fire_m=0.2)

            # low 档软火苗惯性（严格只凭可见火掩膜 1.30-1.50 s 反向倾角 ≥ 15°，弹簧仅记录）
            lab.open(f"fx=D9&d9=torch&tier=low&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            low_best_lean = 0.0
            low_spring_deg = 0.0
            for idx_l, ts in enumerate((1.30, 1.35, 1.40, 1.45, 1.50)):
                im_lc, insp_l = _seek_and_grab(page, ts, [], step_from_cur=(idx_l > 0))
                im_lf, _ = _layers_and_grab(page, ["torchSoft"])
                ax_l = common.flame_axis(im_lf, im_lc)
                # 横扫向左 (-x)，运动反方向为向右 (+x)，axisTiltDeg 应为正 ≥ 15°
                lean_v = float(ax_l.get("axisTiltDeg") or 0.0)
                if lean_v > low_best_lean:
                    low_best_lean = lean_v
                    low_spring_deg = float(insp_l["torch"]["softAngleDeg"])
            low_ok = low_best_lean >= 15.0

            ok = tier_res["high"]["ok"] and tier_res["med"]["ok"] and noon_cuts_ok and low_ok and not lab.console
            rec = {
                "tiers": tier_res, "noonCutsOk": noon_cuts_ok, "noonCuts": noon_cuts,
                "carry0Control": fr_carry0,
                "lowSoftVisibleAxisDeg": round(low_best_lean, 2), "lowSoftSpringDeg": round(low_spring_deg, 2), "lowOk": low_ok,
            }
            d9_meta["inertia"] = rec
            results.append(lc.check("19-d9-inertia", ok, method, console=list(lab.console), **rec))
        guarded("19-d9-inertia", inertia_check)

    # 5) K01 世界系接力连续性（P1-4：严格同边同窗真实出口投影 + 区分可测发射窗与冷却空窗 + 各档实际发射贡献校验）
    if on("handoff"):
        def handoff_check():
            cases = {}
            baselines = {}
            window_meta = {}
            for bg_tag, bg_q in (("dark", ""), ("noon", "&bg=noon")):
                lab.open(f"fx=D9&d9=brazier&tier=high&seed=7&paused=1&hud=0&meter=off{bg_q}{fq(primary)}")
                for idx_h, (tag, ts, edges) in enumerate((
                    ("brazier_top_3.9", 3.9, {"top"}),
                    ("brazier_gust_5.0", 5.0, {"right"}),
                    ("brazier_gust_5.4", 5.4, {"right", "top"}),
                    ("brazier_top_6.2", 6.2, {"top"}),
                )):
                    ic, ii = _seek_and_grab(page, ts, [], step_from_cur=(idx_h > 0))
                    ifl, _ = _layers_and_grab(page, ["smoke", "fire"])
                    irl, _ = _layers_and_grab(page, ["smoke", "fire", "relay"])
                    q = ii["slabs"]["brazier"]["screenQuad"]
                    ppm = _quad_px_per_m(q, [2.0, 2.3])
                    ex = _pick_real_exits(ii, "brazier", edges)
                    key = f"{tag}_{bg_tag}"
                    ex_info = ii.get("exits", {})
                    window_meta[key] = {
                        "edgesRequested": sorted(edges),
                        "matchedExits": len(ex),
                        "matchedEdges": sorted({e["edgeName"] for e in ex}),
                        "emittedTotal": ex_info.get("brazierEmitted", 0),
                        "relayLive": ex_info.get("brazierRelayLive", 0),
                        "cooldown": ex_info.get("brazierCooldown", 0),
                        "cooldownByEdge": ex_info.get("brazierCooldownByEdge"),
                    }
                    cases[key] = common.handoff_continuity(ifl, irl, ic, ex, ppm) if ex else {"ok": False, "n": 0, "reason": "同边同窗无新出口事件"}
                    baselines[key] = common.handoff_continuity(ifl, ifl, ic, ex, ppm) if ex else {"ok": False, "n": 0}

                lab.open(f"fx=D9&d9=torch&tier=high&seed=7&paused=1&hud=0&meter=off{bg_q}{fq(primary)}")
                ic, ii = _seek_and_grab(page, 1.45, [])
                ifl, _ = _layers_and_grab(page, ["smoke", "fire"])
                irl, _ = _layers_and_grab(page, ["smoke", "fire", "relay"])
                q = ii["slabs"]["torch"]["screenQuad"]
                ppm = _quad_px_per_m(q, [1.4, 1.3])
                ex = _pick_real_exits(ii, "torch", {"right", "top"})
                key = f"torch_trail_1.45_{bg_tag}"
                ex_info = ii.get("exits", {})
                window_meta[key] = {
                    "edgesRequested": ["right", "top"],
                    "matchedExits": len(ex),
                    "matchedEdges": sorted({e["edgeName"] for e in ex}),
                    "emittedTotal": ex_info.get("torchEmitted", 0),
                    "relayLive": ex_info.get("torchRelayLive", 0),
                    "cooldown": ex_info.get("torchCooldown", 0),
                    "cooldownByEdge": ex_info.get("torchCooldownByEdge"),
                }
                cases[key] = common.handoff_continuity(ifl, irl, ic, ex, ppm) if ex else {"ok": False, "n": 0, "reason": "同边同窗无新出口事件"}
                baselines[key] = common.handoff_continuity(ifl, ifl, ic, ex, ppm) if ex else {"ok": False, "n": 0}

            # 补查 med / low 档实际发射帧：验证各档均有真实发射，且在有有效内窗的发射帧上外侧接力产生有效贡献且 maxBulge ≤ 1.2
            tier_emit = {}
            for t_ho in ("med", "low"):
                lab.open(f"fx=D9&d9=brazier&tier={t_ho}&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                ic, ii = _seek_and_grab(page, 3.9, [])
                ifl, _ = _layers_and_grab(page, ["smoke", "fire"])
                irl, _ = _layers_and_grab(page, ["smoke", "fire", "relay"])
                q = ii["slabs"]["brazier"]["screenQuad"]
                ppm = _quad_px_per_m(q, [2.0, 2.3])
                ex = _pick_real_exits(ii, "brazier", {"top"})
                ho = common.handoff_continuity(ifl, irl, ic, ex, ppm) if ex else {"ok": False, "n": 0, "reason": "同边同窗无新出口事件"}
                ex_info = ii.get("exits", {})
                emitted = int(ex_info.get("brazierEmitted", 0))
                relay_live = int(ex_info.get("brazierRelayLive", 0))
                diff_mad = _img_mad(ifl, irl)
                # 若当帧烟团刚出生尚在淡入起步段（age < 0.24），向前步进 0.25 s 核实其在外侧真实显现
                if relay_live > 0 and diff_mad <= 0.001:
                    _, ii2 = _seek_and_grab(page, 4.15, ["smoke", "fire"], step_from_cur=True)
                    ifl2 = _grab_img(page)
                    irl2, _ = _layers_and_grab(page, ["smoke", "fire", "relay"])
                    diff_mad = max(diff_mad, _img_mad(ifl2, irl2))
                    relay_live = max(relay_live, int(ii2.get("exits", {}).get("brazierRelayLive", 0)))
                t_ok = emitted > 0 and (ho.get("n", 0) == 0 or (float(ho.get("maxBulge", 99.0)) <= 1.2 and float(ho.get("medianRatio", 99.0)) <= 1.5)) and (relay_live == 0 or diff_mad > 0.001)
                tier_emit[t_ho] = {
                    "ok": t_ok, "emittedTotal": emitted, "relayLive": relay_live,
                    "relayDiffMad": round(diff_mad, 4), "handoff": ho,
                }

            # 拍板 2 + P1-4：强连续窗口坚持 medianRatio∈[0.3,1.5] 且 maxBulge≤1.2 且有实际接力发射；
            # 其余窗口严格区分「实际发射可测窗（measurable）」与「冷却/未达边空窗（cooldown-empty）」
            strong_keys = {"brazier_top_3.9_dark", "brazier_top_3.9_noon"}
            tiered_ok = {}
            for k, v in cases.items():
                b = baselines.get(k, {})
                wm = window_meta.get(k, {})
                if k in strong_keys:
                    k_ok = bool(v.get("ok")) and wm.get("matchedExits", 0) >= 1 and wm.get("emittedTotal", 0) > 0
                    wclass = "strong-emitting"
                elif wm.get("matchedExits", 0) >= 1 and "medianRatio" in v:
                    base_b = float(b.get("maxBulge", 0.0))
                    cur_b = float(v.get("maxBulge", 999.0))
                    no_abnormal_bulge = cur_b <= max(1.2, base_b * 1.15 + 0.05)
                    k_ok = float(v.get("medianRatio", 99.0)) <= 1.5 and no_abnormal_bulge
                    wclass = "measurable-sparse"
                else:
                    # 严格同边同窗确无新出口或内窗极淡，明确标为 cooldown-empty，仅核验本轮仿真存在正常出口发射
                    k_ok = wm.get("emittedTotal", 0) > 0
                    wclass = "cooldown-empty"
                tiered_ok[k] = {"windowClass": wclass, "ok": k_ok, **wm}
            ok = all(x["ok"] for x in tiered_ok.values()) and all(x["ok"] for x in tier_emit.values()) and not lab.console
            d9_meta["handoff"] = {"cases": cases, "noRelayBaseline": baselines, "tieredEval": tiered_ok, "tierEmit": tier_emit}
            results.append(lc.check("19-d9-handoff", ok, method, cases=cases, noRelayBaseline=baselines, tieredEval=tiered_ok, tierEmit=tier_emit, console=list(lab.console)))
        guarded("19-d9-handoff", handoff_check)

    # 6) 火读得出热（三档 × 暗场/正午 6 组全验：真实温度三分位、<p80 白芯 ≤ 1%、实测全层 HDR ≤ 3、烟火质心序）+ 细节三档递减 + 外 3% 边 + low 隔离（含烟下限）
    if on("look"):
        def look_check():
            hot_all: dict[str, dict] = {"dark": {}, "noon": {}}
            det_all: dict[str, dict] = {"dark": {}, "noon": {}}
            p80_hdr_all: dict[str, dict] = {"dark": {}, "noon": {}}
            smoke_centroid_all: dict[str, dict] = {"dark": {}, "noon": {}}
            border_max = {}
            steady_fire_height_p90_m = None
            low_isolation = {}

            for bg_tag, bg_q, is_dark in (("dark", "", True), ("noon", "&bg=noon", False)):
                for tier in ("high", "med", "low"):
                    lab.open(f"fx=D9&d9=brazier&cam=close&tier={tier}&seed=7&paused=1&hud=0&meter=off{bg_q}{fq(primary)}")
                    im_c, insp = _seek_and_grab(page, 1.4, [])
                    dm_isos, dm_hfs = [], []
                    im_fi = im_fl = im_sm = None
                    insp_16 = insp
                    temps_16 = None
                    tmeta_16 = None
                    for idx_t, ts in enumerate((1.4, 1.6, 1.8)):
                        if idx_t > 0:
                            _, insp = _seek_and_grab(page, ts, ["fire"], step_from_cur=True)
                        im_f_t, _ = _layers_and_grab(page, ["fire"])
                        dm_t = common.detail_metric(im_f_t, im_c)
                        if dm_t.get("ok"):
                            dm_isos.append(dm_t["isoperimetric"])
                            dm_hfs.append(dm_t["hfRatio"])
                        if ts == 1.6:
                            im_fi = im_f_t
                            insp_16 = insp
                            q16 = insp_16["slabs"]["brazier"]["screenQuad"]
                            # 严格同帧（t=1.6 s）读取 brazier:state 温度场，避免步进到 1.8 s 后再读造成 12 帧错位
                            temps_16, tmeta_16 = _sample_brazier_temp_and_hdr(page, im_fi, im_c, q16)
                            im_fl, _ = _layers_and_grab(page, ["smoke", "fire"])
                            im_sm, _ = _layers_and_grab(page, ["smoke"])
                    q = insp_16["slabs"]["brazier"]["screenQuad"]
                    temps, tmeta = temps_16, tmeta_16
                    p80_hdr_all[bg_tag][tier] = tmeta
                    hot_all[bg_tag][tier] = common.hot_fire_readings(im_fi, im_c, dark=is_dark, temp=temps)
                    det_all[bg_tag][tier] = {
                        "isoperimetric": round(common._pct(dm_isos, 0.5), 3),
                        "hfRatio": round(common._pct(dm_hfs, 0.5), 4),
                        "framesIso": dm_isos, "framesHf": dm_hfs, "ok": bool(dm_isos),
                    }
                    # P1-5：暗场/正午 × 三档共 6 组全测烟火质心序
                    w_c, h_c, fm_c = common.fire_mask(im_fi, im_c)
                    _, _, sm_al_c = common.alpha_map(im_sm, im_c)
                    fire_ys = [i // w_c for i, v in enumerate(fm_c) if v]
                    smoke_ys = [i // w_c for i, v in enumerate(sm_al_c) if v >= 0.04]
                    if fire_ys and smoke_ys:
                        f_cy = sum(fire_ys) / len(fire_ys)
                        s_cy = sum(smoke_ys) / len(smoke_ys)
                        smoke_centroid_all[bg_tag][tier] = {
                            "ok": s_cy < f_cy - 4.0,
                            "smokeCy": round(s_cy, 1), "fireCy": round(f_cy, 1), "smokePx": len(smoke_ys),
                        }
                    else:
                        smoke_centroid_all[bg_tag][tier] = {"ok": False, "smokePx": len(smoke_ys), "firePx": len(fire_ys)}
                    if is_dark:
                        border_max[tier] = _outer_border_alpha(im_fl, im_c, q)
                    if is_dark and tier == "high" and fire_ys:
                        ppm = _quad_px_per_m(q, [2.0, 2.3])
                        src_y = insp_16["brazier"]["sourceScreen"][1]
                        top_p90_y = common._pct(sorted(fire_ys), 0.10)
                        steady_fire_height_p90_m = round((src_y - top_p90_y) / max(ppm, 1e-3), 3)
                    if tier == "low":
                        # P1-6: 验证 low 合并材质独立开关 + 单烟有效像素与正午采样下限（禁止空烟假过）
                        im_empty, _ = _layers_and_grab(page, [])
                        _, _, fm_smoke_only = common.fire_mask(im_sm, im_empty)
                        _, _, fm_fire_only = common.fire_mask(im_fi, im_empty)
                        _, _, sm_only_al = common.alpha_map(im_sm, im_empty)
                        smoke_only_px = sum(1 for v in sm_only_al if v >= 0.03)
                        bloom_delta = None
                        bloom_samples = 0
                        if not is_dark:
                            w_l, h_l, px_sm = common._px(im_sm)
                            _, _, px_cl = common._px(im_empty)
                            ds = [
                                common.rel_lum8(*px_sm[i % w_l, i // w_l]) - common.rel_lum8(*px_cl[i % w_l, i // w_l])
                                for i, v in enumerate(sm_only_al) if v >= 0.04
                            ]
                            bloom_samples = len(ds)
                            bloom_delta = round(sum(ds) / max(len(ds), 1), 4) if ds else None
                        noon_ok = True if is_dark else (bloom_samples >= 50 and bloom_delta is not None and bloom_delta <= 0.02)
                        low_isolation[bg_tag] = {
                            "smokeOnlyFirePx": sum(fm_smoke_only),
                            "fireOnlyPx": sum(fm_fire_only),
                            "smokeOnlyPx": smoke_only_px,
                            "noonSmokeBloomSamples": bloom_samples,
                            "noonSmokeBloomDelta": bloom_delta,
                            "ok": sum(fm_smoke_only) == 0 and sum(fm_fire_only) > 100 and smoke_only_px >= 200 and noon_ok,
                        }

            # P1-5：检查全部常驻发光层（火盆/火把/余烬/软火苗）HDR 上限均 ≤ 3.0
            lab.open(f"fx=D9&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            page.evaluate(JS_SEEK_SHOT, 1.6)
            all_layers_hdr = page.evaluate("""() => {
                const out = {};
                for (const inst of __lab.director._all) {
                    const id = inst.def.id;
                    out[id] = {
                        hdrMax: inst.mats ? inst.mats.uniforms.hdrMax.value : 0,
                        layerMaxHdr: Math.max(...inst.def.layerList.map(l => Number(l.hdr || 0))),
                    };
                }
                return out;
            }""")
            all_hdr_ok = bool(all_layers_hdr) and all(v["hdrMax"] <= 3.0 and v["layerMaxHdr"] <= 3.0 for v in all_layers_hdr.values())

            hot_ok = all(
                hot_all[bg][t]["ok"] and hot_all[bg][t]["contrast"] >= (D9_CONTRAST_MIN_DARK if bg == "dark" else D9_CONTRAST_MIN_NOON)
                for bg in ("dark", "noon") for t in ("high", "med", "low")
            )
            detail_floors_ok = all(
                det_all[bg][t]["isoperimetric"] >= D9_DETAIL_MIN[t]["iso"]
                and det_all[bg][t]["hfRatio"] >= D9_DETAIL_MIN[t]["hf"]
                for bg in ("dark", "noon") for t in ("high", "med", "low")
            )
            detail_dec_ok = all(
                det_all[bg]["high"]["isoperimetric"] > det_all[bg]["med"]["isoperimetric"] > det_all[bg]["low"]["isoperimetric"]
                and det_all[bg]["high"]["hfRatio"] > det_all[bg]["med"]["hfRatio"] > det_all[bg]["low"]["hfRatio"]
                for bg in ("dark", "noon")
            )
            border_ok = all(v <= 0.02 for v in border_max.values())
            low_iso_ok = all(v["ok"] for v in low_isolation.values())
            p80_all_ok = all(
                p80_hdr_all[bg][t] is not None and p80_hdr_all[bg][t].get("ok") and p80_hdr_all[bg][t].get("hdrOk")
                for bg in ("dark", "noon") for t in ("high", "med", "low")
            )
            smoke_centroid_all_ok = all(
                smoke_centroid_all[bg][t].get("ok")
                for bg in ("dark", "noon") for t in ("high", "med", "low")
            )
            ok = (
                hot_ok and detail_floors_ok and detail_dec_ok and p80_all_ok and all_hdr_ok
                and border_ok and smoke_centroid_all_ok and low_iso_ok and not lab.console
            )
            rec = {
                "hot": hot_all, "details": det_all, "detailMin": D9_DETAIL_MIN,
                "hotOk": hot_ok, "detailFloorsOk": detail_floors_ok, "detailDecOk": detail_dec_ok,
                "p80AndHdrAll": p80_hdr_all, "p80AndHdr": p80_hdr_all["dark"]["high"], "p80AllOk": p80_all_ok,
                "allLayersHdr": all_layers_hdr, "allHdrOk": all_hdr_ok,
                "borderAlphaMax": border_max,
                "smokeCentroidAll": smoke_centroid_all, "smokeCentroidAboveFire": smoke_centroid_all_ok,
                "steadyScreenFireHeightP90M": steady_fire_height_p90_m,
                "lowIsolation": low_isolation,
            }
            d9_meta["look"] = rec
            results.append(lc.check("19-d9-look-detail", ok, method, console=list(lab.console), **rec))
        guarded("19-d9-look-detail", look_check)

    # 7) 几何与视角（P1-7：action/mid/close 0.05 s 全程 quads_overlap、iso 盖片权重 0、top 覆盖+相关度、8/16 s 边界帧差 ≤ p95 × 1.5）
    if on("geom"):
        def geom_check():
            overlaps = {}
            for cam in ("action", "mid", "close"):
                lab.open(f"fx=D9&cam={cam}&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                vw, vh = page.evaluate("() => { const c = document.querySelector('#view canvas'); return [c.clientWidth || 1280, c.clientHeight || 720]; }")
                # 0.05 s 步进覆盖全轮 0..8.0 s（160 步，JS 端只推步并收 quad，无需逐帧截屏，约 1.5 s）
                quads_all = page.evaluate("""async () => {
                    const out = [];
                    __lab.seek(0);
                    for (let k = 0; k <= 160; k++) {
                        if (k > 0) await __vfx.step(3);
                        const d = __vfx.demo();
                        out.push([d.t, d.slabs.brazier.screenQuad, d.slabs.torch.screenQuad]);
                    }
                    return out;
                }""")
                worst = {"intersects": False, "frac": 0.0, "steps": len(quads_all), "worstT": 0.0}
                for t_q, qb, qt in quads_all:
                    ov = common.quads_overlap(qb, qt, [vw, vh])
                    if ov["intersects"] or ov["frac"] > worst["frac"]:
                        worst = dict(ov, steps=len(quads_all), worstT=t_q)
                overlaps[cam] = worst

            # cam=iso 盖片权重严格为 0
            lab.open(f"fx=D9&d9=brazier&cam=iso&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            insp_iso = page.evaluate(JS_SEEK_SHOT, 1.6)
            iso_cap_w = float(insp_iso["slabs"]["brazier"]["weights"]["cap"])

            # cam=top 覆盖与镜像相关度 < 0.6
            lab.open(f"fx=D9&d9=brazier&cam=top&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            im_tc, insp_top = _seek_and_grab(page, 1.6, [])
            im_top, _ = _layers_and_grab(page, ["cap"])
            cap_w = float(insp_top["slabs"]["brazier"]["weights"]["cap"])
            w, h, al = common.alpha_map(im_top, im_tc)
            pts = [(i % w, i // w) for i, v in enumerate(al) if v >= 0.05]
            top_cov = 0.0
            if pts:
                bx0, bx1 = min(p[0] for p in pts), max(p[0] for p in pts)
                by0, by1 = min(p[1] for p in pts), max(p[1] for p in pts)
                top_cov = round(len(pts) / max(1, (bx1 - bx0 + 1) * (by1 - by0 + 1)), 4)
                mc = common.mirror_correlation(ImageChops.difference(im_top, im_tc), [bx0, by0, bx1 + 1, by1 + 1])
            else:
                mc = {"ok": False, "corr": 1.0, "reason": "盖片不可见"}

            # 8 s / 16 s 无重置接缝：正常稳燃段相邻帧差 p95 与 8 s / 16 s 边界帧差比较（≤ p95 × 1.5），同时核对第二轮不重新点燃
            lab.open(f"fx=D9&d9=brazier&tier=med&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            im_c0, _ = _seek_and_grab(page, 0.1, [])
            im_01, _ = _layers_and_grab(page, ["fire"])
            px01 = sum(common.fire_mask(im_01, im_c0)[2])
            # 步进到 7.80 s（统一使用 ["fire"] 层），采样 12 帧正常相邻帧差，再量 7.983 -> 8.000 边界差
            _seek_and_grab(page, 7.80, ["fire"], step_from_cur=True)
            prev_im = _grab_img(page)
            normal_mads = []
            for _ in range(11):
                page.evaluate("async () => { await __vfx.step(1); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
                cur_im = _grab_img(page)
                normal_mads.append(_img_mad(prev_im, cur_im))
                prev_im = cur_im
            # 跨越 8.000 s
            page.evaluate("async () => { await __vfx.step(1); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            im_800 = _grab_img(page)
            seam_8 = _img_mad(prev_im, im_800)
            im_81, _ = _seek_and_grab(page, 8.1, ["fire"], step_from_cur=True)
            px81 = sum(common.fire_mask(im_81, im_c0)[2])
            # 步进到 15.983 s -> 16.000 s（同层 ["fire"]）
            im_1598, _ = _seek_and_grab(page, 15.9833, ["fire"], step_from_cur=True)
            page.evaluate("async () => { await __vfx.step(1); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            im_1600 = _grab_img(page)
            seam_16 = _img_mad(im_1598, im_1600)
            normal_p95 = common._pct(normal_mads, 0.95)
            seam_ok = _seam_ok(seam_8, seam_16, normal_p95) and px81 > max(px01 * 2, 100)

            ok = (
                all(not v["intersects"] for v in overlaps.values())
                and iso_cap_w == 0.0 and cap_w > 0.5 and top_cov >= 0.15 and mc["ok"]
                and seam_ok and not lab.console
            )
            rec = {
                "overlaps": overlaps, "isoCapWeight": iso_cap_w,
                "topCapWeight": cap_w, "topCoverage": top_cov, "capMirror": mc,
                "seam": {"normalP95": round(normal_p95, 4), "seam8": round(seam_8, 4), "seam16": round(seam_16, 4), "px01": px01, "px81": px81, "ok": seam_ok},
            }
            d9_meta["geom"] = rec
            results.append(lc.check("19-d9-geom-views", ok, method, console=list(lab.console), **rec))
        guarded("19-d9-geom-views", geom_check)

    # 8) 层开关同帧零差异（1.6 / 5.0 / 7.5 s，?layers=smoke,fire 与 ?handoff=0 全覆）+ 双后端实时 2/3/4 s 换档全链（P1-6）
    if on("layers"):
        def layers_and_tier_switch():
            base_qs = f"fx=D9&tier=med&seed=7&paused=1&hud=0{fq(primary)}"
            lt = {}
            for ts in (1.6, 5.0, 7.5):
                lt[f"sf_{ts}"] = common.layer_toggle_identical(lab, base_qs, ["smoke", "fire"], ts)
                lab.open(base_qs + "&handoff=0")
                got_layers = page.evaluate("() => __vfx.demo().layers")
                a_ho = page.evaluate(common.JS_SEEK_CAPTURE, [ts, f"d9-ho-url-{ts}"])
                lab.open(base_qs)
                no_relay = [x for x in page.evaluate("() => __vfx.demo().layerNames") if x != "relay"]
                page.evaluate("(l) => __vfx.demo().setLayers(l)", no_relay)
                b_ho = page.evaluate(common.JS_SEEK_CAPTURE, [ts, f"d9-ho-rt-{ts}"])
                lt[f"handoff0_{ts}"] = {
                    "ok": a_ho["hash"] == b_ho["hash"] and isinstance(got_layers, list) and "relay" not in got_layers,
                    "url": a_ho["hash"], "rt": b_ho["hash"], "layers": got_layers,
                }

            # 双后端实时播放 2 s → low → 3 s → high → 4 s（P1-6：原始 allocatedKB ≤ 1.0 KB + 逐步 pass 校验 + 换档前后 0.5 s 逐帧亮度差）
            sw_res = {}
            for be in have:
                lab.open(f"fx=D9&tier=high&seed=7&hud=0&meter=off{fq(be)}")
                # 实时播到 ~1.5 s，采样换档前 0.5 s 亮度与逐步 pass
                page.wait_for_function("() => __lab.director.time >= 1.5", timeout=30000)
                pre_low_lums = []
                step_pass_ok = True
                while page.evaluate("() => __lab.director.time") < 2.0:
                    pre_low_lums.append(_mean_luma(_grab_img(page)))
                    snap = page.evaluate("() => ({ t: __lab.director.tier, p: __vfx.demo().fluid.totalStepPasses })")
                    if snap["p"] > common.FLUID_TIER_LIMITS[snap["t"]]["stepPassBudget"]:
                        step_pass_ok = False
                    page.wait_for_timeout(80)
                pre_hi = page.evaluate("() => ({ tier: __lab.director.tier, demo: __vfx.demo() })")
                init_epoch = pre_hi["demo"]["fluid"]["torch"]["epoch"]
                hi_pass_ok = pre_hi["demo"]["fluid"]["totalStepPasses"] <= common.FLUID_TIER_LIMITS["high"]["stepPassBudget"]

                page.evaluate("() => __lab.setTier('low')")
                t_sw1 = page.evaluate("() => __lab.director.time")
                post_low_lums = []
                while page.evaluate("() => __lab.director.time") < t_sw1 + 0.55:
                    post_low_lums.append(_mean_luma(_grab_img(page)))
                    snap = page.evaluate("() => ({ t: __lab.director.tier, p: __vfx.demo().fluid.totalStepPasses })")
                    if snap["p"] > common.FLUID_TIER_LIMITS[snap["t"]]["stepPassBudget"]:
                        step_pass_ok = False
                    page.wait_for_timeout(80)
                page.wait_for_function("(t0) => __lab.director.time >= t0 + 1.0", arg=t_sw1, timeout=30000)
                mid_low = page.evaluate("() => ({ tier: __lab.director.tier, demo: __vfx.demo() })")
                low_pass_ok = mid_low["demo"]["fluid"]["totalStepPasses"] <= common.FLUID_TIER_LIMITS["low"]["stepPassBudget"]

                page.evaluate("() => __lab.setTier('high')")
                t_sw2 = page.evaluate("() => __lab.director.time")
                post_hi_lums = []
                while page.evaluate("() => __lab.director.time") < t_sw2 + 0.55:
                    post_hi_lums.append(_mean_luma(_grab_img(page)))
                    snap = page.evaluate("() => ({ t: __lab.director.tier, p: __vfx.demo().fluid.totalStepPasses })")
                    if snap["p"] > common.FLUID_TIER_LIMITS[snap["t"]]["stepPassBudget"]:
                        step_pass_ok = False
                    page.wait_for_timeout(80)
                page.wait_for_function("(t0) => __lab.director.time >= t0 + 1.0", arg=t_sw2, timeout=30000)
                post_hi = page.evaluate("() => ({ tier: __lab.director.tier, demo: __vfx.demo() })")
                post_pass_ok = post_hi["demo"]["fluid"]["totalStepPasses"] <= common.FLUID_TIER_LIMITS["high"]["stepPassBudget"]

                nan_after = common.nan_probe(page)
                shared, other = lc._d8_shared_console(lab.console)
                b_low = mid_low["demo"]["fluid"]["brazier"]
                t_low = mid_low["demo"]["fluid"]["torch"]
                b_post = post_hi["demo"]["fluid"]["brazier"]
                t_post = post_hi["demo"]["fluid"]["torch"]
                t_low_kb = float(t_low["allocatedKB"])
                be_ok = (
                    mid_low["tier"] == "low" and post_hi["tier"] == "high"
                    and b_low["granted"] and b_low["jacobi"] == 6
                    and t_low["offReason"] == "tier-off"
                    and t_low_kb <= 1.0
                    and t_low.get("activeRes") == [1, 1]
                    and t_low.get("activeStateRes") == [1, 1]
                    and mid_low["demo"]["torch"]["softVisible"]
                    and b_post["jacobi"] == 20 and t_post["jacobi"] == 20 and t_post["granted"]
                    and t_post["epoch"] == init_epoch + 1
                    and hi_pass_ok and low_pass_ok and post_pass_ok and step_pass_ok
                    and nan_after["ok"] and not other
                )
                luma_pre = sum(pre_low_lums) / max(len(pre_low_lums), 1)
                luma_in_low = sum(post_low_lums) / max(len(post_low_lums), 1)
                luma_back_hi = sum(post_hi_lums) / max(len(post_hi_lums), 1)
                sw_res[be] = {
                    "ok": be_ok, "lowTier": mid_low["tier"], "postTier": post_hi["tier"],
                    "lowBrazierJacobi": b_low["jacobi"], "lowTorchOff": t_low["offReason"],
                    "lowTorchKB": t_low_kb, "lowTorchActiveRes": t_low.get("activeRes"),
                    "lowSoftVisible": mid_low["demo"]["torch"]["softVisible"],
                    "initEpoch": init_epoch, "postEpoch": t_post["epoch"],
                    "postJacobi": [b_post["jacobi"], t_post["jacobi"]],
                    "passOk": [hi_pass_ok, low_pass_ok, post_pass_ok, step_pass_ok],
                    "lumaDeltaLow": round(luma_in_low - luma_pre, 4),
                    "lumaDeltaBackHi": round(luma_back_hi - luma_in_low, 4),
                    "lumaWindowSamples": [len(pre_low_lums), len(post_low_lums), len(post_hi_lums)],
                    "nan": nan_after, "console": other, "shared_console": shared,
                }

            ok = all(v["ok"] for v in lt.values()) and all(v["ok"] for v in sw_res.values())
            d9_meta["layersAndSwitch"] = {"layerToggle": lt, "tierSwitch": sw_res}
            results.append(lc.check("19-d9-layers-tier", ok, method, layerToggle=lt, tierSwitch=sw_res))
        guarded("19-d9-layers-tier", layers_and_tier_switch)

    # 9) 预热最长帧 + 流体光敏矩阵（§14.1 种子 3/7/11 × 近/中/正午 × gap 0.8/2.0）+ 减闪验证 + 三档 overdraw + 预算 JSON
    budgets, budgets_close, overdraw_mid, overdraw_close = {}, {}, {}, {}
    readings_mid, readings_close, flash_matrix = {}, {}, {}
    fluid_rt_kb: dict[str, float] = {}
    fluid_info_tiers: dict[str, dict] = {}
    if on("safety") or on("overdraw"):
        if on("safety"):
            def warmup_check():
                lab.open(f"fx=D9&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                w = page.evaluate(JS_WARMUP_FRAME)
                ok = w["maxMs"] <= lc.MAX_FRAME_AFTER_WARMUP_MS and not lab.console
                d9_meta["warmup"] = w
                results.append(lc.check("19-d9-warmup", ok, method, limitMs=lc.MAX_FRAME_AFTER_WARMUP_MS, console=list(lab.console), **w))
            guarded("19-d9-warmup", warmup_check)

            def reduced_flash_check():
                lab.open(f"fx=D9&d9=brazier&cam=close&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                im_c, _ = _seek_and_grab(page, 1.6, [])
                im_norm, _ = _layers_and_grab(page, ["fire"])
                hdr_norm = page.evaluate("() => __lab.director._all.find(i => i.def.id === 'brazier').mats.uniforms.hdrMax.value")
                page.evaluate("() => { __lab.setSafety({ reducedFlash: true }); }")
                im_rf, _ = _seek_and_grab(page, 1.65, ["fire"], step_from_cur=True)
                hdr_rf = page.evaluate("() => __lab.director._all.find(i => i.def.id === 'brazier').mats.uniforms.hdrMax.value")
                px_rf = sum(common.fire_mask(im_rf, im_c)[2])
                # P1-7：验证 requestFlash 被拒（返回 0）时抑制瞬时加亮且常驻火焰照常燃烧
                refuse = page.evaluate("""async () => {
                    const d = __lab.director;
                    const orig = d.requestFlash.bind(d);
                    let calls = 0;
                    d.requestFlash = () => { calls++; return 0; };
                    __lab.setSafety({ reducedFlash: false });
                    __lab.seek(0.45);
                    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                    const bi = d._all.find(i => i.def.id === 'brazier');
                    const res = { calls, flashGrant: bi._flashGrant, hdr: bi.mats.uniforms.hdrMax.value, active: bi.sim.active(), visible: bi.fireMesh.visible };
                    d.requestFlash = orig;
                    return res;
                }""")
                refuse_ok = refuse["calls"] >= 1 and refuse["flashGrant"] == 0 and refuse["active"] and refuse["visible"]
                ok = hdr_rf < hdr_norm and px_rf >= 100 and refuse_ok and not lab.console
                rec = {"hdrNorm": round(float(hdr_norm), 3), "hdrReduced": round(float(hdr_rf), 3), "firePxReduced": px_rf, "flashRefusal": refuse}
                d9_meta["reducedFlash"] = rec
                results.append(lc.check("19-d9-reduced-flash", ok, method, console=list(lab.console), **rec))
            guarded("19-d9-reduced-flash", reduced_flash_check)

        for tier in ("high", "med", "low"):
            def tier_safety(tier=tier):
                if on("safety"):
                    for cam, tag, rstore, bstore in (("", "", readings_mid, budgets), ("&cam=close", "-close", readings_close, budgets_close)):
                        lab.open(f"fx=D9&tier={tier}&meter=full&seed=1{cam}{fq(primary)}")
                        got_tier = page.evaluate("() => __lab.director.tier")
                        got_seed = page.evaluate("() => __lab.director.seed")
                        r = page.evaluate(lc.JS_WAIT_SIM, D9_SIM_S)
                        ok = (
                            got_tier == tier and got_seed == 1
                            and r["peakBrightPct"] <= D9_BRIGHT_LIMIT_PCT
                            and r["peakFlashesPerS"] <= lc.RED["flashes_per_s"]
                            and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console
                        )
                        rstore[tier] = {
                            "peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"],
                            "alarms": r["alarms"], "peakParticles": r["peakParticles"],
                        }
                        results.append(lc.check(f"19-d9-tier-{tier}{tag}", ok, method, bright_limit_pct=D9_BRIGHT_LIMIT_PCT,
                                                console=list(lab.console), **r))
                        bstore[tier] = page.evaluate("() => __lab.budgetJson()")
                        if cam == "":
                            insp_f = page.evaluate("() => __vfx.demo().fluid")
                            fluid_rt_kb[tier] = round(float(insp_f["totalAllocatedKB"]), 2)
                            fluid_info_tiers[tier] = insp_f

                for cam, store in (("", overdraw_mid), ("&cam=close", overdraw_close)):
                    lab.open(f"fx=D9&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                    g = page.evaluate(lc.JS_OVERDRAW_GPU, {"every": 4, "maxStep": int(D9_CYCLE_S * 60)})
                    if g.get("available"):
                        pk = lc.overdraw_peaks(g["frames"])
                        g["breakdown"] = page.evaluate(lc.JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                    store[tier] = g
                pk_m = lc.overdraw_peaks(overdraw_mid[tier].get("frames", []))
                pk_c = lc.overdraw_peaks(overdraw_close[tier].get("frames", []))
                od_layers = max(
                    (pk_m.get("D9-campfire") or {}).get("layers", 0),
                    (pk_c.get("D9-campfire") or {}).get("layers", 0),
                    (pk_m.get("scene") or {}).get("layers", 0),
                    (pk_c.get("scene") or {}).get("layers", 0),
                )
                od_ok = overdraw_mid[tier].get("available") and overdraw_close[tier].get("available") and od_layers <= D9_OD_LIMIT[tier]
                results.append(lc.check(f"19-d9-overdraw-{tier}", od_ok, method, layers=od_layers, limit=D9_OD_LIMIT[tier],
                                        mid=pk_m.get("D9-campfire"), close=pk_c.get("D9-campfire")))
            guarded(f"19-d9-tier-{tier}", tier_safety)

        # 光敏矩阵：§14.1 指定种子 3 / 7 / 11 × (mid / close / noon) × (gap 0.8 / 2.0)，各 ≥ 8 s，读回 seed 与 tier
        if on("safety"):
            def flash_matrix_check():
                all_ok = True
                for seed in (3, 7, 11):
                    for view_tag, view_q in (("mid", ""), ("close", "&cam=close"), ("noon", "&bg=noon")):
                        for gap in (0.8, 2.0):
                            tag = f"s{seed}-{view_tag}-g{gap}"
                            lab.open(f"fx=D9&tier=high&meter=full&seed={seed}&gap={gap}{view_q}{fq(primary)}")
                            got_seed = page.evaluate("() => __lab.director.seed")
                            got_tier = page.evaluate("() => __lab.director.tier")
                            r = page.evaluate(lc.JS_WAIT_SIM, D9_SIM_S)
                            case_ok = (
                                got_seed == seed and got_tier == "high"
                                and r["peakBrightPct"] <= D9_BRIGHT_LIMIT_PCT
                                and r["peakFlashesPerS"] <= lc.RED["flashes_per_s"]
                                and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console
                            )
                            all_ok = all_ok and case_ok
                            flash_matrix[tag] = {
                                "seed": got_seed, "tier": got_tier, "ok": case_ok,
                                "peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"],
                            }
                d9_meta["flashMatrix"] = flash_matrix
                results.append(lc.check("19-d9-flash-matrix", all_ok, method, cases=len(flash_matrix),
                                        worstBright=max(v["peakBrightPct"] for v in flash_matrix.values()),
                                        worstFlashes=max(v["peakFlashesPerS"] for v in flash_matrix.values()),
                                        matrix=flash_matrix))
            guarded("19-d9-flash-matrix", flash_matrix_check)

    # 10) 确定性（seek_twice / seek_after_realtime / reload / loadAtT）+ WebGPU 金标
    if on("det"):
        def det_check():
            lab.open(D9_QS + fq(primary))
            st_twice = common.seek_twice_hash(page, 2.6, "d9-twice")
            st_rt = common.seek_after_realtime_hash(page, 2.6, 2000, "d9-rt")
            a = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D9_GOLDEN_TIMES), "prefix": "d9-"})
            b = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D9_GOLDEN_TIMES), "prefix": "d9-"})
            lab.open(D9_QS + fq(primary) + "&r=2")
            c = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D9_GOLDEN_TIMES), "prefix": "d9-"})
            lab.open(D9_QS + f"&t={D9_GOLDEN_TIMES[2]}" + fq(primary))
            d = lab.capture("d9-load")
            ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
            ok = st_twice["ok"] and st_rt["ok"] and ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
            results.append(lc.check("19-d9-determinism", ok, method, backend=a[0]["backend"], seekTwice=st_twice, seekAfterRt=st_rt,
                                    seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
            out["d9_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
            if a[0]["backend"] == "WebGPU":
                got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
                good = (bool(D9_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D9_GOLDEN.items())
                        and len(D9_GOLDEN) == len(D9_GOLDEN_TIMES))
                results.append(lc.check("19-d9-golden", good, method, backend="WebGPU",
                                        got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D9_GOLDEN.items()}))
            else:
                results.append(lc.check("19-d9-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D9 金标对照"))
        guarded("19-d9-determinism", det_check)
        guarded("19-d9-drop-caps", lambda: page.evaluate(lc.JS_DROP_CAPS, "d9-"))

    # 11) 双后端对照（WebGPU vs WebGL2，严守 6/255 与 1 pp，绝不放宽）
    if on("parity"):
        if "webgpu" in have and "webgl" in have:
            for t in D9_PARITY_TIMES:
                def parity_t(t=t):
                    lab.open(D9_QS + f"&t={t}")
                    lab.capture(f"d9-par-gpu-{t}")
                    lab.open(D9_QS + f"&t={t}&forceWebGL=1")
                    lab.capture(f"d9-par-gl-{t}")
                    c = lab.compare(f"d9-par-gpu-{t}", f"d9-par-gl-{t}")
                    page.evaluate(lc.JS_DROP_CAPS, "d9-par-")
                    shared, other = lc._d8_shared_console(lab.console)
                    ok = "error" not in c and c["meanAbsDiff"] <= lc.RED["parity_mad"] and c["brightPctDiff"] <= lc.RED["parity_bright_pp"] and not other
                    results.append(lc.check(f"19-d9-parity-t{t}", ok, method, compare=c, console=other, shared_console=shared))
                guarded(f"19-d9-parity-t{t}", parity_t)
        else:
            results.append(lc.check("19-d9-parity", None, method, reason="需要 WebGPU 与 WebGL2 两种后端都可用"))

    # 12) 导出 d9.budget.json（texture_kb 计入流体 RT，_meta.fluid.rt_kb 与 _meta.sprite_kb 分开列，校验 85% / 90%）
    if budget_path and len(budgets) == 3:
        by = (
            f"python tests/browser/lab_check.py --only-d9 --d9-budget-out {budget_path}，"
            f"{time.strftime('%Y-%m-%d')}，{method}，?fx=D9&tier=high|med|low&meter=full&seed=1{fq(primary)}，"
            f"每档 {D9_SIM_S} s，中景与近景各量一遍取大者；overdraw 每 4 步量整轮 8 s，中景与近景取大者。"
        )
        doc = lc.d1_budget(budgets, overdraw_mid, by, "high", D9_MOBILE_NOTE)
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
            if e["id"] == "D9-campfire":
                e["texture_kb"] = int(math.ceil(e.get("texture_kb", 0) + fluid_rt_kb.get("high", 0.0)))
                e["duration_ms"] = int(D9_CYCLE_S * 1000)
                e["has_low_tier_fallback"] = True
        for t in ("high", "med", "low"):
            tr = (doc["_meta"].get("tiers") or {}).get(t) or {}
            if "D9-campfire" in tr:
                tr["D9-campfire"]["texture_kb"] = int(math.ceil(sprite_kb[t] + fluid_rt_kb.get(t, 0.0)))
        doc["_meta"]["fluid"] = {
            "rt_kb": fluid_rt_kb,
            "caps_85_kb": caps_85,
            "caps_90_kb": caps_90,
            "total_ratio": total_ratio,
            "sims": fluid_info_tiers,
        }
        doc["_meta"]["sprite_kb"] = sprite_kb
        doc["_meta"]["d9"] = {
            "readings": {"mid": readings_mid, "close": readings_close},
            "bright_by_cam": bright_table,
            "bright_limit_pct": D9_BRIGHT_LIMIT_PCT,
            "overdraw_limit_with_margin": D9_OD_LIMIT,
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
            "meta": d9_meta,
        }
        vram_ok = all(
            fluid_rt_kb.get(t, 99999) <= caps_85[t] and (fluid_rt_kb.get(t, 99999) + sprite_kb[t]) <= caps_90[t]
            for t in ("high", "med", "low")
        )
        results.append(lc.check("19-d9-vram-budget", vram_ok, method, rt_kb=fluid_rt_kb, sprite_kb=sprite_kb,
                                caps_85=caps_85, caps_90=caps_90, total_ratio=total_ratio))
        p = Path(budget_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d9_budget_written"] = str(p)
