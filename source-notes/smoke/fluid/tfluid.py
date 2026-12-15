"""用法（仓库根）：python source-notes/smoke/fluid/tfluid.py <T_全量秒数>
T_流体 推算（ART-FLUID-CORE 第 4 段第 7 项）：按设计书 §14 各节断言估 seek 次数 × 每次 seek 步数 ÷ 吞吐 + 固定开销；实时段按实际秒数。
seek 从 0 重放（lab.js seek：director.reset 后 advance(t/STEP)），所以每次 seek 的步数 = t × 60。
吞吐取 S-F11 修正值（fluid.html perf，n = 600，单 tile 同步，读回不计入）：WebGPU 每步每 sim high 1.07 / med 0.67 / low 0.42 ms（D9 火盆 2.0 × 2.3，最贵的场景，所有 sim 都按它算，偏保守）；
WebGL 0.18 / 0.10 / 0.074 ms。非流体部分每步另加 0.5 ms；每取一帧（渲染 + 截图 + 读数）0.35 s；每次 lab.open 4 s（含流体 warm 编译）。"""
import json, sys
FLUID_MS = {"high": 1.07, "med": 0.67, "low": 0.42}   # WebGPU 是慢的一边，两后端项都按它算
OTHER_MS = 0.5
FRAME_S = 0.35
LOAD_S = 4.0

def seeks(n, t, sims, tier="high"):
    steps = t * 60
    return n * (steps * (FLUID_MS[tier] * sims + OTHER_MS) / 1000 + FRAME_S)

def sec_d9():
    s = {}
    s["load+console 两后端"] = 2 * LOAD_S
    s["三档 info + 金标 6 时刻 × 3 档 × 2 后端"] = 6 * LOAD_S + sum(seeks(6 * 2, 3.3, 2, t) for t in ("high", "med", "low"))
    s["环 2.4–2.9 s：默认机位 + orbit 每 45° × 6 帧 + script=0 对照"] = 10 * LOAD_S + seeks(9 * 6 + 6, 2.65, 2)
    s["阵风两窗 17 帧 × 暗场 / 正午"] = 2 * LOAD_S + seeks(17 * 2, 5.3, 2)
    s["惯性两窗 × 两种 layers × high / med + carry0 + low 横扫"] = 6 * LOAD_S + seeks(2 * (12 * 2 + 12), 4.6, 2) + seeks(5, 1.4, 1, "low")
    s["出口 30 帧 × (layers 帧 + 干净帧) × 暗场 / 正午"] = 4 * LOAD_S + seeks(30 * 2 * 2, 4.5, 2)
    s["接力 9 帧 × 暗场 / 正午"] = seeks(9 * 2, 4.0, 2)
    s["火读得出热 + 细节 三档 × 暗场 / 正午 × 3 帧（+ 干净帧）"] = 6 * LOAD_S + sum(seeks(2 * 3 * 2, 3.9, 2, t) for t in ("high", "med", "low"))
    s["站位：3 机位 × 每 0.05 s 全程（一次步进重放、只读四边形）"] = 3 * LOAD_S + 3 * (480 * (2 * FLUID_MS["high"] + OTHER_MS) / 1000 + 480 * 0.02)
    s["layers 开关 3 时刻 × 2 种 × URL / 运行时"] = 6 * LOAD_S + seeks(3 * 2 * 2, 4.7, 2)
    s["运行中换档 两后端（实时约 4.5 s）"] = 2 * (LOAD_S + 4.5 + 3 * FRAME_S)
    s["边缘 3% / 地面直边 / orbit 无薄片 / iso / top"] = 3 * LOAD_S + seeks(3 + 8 + 4, 3.0, 2)
    s["8 s / 16 s 接缝（帧间差 p95，约 10 帧）"] = seeks(10, 12.0, 2)
    s["闪光矩阵 18 组 × ≥ 8 s 实时（主后端）"] = 18 * (LOAD_S + 8.5)
    s["高亮峰值 中景 / 近景 / 正午（实时 8 s）"] = 3 * (LOAD_S + 8.5)
    s["overdraw 三档 × 6 帧"] = 3 * LOAD_S + sum(seeks(6, 4.0, 2, t) for t in ("high", "med", "low"))
    s["首播最长帧 + 同页 seek 两次 / 实时 3 s 后 seek + 确定性 12 次"] = 2 * LOAD_S + 8.5 + 3 + seeks(3 + 12, 3.3, 2)
    return s

def generic(name, sims, loads, frames, t_avg, realtime, flash_groups):
    s = {}
    s[f"{name} 载入 / 三档 / 金标 / 读数帧"] = loads * LOAD_S + seeks(frames, t_avg, sims)
    s[f"{name} 实时段"] = realtime
    s[f"{name} 闪光矩阵 {flash_groups} 组"] = flash_groups * (LOAD_S + 8.5)
    return s

def main():
    t_full = float(sys.argv[1]) if len(sys.argv) > 1 else 0.0
    d9 = sec_d9()
    # D10：一张大水面（high 240 × 96，按火盆单 sim 计）；读数帧：泡沫 / 木棍 / 环波 / nowater / iso / top / 三档 / 金标 / 正午
    d10 = generic("D10", 1, 16, 140, 4.5, 3 + 8.5, 6)
    # D11：头 + 爆燃两 sim；节拍、交接 3 帧、膨胀、爆燃宽度、烟团、compare、出口、接力、三档、金标、连放
    d11 = generic("D11", 2, 18, 160, 2.5, 3 + 8.5 * 2, 6)
    # D12：电离烟小 sim（low 关）；闪光矩阵 3 seed × 3 gap × 3 机位 = 27 组 + 减闪
    d12 = generic("D12", 1, 14, 110, 2.0, 3 + 8.5, 28)
    # D13：CPU 尾流 + 尘卷 GPU sim；剪影窗、转动（相邻帧）、碎屑、色阶、三档、金标
    d13 = generic("D13", 2, 14, 150, 4.9, 3 + 8.5, 6)
    out = {}
    for k, s in (("D9", d9), ("D10", d10), ("D11", d11), ("D12", d12), ("D13", d13)):
        out[k] = {"total_s": round(sum(s.values()), 1), "items": {a: round(b, 1) for a, b in s.items()}}
    t_fluid = sum(v["total_s"] for v in out.values())
    caps = 600 + 4 * 360
    out["T_fluid_s"] = round(t_fluid, 1)
    out["T_fluid_by_caps_s"] = caps
    out["T_full_s"] = t_full
    out["sum_estimate_s"] = round(t_full + t_fluid, 1)
    out["sum_caps_s"] = round(t_full + caps, 1)
    out["threshold_4590"] = 4590
    out["threshold_6120"] = 6120
    print(json.dumps(out, ensure_ascii=False, indent=1))

main()
