#!/usr/bin/env python3
"""slam.py —— D5「落地冲击波」的贴图，全部用代码生成（不用外部素材、不用 AI 生图），pack.py 调用。

  toon_dust  卡通尘团图集（数据贴图，2 × 2 格，每格一团，wrap = clamp）。S2 卡通的扬尘：每团是 5–8 个大小不一的圆鼓包挤在一起
             （底边压平、顶上鼓起，像积云），轮廓干净；运行时按 G 分 3 档色阶上色（亮面 / 本色 / 暗面），所以是「有体积的色块」而不是平涂贴纸：
               R 厚度：各鼓包球冠高度的并（团心厚、边上薄），着色器拿它做边缘的半透明与暗面
               G 受光：球冠法线与「左上前方」光向的点积（鼓包各自有明暗交界线），再叠一层由上往下的渐变
               B 侵蚀键：离轮廓越远越高、混一层低频噪声 —— 运行时阈值随寿命升高，尘团从边缘往里一块块缩掉，最后碎成几小团
               A 覆盖度：轮廓内 1，边上 1.5 个纹素的抗锯齿过渡（卡通的硬边），格边留 6% 透明（mipmap 不串格）
所有随机数来自整数哈希（与 slash.py / shield.py 同一个 hash01），同一份代码重跑逐字节一致；128 的小图从同一组参数按 64 px 一格重新生成。
后处理：无（直接量化到 8 位，不抖动、不缩放）。
"""
from __future__ import annotations

import numpy as np

from slash import hash01  # 同一个整数哈希
from dissolve import _fbm  # 周期梯度噪声

PUFFS = 4
PUFF_COLS = 2


def _h(i: int, k: int, seed: int = 9100) -> float:
    return float(hash01(np.array([i * 97 + k]), seed)[0])


def _bumps(i: int) -> list[tuple[float, float, float]]:
    """一团的鼓包（中心 x、y（向上为正）、半径），格坐标 −1..1。底下一排压平、上面几个鼓起。"""
    n = 3 + int(_h(i, 0) * 3)
    out = []
    for k in range(n):
        a = (k + 0.3 * _h(i, 10 + k)) * 2 * np.pi / n + _h(i, 9) * 6.28
        rr = 0.26 + 0.2 * _h(i, 30 + k)
        x = np.cos(a) * rr * 1.2
        y = np.sin(a) * rr * 0.75 + 0.08
        r = 0.3 + 0.16 * _h(i, 50 + k)
        out.append((x, y, r))
    # 团心一个大鼓包（不留洞）；底座两个大鼓包把底边撑平
    out.append((0.04 * (_h(i, 72) - 0.5), 0.0, 0.34))
    out.append((-0.22 + 0.1 * _h(i, 70), -0.2, 0.36))
    out.append((0.24 - 0.1 * _h(i, 71), -0.22, 0.33))
    return out


def puff_cell(cell: int, i: int) -> np.ndarray:
    t = (np.arange(cell) + 0.5) / cell
    u, v = np.meshgrid(t, t)
    x, y = u * 2 - 1, -(v * 2 - 1)
    rot = (_h(i, 90) - 0.5) * 0.5
    c, s = np.cos(rot), np.sin(rot)
    xr, yr = c * x + s * y, -s * x + c * y
    # 轮廓微微起伏（不是几何圆拼出来的死板边）
    wob = 0.035 * _fbm(u, v, 4, 2, 9200 + i * 13)
    # 鼓包的球冠高度做平滑并（log-sum-exp）：相邻鼓包融成一团云，不是一堆石子；法线取合成高度场的梯度
    caps = []
    for (bx, by, br) in _bumps(i):
        dx, dy = xr - bx, yr - by
        r = br * 0.82
        caps.append(np.sqrt(np.clip(r * r - dx * dx - dy * dy, 0, None)))
    caps = np.stack(caps)
    k = 0.045
    height = k * np.log(np.sum(np.exp(caps / k), axis=0) - (len(caps) - 1))
    height = np.clip(height, 0, None)
    hy, hx = np.gradient(height, 2.0 / cell)
    nrm = np.sqrt(hx * hx + hy * hy + 1)
    nx, ny = -hx / nrm, hy / nrm  # 第 0 行在上：图像 y 向下，所以 y 分量取反号
    inside = height + wob * (height > 0)
    # 覆盖：球冠高度 > 0 的地方；边上 1.5 纹素过渡（高度对像素的梯度估计）
    gy, gx = np.gradient(inside)
    slope = np.maximum(np.hypot(gx, gy), 1e-4)
    a = np.clip(inside / (slope * 1.5), 0, 1)
    edge = np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v))
    a *= np.clip((edge - 0.02) / 0.04, 0, 1)
    hmax = max(float(inside.max()), 1e-6)
    thick = np.clip(inside / hmax, 0, 1)
    nz = 1 / nrm
    L = np.array([-0.5, 0.7, 0.42])
    L = L / np.linalg.norm(L)
    lit = nx * L[0] + ny * L[1] + nz * L[2]
    light = np.clip(0.42 + 0.55 * lit + 0.22 * yr, 0, 1)  # 底下暗一档（尘团压在地上的一面）
    noise = 0.5 + 0.5 * _fbm(u, v, 3, 3, 9300 + i * 7, gain=0.55)
    key = np.clip(0.62 * thick ** 0.7 + 0.38 * noise, 0, 1)
    on = a > 0
    return np.stack([thick * on, light * on + (~on) * 0.5, key * on, a], axis=-1)


def puffs_png(size: int) -> np.ndarray:
    cell = size // PUFF_COLS
    out = np.zeros((size, size, 4), dtype=np.float64)
    for i in range(PUFFS):
        r, c = divmod(i, PUFF_COLS)
        out[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell] = puff_cell(cell, i)
    return np.floor(np.clip(out, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)


TEXTURES = {
    # 文件名: (生成函数, 边长)
    "toon_dust_2x2_256.png": (puffs_png, 256),
    "toon_dust_2x2_128.png": (puffs_png, 128),
}


def build() -> dict[str, np.ndarray]:
    return {name: fn(n) for name, (fn, n) in TEXTURES.items()}


if __name__ == "__main__":  # 调试：python slam.py <目录> 把图写出去看
    import sys
    from pathlib import Path

    from PIL import Image

    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")
    out.mkdir(parents=True, exist_ok=True)
    for name, arr in build().items():
        Image.fromarray(arr, "RGBA").save(out / name)
        print(name, arr.shape)
