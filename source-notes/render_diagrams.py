#!/usr/bin/env python3
"""
render_diagrams.py —— 把 source-notes/diagrams.html 里的示意图渲成浅 / 深两套 PNG。

    python source-notes/render_diagrams.py             # 全部，两套主题（清掉不在清单里的旧 fig*.png）
    python source-notes/render_diagrams.py fig02 fig07 # 只渲指定的

输出：images/diagrams/{light,dark}/figNN-<slug>.png（2 倍像素密度）。两套文件名一一对应（verify_repo.py 的 [DIAGRAM] 会比对）。
依赖：playwright（Chrome 或 Playwright 自带 Chromium）。直接开 file:// 页面，不需要起服务器。
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HTML = ROOT / "source-notes" / "diagrams.html"
OUT = ROOT / "images" / "diagrams"

FIGS = {
    "fig01": "fig01-skill-flow",
    "fig02": "fig02-timeline-six-beats",
    "fig03": "fig03-layer-template",
    "fig04": "fig04-element-palette",
    "fig05": "fig05-vfx-director",
    "fig06": "fig06-degrade-ladder",
    "fig07": "fig07-redline-measure",
    "fig08": "fig08-demo-coverage",
    "fig09": "fig09-vfx-matrix",
    "fig10": "fig10-post-chain",
    "fig11": "fig11-slash-ribbon",
    "fig12": "fig12-pixel-pipeline",
    "fig13": "fig13-rng-vfx-seeding",
    "fig14": "fig14-antipattern-strips",
    "fig15": "fig15-fluid-pass-chain",
    "fig16": "fig16-slab-orientation",
    "fig17": "fig17-ambient-frame",
}


def launch(p):
    for kw in ({"channel": "chrome"}, {}):
        try:
            return p.chromium.launch(**kw)
        except Exception:
            continue
    raise SystemExit("no Chromium available: `python -m playwright install chromium` or install Google Chrome")


def clean_stale() -> None:
    expected = {f"{stem}.png" for stem in FIGS.values()}
    for theme in ("light", "dark"):
        d = OUT / theme
        for p in sorted(d.glob("fig*.png")) if d.is_dir() else []:
            if p.name not in expected:
                p.unlink()
                print(f"  [CLEAN] removed stale {theme}/{p.name}")


def main(selected: list[str], clean: bool) -> int:
    from playwright.sync_api import sync_playwright

    if clean:
        clean_stale()
    with sync_playwright() as p:
        browser = launch(p)
        page = browser.new_page(viewport={"width": 1100, "height": 900}, device_scale_factor=2)
        for theme in ("light", "dark"):
            (OUT / theme).mkdir(parents=True, exist_ok=True)
            for fig in selected:
                page.goto(HTML.as_uri() + f"?fig={fig}&theme={theme}")
                page.wait_for_function("window.FIG_READY === true")
                page.wait_for_timeout(80)
                out = OUT / theme / f"{FIGS[fig]}.png"
                page.locator("#fig").screenshot(path=str(out))
                print(f"  [OK] {theme}/{out.name}")
        browser.close()
    return 0


if __name__ == "__main__":
    sel = sys.argv[1:] or list(FIGS)
    bad = [f for f in sel if f not in FIGS]
    if bad:
        raise SystemExit(f"unknown figure(s): {bad}; choose from {list(FIGS)}")
    sys.exit(main(sel, clean=len(sys.argv) <= 1))
