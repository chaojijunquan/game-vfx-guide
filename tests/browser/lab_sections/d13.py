"""第 23 节：D13 风刃 + 尘卷（ART-D13 · FLUID-DESIGN §14.5）。所有工具经参数传入，共用量法走 common。"""
from __future__ import annotations

import io
import json
import math
import time
from pathlib import Path

import numpy as np
from PIL import Image

from . import common

KEY = "D13"
NUM = 23
D13_CYCLE_S = 7.0
D13_SIM_S = 8.2
D13_QS = "fx=D13&seed=7&paused=1&hud=0"
D13_BRIGHT_LIMIT_PCT = 8.0
D13_OD_LIMIT = {"high": 4, "med": 3, "low": 2}
D13_GOLDEN_TIMES = (0.3, 0.6, 0.9, 1.8, 4.2, 6.0)
D13_PARITY_TIMES = (0.6, 0.9, 4.2, 6.0)
D13_GOLDEN: dict[str, tuple[str, float]] = {
    "0.3": ("bdd4ee7f", 0.0),
    "0.6": ("b2c4e966", 0.3472),
    "0.9": ("27b0c729", 0.0217),
    "1.8": ("e348eacc", 0.0),
    "4.2": ("718bc32b", 0.3743),
    "6": ("2e2c8780", 0.3852),
}
D13_MOBILE_NOTE = "CPU 尾流逐档 96×24 / 64×16 / 48×12；GPU 尘卷 32 / 24 / 16 格每米，low 30 Hz 两步插值；三档保留螺旋尘带，折射边仅 high/med。"

JS_SEEK = """async (t) => { __lab.seek(t); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return __vfx.demo(); }"""
JS_STEP = """async (t) => { const d=Math.round((t-__lab.director.time)*60); if(d<0)__lab.seek(t); else if(d>0)await __vfx.step(d); await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); return __vfx.demo(); }"""
JS_LAYERS = """async (l) => { __vfx.demo().setLayers(l); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return __vfx.demo(); }"""


def add_args(ap) -> None:
    ap.add_argument("--only-d13", action="store_true", help="只跑第 23 项 D13 风刃尘卷检查")
    ap.add_argument("--skip-d13", action="store_true", help="跳过第 23 项 D13 检查")
    ap.add_argument("--d13-budget-out", default="", help="导出 D13 实测预算 JSON 路径")
    ap.add_argument("--d13-parts", default="", help="只跑子项：load,blade,devil,layers,safety,det,parity")


def only(args) -> bool: return bool(getattr(args, "only_d13", False))
def skip(args) -> bool: return bool(getattr(args, "skip_d13", False))


def _grab(page) -> Image.Image:
    return Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")


def _seek(page, t: float, layers=None, step=False):
    if layers is not None: page.evaluate("(l) => __vfx.demo().setLayers(l)", layers)
    info = page.evaluate(JS_STEP if step else JS_SEEK, t)
    return _grab(page), info


def _set_layers(page, layers):
    info = page.evaluate(JS_LAYERS, layers)
    return _grab(page), info


def _restore(page) -> None:
    page.evaluate("() => __vfx.demo().setLayers(null)")


def _diff_px(a: Image.Image, b: Image.Image) -> int:
    return int(sum(common.fire_mask(a, b, thr=0.06)[2]))


def _profile(im: Image.Image, clean: Image.Image, quad) -> np.ndarray:
    a = np.asarray(im, dtype=np.float32)
    b = np.asarray(clean, dtype=np.float32)
    d = np.max(np.abs(a - b), axis=2)
    xs = [p[0] for p in quad]; ys = [p[1] for p in quad]
    x0, x1 = max(0, int(min(xs))), min(im.width, int(max(xs)) + 1)
    y0, y1 = max(0, int(min(ys))), min(im.height, int(max(ys)) + 1)
    out = np.zeros(im.width, dtype=np.float32)
    if x1 > x0 and y1 > y0:
        yc = (y0 + y1) // 2
        sy0, sy1 = max(y0, yc - 12), min(y1, yc + 12)
        cut = d[sy0:sy1, x0:x1]
        cut[cut < 18] = 0
        out[x0:x1] = cut.sum(axis=0)
    return out


def _shift(a: np.ndarray, b: np.ndarray) -> int:
    best, score = 0, -1.0
    for s in range(-12, 13):
        aa = a[max(0, s):len(a) + min(0, s)]
        bb = b[max(0, -s):len(b) - max(0, s)]
        if len(aa) < 20: continue
        aa = aa - aa.mean(); bb = bb - bb.mean()
        den = float(np.linalg.norm(aa) * np.linalg.norm(bb))
        c = float(np.dot(aa, bb) / den) if den > 1e-6 else 0
        if c > score: best, score = s, c
    return best


def _sign_ratio(shifts: list[int]) -> float:
    vals = [1 if x > 0 else -1 for x in shifts if x]
    if not vals: return 0.0
    return max(sum(x > 0 for x in vals), sum(x < 0 for x in vals)) / len(vals)


def _band_peaks(im: Image.Image, clean: Image.Image, quad) -> dict:
    a = np.asarray(im, dtype=np.float32); b = np.asarray(clean, dtype=np.float32)
    diff = np.max(np.abs(a - b), axis=2)
    xs = [p[0] for p in quad]; ys = [p[1] for p in quad]
    x0, x1 = max(0, int(min(xs))), min(im.width, int(max(xs)) + 1)
    y0, y1 = max(0, int(min(ys))), min(im.height, int(max(ys)) + 1)
    lum = (a[:, :, 0] * 0.2126 + a[:, :, 1] * 0.7152 + a[:, :, 2] * 0.0722) / 255
    mask = diff > 24
    roi = np.zeros(mask.shape, dtype=bool); roi[y0:y1, x0:x1] = True
    vals = lum[mask & roi & (lum > 0.12)]
    if len(vals) < 100: return {"ok": False, "peaks": 0, "pixels": len(vals)}
    hist, _ = np.histogram(vals, bins=16, range=(0, 1))
    peaks = []
    for i in range(1, 15):
        if hist[i] >= hist[i-1] and hist[i] >= hist[i+1] and hist[i] >= len(vals) * 0.055:
            if not peaks or i - peaks[-1] >= 2: peaks.append(i)
            elif hist[i] > hist[peaks[-1]]: peaks[-1] = i
    return {"ok": 2 <= len(peaks) <= 3, "peaks": len(peaks), "bins": peaks, "pixels": len(vals), "hist": hist.tolist()}


def _pixel_funnel(im: Image.Image, clean: Image.Image, quad) -> dict:
    w, h, alpha = common.alpha_map(im, clean)
    xs = [p[0] for p in quad]; ys = [p[1] for p in quad]
    qx0, qx1 = max(0, int(min(xs))), min(w - 1, int(max(xs)))
    y0, y1 = max(0, int(min(ys))), min(h - 1, int(max(ys)))
    pad = int((qx1 - qx0) * 0.65)
    x0, x1 = max(0, qx0 - pad), min(w - 1, qx1 + pad)
    rows = {}
    for y in range(y0, y1 + 1):
        hit = [x for x in range(x0, x1 + 1) if alpha[y * w + x] >= common.ALPHA_EDGE]
        if len(hit) >= 2: rows[y] = max(hit) - min(hit) + 1
    height = max(1, y1 - y0)
    top_rows = [v for y, v in rows.items() if y <= y0 + height * 0.25]
    neck_rows = [v for y, v in rows.items() if y0 + height * 0.42 <= y <= y0 + height * 0.72]
    skirt_rows = [v for y, v in rows.items() if y >= y0 + height * 0.78]
    if not top_rows or not neck_rows or not skirt_rows:
        return {"ok": False, "skirtPx": 0, "neckPx": 0, "topPx": 0, "rows": len(rows)}
    top = sum(top_rows) / len(top_rows)
    neck = min(neck_rows)
    skirt = max(skirt_rows)
    return {"ok": neck < top * 0.75 and skirt > neck * 1.6, "skirtPx": skirt, "neckPx": neck, "topPx": round(top, 2), "rows": len(rows)}


def _sim_middle_coverage(im: Image.Image, quad) -> dict:
    arr = np.asarray(im.convert("RGB"))
    h, w = arr.shape[:2]
    xs = [p[0] for p in quad]; ys = [p[1] for p in quad]
    x0, x1 = max(0, int(min(xs))), min(w - 1, int(max(xs)))
    y0, y1 = max(0, int(min(ys))), min(h - 1, int(max(ys)))
    height = max(1, y1 - y0)
    my0, my1 = int(y0 + height * 0.25), int(y0 + height * 0.75)
    total, nonzero, rows, active_rows = 0, 0, 0, 0
    for y in range(my0, my1 + 1):
        row_n = 0
        for x in range(x0, x1 + 1):
            if not common._inside(quad, x + 0.5, y + 0.5): continue
            total += 1
            if int(arr[y, x].max()) > 25: nonzero += 1; row_n += 1
        rows += 1
        if row_n >= 2: active_rows += 1
    coverage = nonzero / max(total, 1)
    row_frac = active_rows / max(rows, 1)
    return {"ok": coverage >= 0.02 and row_frac >= 0.60, "coverage": round(coverage, 4), "rowFrac": round(row_frac, 4), "nonzeroPx": nonzero}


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
    if not primary:
        results.append(lc.check("23-d13", None, method, reason="没有可用后端")); return
    raw = getattr(args, "d13_parts", "") or ""
    all_parts = ("load", "blade", "devil", "layers", "tiers", "matrix", "reduced", "safety", "det", "parity")
    parts = set(x.strip() for x in raw.split(",") if x.strip()) if raw else set(all_parts)
    budget_path = getattr(args, "d13_budget_out", "") or ""
    on = lambda n: n in parts or (n == "safety" and bool(budget_path))  # noqa: E731
    meta, budgets, budgets_close = {}, {}, {}
    od_mid, od_close, readings_mid, readings_close = {}, {}, {}, {}
    rt_kb, fluid_tiers, matrix = {}, {}, {}

    if on("load"):
        for be in have:
            def load_be(be=be):
                info = lab.open(f"fx=D13&tier=high&meter=full&seed=1{fq(be)}")
                page.wait_for_timeout(1000)
                actual = page.evaluate("() => __vfx.actual()")
                shared, other = lc._d8_shared_console(lab.console)
                ok = actual["demo"] == "D13" and info["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not other
                results.append(lc.check(f"23-d13-load-{be}", ok, method, backend=info["backend"], demo=actual["demo"], console=other, shared_console=shared))
            guarded(f"23-d13-load-{be}", load_be)

        def tiers_core():
            data = {}
            for tier in ("high", "med", "low"):
                lab.open(f"fx=D13&tier={tier}&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                insp = page.evaluate(JS_SEEK, 0.65)
                sims = insp["fluid"]["sims"]
                wake = next((s for s in sims if s["name"] == "wake-cpu"), {})
                devil = next((s for s in sims if s["name"] == "devil-gpu"), {})
                fm = common.fluid_meta({"sims": sims}, tier)
                nan = common.nan_probe(page)
                hit_im, hit = _seek(page, 0.90, ["wake", "blade", "speed", "debris"])
                hit_clean, _ = _set_layers(page, []); _restore(page)
                visible = all(hit["blade"][k] for k in ("wakeVisible", "speedVisible", "leavesVisible"))
                hit_diff = _diff_px(hit_im, hit_clean)
                data[tier] = {"wakeGrid": wake.get("res"), "devilGrid": devil.get("res"), "devilHz": devil.get("hz"),
                              "leaves": insp["leaves"]["count"], "speedLines": insp["blade"]["speedLines"], "distortion": insp["blade"]["distortion"],
                              "visible090": visible, "hitDiffPx": hit_diff, "fluidMeta": fm, "nan": nan}
            grids = [data[t]["wakeGrid"] for t in ("high", "med", "low")]
            counts = [data[t]["leaves"] for t in ("high", "med", "low")]
            lines = [data[t]["speedLines"] for t in ("high", "med", "low")]
            ok = grids == [[96,24],[64,16],[48,12]] and counts == [40,24,12] and lines == [10,8,6]
            ok = ok and data["high"]["distortion"] and data["med"]["distortion"] and not data["low"]["distortion"]
            ok = ok and all(data[t]["devilHz"] == (30 if t == "low" else 60) and data[t]["fluidMeta"]["ok"] and data[t]["nan"]["ok"] and data[t]["visible090"] and data[t]["hitDiffPx"] >= 100 for t in data)
            meta["tiers"] = data
            results.append(lc.check("23-d13-tiers-core", ok and not lab.console, method, tiers=data, console=list(lab.console)))
        guarded("23-d13-tiers-core", tiers_core)

    if on("blade"):
        def blade_check():
            lab.open(f"fx=D13&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            im, insp = _seek(page, 0.65, ["wake", "blade", "speed", "debris"])
            clean, _ = _set_layers(page, []); _restore(page)
            diff = _diff_px(im, clean)
            errors = page.evaluate("""() => {const d=__vfx.demo(); return d.leaves.samples.map(p=>{const v=d.sampleCpu(p.x,p.z);return Math.hypot(v[0]-p.vx,-v[1]-p.vz)})}""")
            speeds = page.evaluate("() => __vfx.demo().leaves.samples.map(p => Math.hypot(p.vx, p.vz))")
            max_err = max(errors or [999]); max_wind = max(speeds or [0])
            lag = insp["leaves"]["wakeLag"]
            hit = page.evaluate(JS_SEEK, 0.90)
            gate = hit["flashGate"]
            tail_fade = page.evaluate(JS_SEEK, 2.60)["blade"]["wakeFade"]
            recycles = {}
            for t in (7.0, 7.1):
                lab.open(f"fx=D13&tier=high&seed=7&paused=1&hud=0&meter=off&gap=12{fq(primary)}")
                after, _ = _seek(page, t)
                never, _ = _set_layers(page, []); _restore(page)
                recycles[str(t)] = common.recycle_vs_clean(after, never)
            ok = diff >= 100 and max_err <= 1e-6 and max_wind > 0.5 and lag >= 1.0 and hit["blade"]["hitSent"] and gate["approved"] >= 1 and tail_fade == 0 and all(r["ok"] for r in recycles.values())
            meta["blade"] = {"diffPx": diff, "maxFieldError": max_err, "maxWindSpeed": max_wind, "wakeLag": lag, "gate": gate, "wakeFade260": tail_fade, "recycles": recycles}
            results.append(lc.check("23-d13-blade-cpu-coupling", ok and not lab.console, method, console=list(lab.console), **meta["blade"]))
        guarded("23-d13-blade-cpu-coupling", blade_check)

    if on("devil"):
        def devil_check():
            lab.open(f"fx=D13&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            im, insp = _seek(page, 4.2, ["devil", "skirt"])
            clean, _ = _set_layers(page, []); _restore(page)
            shape_reading = _pixel_funnel(im, clean, insp["slab"]["screenQuad"])
            shape = shape_reading["ok"]
            cut = common.exit_cut_metrics(im, clean, insp["slab"]["screenQuad"], "top")
            bands = _band_peaks(im, clean, insp["slab"]["screenQuad"])
            lab.open(f"fx=D13&tier=high&seed=7&paused=1&hud=0&meter=off&view=sim{fq(primary)}")
            sim_im, sim_info = _seek(page, 4.2, ["devil"])
            sim_coverage = _sim_middle_coverage(sim_im, sim_info["slab"]["screenQuad"])
            rotations = {}
            for tier in ("high", "med", "low"):
                lab.open(f"fx=D13&tier={tier}&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                profiles, shifts = [], []
                for i in range(10):
                    t = 4.2 + i * 2 / 60
                    fr, inf = _seek(page, t, ["devil"], step=i > 0)
                    cl, _ = _set_layers(page, []); _restore(page)
                    profiles.append(_profile(fr, cl, inf["slab"]["screenQuad"]))
                    if i: shifts.append(_shift(profiles[-2], profiles[-1]))
                ratio = _sign_ratio(shifts)
                rotations[tier] = {"shifts": shifts, "sameSignRatio": ratio, "nonzero": sum(x != 0 for x in shifts)}
            rot_ok = all(v["sameSignRatio"] >= 0.8 and v["nonzero"] >= 4 for v in rotations.values())
            debris = page.evaluate(JS_SEEK, 4.2)["spiral"]["angularSignRatio"]
            ok = shape and sim_coverage["ok"] and cut["ok"] and bands["ok"] and rot_ok and debris >= 0.8 and _diff_px(im, clean) >= 100
            meta["devil"] = {"pixelShape": shape_reading, "simCoverage": sim_coverage, "exitCut": cut, "bands": bands, "rotations": rotations, "angularSignRatio": debris}
            results.append(lc.check("23-d13-devil-shape-rotation-cel", ok and not lab.console, method, console=list(lab.console), **meta["devil"]))
        guarded("23-d13-devil-shape-rotation-cel", devil_check)

    if on("layers"):
        def layers_check():
            base = f"fx=D13&tier=med&seed=7&paused=1&hud=0{fq(primary)}"
            toggles = {"wake": common.layer_toggle_identical(lab, base, ["wake"], 0.65),
                       "devil": common.layer_toggle_identical(lab, base, ["devil", "spiral"], 4.2)}
            meta["layers"] = toggles
            results.append(lc.check("23-d13-layers", all(v["ok"] for v in toggles.values()) and not lab.console, method, toggles=toggles, console=list(lab.console)))
        guarded("23-d13-layers", layers_check)

    if on("safety") or on("tiers") or on("matrix") or on("reduced"):
        for tier in (("high", "med", "low") if (on("safety") or on("tiers")) else []):
            def tier_safety(tier=tier):
                for cam, tag, store, bstore in (("", "", readings_mid, budgets), ("&cam=close", "-close", readings_close, budgets_close)):
                    lab.open(f"fx=D13&tier={tier}&meter=full&seed=1{cam}{fq(primary)}")
                    got_tier = page.evaluate("() => __lab.director.tier")
                    got_seed = page.evaluate("() => __lab.director.seed")
                    r = page.evaluate(lc.JS_WAIT_SIM, D13_SIM_S)
                    ok = got_tier == tier and got_seed == 1 and r["peakBrightPct"] <= D13_BRIGHT_LIMIT_PCT and r["peakFlashesPerS"] <= 3 and r["alarms"] == 0 and r["meterSamples"] > 0
                    store[tier] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"]}
                    results.append(lc.check(f"23-d13-tier-{tier}{tag}", ok and not lab.console, method, console=list(lab.console), **r))
                    bstore[tier] = page.evaluate("() => __lab.budgetJson()")
                    if not cam:
                        f = page.evaluate("() => __vfx.demo().fluid")
                        rt_kb[tier] = round(float(f["totalAllocatedKB"]), 2); fluid_tiers[tier] = f
                for cam, store in (("", od_mid), ("&cam=close", od_close)):
                    lab.open(f"fx=D13&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                    g = page.evaluate(lc.JS_OVERDRAW_GPU, {"every": 6, "maxStep": 420})
                    if g.get("available"):
                        pk = lc.overdraw_peaks(g["frames"])
                        g["breakdown"] = page.evaluate(lc.JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                    store[tier] = g
                pm = lc.overdraw_peaks(od_mid[tier].get("frames", [])); pc = lc.overdraw_peaks(od_close[tier].get("frames", []))
                layers = max((pm.get("D13-wind") or {}).get("layers", 0), (pc.get("D13-wind") or {}).get("layers", 0),
                             (pm.get("scene") or {}).get("layers", 0), (pc.get("scene") or {}).get("layers", 0))
                ok = od_mid[tier].get("available") and od_close[tier].get("available") and layers <= D13_OD_LIMIT[tier]
                results.append(lc.check(f"23-d13-overdraw-{tier}", ok, method, layers=layers, limit=D13_OD_LIMIT[tier], mid=pm.get("D13-wind"), close=pc.get("D13-wind"),
                                        breakdownMid=od_mid[tier].get("breakdown"), breakdownClose=od_close[tier].get("breakdown")))
            guarded(f"23-d13-tier-{tier}", tier_safety)

        if on("safety") or on("reduced"):
            def reduced_check():
                lab.open(f"fx=D13&tier=high&seed=7&meter=full&reduced=flash{fq(primary)}")
                rf = page.evaluate(lc.JS_WAIT_SIM, D13_SIM_S)
                flash_peak_t = page.evaluate("() => __lab.meter.flash.peakT")
                logs = []
                for reduced in (False, True):
                    lab.open(f"fx=D13&tier=high&seed=7&paused=1&hud=0&meter=off{'&reduced=motion' if reduced else ''}{fq(primary)}")
                    rec = page.evaluate("""async (hitT) => { const d=__lab.director, logs=[], orig=d.emitHit.bind(d);
                      d.emitHit=(inst,o)=>{const e=orig(inst,o);logs.push({shake:e.shake,hitStop:e.hitStop,rm:d.reducedMotion});return e};
                      __lab.seek(hitT-0.05);await __vfx.step(6);d.emitHit=orig;return logs; }""", 0.85)
                    logs.append(next((x for x in rec if x["shake"] > 0), None))
                normal, motion = logs
                motion_ok = bool(normal and motion and motion["rm"] and abs(motion["shake"] - normal["shake"] * 0.25) <= 1e-3 and abs(motion["hitStop"] - normal["hitStop"] * 0.25) <= 1e-3)
                ok = rf["peakFlashesPerS"] <= 1 and rf["alarms"] == 0 and rf["peakBrightPct"] <= 8 and motion_ok
                results.append(lc.check("23-d13-reduced-flash-motion", ok and not lab.console, method, reducedFlash=rf, flashPeakT=flash_peak_t, normalHit=normal, reducedHit=motion, console=list(lab.console)))
            guarded("23-d13-reduced-flash-motion", reduced_check)

        if on("safety") or on("matrix"):
            def matrix_check():
                all_ok = True
                for seed in (3, 7, 11):
                    for view, qs in (("mid", ""), ("close", "&cam=close"), ("noon", "&bg=noon")):
                        for gap in (0.3, 0.5, 1.0):
                            tag = f"s{seed}-{view}-g{gap}"
                            lab.open(f"fx=D13&tier=high&meter=full&seed={seed}&gap={gap}{qs}{fq(primary)}")
                            got_seed = page.evaluate("() => __lab.director.seed")
                            r = page.evaluate(lc.JS_WAIT_SIM, D13_SIM_S)
                            gate = page.evaluate("() => __vfx.demo().flashGate")
                            case = got_seed == seed and gate["casts"] >= 4 and gate["approved"] >= 1 and gate["approved"] + gate["rejects"] == gate["casts"]
                            case = case and r["peakBrightPct"] > 0 and r["peakBrightPct"] <= 8 and r["peakFlashesPerS"] <= 3 and r["alarms"] == 0 and r["meterSamples"] > 0
                            matrix[tag] = {"ok": case, "gate": gate, "bright": r["peakBrightPct"], "flashes": r["peakFlashesPerS"], "alarms": r["alarms"]}
                            all_ok = all_ok and case
                meta["matrix"] = matrix
                results.append(lc.check("23-d13-flash-matrix", all_ok and not lab.console, method, cases=len(matrix),
                                        worstBright=max(v["bright"] for v in matrix.values()), worstFlashes=max(v["flashes"] for v in matrix.values()), matrix=matrix))
            guarded("23-d13-flash-matrix", matrix_check)

    if on("det"):
        def det_check():
            lab.open(D13_QS + fq(primary))
            twice = common.seek_twice_hash(page, 0.6, "d13-twice")
            rt = common.seek_after_realtime_hash(page, 0.6, 1500, "d13-rt")
            a = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D13_GOLDEN_TIMES), "prefix": "d13-"})
            b = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D13_GOLDEN_TIMES), "prefix": "d13-"})
            lab.open(D13_QS + fq(primary) + "&r=2")
            c = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D13_GOLDEN_TIMES), "prefix": "d13-"})
            ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
            ok = twice["ok"] and rt["ok"] and ha == hb == hc and len(set(ha)) == len(ha)
            results.append(lc.check("23-d13-determinism", ok and not lab.console, method, seekTwice=twice, seekAfterRt=rt, a=ha, b=hb, reload=hc, console=list(lab.console)))
            out["d13_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
            if a[0]["backend"] == "WebGPU":
                got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
                good = bool(D13_GOLDEN) and len(D13_GOLDEN) == len(D13_GOLDEN_TIMES) and all(k in got and got[k][0] == v[0] and abs(got[k][1]-v[1]) < 5e-5 for k,v in D13_GOLDEN.items())
                results.append(lc.check("23-d13-golden", good, method, backend="WebGPU", got={k:list(v) for k,v in got.items()}, golden={k:list(v) for k,v in D13_GOLDEN.items()}))
            else: results.append(lc.check("23-d13-golden", None, method, reason="非 WebGPU"))
        guarded("23-d13-determinism", det_check)
        guarded("23-d13-drop-caps", lambda: page.evaluate(lc.JS_DROP_CAPS, "d13-"))

    if on("parity"):
        if "webgpu" in have and "webgl" in have:
            for t in D13_PARITY_TIMES:
                def parity_t(t=t):
                    lab.open(D13_QS + f"&t={t}")
                    lab.capture(f"d13-par-gpu-{t}")
                    lab.open(D13_QS + f"&t={t}&forceWebGL=1")
                    lab.capture(f"d13-par-gl-{t}")
                    c = lab.compare(f"d13-par-gpu-{t}", f"d13-par-gl-{t}")
                    ok = "error" not in c and c["meanAbsDiff"] <= lc.RED["parity_mad"] and c["brightPctDiff"] <= lc.RED["parity_bright_pp"]
                    results.append(lc.check(f"23-d13-parity-t{t}", ok and not lab.console, method, compare=c, console=list(lab.console)))
                guarded(f"23-d13-parity-t{t}", parity_t)
            def cpu_parity():
                arrays = []
                for be in ("", "&forceWebGL=1"):
                    lab.open(f"fx=D13&tier=high&seed=7&paused=1&hud=0&t=0.65{be}")
                    arrays.append(page.evaluate("async () => await __vfx.demo().probe('velocity')"))
                same = arrays[0] == arrays[1]
                results.append(lc.check("23-d13-cpu-field-parity", same, method, identical=same))
            guarded("23-d13-cpu-field-parity", cpu_parity)
        else: results.append(lc.check("23-d13-parity", None, method, reason="需要双后端"))

    if budget_path and len(budgets) == 3:
        by = f"python tests/browser/lab_check.py --only-d13 --d13-budget-out {budget_path}，{time.strftime('%Y-%m-%d')}，{method}；中近景取大，overdraw 每 6 步扫 7 s。"
        doc = lc.d1_budget(budgets, od_mid, by, "high", D13_MOBILE_NOTE)
        pm = {t: lc.overdraw_peaks(o["frames"]) for t,o in od_mid.items() if o.get("available") and o.get("frames")}
        pc = {t: lc.overdraw_peaks(o["frames"]) for t,o in od_close.items() if o.get("available") and o.get("frames")}
        lc._d4_apply_peaks(doc, lc._d4_merge_peaks(pm, pc), "high")
        bright = lc._d4_apply_bright(doc, budgets, budgets_close, "high")
        sprite, ratio = {}, {}
        caps85 = {t: common.FLUID_TIER_LIMITS[t]["vramCapKB"] for t in rt_kb}
        caps90 = {t: int(common.FLUID_TIER_LIMITS[t]["fxCapKB"] * 0.9) for t in rt_kb}
        for t in rt_kb:
            sprite[t] = sum(e.get("texture_kb",0) for e in budgets[t].get("effects",[]))
            ratio[t] = round((rt_kb[t]+sprite[t])/common.FLUID_TIER_LIMITS[t]["fxCapKB"],4)
        for e in doc["effects"]:
            if e["id"] == "D13-wind":
                e["texture_kb"] = int(math.ceil(e.get("texture_kb",0)+rt_kb.get("high",0))); e["duration_ms"] = 7000; e["has_low_tier_fallback"] = True
        for t in rt_kb:
            tr = (doc["_meta"].get("tiers") or {}).get(t) or {}
            if "D13-wind" in tr: tr["D13-wind"]["texture_kb"] = int(math.ceil(sprite[t]+rt_kb[t]))
        doc["_meta"]["fluid"] = {"rt_kb":rt_kb,"caps_85_kb":caps85,"caps_90_kb":caps90,"total_ratio":ratio,"sims":fluid_tiers}
        doc["_meta"]["d13"] = {"readings":{"mid":readings_mid,"close":readings_close},"bright_by_cam":bright,"bright_limit_pct":8,"overdraw_limit_with_margin":D13_OD_LIMIT,"meta":meta}
        vram = all(rt_kb[t] <= caps85[t] and rt_kb[t]+sprite[t] <= caps90[t] for t in rt_kb)
        results.append(lc.check("23-d13-vram-budget", vram, method, rt_kb=rt_kb, sprite_kb=sprite, caps_85=caps85, caps_90=caps90, total_ratio=ratio))
        p = Path(budget_path); p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text(json.dumps(doc,ensure_ascii=False,indent=2)+"\n",encoding="utf-8",newline="\n")
        out["d13_budget_written"] = str(p)
