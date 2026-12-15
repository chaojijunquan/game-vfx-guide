"""流体示范共用量法（FLUID-DESIGN v1.6 §13；第一波写完即冻结，车道只 import）。

只导入标准库、PIL、_metrics、_harness；任何位置都不导入 lab_check（test_lab_check.py 全树守卫）。
要用 lab_check 里的函数时以 lc 为第一个参数（如 fluid_meta 不需要）。
图像函数的输入都是 PIL Image（RGB，同尺寸）；「α」一律指「只显示某几层的帧」对「干净帧」的逐像素差（三通道最大差 / 255），
与 lab_check 其余各节「特效帧对基线帧」同口径。每个函数都在 test_lab_check.py 里有合成图 / 假数据单测（含必判 FAIL 的坏样本）。
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from PIL import Image

from _metrics import rel_lum8

# 各档每步 pass 预算与显存硬门槛（与 code/threejs/fluid/fluid-core.js FLUID_TIERS 同值：stepPassBudget、vramCapKB）
FLUID_TIER_LIMITS = {
    "high": {"stepPassBudget": 64, "vramCapKB": 3480, "fxCapKB": 4096},
    "med": {"stepPassBudget": 44, "vramCapKB": 2600, "fxCapKB": 3072},
    "low": {"stepPassBudget": 24, "vramCapKB": 1740, "fxCapKB": 2048},
}
ALPHA_EDGE = 0.1  # 「显示 α = 0.1」等 α 线（§4.8）
FIRE_DIFF = 0.15  # 火像素判据：火层帧对干净帧最大通道差 ≥ 0.15（flame_axis / reach_fire / hot_fire_readings 同一判据）

JS_SEEK_CAPTURE = """async ([t, label]) => { __lab.seek(t);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return await __lab.capture(label); }"""


# ---------------------------------------------------------------------------
# 基础
# ---------------------------------------------------------------------------
def _px(im: Image.Image):
    im = im.convert("RGB")
    return im.width, im.height, im.load()


def alpha_map(layer: Image.Image, clean: Image.Image) -> tuple[int, int, list[float]]:
    """层帧对干净帧的显示 α 估计：逐像素三通道最大差 / 255，返回 (w, h, 行优先列表)。"""
    w, h, a = _px(layer)
    _, _, b = _px(clean)
    out = [0.0] * (w * h)
    for y in range(h):
        for x in range(w):
            p, q = a[x, y], b[x, y]
            out[y * w + x] = max(abs(p[0] - q[0]), abs(p[1] - q[1]), abs(p[2] - q[2])) / 255.0
    return w, h, out


def fire_mask(fire: Image.Image, clean: Image.Image, thr: float = FIRE_DIFF) -> tuple[int, int, list[bool]]:
    w, h, al = alpha_map(fire, clean)
    return w, h, [v >= thr for v in al]


def _sat(p) -> float:
    mx, mn = max(p), min(p)
    return 0.0 if mx == 0 else (mx - mn) / mx


def _pct(vals: list[float], q: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    return s[min(len(s) - 1, max(0, int(round((len(s) - 1) * q))))]


def _inside(poly, x: float, y: float) -> bool:
    """点在多边形内（射线法；poly = [[x, y], …]）。"""
    n, c = len(poly), False
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            c = not c
    return c


# ---------------------------------------------------------------------------
# §5 确定性 / 回收 / NaN
# ---------------------------------------------------------------------------
def seek_twice_hash(page, t: float, label: str = "fluid-seek") -> dict:
    """同页连续 seek 两次到 t：两次帧哈希必须相同。"""
    a = page.evaluate(JS_SEEK_CAPTURE, [t, label + "-a"])
    b = page.evaluate(JS_SEEK_CAPTURE, [t, label + "-b"])
    return {"ok": a["hash"] == b["hash"], "a": a["hash"], "b": b["hash"]}


def seek_after_realtime_hash(page, t: float, realtime_ms: int = 3000, label: str = "fluid-rt") -> dict:
    """seek 到 t 取哈希 → 实时跑 realtime_ms → 再 seek 到 t 取哈希：必须相同（模拟状态全由 seek 重放决定，不残留实时运行的东西）。"""
    a = page.evaluate(JS_SEEK_CAPTURE, [t, label + "-a"])
    page.evaluate("() => __lab.play && __lab.play()")
    page.wait_for_timeout(realtime_ms)
    b = page.evaluate(JS_SEEK_CAPTURE, [t, label + "-b"])
    return {"ok": a["hash"] == b["hash"], "a": a["hash"], "b": b["hash"], "realtimeMs": realtime_ms}


def recycle_vs_clean(after: Image.Image, clean: Image.Image, eps_mean: float = 1.0, eps_px: int = 8, max_frac: float = 0.001) -> dict:
    """回收后一帧（持续型示范：关掉特效后 1 s）与「特效从未出现」的干净帧：平均差 ≤ eps_mean（0–255），差 > eps_px 的像素占比 ≤ max_frac。"""
    w, h, al = alpha_map(after, clean)
    vals = [v * 255 for v in al]
    mean = sum(vals) / max(len(vals), 1)
    frac = sum(1 for v in vals if v > eps_px) / max(len(vals), 1)
    return {"ok": mean <= eps_mean and frac <= max_frac, "mean": round(mean, 4), "fracOver": round(frac, 6), "max": round(max(vals) if vals else 0, 2)}


def nan_probe(page) -> dict:
    """inspect().probe('nan') 对示范里每个 sim 的 NaN 计数求和：必须 0。"""
    r = page.evaluate("""async () => { const d = __vfx.demo(); const i = d && d.inspect ? d.inspect() : null;
      if (!i || typeof i.probe !== 'function') return { missing: true };
      const n = await i.probe('nan'); return { nan: Array.isArray(n) ? n.reduce((a, b) => a + b, 0) : n }; }""")
    if r.get("missing"):
        return {"ok": False, "reason": "inspect().probe 不存在"}
    return {"ok": r["nan"] == 0, "nan": r["nan"]}


# ---------------------------------------------------------------------------
# §10 局部亮元素按块计振荡
# ---------------------------------------------------------------------------
def block_oscillation_count(frames: list[Image.Image], box, fps: float = 60.0, block: int = 24, pad: int = 8, thr: float = 0.10, q: float = 0.95) -> dict:
    """元素外框 box = [x0, y0, x1, y1] 外扩 pad px，按 block × block 分块；每块每帧取相对亮度的 q 分位（细线也算得进：2 px 线占 24 px 块的 8%，
    块平均会被稀释到 0.10 以下，q 0.95 不会），相对亮度升或降 ≥ thr 各算半次，换算成每秒次数，取各块最大值（v1.3 写死：不用整框平均）。"""
    if not frames:
        return {"ok": True, "maxPerSec": 0.0, "blocks": 0}
    w, h = frames[0].size
    x0, y0 = max(0, int(box[0]) - pad), max(0, int(box[1]) - pad)
    x1, y1 = min(w, int(box[2]) + pad), min(h, int(box[3]) + pad)
    series: dict = {}
    for im in frames:
        _, _, px = _px(im)
        for by in range(y0, y1, block):
            for bx in range(x0, x1, block):
                vals = [rel_lum8(*px[x, y]) for y in range(by, min(by + block, y1)) for x in range(bx, min(bx + block, x1))]
                series.setdefault((bx, by), []).append(_pct(vals, q))
    dur = len(frames) / fps
    best, at = 0.0, None
    for key, s in series.items():
        halves, ext, direction = 0, s[0], 0
        for v in s[1:]:
            if direction == 0:
                if v - ext >= thr or ext - v >= thr:
                    halves += 1
                    direction, ext = (1 if v > ext else -1), v
            elif direction == 1:
                if v > ext:
                    ext = v
                elif ext - v >= thr:
                    halves += 1
                    direction, ext = -1, v
            else:
                if v < ext:
                    ext = v
                elif v - ext >= thr:
                    halves += 1
                    direction, ext = 1, v
        per = halves / 2 / dur if dur > 0 else 0.0
        if per > best:
            best, at = per, key
    return {"ok": best <= 3.0, "maxPerSec": round(best, 3), "block": at, "blocks": len(series), "box": [x0, y0, x1, y1]}


# ---------------------------------------------------------------------------
# §7.1 盖片镜像相关度
# ---------------------------------------------------------------------------
def mirror_correlation(im: Image.Image, box) -> dict:
    """box 内左右镜像的亮度 Pearson 相关度（盖片要 < 0.6：不镜像、无万花筒对称）。"""
    _, _, px = _px(im)
    x0, y0, x1, y1 = [int(v) for v in box]
    a, b = [], []
    half = (x1 - x0) // 2
    for y in range(y0, y1):
        for i in range(half):
            a.append(rel_lum8(*px[x0 + i, y]))
            b.append(rel_lum8(*px[x1 - 1 - i, y]))
    n = len(a)
    if n < 2:
        return {"ok": True, "corr": 0.0}
    ma, mb = sum(a) / n, sum(b) / n
    va = sum((v - ma) ** 2 for v in a)
    vb = sum((v - mb) ** 2 for v in b)
    if va <= 1e-12 or vb <= 1e-12:
        return {"ok": False, "corr": 1.0, "note": "一侧无变化（均匀块视为对称）"}
    c = sum((a[i] - ma) * (b[i] - mb) for i in range(n)) / math.sqrt(va * vb)
    return {"ok": c < 0.6, "corr": round(c, 4)}


# ---------------------------------------------------------------------------
# §9.1 火读得出热 / 细节读数
# ---------------------------------------------------------------------------
def hot_fire_readings(fire: Image.Image, clean: Image.Image, dark: bool = True, temp=None, ring: int = 30) -> dict:
    """火像素（火层帧对干净帧最大通道差 ≥ FIRE_DIFF）上的读数（§9.1）：
    白芯（max ≥ 225 且饱和度 ≤ 0.25）占比 2%–12%；高亮预算（max < 240 且（max < 200 或饱和度 ≤ 0.65））占比 ≥ 70%；
    核 / 身 / 尖平均亮度（temp = 同尺寸温度列表时按温度三分位，否则按火外框自下而上三等分——底部最热）；火区平均亮度 ÷ 外框外 ring px 环带背景（暗场 / 正午门槛由调用方按参考值 70% 判）。"""
    w, h, m = fire_mask(fire, clean)
    _, _, px = _px(fire)
    idx = [i for i, v in enumerate(m) if v]
    if not idx:
        return {"ok": False, "reason": "没有火像素", "firePx": 0}
    white = high = 0
    lums = []
    for i in idx:
        p = px[i % w, i // w]
        mx, s = max(p), _sat(p)
        if mx >= 225 and s <= 0.25:
            white += 1
        if mx < 240 and (mx < 200 or s <= 0.65):
            high += 1
        lums.append(rel_lum8(*p))
    n = len(idx)
    ys = [i // w for i in idx]
    xs = [i % w for i in idx]
    bx0, bx1, by0, by1 = min(xs), max(xs), min(ys), max(ys)
    if temp is not None:
        tv = sorted(temp[i] for i in idx)
        t1, t2 = tv[n // 3], tv[2 * n // 3]
        zone = lambda i: "core" if temp[i] >= t2 else ("body" if temp[i] >= t1 else "tip")  # noqa: E731
    else:
        hh = max(by1 - by0 + 1, 1)
        zone = lambda i: "core" if (i // w) >= by1 - hh / 3 else ("body" if (i // w) >= by1 - 2 * hh / 3 else "tip")  # noqa: E731
    zs = {"core": [], "body": [], "tip": []}
    for k, i in enumerate(idx):
        zs[zone(i)].append(lums[k])
    zm = {k: (sum(v) / len(v) if v else 0.0) for k, v in zs.items()}
    _, _, cpx = _px(clean)
    bg = []
    for y in range(max(0, by0 - ring), min(h, by1 + ring + 1)):
        for x in range(max(0, bx0 - ring), min(w, bx1 + ring + 1)):
            if bx0 <= x <= bx1 and by0 <= y <= by1:
                continue
            bg.append(rel_lum8(*cpx[x, y]))
    bgm = sum(bg) / len(bg) if bg else 0.0
    fm = sum(lums) / n
    return {"firePx": n, "whitePct": round(100 * white / n, 3), "highlightOkPct": round(100 * high / n, 3), "zones": {k: round(v, 4) for k, v in zm.items()},
            "zoneOrder": zm["core"] > zm["body"] > zm["tip"], "contrast": round(fm / max(bgm, 1e-4), 3), "dark": dark,
            "ok": 2.0 <= 100 * white / n <= 12.0 and high / n >= 0.70 and zm["core"] > zm["body"] > zm["tip"]}


def detail_metric(fire: Image.Image, clean: Image.Image, norm_h: int = 256, hp: int = 8) -> dict:
    """§9.1 细节读数：火外框重采样到高 norm_h px 后，① 等周比（周长² ÷ 面积，火掩膜）② 火区亮度的高频能量占比（hp px 盒滤波高通 / 全通）。"""
    w, h, m = fire_mask(fire, clean)
    idx = [i for i, v in enumerate(m) if v]
    if not idx:
        return {"ok": False, "reason": "没有火像素"}
    xs, ys = [i % w for i in idx], [i // w for i in idx]
    box = (min(xs), min(ys), max(xs) + 1, max(ys) + 1)
    sc = norm_h / (box[3] - box[1])
    nw = max(1, int(round((box[2] - box[0]) * sc)))
    crop = fire.convert("RGB").crop(box).resize((nw, norm_h), Image.BILINEAR)
    cl = clean.convert("RGB").crop(box).resize((nw, norm_h), Image.BILINEAR)
    W, H, mm = fire_mask(crop, cl)
    _, _, cp = _px(crop)
    area = sum(mm)
    per = 0
    for y in range(H):
        for x in range(W):
            if not mm[y * W + x]:
                continue
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                X, Y = x + dx, y + dy
                if X < 0 or Y < 0 or X >= W or Y >= H or not mm[Y * W + X]:
                    per += 1
    lum = [rel_lum8(*cp[x, y]) for y in range(H) for x in range(W)]
    # 盒滤波（积分图）
    S = [[0.0] * (W + 1) for _ in range(H + 1)]
    for y in range(H):
        row = 0.0
        for x in range(W):
            row += lum[y * W + x]
            S[y + 1][x + 1] = S[y][x + 1] + row
    r = hp // 2
    tot = hi = 0.0
    for y in range(H):
        for x in range(W):
            i = y * W + x
            if not mm[i]:
                continue
            xa, xb, ya, yb = max(0, x - r), min(W, x + r + 1), max(0, y - r), min(H, y + r + 1)
            blur = (S[yb][xb] - S[ya][xb] - S[yb][xa] + S[ya][xa]) / ((xb - xa) * (yb - ya))
            hi += (lum[i] - blur) ** 2
            tot += lum[i] ** 2  # 全通能量
    return {"isoperimetric": round(per * per / max(area, 1), 3), "hfRatio": round(hi / tot, 4) if tot > 0 else 0.0, "normSize": [W, H], "firePx": area, "ok": True}


# ---------------------------------------------------------------------------
# §4.8 出口：切口、过头可达、接力连续性
# ---------------------------------------------------------------------------
def _strip_frac(vals: list[float], width: float) -> float:
    """落在同一个 width 宽的条里的最大占比（滑窗）。"""
    if not vals:
        return 0.0
    s = sorted(vals)
    best, j = 0, 0
    for i in range(len(s)):
        while s[i] - s[j] > width:
            j += 1
        best = max(best, i - j + 1)
    return best / len(s)


def exit_cut_metrics(fluid: Image.Image, clean: Image.Image, quad, edge: str, band_frac: float = 0.15, thr: float = ALPHA_EDGE) -> dict:
    """§4.8 量法：quad = 面片屏幕四边形（slab.screenQuad：左下、右下、右上、左上），只在四边形之内取窗。
    edge = 'left' | 'right'：出口边 band_frac 宽的带里逐行找 α = thr 的最外交点 x(y)；同一 4 px 竖条里的行占比 ≤ 35% 且 x(y) 四分位距 ≥ 带宽 20%。
    edge = 'top'：各列 α ≥ thr 的最高点 y_top(x)；同一 4 px 横条里的列占比 ≤ 35% 且 p90 − p10 ≥ 面片屏幕高 8%。"""
    w, h, al = alpha_map(fluid, clean)
    xs = [p[0] for p in quad]
    ys = [p[1] for p in quad]
    qx0, qx1, qy0, qy1 = max(0, int(min(xs))), min(w - 1, int(max(xs))), max(0, int(min(ys))), min(h - 1, int(max(ys)))
    qw, qh = qx1 - qx0 + 1, qy1 - qy0 + 1
    inside = lambda x, y: _inside(quad, x + 0.5, y + 0.5)  # noqa: E731
    if edge in ("left", "right"):
        bw = max(2, int(round(qw * band_frac)))
        cols = range(qx1 - bw + 1, qx1 + 1) if edge == "right" else range(qx0, qx0 + bw)
        pts = []
        for y in range(qy0, qy1 + 1):
            hit = [x for x in cols if inside(x, y) and al[y * w + x] >= thr]
            if hit:
                pts.append(max(hit) if edge == "right" else min(hit))
        if len(pts) < 4:
            return {"ok": True, "rows": len(pts), "note": "带里几乎没有烟火"}
        frac = _strip_frac(pts, 3)
        iqr = _pct(pts, 0.75) - _pct(pts, 0.25)
        return {"ok": frac <= 0.35 and iqr >= 0.2 * bw, "rows": len(pts), "stripFrac": round(frac, 3), "iqr": iqr, "bandPx": bw}
    tops = []
    for x in range(qx0, qx1 + 1):
        for y in range(qy0, qy1 + 1):
            if inside(x, y) and al[y * w + x] >= thr:
                tops.append(y)
                break
    if len(tops) < 4:
        return {"ok": True, "cols": len(tops), "note": "几乎没有烟柱"}
    frac = _strip_frac(tops, 3)
    spread = _pct(tops, 0.9) - _pct(tops, 0.1)
    return {"ok": frac <= 0.35 and spread >= 0.08 * qh, "cols": len(tops), "stripFrac": round(frac, 3), "spread": spread, "quadH": qh}


def _march(mask_fn, start, d, px_per_m: float, max_m: float, half_w: int = 1) -> float:
    """从 start 沿单位方向 d 连续走（每步 1 px，横向 ±half_w px 任一命中即算连续），返回连续伸展米数。"""
    n = int(max_m * px_per_m)
    run = 0
    for k in range(1, n + 1):
        x, y = start[0] + d[0] * k, start[1] + d[1] * k
        hit = False
        for o in range(-half_w, half_w + 1):
            if mask_fn(int(round(x - d[1] * o)), int(round(y + d[0] * o))):
                hit = True
                break
        if not hit:
            break
        run = k
    return run / px_per_m


def forward_reach(fluid: Image.Image, fire: Image.Image, clean: Image.Image, start, direction, px_per_m: float,
                  min_alpha_m: float = 0.3, min_fire_m: float = 0.2, max_m: float = 1.0, thr: float = ALPHA_EDGE) -> dict:
    """§4.8 过头可达：从火把头 start 沿原运动方向 direction（屏幕单位向量）的连续伸展：
    reach_alpha 用 fluid（?layers=smoke,fire）帧的 α ≥ thr，reach_fire 用 fire（?layers=fire）帧的火像素判据；
    前端（伸展末端附近 ±0.15 m 的行）同样过 exit_cut 量法 ①：末端交点落在同一 4 px 条里的行占比 > 35% 判直线切口。"""
    w, h, al = alpha_map(fluid, clean)
    _, _, fm = fire_mask(fire, clean)
    d = (direction[0] / math.hypot(*direction), direction[1] / math.hypot(*direction))
    ina = lambda x, y: 0 <= x < w and 0 <= y < h and al[y * w + x] >= thr  # noqa: E731
    inf = lambda x, y: 0 <= x < w and 0 <= y < h and fm[y * w + x]  # noqa: E731
    ra = _march(ina, start, d, px_per_m, max_m)
    rf = _march(inf, start, d, px_per_m, max_m)
    # 前端切口：沿垂直方向 ±0.15 m 的各条平行线上找 α 的最远点（沿 d 的投影）
    fronts = []
    span = int(0.15 * px_per_m)
    for o in range(-span, span + 1):
        s2 = (start[0] - d[1] * o, start[1] + d[0] * o)
        far = None
        for k in range(0, int(max_m * px_per_m) + 1):
            x, y = int(round(s2[0] + d[0] * k)), int(round(s2[1] + d[1] * k))
            if ina(x, y):
                far = k
        if far is not None and far > 0:
            fronts.append(far)
    cut = len(fronts) >= 4 and _strip_frac(fronts, 3) > 0.35 and (_pct(fronts, 0.75) - _pct(fronts, 0.25)) < 0.03 * px_per_m
    return {"reach_alpha": round(ra, 4), "reach_fire": round(rf, 4), "straightCut": cut, "ok_alpha": ra >= min_alpha_m and not cut, "ok_fire": rf >= min_fire_m,
            "ok": ra >= min_alpha_m and not cut and rf >= min_fire_m, "frontRows": len(fronts)}


def handoff_inner_alpha(af, w, h, inner, direction, px_per_m):
    """共用接力内侧 0.05 m 采样。af 为 alpha_map 的结果，方向已归一化。"""
    ix, iy = inner
    dx, dy = direction
    k_in = max(1, int(0.05 * px_per_m))
    total = 0.0
    for k in range(k_in):
        x, y = round(ix - dx * k), round(iy - dy * k)
        if 0 <= x < w and 0 <= y < h:
            total += af[y * w + x]
    return total / k_in


def handoff_continuity(fluid: Image.Image, relay: Image.Image, clean: Image.Image, exits: list[dict], px_per_m: float) -> dict:
    """§4.8 接力连续性：exits = [{inner: [x, y] 侵蚀带内沿点, edge: [x, y] 面片边点, dir: [dx, dy] 出口方向}]。
    内 α = fluid（?layers=smoke,fire）对干净帧在 inner 往里 0.05 m 内的平均；外 α = relay（?layers=smoke,fire,relay）对 fluid 帧在 edge 往外 0.1 m 内的平均；
    各出口点外 / 内之比的中位数在 0.3–1.5；relay 对干净帧从 inner 到 edge 外 0.1 m 的剖面不许有比 inner 往里 0.05 m 中位数高 20% 以上的鼓包。"""
    w, h, af = alpha_map(fluid, clean)
    _, _, ar = alpha_map(relay, fluid)
    _, _, at = alpha_map(relay, clean)
    get = lambda arr, x, y: arr[int(round(y)) * w + int(round(x))] if 0 <= int(round(x)) < w and 0 <= int(round(y)) < h else 0.0  # noqa: E731
    ratios, bulges = [], []
    for e in exits:
        d = e["dir"]
        n = math.hypot(*d)
        d = (d[0] / n, d[1] / n)
        ix, iy = e["inner"]
        ex, ey = e["edge"]
        k_in = max(1, int(0.05 * px_per_m))
        k_out = max(1, int(0.1 * px_per_m))
        inner = handoff_inner_alpha(af, w, h, e["inner"], d, px_per_m)
        outer = sum(get(ar, ex + d[0] * k, ey + d[1] * k) for k in range(1, k_out + 1)) / k_out
        ratios.append(outer / max(inner, 1e-6))
        L = int(math.hypot(ex - ix, ey - iy)) + k_out
        prof = [get(at, ix + d[0] * k, iy + d[1] * k) for k in range(L + 1)]
        in_med = _pct([get(at, ix - d[0] * k, iy - d[1] * k) for k in range(k_in)], 0.5)
        base = max(in_med, 1e-6)
        bulges.append(max(prof) / base)
    if not ratios:
        return {"ok": False, "reason": "没有出口点"}
    med = _pct(ratios, 0.5)
    worst = max(bulges)
    return {"ok": 0.3 <= med <= 1.5 and worst <= 1.2, "medianRatio": round(med, 3), "ratios": [round(r, 3) for r in ratios], "maxBulge": round(worst, 3)}


# ---------------------------------------------------------------------------
# D9 惯性 / 几何
# ---------------------------------------------------------------------------
def flame_axis(fire: Image.Image, clean: Image.Image, base_y: float | None = None, top_q: float = 0.9) -> dict:
    """火像素掩膜：主轴倾角（相对竖直，度，向右倾为正）、质心 x；rows_lean_deg：只取 base_y（屏幕 y，向下为正）以上到火顶 p90 的各行，
    每行火像素水平质心 x 对行高（向上为正）线性回归，倾角 = atan(斜率)（不受底部宽燃料床影响，v1.5）。"""
    w, h, m = fire_mask(fire, clean)
    pts = [(i % w, i // w) for i, v in enumerate(m) if v]
    if len(pts) < 3:
        return {"ok": False, "reason": "火像素太少"}
    n = len(pts)
    cx, cy = sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n
    sxx = sum((p[0] - cx) ** 2 for p in pts) / n
    syy = sum((p[1] - cy) ** 2 for p in pts) / n
    sxy = sum((p[0] - cx) * (p[1] - cy) for p in pts) / n
    ang = 0.5 * math.atan2(2 * sxy, sxx - syy)  # 主轴方向（屏幕坐标，y 向下）
    vx, vy = math.cos(ang), math.sin(ang)
    if vy > 0:
        vx, vy = -vx, -vy  # 让主轴指向上
    tilt = math.degrees(math.atan2(vx, -vy))  # 相对竖直，顶端向右为正
    rows: dict = {}
    for x, y in pts:
        if base_y is None or y <= base_y:
            rows.setdefault(y, []).append(x)
    lean = None
    if rows:
        top = _pct(sorted(rows.keys()), 1 - top_q)
        rs = [(-(y), sum(xs) / len(xs)) for y, xs in rows.items() if y >= top]
        if len(rs) >= 3:
            my = sum(r[0] for r in rs) / len(rs)
            mx = sum(r[1] for r in rs) / len(rs)
            vy = sum((r[0] - my) ** 2 for r in rs)
            if vy > 0:
                slope = sum((r[0] - my) * (r[1] - mx) for r in rs) / vy
                lean = math.degrees(math.atan(slope))
    return {"ok": True, "axisTiltDeg": round(tilt, 3), "centroid": [round(cx, 2), round(cy, 2)], "rows_lean_deg": None if lean is None else round(lean, 3), "firePx": n}


def ring_slice_angle(ring_normal, slab_normal) -> float:
    """环面与面片的夹角（度，0–90）= 两法线夹角折到 [0, 90]。"""
    a, b = ring_normal, slab_normal
    na, nb = math.sqrt(sum(v * v for v in a)), math.sqrt(sum(v * v for v in b))
    c = abs(sum(a[i] * b[i] for i in range(3))) / max(na * nb, 1e-12)
    return math.degrees(math.acos(min(1.0, c)))


def _clip(subject, clipper):
    """Sutherland–Hodgman：凸多边形 subject 被凸多边形 clipper 裁剪（clipper 任意绕向）。"""
    def area2(p):
        return sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p)))
    sign = 1 if area2(clipper) > 0 else -1
    out = list(subject)
    for i in range(len(clipper)):
        a, b = clipper[i], clipper[(i + 1) % len(clipper)]
        inp, out = out, []
        if not inp:
            break
        side = lambda p: sign * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))  # noqa: E731
        for j in range(len(inp)):
            p, q = inp[j], inp[(j + 1) % len(inp)]
            sp, sq = side(p), side(q)
            if sp >= 0:
                out.append(p)
            if (sp >= 0) != (sq >= 0):
                t = sp / (sp - sq)
                out.append((p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t))
    return out


def _area(p) -> float:
    return abs(sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p)))) / 2 if len(p) >= 3 else 0.0


def quads_overlap(q1, q2, viewport) -> dict:
    """两个屏幕四边形（凸）在视口 [w, h] 内的相交：面积 > 0 判相交；frac = 相交面积 ÷ 较小者（视口内部分）面积。相切（只共边 / 点）不算相交。"""
    vw, vh = viewport
    vp = [(0, 0), (vw, 0), (vw, vh), (0, vh)]
    a, b = _clip(q1, vp), _clip(q2, vp)
    inter = _clip(a, b) if a and b else []
    ia = _area(inter)
    sm = min(_area(a), _area(b))
    return {"intersects": ia > 1e-6, "area": round(ia, 3), "frac": round(ia / sm, 4) if sm > 0 else 0.0}


# ---------------------------------------------------------------------------
# §13 层开关、_meta.fluid、取证
# ---------------------------------------------------------------------------
def layer_toggle_identical(lab, qs_base: str, layers: list[str], t: float) -> dict:
    """「URL 带 ?layers=X 重放的帧」与「正常 URL 重放后运行时 setLayers(X) 的帧」逐位比较；并读回 inspect().layers 核对 URL 真的生效。
    qs_base 里不许已有 layers 参数（同一参数只出现一次）。"""
    if "layers=" in qs_base:
        raise ValueError("qs_base 里已有 layers 参数")
    lst = ",".join(layers)
    lab.open(qs_base + "&layers=" + lst)
    got = lab.page.evaluate("() => { const i = __vfx.demo().inspect(); return i.layers || null; }")
    a = lab.page.evaluate(JS_SEEK_CAPTURE, [t, "layers-url"])
    lab.open(qs_base)
    lab.page.evaluate("(l) => __vfx.demo().inspect().setLayers(l)", layers)
    b = lab.page.evaluate(JS_SEEK_CAPTURE, [t, "layers-rt"])
    url_ok = got is not None and sorted(got) == sorted(layers)
    return {"ok": a["hash"] == b["hash"] and url_ok, "url": a["hash"], "runtime": b["hash"], "layersReadBack": got}


def fluid_meta(meta: dict, tier: str) -> dict:
    """_meta.fluid 汇总与 §6 硬门槛：每步 pass 合计 ≤ stepPassBudget、已分配显存合计 ≤ vramCapKB；每帧 pass 与 sims_peak 只记录。
    meta = { sims: [sim.info()…], framePasses?, sims_peak? }。"""
    lim = FLUID_TIER_LIMITS[tier]
    sims = meta.get("sims") or meta.get("fluid") or []
    step = sum(s.get("passesPerStep", 0) for s in sims if s.get("granted", True))
    kb = sum(s.get("allocatedKB", 0) for s in sims)
    return {"ok": step <= lim["stepPassBudget"] and kb <= lim["vramCapKB"], "stepPasses": step, "budget": lim["stepPassBudget"], "allocatedKB": round(kb, 1),
            "vramCapKB": lim["vramCapKB"], "framePasses": meta.get("framePasses"), "simsPeak": meta.get("sims_peak")}


def clip60(page, out_dir, t0: float, seconds: float, prefix: str = "clip", fps: int = 60, selector: str = "#view canvas") -> dict:
    """60 fps 短片：按模拟时间每 1/fps 秒 seek 一次、截画布存 PNG 序列到 out_dir（仓库外目录），供非作者看运动。"""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    n = int(round(seconds * fps))
    canvas = page.locator(selector)
    for k in range(n):
        page.evaluate("async (t) => { __lab.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }", t0 + k / fps)
        canvas.screenshot(path=str(out / f"{prefix}-{k:04d}.png"))
    (out / f"{prefix}.json").write_text(json.dumps({"t0": t0, "fps": fps, "frames": n}, ensure_ascii=False), encoding="utf-8", newline="\n")
    return {"dir": str(out), "frames": n, "fps": fps}


def ref_side_by_side(ours: list, ref, out_path, height: int = 360, labels: list | None = None) -> dict:
    """与 _bench 锚点并排的对照页：ours（图路径或 Image 列表）+ ref（锚点图）缩到同高横排，存 out_path。"""
    ims = [Image.open(p) if not isinstance(p, Image.Image) else p for p in list(ours) + [ref]]
    ims = [im.convert("RGB").resize((max(1, int(im.width * height / im.height)), height), Image.BILINEAR) for im in ims]
    W = sum(im.width for im in ims) + 8 * (len(ims) - 1)
    sheet = Image.new("RGB", (W, height), (12, 12, 16))
    x = 0
    for im in ims:
        sheet.paste(im, (x, 0))
        x += im.width + 8
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)
    return {"path": str(out_path), "size": [W, height], "n": len(ims), "labels": labels}


def clear_captures(page, prefix: str = "vfxlab:cap:") -> int:
    """清空当前 origin localStorage 中历史截取键，防止全量 D1-D13 超过 Chrome 5 MB 上限。"""
    try:
        return int(page.evaluate(
            """(pfx) => {
                let n = 0;
                for (const k of Object.keys(localStorage)) {
                    if (k.startsWith(pfx)) { localStorage.removeItem(k); n++; }
                }
                return n;
            }""",
            prefix,
        ))
    except Exception:
        return 0
