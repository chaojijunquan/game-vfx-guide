"""帧读数。纯 Python + PIL，不启浏览器。

高亮判据与 code/threejs/meters.js 的 isBright、skills/game-vfx-eval/scripts/vfx_probe.py 的同名常量一致。
近白和特效像素两个阈值是暂定值，本模块只出读数，不判红线。
"""
from __future__ import annotations

import math

from PIL import Image

# 与 meters.js PROBE_CONSTANTS / vfx_probe.py PROBE_DEFAULTS 同名同值。
BRIGHT_LUMA = 200
BRIGHT_VALUE_MIN = 240
BRIGHT_SAT_VALUE_MIN = 200
BRIGHT_SAT_MIN = 0.65

# 暂定，首批特效出图后校准
EFFECT_CHANNEL_DELTA = 24
# 裁框用的特效本体：效果像素里差值最高的这一比例。照亮的地面在直方图低段，不进框。
BODY_KEEP = 0.02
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
