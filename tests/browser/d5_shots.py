#!/usr/bin/env python3
"""d5_shots.py —— D5「落地冲击波」看图用的截图工具（美术迭代、验收图）。截图只写仓库外的目录。

按 __lab.seek(t) 逐个时刻截画布（960 × 540），每组拼成一条帧条（每格下面标时刻），可选裁一块放大（贴地交界特写）。
用法：
  python tests/browser/d5_shots.py --out <仓外目录> --name mid_dark --qs "fx=D5&seed=1&hud=0&paused=1" --times 0.4,0.54,0.6,0.7,0.9,1.3,2.0,3.0,3.95
  python tests/browser/d5_shots.py --out <目录> --name crop --qs "..." --times 0.62 --crop 300,250,360,200 --zoom 3
每组也把 __vfx.demo() 与 console 里的 error / warning 打到 stdout（JSON）。--groups 读一个 JSON 文件一次跑多组：
  [{"name": ..., "qs": ..., "times": [...], "crop": [x, y, w, h], "zoom": 2}, ...]
退出码：0 截完且 console 没有 error；1 有页面错误；2 环境问题（浏览器起不来）或输出目录在仓库里。
"""
from __future__ import annotations

import argparse
import io
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError, browser_session  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
LAB = "demo/vfx-lab.html"


def shoot_group(page, base: str, out: Path, g: dict) -> dict:
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(f"pageerror: {str(e)[:200]}"))
    page.on("console", lambda m: m.type in ("error", "warning") and errors.append(f"{m.type}: {m.text[:200]}"))
    page.goto(f"{base}/{LAB}?{g['qs']}", wait_until="load")
    page.wait_for_function("() => (window.__lab && window.__lab.ready) || /初始化失败/.test(document.getElementById('status')?.textContent || '')", timeout=90000)
    page.wait_for_timeout(400)
    status = page.evaluate("() => document.getElementById('status').textContent")
    if "初始化失败" in status:
        return {"name": g["name"], "errors": errors + [status[:600]], "demo": None}
    frames: list[Image.Image] = []
    for t in g["times"]:
        page.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t)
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


def main() -> int:
    ap = argparse.ArgumentParser(description="D5 截图工具（看图用）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--name")
    ap.add_argument("--qs")
    ap.add_argument("--times")
    ap.add_argument("--crop")
    ap.add_argument("--zoom", type=int, default=2)
    ap.add_argument("--cell", type=float, default=1.0)
    ap.add_argument("--cols", type=int)
    ap.add_argument("--groups")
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
    if a.groups:
        groups = json.loads(Path(a.groups).read_text(encoding="utf-8"))
    else:
        g = {"name": a.name, "qs": a.qs, "times": [float(x) for x in a.times.split(",")], "zoom": a.zoom, "cell": a.cell}
        if a.crop:
            g["crop"] = [int(x) for x in a.crop.split(",")]
        if a.cols:
            g["cols"] = a.cols
        groups = [g]
    res = []
    try:
        with browser_session(a.channel) as (browser, base, _info):
            for g in groups:
                ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
                try:
                    res.append(shoot_group(ctx.new_page(), base, out, g))
                finally:
                    ctx.close()
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False))
        return 2
    print(json.dumps(res, ensure_ascii=False, indent=1)[:6000])
    return 1 if any(r["errors"] for r in res) else 0


if __name__ == "__main__":
    sys.exit(main())
