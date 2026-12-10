#!/usr/bin/env python3
"""shield.py —— D4「护盾受击」的贴图，全部用代码生成（不用外部素材、不用 AI 生图），pack.py 调用。

  ink_puff   墨烟图集（数据贴图，2 × 2 格，每格一团，wrap = clamp）。C07 格挡精防档的暗层（XSXB parry 的 ink smoke）：
             每团是域扭曲分形噪声 × 不规则径向衰减，边缘拖出几缕卷须，四团的长宽比、朝向、卷须方向各不相同（不是四个一样的圆团）：
               R 浓淡：团心浓、边缘和卷须淡（墨烟的明暗层次）
               G 团块受光：噪声高度场沿「左上 → 右下」的方向导数（凸起处朝光一侧亮），叠一层由上往下的渐变
               B 侵蚀键：边缘低、团心高、混一层细噪声 —— 运行时阈值随寿命升高，墨烟从边缘往里被吃掉、碎成几缕再没掉
               A 覆盖度：软边（边缘 2–3 个纹素过渡），格边留 8% 白边（mipmap 不串格）
所有随机数来自整数哈希（与 slash.py / dissolve.py 同一个 hash01），同一份代码重跑逐字节一致；128 的小图从同一组参数按 64 px 一格重新生成。
"""
from __future__ import annotations

import numpy as np

from slash import hash01  # 同一个整数哈希
from dissolve import _fbm, _norm  # 周期梯度噪声与分位归一

PUFFS = 4
PUFF_COLS = 2


def _puff_params(i: int) -> dict:
    h = lambda k: float(hash01(np.array([i * 131 + k]), 7001)[0])  # noqa: E731
    return {
        "elong": 1.0 + 0.45 * h(0),          # 长宽比
        "rot": h(1) * np.pi,
        "warp": 0.22 + 0.12 * h(2),          # 域扭曲量
        "tendril_a": h(3) * 2 * np.pi,       # 主卷须方向
        "tendril_n": 2 + int(h(4) * 3),      # 卷须条数 2..4
        "lobes": 3 + int(h(5) * 3),          # 轮廓起伏的瓣数
        "lobe_amp": 0.12 + 0.1 * h(6),
        "seed": 7300 + i * 29,
    }


def puff_cell(cell: int, i: int) -> np.ndarray:
    """一格墨烟：RGBA float（R 浓淡、G 受光、B 侵蚀键、A 覆盖），cell × cell。噪声场按 256 px 一格的参数取样，128 / 64 只是采样密度不同。"""
    p = _puff_params(i)
    t = (np.arange(cell) + 0.5) / cell
    u, v = np.meshgrid(t, t)
    x, y = u * 2 - 1, -(v * 2 - 1)
    c, s = np.cos(p["rot"]), np.sin(p["rot"])
    xr, yr = c * x + s * y, -s * x + c * y
    lx, ly = xr, yr * p["elong"]
    # 域扭曲：两套低频噪声把坐标推歪，团块轮廓不再是圆
    wx = _fbm(u, v, 3, 3, p["seed"] + 1)
    wy = _fbm(u, v, 3, 3, p["seed"] + 2)
    qx, qy = lx + p["warp"] * wx * 2, ly + p["warp"] * wy * 2
    rho = np.hypot(qx, qy)
    phi = np.arctan2(qy, qx)
    # 轮廓：几瓣起伏 + 朝卷须方向拉长的几缕
    lobe = 1 + p["lobe_amp"] * np.cos(p["lobes"] * phi + 6.28 * float(hash01(np.array([i]), 7100)[0]))
    tend = np.zeros_like(phi)
    for k in range(p["tendril_n"]):
        a = p["tendril_a"] + k * (2 * np.pi / p["tendril_n"]) + (float(hash01(np.array([i * 7 + k]), 7200)[0]) - 0.5) * 0.9
        dphi = np.angle(np.exp(1j * (phi - a)))
        tend += np.exp(-(dphi / 0.22) ** 2) * (0.25 + 0.2 * float(hash01(np.array([i * 7 + k]), 7250)[0]))
    radius = 0.7 * lobe * (1 + tend)
    detail = _fbm(u + 0.15 * wx, v + 0.15 * wy, 5, 4, p["seed"] + 3, gain=0.6)
    shape = 1 - rho / radius + 0.45 * detail
    # 覆盖度：宽软边（卷须和边缘是半透明的几缕，不是剪出来的硬边）
    a = np.clip(shape / 0.55, 0, 1)
    a = a * a * (3 - 2 * a)
    # 格边留白：离格边 8% 以内强制透明（软过渡）
    edge = np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v))
    a *= np.clip((edge - 0.03) / 0.06, 0, 1)
    dens = np.clip(shape / 0.9, 0, 1) ** 0.7 * a
    # 受光：低频高度场（团块级的鼓包，不是岩石的细凹凸）沿光向的方向导数 + 由上往下的渐变
    hgt = 0.7 * _fbm(u + 0.1 * wx, v + 0.1 * wy, 2, 3, p["seed"] + 4, gain=0.45) + 0.8 * np.clip(shape, 0, 1)
    gy, gx = np.gradient(hgt)
    lit = -(gx * 0.7 - gy * 0.7) * cell / 3.0
    light = np.clip(0.5 + lit + 0.22 * y, 0, 1)
    fine = _norm(_fbm(u, v, 10, 3, p["seed"] + 5, gain=0.6))
    key = np.clip(0.7 * np.clip(shape / 0.9, 0, 1) + 0.3 * fine, 0, 1)
    return np.stack([dens, light * (a > 0) + (a <= 0) * 0.5, key * (a > 0), a], axis=-1)


def puffs_png(size: int) -> np.ndarray:
    cell = size // PUFF_COLS
    out = np.zeros((size, size, 4), dtype=np.float64)
    for i in range(PUFFS):
        r, c = divmod(i, PUFF_COLS)
        out[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell] = puff_cell(cell, i)
    return np.floor(np.clip(out, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)


TEXTURES = {
    # 文件名: (生成函数, 边长)
    "ink_puff_2x2_256.png": (puffs_png, 256),
    "ink_puff_2x2_128.png": (puffs_png, 128),
}


def build() -> dict[str, np.ndarray]:
    return {name: fn(n) for name, (fn, n) in TEXTURES.items()}


if __name__ == "__main__":  # 调试：python shield.py <目录> 把图写出去看
    import sys
    from pathlib import Path

    from PIL import Image

    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")
    out.mkdir(parents=True, exist_ok=True)
    for name, arr in build().items():
        Image.fromarray(arr, "RGBA").save(out / name)
        print(name, arr.shape)
