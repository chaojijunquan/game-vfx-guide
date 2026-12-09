"""能力验证示范（demo/vfx-lab.html?demo=caps，demo/engine/demos/caps.js）的浏览器断言，lab_check.py 第 9 项调用。

每格一组断言；读数来自 __vfx.caps 的结构读数和 canvas 截图里该格框内的像素（框由示范按相机投影给出）。
阈值都是对照实测定的（P2C-ENG-1），注释写了实测值。
"""
from __future__ import annotations

import base64
import io
import math

from PIL import Image

LAB = "demo/vfx-lab.html"


def open_caps(page, base: str, backend: str, extra: str = "") -> None:
    q = "demo=caps&paused=1&hud=0&seed=1" + ("&forceWebGL=1" if backend == "webgl" else "") + extra
    page.goto(f"{base}/{LAB}?{q}", wait_until="load")
    page.wait_for_function("() => (window.__lab && window.__lab.ready) || /初始化失败/.test(document.getElementById('status')?.textContent || '')",
                           timeout=90000)
    status = page.evaluate("() => document.getElementById('status').textContent")
    if "初始化失败" in status:
        raise RuntimeError(status)


def step_to(page, step: int) -> int:
    return page.evaluate("async (s) => { await __vfx.step(s - __lab.director.steps); return __lab.director.steps; }", step)


def shoot(page) -> Image.Image:
    page.evaluate("async () => { await window.__vfx.lockCamera(); }")
    return Image.open(io.BytesIO(page.locator("#view canvas").screenshot())).convert("RGB")


def crop(im: Image.Image, box) -> Image.Image:
    w, h = im.size
    return im.crop((int(box[0] * w), int(box[1] * h), int(math.ceil(box[2] * w)), int(math.ceil(box[3] * h))))


def lit_stats(im: Image.Image, thr: int = 40) -> dict:
    px = list(im.getdata())
    lit = [p for p in px if max(p) > thr]
    if not lit:
        return {"lit": 0.0, "R": 0, "G": 0, "B": 0}
    n = len(lit)
    return {"lit": round(n / len(px), 3), "R": round(sum(p[0] for p in lit) / n), "G": round(sum(p[1] for p in lit) / n),
            "B": round(sum(p[2] for p in lit) / n)}


def lum(p) -> float:
    return 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]


def ring_profile(im: Image.Image) -> dict:
    """方框里：中心（r < 0.2）与环带（|r - 0.62| < 0.08，r 以半边长为 1）的平均亮度。"""
    w, h = im.size
    cx, cy, half = (w - 1) / 2, (h - 1) / 2, min(w, h) / 2
    center, ring = [], []
    px = im.load()
    for y in range(h):
        for x in range(w):
            r = math.hypot(x - cx, y - cy) / half
            if r < 0.2:
                center.append(lum(px[x, y]))
            elif abs(r - 0.62) < 0.08:
                ring.append(lum(px[x, y]))
    c = sum(center) / max(1, len(center))
    g = sum(ring) / max(1, len(ring))
    return {"center": round(c, 1), "ring": round(g, 1)}


def hue_split(im: Image.Image) -> dict:
    """亮像素里偏青（G > R + 30）与偏粉（R > G + 30）各占多少：每粒子随机色要两种都有。"""
    lit = [p for p in im.getdata() if max(p) > 60]
    if not lit:
        return {"lit": 0, "cyan": 0.0, "pink": 0.0}
    n = len(lit)
    return {"lit": n, "cyan": round(sum(1 for p in lit if p[1] > p[0] + 30) / n, 3), "pink": round(sum(1 for p in lit if p[0] > p[1] + 30) / n, 3)}


def hot_pixels(im: Image.Image) -> int:
    """侵蚀亮边：R >= 250 且 G >= 200（edgeColor × edgeHdr 3，ACES 后接近白黄）。"""
    return sum(1 for p in im.getdata() if p[0] >= 250 and p[1] >= 200)


JS_CAPTURE_RAW_MASK = """async (l) => { const m = __lab.meter, p = __lab.director._pipe, src = m._source;
  m.setSource({ colorNode: src.colorNode, maskNode: p.scenePass.getTextureNode('vfxMask').r });
  try { await __lab.capture(l); } finally { m.setSource(src); }
  return JSON.parse(localStorage.getItem('vfxlab:cap:' + l)); }"""


def mask_frac(page, box, label: str, raw: bool = False) -> float:
    """实验室取证读回（256×144，alpha = 遮罩）里框内遮罩 > 8/255 的像素占比。
    raw=False 读管线给读数用的遮罩（vfxMask 并上辉光亮度）；raw=True 只读 MRT 的 vfxMask 附件本身。"""
    js = JS_CAPTURE_RAW_MASK if raw else "async (l) => { await __lab.capture(l); return JSON.parse(localStorage.getItem('vfxlab:cap:' + l)); }"
    cap = page.evaluate(js, label)
    raw = base64.b64decode(cap["b64"])
    w, h = cap["w"], cap["h"]
    x0, y0, x1, y1 = int(box[0] * w), int(box[1] * h), int(math.ceil(box[2] * w)), int(math.ceil(box[3] * h))
    n = on = 0
    for y in range(max(0, y0), min(h, y1)):
        for x in range(max(0, x0), min(w, x1)):
            n += 1
            on += raw[(y * w + x) * 4 + 3] > 8
    return round(on / max(1, n), 4)


def check_e1(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E1 自定义着色：随寿命变色、圆环形状、噪声侵蚀（含亮边）、回调拿每粒子随机数；四个规格各自一批、批材质挂上规格。"""
    out = []
    boxes = page.evaluate("() => __vfx.caps.boxes()")["e1"]
    step_to(page, 9)  # 寿命 0.075（life 2 s）
    structure = page.evaluate("() => __vfx.caps.e1()")
    early = shoot(page)
    m_pre0, m_fade0 = mask_frac(page, boxes["premult"], "pm0"), mask_frac(page, boxes["fade"], "fd0")
    m_ghost, m_ghost_all = mask_frac(page, boxes["ghost"], "gh0", raw=True), mask_frac(page, boxes["ghost"], "gh1")
    ghost_lit = lit_stats(crop(early, boxes["ghost"]))["lit"]
    step_to(page, 60)  # 寿命 0.5
    mid = shoot(page)
    step_to(page, 102)  # 寿命 0.85
    late = shoot(page)
    m_pre1, m_fade1 = mask_frac(page, boxes["premult"], "pm1"), mask_frac(page, boxes["fade"], "fd1")
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]

    a0, a1 = lit_stats(crop(early, boxes["ramp"])), lit_stats(crop(late, boxes["ramp"]))
    # 实测 webgpu：早 G/R 0.97（白），晚 0.42（红）
    g0, g1 = a0["G"] / max(1, a0["R"]), a1["G"] / max(1, a1["R"])
    out.append(check(f"9-caps-e1-ramp-{be}", g0 >= 0.85 and g1 <= 0.55, method, early=a0, late=a1, gOverR=[round(g0, 2), round(g1, 2)]))

    ring = ring_profile(crop(early, boxes["ring"]))
    out.append(check(f"9-caps-e1-ring-{be}", ring["ring"] > 2 * ring["center"] and ring["ring"] > 60, method, **ring))

    # 侵蚀覆盖率按「实色」像素算（R > 200：橙色本体或亮边；bloom 的光晕不算）
    e0, em, e1 = (lit_stats(crop(im, boxes["erode"]), thr=200) for im in (early, mid, late))
    edge = hot_pixels(crop(mid, boxes["erode"]))
    # 实测：早 0.92、晚 0.004；中间（寿命 0.5）一部分被吃掉、前沿有亮边
    ok = e0["lit"] >= 0.8 and 0.1 <= em["lit"] <= 0.85 and e1["lit"] <= 0.1 and edge > 0
    out.append(check(f"9-caps-e1-erode-{be}", ok, method, early=e0, mid=em, late=e1, edgePixels=edge))

    # 同一份侵蚀规格挂在预乘材质上：被吃掉的地方 rgb 也要没（预乘混合下 rgb 直接加到画面上，不乘 a）
    p0, pm, p1 = (lit_stats(crop(im, boxes["premult"]), thr=200) for im in (early, mid, late))
    ok = p0["lit"] >= 0.8 and 0.1 <= pm["lit"] <= 0.85 and p1["lit"] <= 0.1
    out.append(check(f"9-caps-e1-premult-erode-{be}", ok, method, early=p0, mid=pm, late=p1))

    # vfxMask：被侵蚀掉的预乘粒子、自身 alpha 已降到 0 的加法粒子都不能再写遮罩（实验室读数 256×144 的 alpha 通道）
    ok = m_pre0 > 0.3 and m_pre1 <= 0.1 * m_pre0 and m_fade0 > 0.3 and m_fade1 <= 0.1 * m_fade0 and m_ghost == 0
    out.append(check(f"9-caps-e1-mask-clean-{be}", ok, method, premult=[m_pre0, m_pre1], fade=[m_fade0, m_fade1], ghost=m_ghost, ghostWithBloom=m_ghost_all, ghostLit=ghost_lit))

    hs = hue_split(crop(early, boxes["node"]))
    out.append(check(f"9-caps-e1-node-seed-{be}", hs["cyan"] > 0.02 and hs["pink"] > 0.02, method, **hs))

    ids = [structure[k]["batch"] for k in ("ramp", "ring", "erode", "node")] if structure else []
    ok = (structure is not None and len(set(ids)) == 4 and all(structure[k]["keyed"] for k in ("ramp", "ring", "erode", "node"))
          and structure["emptyBatches"] == 0 and not errs)
    backend = page.evaluate("() => __lab.backend")
    ok = ok and backend == ("WebGPU" if be == "webgpu" else "WebGL2")
    out.append(check(f"9-caps-e1-batches-{be}", ok, method, backend=backend, structure=structure, console=errs[:5]))
    return out


def check_e2(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E2 按移动距离发射：30 m/s、spacing 0.15 → 沿路径最大缝 <= spacing × 1.05；停下 0.3 s 内不再出新粒子。"""
    step_to(page, 32)  # 0.53 s：飞完 0.2 s、又停了 0.3 s 多
    r = page.evaluate("() => __vfx.caps.e2()")
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]
    ok = (r is not None and r["maxGap"] <= r["spacing"] * 1.05 and r["count"] >= int((r["to"] - r["from"]) / r["spacing"])
          and abs(r["first"] - r["from"]) <= r["spacing"] and abs(r["last"] - r["to"]) <= 1e-3
          and r["countLater"] is not None and r["countLater"] == r["countAtStop"] and not errs)
    return [check(f"9-caps-e2-distance-{be}", ok, method, console=errs[:5], **(r or {}))]


def diff_count(a: Image.Image, b: Image.Image, thr: int = 24) -> int:
    """两张同尺寸图里任一通道差 > thr 的像素数。"""
    return sum(1 for p, q in zip(a.getdata(), b.getdata()) if max(abs(p[0] - q[0]), abs(p[1] - q[1]), abs(p[2] - q[2])) > thr)


def e3_readings(page, boxes) -> dict:
    """出生前（第 0 步）与冲击波中段（0.2 s）、热浪（0.9 s，冲击波已结束）的框内差异像素数。"""
    step_to(page, 0)
    before = shoot(page)
    step_to(page, 12)
    r = page.evaluate("() => __vfx.caps.e3()")
    wave = shoot(page)
    step_to(page, 54)
    haze = shoot(page)
    r["waveDiff"] = diff_count(crop(before, boxes["wave"]), crop(wave, boxes["wave"]))
    r["hazeDiff"] = diff_count(crop(before, boxes["haze"]), crop(haze, boxes["haze"]))
    return r


def check_e3(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E3 扰动：接法 c 下冲击波、热浪都让背景网格产生偏移；减动时倍率 0.35、偏移变少；low 档不画、倍率 0。"""
    boxes = page.evaluate("() => __vfx.caps.boxes()")["e3"]
    full = e3_readings(page, boxes)
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]
    out = [check(f"9-caps-e3-distortion-{be}", full["pipeDistortion"] and full["gain"] == 1 and full["waveVisible"] and full["waveDiff"] > 200
                 and full["hazeDiff"] > 30 and abs(full["max"] - 30 / 720) < 1e-9 and not errs, method, console=errs[:5], **full)]
    console.clear()
    open_caps(page, base, be, "&reduced=motion")
    reduced = e3_readings(page, boxes)
    out.append(check(f"9-caps-e3-reduced-motion-{be}", abs(reduced["gain"] - 0.35) < 1e-6 and 0 < reduced["waveDiff"] < full["waveDiff"],
                     method, reduced=reduced, full={"waveDiff": full["waveDiff"], "hazeDiff": full["hazeDiff"]}))
    open_caps(page, base, be, "&tier=low")
    low = e3_readings(page, boxes)
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]
    # 框里还有别的格（E4 核心）在变，所以只要求差异远小于开扰动时（实测 46 vs 291）
    out.append(check(f"9-caps-e3-low-off-{be}", low["gain"] == 0 and not low["waveVisible"] and not low["pipeDistortion"] and low["waveDiff"] < 0.25 * full["waveDiff"] and not errs,
                     method, console=errs[:5], **low))
    return out


def halo_pixels(im: Image.Image, thr: int = 70) -> int:
    """框内亮像素（任一通道 > thr）：核心本身 + bloom 光晕。"""
    return sum(1 for p in im.getdata() if max(p) > thr)


def check_e4(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E4 bloom：默认 0.35 / 0.25 / 0.8、预夹 9；HDR 40 与 HDR 9 的核心辉光面积相近（不预夹时 HDR 40 大得多）。"""
    boxes = page.evaluate("() => __vfx.caps.boxes()")["e4"]
    step_to(page, 6)
    opts = page.evaluate("() => { const o = __lab.pipeOptions(); return o.bloom ? { strength: o.bloom.strength, radius: o.bloom.radius, threshold: o.bloom.threshold, preClamp: o.bloom.preClamp } : null; }")
    im = shoot(page)
    a, b = halo_pixels(crop(im, boxes["a"])), halo_pixels(crop(im, boxes["b"]))
    ratio = round(b / max(1, a), 3)
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]
    ok = opts == {"strength": 0.35, "radius": 0.25, "threshold": 0.8, "preClamp": 9} and ratio <= 1.15 and a > 50 and not errs
    return [check(f"9-caps-e4-bloom-preclamp-{be}", ok, method, bloom=opts, haloHdr9=a, haloHdr40=b, ratio=ratio, console=errs[:5])]


def check_e5(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E5 关键帧：光环尺寸按 outBack 冲过 1.2 再回落，亮度 bell 在 0.4 s 到 3；每步取值与曲线一致；结束时颜色到暗红。"""
    step_to(page, 74)  # 1.23 s
    r = page.evaluate("() => __vfx.caps.e5()")
    ok = (r is not None and r["peak"] > 1.2 * 1.03 and 0.1 <= r["peakT"] < 0.25 and abs(r["glowAt04"] - 3) < 1e-9 and r["mismatch"] < 1e-12
          and r["rgb"][0] > r["rgb"][1] * 3)
    return [check(f"9-caps-e5-keyframes-{be}", ok, method, **(r or {}))]





def run_all(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """每格一次全新加载（各格按固定步号取证，不能接着上一格的步数走）。"""
    out: list[dict] = []
    for fn in CHECKS:
        console.clear()
        open_caps(page, base, be)
        out.extend(fn(page, base, be, check, method, console))
    return out


def e6_series(page) -> list[dict]:
    rows = []
    for st in (1, 10, 25, 40, 120):
        step_to(page, st)
        r = page.evaluate("() => __vfx.caps.e6()")
        r["step"] = st
        rows.append(r)
    return rows


def check_e6(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E6 爆点表 6 / 10 / 4 颗按 0、0.15、0.4 s 放出；落地真的起尘（0.67 s 时尘粒 > 0），落地事件不超过 cap 12；
    死亡子特效 pop 不超过 cap 3；同一个 Director reset 后重播（粒子与实例都是复用的）结果完全一样。"""
    a = e6_series(page)
    page.evaluate("() => __lab.seek(0)")  # 同一个 Director：reset + 示范重放，不重载页面
    b = e6_series(page)
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]
    live = [r["live"] for r in a[:3]]
    released = [r["released"] for r in a[:3]]
    landed, end = a[3], a[4]
    # 球形发射有朝下的颗粒，0.27 s 起开始落地死亡，所以第三发（0.4 s）只核对爆点表走到第 3 项
    ok = (live[:2] == [6, 16] and released == [1, 2, 3] and landed["puffLive"] > 0 and landed["floorEvents"] > 0
          and 0 < end["floorEvents"] <= 12 and 1 <= end["pops"] <= 3 and end["deathEvents"] <= 3 and a == b and not errs)
    return [check(f"9-caps-e6-children-bursts-{be}", ok, method, liveAtSteps=live, releasedAtSteps=released, landed=landed, end=end,
                  replaySame=a == b, replay=b if a != b else None, console=errs[:5])]


def decal_stats(base_im: Image.Image, im: Image.Image) -> dict:
    """贴花框内：变暗像素（亮度比出生前低 10 以上 = 暗裂纹 / 碎屑遮挡）与高温像素（R >= 170 且 R > B + 80 = 发光裂纹）。"""
    dark = hot = 0
    for p, q in zip(base_im.getdata(), im.getdata()):
        if lum(q) < lum(p) - 10:
            dark += 1
        if q[0] >= 170 and q[0] > q[2] + 80:
            hot += 1
    return {"dark": dark, "hot": hot}


def check_e7(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E7 三层贴花：遮罩前 3 帧爬开（第 1 帧的亮像素明显少于第 3 帧；早期发光是蓝白色）；0.4 s 发光裂纹在；2.0 s（77% 寿命）发光为 0、
    暗裂纹与碎屑还画着且范围收小（遮罩 0.9 → 0.45）；三层同一张图、同一变换。暗层在深色地面上看不出明暗，按「和出生前不同的像素」计范围。"""
    box = page.evaluate("() => __vfx.caps.boxes()")["e7"]
    step_to(page, 0)
    b0 = crop(shoot(page), box)
    shots = {}
    reads = {}
    for st in (1, 3, 24, 120):
        step_to(page, st)
        reads[st] = page.evaluate("() => __vfx.caps.e7()")
        im = crop(shoot(page), box)
        shots[st] = {"hot": decal_stats(b0, im)["hot"], "bright": sum(1 for q in im.getdata() if max(q) >= 200), "changed": diff_count(b0, im, thr=6)}
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]
    r_mid, r_end = reads[24], reads[120]
    ok = (r_mid is not None and r_end is not None and r_mid["sameXform"] and r_mid["oneTexture"] and 0 <= box[0] and box[2] <= 1 and box[3] <= 1
          and shots[1]["bright"] < 0.6 * shots[3]["bright"] and shots[24]["hot"] > 30
          and r_end["hdr"] == 0 and not r_end["glowVisible"] and shots[120]["hot"] < 5
          and 0 < shots[120]["changed"] < shots[24]["changed"] and abs(r_end["mask"] - 0.4478) < 0.01 and not errs)
    return [check(f"9-caps-e7-decal3-{be}", ok, method, box=[round(v, 3) for v in box], shots=shots,
                  mask={k: round(v["mask"], 4) for k, v in reads.items() if v}, hdr={k: round(v["hdr"], 3) for k, v in reads.items() if v},
                  sameXform=r_mid and r_mid["sameXform"], console=errs[:5])]




def check_e11(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """E11 沿路径依次出生：24 颗在 0.5 s 内按序号出生（走到 t 时已出生 ceil(24 × t / 0.5) 颗，t 时刻那颗算下一步），从折线起点排到终点（x 单调递增，首颗在 -4.2、末颗在 -2.2）；
    发射率曲线：0–0.25 s 发出的颗数明显少于 0.25–0.5 s（钟形升段），1 s 之后不再发射。"""
    rows = {}
    for st in (1, 15, 30, 40, 60, 90):
        step_to(page, st)
        rows[st] = page.evaluate("() => __vfx.caps.e11()")
    errs = [c for c in console.snapshot() if c["type"] in ("error", "pageerror", "http")]
    swept = {k: v["swept"] for k, v in rows.items()}
    xs = rows[30]["xs"]
    mono = all(b > a for a, b in zip(xs, xs[1:]))
    early = rows[15]["rated"]
    mid = rows[30]["rated"] - rows[15]["rated"]
    ok = (swept[1] == 1 and swept[15] == 12 and swept[30] == 24 and swept[90] == 24 and len(xs) == 24 and mono
          and abs(xs[0] + 4.2) < 1e-3 and abs(xs[-1] + 2.2) < 1e-3
          and 0 < early < 0.6 * mid and rows[90]["rated"] == rows[60]["rated"] and rows[90]["rate"] == 0 and not errs)
    return [check(f"9-caps-e11-sweep-rate-{be}", ok, method, swept=swept, monotonic=mono, first=xs[0] if xs else None, last=xs[-1] if xs else None,
                  ratedEarly=early, ratedMid=mid, ratedAt60=rows[60]["rated"], ratedAt90=rows[90]["rated"], rateAt90=rows[90]["rate"], console=errs[:5])]


JS_LAB_DIM = """async () => { const L = __lab, V = __vfx, d = L.director; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = (n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
  const run = async (gaps) => {
    V.resume(); L.replay(); d.requestDim(0.35, { hold: 10 }); await frames(20);     // 先实时播一段，显示值按墙钟升到一半左右
    d.tick(0.05); d.tick(0.05); d.tick(0.05);                                       // 模拟一次卡顿：模拟时间先走，显示值（按墙钟限速）落后于目标
    V.pause(); const atPause = d.dimValue(), lagAtPause = d.dimGuard.value(d.time) - atPause;
    await sleep(300); const pausedWait = d.dimValue();                              // 暂停那一刻就进步进模式：第一次步进之前也不再按墙钟追目标
    L.seek(0.2);                                                                    // 离屏取证：reset + 步进模式 + 立即归零 + 按固定步重放
    const afterSeek = d.dimValue(); await sleep(300); const frozen = d.dimValue(); // 暂停且不步进时不动
    d.requestDim(0.35, { attack: 0.4, hold: 0.2, release: 0.4 }); const vals = [];
    for (let i = 0; i < 40; i++) { await V.step(1); vals.push(+d.dimValue().toFixed(9)); if (gaps && i % 4 === 0) await sleep(120); }
    return { atPause, lagAtPause, pausedWait, afterSeek, frozen, vals }; };
  const a = await run(true), b = await run(false); return { a, b }; }"""


def check_lab_dim(page, base: str, be: str, check, method: str, console) -> list[dict]:
    """实验室暂停后逐帧取证（__vfx.step）：暂停那一刻就进步进模式（显示值落后目标时，暂停后、第一次步进前也不动）；
    压暗随模拟时间走（每步最多 0.35 / 24），和步与步之间隔了多少墙钟无关；
    seek 前先实时播过一段、压暗已有值，seek 后立即归零，两次（一次步间停 120 ms、一次不停）逐帧曲线完全一致。"""
    r = page.evaluate(JS_LAB_DIM)
    a, b = r["a"], r["b"]
    steps = [abs(a["vals"][i] - a["vals"][i - 1]) for i in range(1, len(a["vals"]))]
    ok = (a["vals"] == b["vals"] and a["atPause"] > 0.05 and a["afterSeek"] == 0 and a["frozen"] == 0
          and max(steps) <= 0.35 / 24 + 1e-9 and max(a["vals"]) >= 0.34
          and all(x["lagAtPause"] > 0.02 and x["pausedWait"] == x["atPause"] for x in (a, b)))
    return [check(f"9-caps-lab-dim-step-{be}", ok, method, atPause=[a["atPause"], b["atPause"]], lagAtPause=[a["lagAtPause"], b["lagAtPause"]],
                  pausedWait=[a["pausedWait"], b["pausedWait"]], afterSeek=a["afterSeek"], frozen=a["frozen"],
                  maxStep=max(steps), same=a["vals"] == b["vals"], a=a["vals"][:10], b=b["vals"][:10])]


CHECKS = (check_e1, check_e2, check_e3, check_e4, check_e5, check_e6, check_e7, check_e11, check_lab_dim)
