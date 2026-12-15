"""lab_check 第 21 节：D11 流体火球 + 爆燃（与 D1 图集火球对照）（FLUID-DESIGN v1.6 §13 / §14.3，ART-D11）。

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

KEY = "D11"
NUM = 21

D11_CYCLE_S = 3.6
D11_SIM_S = 4.2
D11_RAPID_SIM_S = 8.2
D11_QS = "fx=D11&tier=high&seed=7&paused=1&hud=0"
D11_BRIGHT_LIMIT_PCT = 8.0
D11_HDR_OVER4_MAX_PCT = 2.0
D11_HIT_MEAN_MIN = 0.97
D11_HIT_BRIGHT_MIN = 0.80
D11_OD_LIMIT = {"high": 4, "med": 3, "low": 2}
D11_RESIDUAL_MAX = {"high": 0.54, "med": 0.54, "low": 0.71}
# 6 个关键金标时刻：0.4（蓄力）、0.95（飞行拖尾）、1.1333（命中交接帧）、1.3833（命中+0.25 膨胀翻卷）、2.2（蘑菇浮升转烟）、3.2（尾段）
D11_GOLDEN_TIMES = (0.4, 0.95, 1.1333, 1.3833, 2.2, 3.2)
D11_PARITY_TIMES = (0.4, 0.95, 1.1333, 1.3833, 2.2)
# WebGPU 终版金标（seed=7, high, paused=1, hud=0）
D11_GOLDEN: dict[str, tuple[str, float]] = {
    "0.4": ("ad3b0e81", 0.255),
    "0.95": ("adffead0", 0.2686),
    "1.1333": ("d436e52d", 0.51),
    "1.3833": ("bf22003d", 0.038),
    "2.2": ("d1302f56", 0.0),
    "3.2": ("760a6c79", 0.0),
}

D11_MOBILE_NOTE = (
    "移动端降级路线：low 档火球头保持 60 Hz 防止飞行顿挫但 Jacobi 减半至下限 4（10 pass/步），"
    "爆燃降为 30 Hz + 两步插值（12 pass/步，头+爆燃同屏 22 ≤ 24）；两面片均启用单张合并火烟材质并关闭余烬，"
    "overdraw ≤ 2，流体显存 640 KB（双头+单爆燃 981 KB ≤ 1740 KB），池满/预算满自动退回 D1 贴图冲击。"
)

JS_SEEK_SHOT = """async (t) => {
  __lab.seek(t);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo().inspect();
}"""

JS_STEP_TO_SHOT = """async (targetT) => {
  const cur = __lab.director.time;
  const dn = Math.round((targetT - cur) * 60);
  if (dn < 0) __lab.seek(targetT);
  else if (dn > 0) await __vfx.step(dn);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __vfx.demo().inspect();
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
  return __vfx.demo().inspect();
}"""

JS_HIT_STEP_CONTINUITY = """async () => {
  __lab.seek(0);
  const d = __lab.director;
  let hitStep = -1;
  let prevCap = null;
  let hitCap = null;
  let prevCount = 0;
  for (let s = 1; s <= 110; s++) {
    await __vfx.step(1);
    const info = __vfx.demo().inspect();
    const curCount = (info.hits || []).length;
    if (curCount > prevCount && hitStep < 0) {
      hitStep = s;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      hitCap = await __lab.capture('d11-hit-cur');
      break;
    }
    if (s >= 60) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      prevCap = await __lab.capture('d11-hit-prev');
      prevCap.step = s;
    }
    prevCount = curCount;
  }
  if (hitCap) hitCap.step = hitStep;
  return { hitStep, prev: prevCap, hit: hitCap };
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
    ap.add_argument("--only-d11", action="store_true", help="只跑第 21 项 D11 流体火球 + 爆燃检查")
    ap.add_argument("--skip-d11", action="store_true", help="跳过第 21 项 D11 检查")
    ap.add_argument("--d11-budget-out", default="", help="导出 D11 实测预算 JSON 路径")
    ap.add_argument("--d11-parts", default="", help="只跑指定子项（逗号分隔：load,flight,blast,hit,safety,det,parity）")


def only(args) -> bool:
    return bool(getattr(args, "only_d11", False))


def skip(args) -> bool:
    return bool(getattr(args, "skip_d11", False))


def _grab_img(page) -> Image.Image:
    png = page.locator("#view canvas").screenshot()
    return Image.open(io.BytesIO(png)).convert("RGB")


_KEEP_LAYERS = object()


def _seek_and_grab(page, t: float, layers=_KEEP_LAYERS, step_from_cur: bool = False) -> tuple[Image.Image, dict]:
    if layers is not _KEEP_LAYERS:
        page.evaluate("(l) => __vfx.demo().setLayers(l)", layers)
    info = page.evaluate(JS_STEP_TO_SHOT if step_from_cur else JS_SEEK_SHOT, t)
    return _grab_img(page), info


def _fire_bbox_stats(fire_img: Image.Image, clean_img: Image.Image, thr: float = common.FIRE_DIFF) -> dict:
    w, h, mask = common.fire_mask(fire_img, clean_img, thr=thr)
    pts = [(i % w, i // w) for i, v in enumerate(mask) if v]
    if not pts:
        return {"count": 0, "cx": 0.0, "cy": 0.0, "w": 0, "h": 0, "radius": 0.0, "bbox": [0, 0, 0, 0]}
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    n = len(pts)
    cx = sum(xs) / n
    cy = sum(ys) / n
    r_rms = math.sqrt(sum((x - cx) ** 2 + (y - cy) ** 2 for x, y in pts) / n)
    return {
        "count": n,
        "cx": round(cx, 2),
        "cy": round(cy, 2),
        "w": max(xs) - min(xs) + 1,
        "h": max(ys) - min(ys) + 1,
        "radius": round(r_rms, 2),
        "bbox": [min(xs), min(ys), max(xs), max(ys)],
    }


def _angle_diff_deg(a: float, b: float) -> float:
    d = abs((a - b) % 180.0)
    return min(d, 180.0 - d)


def _bright_over_frac(im: Image.Image, thr_rgb: int = 248) -> float:
    w, h = im.size
    px = im.convert("RGB").load()
    hit = 0
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if r >= thr_rgb and g >= thr_rgb and b >= thr_rgb:
                hit += 1
    return 100.0 * hit / max(w * h, 1)


def _mean_lum(im: Image.Image) -> float:
    w, h = im.size
    px = im.convert("RGB").load()
    tot = 0.0
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b = px[x, y]
            tot += 0.2126 * r + 0.7152 * g + 0.0722 * b
    return tot / max(((w + 1) // 2) * ((h + 1) // 2), 1)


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
    parts_raw = getattr(args, "d11_parts", "") or ""
    parts = {p.strip().lower() for p in parts_raw.split(",") if p.strip()}
    on = (lambda name: (not parts) or (name in parts))
    budget_path = getattr(args, "d11_budget_out", "") or ""
    t0_wall = time.perf_counter()

    d11_meta: dict = {}
    out["d11_meta"] = d11_meta

    # 预先采集干净基准帧（暗场默认机位）供多个子项复用
    clean_cache: dict[str, Image.Image] = {}

    def get_clean(qs_extra: str = "") -> Image.Image:
        key = qs_extra or "default"
        if key not in clean_cache:
            lab.open(f"fx=D11&tier=high&seed=7&paused=1&hud=0&noeffect=1{qs_extra}{fq(primary)}")
            page.evaluate(JS_SEEK_SHOT, 0.05)
            clean_cache[key] = _grab_img(page)
        return clean_cache[key]

    # =========================================================================
    # 1) load: 载入、节拍、compare 同步命中、NaN/残差、纯显示层开关、回收零残雾、运行中换档
    # =========================================================================
    if on("load"):
        def load_and_beats():
            lab.open(f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&residual=1{fq(primary)}")
            got_seed = page.evaluate("() => __lab.director.seed")
            got_tier = page.evaluate("() => __lab.director.tier")
            info0 = page.evaluate(JS_SEEK_SHOT, 0.4)
            page.evaluate(JS_STEP_TO_SHOT, 0.98)
            res_head = page.evaluate("async () => await __vfx.demo().inspect().probe('residual')")
            info_hit = page.evaluate(JS_STEP_TO_SHOT, 1.75)
            nan_res = common.nan_probe(page)
            res_blast = page.evaluate("async () => await __vfx.demo().inspect().probe('residual')")
            res_vals = [float(res_head[0]) if res_head else 0.0, float(res_blast[-1]) if res_blast else 0.0]
            max_res = max(res_vals, default=0.0)
            hits = info_hit.get("hits") or []
            expected_hit = float(info_hit.get("hitTime") or 1.1255)
            hit_ok = bool(hits) and abs(hits[0]["t"] - expected_hit) <= (1.0 / 60.0 + 0.02)

            # ?d11=compare 两发同时命中（±1 步）
            lab.open(f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&d11=compare{fq(primary)}")
            cmp_info = page.evaluate(JS_SEEK_SHOT, 1.35)
            c_d11 = cmp_info.get("hits") or []
            c_d1 = cmp_info.get("compareHits") or []
            cmp_diff_steps = abs(c_d11[0]["step"] - c_d1[0]["step"]) if (c_d11 and c_d1) else 999
            cmp_ok = bool(c_d11 and c_d1) and cmp_diff_steps <= 1

            ok_load = got_seed == 7 and got_tier == "high" and info0.get("id") == "D11" and not lab.console
            ok_beats = hit_ok and cmp_ok and not lab.console
            ok_nan = nan_res["ok"] and max_res <= D11_RESIDUAL_MAX["high"]
            d11_meta["beats"] = {
                "expectedHit": expected_hit,
                "d11Hit": hits[0] if hits else None,
                "compareD11": c_d11[0] if c_d11 else None,
                "compareD1": c_d1[0] if c_d1 else None,
                "compareStepDiff": cmp_diff_steps,
            }
            results.append(lc.check("21-d11-load", ok_load, method, seed=got_seed, tier=got_tier, console=list(lab.console)))
            results.append(lc.check("21-d11-beats", ok_beats, method, **d11_meta["beats"], console=list(lab.console)))
            results.append(lc.check("21-d11-nan-residual", ok_nan, method, nan=nan_res, residual=res_vals, maxResidual=round(max_res, 4)))
        guarded("21-d11-load", load_and_beats)

        def layer_and_recycle():
            # 纯显示开关：命中前 0.95 s 与命中后 1.40 s 两次逐位一致
            qs_base = f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1{fq(primary)}"
            lt_pre = common.layer_toggle_identical(lab, qs_base, ["smoke", "fire"], 0.95)
            lt_post = common.layer_toggle_identical(lab, qs_base, ["smoke", "fire"], 1.40)

            # ?handoff=0 与运行时 setHandoff(false) 逐位一致
            lab.open(qs_base + "&handoff=0")
            ho_url = page.evaluate(common.JS_SEEK_CAPTURE, [1.04, "d11-ho-url"])
            lab.open(qs_base)
            page.evaluate("() => __vfx.demo().setHandoff(false)")
            ho_rt = page.evaluate(common.JS_SEEK_CAPTURE, [1.04, "d11-ho-rt"])
            ho_ok = ho_url["hash"] == ho_rt["hash"]

            # 回收后与干净帧差 ≤ ε（3.55 s 流体+烟团零残雾；4.45 s 复位全部图层含 M15 焦痕全回收）
            clean = get_clean()
            lab.open(qs_base)
            after_fluid_img, after_fluid_info = _seek_and_grab(page, 3.55, layers=["smoke", "fire", "relay", "core", "ring", "embers", "light"])
            rec_fluid = common.recycle_vs_clean(after_fluid_img, clean)
            page.evaluate("() => __vfx.demo().setLayers(null)")
            after_all_img, after_all_info = _seek_and_grab(page, 4.45, layers=None, step_from_cur=True)
            rec_all = common.recycle_vs_clean(after_all_img, clean)

            results.append(lc.check("21-d11-layer-toggle", lt_pre["ok"] and lt_post["ok"] and ho_ok, method,
                                    preHit=lt_pre, postHit=lt_post, handoffToggle={"ok": ho_ok, "url": ho_url["hash"], "rt": ho_rt["hash"]}))
            results.append(lc.check("21-d11-recycle", rec_fluid["ok"] and rec_all["ok"] and not lab.console, method,
                                    fluidAt355=rec_fluid, allAt445=rec_all, t=after_all_info.get("t")))
        guarded("21-d11-layer-recycle", layer_and_recycle)

        def ontier_and_swap():
            lab.open(f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1{fq(primary)}")
            page.evaluate(JS_SEEK_SHOT, 0.90)
            switches = []
            all_ok = True
            for tgt_tier in ("med", "low", "high"):
                st = page.evaluate("""async (tier) => {
                  __lab.director.setTier(tier);
                  await __vfx.step(4);
                  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                  const i = __vfx.demo().inspect();
                  return { tier: __lab.director.tier, reg: i.registry, head: i.head ? i.head.active : null };
                }""", tgt_tier)
                lim = common.FLUID_TIER_LIMITS[tgt_tier]["stepPassBudget"]
                step_ok = st["tier"] == tgt_tier and st["reg"]["used"] <= lim
                all_ok = all_ok and step_ok
                switches.append({"to": tgt_tier, "ok": step_ok, "used": st["reg"]["used"], "budget": lim})
            # 调试视图切换（slab.swapMaterial）
            dbg_ok = page.evaluate("""async () => {
              __vfx.demo().setDebugView(true);
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const a = __vfx.demo().inspect().debugView;
              __vfx.demo().setDebugView(false);
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const b = __vfx.demo().inspect().debugView;
              return a === true && b === false;
            }""")
            results.append(lc.check("21-d11-ontier-swap", all_ok and bool(dbg_ok) and not lab.console, method,
                                    switches=switches, debugSwapOk=bool(dbg_ok), console=list(lab.console)))
        guarded("21-d11-ontier-swap", ontier_and_swap)

    # =========================================================================
    # 2) flight: 拖尾逆速方向、迎面 cam=fps 缩短、尾端无竖切、接力连续性、0.5s 后世界系烟团
    # =========================================================================
    if on("flight"):
        def flight_checks():
            clean = get_clean()
            lab.open(f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1{fq(primary)}")
            # t = 0.98 s：只看火层验证拖尾在火团后方
            img_fire, info_f = _seek_and_grab(page, 0.98, layers=["fire"])
            f_stats = _fire_bbox_stats(img_fire, clean)
            head_info = info_f.get("head") or {}
            head_sp = head_info.get("screenPos") or [0.0, 0.0]
            # 默认机位火球从左(-X)飞向右(+X)，故屏幕拖尾质心 cx 必须在火球头 screenPos[0] 左侧
            trail_behind = f_stats["count"] >= 40 and f_stats["cx"] < head_sp[0] - 4.0
            side_w = f_stats["w"]

            # t = 1.04 s：流体尾端出口切口与接力连续性
            img_fluid, info_e = _seek_and_grab(page, 1.04, layers=["smoke", "fire"], step_from_cur=True)
            img_relay, _ = _seek_and_grab(page, 1.04, layers=["smoke", "fire", "relay"], step_from_cur=True)
            head_e = info_e.get("head") or {}
            quad = head_e.get("screenQuad") or []
            exit_cut = common.exit_cut_metrics(img_fluid, clean, quad, "left", band_frac=0.24) if len(quad) == 4 else {"ok": False, "reason": "no quad"}

            # 取最近左缘真实出口事件（F03 内部已按 ≤ 0.05 s 裁剪并投影到当帧侵蚀带内沿→外沿）
            exits_raw = [e for e in (info_e.get("exits") or []) if e.get("edgeName") == "left"]
            px_per_m = (math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]) / 3.2) if len(quad) == 4 else 80.0
            handoff_res = (
                common.handoff_continuity(img_fluid, img_relay, clean, exits_raw[-4:], px_per_m)
                if exits_raw else {"ok": False, "reason": "没有当帧 left 出口事件", "exits": 0}
            )

            # 头离开 0.45 s 后（t = 1.48 s），世界系接力烟团仍在飞行中段世界位置附近可见
            img_r_late, info_late = _seek_and_grab(page, 1.48, layers=["relay"], step_from_cur=True)
            w, h, al_late = common.alpha_map(img_r_late, clean)
            relay_px_late = sum(1 for v in al_late if v >= 0.04)
            relay_samples = info_late.get("relaySamples") or []
            near_world_px = 0
            if relay_samples:
                sx_list = [rs["screen"][0] for rs in relay_samples]
                sy_list = [rs["screen"][1] for rs in relay_samples]
                bx0 = max(0, int(min(sx_list)) - 45)
                bx1 = min(w - 1, int(max(sx_list)) + 45)
                by0 = max(0, int(min(sy_list)) - 45)
                by1 = min(h - 1, int(max(sy_list)) + 45)
                for yy in range(by0, by1 + 1):
                    for xx in range(bx0, bx1 + 1):
                        if al_late[yy * w + xx] >= 0.04:
                            near_world_px += 1
            relay_world_ok = relay_px_late >= 30 and near_world_px >= 20

            # 迎面机位 cam=fps 拖尾缩短
            clean_fps = get_clean("&cam=fps")
            lab.open(f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1&cam=fps{fq(primary)}")
            img_fps, info_fps = _seek_and_grab(page, 0.98, layers=["fire"])
            fps_stats = _fire_bbox_stats(img_fps, clean_fps)
            fps_basis = (info_fps.get("head") or {}).get("basis") or {}
            fps_ok = (
                bool(fps_basis.get("headOn"))
                and float(fps_basis.get("motionScale", 1.0)) < 0.25
                and fps_stats["count"] >= 20
                and fps_stats["w"] < side_w * 0.85
            )

            d11_meta["flight"] = {
                "trail": {"firePx": f_stats["count"], "cx": f_stats["cx"], "headX": head_sp[0], "sideW": side_w},
                "fps": {"headOn": fps_basis.get("headOn"), "motionScale": fps_basis.get("motionScale"), "fpsW": fps_stats["w"], "sideW": side_w},
                "exitCut": exit_cut,
                "handoff": handoff_res,
                "relayLate": {"relayPx": relay_px_late, "nearWorldPx": near_world_px, "samples": len(relay_samples)},
            }
            results.append(lc.check("21-d11-trail-dir", trail_behind, method, **d11_meta["flight"]["trail"]))
            results.append(lc.check("21-d11-fps-foreshorten", fps_ok, method, **d11_meta["flight"]["fps"]))
            results.append(lc.check("21-d11-exit-cut", bool(exit_cut.get("ok")), method, exitCut=exit_cut))
            results.append(lc.check("21-d11-handoff-cont", bool(handoff_res.get("ok")), method, handoff=handoff_res))
            results.append(lc.check("21-d11-relay-world", relay_world_ok, method, **d11_meta["flight"]["relayLate"]))
        guarded("21-d11-flight", flight_checks)

    # =========================================================================
    # 3) blast: 交接无空帧 & 主轴差 ≤ 20°、0.05–0.3 s 单调外扩、贴地翻卷参考读数、HDR > 4 ≤ 2%
    # =========================================================================
    if on("blast"):
        def blast_checks():
            clean = get_clean()
            lab.open(f"fx=D11&tier=high&seed=7&paused=1&hud=0&once=1{fq(primary)}")
            # 找到精确 hitStep
            page.evaluate("__lab.seek(0)")
            hit_step = -1
            for s in range(1, 100):
                page.evaluate("async () => await __vfx.step(1)")
                hits = page.evaluate("() => __vfx.demo().inspect().hits")
                if hits:
                    hit_step = s
                    break
            t_prev = (hit_step - 1) / 60.0
            t_hit = hit_step / 60.0
            t_next = (hit_step + 1) / 60.0

            img_prev, _ = _seek_and_grab(page, t_prev, layers=["fire"])
            cl_prev, _ = _seek_and_grab(page, t_prev, layers=[], step_from_cur=True)
            img_hit, _ = _seek_and_grab(page, t_hit, layers=["fire"], step_from_cur=True)
            cl_hit, _ = _seek_and_grab(page, t_hit, layers=[], step_from_cur=True)
            img_next, _ = _seek_and_grab(page, t_next, layers=["fire"], step_from_cur=True)
            cl_next, _ = _seek_and_grab(page, t_next, layers=[], step_from_cur=True)
            sp_prev = _fire_bbox_stats(img_prev, cl_prev)
            sp_hit = _fire_bbox_stats(img_hit, cl_hit)
            sp_next = _fire_bbox_stats(img_next, cl_next)
            ax_prev = common.flame_axis(img_prev, cl_prev)
            ax_hit = common.flame_axis(img_hit, cl_hit)
            axis_diff = (
                _angle_diff_deg(ax_prev["axisTiltDeg"], ax_hit["axisTiltDeg"])
                if (ax_prev.get("ok") and ax_hit.get("ok")) else 999.0
            )
            no_empty = (
                sp_prev["count"] >= 30
                and sp_hit["count"] >= int(sp_prev["count"] * 0.9)
                and sp_next["count"] >= int(sp_prev["count"] * 0.9)
            )
            seam_ok = no_empty and axis_diff <= 20.0

            # 膨胀冲击 0.05 -> 0.14 -> 0.26 s 火环半径单调外扩（用当帧 layers=[] 去震屏底图）
            radii = []
            for dt_exp in (0.05, 0.14, 0.26):
                im_e, _ = _seek_and_grab(page, t_hit + dt_exp, layers=["fire"], step_from_cur=True)
                cl_e, _ = _seek_and_grab(page, t_hit + dt_exp, layers=[], step_from_cur=True)
                radii.append(_fire_bbox_stats(im_e, cl_e)["radius"])
            expand_ok = radii[0] > 5.0 and radii[1] > radii[0] and radii[2] > radii[1]

            # 贴地翻卷参考读数（0.45 s 下部横向宽度 vs 1.15 s 上部蘑菇宽）
            im_roll, info_roll = _seek_and_grab(page, t_hit + 0.45, layers=["fire"], step_from_cur=True)
            im_rise, _ = _seek_and_grab(page, t_hit + 1.15, layers=["smoke", "fire"], step_from_cur=True)
            base_y = ((info_roll.get("blast") or {}).get("screenBasePos") or [480, 420])[1]
            w_r, h_r, m_roll = common.fire_mask(im_roll, clean)
            low_xs = [i % w_r for i, v in enumerate(m_roll) if v and (i // w_r) >= base_y - 90]
            hi_xs = [i % w_r for i, v in enumerate(m_roll) if v and (i // w_r) < base_y - 90]
            ground_w = (max(low_xs) - min(low_xs) + 1) if low_xs else 0
            upper_w = (max(hi_xs) - min(hi_xs) + 1) if hi_xs else 0
            rise_stats = _fire_bbox_stats(im_rise, clean, thr=0.06)

            # HDR > 4 屏占 ≤ 2%（以极端饱和白像素 >= 248 作为屏占上界近似检查 + 正常渲染帧）
            page.evaluate("(l) => __vfx.demo().setLayers(l)", None)
            hdr_peaks = []
            for dt_h in (-0.08, 0.0, 0.05, 0.12, 0.25):
                im_h, _ = _seek_and_grab(page, t_hit + dt_h)
                hdr_peaks.append(round(_bright_over_frac(im_h, 248), 4))
            hdr_ok = max(hdr_peaks) <= D11_HDR_OVER4_MAX_PCT

            d11_meta["blast"] = {
                "hitStep": hit_step,
                "firePx": [sp_prev["count"], sp_hit["count"], sp_next["count"]],
                "axisDiffDeg": round(axis_diff, 3),
                "expandRadiiPx": radii,
                "groundRollRef": {"groundBandW": ground_w, "upperBandW": upper_w, "riseH": rise_stats["h"]},
                "hdrOver4Pct": hdr_peaks,
            }
            results.append(lc.check("21-d11-handoff-seam", seam_ok, method,
                                    firePx=d11_meta["blast"]["firePx"], axisDiffDeg=round(axis_diff, 3),
                                    prevAxis=ax_prev, hitAxis=ax_hit))
            results.append(lc.check("21-d11-blast-expand", expand_ok, method, radiiPx=radii))
            results.append(lc.check("21-d11-hdr-cap", hdr_ok, method, peaksPct=hdr_peaks, limitPct=D11_HDR_OVER4_MAX_PCT))
        guarded("21-d11-blast", blast_checks)

    # =========================================================================
    # 4) hit: 命中帧亮度连续性（三档 × 中/近 + 正午近景 × 双 seed）
    # =========================================================================
    if on("hit"):
        hit_cases = []
        for tier in ("high", "med", "low"):
            for seed in (1, 7):
                hit_cases.append((tier, "", seed, f"{tier}-mid-s{seed}"))
                hit_cases.append((tier, "&cam=close", seed, f"{tier}-close-s{seed}"))
            hit_cases.append((tier, "&bg=noon&cam=close", 7, f"{tier}-noon-close-s7"))
        hit_cases.append(("high", "&bg=noon&cam=close", 1, "high-noon-close-s1"))

        hit_rows = {}
        hit_all_ok = True
        for tier, q, seed, tag in hit_cases:
            def run_hit(tier=tier, q=q, seed=seed, tag=tag):
                nonlocal hit_all_ok
                lab.open(f"fx=D11&tier={tier}&seed={seed}&paused=1&once=1&hud=0{q}{fq(primary)}")
                r = page.evaluate(JS_HIT_STEP_CONTINUITY)
                a, b = r.get("prev"), r.get("hit")
                ma = a.get("meanRGB") if a else None
                mb = b.get("meanRGB") if b else None
                ratio = (mb / ma) if (ma and mb is not None) else None
                b_ok = (b["brightPct"] >= D11_HIT_BRIGHT_MIN * a["brightPct"]) if (a and b) else False
                ok = (
                    r.get("hitStep", -1) > 0
                    and a is not None and b is not None
                    and b["step"] == r["hitStep"] and a["step"] == r["hitStep"] - 1
                    and ratio is not None and ratio >= D11_HIT_MEAN_MIN
                    and b_ok and not lab.console
                )
                hit_all_ok = hit_all_ok and ok
                hit_rows[tag] = {
                    "ok": ok, "hitStep": r.get("hitStep"),
                    "meanRatio": round(ratio, 4) if ratio is not None else None,
                    "prevBright": a.get("brightPct") if a else None,
                    "hitBright": b.get("brightPct") if b else None,
                }
            guarded(f"21-d11-hit-{tag}", run_hit)
        page.evaluate(lc.JS_DROP_CAPS, "d11-hit-")
        d11_meta["hitContinuity"] = hit_rows
        results.append(lc.check("21-d11-hit-continuity", hit_all_ok and len(hit_rows) == len(hit_cases), method,
                                cases=len(hit_rows), worstMeanRatio=min((v["meanRatio"] for v in hit_rows.values() if v["meanRatio"] is not None), default=0.0),
                                rows=hit_rows))

    # =========================================================================
    # 5) safety: 三档光敏/overdraw/预算 + 连放退路与被拒可见帧 + 闪光矩阵 + 减闪
    # =========================================================================
    budgets: dict[str, dict] = {}
    budgets_close: dict[str, dict] = {}
    overdraw_mid: dict[str, dict] = {}
    overdraw_close: dict[str, dict] = {}
    readings_mid: dict[str, dict] = {}
    readings_close: dict[str, dict] = {}
    fluid_rt_kb: dict[str, float] = {}
    fluid_info_tiers: dict[str, list] = {}
    flash_matrix: dict[str, dict] = {}

    if on("safety"):
        # 连放退路 + pass 预算不超 + 被拒一发暗画可见（防哑场）
        def rapid_budget_and_dim():
            clean = get_clean()
            tier_rows = {}
            all_ok = True
            for tier in ("high", "med", "low"):
                lab.open(f"fx=D11&tier={tier}&seed=7&paused=1&hud=0&gap=0.5{fq(primary)}")
                # 跑 3.6 s（216 步）：期间多发独立连放，必触发池满/预算满退路与闪光闸拒绝
                info = page.evaluate(JS_SEEK_SHOT, 3.6)
                reg = info["registry"]
                lim = common.FLUID_TIER_LIMITS[tier]["stepPassBudget"]
                # 验证第 2 发被拒一发在飞行中（t = 0.5 + 0.95 = 1.45 s）有真实可见暗画
                dim_px = 0
                if tier == "high":
                    im_dim, _ = _seek_and_grab(page, 1.45, layers=["fire", "core"])
                    dim_px = _fire_bbox_stats(im_dim, clean, thr=0.06)["count"]
                t_ok = (
                    reg["stepPassesPeak"] <= lim
                    and info["fallbackCount"] >= 1
                    and info["dimCount"] >= 1
                    and info["casts"] >= 6
                    and (tier != "high" or dim_px >= 25)
                    and not lab.console
                )
                all_ok = all_ok and t_ok
                tier_rows[tier] = {
                    "ok": t_ok, "stepPassesPeak": reg["stepPassesPeak"], "budget": lim,
                    "simsPeak": reg["simsPeak"], "casts": info["casts"],
                    "granted": info["grantedCount"], "dim": info["dimCount"],
                    "fallback": info["fallbackCount"], "dimVisiblePx": dim_px if tier == "high" else None,
                }
            d11_meta["rapidBudget"] = tier_rows
            results.append(lc.check("21-d11-rapid-budget", all_ok, method, tiers=tier_rows))
        guarded("21-d11-rapid-budget", rapid_budget_and_dim)

        # 三档常规光敏 + overdraw（中景 + 近景）+ 预算采集
        for tier in ("high", "med", "low"):
            def tier_safety(tier=tier):
                # 中景
                lab.open(f"fx=D11&tier={tier}&meter=full&seed=1{fq(primary)}")
                got_t1 = page.evaluate("() => __lab.director.tier")
                got_s1 = page.evaluate("() => __lab.director.seed")
                r_mid = page.evaluate(lc.JS_WAIT_SIM, D11_SIM_S)
                b_mid = page.evaluate("() => __lab.budgetJson()")
                info_mid = page.evaluate("() => __vfx.demo().inspect()")
                w_ms = page.evaluate(JS_WARMUP_FRAME) if tier == "high" else None
                budgets[tier] = b_mid
                readings_mid[tier] = r_mid
                fluid_rt_kb[tier] = float((info_mid.get("metaFluid") or {}).get("rt_kb") or 0.0)
                fluid_info_tiers[tier] = (info_mid.get("metaFluid") or {}).get("sims") or []

                # 近景
                lab.open(f"fx=D11&tier={tier}&meter=full&seed=1&cam=close{fq(primary)}")
                r_close = page.evaluate(lc.JS_WAIT_SIM, D11_SIM_S)
                b_close = page.evaluate("() => __lab.budgetJson()")
                budgets_close[tier] = b_close
                readings_close[tier] = r_close

                # Overdraw（每 4 步量整轮 3.6 s，中景与近景取大）
                lab.open(f"fx=D11&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0{fq(primary)}")
                od_m = page.evaluate(lc.JS_OVERDRAW_GPU, {"every": 4, "maxStep": int(D11_CYCLE_S * 60)})
                if od_m.get("available"):
                    pk_tmp = lc.overdraw_peaks(od_m["frames"])
                    od_m["breakdown"] = page.evaluate(lc.JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk_tmp.items() if k != "scene"})
                overdraw_mid[tier] = od_m
                lab.open(f"fx=D11&tier={tier}&seed=1&meter=overdraw&paused=1&once=1&evidence=1&hud=0&cam=close{fq(primary)}")
                od_c = page.evaluate(lc.JS_OVERDRAW_GPU, {"every": 4, "maxStep": int(D11_CYCLE_S * 60)})
                if od_c.get("available"):
                    pk_tmp = lc.overdraw_peaks(od_c["frames"])
                    od_c["breakdown"] = page.evaluate(lc.JS_OVERDRAW_BREAKDOWN, {k: v["step"] for k, v in pk_tmp.items() if k != "scene"})
                overdraw_close[tier] = od_c

                pk_m = lc.overdraw_peaks(od_m["frames"]) if od_m.get("available") and od_m.get("frames") else {}
                pk_c = lc.overdraw_peaks(od_c["frames"]) if od_c.get("available") and od_c.get("frames") else {}
                od_layers = max(
                    (pk_m.get("D11-fluid-fireball") or {}).get("layers", 0),
                    (pk_c.get("D11-fluid-fireball") or {}).get("layers", 0),
                    (pk_m.get("scene") or {}).get("layers", 0),
                    (pk_c.get("scene") or {}).get("layers", 0),
                )
                peak_bright = max(r_mid["peakBrightPct"], r_close["peakBrightPct"])
                peak_flash = max(r_mid["peakFlashesPerS"], r_close["peakFlashesPerS"])
                alarms = r_mid["alarms"] + r_close["alarms"]
                safe_ok = (
                    got_t1 == tier and got_s1 == 1
                    and peak_bright <= D11_BRIGHT_LIMIT_PCT
                    and peak_flash <= lc.RED["flashes_per_s"]
                    and alarms == 0 and r_mid["meterSamples"] > 0 and r_close["meterSamples"] > 0
                    and (w_ms is None or w_ms["maxMs"] <= 50.0)
                )
                od_ok = od_m.get("available") and od_c.get("available") and od_layers <= D11_OD_LIMIT[tier]
                results.append(lc.check(f"21-d11-safety-{tier}", safe_ok, method,
                                        midBright=r_mid["peakBrightPct"], closeBright=r_close["peakBrightPct"],
                                        midFlash=r_mid["peakFlashesPerS"], closeFlash=r_close["peakFlashesPerS"],
                                        alarms=alarms, warmup=w_ms))
                results.append(lc.check(f"21-d11-overdraw-{tier}", od_ok, method,
                                        layers=od_layers, limit=D11_OD_LIMIT[tier],
                                        mid=pk_m.get("D11-fluid-fireball"), close=pk_c.get("D11-fluid-fireball")))
            guarded(f"21-d11-tier-{tier}", tier_safety)

        # 连放闪光矩阵（seed 3 / 7 / 11 × 中景/近景/正午 × gap 0.5 / 1.0，每组 ≥ 8 s，核对种子与真实命中）
        def flash_matrix_check():
            all_ok = True
            for seed in (3, 7, 11):
                for view_tag, view_q in (("mid", ""), ("close", "&cam=close"), ("noon", "&bg=noon")):
                    for gap in (0.5, 1.0):
                        tag = f"s{seed}-{view_tag}-g{gap}"
                        lab.open(f"fx=D11&tier=high&meter=full&seed={seed}&gap={gap}{view_q}{fq(primary)}")
                        got_seed = page.evaluate("() => __lab.director.seed")
                        got_tier = page.evaluate("() => __lab.director.tier")
                        r = page.evaluate(lc.JS_WAIT_SIM, D11_RAPID_SIM_S)
                        hits_n = page.evaluate("() => (__vfx.demo().inspect().hits || []).length")
                        case_ok = (
                            got_seed == seed and got_tier == "high"
                            and hits_n >= 4
                            and r["peakBrightPct"] <= D11_BRIGHT_LIMIT_PCT
                            and r["peakFlashesPerS"] <= lc.RED["flashes_per_s"]
                            and r["alarms"] == 0 and r["meterSamples"] > 0 and not lab.console
                        )
                        all_ok = all_ok and case_ok
                        flash_matrix[tag] = {
                            "seed": got_seed, "tier": got_tier, "hits": hits_n, "ok": case_ok,
                            "peakBrightPct": r["peakBrightPct"], "peakFlashesPerS": r["peakFlashesPerS"], "alarms": r["alarms"],
                        }
            d11_meta["flashMatrix"] = flash_matrix
            results.append(lc.check("21-d11-flash-matrix", all_ok, method, cases=len(flash_matrix),
                                    worstBright=max(v["peakBrightPct"] for v in flash_matrix.values()),
                                    worstFlashes=max(v["peakFlashesPerS"] for v in flash_matrix.values()),
                                    matrix=flash_matrix))
        guarded("21-d11-flash-matrix", flash_matrix_check)

        # 减闪模式（reduced=flash：≤ 1 次/秒且仍可见）
        def reduced_flash_check():
            lab.open(f"fx=D11&tier=high&meter=full&seed=7&gap=0.5&reduced=flash{fq(primary)}")
            r = page.evaluate(lc.JS_WAIT_SIM, D11_RAPID_SIM_S)
            hits_n = page.evaluate("() => (__vfx.demo().inspect().hits || []).length")
            ok = hits_n >= 4 and r["peakFlashesPerS"] <= 1.0 and r["alarms"] == 0 and not lab.console
            results.append(lc.check("21-d11-reduced-flash", ok, method, hits=hits_n,
                                    peakFlashesPerS=r["peakFlashesPerS"], peakBrightPct=r["peakBrightPct"]))
        guarded("21-d11-reduced-flash", reduced_flash_check)

    # =========================================================================
    # 6) det: 确定性（seek_twice / seek_after_realtime / reload / loadAtT）+ 6 帧 WebGPU 金标
    # =========================================================================
    if on("det"):
        def det_check():
            lab.open(D11_QS + fq(primary))
            st_twice = common.seek_twice_hash(page, 1.3833, "d11-twice")
            st_rt = common.seek_after_realtime_hash(page, 1.3833, 2000, "d11-rt")
            a = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D11_GOLDEN_TIMES), "prefix": "d11-"})
            b = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D11_GOLDEN_TIMES), "prefix": "d11-"})
            lab.open(D11_QS + fq(primary) + "&r=2")
            c = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D11_GOLDEN_TIMES), "prefix": "d11-"})
            lab.open(D11_QS + f"&t={D11_GOLDEN_TIMES[2]}" + fq(primary))
            d = lab.capture("d11-load")
            ha, hb, hc = [x["hash"] for x in a], [x["hash"] for x in b], [x["hash"] for x in c]
            ok = st_twice["ok"] and st_rt["ok"] and ha == hb == hc and d["hash"] == ha[2] and len(set(ha)) == len(ha) and not lab.console
            results.append(lc.check("21-d11-determinism", ok, method, backend=a[0]["backend"],
                                    seekTwice=st_twice, seekAfterRt=st_rt,
                                    seekA=ha, seekB=hb, reload=hc, loadAtT=d["hash"], console=list(lab.console)))
            out["d11_frames"] = {str(x["t"]): [x["hash"], x["brightPct"]] for x in a}
            if a[0]["backend"] == "WebGPU":
                got = {str(x["t"]): (x["hash"], float(x["brightPct"])) for x in a}
                good = (bool(D11_GOLDEN) and all(k in got and got[k][0] == v[0] and abs(got[k][1] - v[1]) < 5e-5 for k, v in D11_GOLDEN.items())
                        and len(D11_GOLDEN) == len(D11_GOLDEN_TIMES))
                results.append(lc.check("21-d11-golden", good, method, backend="WebGPU",
                                        got={k: list(v) for k, v in got.items()}, golden={k: list(v) for k, v in D11_GOLDEN.items()}))
            else:
                results.append(lc.check("21-d11-golden", None, method, backend=a[0]["backend"], reason="主后端不是 WebGPU，跳过 D11 金标对照"))
        guarded("21-d11-determinism", det_check)
        guarded("21-d11-drop-caps", lambda: page.evaluate(lc.JS_DROP_CAPS, "d11-"))

    # =========================================================================
    # 7) parity: WebGPU vs WebGL2 双后端对照（严格 6/255 与 1 pp）
    # =========================================================================
    if on("parity"):
        if "webgpu" in have and "webgl" in have:
            def parity_all():
                lab.open(D11_QS)
                gpu_caps = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D11_PARITY_TIMES), "prefix": "d11-par-gpu-"})
                lab.open(D11_QS + "&forceWebGL=1")
                gl_caps = page.evaluate(JS_STEP_CAPTURE, {"ts": list(D11_PARITY_TIMES), "prefix": "d11-par-gl-"})
                shared, other = lc._d8_shared_console(lab.console)
                for gc, _ in zip(gpu_caps, gl_caps):
                    t = gc["t"]
                    c = lab.compare(f"d11-par-gpu-{t}", f"d11-par-gl-{t}")
                    ok = "error" not in c and c["meanAbsDiff"] <= lc.RED["parity_mad"] and c["brightPctDiff"] <= lc.RED["parity_bright_pp"] and not other
                    results.append(lc.check(f"21-d11-parity-t{t}", ok, method, compare=c, console=other, shared_console=shared))
                page.evaluate(lc.JS_DROP_CAPS, "d11-par-")
            guarded("21-d11-parity", parity_all)
        else:
            results.append(lc.check("21-d11-parity", None, method, reason="需要 WebGPU 与 WebGL2 两种后端都可用"))

    # =========================================================================
    # 8) 导出 d11.budget.json（texture_kb 计入流体显存，_meta.fluid / _meta.sprite_kb 分列）
    # =========================================================================
    if budget_path and len(budgets) == 3:
        by = (
            f"python tests/browser/lab_check.py --only-d11 --d11-budget-out {budget_path}，"
            f"{time.strftime('%Y-%m-%d')}，{method}，?fx=D11&tier=high|med|low&meter=full&seed=1{fq(primary)}，"
            f"每档 {D11_SIM_S} s，中景与近景各量一遍取大者；overdraw 每 4 步量整轮 3.6 s，中景与近景取大者。"
        )
        doc = lc.d1_budget(budgets, overdraw_mid, by, "high", D11_MOBILE_NOTE)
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
            if e["id"] == "D11-fluid-fireball":
                e["texture_kb"] = int(math.ceil(e.get("texture_kb", 0) + fluid_rt_kb.get("high", 0.0)))
                e["duration_ms"] = int(D11_CYCLE_S * 1000)
                e["has_low_tier_fallback"] = True
        for t in ("high", "med", "low"):
            tr = (doc["_meta"].get("tiers") or {}).get(t) or {}
            if "D11-fluid-fireball" in tr:
                tr["D11-fluid-fireball"]["texture_kb"] = int(math.ceil(sprite_kb[t] + fluid_rt_kb.get(t, 0.0)))
        doc["_meta"]["fluid"] = {
            "rt_kb": fluid_rt_kb,
            "caps_85_kb": caps_85,
            "caps_90_kb": caps_90,
            "total_ratio": total_ratio,
            "sims": fluid_info_tiers,
            "wall_s": round(time.perf_counter() - t0_wall, 2),
        }
        doc["_meta"]["sprite_kb"] = sprite_kb
        doc["_meta"]["d11"] = {
            "readings": {"mid": readings_mid, "close": readings_close},
            "bright_by_cam": bright_table,
            "bright_limit_pct": D11_BRIGHT_LIMIT_PCT,
            "overdraw_limit_with_margin": D11_OD_LIMIT,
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
            "meta": d11_meta,
        }
        vram_ok = all(
            (fluid_rt_kb.get(t, 99999) + sprite_kb[t]) <= caps_85[t]
            for t in ("high", "med", "low")
        )
        results.append(lc.check("21-d11-vram-budget", vram_ok, method, rt_kb=fluid_rt_kb, sprite_kb=sprite_kb,
                                caps_85=caps_85, caps_90=caps_90, total_ratio=total_ratio))
        p = Path(budget_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        out["d11_budget_written"] = str(p)
    out["d11_wall_s"] = round(time.perf_counter() - t0_wall, 2)
