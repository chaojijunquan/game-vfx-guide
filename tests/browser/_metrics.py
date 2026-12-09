"""帧读数。纯 Python + PIL，不启浏览器。

高亮判据与 code/threejs/meters.js 的 isBright、skills/game-vfx-eval/scripts/vfx_probe.py 的同名常量一致。
近白和特效像素两个阈值是暂定值，本模块只出读数，不判红线。
"""
from __future__ import annotations

import math

from PIL import Image, ImageChops

# 与 meters.js PROBE_CONSTANTS / vfx_probe.py PROBE_DEFAULTS 同名同值。
BRIGHT_LUMA = 200
BRIGHT_VALUE_MIN = 240
BRIGHT_SAT_VALUE_MIN = 200
BRIGHT_SAT_MIN = 0.65

# 暂定，首批特效出图后校准
EFFECT_CHANNEL_DELTA = 24
# 裁框用的特效本体：效果像素里差值最高的这一比例。照亮的地面在直方图低段，不进框。
BODY_KEEP = 0.02
# 本体像素再按 8 邻接连通域过滤（p2-notes §8.9 第 12 条）：弹道上几粒和主体一样亮的单像素火星不能把近景裁框撑大。
# 一块要留下，面积至少是最大那块的 BODY_MIN_BLOB_FRAC，且至少 BODY_MIN_BLOB_PX 像素（最大那块比这还小时以最大那块的面积为准）。暂定。
BODY_MIN_BLOB_FRAC = 0.05
BODY_MIN_BLOB_PX = 6
# 暂定，首批特效出图后校准
NEAR_WHITE_MIN = 243

BLOCK_PX = 16
BLOCK_LUM_DELTA = 0.02

# 基准帧里取样地面的相对窗口（默认机位下，画面中下是没有角色挡住的地面）。
GROUND_X0 = 0.35
GROUND_X1 = 0.65
GROUND_Y0 = 0.72
GROUND_Y1 = 0.92


def _py_round(x: float) -> int:
    """Python round：.5 向偶数。与 meters.js 的 pyRound 一致。"""
    return int(round(x))


SAT_NUM = _py_round(BRIGHT_SAT_MIN * 20)  # 0.65 → 13

_R601 = [0] * 256
_G601 = [0] * 256
_B601 = [0] * 256
_LIN = [0.0] * 256
for _i in range(256):
    _R601[_i] = _py_round(0.299 * _i)
    _G601[_i] = _py_round(0.587 * _i)
    _B601[_i] = _py_round(0.114 * _i)
    _c = _i / 255.0
    _LIN[_i] = _c / 12.92 if _c <= 0.04045 else ((_c + 0.055) / 1.055) ** 2.4

def rel_lum8(r: int, g: int, b: int) -> float:
    """WCAG 相对亮度（0..1）。"""
    return 0.2126 * _LIN[r] + 0.7152 * _LIN[g] + 0.0722 * _LIN[b]


def is_bright(r: int, g: int, b: int) -> bool:
    """Rec.601 >= 200，或最大通道 >= 240，或最大通道 >= 200 且饱和度 > 0.65。"""
    y = _R601[r] + _G601[g] + _B601[b]
    if y > 255:
        y = 255
    mx = r if r > g else g
    if b > mx:
        mx = b
    mn = r if r < g else g
    if b < mn:
        mn = b
    return y >= BRIGHT_LUMA or mx >= BRIGHT_VALUE_MIN or (
        mx >= BRIGHT_SAT_VALUE_MIN and (mx - mn) * 20 > mx * SAT_NUM
    )


def _rgb(im: Image.Image) -> tuple[Image.Image, int, int, bytes]:
    rgb = im.convert("RGB")
    w, h = rgb.size
    return rgb, w, h, rgb.tobytes()


def region_mean_rel_lum(im: Image.Image, x0: int, y0: int, x1: int, y1: int) -> float:
    """半开区间 [x0, x1) × [y0, y1) 的平均 WCAG 相对亮度。"""
    _rgb_im, w, h, data = _rgb(im)
    if x0 < 0:
        x0 = 0
    if y0 < 0:
        y0 = 0
    if x1 > w:
        x1 = w
    if y1 > h:
        y1 = h
    if x1 <= x0 or y1 <= y0:
        return 0.0
    total = 0.0
    n = 0
    stride = w * 3
    for y in range(y0, y1):
        row = y * stride
        for x in range(x0, x1):
            i = row + x * 3
            total += rel_lum8(data[i], data[i + 1], data[i + 2])
            n += 1
    return total / n if n else 0.0


def foreground_ground_lum(im: Image.Image) -> float:
    """默认机位基准帧的前景地面平均相对亮度。"""
    _rgb_im, w, h, _data = _rgb(im)
    x0 = int(w * GROUND_X0)
    x1 = int(w * GROUND_X1)
    y0 = int(h * GROUND_Y0)
    y1 = int(h * GROUND_Y1)
    if x1 <= x0:
        x1 = x0 + 1
    if y1 <= y0:
        y1 = y0 + 1
    return region_mean_rel_lum(im, x0, y0, x1, y1)


def _block_means(data: bytes, w: int, h: int) -> list[float]:
    bw = (w + BLOCK_PX - 1) // BLOCK_PX
    bh = (h + BLOCK_PX - 1) // BLOCK_PX
    sums = [0.0] * (bw * bh)
    cnts = [0] * (bw * bh)
    stride = w * 3
    for y in range(h):
        by = y // BLOCK_PX
        row = y * stride
        base = by * bw
        for x in range(w):
            i = row + x * 3
            sums[base + x // BLOCK_PX] += rel_lum8(data[i], data[i + 1], data[i + 2])
            cnts[base + x // BLOCK_PX] += 1
    return [sums[i] / cnts[i] if cnts[i] else 0.0 for i in range(bw * bh)]


def body_components(pixels: set) -> set:
    """本体像素（(x, y) 集合）按 8 邻接分块，丢掉零星的小块（单像素火星），返回留下的像素。

    留下的块：面积 >= max(min(BODY_MIN_BLOB_PX, 最大块面积), ceil(最大块面积 × BODY_MIN_BLOB_FRAC))。
    只有零星小块、没有成块本体时，最大的那几块照样留下（本体不会被判成空）。
    """
    left = set(pixels)
    blobs = []
    while left:
        seed = left.pop()
        blob = [seed]
        stack = [seed]
        while stack:
            x, y = stack.pop()
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    q = (x + dx, y + dy)
                    if q in left:
                        left.remove(q)
                        blob.append(q)
                        stack.append(q)
        blobs.append(blob)
    if not blobs:
        return set()
    biggest = max(len(b) for b in blobs)
    need = max(min(BODY_MIN_BLOB_PX, biggest), math.ceil(biggest * BODY_MIN_BLOB_FRAC))
    return {q for b in blobs if len(b) >= need for q in b}


def frame_metrics(current: Image.Image, baseline: Image.Image, previous: Image.Image) -> dict:
    """一帧相对基准图和上一张已截帧的读数。三张图须同尺寸。"""
    _c, w, h, cur = _rgb(current)
    _b, bw, bh, base = _rgb(baseline)
    _p, pw, ph, prev = _rgb(previous)
    if (bw, bh) != (w, h) or (pw, ph) != (w, h):
        raise ValueError(f"尺寸不一致: current {w}x{h} baseline {bw}x{bh} previous {pw}x{ph}")
    total = w * h
    effect = 0
    bright = 0
    near = 0
    sum_lum = 0.0
    prev_sum = 0.0
    minx, miny, maxx, maxy = w, h, -1, -1
    hist = [0] * 256
    stride = w * 3
    delta = EFFECT_CHANNEL_DELTA
    white = NEAR_WHITE_MIN
    for y in range(h):
        row = y * stride
        for x in range(w):
            i = row + x * 3
            r, g, b = cur[i], cur[i + 1], cur[i + 2]
            sum_lum += rel_lum8(r, g, b)
            prev_sum += rel_lum8(prev[i], prev[i + 1], prev[i + 2])
            dch = abs(r - base[i])
            if abs(g - base[i + 1]) > dch:
                dch = abs(g - base[i + 1])
            if abs(b - base[i + 2]) > dch:
                dch = abs(b - base[i + 2])
            if dch > delta:
                effect += 1
                hist[dch] += 1
                if x < minx:
                    minx = x
                if y < miny:
                    miny = y
                if x > maxx:
                    maxx = x
                if y > maxy:
                    maxy = y
                if is_bright(r, g, b):
                    bright += 1
                if r >= white and g >= white and b >= white:
                    near += 1
    body_minx, body_miny, body_maxx, body_maxy = w, h, -1, -1
    if effect:
        need = max(1, math.ceil(effect * BODY_KEEP))
        acc = 0
        thr = 255
        for v in range(255, -1, -1):
            acc += hist[v]
            if acc >= need:
                thr = v
                break
        hot = set()
        for y in range(h):
            row = y * stride
            for x in range(w):
                i = row + x * 3
                dch = abs(cur[i] - base[i])
                dg = abs(cur[i + 1] - base[i + 1])
                db = abs(cur[i + 2] - base[i + 2])
                if dg > dch:
                    dch = dg
                if db > dch:
                    dch = db
                if dch >= thr:
                    hot.add((x, y))
        for x, y in body_components(hot):
            if x < body_minx:
                body_minx = x
            if y < body_miny:
                body_miny = y
            if x > body_maxx:
                body_maxx = x
            if y > body_maxy:
                body_maxy = y
    mean_lum = sum_lum / total if total else 0.0
    prev_mean = prev_sum / total if total else 0.0
    prev_blocks = _block_means(prev, w, h)
    cur_blocks = _block_means(cur, w, h)
    brighter = 0
    for a, bval in zip(cur_blocks, prev_blocks):
        if a > bval + BLOCK_LUM_DELTA:
            brighter += 1
    return {
        "effect_ratio": effect / total if total else 0.0,
        "bright_ratio": bright / total if total else 0.0,
        "near_white_ratio": (near / effect) if effect else 0.0,
        "mean_rel_lum": mean_lum,
        "delta_rel_lum": mean_lum - prev_mean,
        "blocks_brighter_ratio": brighter / len(cur_blocks) if cur_blocks else 0.0,
        "bbox": None if maxx < 0 else (minx, miny, maxx, maxy),
        "body_bbox": None if body_maxx < 0 else (body_minx, body_miny, body_maxx, body_maxy),
    }


def expand_bbox(minx: int, miny: int, maxx: int, maxy: int, w: int, h: int) -> tuple[int, int, int, int]:
    """把并集包围盒（含边界）外扩 20%，保持 16:9，最小 240×135，夹在画面内。空盒（maxx < 0）返回整帧。"""
    if maxx < 0:
        return 0, 0, w, h
    bw = (maxx - minx + 1) * 1.2
    bh = (maxy - miny + 1) * 1.2
    cx = (minx + maxx) / 2.0
    cy = (miny + maxy) / 2.0
    if bw / bh < 16 / 9:
        bw = bh * 16 / 9
    else:
        bh = bw * 9 / 16
    if bw < 240:
        s = 240 / bw
        bw *= s
        bh *= s
    if bh < 135:
        s = 135 / bh
        bw *= s
        bh *= s
    if bw / bh < 16 / 9:
        bw = bh * 16 / 9
    else:
        bh = bw * 9 / 16
    bw_i = int(round(bw))
    bh_i = int(round(bw_i * 9 / 16))
    if bh_i < 135:
        bh_i = 135
        bw_i = 240
    if bw_i >= w or bh_i >= h:
        return 0, 0, w, h
    x0 = int(round(cx - bw_i / 2))
    y0 = int(round(cy - bh_i / 2))
    if x0 < 0:
        x0 = 0
    if y0 < 0:
        y0 = 0
    if x0 + bw_i > w:
        x0 = w - bw_i
    if y0 + bh_i > h:
        y0 = h - bh_i
    return x0, y0, bw_i, bh_i



def union_bbox(boxes) -> tuple[int, int, int, int] | None:
    """含边界的 (minx, miny, maxx, maxy) 列表求并集；None 跳过，全空返回 None。"""
    minx, miny, maxx, maxy = 10 ** 9, 10 ** 9, -1, -1
    for b in boxes:
        if not b:
            continue
        minx = min(minx, b[0])
        miny = min(miny, b[1])
        maxx = max(maxx, b[2])
        maxy = max(maxy, b[3])
    return None if maxx < 0 else (minx, miny, maxx, maxy)


def body_crop(metrics: list[dict], w: int, h: int) -> tuple[int, int, int, int]:
    """取证裁框：这些帧的特效本体框（body_bbox）求并集，外扩 20%（expand_bbox）。没有本体时返回整帧。

    contact_sheet.py 的 detail.png（全部 20 帧）和 lab_check.py 的钉相机反证（单帧）共用这一个算法。
    """
    u = union_bbox(m.get("body_bbox") for m in metrics)
    if u is None:
        return 0, 0, w, h
    return expand_bbox(u[0], u[1], u[2], u[3], w, h)


def effect_pixel_count(current: Image.Image, baseline: Image.Image) -> int:
    """特效像素数（任一通道和基准差 > EFFECT_CHANNEL_DELTA），与 frame_metrics 的 effect 同一判据，用 PIL 算得快。"""
    a = current.convert("RGB")
    b = baseline.convert("RGB")
    if a.size != b.size:
        raise ValueError(f"尺寸不一致: {a.size} vs {b.size}")
    r, g, bl = ImageChops.difference(a, b).split()
    mx = ImageChops.lighter(ImageChops.lighter(r, g), bl)
    hist = mx.histogram()
    return sum(hist[EFFECT_CHANNEL_DELTA + 1:])


# 背景块匹配：灰度方差低于这个值的块当作无纹理（天空、纯色墙），各个位移同分，测不出位移，不参与。
# 实测 bg=scene 越肩机位：天空块方差 0，地面块 14–16。
TEXTURE_MIN_VAR = 4.0


def patch_variance(im: Image.Image, x: int, y: int, size: int = 36) -> float:
    px = im.crop((x, y, x + size, y + size)).convert("L").tobytes()
    n = len(px)
    if not n:
        return 0.0
    mean = sum(px) / n
    return sum((p - mean) ** 2 for p in px) / n


def patch_shift(a: Image.Image, b: Image.Image, x: int, y: int, size: int = 36, radius: int = 8) -> int | None:
    """a 里 (x, y) 起 size 见方的块在 b 里 ±radius 内的最佳匹配位移（切比雪夫距离）。

    无纹理块（方差 < TEXTURE_MIN_VAR）或贴边放不下搜索窗时返回 None：测不出，不冒充 0 或 radius。
    同分时取位移最小的那个（不再取搜索顺序里的第一个 (-radius, -radius)）。
    """
    w, h = a.size
    if x < radius or y < radius or x + size + radius > w or y + size + radius > h:
        return None
    if patch_variance(a, x, y, size) < TEXTURE_MIN_VAR:
        return None
    src = a.crop((x, y, x + size, y + size)).tobytes()
    best_at = 0
    best = None
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            samp = b.crop((x + dx, y + dy, x + dx + size, y + dy + size)).tobytes()
            sad = 0
            for p, q in zip(src, samp):
                sad += abs(p - q)
            dist = max(abs(dx), abs(dy))
            if best is None or sad < best or (sad == best and dist < best_at):
                best = sad
                best_at = dist
    return best_at


def bg_shift(a: Image.Image, b: Image.Image) -> int | None:
    """四角背景块里有纹理的那些块的最大位移；一个能测的块都没有时返回 None。"""
    w, h = b.size
    spots = ((20, 20), (w - 64, 20), (20, h - 64), (w - 64, h - 64))
    shifts = [s for s in (patch_shift(a, b, x, y) for x, y in spots) if s is not None]
    return max(shifts) if shifts else None
