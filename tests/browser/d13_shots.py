#!/usr/bin/env python3
"""D13 风刃 + 尘卷验收图、60 fps 短片与 G6 K3 取证（只写仓库外目录）。"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError, browser_session  # noqa: E402
from d5_shots import shoot_group  # noqa: E402
from d9_shots import _grid, _k3_audit_clip, _open_page, _preview_strip_from_dir  # noqa: E402
from lab_sections import common  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
BASE = "fx=D13&seed=7&hud=0&paused=1&tier=high"
F = lambda n: round(n / 60.0, 4)  # noqa: E731
REF_MANEKI = Path("D:/PROJ-AIs/AI-Gemini/AI-Gemini-Base/_ref_/fx/_bench/francosae__maneki-vfx/deck-whirlwind-sheet.png")
REF_TORNADO = Path("D:/PROJ-AIs/AI-Gemini/AI-Gemini-Base/_ref_/fx/_bench/mrdoob__three.js/three_webgpu_tsl_vfx_tornado.html_sheet.jpg")


def _strip_groups() -> list[dict]:
    return [
        {"name": "blade_strip", "qs": BASE + "&cam=close", "times": [0, 0.2, 0.25, 0.35, 0.55, 0.8, 0.85, 0.9, 1.1, 1.5, 2.2, 2.6],
         "labels": ["windup", "draw", "release", "flight", "flight", "prehit", "hit", "cut", "wake", "leaves", "settle", "clean"], "cols": 4, "cell": 0.5},
        {"name": "devil_strip", "qs": BASE, "times": [3, 3.3, 3.8, 4.2, 4.8, 5.6, 5.9, 6.2, 6.5, 6.6, 6.9, 7],
         "labels": ["spinup", "skirt", "column", "funnel", "mature", "spiral", "rope", "sway", "drop", "break", "scar", "clean"], "cols": 4, "cell": 0.5},
        {"name": "ground_strip", "qs": BASE + "&cam=close", "times": [0.6, 1.0, 1.8, 3.4, 4.2, 5.8, 6.6, 7],
         "labels": ["wake", "cut", "dust", "skirt", "contact", "scar", "fade", "clean"], "cols": 4, "cell": 0.5},
    ]


def _sheet_groups() -> list[dict]:
    times = [0.25, 0.6, 0.9, 1.8, 3.4, 4.2, 6.0, 7.0]
    labels = ["release", "flight", "hit", "wake", "skirt", "funnel", "rope", "clean"]
    return [{"name": f"contact_{bg}_s{seed}", "qs": f"fx=D13&seed={seed}&hud=0&paused=1&tier=high&bg={bg}",
             "times": times, "labels": labels, "cols": 4, "cell": 0.5} for seed in (3, 7) for bg in ("dark", "scene")]


def _compare_groups() -> list[dict]:
    g = []
    for tier in ("high", "med", "low"):
        g.append({"name": f"_tier_{tier}", "qs": f"fx=D13&seed=7&hud=0&paused=1&tier={tier}", "times": [0.6, 0.9, 4.2, 6.0], "single": True})
    for bg, tag in (("", "dark"), ("&bg=noon", "noon")):
        g.append({"name": f"_noon_{tag}", "qs": BASE + bg, "times": [0.6, 0.9, 4.2, 6.0], "single": True})
    for be, tag in (("", "webgpu"), ("&forceWebGL=1", "webgl")):
        g.append({"name": f"_be_{tag}", "qs": BASE + be, "times": [0.6, 0.9, 4.2, 6.0], "single": True})
    for cam, tag in (("iso", "iso"), ("top", "top")):
        g.append({"name": f"_cam_{tag}", "qs": BASE + f"&cam={cam}", "times": [0.6, 0.9, 4.2, 6.0], "single": True})
    g += [
        {"name": "_sim_norm", "qs": BASE, "times": [0.9, 4.2], "single": True},
        {"name": "_sim_dbg", "qs": BASE + "&view=sim", "times": [0.9, 4.2], "single": True},
        {"name": "_ground_wake", "qs": BASE + "&cam=close", "times": [0.6, 0.9, 1.8, 2.6], "crop": [160, 300, 640, 220], "zoom": 2, "single": True},
        {"name": "_ground_devil", "qs": BASE, "times": [3.4, 4.2, 6.0, 7.0], "crop": [100, 250, 620, 270], "zoom": 2, "single": True},
        {"name": "_ref_maneki_src", "qs": BASE, "times": [3.4, 4.2, 5.6], "single": True},
        {"name": "_ref_tornado_src", "qs": BASE, "times": [3.8, 4.8, 6.0], "single": True},
    ]
    return g


def _compose_compare(out: Path) -> None:
    pick = lambda pre: sorted(out.glob(f"{pre}_t*.png"))  # noqa: E731
    _grid(out, "tiers_compare", [(t, pick(f"_tier_{t}")) for t in ("high", "med", "low")])
    _grid(out, "noon_compare", [(t, pick(f"_noon_{t}")) for t in ("dark", "noon")])
    _grid(out, "webgl_compare", [("WebGPU", pick("_be_webgpu")), ("WebGL2", pick("_be_webgl"))])
    _grid(out, "sim_compare", [("normal", pick("_sim_norm")), ("view=sim", pick("_sim_dbg"))])
    _grid(out, "iso_top_compare", [(t, pick(f"_cam_{t}")) for t in ("iso", "top")])
    _grid(out, "ground_closeups", [("wake", pick("_ground_wake")), ("devil", pick("_ground_devil"))], cell=0.45)
    maneki, tornado = pick("_ref_maneki_src"), pick("_ref_tornado_src")
    if maneki and REF_MANEKI.exists():
        common.ref_side_by_side(maneki, REF_MANEKI, out / "ref_maneki_side_by_side.png", height=360, labels=["skirt", "funnel", "mature", "maneki"])
    if tornado and REF_TORNADO.exists():
        common.ref_side_by_side(tornado, REF_TORNADO, out / "ref_tornado_side_by_side.png", height=360, labels=["column", "spiral", "rope", "three.js"])
    for p in out.glob("_*.png"):
        p.unlink()


def _clip60_forward(page, out_dir: Path, t0: float, seconds: float, prefix: str) -> dict:
    fps, n = 60, int(round(seconds * 60))
    out_dir.mkdir(parents=True, exist_ok=True)
    canvas = page.locator("#view canvas")
    for k in range(n):
        if k == 0:
            page.evaluate("async (t) => { __lab.seek(t); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }", t0)
        else:
            page.evaluate("async () => { await __vfx.step(1); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
        canvas.screenshot(path=str(out_dir / f"{prefix}-{k:04d}.png"))
    (out_dir / f"{prefix}.json").write_text(json.dumps({"t0": t0, "fps": fps, "frames": n, "mode": "forward-fixed-step"}, ensure_ascii=False), encoding="utf-8", newline="\n")
    return {"dir": str(out_dir), "frames": n, "fps": fps}


def _shoot_clips(browser, base: str, out: Path) -> list[dict]:
    res, k3_all = [], {}
    for tier in ("high", "med", "low"):
        ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
        try:
            page, errors = _open_page(ctx, base, f"fx=D13&seed=7&hud=0&paused=1&tier={tier}")
            page.evaluate("async () => { __vfx.demo().setLayers([]); __lab.seek(4.2); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            clean_path = out / f"clean_ref_{tier}.png"
            page.locator("#view canvas").screenshot(path=str(clean_path))
            page.evaluate("async () => { __vfx.demo().setLayers(null); __lab.seek(0); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            cdir, prefix = out / f"clip60_{tier}", f"d13_{tier}"
            info = _clip60_forward(page, cdir, 0.0, 8.0, prefix=prefix)
            _preview_strip_from_dir(cdir, prefix, out / f"clip60_{tier}_preview.png", 8)
            k3 = _k3_audit_clip(cdir, prefix, Image.open(clean_path))
            k3_all[tier] = k3
            res.append({"name": f"clip60_{tier}", "errors": errors, "k3": k3, **info})
        finally:
            ctx.close()
    (out / "k3_summary.json").write_text(json.dumps(k3_all, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    return res


def _shoot_slowmo(browser, base: str, out: Path) -> list[dict]:
    ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
    try:
        page, errors = _open_page(ctx, base, BASE)
        cdir = out / "slowmo_devil"
        info = common.clip60(page, cdir, 3.8, 1.0, prefix="slowmo_devil", fps=120)
        _preview_strip_from_dir(cdir, "slowmo_devil", out / "slowmo_devil_preview.png", 10)
        return [{"name": "slowmo_devil", "errors": errors, **info}]
    finally:
        ctx.close()


def main() -> int:
    ap = argparse.ArgumentParser(description="D13 验收图与短片取证（只写仓外目录）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--preset", choices=["accept"])
    ap.add_argument("--batches", default="strips,sheets,compare")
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
            groups = []
            if "strips" in batches: groups += _strip_groups()
            if "sheets" in batches: groups += _sheet_groups()
            if "compare" in batches: groups += _compare_groups()
            if groups:
                ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
                try:
                    page = ctx.new_page()
                    for g in groups: res.append(shoot_group(page, base, out, g))
                finally:
                    ctx.close()
            if "compare" in batches or "compose" in batches: _compose_compare(out)
            if "clips" in batches: res += _shoot_clips(browser, base, out)
            if "slowmo" in batches: res += _shoot_slowmo(browser, base, out)
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False))
        return 2
    print(json.dumps([{"name": r["name"], "errors": r.get("errors", [])} for r in res], ensure_ascii=False, indent=1))
    return 1 if any(r.get("errors") for r in res) else 0


if __name__ == "__main__":
    sys.exit(main())
