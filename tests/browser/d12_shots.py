#!/usr/bin/env python3
"""d12_shots.py —— D12 天雷验收图、60 fps 短片与 G6 K3 取证（只写仓库外目录）。"""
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
LAB = "demo/vfx-lab.html"
BASE = "fx=D12&seed=7&hud=0&paused=1&tier=high"
F = lambda n: round(n / 60.0, 4)  # noqa: E731
REF_MANEKI = Path("D:/PROJ-AIs/AI-Gemini/AI-Gemini-Base/_ref_/fx/_bench/francosae__maneki-vfx/fx-lightning-sheet.png")
REF_SPARCOON = Path("D:/PROJ-AIs/AI-Gemini/AI-Gemini-Base/_ref_/fx/_bench/jango-git__sparcoon-editor/lightning-crack-sheet.png")


def _strip_groups() -> list[dict]:
    return [
        {
            "name": "strike_strip", "qs": BASE + "&cam=close",
            "times": [F(42), F(48), F(51), F(52), F(53), F(54), F(55), F(56), F(57), F(58), F(60), F(66)],
            "labels": ["lead", "lead", "pre", "pre", "pre", "peak0", "peak1", "peak2", "peak3", "drop", "cool", "cool"],
            "cols": 4, "cell": 0.5,
        },
        {
            "name": "afterglow_strip", "qs": BASE + "&cam=close",
            "times": [0.9, 0.95, 1.0, 1.1, 1.25, 1.45, 1.7, 2.2],
            "labels": ["peak", "tau", "cool", "violet", "beads", "beads", "fade", "scar"],
            "cols": 4, "cell": 0.5,
        },
        {
            "name": "ion_strip", "qs": BASE + "&cam=close&layers=ion",
            "times": [0.9, 1.2, 1.8, 2.4, 3.0, 3.4, 3.8, 4.0],
            "labels": ["ion start", "convert", "plume", "grey", "decay", "source end", "fade", "clean"],
            "cols": 4, "cell": 0.5,
        },
    ]


def _sheet_groups() -> list[dict]:
    times = [0.5, 0.85, 0.9, 0.95, 1.1, 1.6, 2.4, 3.4]
    labels = ["warning", "leader", "strike", "afterglow", "violet", "beads", "ion", "scar"]
    out = []
    for seed in (3, 7):
        for bg in ("dark", "scene"):
            out.append({
                "name": f"contact_{bg}_s{seed}",
                "qs": f"fx=D12&seed={seed}&hud=0&paused=1&tier=high&bg={bg}&cam=close",
                "times": times, "labels": labels, "cols": 4, "cell": 0.5,
            })
    return out


def _compare_groups() -> list[dict]:
    g = []
    for tier in ("high", "med", "low"):
        g.append({"name": f"_tier_{tier}", "qs": f"fx=D12&seed=7&hud=0&paused=1&tier={tier}&cam=close", "times": [0.5, 0.9, 1.1, 1.8], "single": True})
    for bg, tag in (("", "dark"), ("&bg=noon", "noon")):
        g.append({"name": f"_noon_{tag}", "qs": BASE + bg + "&cam=close", "times": [0.5, 0.9, 1.1, 1.8], "single": True})
    for be, tag in (("", "webgpu"), ("&forceWebGL=1", "webgl")):
        g.append({"name": f"_be_{tag}", "qs": BASE + be + "&cam=close", "times": [0.5, 0.9, 1.1, 1.8], "single": True})
    g += [
        {"name": "_sim_norm", "qs": BASE + "&cam=close", "times": [1.8, 2.4], "single": True},
        {"name": "_sim_dbg", "qs": BASE + "&cam=close&view=sim", "times": [1.8, 2.4], "single": True},
        {"name": "_reduced", "qs": BASE + "&cam=close&reduced=flash", "times": [0.9, 0.95, 1.1], "single": True},
        {"name": "_rejected", "qs": BASE + "&cam=close&gap=0.3", "times": [0.9, 1.2, 1.5], "single": True},
        {"name": "_zoom_peak", "qs": BASE + "&cam=close", "times": [F(52), F(54), F(56), F(60)], "crop": [280, 0, 682, 420], "zoom": 2, "single": True},
        {"name": "_zoom_ground", "qs": BASE + "&cam=close", "times": [0.5, 0.9, 1.1, 1.6], "crop": [250, 260, 720, 520], "zoom": 2, "single": True},
        {"name": "_ref_maneki_src", "qs": BASE + "&cam=close", "times": [0.9, 0.95, 1.1], "single": True},
        {"name": "_ref_sparcoon_src", "qs": BASE + "&cam=close", "times": [0.9, 1.1, 1.6], "single": True},
    ]
    return g


def _compose_compare(out: Path) -> None:
    pick = lambda pre: sorted(out.glob(f"{pre}_t*.png"))  # noqa: E731
    _grid(out, "tiers_compare", [(t, pick(f"_tier_{t}")) for t in ("high", "med", "low")])
    _grid(out, "noon_compare", [(t, pick(f"_noon_{t}")) for t in ("dark", "noon")])
    _grid(out, "webgl_compare", [("WebGPU", pick("_be_webgpu")), ("WebGL2", pick("_be_webgl"))])
    _grid(out, "sim_compare", [("normal", pick("_sim_norm")), ("view=sim", pick("_sim_dbg"))])
    _grid(out, "reduced_rejected_compare", [("reduced flash", pick("_reduced")), ("gate rejected dim", pick("_rejected"))])
    _grid(out, "closeups", [("strike x2", pick("_zoom_peak")), ("ground x2", pick("_zoom_ground"))], cell=0.45)
    maneki = pick("_ref_maneki_src")
    sparcoon = pick("_ref_sparcoon_src")
    if maneki and REF_MANEKI.exists():
        common.ref_side_by_side(maneki, REF_MANEKI, out / "ref_maneki_side_by_side.png", height=360, labels=["peak", "afterglow", "violet", "maneki"])
    if sparcoon and REF_SPARCOON.exists():
        common.ref_side_by_side(sparcoon, REF_SPARCOON, out / "ref_sparcoon_side_by_side.png", height=360, labels=["peak", "violet", "beads", "sparcoon"])
    for p in out.glob("_*.png"):
        p.unlink()


def _shoot_clips(browser, base: str, out: Path, seconds: float) -> list[dict]:
    res = []
    k3_all = {}
    for tier in ("high", "med", "low"):
        ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
        try:
            page, errors = _open_page(ctx, base, f"fx=D12&seed=7&hud=0&paused=1&tier={tier}&cam=close")
            page.evaluate("async () => { __vfx.demo().setLayers([]); __lab.seek(0.9); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            clean_path = out / f"clean_ref_{tier}.png"
            page.locator("#view canvas").screenshot(path=str(clean_path))
            page.evaluate("async () => { __vfx.demo().setLayers(null); __lab.seek(0); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
            cdir = out / f"clip60_{tier}"
            prefix = f"d12_{tier}"
            info = common.clip60(page, cdir, 0.0, seconds, prefix=prefix, fps=60)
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
        page, errors = _open_page(ctx, base, BASE + "&cam=close")
        cdir = out / "slowmo_strike"
        info = common.clip60(page, cdir, 0.80, 0.50, prefix="slowmo_strike", fps=240)
        _preview_strip_from_dir(cdir, "slowmo_strike", out / "slowmo_strike_preview.png", 10)
        return [{"name": "slowmo_strike", "errors": errors, **info}]
    finally:
        ctx.close()


def main() -> int:
    ap = argparse.ArgumentParser(description="D12 验收图与短片取证（只写仓外目录）")
    ap.add_argument("--out", required=True)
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
            if "clips" in batches:
                res += _shoot_clips(browser, base, out, a.clip_seconds)
            if "slowmo" in batches:
                res += _shoot_slowmo(browser, base, out)
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False))
        return 2
    print(json.dumps([{"name": r["name"], "errors": r.get("errors", [])} for r in res], ensure_ascii=False, indent=1))
    return 1 if any(r.get("errors") for r in res) else 0


if __name__ == "__main__":
    sys.exit(main())
