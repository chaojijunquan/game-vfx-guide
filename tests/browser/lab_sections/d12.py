"""lab_check 第 22 节：D12 天雷：分形分叉闪电 + 余辉 + 电离烟（FLUID-DESIGN v1.6 §13 / §14.4，ART-D12）。

严禁在任何位置导入 lab_check（含函数体内与 importlib）；所有工具通过参数 lc 调用。
共用量法统一调用 lab_sections.common。
"""
from __future__ import annotations

import io
import json
import math
import time
from pathlib import Path

from PIL import Image

from . import common

KEY = "D12"
NUM = 22

D12_CYCLE_S = 4.0
D12_SIM_S = 8.2
D12_QS = "fx=D12&seed=7&paused=1&hud=0"
D12_BRIGHT_LIMIT_PCT = 8.0
D12_OD_LIMIT = {"high": 4, "med": 3, "low": 2}
D12_GOLDEN_TIMES = (0.5, 0.85, 0.92, 1.1, 1.6, 3.0)
D12_PARITY_TIMES = (0.92, 1.1, 1.6, 3.0)
# WebGPU 金标（?fx=D12&seed=7&paused=1&hud=0&tier=high，0.5 / 0.85 / 0.92 / 1.1 / 1.6 / 3.0 s）
D12_GOLDEN: dict[str, tuple[str, float]] = {
    "0.5": ("c560fd40", 0.0),
    "0.85": ("9b15b125", 0.0),
    "0.92": ("217dfb3e", 0.0434),
    "1.1": ("7d2bf612", 0.0),
    "1.6": ("5735cb4f", 0.0),
    "3": ("b2fe6452", 0.0),
}

D12_MOBILE_NOTE = (
    "移动端降级路线：分叉层数 high 3 / med 2 / low 1、火花 24 / 14 / 8，low 关电离烟流体（tiers.low=false），"
    "贴地电弧连续爬动 + 交叉淡化换形 2 Hz，整招一次申请、BoltFlashGate 任意 1.1 s 窗 ≤ 2 段，被拒一发暗画不哑场。"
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


def add_args(ap) -> None:
    ap.add_argument("--only-d12", action="store_true", help="只跑第 22 项 D12 天雷检查")
    ap.add_argument("--skip-d12", action="store_true", help="跳过第 22 项 D12 检查")
    ap.add_argument("--d12-budget-out", default="", help="导出 D12 实测预算 JSON 路径")
    ap.add_argument("--d12-parts", default="", help="只跑指定子项（逗号分隔：load,strike,arcs,ion,layers,safety,det,parity）")


def only(args) -> bool:
    return bool(getattr(args, "only_d12", False))


def skip(args) -> bool:
    return bool(getattr(args, "skip_d12", False))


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


def _block_series(frames: list[Image.Image], box, block: int = 24, q: float = 0.95) -> list[float]:
    """通道外框里各 24 px 块的 q95 相对亮度逐帧序列，取所有块里能量最强的那个块的序列（上跳检测用）。"""
    from _metrics import rel_lum8
    w, h = frames[0].size
    x0, y0 = max(0, int(box[0])), max(0, int(box[1]))
    x1, y1 = min(w, int(box[2])), min(h, int(box[3]))
    series: dict = {}
    for im in frames:
        px = im.load()
        for by in range(y0, y1, block):
            for bx in range(x0, x1, block):
                vals = [rel_lum8(*px[x, y]) for y in range(by, min(by + block, y1)) for x in range(bx, min(bx + block, x1))]
                series.setdefault((bx, by), []).append(common._pct(vals, q))
    best_key, best_energy = None, -1.0
    for k, s in series.items():
        e = sum(s)
        if e > best_energy:
            best_key, best_energy = k, e
    return series.get(best_key, [])


def _max_upjump_after_drop(series: list[float], thr: float = 0.10) -> float:
    """主击后 0.4 s：第一次明显下落之后，不许再有 ≥ thr 的二次上跳。"""
    dropped = False
    worst = 0.0
    for a, b in zip(series, series[1:]):
        if a - b >= 0.05:
            dropped = True
        if dropped:
            worst = max(worst, b - a)
    return worst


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
        results.append(lc.check("22-d12", None, method, reason="没有可用后端"))
        return
    raw_parts = getattr(args, "d12_parts", "") or ""
    all_parts = ("load", "strike", "arcs", "ion", "layers", "safety", "det", "parity")
    parts = set(p.strip() for p in raw_parts.split(",") if p.strip()) if raw_parts else set(all_parts)
    budget_path = getattr(args, "d12_budget_out", "") or ""
    on = lambda name: name in parts or (name == "safety" and bool(budget_path))  # noqa: E731

    d12_meta: dict = {}
    budgets, budgets_close, overdraw_mid, overdraw_close = {}, {}, {}, {}
    readings_mid, readings_close, flash_matrix = {}, {}, {}
    fluid_rt_kb: dict[str, float] = {}
    fluid_info_tiers: dict[str, dict] = {}

    # 1) 双后端加载 + 三档分叉递减 + 最细线 + _meta.fluid + nan + low 电离烟关
    if on("load"):
        for be in have:
            def load_be(be=be):
                info_ = lab.open(f"fx=D12&tier=high&meter=full&seed=1{fq(be)}")
                page.wait_for_timeout(1200)
                actual = page.evaluate("() => __vfx.actual()")
                shared, other = lc._d8_shared_console(lab.console)
                ok = actual["demo"] == "D12" and info_["backend"] == ("WebGPU" if be == "webgpu" else "WebGL2") and not other
                results.append(lc.check(f"22-d12-load-{be}", ok, method, backend=info_["backend"], demo=actual["demo"], console=other, shared_console=shared))
            guarded(f"22-d12-load-{be}", load_be)

        def tiers_core():
            info_t = {}
            for tier in ("high", "med", "low"):
                lab.open(f"fx=D12&tier={tier}&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
                insp = page.evaluate(JS_SEEK_SHOT, 0.92)
                nan_res = common.nan_probe(page)
                fm = common.fluid_meta({"sims": insp["fluid"]["sims"]}, tier)
                br = insp["branches"] or {}
                slab = insp.get("slab") or {}
                info_t[tier] = {
                    "fluidMeta": fm, "nan": nan_res,
                    "branches": br.get("count", 0), "minLinePx": br.get("minLinePx", 0),
                    "rawMinLinePx": br.get("rawMinLinePx", 0), "foldGain": br.get("foldGain", 0),
                    "phase": insp.get("phase"), "ionActive": bool(slab.get("active")),
                }
            cnt_ok = info_t["high"]["branches"] >= 6 and info_t["med"]["branches"] >= 4 and info_t["low"]["branches"] >= 2
            dec_ok = info_t["high"]["branches"] > info_t["med"]["branches"] > info_t["low"]["branches"]
            px_ok = all(info_t[t]["minLinePx"] >= 0.8 - 1e-6 and info_t[t]["rawMinLinePx"] > 0 and info_t[t]["foldGain"] > 0 for t in info_t)
            fold_ok = any(info_t[t]["rawMinLinePx"] < 0.8 and info_t[t]["foldGain"] < 1 for t in info_t)
            phase_ok = all(info_t[t]["phase"] in ("peak", "afterglow") for t in info_t)
            ion_ok = info_t["high"]["ionActive"] and info_t["med"]["ionActive"] and not info_t["low"]["ionActive"]
            meta_ok = all(info_t[t]["fluidMeta"]["ok"] for t in info_t)
            nan_ok = all(info_t[t]["nan"]["ok"] for t in info_t)
            ok = cnt_ok and dec_ok and px_ok and fold_ok and phase_ok and ion_ok and meta_ok and nan_ok and not lab.console
            d12_meta["tiersCore"] = info_t
            results.append(lc.check("22-d12-tiers-core", ok, method, cnt_ok=cnt_ok, dec_ok=dec_ok, px_ok=px_ok, fold_ok=fold_ok, phase_ok=phase_ok, ion_ok=ion_ok,
                                    meta_ok=meta_ok, nan_ok=nan_ok, tiers=info_t, console=list(lab.console)))
        guarded("22-d12-tiers-core", tiers_core)

    # 2) 主击结构：预警 ≥ 0.8 s、0.4 s 内无二次上跳、余辉 ≥ 0.25 s、地面块抬升 ≤ 0.08、emitHit、回收干净
    if on("strike"):
        def strike_check():
            lab.open(f"fx=D12&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            insp0 = page.evaluate(JS_SEEK_SHOT, 0.0)
            hit_at = float(insp0["beats"]["hit"])
            box = [min(insp0["impactScreen"][0], insp0["channelTopScreen"][0]) - 30,
                   min(insp0["impactScreen"][1], insp0["channelTopScreen"][1]) - 10,
                   max(insp0["impactScreen"][0], insp0["channelTopScreen"][0]) + 30,
                   max(insp0["impactScreen"][1], insp0["channelTopScreen"][1]) + 10]
            # 主击后 0.4 s 逐帧（60 fps：0.90–1.30，24 帧）
            frames = []
            for i in range(25):
                ts = round(hit_at + i / 60, 4)
                im, _ = _seek_and_grab(page, ts, step_from_cur=(i > 0))
                frames.append(im)
            series = _block_series(frames, box)
            rebound = _max_upjump_after_drop(series)
            # 余辉可见：0.95 与 1.20 的通道像素（对干净帧差）
            im_clean, _ = _seek_and_grab(page, 1.05, [])
            im_ag0, _ = _seek_and_grab(page, 0.95, ["bolt"], step_from_cur=True)
            im_ag1, _ = _seek_and_grab(page, 1.20, ["bolt"], step_from_cur=True)
            ag0_px = sum(common.fire_mask(im_ag0, im_clean, thr=0.06)[2])
            ag1_px = sum(common.fire_mask(im_ag1, im_clean, thr=0.06)[2])
            aglow_ok = ag0_px >= 30 and ag1_px >= 12  # 0.95 → 1.20 仍可见 = 余辉 ≥ 0.25 s
            # 峰值窗口 0.90–0.95 扫 4 帧，取真实主击最大地面抬升；不得只取先导帧。
            im_ground_clean, _ = _seek_and_grab(page, hit_at, [])
            page.evaluate("() => __vfx.demo().setLayers(null)")
            from _metrics import rel_lum8
            worst_ground, light_delta = 0.0, 0.0
            peak_diff_px = 0
            peak_phases = []
            insp_peak = None
            for i in range(4):
                im_peak, cur = _seek_and_grab(page, hit_at + i / 60)
                peak_phases.append(cur.get("phase"))
                if cur.get("phase") != "peak":
                    continue
                if insp_peak is None:
                    insp_peak = cur
                im_ground_clean, _ = _seek_and_grab(page, hit_at + i / 60, [])
                page.evaluate("() => __vfx.demo().setLayers(null)")
                peak_diff_px = max(peak_diff_px, sum(common.fire_mask(im_peak, im_ground_clean, thr=0.06)[2]))
                gb = cur["arcs"][0]
                pa, pb = im_peak.load(), im_ground_clean.load()
                cx, cy = cur["impactScreen"]
                for by in range(int(gb[1]), int(gb[3]), 24):
                    for bx in range(int(gb[0]), int(gb[2]), 24):
                        vals = []
                        for y in range(by, min(by + 24, int(gb[3]))):
                            for x in range(bx, min(bx + 24, int(gb[2]))):
                                if 0 <= x < im_peak.width and 0 <= y < im_peak.height and math.hypot(x - cx, y - cy) > 40:
                                    vals.append(rel_lum8(*pa[x, y]) - rel_lum8(*pb[x, y]))
                        if vals:
                            worst_ground = max(worst_ground, sum(vals) / len(vals))
                light_delta = max(light_delta, float(cur["lightDelta"]))
            ground_ok = worst_ground <= 0.08 and light_delta <= 0.08 and insp_peak is not None and peak_diff_px >= 20
            scorch_early = page.evaluate(JS_SEEK_SHOT, hit_at + 0.15).get("scorchHotVisible", False)
            # emitHit 记录（shake / hitStop；减动 × 0.25）
            rec = page.evaluate("""async (hitT) => {
              const d = __lab.director;
              const logs = [];
              const orig = d.emitHit.bind(d);
              d.emitHit = (inst, o) => { const e = orig(inst, o); logs.push({ shake: e.shake, hitStop: e.hitStop, rm: d.reducedMotion }); return e; };
              __lab.seek(hitT - 0.05); await __vfx.step(6);
              d.emitHit = orig;
              return logs;
            }""", hit_at)
            normal_hit = next((r for r in rec if r["shake"] > 0 and r["hitStop"] > 0), None)
            lab.open(f"fx=D12&tier=high&seed=7&paused=1&hud=0&meter=off&reduced=motion{fq(primary)}")
            rec_rm = page.evaluate("""async (hitT) => {
              const d = __lab.director;
              const logs = [];
              const orig = d.emitHit.bind(d);
              d.emitHit = (inst, o) => { const e = orig(inst, o); logs.push({ shake: e.shake, hitStop: e.hitStop, rm: d.reducedMotion }); return e; };
              __lab.seek(hitT - 0.05); await __vfx.step(6);
              d.emitHit = orig;
              return logs;
            }""", hit_at)
            rm_hit = next((r for r in rec_rm if r["shake"] > 0 and r["hitStop"] > 0), None)
            rm_ok = bool(normal_hit and rm_hit and rm_hit["rm"]
                         and abs(rm_hit["shake"] - normal_hit["shake"] * 0.25) <= 1e-3
                         and abs(rm_hit["hitStop"] - normal_hit["hitStop"] * 0.25) <= 1e-3)
            hit_ok = normal_hit is not None and rm_ok
            # 回收：?gap=6，t=5.8（焦痕 5.4 已冷完、下一发 6.0 未起）对干净帧
            lab.open(f"fx=D12&tier=high&seed=7&paused=1&hud=0&meter=off&gap=6{fq(primary)}")
            im_after, _ = _seek_and_grab(page, 5.8)
            im_never, _ = _seek_and_grab(page, 5.8, [])
            rec_clean = common.recycle_vs_clean(im_after, im_never)
            ok = hit_at >= 0.8 and rebound < 0.10 and aglow_ok and ground_ok and scorch_early and hit_ok and rec_clean["ok"] and not lab.console
            rec_out = {"hitAt": hit_at, "reboundAfterDrop": round(rebound, 4), "afterglowPx": [ag0_px, ag1_px],
                       "groundBlockMaxLift": round(worst_ground, 4), "lightDelta": light_delta, "peakPhases": peak_phases, "peakDiffPx": peak_diff_px, "scorchEarly": scorch_early,
                       "gateAtPeak": (insp_peak or {}).get("flashGate"), "emitHit": rec, "emitHitReducedMotion": rec_rm, "recycle": rec_clean}
            d12_meta["strike"] = rec_out
            results.append(lc.check("22-d12-strike", ok, method, console=list(lab.console), **rec_out))
        guarded("22-d12-strike", strike_check)

    # 3) 贴地电弧块振荡（预警期与命中后；24 px 块、各块取最大）≤ 3 次/秒
    if on("arcs"):
        def arcs_check():
            lab.open(f"fx=D12&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            insp0 = page.evaluate(JS_SEEK_SHOT, 0.0)
            box = insp0["arcs"][0]
            res = {}
            for tag, t_start in (("warn", 0.20), ("post", 0.95)):
                frames = []
                for i in range(36):
                    ts = round(t_start + i / 60, 4)
                    im, _ = _seek_and_grab(page, ts, step_from_cur=(i > 0))
                    frames.append(im)
                res[tag] = common.block_oscillation_count(frames, box, fps=60.0)
            ok = res["warn"]["ok"] and res["post"]["ok"] and not lab.console
            d12_meta["arcs"] = res
            results.append(lc.check("22-d12-arcs-osc", ok, method, warn=res["warn"], post=res["post"], console=list(lab.console)))
        guarded("22-d12-arcs-osc", arcs_check)

    # 4) 电离烟：顶边出口非平顶（?layers=ion 对干净帧）、三档状态、转化进度推进
    if on("ion"):
        def ion_check():
            lab.open(f"fx=D12&tier=high&seed=7&paused=1&hud=0&meter=off{fq(primary)}")
            im_ion, insp = _seek_and_grab(page, 1.8, ["ion"])
            im_clean, _ = _layers_and_grab(page, [])
            quad = insp["slab"]["screenQuad"]
            cut = common.exit_cut_metrics(im_ion, im_clean, quad, "top")
            # 真实转化：反应进度递增，A 电离通道占比下降、B 灰烟通道占比上升。
            p1 = page.evaluate(JS_SEEK_SHOT, 1.2)
            s1 = page.evaluate("async () => await __vfx.demo().probe('state')")
            p2 = page.evaluate(JS_STEP_TO_SHOT, 2.6)
            s2 = page.evaluate("async () => await __vfx.demo().probe('state')")
            def ab_ratio(s):
                a = sum(s[0::4])
                b = sum(s[2::4])
                return {"a": a, "b": b, "aFrac": a / max(a + b, 1e-9), "bFrac": b / max(a + b, 1e-9)}
            ab1, ab2 = ab_ratio(s1), ab_ratio(s2)
            prog_ok = p2["ionProgress"] > p1["ionProgress"] and ab2["aFrac"] < ab1["aFrac"] and ab2["bFrac"] > ab1["bFrac"]
            ion_px = sum(common.fire_mask(im_ion, im_clean, thr=0.06)[2])
            im_end, _ = _seek_and_grab(page, 4.0, ["ion"])
            im_end_clean, _ = _layers_and_grab(page, [])
            end_clean = common.recycle_vs_clean(im_end, im_end_clean)
            ok = cut["ok"] and ion_px >= 50 and prog_ok and end_clean["ok"] and not lab.console
            rec = {"exitCut": cut, "ionPx": ion_px, "cycleEnd": end_clean,
                   "progress": [p1["ionProgress"], p2["ionProgress"]], "ab1": ab1, "ab2": ab2}
            d12_meta["ion"] = rec
            results.append(lc.check("22-d12-ion-exit", ok, method, console=list(lab.console), **rec))
        guarded("22-d12-ion-exit", ion_check)

    # 5) 层开关（URL = 运行时逐位一致）
    if on("layers"):
        def layers_check():
            base_qs = f"fx=D12&tier=med&seed=7&paused=1&hud=0{fq(primary)}"
            lt = {
                "ion_1.8": common.layer_toggle_identical(lab, base_qs, ["ion"], 1.8),
                "bolt_0.92": common.layer_toggle_identical(lab, base_qs, ["bolt", "arcs"], 0.92),
            }
            ok = all(v["ok"] for v in lt.values()) and not lab.console
            d12_meta["layers"] = lt
            results.append(lc.check("22-d12-layers", ok, method, toggles=lt, console=list(lab.console)))
        guarded("22-d12-layers", layers_check)

    # 6) 光敏：三档红线 + 连放矩阵（seed 3/7/11 × gap 0.3/0.5/1.0 × 近/中/正午，每组 ≥ 8 s）+ 减闪 + 被拒暗画 + overdraw
    if on("safety") or on("overdraw"):
        if on("safety"):
            def reduced_flash_check():
                lab.open(f"fx=D12&cam=close&tier=high&seed=7&meter=full{fq(primary)}&reduced=flash")
                r = page.evaluate(lc.JS_WAIT_SIM, D12_SIM_S)
                ok = r["peakFlashesPerS"] <= 1.0 and r["peakBrightPct"] <= D12_BRIGHT_LIMIT_PCT and r["alarms"] == 0 and not lab.console
                rec = {"peakFlashesPerS": r["peakFlashesPerS"], "peakBrightPct": r["peakBrightPct"], "alarms": r["alarms"]}
                d12_meta["reducedFlash"] = rec
                results.append(lc.check("22-d12-reduced-flash", ok, method, console=list(lab.console), **rec))
            guarded("22-d12-reduced-flash", reduced_flash_check)

            def rejected_cast_dim():
                lab.open(f"fx=D12&tier=high&seed=7&meter=full&gap=0.3{fq(primary)}")
                r = page.evaluate(lc.JS_WAIT_SIM, D12_SIM_S)
                gate = page.evaluate("() => __vfx.demo().flashGate")
                lab.open(f"fx=D12&tier=high&seed=7&paused=1&hud=0&meter=off&gap=0.3{fq(primary)}")
                page.evaluate(JS_SEEK_SHOT, 0.9)
                page.evaluate("() => __vfx.demo().setSoloCast(0)")
                im_approved, _ = _seek_and_grab(page, 0.9, ["bolt"])
                im_approved_clean, _ = _layers_and_grab(page, [])
                approved_px = sum(common.fire_mask(im_approved, im_approved_clean, thr=0.06)[2])
                page.evaluate(JS_SEEK_SHOT, 1.5167)
                states = page.evaluate("() => __vfx.demo().castStates")
                rejected = next((c for c in states if c["phase"] == "peak" and not c["effectiveGranted"]), None)
                rejected_px = 0
                if rejected:
                    page.evaluate("(b) => __vfx.demo().setSoloCast(b)", rejected["bornAt"])
                    im_rejected, _ = _seek_and_grab(page, 1.5167, ["bolt"])
                    im_rejected_clean, _ = _layers_and_grab(page, [])
                    rejected_px = sum(common.fire_mask(im_rejected, im_rejected_clean, thr=0.06)[2])
                visible_ok = rejected is not None and rejected_px >= 20 and rejected_px < approved_px
                ok = gate["casts"] >= 4 and gate["rejects"] >= 1 and visible_ok and r["peakFlashesPerS"] <= 3.0 and r["alarms"] == 0 and not lab.console
                rec = {"gate": gate, "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"],
                       "approvedPx": approved_px, "rejectedPx": rejected_px, "rejected": rejected}
                d12_meta["rejectedDim"] = rec
                results.append(lc.check("22-d12-rejected-dim", ok, method, console=list(lab.console), **rec))
            guarded("22-d12-rejected-dim", rejected_cast_dim)

        for tier in ("high", "med", "low"):
            def tier_safety(tier=tier):
                if on("safety"):
                    for cam, tag, rstore, bstore in (("", "", readings_mid, budgets), ("&cam=close", "-close", readings_close, budgets_close)):
                        lab.open(f"fx=D12&tier={tier}&meter=full&seed=1{cam}{fq(primary)}")
                        got_tier = page.evaluate("() => __lab.director.tier")
                        got_seed = page.evaluate("() => __lab.director.seed")
                        r = page.evaluate(lc.JS_WAIT_SIM, D12_SIM_S)
                        ok = (
                            got_tier == tier and got_seed == 1
                            and r["peakBrightPct"] <= D12_BRIGHT_LIMIT_PCT
                            and r["peakFlashesPerS"] <= 1.0  # 常规单发 ≤ 1 次/秒
                            and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console
                        )
                        rstore[tier] = {"peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"]}
                        results.append(lc.check(f"22-d12-tier-{tier}{tag}", ok, method, bright_limit_pct=D12_BRIGHT_LIMIT_PCT,
                                                console=list(lab.console), **r))
                        bstore[tier] = page.evaluate("() => __lab.budgetJson()")
                        if cam == "":
                            insp_f = page.evaluate("() => __vfx.demo().fluid")
                            fluid_rt_kb[tier] = round(float(insp_f["totalAllocatedKB"]), 2)
                            fluid_info_tiers[tier] = insp_f

                for cam, store in (("", overdraw_mid), ("&cam=close", overdraw_close)):
                    lab.open(f"fx=D12&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{cam}{fq(primary)}")
                    g = page.evaluate(lc.JS_OVERDRAW_GPU, {"every": 4, "maxStep": int(D12_CYCLE_S * 60)})
                    if g.get("available"):
                        pk = lc.overdraw_peaks(g["frames"])
                        g["breakdown"] = page.evaluate(lc.JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk.items() if k != "scene"})
                    store[tier] = g
                pk_m = lc.overdraw_peaks(overdraw_mid[tier].get("frames", []))
                pk_c = lc.overdraw_peaks(overdraw_close[tier].get("frames", []))
                od_layers = max(
                    (pk_m.get("D12-bolt") or {}).get("layers", 0),
                    (pk_c.get("D12-bolt") or {}).get("layers", 0),
                    (pk_m.get("scene") or {}).get("layers", 0),
                    (pk_c.get("scene") or {}).get("layers", 0),
                )
                od_ok = overdraw_mid[tier].get("available") and overdraw_close[tier].get("available") and od_layers <= D12_OD_LIMIT[tier]
                results.append(lc.check(f"22-d12-overdraw-{tier}", od_ok, method, layers=od_layers, limit=D12_OD_LIMIT[tier],
                                        mid=pk_m.get("D12-bolt"), close=pk_c.get("D12-bolt"),
                                        breakdownMid=overdraw_mid[tier].get("breakdown"), breakdownClose=overdraw_close[tier].get("breakdown")))
            guarded(f"22-d12-tier-{tier}", tier_safety)

        if on("safety"):
            def flash_matrix_check():
                all_ok = True
                for seed in (3, 7, 11):
                    for view_tag, view_q in (("mid", ""), ("close", "&cam=close"), ("noon", "&bg=noon")):
                        for gap in (0.3, 0.5, 1.0):
                            tag = f"s{seed}-{view_tag}-g{gap}"
                            lab.open(f"fx=D12&tier=high&meter=full&seed={seed}&gap={gap}{view_q}{fq(primary)}")
                            got_seed = page.evaluate("() => __lab.director.seed")
                            got_tier = page.evaluate("() => __lab.director.tier")
                            r = page.evaluate(lc.JS_WAIT_SIM, D12_SIM_S)
                            gate = page.evaluate("() => __vfx.demo().flashGate")
                            case_ok = (
                                got_seed == seed and got_tier == "high"
                                and gate["casts"] >= 4 and gate["approved"] >= 1 and gate["approved"] + gate["rejects"] == gate["casts"] and r["peakBrightPct"] > 0
                                and r["peakBrightPct"] <= D12_BRIGHT_LIMIT_PCT
                                and r["peakFlashesPerS"] <= 3.0  # 连放 ≤ 3 次/秒
                                and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console
                            )
                            all_ok = all_ok and case_ok
                            flash_matrix[tag] = {"seed": got_seed, "tier": got_tier, "ok": case_ok, "gate": gate,
                                                 "peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"]}
                d12_meta["flashMatrix"] = flash_matrix
                results.append(lc.check("22-d12-flash-matrix", all_ok, method, cases=len(flash_matrix),
                                        worstBright=max(v["peakBrightPct"] for v in flash_matrix.values()),
                                        worstFlashes=max(v["peakFlashesPerS"] for v in flash_matrix.values()),
                                        matrix=flash_matrix))
            guarded("22-d12-flash-matrix", flash_matrix_check)

    # 7) 确定性 + WebGPU 金标
    if on("det"):
        def det_check():
            lab.open(D12_QS + fq(primary))
            st_twice = common.seek_twice_hash(page, 0.92, "d12-twice")
            st_rt = common.seek_after_realtime_hash(page, 0.92, 2000, "d12-rt")
            a = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D12_GOLDEN_TIMES), "prefix": "d12-"})
            b = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D12_GOLDEN_TIMES), "prefix": "d12-"})
            lab.open(D12_QS + fq(primary) + "&r=2")
            c = page.evaluate(lc.JS_D4_SEEK_CAPTURE, {"ts": list(D12_GOLDEN_TIMES), "prefix": "d12-"})
            lab.open(D12_QS + f"&t={D12_GOLDEN_TIMES[2]}" + fq(primary))
            d = lab.capture("d12-load")
            ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
            ok = st_twice["ok"] and st_rt["ok"] and ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
            results.append(lc.check("22-d12-determinism", ok, method, backend=a[0]["backend"], seekTwice=st_twice, seekAfterRt=st_rt,
                                    seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
            out["d12_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
            if a[0]["backend"] == "WebGPU":
                got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
                good = (bool(D12_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D12_GOLDEN.items())
                        and len(D12_GOLDEN) == len(D12_GOLDEN_TIMES))
                results.append(lc.check("22-d12-golden", good, method, backend="WebGPU",
                                        got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D12_GOLDEN.items()}))
            else:
                results.append(lc.check("22-d12-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D12 金标对照"))
        guarded("22-d12-determinism", det_check)
        guarded("22-d12-drop-caps", lambda: page.evaluate(lc.JS_DROP_CAPS, "d12-"))

    # 8) 双后端对照（6/255 与 1 pp，不放宽）
    if on("parity"):
        if "webgpu" in have and "webgl" in have:
            for t in D12_PARITY_TIMES:
                def parity_t(t=t):
                    lab.open(D12_QS + f"&t={t}")
                    lab.capture(f"d12-par-gpu-{t}")
                    lab.open(D12_QS + f"&t={t}&forceWebGL=1")
                    lab.capture(f"d12-par-gl-{t}")
                    c = lab.compare(f"d12-par-gpu-{t}", f"d12-par-gl-{t}")
                    page.evaluate(lc.JS_DROP_CAPS, "d12-par-")
                    shared, other = lc._d8_shared_console(lab.console)
                    ok = "error" not in c and c["meanAbsDiff"] <= lc.RED["parity_mad"] and c["brightPctDiff"] <= lc.RED["parity_bright_pp"] and not other
                    results.append(lc.check(f"22-d12-parity-t{t}", ok, method, compare=c, console=other, shared_console=shared))
                guarded(f"22-d12-parity-t{t}", parity_t)
        else:
            results.append(lc.check("22-d12-parity", None, method, reason="需要 WebGPU 与 WebGL2 两种后端都可用"))

    # 9) 导出 d12.budget.json（texture_kb 计入流体 RT，85% / 90% 校验）
    if budget_path and len(budgets) == 3:
        by = (
            f"python tests/browser/lab_check.py --only-d12 --d12-budget-out {budget_path}，"
            f"{time.strftime('%Y-%m-%d')}，{method}，?fx=D12&tier=high|med|low&meter=full&seed=1{fq(primary)}，"
            f"每档 {D12_SIM_S} s，中景与近景各量一遍取大者；overdraw 每 4 步量整轮 4 s，中景与近景取大者。"
        )
        doc = lc.d1_budget(budgets, overdraw_mid, by, "high", D12_MOBILE_NOTE)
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
            if e["id"] == "D12-bolt":
                e["texture_kb"] = int(math.ceil(e.get("texture_kb", 0) + fluid_rt_kb.get("high", 0.0)))
                e["duration_ms"] = int(D12_CYCLE_S * 1000)
                e["has_low_tier_fallback"] = True
        for t in ("high", "med", "low"):
            tr = (doc["_meta"].get("tiers") or {}).get(t) or {}
            if "D12-bolt" in tr:
                tr["D12-bolt"]["texture_kb"] = int(math.ceil(sprite_kb[t] + fluid_rt_kb.get(t, 0.0)))
        doc["_meta"]["fluid"] = {"rt_kb": fluid_rt_kb, "caps_85_kb": caps_85, "caps_90_kb": caps_90,
                                 "total_ratio": total_ratio, "sims": fluid_info_tiers}
        doc["_meta"]["sprite_kb"] = sprite_kb
        doc["_meta"]["d12"] = {
            "readings": {"mid": readings_mid, "close": readings_close},
            "bright_by_cam": bright_table,
            "bright_limit_pct": D12_BRIGHT_LIMIT_PCT,
            "overdraw_limit_with_margin": D12_OD_LIMIT,
            "meta": d12_meta,
        }
        vram_ok = all(
            fluid_rt_kb.get(t, 99999) <= caps_85[t] and (fluid_rt_kb.get(t, 99999) + sprite_kb[t]) <= caps_90[t]
            for t in ("high", "med", "low")
        )
        results.append(lc.check("22-d12-vram-budget", vram_ok, method, rt_kb=fluid_rt_kb, sprite_kb=sprite_kb,
                                caps_85=caps_85, caps_90=caps_90, total_ratio=total_ratio))
        p = Path(budget_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d12_budget_written"] = str(p)
