# 取证工作流

九种取证。每种写「通过 / 不通过 / 未测」和证据路径；未测不当通过。
下文的网址开关（`?forceWebGL=1`、`bg=` 等）和 `__lab.*` 控制台入口只有源码仓的演示页认，不随技能分发，加到别的网页上不起作用。
评自己的项目，先照第 1 节的表备好同义入口；缺哪个入口，靠它的那项取证就写「未测」。

## 1 录制规范

自己的项目要提供的入口（怎么触发自定：网址参数、调试菜单、控制台都行）：

| 入口 | 演示页写法 | 自己的项目要做到 | 用在 |
|---|---|---|---|
| 固定后端 | `forceWebGL=1` | 构造 `WebGPURenderer` 时传 `forceWebGL: true` | §1 §4 |
| 背景 | `bg=dark`、`bg=noon` | 同机位切暗场、正午 | §1 |
| 基线 | — | 同机位、同时长，特效不触发 | §1 §2 |
| 关界面 | `hud=0` | 隐藏全部界面 | §1 §3 |
| 锁档 | `tier=high`（或 med、low） | `director.setTier()`；取证时不用 auto | §1 §10 |
| 对照 | `hitfeel=off`、`reduced=flash,motion` | 震屏、顿帧置 0，`hit` 照发；`director.setSafety({ reducedFlash, reducedMotion })` | §1 §9 |
| 定时刻 | `t`、`seed`、`paused=1`、`__lab.seek()`、`__lab.replay()` | `director.reset(seed)` 后按 1/60 固定步推进到 t 秒再停住，不看墙钟 | §3 §4 |
| 读回比对 | `__lab.capture()`、`__lab.compare()` | 读回最终画面算哈希，两张逐像素比 | §3 §4 §10 |
| 实时读数 | `__lab.stats()`、`__lab.meterPeaks()` | `director.stats()`；高亮、闪光、全屏警报用 game-vfx-add 的 `examples/threejs/meters.js`（`VfxMeter`） | §5 §8 §9 |
| overdraw | `meter=overdraw`、`__lab.overdraw` | game-vfx-add 的 `examples/threejs/overdraw.js`（`OverdrawMeter`） | §7 |
| 流体伪彩 | `view=sim` | 面片改用 game-vfx-add 的 `examples/threejs/fluid/fluid-material.js`（`fluidDebugMaterial`） | §10 |

- 帧率 60 fps，分辨率不低于 960 × 540，全程不缩放窗口。
- 固定后端：`?forceWebGL=1` 走 WebGL2，保证换机可重录（`backend=webgl` 是别名）。
- 至少三段：暗场（`bg=dark`）、正午（`bg=noon`）、VFX 不触发的基线（同机位、同时长）。
- 对照段（按需）：打击感 OFF（`hitfeel=off`，`hit` 事件照发，震屏、顿帧置 0）；减闪减动（`reduced=flash,motion`）。
- 录屏时关 HUD（`hud=0`），否则白色 HUD 字会被算进高亮占比。
- 文件命名：`<特效>_<后端>_<档位>_<seed>_<背景>[_<对照>].mp4`，例如 `D1_webgl2_high_s1_noon_hitfeeloff.mp4`。
- 实验室其余开关：`fx=D1…D13`、`t=<秒>`、`seed=<整数>`、`tier=low|med|high|auto`、`cam=…`、`meter=off|on|full|overdraw`、`paused=1`、`once=1`、`evidence=1`。
- `tier=auto` 且给了 `t` 时实验室锁定 high，因为调速器看墙钟，会破坏复现。

## 2 vfx_probe 录屏取证

```bash
python -B scripts/vfx_probe.py --self-test                                            # 先确认环境，退出 0
python -B scripts/vfx_probe.py rec.mp4 --out out/vfxprobe                             # 全片
python -B scripts/vfx_probe.py rec.mp4 --out out/vfxprobe --stats out/probe.json      # 采到探针 JSON（runtime-probe 第 4 节）后加上统计
python -B scripts/vfx_probe.py rec.mp4 --out out/vfxprobe-roi --roi 0,120,1280,600    # 排除亮天空、白色 UI（x,y,w,h 原始像素）
python -B scripts/vfx_probe.py rec.mp4 --out out/vfxprobe-3.2s --around 3.2 --span 24 # 3.2 s 附近 24 帧拼图
python -B scripts/vfx_probe.py frames_dir/ --out out/vfxprobe-frames --fps 60         # 帧图目录
```

- 全部参数：`--self-test`、`--format md|json`、`--out`、`--fps`、`--roi`、`--max-w`（默认 480，须 ≥16）、`--stats`、`--around`、`--span`（默认 18）。
- 输出（不写 `--out` 时落在录屏旁边的 `<输入名>_vfxprobe/`）：`timeline.csv`、`summary.json`、`events.md`、`sheet_peak_bright.png`、`sheet_peak_flash.png`、可选 `sheet_around_*.png`。
- 每次运行都会重写输出目录里的 `summary.json`：加了 `--roi`、`--around` 的另给一个目录，免得冲掉带统计的那份。
- 退出码：0 无 P0；1 有 P0；2 读取失败（含 `--stats` 指的文件不存在）、参数错误或缺依赖。读视频要 `pip install imageio imageio-ffmpeg`。
- 判定码：`VFX_LIGHT_POLLUTION`（P0，高亮屏占比峰值 >10%）、`FLASH_RATE_EXCEEDED`（P0，1 秒闪光 >3 次）、`FULLSCREEN_FLASH`（P0，整屏高亮 ≥80% 且 100 ms 内平均相对亮度陡升 ≥0.30）、`HIGH_EXPOSURE`（P1，过曝面积逐帧 p95 >35%）。
- ROI 只做排除：分母仍是整屏，ROI 外按「不亮」计，加不加 ROI 同一处特效结论一致。
- 读结果：先看 summary.json 的 `status` 与 `verdicts`，再打开拼图逐张核对。亮天空、白色 UI 造成的命中写进清单「误报，已排除」。
- 脚本暂不支持 `--baseline`（基线差分）：人工做法是对基线段也跑一遍，基线已有的高亮占比从特效段里扣除后再判，并附两份 summary。

## 3 确定性 seek 截图网格

- 页面：`?fx=D1&t=1.2&seed=7&paused=1&hud=0`。`t` 按 1/60 固定步重放，不看墙钟。
- 控制台：`__lab.seek(t, seed)` 跳到时刻并暂停；`await __lab.capture('a')` 读回最终画面，返回 `hash`、`brightPct`、`coveragePct`、`time`、`steps`。
- 网格：从起手到余韵按 60 fps 逐帧取，或取 8 帧联系表（预兆 2 · 释放 2 · 冲击 2 · 余韵 2）。动作问题看连续帧，不看抽样帧。
- 用于 V1（缩到 64 px 看剪影）、V2（分四段）、V3（命中前后各一帧看分层）。

## 4 确定性双跑

- 同参数两次：`__lab.seek(1.2, 7)` → `capture('r1')`；`__lab.replay()` 后再 `seek(1.2, 7)` → `capture('r2')`；`__lab.compare('r1','r2')`。
- 通过：`changedPixels` 为 0、`hash` 相同。
- 改 seed 必须分叉：`seek(1.2, 8)` 再截一张，与 r1 比，`changedPixels` 应大于 0；不分叉说明种子没接上。
- 后端一致（可选）：同参数各开一次 `forceWebGL=1` 和默认后端，平均差应接近 0（本仓 D1 实测 0.0005 / 255、高亮差 0）。
- 自己的游戏：特效里禁止直接用 `Math.random`，所有随机走种子化的 `rng_vfx`。

## 5 生命周期四测

play → stop → replay → dispose，每步记下面的读数：

- `director.stats().activeInstances`、`particles`；`renderer.info.memory.geometries`、`textures`。
- play：读数上升；stop（`handle.stop()`）后在淡出时长内回落到 play 前；replay 后与第一次 play 同值；`director.dispose()` 后几何体、贴图数回到创建 Director 前。
- 循环 20 次 play → stop，读数不应单调上涨。
- 不通过即 V8 记 1 分、P0。

## 6 刀光 UV 自检

实验室没有现成开关，人工做法：

- debug 1：刀光材质输出换成 `vec4(uv, 0, 1)`，看 U 沿刀身长度、V 沿宽度、方向不反。
- debug 2：贴一张条纹贴图，挥刀时条纹应固定在世界里，不随相机滑动。
- 两项都看连续 8 帧截图。不通过记 P1，派给 game-vfx-add。

## 7 overdraw 计量

- 实验室：`?meter=overdraw`，或控制台 `await __lab.overdraw.setLive(true)`；暂停后 `await __lab.overdraw.measure({ groups: true })` 量当前帧；`await __lab.overdraw.breakdown()` 拆到每个网格、每个粒子批。
- 两种计数：`rasterized`（填充成本，对预算上限）、`surviving`（看得见的片元，只作参考）。
- 预算口径：`layers` = 第 N 高像素的层数（N 在 320×180 下取 64，按目标像素数等比缩放，至少 16），离屏目标是 1/4 分辨率（宽高各 1/2）。
- 取整段最大：从第 0 步逐步量到全部特效回收，取最大那一帧。中景、近景各量一遍取大。
- 自测不过时 HUD 显示「N/A（原因）」，不显示 0；N/A 记「未测」。
- 超上限时用 breakdown 找贡献最大的单元，写进清单（例：烟批一个就贡献约 7 层）。

## 8 首帧编译差

- 量法：warmup 前后各做一次首次 spawn，比两次的最长帧耗时。
- 实验室：`director.warmup()` 在就绪前已跑；`__lab.readyAt` 之后 2 s 内的最长帧即首播帧时。
- 门槛：首播最长帧 ≤50 ms（本仓 D1 实测 WebGPU 16.9 ms、WebGL2 17.0 ms）。超过记 P1（V7 最多 3 分）。

## 9 全屏弱提亮核对

口径：整屏 = ≥80% 的屏幕块在 100 ms 内同时变亮；Δ 取这些块 WCAG 相对亮度增量的中位数。
允许条件三条同时满足：Δ<0.10、任意 1 秒 ≤3 次、减闪模式下 0 次。Δ ≥0.10 一律 P0。

- 实验室（首选）：`meter=on` 或 `meter=full` 播放，`__lab.meterPeaks()` 读 `alarms` 与 `alarmReasons`。警报码：`FULLSCREEN_FLASH`（Δ ≥0.10）、`FULLSCREEN_PULSE_RATE`（1 秒内 >3 次）、`FULLSCREEN_PULSE_IN_REDUCED`（减闪模式出现任何一次）。检测下限 Δ 0.03。
- 普通模式录一段、`reduced=flash` 再录一段，两段都要读。减闪段 `alarms` 必须为 0。
- vfx_probe 暂不支持 `--reduced-flash`，也没有「全屏同步亮跳」判据（AP03、AP04 这类半透明叠层抓不到）。人工做法：打开 timeline.csv，看 `mean_rel_lum` 列，任意 6 帧（60 fps 下 100 ms）内上升 ≥0.03 的点逐个对照拼图，确认是整屏提亮才计数；上升 ≥0.10 记 P0。平均值会低估局部不均的提亮，读数临界时以实验室警报为准。
- 推荐做法没做到（提亮过程 <50 ms，或每秒 >1 次）只报 P2。

## 交回格式

| 取证 | 结果 | 证据 |
|---|---|---|
| 录屏取证 | 通过 / 不通过 / 未测 | `<out>/summary.json`、拼图路径 |
| 确定性双跑 | … | compare 返回值 |
| 生命周期四测 | … | 读数表 |
| overdraw | … | measure / breakdown 输出 |
| 首帧编译差 | … | 帧耗时 |
| 全屏弱提亮 | … | meterPeaks 两段 |
| 刀光 UV | … | 截图 |


## 10 面片流体补充取证

1. **防遮丑伪彩**：追加 `?view=sim`（或对应示范的 `nowater` / 纯模拟视图）截取密度、速度、温度、压力与散度；成品图只证明最终合成，伪彩才证明流体确实在算。
2. **双后端与同式对拍**：同一段输入在 WebGPU 与 WebGL2 各跑一遍，逐 pass 读回比差值；导入配方模块本身不许有副作用。源码仓的 `fluid_check.py` 是现成例子（不随技能分发），自己的项目照这个做法写一份。
3. **出口与接力**：导出 `exit_cut_metrics`（尾流离口处不能硬切）与 `handoff_continuity`（命中爆燃从飞行火球世界系接力，读数须落在 0.3–1.5 合理区间，并逐帧看烟团不断裂）。
4. **同帧增量测闪点面积**：同帧分别开 / 关闪点显示，比较 `peakVfxPx > 24`、`≥243` 与 `peakVfxPx` 增量；禁止用恒零常量充当正午高光测量。对照组必须为 0，实验组须非零且不超过上限。
5. **遮挡与三档连拍**：同时检查 `?d11=compare` 的 D1 / D11 是否共线遮挡，并核对 `high / med / low` 与 WebGPU / WebGL2 两组 480 帧（共 3×480 帧 PNG）及 `k3_summary.json`，确认无周期跳动、无 NaN、无 `fallbackCount` 静默增长。
