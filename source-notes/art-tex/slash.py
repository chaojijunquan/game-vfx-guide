#!/usr/bin/env python3
"""slash.py —— D2「三连刀光」三层刀光带的贴图，全部用代码生成（不用外部素材、不用 AI 生图），pack.py 调用。

贴图坐标和 BladeRibbon（code/threejs/ribbon.js）的贴图 UV 一致：u = 年龄比例（0 = 刚画出来的刀头，1 = 寿命到头的尾巴），
v = 刀根 0 → 刀尖 1。数组第 0 行是图的上边 = v 1（刀尖一侧）。三张图：
  slash_body   赛璐璐刀身：三档硬边色阶（刀尖一圈近白 / 本色 / 深色）+ 几根细亮丝；带头是一道斜切（从刀尖往后斜着开到满宽）；轮廓是「每一行各自的熄灭年龄」，
               靠里的行先没、靠刀尖的行留得久，行与行之间长短不一，尾巴收成一把长短不齐的尖羽；深色从刀根往刀尖漫上去
  slash_edge   刀尖亮线（gold 层）：一条主线 + 两根细丝，各自由粗收尖；主线中间白热、两侧金色
  slash_glow   内层柔光（inner 层）：刀头亮、往尾巴和两侧淡出的一条软带
颜色是直通（不预乘）的 sRGB，A 是不透明度；BladeRibbon 自己把颜色乘上透明度。颜色在整张图上都有定义（透明处也是邻近色阶的颜色），
双线性采样不会在轮廓上带出黑边。硬边用 SS 倍超采样后在线性空间盒式平均，边缘只有一个纹素的过渡。
随机数全部来自整数哈希（不依赖 numpy 的随机数发生器版本），同一份代码重跑逐字节一致。
"""
from __future__ import annotations

import numpy as np

SS = 4  # 超采样倍数（每个方向）

# 冰元素色槽（code/threejs/palette.js PALETTE.ice）与光元素（PALETTE.light），sRGB 十六进制
# 刀身四色：近白（ice core）· 细亮丝（hi）· 本色（比 ice main 0x5CC8FF 深一点：正午的天是浅蓝，原色贴上去分不开）· 深色（main 与 accent 之间）· 描边（比 accent 再暗）
ICE = {"core": 0xF2FBFF, "hi": 0xB6E7FF, "main": 0x49B4FB, "deep": 0x2459D6, "line": 0x16309A}
GOLD = {"core": 0xFFFAE6, "main": 0xFFD46B}


def lin(hex_: int) -> np.ndarray:
    c = np.array([(hex_ >> 16) & 255, (hex_ >> 8) & 255, hex_ & 255], dtype=np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def srgb8(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    s = np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055)
    return np.floor(s * 255.0 + 0.5).astype(np.uint8)


def hash01(i: np.ndarray, seed: int) -> np.ndarray:
    """整数 → [0, 1)。32 位整数混合，逐元素确定。"""
    x = (i.astype(np.int64) & 0xFFFFFFFF).astype(np.uint64)
    x = (x * np.uint64(0x9E3779B1) + np.uint64((seed * 0x85EBCA6B + 0x1234567) & 0xFFFFFFFF)) & np.uint64(0xFFFFFFFF)
    x ^= x >> np.uint64(15)
    x = (x * np.uint64(0x2C1B3C6D)) & np.uint64(0xFFFFFFFF)
    x ^= x >> np.uint64(12)
    x = (x * np.uint64(0x297A2D39)) & np.uint64(0xFFFFFFFF)
    x ^= x >> np.uint64(15)
    return x.astype(np.float64) / 4294967296.0


def spikes(v: np.ndarray, freq: float, seed: int, sharp: float = 0.8, gate: float = 0.0) -> np.ndarray:
    """一排尖齿：v 方向每 1/freq 一格，每格一个随机高度的三角形尖峰（峰的位置不居中），返回 0..1。gate > 0 时只留随机数超过 gate 的格。"""
    x = v * freq
    k = np.floor(x)
    f = x - k
    height = hash01(k, seed)
    peak = 0.25 + 0.5 * hash01(k, seed + 101)
    p = np.where(f < peak, f / peak, (1.0 - f) / (1.0 - peak))
    out = height * np.clip(p, 0.0, 1.0) ** sharp
    if gate > 0:
        out = np.where(hash01(k, seed + 202) > gate, out, 0.0)
    return out


def grid(w: int, h: int) -> tuple[np.ndarray, np.ndarray]:
    """超采样网格的 (u, v)：u 向右 0..1，v 第 0 行 = 1（刀尖）。"""
    u = (np.arange(w * SS) + 0.5) / (w * SS)
    v = 1.0 - (np.arange(h * SS) + 0.5) / (h * SS)
    return np.meshgrid(u, v)


def down(a: np.ndarray) -> np.ndarray:
    h, w = a.shape[0] // SS, a.shape[1] // SS
    return a.reshape(h, SS, w, SS, *a.shape[2:]).mean(axis=(1, 3))


def pack_rgba(color_lin: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """超采样的线性颜色（处处有定义）与不透明度 → RGBA8（直通 sRGB + 线性 A）。"""
    c = down(color_lin)
    a = down(alpha)
    out = np.empty(a.shape + (4,), dtype=np.uint8)
    out[..., :3] = srgb8(c)
    out[..., 3] = np.floor(np.clip(a, 0, 1) * 255.0 + 0.5).astype(np.uint8)
    return out


EDGE_OUT = 0.962  # 刀尖一侧的轮廓线（留一点边：网格边缘没有抗锯齿，轮廓放在贴图里才有）
EDGE_IN = 0.035

# 和配方对齐的量（code/threejs/recipes/slash-core.js SLASH；改了那边这里要跟着改、重新出图）：
# 挥砍 0.18 s 扫 190°，三层寿命 body 0.24 / inner 0.18 / gold 0.13 s（每刀按 role 同比例缩放）。挥砍段里带子的年龄按扫过的弧长记，
# 所以年龄比例 u 和「离带头多少度」成正比：u = 度数 / 190 × 0.18 / 寿命。
SWEEP_S, SWEEP_DEG = 0.18, 190.0
LIFE = {"body": 0.24, "inner": 0.18, "gold": 0.13}
# 刀头收尖（SLASH.headDeg）：带头不是一条垂直于刀路的平边，从刀尖一侧起、往后 HEAD_DEG 度长到满宽。指数 > 1：先是贴着刀尖的一根细尖，
# 越往后开得越快 —— 前缘是一道往里弯的弧（月牙的角），不是一条直的斜线（指数 0.8 试过：是一道近似笔直的斜切，仍然像剪出来的）
HEAD_DEG, HEAD_POW = 34.0, 1.5


def head_u(layer: str, deg: float = HEAD_DEG) -> float:
    """离带头 deg 度处的年龄比例 u（挥砍段）。"""
    return deg / SWEEP_DEG * SWEEP_S / LIFE[layer]


def head_open(u: np.ndarray, layer: str = "body") -> np.ndarray:
    """刀身坐标里，年龄 u 处带子已经「开」到的 v：这一列只有 v 大于它的部分看得见。u = 0 时是刀尖（EDGE_OUT），到 HEAD_DEG 度处降到 EDGE_IN（满宽）。"""
    return EDGE_OUT - (EDGE_OUT - EDGE_IN) * np.clip(u / head_u(layer), 0.0, 1.0) ** HEAD_POW



def body_cut_base(vn: np.ndarray) -> np.ndarray:
    """每一行熄灭年龄的基线（不带齿）：靠刀根的 0.22、靠刀尖的 0.94。柔光层照它提前收（glow）。"""
    return 0.22 + 0.72 * vn ** 1.3


def body(w: int, h: int) -> np.ndarray:
    """赛璐璐刀身。"""
    u, v = grid(w, h)
    vn = np.clip(v / EDGE_OUT, 0.0, 1.0)
    # 每一行的熄灭年龄：靠里的早、靠刀尖的晚。配方按扫过的弧长给带子记年龄（T1-blade-slash.js _feed），挥完那一刻 u = 0 … 0.75 沿弧铺开，
    # 这条边界就是刀光尾巴的轮廓：大齿（每 1/7 一格）是几片长短不齐的羽，中齿（每 1/15 一格，只留一半）是羽尖的分叉，几道深缺口把尾巴分成几片；
    # 不加更细的齿：尾巴尖上只剩靠刀尖的几行，细齿在那里是一排锯齿（第 3 版看到的）。
    # 齿的幅度越靠刀尖越大（刀根一侧早早就熄了，边缘保持干净）
    cut = (body_cut_base(vn)
           + 0.22 * (0.35 + 0.65 * vn) * (spikes(v, 7.0, 11, sharp=1.0) - 0.40)
           + 0.10 * vn * (spikes(v, 15.0, 23, sharp=1.2, gate=0.5) - 0.15)
           - 0.28 * vn * spikes(v, 11.0, 37, sharp=3.0, gate=0.6) * (1.0 - vn ** 6))
    cut = np.clip(cut, 0.03, 0.985)
    # 刀头斜切：每一列只画 v 大于 head_open(u) 的部分（带头从刀尖往后斜着开到满宽）
    opened = head_open(u)
    alpha = ((u < cut) & (v < EDGE_OUT) & (v > EDGE_IN) & (v > opened)).astype(np.float64)
    # 色阶一：刀尖一圈近白，随年龄收窄到没有（下沿只有几个稀疏的小齿）
    rim0 = EDGE_OUT - 0.17
    white_until = 0.82 * np.clip((v - rim0) / (EDGE_OUT - rim0), 0.0, 1.0) ** 1.1 + 0.06 * (spikes(v, 19.0, 53, gate=0.5) - 0.2)
    white = (v > rim0) & (u < white_until)
    # 斜切的那条前缘也是近白的一道（刀锋）：靠刀尖和外圈的白连成一片（宽 0.18），往刀根收到 0.07
    front = (v - opened) < (0.07 + 0.11 * (opened - EDGE_IN) / (EDGE_OUT - EDGE_IN))
    white |= front & (u < head_u("body"))
    # 色阶三：深色从刀根往刀尖漫（每一行过了这个年龄变深色），边界是几道大的斜齿
    deep_from = 0.92 * np.clip((v - 0.20) / 0.62, 0.0, 1.0) ** 1.15 + 0.16 * vn * (spikes(v, 6.0, 71, sharp=1.0) - 0.40)
    deep = u > deep_from
    # 细亮丝：本色带里几根细线，长短不一
    hair = (spikes(v, 21.0, 97, sharp=5.0, gate=0.5) > 0.42) & (u < 0.18 + 0.5 * hash01(np.floor(v * 21.0), 131)) & (v < rim0)
    c_core, c_hi, c_main, c_deep = lin(ICE["core"]), lin(ICE["hi"]), lin(ICE["main"]), lin(ICE["deep"])
    color = np.empty(u.shape + (3,), dtype=np.float64)
    color[...] = c_main
    color[deep] = c_deep
    color[hair & ~deep] = c_hi
    color[white] = c_core
    # 描边（赛璐璐的勾线，亮场景里靠它把刀光从背景上分出来）：刀尖外沿一圈，和「快要熄灭的那一段」（熄灭边界往头部方向 0.045 的年龄）
    color[(v > EDGE_OUT - 0.032) | (u > cut - 0.045)] = lin(ICE["line"])
    return pack_rgba(color, alpha)


def edge(w: int, h: int) -> np.ndarray:
    """刀尖亮线（加法层）：主线 + 两根细丝，由粗收尖。"""
    u, v = grid(w, h)
    color = np.empty(u.shape + (3,), dtype=np.float64)
    color[...] = lin(GOLD["main"])
    alpha = np.zeros(u.shape, dtype=np.float64)
    lines = [  # (中心 v, 头部半宽, 熄灭年龄, 收尖指数, 有白芯)
        (0.76, 0.150, 0.96, 0.85, True),
        (0.40, 0.050, 0.62, 1.0, False),
        (0.19, 0.034, 0.40, 1.0, False),
    ]
    grow = np.clip(u / head_u("gold", 10.0), 0.0, 1.0) ** 0.6  # 带头 10° 里从 0 长到满粗：亮线的头也是尖的，不是一截平头
    for vc, half, until, pw, hot in lines:
        th = half * np.clip(1.0 - u / until, 0.0, 1.0) ** pw * grow
        d = np.abs(v - vc)
        inside = d < th
        alpha[inside] = 1.0
        if hot:
            color[inside & (d < th * 0.42)] = lin(GOLD["core"])
    return pack_rgba(color, alpha)


# 柔光层和刀身的对应关系（slash-core.js SLASH.layers）：柔光层宽 0.5、外沿比刀尖往里收 0.22，刀身宽 0.8 —— 柔光的 v 0 … 1 对着刀身的 v 0.1 … 0.725；
# 寿命 0.18 s 对 0.24 s（每刀按 role 同比例缩放）
GLOW_V0, GLOW_V1 = (0.8 - 0.22 - 0.5) / 0.8, (0.8 - 0.22) / 0.8
GLOW_LIFE_RATIO = LIFE["body"] / LIFE["inner"]


def glow(w: int, h: int) -> np.ndarray:
    """内层柔光（加法层）：白色，A = 强度。四边都收到 0。
    每一行按刀身那一行的熄灭年龄（不带齿的那条基线）提前一点收到 0：柔光只叠在刀身还在的地方，
    不然刀身的尾巴熄了、柔光还亮着，尾巴下面会挂一片脱开的淡影（第 7 版看到的）。
    带头一侧同理：跟着刀身的斜切晚一点亮起来，不在刀身还没开到的地方先亮。"""
    u, v = grid(w, h)
    vb = GLOW_V0 + (GLOW_V1 - GLOW_V0) * v
    until = 0.86 * GLOW_LIFE_RATIO * body_cut_base(np.clip(vb / EDGE_OUT, 0.0, 1.0))
    g = np.clip(1.0 - u / until, 0.0, 1.0) ** 1.3 * np.exp(-((v - 0.70) / 0.24) ** 2)
    g *= np.clip(v / 0.14, 0.0, 1.0) * np.clip((1.0 - v) / 0.10, 0.0, 1.0)
    # 刀身这一行在 u_open 处才开出来（head_open 的反函数，换成柔光层自己的年龄比例）
    u_open = head_u("inner") * np.clip((EDGE_OUT - vb) / (EDGE_OUT - EDGE_IN), 0.0, 1.0) ** (1.0 / HEAD_POW)
    g *= np.clip((u - u_open - 0.015) / 0.06, 0.0, 1.0)
    color = np.ones(u.shape + (3,), dtype=np.float64)
    return pack_rgba(color, g)


TEXTURES = {
    # 文件名: (生成函数, 宽, 高)
    "slash_body_1024.png": (body, 1024, 256),
    "slash_body_512.png": (body, 512, 128),
    "slash_edge_512.png": (edge, 512, 64),
    "slash_edge_256.png": (edge, 256, 32),
    "slash_glow_128.png": (glow, 128, 32),
}


def build() -> dict[str, np.ndarray]:
    return {name: fn(w, h) for name, (fn, w, h) in TEXTURES.items()}
