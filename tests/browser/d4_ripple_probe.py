#!/usr/bin/env python3
"""d4_ripple_probe.py —— D4 护盾受击的波纹在正午 / 暗场里读不读得出（ART-D4-FIX3 P1 的量法，ART-D4-FIX4 换参照帧；lab_check 第 13 项调它做门槛）。

量法（p2-notes §13.9、§13.10 记了来由与读数）：
  1. 实验室页 ?fx=D4&seed=1&tier=high&grade=normal|perfect&bg=noon|dark&hud=0&meter=off&paused=1&once=1&evidence=1（中景，页面默认机位），
     从 0 逐步走（1/60 s 一步）到 0.533 s（32 步，首击 0.55 s 之前的干净帧，当参照）、0.650 s（首击之后 0.1 s，波纹正在盾面上走）
     和 0.900 s（同一击的波纹该散得差不多了、第二击 0.95 s 还没来，量拖尾）。每个时刻把画布按 960 × 540 显示、钉住相机再截画布
     （连 1 px 边框 962 × 542）。
  2. 都缩到一半（LANCZOS，481 × 271，就是对照图里的一格），转灰度 Y = 0.299 R + 0.587 G + 0.114 B（PIL 'L'）。
  3. 受击读数：ΔY = Y(0.650) − Y(0.533)；变化像素 = |ΔY| > 13 的个数；亮度增量 = ΔY 的 99.5 分位；变暗像素 = ΔY < −13 的个数（暗场脏不脏看它）。
     拖尾读数（tail）：同样的三个数，ΔY = Y(0.900) − Y(0.533)。
  ART-D4-FIX3 用 0.900 s 当参照，但那一帧正午的波纹还残留（变化 1391 像素、+31），门槛能过有一部分是靠拖尾垫的；ART-D4-FIX4 换成受击前的干净帧。
  受击那一帧里除了波纹，还有同一击的火花与闪光（正午、暗场相同，不影响两者比较）。

用法：
  python tests/browser/d4_ripple_probe.py                                   # 渲染并量 正午 / 暗场 × 普通 / 精防，打印 JSON
  python tests/browser/d4_ripple_probe.py --cases noon-normal --out <仓外目录>  # 另把三帧存下来
  python tests/browser/d4_ripple_probe.py --frames A.png B.png               # 只量现成的两张截图（A = 受击帧，B = 参照帧）
退出码：0 量完；1 页面出错；2 环境问题（没装 playwright / Pillow、浏览器起不来）或输出目录在仓库里。
"""
from __future__ import annotations

import argparse
import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

ROOT = Path(__file__).resolve().parents[2]
LAB = "demo/vfx-lab.html"
RIPPLE_TIMES = (32 / 60, 0.65, 0.9)  # 参照（受击前的干净帧）、受击、拖尾
RIPPLE_QS = "fx=D4&seed=1&tier=high&hud=0&meter=off&paused=1&once=1&evidence=1"
RIPPLE_CASES = {
    "noon-normal": "bg=noon&grade=normal",
    "noon-perfect": "bg=noon&grade=perfect",
    "dark-normal": "bg=dark&grade=normal",
    "dark-perfect": "bg=dark&grade=perfect",
}
RIPPLE_DELTA = 13  # |ΔY| 超过它才算「变了」（8 位灰度）
RIPPLE_SCALE = 0.5  # 缩到对照图一格的尺寸再量

# 走到第 n 步（相对上一次）、画布按 960 × 540 显示、钉住相机、等两帧再截
JS_RIPPLE_STEP = """async (n) => {
  if (n > 0) await window.__vfx.step(n);
  const c = document.querySelector('#view canvas');
  c.style.width = '960px'; c.style.height = '540px'; c.style.maxWidth = 'none';
  await window.__vfx.lockCamera();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}"""


def _gray(im):
    from PIL import Image

    w, h = im.size
    return im.convert("RGB").resize((int(w * RIPPLE_SCALE), int(h * RIPPLE_SCALE)), Image.Resampling.LANCZOS).convert("L")


def ripple_metric(at_hit, ref) -> dict:
    """at_hit = 受击帧（0.650 s 或拖尾 0.900 s）的截图、ref = 参照帧（0.533 s，受击前）的截图（PIL Image，同尺寸）→ { changed, inc, darker, px }。"""
    a, b = _gray(at_hit), _gray(ref)
    if a.size != b.size:
        raise ValueError(f"两张截图尺寸不同：{a.size} / {b.size}")
    d = sorted(x - y for x, y in zip(a.getdata(), b.getdata()))
    n = len(d)
    k = RIPPLE_DELTA
    # 99.5 分位：线性插值（和 numpy.percentile 缺省的 linear 一致）
    pos = 0.995 * (n - 1)
    lo = int(pos)
    inc = d[lo] + (d[min(lo + 1, n - 1)] - d[lo]) * (pos - lo)
    return {"changed": sum(1 for x in d if x > k or x < -k), "inc": round(inc, 1), "darker": sum(1 for x in d if x < -k), "px": n}


def shoot(page, times=RIPPLE_TIMES) -> list:
    """当前已打开的 D4 页（paused、once）从 0 逐步走到各时刻，返回画布截图（PIL Image）。"""
    from PIL import Image

    out, cur = [], 0
    for t in times:
        target = round(t * 60)
        page.evaluate(JS_RIPPLE_STEP, max(0, target - cur))
        cur = max(cur, target)
        out.append(Image.open(io.BytesIO(page.locator("#view canvas").screenshot(type="png"))).convert("RGB"))
    return out


def open_case(page, base: str, case: str, extra: str = "") -> None:
    page.goto(f"{base}/{LAB}?{RIPPLE_QS}&{RIPPLE_CASES[case]}{extra}", wait_until="load")
    page.wait_for_function("() => (window.__lab && window.__lab.ready && window.__vfx) || /初始化失败/.test(document.getElementById('status')?.textContent || '')", timeout=90000)
    status = page.evaluate("() => document.getElementById('status')?.textContent || ''")
    if "初始化失败" in status:
        raise RuntimeError(status[:600])


def measure_case(page, base: str, case: str, extra: str = "", save: Path | None = None) -> dict:
    """→ { changed, inc, darker, px（受击帧对参照帧）, tail: { changed, inc, darker }（拖尾帧对参照帧）, backend }。"""
    open_case(page, base, case, extra)
    ims = shoot(page)
    if save is not None:
        for t, im in zip(RIPPLE_TIMES, ims):
            im.save(save / f"d4_ripple_{case}_{int(round(t * 1000)):05d}.png")
    ref, hit, tail = ims
    r = ripple_metric(hit, ref)
    r["tail"] = {k: v for k, v in ripple_metric(tail, ref).items() if k != "px"}
    r["backend"] = page.evaluate("() => __lab.backend")
    return r


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cases", default=",".join(RIPPLE_CASES), help="逗号分隔：" + " / ".join(RIPPLE_CASES))
    ap.add_argument("--frames", nargs=2, metavar=("AT_HIT", "REF"), help="只量现成的两张截图（受击帧 0.650 s、参照帧 0.533 s）")
    ap.add_argument("--out", help="另把三帧截图存到这个目录（只许仓库外）")
    ap.add_argument("--extra", default="", help="附加到地址栏的参数（例如 &backend=webgl）")
    ap.add_argument("--channel", default="chrome")
    a = ap.parse_args()
    try:
        from PIL import Image
    except ImportError:
        print("没装 Pillow", file=sys.stderr)
        return 2
    if a.frames:
        print(json.dumps(ripple_metric(Image.open(a.frames[0]), Image.open(a.frames[1])), ensure_ascii=False))
        return 0
    save = None
    if a.out:
        save = Path(a.out).resolve()
        if save == ROOT or ROOT in save.parents:
            print("输出目录不能在仓库里", file=sys.stderr)
            return 2
        save.mkdir(parents=True, exist_ok=True)
    from _harness import EnvError, browser_session  # noqa: E402

    cases = [c for c in a.cases.split(",") if c]
    bad = [c for c in cases if c not in RIPPLE_CASES]
    if bad:
        print(f"不认识的 case：{bad}", file=sys.stderr)
        return 2
    res, errors = {}, []
    try:
        with browser_session(a.channel, False) as (browser, base, _srv):
            ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(f"pageerror: {str(e)[:200]}"))
            page.on("console", lambda m: m.type == "error" and errors.append(f"error: {m.text[:200]}"))
            for c in cases:
                res[c] = measure_case(page, base, c, a.extra, save)
            ctx.close()
    except EnvError as e:
        print(f"环境问题：{e}", file=sys.stderr)
        return 2
    except RuntimeError as e:
        errors.append(str(e)[:600])
    print(json.dumps({"cases": res, "errors": errors, "delta": RIPPLE_DELTA, "times": list(RIPPLE_TIMES)}, ensure_ascii=False))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
