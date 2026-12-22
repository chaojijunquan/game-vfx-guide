#!/usr/bin/env python3
"""d9_shots.py —— D9「流体篝火盆 + 火把（环穿火）」验收图与短片取证工具（只写仓库外目录）。

覆盖 ART-D9 第 6 项全部取证产物：
  strips  : near_strip / mid_strip / torch_strip（真实 60 fps 步帧条）
  sheets  : contact_{dark,scene}_s{1,7}（2 seed × 暗场 + 游戏场景接触表）
  compare : sim_compare / noon_compare / tiers_compare / webgl_compare / iso_top_compare /
            orbit_8 / closeups / ref_f1 / ref_f2 / ref_campfire（并排对照页）
  clips   : high / med / low 三档 60 fps 短片（8 s 一整轮，common.clip60）
  slowmo  : 0.25x 慢放（1/240 s：两次急停 + S 形 7.0–7.15 s，正常与 ?layers=smoke,fire 各一）+
            阵风出口并排短片 + ?d9pitch=50..74 盖片过渡短片

用法：
  python -B tests/browser/d9_shots.py --out <仓外目录> --preset accept
  python -B tests/browser/d9_shots.py --out <仓外目录> --batches strips,sheets,compare
  不写 --out 就输出到 $VFX_OUT_DIR/vfx-d9，没设这个环境变量用系统临时目录；参考拼图从 $VFX_REF_DIR 读 f1.png、f2.png。
退出码：0 全部完成且无页面错误；1 有页面错误；2 环境问题或输出目录在仓库内。
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError, browser_session  # noqa: E402
from d5_shots import shoot_group  # noqa: E402
from lab_sections import common  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
LAB = "demo/vfx-lab.html"
BASE = "fx=D9&seed=1&hud=0&paused=1&tier=high"
F = lambda n: round(n / 60.0, 4)  # noqa: E731

DEFAULT_OUT = Path(os.environ.get("VFX_OUT_DIR") or tempfile.gettempdir()) / "vfx-d9"
REF_DIR = Path(os.environ.get("VFX_REF_DIR") or Path(tempfile.gettempdir()) / "vfx-ref")  # 对照用的参考拼图，没有就跳过并排图
REF_F1 = REF_DIR / "f1.png"
REF_F2 = REF_DIR / "f2.png"
REF_CAMP = Path("D:/PROJ-AIs/AI-Gemini/AI-Gemini-Base/_ref_/fx/_bench/jango-git__sparcoon-editor/campfire-sheet.png")


def _strip_groups() -> list[dict]:
    near_t = [F(30), F(96), F(132), F(156), F(192), F(234), F(297), F(318), F(348), F(372)]
    near_l = ["ignite", "steady", "ring in", "ring mid", "ring out", "recover", "gust 0d", "gust 45d", "gust 90d", "poker"]
    mid_t = [F(30), F(89), F(103), F(156), F(234), F(297), F(318), F(348), F(372), F(424), F(450), F(478)]
    mid_l = ["ignite", "sweep", "stop1", "ring mid", "recover", "gust 0d", "gust 45d", "gust 90d", "poker", "S-swing", "stop2", "end"]
    torch_t = [F(54), F(81), F(89), F(95), F(101), F(107), F(114), F(126), F(424), F(437), F(447), F(456)]
    torch_l = ["idle", "sweep", "sweep peak", "stop+0.08", "stop+0.18", "stop+0.28", "stop+0.40", "recover 2.1", "S-mid", "S-peak", "stop2+0.15", "stop2+0.30"]
    return [
        {"name": "near_strip", "qs": BASE + "&cam=close&d9=brazier", "times": near_t, "labels": near_l, "cols": 5, "cell": 0.5},
        {"name": "mid_strip", "qs": BASE, "times": mid_t, "labels": mid_l, "cols": 4, "cell": 0.5},
        {"name": "torch_strip", "qs": BASE + "&cam=close&d9=torch", "times": torch_t, "labels": torch_l, "cols": 4, "cell": 0.5},
    ]


def _sheet_groups() -> list[dict]:
    t_sheet = [0.5, 1.48, 1.72, 2.6, 3.9, 5.0, 5.8, 7.5]
    l_sheet = ["ignite", "sweep", "stop1", "ring", "steady", "gust 0d", "gust 90d", "stop2"]
    out = []
    for seed in (1, 7):
        for bg, tag in (("dark", "dark"), ("scene", "scene")):
            out.append({
                "name": f"contact_{tag}_s{seed}",
                "qs": f"fx=D9&seed={seed}&hud=0&paused=1&tier=high&bg={bg}",
                "times": t_sheet, "labels": l_sheet, "cols": 4, "cell": 0.5,
            })
    return out


def _compare_groups() -> list[dict]:
    g = [
        {"name": "_sim_norm", "qs": BASE + "&cam=close&d9=brazier", "times": [2.6, 5.0], "single": True},
        {"name": "_sim_dbg", "qs": BASE + "&cam=close&d9=brazier&view=sim", "times": [2.6, 5.0], "single": True},
        {"name": "_sim_tnorm", "qs": BASE + "&cam=close&d9=torch", "times": [1.72], "single": True},
        {"name": "_sim_tdbg", "qs": BASE + "&cam=close&d9=torch&view=sim", "times": [1.72], "single": True},
    ]
    for bg, btag in (("", "dark"), ("&bg=noon", "noon")):
        for cam, ctag in (("", "mid"), ("&cam=close&d9=brazier", "close")):
            g.append({"name": f"_noon_{btag}_{ctag}", "qs": BASE + bg + cam, "times": [1.6, 2.6, 5.0], "single": True})
    for tier in ("high", "med", "low"):
        g.append({"name": f"_tier_{tier}", "qs": f"fx=D9&seed=1&hud=0&paused=1&tier={tier}", "times": [1.6, 1.72, 2.6, 5.0], "single": True})
    for be, btag in (("", "webgpu"), ("&forceWebGL=1", "webgl")):
        g.append({"name": f"_be_{btag}", "qs": BASE + be, "times": [1.6, 2.6, 5.0, 7.3], "single": True})
    g += [
        {"name": "_view_iso", "qs": BASE + "&cam=iso&d9=brazier", "times": [1.6, 2.6, 5.0], "single": True},
        {"name": "_view_top", "qs": BASE + "&cam=top&d9=brazier", "times": [1.6, 3.9, 5.0], "single": True},
        {"name": "_edge_gust", "qs": BASE + "&cam=close&d9=brazier", "times": [5.0], "crop": [360, 40, 460, 360], "zoom": 2, "single": True},
        {"name": "_edge_rim", "qs": BASE + "&cam=close&d9=brazier", "times": [1.6, 2.6], "crop": [260, 180, 440, 320], "zoom": 2, "single": True},
        {"name": "_edge_torch", "qs": BASE + "&cam=close&d9=torch", "times": [1.48, 1.72], "crop": [160, 100, 640, 360], "zoom": 2, "single": True},
        {"name": "_ref_f1_src", "qs": BASE + "&cam=close&d9=torch", "times": [1.48, 1.72, 2.10], "single": True},
        {"name": "_ref_f2_src", "qs": BASE + "&cam=close&d9=brazier", "times": [1.6, 2.6, 5.0], "single": True},
    ]
    return g


def _grid(out: Path, name: str, rows: list[tuple[str, list[Path]]], cell: float = 0.5) -> None:
    ims = [[Image.open(p) for p in ps] for _, ps in rows if ps]
    if not ims:
        return
    w, h = ims[0][0].size
    cw, ch = int(w * cell), int(h * cell)
    lab = 156
    cols = max(len(r) for r in ims)
    sheet = Image.new("RGB", (lab + cw * cols, (ch + 20) * len(rows)), (16, 16, 20))
    dr = ImageDraw.Draw(sheet)
    for r, ((title, ps), row) in enumerate(zip(rows, ims)):
        y = r * (ch + 20)
        dr.text((6, y + ch // 2), title, fill=(230, 230, 230))
        for c, (p, im) in enumerate(zip(ps, row)):
            sheet.paste(im.resize((cw, ch), Image.Resampling.LANCZOS), (lab + c * cw, y))
            dr.text((lab + c * cw + 6, y + ch + 3), p.stem.split("_t")[-1] + " s", fill=(200, 200, 200))
    sheet.save(out / f"{name}.png")


def _compose_compare(out: Path) -> None:
    pick = lambda pre: sorted(out.glob(f"{pre}_t*.png"))  # noqa: E731
    _grid(out, "sim_compare", [
        ("normal (brazier)", pick("_sim_norm")),
        ("view=sim (brazier)", pick("_sim_dbg")),
        ("normal (torch)", pick("_sim_tnorm")),
        ("view=sim (torch)", pick("_sim_tdbg")),
    ])
    _grid(out, "noon_compare", [(t, pick(f"_noon_{t}")) for t in ("dark_mid", "noon_mid", "dark_close", "noon_close")])
    _grid(out, "tiers_compare", [(t, pick(f"_tier_{t}")) for t in ("high", "med", "low")])
    _grid(out, "webgl_compare", [("WebGPU", pick("_be_webgpu")), ("WebGL2", pick("_be_webgl"))])
    _grid(out, "iso_top_compare", [("cam=iso", pick("_view_iso")), ("cam=top", pick("_view_top"))])
    _grid(out, "closeups", [
        ("gust exit x2", pick("_edge_gust")),
        ("rim & ring x2", pick("_edge_rim")),
        ("torch stop x2", pick("_edge_torch")),
    ], cell=0.45)
    f1_ours = pick("_ref_f1_src")
    f2_ours = pick("_ref_f2_src")
    if f1_ours and REF_F1.exists():
        common.ref_side_by_side(f1_ours, REF_F1, out / "ref_f1_side_by_side.png", height=360, labels=["sweep 1.48", "stop 1.72", "recover 2.10", "orig f1"])
    if f2_ours and REF_F2.exists():
        common.ref_side_by_side(f2_ours, REF_F2, out / "ref_f2_side_by_side.png", height=360, labels=["steady 1.6", "ring 2.6", "gust 5.0", "orig f2"])
    if f2_ours and REF_CAMP.exists():
        common.ref_side_by_side(f2_ours[:2], REF_CAMP, out / "ref_campfire_side_by_side.png", height=360, labels=["steady 1.6", "ring 2.6", "campfire-sheet"])
    for p in out.glob("_*.png"):
        p.unlink()


def _shoot_orbit(browser, base: str, out: Path) -> dict:
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
    errors: list[str] = []
    try:
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"pageerror: {str(e)[:200]}"))
        page.goto(f"{base}/{LAB}?{BASE}&d9=brazier&orbit=1", wait_until="load")
        page.wait_for_function("() => window.__lab && window.__lab.ready", timeout=90000)
        page.wait_for_timeout(300)
        frames = []
        for idx in range(8):
            t = round(2.6 + idx * 1.5, 4)
            page.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t)
            im = Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")
            frames.append((idx * 45, im))
        cw, ch = frames[0][1].size
        cw2, ch2 = cw // 2, ch // 2
        sheet = Image.new("RGB", (cw2 * 4, (ch2 + 22) * 2), (16, 16, 20))
        dr = ImageDraw.Draw(sheet)
        for k, (deg, im) in enumerate(frames):
            r, c = divmod(k, 4)
            sheet.paste(im.resize((cw2, ch2), Image.Resampling.LANCZOS), (c * cw2, r * (ch2 + 22)))
            dr.text((c * cw2 + 6, r * (ch2 + 22) + ch2 + 4), f"orbit {deg} deg", fill=(230, 230, 230))
        sheet.save(out / "orbit_8.png")
    finally:
        ctx.close()
    return {"name": "orbit_8", "errors": errors}


def _open_page(ctx, base: str, qs: str):
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {str(e)[:200]}"))
    page.goto(f"{base}/{LAB}?{qs}", wait_until="load")
    page.wait_for_function("() => window.__lab && window.__lab.ready", timeout=90000)
    page.wait_for_timeout(300)
    return page, errors


def _preview_strip_from_dir(clip_dir: Path, prefix: str, out_png: Path, pick_n: int = 8) -> None:
    files = sorted(clip_dir.glob(f"{prefix}-*.png"))
    if not files:
        return
    step = max(1, len(files) // pick_n)
    chosen = files[::step][:pick_n]
    ims = [Image.open(p).convert("RGB") for p in chosen]
    cw, ch = ims[0].width // 2, ims[0].height // 2
    cols = min(4, len(ims))
    rows = (len(ims) + cols - 1) // cols
    sheet = Image.new("RGB", (cw * cols, (ch + 20) * rows), (16, 16, 20))
    dr = ImageDraw.Draw(sheet)
    for k, (p, im) in enumerate(zip(chosen, ims)):
        r, c = divmod(k, cols)
        sheet.paste(im.resize((cw, ch), Image.Resampling.LANCZOS), (c * cw, r * (ch + 20)))
        dr.text((c * cw + 6, r * (ch + 20) + ch + 3), p.stem, fill=(220, 220, 220))
    sheet.save(out_png)


def _k3_audit_clip(clip_dir: Path, prefix: str, clean_im: Image.Image) -> dict:
    """G6 K3 严格核验：全分辨率对比无特效基准帧，特效像素定义为 max(|ΔR|,|ΔG|,|ΔB|) > 24，
    白饱和像素为特效像素中 min(R,G,B) ≥ 243；峰值帧按最大特效像素面积（vfxPx）定位，
    校验峰后第 3 帧起白饱和像素占特效像素比例 ≤ 15%。"""
    files = sorted(clip_dir.glob(f"{prefix}-*.png"))
    if not files:
        return {"ok": False, "frames": 0}
    clean_rgb = clean_im.convert("RGB")
    vfx_px_list: list[int] = []
    white_px_list: list[int] = []
    ratios: list[float] = []
    for p in files:
        im = Image.open(p).convert("RGB")
        diff = ImageChops.difference(im, clean_rgb)
        dr, dg, db = diff.split()
        dmax = ImageChops.lighter(ImageChops.lighter(dr, dg), db)
        vfx_mask = dmax.point(lambda v: 255 if v > 24 else 0)
        fx_n = vfx_mask.histogram()[255]
        r_ch, g_ch, b_ch = im.split()
        cmin = ImageChops.darker(ImageChops.darker(r_ch, g_ch), b_ch)
        sat_mask = cmin.point(lambda v: 255 if v >= 243 else 0)
        both = ImageChops.darker(vfx_mask, sat_mask)
        sat_n = both.histogram()[255]
        vfx_px_list.append(fx_n)
        white_px_list.append(sat_n)
        ratios.append(sat_n / max(fx_n, 1))
    peak_i = max(range(len(vfx_px_list)), key=lambda i: vfx_px_list[i])
    post3 = ratios[peak_i + 3:] if peak_i + 3 < len(ratios) else [0.0]
    post3_max = max(post3) if post3 else 0.0
    overall_max = max(ratios) if ratios else 0.0
    return {
        "ok": post3_max <= 0.15,
        "method": "full-res G6 channelDiff>24 whiteMin>=243 peakByMaxVfxPx",
        "frames": len(files),
        "peakFrame": peak_i,
        "peakVfxPx": vfx_px_list[peak_i],
        "peakWhitePx": white_px_list[peak_i],
        "peakWhiteRatioPct": round(ratios[peak_i] * 100.0, 3),
        "post3MaxWhiteRatioPct": round(post3_max * 100.0, 3),
        "overallMaxWhiteRatioPct": round(overall_max * 100.0, 3),
    }


def _shoot_clips(browser, base: str, out: Path, seconds: float) -> list[dict]:
    res = []
    k3_all = {}
    for tier in ("high", "med", "low"):
        ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
        try:
            page, errors = _open_page(ctx, base, f"fx=D9&seed=1&hud=0&paused=1&tier={tier}")
            # 同步保存同视角无特效基准帧（供 K3 核验）
            page.evaluate("async () => { __vfx.demo().setLayers([]); __lab.seek(1.6); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            clean_path = out / f"clean_ref_{tier}.png"
            page.locator("#view canvas").screenshot(path=str(clean_path))
            page.evaluate("async () => { __vfx.demo().setLayers(null); __lab.seek(0); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            cdir = out / f"clip60_{tier}"
            info = common.clip60(page, cdir, 0.0, seconds, prefix=f"d9_{tier}", fps=60)
            _preview_strip_from_dir(cdir, f"d9_{tier}", out / f"clip60_{tier}_preview.png", 8)
            k3 = _k3_audit_clip(cdir, f"d9_{tier}", Image.open(clean_path))
            k3_all[tier] = k3
            res.append({"name": f"clip60_{tier}", "errors": errors, "k3": k3, **info})
        finally:
            ctx.close()
    (out / "k3_summary.json").write_text(json.dumps(k3_all, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    return res


def _shoot_slowmo(browser, base: str, out: Path) -> list[dict]:
    res = []
    specs = [
        ("slowmo_stop1_full", BASE + "&cam=close&d9=torch", 1.50, 0.35, 240),
        ("slowmo_stop1_fluid", BASE + "&cam=close&d9=torch&layers=smoke,fire", 1.50, 0.35, 240),
        ("slowmo_swing_full", BASE + "&cam=close&d9=torch", 7.00, 0.15, 240),
        ("slowmo_swing_fluid", BASE + "&cam=close&d9=torch&layers=smoke,fire", 7.00, 0.15, 240),
        ("slowmo_stop2_full", BASE + "&cam=close&d9=torch", 7.30, 0.30, 240),
        ("slowmo_stop2_fluid", BASE + "&cam=close&d9=torch&layers=smoke,fire", 7.30, 0.30, 240),
    ]
    for name, qs, t0, dur, fps in specs:
        ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
        try:
            page, errors = _open_page(ctx, base, qs)
            cdir = out / name
            info = common.clip60(page, cdir, t0, dur, prefix=name, fps=fps)
            _preview_strip_from_dir(cdir, name, out / f"{name}_preview.png", 8)
            res.append({"name": name, "errors": errors, **info})
        finally:
            ctx.close()
    # 阵风出口并排短片（正常 vs ?layers=smoke,fire）
    cdir = out / "gust_exit_side_by_side"
    cdir.mkdir(parents=True, exist_ok=True)
    ctx_a = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
    ctx_b = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
    try:
        pa, ea = _open_page(ctx_a, base, BASE + "&cam=close&d9=brazier")
        pb, eb = _open_page(ctx_b, base, BASE + "&cam=close&d9=brazier&layers=smoke,fire")
        n = 36
        for k in range(n):
            t = 4.70 + k / 60.0
            for p in (pa, pb):
                p.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t)
            ia = Image.open(io.BytesIO(pa.locator("#view canvas").screenshot())).convert("RGB").crop((320, 20, 860, 420))
            ib = Image.open(io.BytesIO(pb.locator("#view canvas").screenshot())).convert("RGB").crop((320, 20, 860, 420))
            comb = Image.new("RGB", (ia.width * 2 + 8, ia.height), (12, 12, 16))
            comb.paste(ia, (0, 0))
            comb.paste(ib, (ia.width + 8, 0))
            comb.save(cdir / f"gust_exit-{k:04d}.png")
        _preview_strip_from_dir(cdir, "gust_exit", out / "gust_exit_sbs_preview.png", 6)
        res.append({"name": "gust_exit_side_by_side", "errors": ea + eb, "frames": n})
    finally:
        ctx_a.close()
        ctx_b.close()
    # ?d9pitch=50..74 盖片过渡短片
    pdir = out / "pitch_transition"
    pdir.mkdir(parents=True, exist_ok=True)
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
    try:
        page, errors = _open_page(ctx, base, BASE + "&d9=brazier&d9pitch=60")
        pitches = [50, 54, 57, 60, 63, 66, 70, 74]
        for k, deg in enumerate(pitches):
            page.evaluate("async (d) => { __vfx.demo().inspect().setPitch(d); __lab.seek(3.9); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", deg)
            page.locator("#view canvas").screenshot(path=str(pdir / f"pitch-{k:04d}_{deg}deg.png"))
        _preview_strip_from_dir(pdir, "pitch", out / "pitch_transition_preview.png", 8)
        res.append({"name": "pitch_transition", "errors": errors, "frames": len(pitches)})
    finally:
        ctx.close()
    return res


def main() -> int:
    ap = argparse.ArgumentParser(description="D9 验收图与短片取证工具（只写仓外目录）")
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--preset", choices=["accept"])
    ap.add_argument("--batches", default="strips,sheets,compare")
    ap.add_argument("--clip-seconds", type=float, default=8.0)
    ap.add_argument("--channel", default="chrome")
    a = ap.parse_args()
    out = Path(a.out).resolve()
    try:
        out.relative_to(ROOT)
        print("输出目录不能在仓库里")
        return 2
    except ValueError:
        pass
    out.mkdir(parents=True, exist_ok=True)
    batches = ["strips", "sheets", "compare", "clips", "slowmo"] if a.preset == "accept" else [b.strip() for b in a.batches.split(",") if b.strip()]
    res: list[dict] = []
    try:
        with browser_session(a.channel) as (browser, base, _info):
            groups: list[dict] = []
            if "strips" in batches:
                groups += _strip_groups()
            if "sheets" in batches:
                groups += _sheet_groups()
            if "compare" in batches:
                groups += _compare_groups()
            if groups:
                ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
                try:
                    page = ctx.new_page()
                    for g in groups:
                        res.append(shoot_group(page, base, out, g))
                finally:
                    ctx.close()
            if "compare" in batches or "compose" in batches:
                _compose_compare(out)
                res.append(_shoot_orbit(browser, base, out))
            if "clips" in batches:
                res += _shoot_clips(browser, base, out, a.clip_seconds)
            if "slowmo" in batches:
                res += _shoot_slowmo(browser, base, out)
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False))
        return 2
    summary = [{"name": r["name"], "errors": r.get("errors", [])} for r in res]
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 1 if any(r.get("errors") for r in res) else 0


if __name__ == "__main__":
    sys.exit(main())
