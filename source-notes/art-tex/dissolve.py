#!/usr/bin/env python3
"""dissolve.py —— D3「溶解消失」的两套贴图，全部用代码生成（不用外部素材、不用 AI 生图），pack.py 调用。

  dissolve_noise   溶解噪声（数据贴图，四方连续，wrap = repeat）。运行时按物体空间三向投影采样，CPU 端（发射灰烬找溶解边）用同一份字节双线性采样：
                   R 溶解前沿：轻度域扭曲的分形噪声（3 个八度，大块起伏为主），决定「哪里先烧穿」
                   G 裂纹：周期 Worley 的 F2 − F1（胞边 = 0，胞心 = 1），烧焦区里发暗光的裂缝、前沿上的碎边
                   B 细颗粒：高频分形噪声，溶解边的毛刺与边缘光的闪烁
                   A 255
  ash_flakes       灰烬碎片图集（数据贴图，4 × 4 格，每格一片，wrap = clamp）。每片是不规则多边形（5–8 个顶点、边上有撕裂的毛刺，
                   有的被咬掉一口、有的中间有洞），长宽比、大小、朝向各不相同 —— 不对称、不圆，不会读成花瓣或雪花：
                   R 烧边：离边缘越近越接近 1（刚从溶解边掉下来时这一圈还亮着）
                   G 颗粒：0.55–1 的明暗起伏（灰的质感）
                   B 折痕受光：沿一条随机折线一侧亮一侧暗（碎片翻转时换面，读出厚度）
                   A 覆盖度（4 倍超采样后盒式平均，边缘一个纹素过渡）
所有随机数来自整数哈希（与 slash.py 同一个 hash01），同一份代码重跑逐字节一致；128 的小图从同一组参数重新生成（噪声是 256 的 2 × 2 盒式平均）。
"""
from __future__ import annotations

import numpy as np

from slash import hash01  # 同一个整数哈希（不依赖 numpy 随机数发生器的版本）

SS = 4  # 碎片图集的超采样倍数


# ---------------------------------------------------------------------------
# 四方连续噪声
# ---------------------------------------------------------------------------

def _grad_noise(u: np.ndarray, v: np.ndarray, period: int, seed: int) -> np.ndarray:
    """周期 period 的二维梯度噪声（Perlin 式，五次插值），u、v 以整张图为 1 个周期。返回约 −0.7..0.7。"""
    x, y = u * period, v * period
    x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = x - x0, y - y0

    def g(ix, iy):
        idx = (ix % period) + (iy % period) * period
        a = hash01(idx, seed) * (2.0 * np.pi)
        return np.cos(a), np.sin(a)

    def dot(ix, iy, dx, dy):
        gx, gy = g(ix, iy)
        return gx * dx + gy * dy

    n00 = dot(x0, y0, fx, fy)
    n10 = dot(x0 + 1, y0, fx - 1, fy)
    n01 = dot(x0, y0 + 1, fx, fy - 1)
    n11 = dot(x0 + 1, y0 + 1, fx - 1, fy - 1)
    fu = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    fv = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
    return (n00 + (n10 - n00) * fu) + ((n01 + (n11 - n01) * fu) - (n00 + (n10 - n00) * fu)) * fv


def _fbm(u: np.ndarray, v: np.ndarray, period: int, octaves: int, seed: int, gain: float = 0.5) -> np.ndarray:
    out = np.zeros_like(u)
    amp, total = 1.0, 0.0
    for o in range(octaves):
        out += amp * _grad_noise(u, v, period * (2 ** o), seed + 17 * o)
        total += amp
        amp *= gain
    return out / total


def _worley_edge(u: np.ndarray, v: np.ndarray, cells: int, seed: int) -> np.ndarray:
    """周期 Worley：F2 − F1（以胞的边长为单位）。胞边 0，胞心大约 0.3–0.5。"""
    x, y = u * cells, v * cells
    cx, cy = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    f1 = np.full(u.shape, 9.0)
    f2 = np.full(u.shape, 9.0)
    for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
            ix, iy = cx + ox, cy + oy
            idx = (ix % cells) + (iy % cells) * cells
            px = ix + 0.1 + 0.8 * hash01(idx, seed)
            py = iy + 0.1 + 0.8 * hash01(idx, seed + 1)
            d = np.hypot(x - px, y - py)
            f2 = np.where(d < f1, f1, np.minimum(f2, d))
            f1 = np.minimum(f1, d)
    return f2 - f1


def _norm(a: np.ndarray, lo: float = 1.0, hi: float = 99.0) -> np.ndarray:
    p0, p1 = np.percentile(a, lo), np.percentile(a, hi)
    return np.clip((a - p0) / max(p1 - p0, 1e-9), 0.0, 1.0)


def noise_field(size: int = 256) -> np.ndarray:
    """溶解噪声的三个通道（float，0..1），size × size，第 0 行是图的上边。"""
    t = (np.arange(size) + 0.5) / size
    u, v = np.meshgrid(t, t)
    # R：轻度域扭曲的分形噪声（3 个八度）。扭曲量是另两套周期噪声，结果仍四方连续。
    # 八度少、细节弱：溶解前沿是这张图的等值线，细节一多等值线就碎成满身的小岛（第 1 版看到的「电网」）
    wx = _fbm(u, v, 2, 2, 101)
    wy = _fbm(u, v, 2, 2, 202)
    r = _fbm(u + 0.08 * wx, v + 0.08 * wy, 3, 3, 303, gain=0.45)
    # G：裂纹。胞边被一层低频噪声扭弯，裂缝不是直线
    gx = _fbm(u, v, 5, 2, 404)
    gy = _fbm(u, v, 5, 2, 505)
    e = _worley_edge(u + 0.035 * gx, v + 0.035 * gy, 7, 606)
    g = np.clip(e / 0.32, 0.0, 1.0) ** 0.8
    # B：细颗粒
    b = _fbm(u, v, 16, 3, 707, gain=0.55)
    return np.stack([_norm(r), g, _norm(b)], axis=-1)


def noise_png(size: int) -> np.ndarray:
    """RGBA8。128 的小图是 256 的 2 × 2 盒式平均（两档采样到的是同一张场，低档更糊）。"""
    f = noise_field(256)
    k = 256 // size
    if k > 1:
        f = f.reshape(size, k, size, k, 3).mean(axis=(1, 3))
    out = np.empty((size, size, 4), dtype=np.uint8)
    out[..., :3] = np.floor(np.clip(f, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    out[..., 3] = 255
    return out


# ---------------------------------------------------------------------------
# 灰烬碎片
# ---------------------------------------------------------------------------

FLAKES = 16
FLAKE_COLS = 4


def _flake_params(i: int) -> dict:
    h = lambda k: float(hash01(np.array([i * 97 + k]), 9001)[0])  # noqa: E731
    n = 5 + int(h(0) * 4)  # 5..8 个顶点
    # 顶点角度：随机间隔（不均分），半径 0.5..1，个别顶点特别长 → 尖角
    gaps = np.array([0.4 + h(10 + j) for j in range(n)])
    ang = np.cumsum(gaps / gaps.sum() * 2 * np.pi) + h(1) * 2 * np.pi
    rad = np.array([0.5 + 0.5 * h(30 + j) for j in range(n)])
    spike = int(h(2) * n)
    rad[spike] = min(1.0, rad[spike] + 0.25)
    return {
        "n": n, "ang": ang, "rad": rad,
        "size": 0.62 + 0.3 * h(3),          # 占格子半宽的比例（留边）
        "elong": 1.0 + 1.5 * h(4) ** 1.3,    # 长宽比
        "rot": h(5) * np.pi,
        "jag": 0.05 + 0.07 * h(6),           # 撕裂毛刺幅度
        "bite": h(7) < 0.35, "bite_a": h(8) * 2 * np.pi, "bite_r": 0.35 + 0.25 * h(9),
        "hole": h(50) < 0.25, "hole_x": (h(51) - 0.5) * 0.4, "hole_y": (h(52) - 0.5) * 0.4, "hole_r": 0.1 + 0.08 * h(53),
        "fold": h(60) * np.pi, "fold_off": (h(61) - 0.5) * 0.5,
        "seed": 9100 + i * 13,
    }


def _boundary(phi: np.ndarray, p: dict) -> np.ndarray:
    """多边形在角度 phi 处的边界半径（相邻顶点之间沿直线插值），加撕裂毛刺。"""
    ang = np.mod(p["ang"], 2 * np.pi)
    order = np.argsort(ang)
    ang, rad = ang[order], p["rad"][order]
    ang_ext = np.concatenate([ang - 2 * np.pi, ang, ang + 2 * np.pi])
    rad_ext = np.concatenate([rad, rad, rad])
    ph = np.mod(phi, 2 * np.pi)
    j = np.searchsorted(ang_ext, ph) - 1
    a0, a1 = ang_ext[j], ang_ext[j + 1]
    r0, r1 = rad_ext[j], rad_ext[j + 1]
    # 两顶点之间的直边：射线与线段求交（极坐标下的直线 r = r0 r1 sin(Δ) / (r0 sin(θ − a0) + r1 sin(a1 − θ))）
    d = a1 - a0
    num = r0 * r1 * np.sin(d)
    den = r0 * np.sin(ph - a0) + r1 * np.sin(a1 - ph)
    r = np.where(np.abs(den) > 1e-6, num / np.maximum(den, 1e-6), np.minimum(r0, r1))
    # 撕裂：两层周期毛刺（不同频率），幅度随片不同
    k1 = np.floor(ph / (2 * np.pi) * 29).astype(np.int64)
    k2 = np.floor(ph / (2 * np.pi) * 61).astype(np.int64)
    j1 = hash01(k1 % 29, p["seed"]) - 0.5
    j2 = hash01(k2 % 61, p["seed"] + 1) - 0.5
    return r * (1.0 + p["jag"] * (1.2 * j1 + 0.7 * j2))


def flake_cell(cell: int, i: int) -> np.ndarray:
    """一格碎片：RGBA float（R 烧边、G 颗粒、B 折痕受光、A 覆盖度），cell × cell。"""
    p = _flake_params(i)
    n = cell * SS
    t = (np.arange(n) + 0.5) / n * 2 - 1  # −1..1
    x, y = np.meshgrid(t, -t)
    c, s = np.cos(p["rot"]), np.sin(p["rot"])
    xr, yr = c * x + s * y, -s * x + c * y
    # 拉长：沿 xr 方向长，yr 方向短。整体尺寸按外接范围归一：最远的那个尖角落在格子半宽的 size 处（0.66–0.86，
    # 留出格边，碎片不会被格边切出直边），格子里的有效像素尽量多
    ph = np.linspace(0, 2 * np.pi, 2048, endpoint=False)
    bd = _boundary(ph, p) / np.sqrt(p["elong"])
    ex, ey = bd * np.cos(ph), bd * np.sin(ph) / p["elong"]
    reach = np.max(np.maximum(np.abs(c * ex - s * ey), np.abs(s * ex + c * ey)))
    sz = (0.66 + 0.2 * (p["size"] - 0.62) / 0.3) / reach
    lx = xr / sz
    ly = yr / sz * p["elong"]
    rho = np.hypot(lx, ly)
    phi = np.arctan2(ly, lx)
    bound = _boundary(phi, p) / np.sqrt(p["elong"]) * 1.0
    inside = rho < bound
    depth = np.clip(1.0 - rho / np.maximum(bound, 1e-6), 0.0, 1.0)  # 0 边缘 → 1 中心
    if p["bite"]:
        bx, by = 0.95 * np.cos(p["bite_a"]), 0.95 * np.sin(p["bite_a"])
        bd = np.hypot(lx - bx * 0.8, ly - by * 0.8)
        inside &= bd > p["bite_r"]
        depth = np.minimum(depth, np.clip((bd - p["bite_r"]) / 0.35, 0.0, 1.0))
    if p["hole"]:
        hd = np.hypot(lx - p["hole_x"], ly - p["hole_y"])
        hr = p["hole_r"] * (1 + 0.4 * (hash01(np.floor((np.arctan2(ly - p["hole_y"], lx - p["hole_x"]) + np.pi) / (2 * np.pi) * 11).astype(np.int64), p["seed"] + 5) - 0.5))
        inside &= hd > hr
        depth = np.minimum(depth, np.clip((hd - hr) / 0.25, 0.0, 1.0))
    # 格边留白（mipmap 不串格）：离格边 8% 以内强制透明（外接范围归一后碰不到这条线，只是保险）
    m = 0.92
    inside &= (np.abs(x) < m) & (np.abs(y) < m)
    a = inside.astype(np.float64)
    rim = np.clip(1.0 - depth / 0.32, 0.0, 1.0) ** 1.4 * a
    gu, gv = (x + 1) * 0.5, (y + 1) * 0.5
    grain = 0.55 + 0.45 * _norm(_fbm(gu, gv, 6, 3, p["seed"] + 7)) * a
    fx, fy = np.cos(p["fold"]), np.sin(p["fold"])
    fold = 0.5 + 0.45 * np.tanh(((lx * fx + ly * fy) - p["fold_off"]) / 0.35)
    rgba = np.stack([rim, grain * a + (1 - a) * 0.55, fold * a + (1 - a) * 0.5, a], axis=-1)
    return rgba.reshape(cell, SS, cell, SS, 4).mean(axis=(1, 3))


def flakes_png(size: int) -> np.ndarray:
    cell = size // FLAKE_COLS
    out = np.zeros((size, size, 4), dtype=np.float64)
    for i in range(FLAKES):
        r, c = divmod(i, FLAKE_COLS)
        out[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell] = flake_cell(cell, i)
    return np.floor(np.clip(out, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)


TEXTURES = {
    # 文件名: (生成函数, 边长)
    "dissolve_noise_256.png": (noise_png, 256),
    "dissolve_noise_128.png": (noise_png, 128),
    "ash_flakes_4x4_256.png": (flakes_png, 256),
    "ash_flakes_4x4_128.png": (flakes_png, 128),
}


def build() -> dict[str, np.ndarray]:
    return {name: fn(n) for name, (fn, n) in TEXTURES.items()}


if __name__ == "__main__":  # 调试：python dissolve.py <目录> 把四张图写出去看
    import sys
    from pathlib import Path

    from PIL import Image

    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")
    out.mkdir(parents=True, exist_ok=True)
    for name, arr in build().items():
        Image.fromarray(arr, "RGBA").save(out / name)
        print(name, arr.shape)
