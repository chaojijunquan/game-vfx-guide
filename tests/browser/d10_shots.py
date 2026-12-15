#!/usr/bin/env python3
"""d10_shots.py —— D10「溪流冲刷石块（程序化河槽 + 水面）」验收图与短片取证工具（只写仓库外目录）。

覆盖 ART-D10 第 6 项全部取证产物：
  strips  : mid_strip / near_strip（真实 60 fps 步帧条：稳流、木棍涉水、落石溅水、环波散开、湿痕变干）
  sheets  : contact_{dark,scene}_s{1,7}（2 seed × 暗场 + 游戏场景接触表，G6 §2.2 下限）
  compare : sim_compare（?view=sim 对照）/ nowater_compare（?d10=nowater 关水看河床）/
            noon_compare（正午对照）/ tiers_compare（三档对照）/ webgl_compare（WebGL2 对照）/
            iso_top_compare（cam=iso & top）/ refract_compare（折射开/关对照）/
            closeups（岸边、石头根部、河槽接地处特写）/ ref_caustics_side_by_side（焦散与 tslfx 并排）
  clips   : high / med / low 三档 60 fps 短片（8 s / 480 帧）+ clean_ref_{high,med,low}.png + G6 全分辨率 k3_summary.json

用法：
  python -B tests/browser/d10_shots.py --out <仓外目录> --preset accept
  python -B tests/browser/d10_shots.py --out <仓外目录> --batches strips,sheets,compare
退出码：0 全部完成且无页面错误；1 有页面错误；2 环境问题或输出目录在仓库内。
"""
from __future__ import annotations

import argparse
import io
import json
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError, browser_session  # noqa: E402
from lab_sections import common  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
LAB = "demo/vfx-lab.html"
BASE = "fx=D10&seed=1&hud=0&paused=1&meter=off&tier=high"
F = lambda n: round(n / 60.0, 4)  # noqa: E731

REF_TSLFX = Path("D:/PROJ-AIs/AI-Gemini/AI-Gemini-Base/_ref_/fx/_bench/verekia__tslfx/tslfx_water_sheet.jpg")


def _strip_groups() -> list[dict]:
    mid_t = [F(30), F(90), F(138), F(168), F(210), F(300), F(315), F(324), F(336), F(354), F(396), F(456)]
    mid_l = ["0.5 steady", "1.5 stick in", "2.3 wade", "2.8 V-wake", "3.5 wake", "5.0 fall",
             "5.25 splash", "5.40 ring1", "5.60 ring2", "5.90 wet", "6.60 dry1", "7.60 dry2"]
    near_t = [F(48), F(150), F(168), F(315), F(324), F(336), F(354), F(420)]
    near_l = ["0.8 steady", "2.5 stick", "2.8 V-wake", "5.25 splash", "5.40 ring1", "5.60 ring2", "5.90 wet", "7.00 dry"]
    return [
        {"name": "mid_strip", "qs": BASE, "times": mid_t, "labels": mid_l, "cols": 4, "cell": 0.5},
        {"name": "near_strip", "qs": BASE + "&cam=close", "times": near_t, "labels": near_l, "cols": 4, "cell": 0.5},
    ]


def _sheet_groups() -> list[dict]:
    t_sheet = [0.5, 1.8, 2.8, 3.5, 5.25, 5.45, 5.75, 6.8]
    l_sheet = ["steady", "stick in", "V-wake", "wade out", "splash", "ring1", "ring2", "wet dry"]
    out = []
    for seed in (1, 7):
        for bg, tag in (("dark", "dark"), ("scene", "scene")):
            out.append({
                "name": f"contact_{tag}_s{seed}",
                "qs": f"fx=D10&seed={seed}&hud=0&paused=1&meter=off&tier=high&bg={bg}",
                "times": t_sheet, "labels": l_sheet, "cols": 4, "cell": 0.5,
            })
    return out


def _compare_groups() -> list[dict]:
    g = [
        {"name": "_sim_norm", "qs": BASE, "times": [2.8, 5.45], "single": True},
        {"name": "_sim_dbg", "qs": BASE + "&view=sim", "times": [2.8, 5.45], "single": True},
        {"name": "_nowat_on", "qs": BASE + "&bg=noon", "times": [2.8, 5.5], "single": True},
        {"name": "_nowat_off", "qs": BASE + "&bg=noon&d10=nowater", "times": [2.8, 5.5], "single": True},
        {"name": "_nowat_dark", "qs": BASE + "&d10=nowater", "times": [2.8], "single": True},
        {"name": "_ref_on", "qs": BASE + "&bg=noon&layers=water,refraction,caustics", "times": [2.8, 5.45], "single": True},
        {"name": "_ref_off", "qs": BASE + "&bg=noon&layers=water,caustics", "times": [2.8, 5.45], "single": True},
        {"name": "_cau_src", "qs": BASE + "&bg=noon", "times": [2.8], "single": True},
        {"name": "_cau_zoom", "qs": BASE + "&bg=noon&cam=close&layers=caustics", "times": [1.0], "crop": [140, 295, 480, 235], "zoom": 2, "single": True},
    ]
    for bg, btag in (("", "dark"), ("&bg=noon", "noon"), ("&bg=scene", "scene")):
        g.append({"name": f"_bg_{btag}", "qs": BASE + bg, "times": [0.5, 2.8, 5.45, 6.6], "single": True})
    for tier in ("high", "med", "low"):
        g.append({"name": f"_tier_{tier}", "qs": f"fx=D10&seed=1&hud=0&paused=1&meter=off&tier={tier}", "times": [2.8, 5.45, 6.5], "single": True})
    for be, btag in (("", "webgpu"), ("&forceWebGL=1", "webgl")):
        g.append({"name": f"_be_{btag}", "qs": BASE + be, "times": [0.5, 2.5, 5.35, 6.5], "single": True})
    g += [
        {"name": "_view_iso", "qs": BASE + "&cam=iso", "times": [2.8, 5.45], "single": True},
        {"name": "_view_top", "qs": BASE + "&cam=top", "times": [2.8, 5.45], "single": True},
        # 特写（962×542 画布坐标，统一 400×200 避免拼图拉伸）：岸边湿痕与水线、石头根部与环沫、河槽外裙接地处
        {"name": "_edge_bank", "qs": BASE + "&bg=noon", "times": [5.50], "crop": [280, 265, 400, 200], "zoom": 2, "single": True},
        {"name": "_edge_rock", "qs": BASE + "&bg=noon", "times": [2.80], "crop": [260, 195, 400, 200], "zoom": 2, "single": True},
        {"name": "_edge_apron", "qs": BASE + "&bg=scene", "times": [2.80], "crop": [20, 260, 400, 200], "zoom": 2, "single": True},
    ]
    return g


def _grid(out: Path, name: str, rows: list[tuple[str, list[Path]]], cell: float = 0.5) -> None:
    ims = [[Image.open(p) for p in ps] for _, ps in rows if ps]
    if not ims:
        return
    w, h = ims[0][0].size
    cw, ch = int(w * cell), int(h * cell)
    lab = 164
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
    _grid(out, "sim_compare", [("normal", pick("_sim_norm")), ("view=sim", pick("_sim_dbg"))])
    _grid(out, "nowater_compare", [
        ("noon water ON", pick("_nowat_on")),
        ("noon nowater", pick("_nowat_off")),
        ("dark nowater", pick("_nowat_dark")),
    ])
    _grid(out, "noon_compare", [(t, pick(f"_bg_{t}")) for t in ("dark", "scene", "noon")])
    _grid(out, "tiers_compare", [(t, pick(f"_tier_{t}")) for t in ("high", "med", "low")])
    _grid(out, "webgl_compare", [("WebGPU", pick("_be_webgpu")), ("WebGL2", pick("_be_webgl"))])
    _grid(out, "iso_top_compare", [("cam=iso", pick("_view_iso")), ("cam=top", pick("_view_top"))])
    _grid(out, "refract_compare", [("refraction ON", pick("_ref_on")), ("refraction OFF", pick("_ref_off"))])
    _grid(out, "closeups", [
        ("bank & wet x2", pick("_edge_bank")),
        ("rock & foam x2", pick("_edge_rock")),
        ("apron ground x2", pick("_edge_apron")),
    ], cell=0.45)
    cau = pick("_cau_src") + pick("_cau_zoom")
    if cau and REF_TSLFX.exists():
        common.ref_side_by_side(cau, REF_TSLFX, out / "ref_caustics_side_by_side.png", height=360,
                                labels=["D10 noon 2.8 s", "D10 clear-water caustics x2", "tslfx caustics ref"])
    for p in out.glob("_*.png"):
        p.unlink()


def _shoot_group_fast(page, base: str, out: Path, g: dict) -> dict:
    """按时间单调顺序步进拍帧条/对照帧（与 d5_shots.shoot_group 输出逐位等价，免重复从 0 重放）。"""
    errors: list[str] = []
    on_err = lambda e: errors.append(f"pageerror: {str(e)[:200]}")  # noqa: E731
    on_con = lambda m: m.type in ("error", "warning") and errors.append(f"{m.type}: {m.text[:200]}")  # noqa: E731
    page.on("pageerror", on_err)
    page.on("console", on_con)
    try:
        page.goto(f"{base}/{LAB}?{g['qs']}", wait_until="load")
        page.wait_for_function("() => (window.__lab && window.__lab.ready) || /初始化失败/.test(document.getElementById('status')?.textContent || '')", timeout=90000)
        page.wait_for_timeout(300)
        status = page.evaluate("() => document.getElementById('status').textContent")
        if "初始化失败" in status:
            return {"name": g["name"], "errors": errors + [status[:600]], "demo": None}
        frames: list[tuple[float, Image.Image]] = []
        first = True
        for t in g["times"]:
            if first:
                page.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t)
                first = False
            else:
                page.evaluate("""async (t) => {
                    const dn = Math.round((t - __lab.director.time) * 60);
                    if (dn < 0) __lab.seek(t);
                    else if (dn > 0) await __vfx.step(dn);
                    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                }""", t)
            im = Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")
            if g.get("crop"):
                x, y, w, h = g["crop"]
                z = g.get("zoom", 2)
                im = im.crop((x, y, x + w, y + h)).resize((w * z, h * z), Image.Resampling.NEAREST if g.get("nearest") else Image.Resampling.LANCZOS)
            if g.get("single"):
                im.save(out / f"{g['name']}_t{t:.2f}.png")
            frames.append((t, im))
        demo = page.evaluate("() => (window.__vfx && __vfx.demo) ? __vfx.demo() : null")
        if len(frames) > 1 or not g.get("single"):
            cw, ch = frames[0][1].size
            scale = g.get("cell", 1.0)
            cw2, ch2 = int(cw * scale), int(ch * scale)
            cols = g.get("cols", len(frames))
            rows = (len(frames) + cols - 1) // cols
            sheet = Image.new("RGB", (cw2 * cols, (ch2 + 22) * rows), (16, 16, 20))
            dr = ImageDraw.Draw(sheet)
            for k, (t, im) in enumerate(frames):
                r, c = divmod(k, cols)
                sheet.paste(im.resize((cw2, ch2), Image.Resampling.LANCZOS) if scale != 1 else im, (c * cw2, r * (ch2 + 22)))
                label = g.get("labels", [None] * len(frames))[k] if g.get("labels") else None
                dr.text((c * cw2 + 6, r * (ch2 + 22) + ch2 + 4), f"t = {t:.3f} s" + (f"  {label}" if label else ""), fill=(230, 230, 230))
            sheet.save(out / f"{g['name']}.png")
        return {"name": g["name"], "errors": errors, "demo": demo}
    finally:
        page.remove_listener("pageerror", on_err)
        page.remove_listener("console", on_con)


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


def _record_clip60_monotonic(page, out_dir: Path, t0: float, seconds: float, prefix: str, fps: int = 60) -> dict:
    """与 common.clip60 逐位等价且同输出格式的 60 fps 顺序步进录片（每帧仅步进 1 步，避免 480 次从 0 重放）。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    n = int(round(seconds * fps))
    canvas = page.locator("#view canvas")
    page.evaluate(
        "async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }",
        t0,
    )
    for k in range(n):
        if k > 0:
            page.evaluate(
                "async () => { await __vfx.step(1); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }"
            )
        canvas.screenshot(path=str(out_dir / f"{prefix}-{k:04d}.png"))
    (out_dir / f"{prefix}.json").write_text(
        json.dumps({"t0": t0, "fps": fps, "frames": n}, ensure_ascii=False), encoding="utf-8", newline="\n"
    )
    return {"dir": str(out_dir), "frames": n, "fps": fps}


def _shoot_clips(browser, base: str, out: Path, seconds: float) -> list[dict]:
    res = []
    k3_all = {}
    for tier in ("high", "med", "low"):
        ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
        try:
            page, errs = _open_page(ctx, base, f"fx=D10&seed=1&hud=0&paused=1&meter=off&tier={tier}")
            page.evaluate("async () => { __vfx.demo().setLayers([]); __lab.seek(2.8); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            clean_path = out / f"clean_ref_{tier}.png"
            clean_png = page.locator("#view canvas").screenshot(path=str(clean_path))
            clean_im = Image.open(io.BytesIO(clean_png)).convert("RGB")
            page.evaluate("async () => { __vfx.demo().setLayers(null); __lab.seek(0); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            clip_dir = out / f"clip60_{tier}"
            r = _record_clip60_monotonic(page, clip_dir, 0.0, seconds, prefix=f"d10_{tier}", fps=60)
            _preview_strip_from_dir(clip_dir, f"d10_{tier}", out / f"clip60_{tier}_preview.png", pick_n=8)
            k3_all[tier] = _k3_audit_clip(clip_dir, f"d10_{tier}", clean_im)
            res.append({"name": f"clip60_{tier}", **r, "k3": k3_all[tier], "errors": errs})
        finally:
            ctx.close()
    (out / "k3_summary.json").write_text(json.dumps(k3_all, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return res


def main() -> int:
    ap = argparse.ArgumentParser(description="D10 流体溪流验收图与短片取证")
    ap.add_argument("--out", required=True, help="仓外输出目录（禁止落在仓库内）")
    ap.add_argument("--preset", choices=["accept", "quick"], default="accept")
    ap.add_argument("--batches", default="", help="只跑指定批次（逗号分隔：strips,sheets,compare,clips）")
    ap.add_argument("--clip-s", type=float, default=8.0, help="每档 60 fps 短片时长（秒，默认 8 s = 480 帧）")
    ap.add_argument("--channel", default="chrome")
    args = ap.parse_args()

    out = Path(args.out).resolve()
    try:
        out.relative_to(ROOT.resolve())
        print(f"[ERROR] 输出目录不得落在仓库内：{out}", file=sys.stderr)
        return 2
    except ValueError:
        pass
    out.mkdir(parents=True, exist_ok=True)

    batches = [b.strip() for b in args.batches.split(",") if b.strip()] if args.batches else (
        ["strips", "sheets", "compare", "clips"] if args.preset == "accept" else ["strips", "compare"]
    )
    report: dict = {"out": str(out), "batches": batches, "groups": [], "errors": []}
    try:
        with browser_session(args.channel) as (browser, base, info):
            report["server"] = info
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
                        r = _shoot_group_fast(page, base, out, g)
                        report["groups"].append(r)
                        report["errors"].extend(r.get("errors", []))
                finally:
                    ctx.close()
            if "compare" in batches:
                _compose_compare(out)
            if "clips" in batches:
                for r in _shoot_clips(browser, base, out, args.clip_s):
                    report["groups"].append(r)
                    report["errors"].extend(r.get("errors", []))
    except EnvError as e:
        print(f"[ENV ERROR] {e}", file=sys.stderr)
        return 2

    (out / "manifest.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"out": str(out), "batches": batches, "groups": len(report["groups"]), "errors": len(report["errors"])}, ensure_ascii=False))
    return 1 if report["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
