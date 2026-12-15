# 运行时探针：字段、来源、导出

浏览器里每帧采一行，导出 JSON，交给 `scripts/vfx_probe.py --stats` 做 p50 / p95 / 峰值统计。
分档判定不在这里做，交给 game-vfx-budget。

## 1 每帧字段

`--stats` 专门识别四个字段：`draw_calls`、`triangles`、`frame_ms`、`particles`。
其余数值字段也一并统计；`t`、`t_ms`、`t_s`、`time`、`timestamp`、`frame`、`index` 当时间戳和序号，跳过。布尔值不统计。

| 字段 | 含义 | 在本仓实验室从哪读 | 在自己的游戏里从哪读 |
|---|---|---|---|
| `t_ms` | 采样时刻 | `performance.now()` | 同左 |
| `draw_calls` | 整帧 draw call | `__lab.stats().drawCalls`（即 `renderer.info.render.drawCalls`） | WebGPURenderer：`renderer.info.render.drawCalls`；经典 WebGLRenderer：`renderer.info.render.calls` |
| `triangles` | 整帧三角形 | 实验室未导出 | `renderer.info.render.triangles` |
| `frame_ms` | CPU 帧耗时 | `__lab.stats().cpuMs` | 两帧 `performance.now()` 之差 |
| `gpu_ms` | GPU 帧耗时 | `__lab.stats().gpuMs` | 构造渲染器时 `trackTimestamp: true`，再 `await renderer.resolveTimestampsAsync('render')` |
| `particles` | 在场粒子 | `__lab.stats().particles` | quarks：批里各系统 `particleNum` 求和 |
| `batches` | 粒子批数 | `__lab.stats().batches` | quarks：`batch.batches.length` |
| `active_instances` | 在场特效实例 | `__lab.stats().activeInstances` | Director 自计 |
| `overflow` / `rejected` | 池满溢出 / 被拒 spawn | `__lab.stats().overflow` / `rejected` | Director 自计（池满返回 null 记一次） |
| `flashes_1s` | 1 秒闪光次数 | `__lab.readings().flashes1s` | 自建读回（见第 3 节） |
| `vfx_cover_pct` | 特效像素屏占比 | `__lab.readings().coveragePct` | 同上 |
| `vfx_bright_pct` | 特效高亮屏占比 | `__lab.readings().brightPct` | 同上 |
| `pulses_1s` | 1 秒内全屏弱提亮次数 | `__lab.readings().pulses1s` | 同上 |

注意：

- `renderer.info.render.drawCalls` 在 `setAnimationLoop` 里每帧开头自动清零，要每帧读一次；手动连调 `render()` 会累加。
- WebGPU 后端的 render 时间戳渲染后立刻读是 0，要隔帧读。实验室每 10 帧取一次，浏览器时间戳有量化、偏乐观，只看量级。
- `compute_calls`（compute 调用次数）实验室未导出；用到 GPU 粒子时自己从 `renderer.info` 的 compute 统计读。

## 2 Director 与实验室的其他读数

- `__lab.stats()`：`activeInstances`、`particles`、`peakParticles`、`batches`、`overflow`、`rejected`、`rejectedByTier`、`evicted`、`coldCreates`、`flashes1s`、`flashesDenied`、`lightsBusy`、`tier`、`backend`、`time`、`steps`，加 `drawCalls`、`cpuMs`、`gpuMs`。
- `__lab.readings()`：`coveragePct`、`brightPct`、`flashes1s`、`alarm`、`alarmReason`、`pulses1s`、`sampleT`。
- `__lab.meterPeaks()`：`brightPct`、`coveragePct`、`flashes1s`、`alarms`、`alarmReasons`、`samples`，以及 `peaks`（实验室整段峰值）。
- `__lab.overdraw.readings()` / `peaks()`：`rasterized`、`surviving` 两种计数各有 `layers`、`p95`、`max`、`fragmentsPerCovered`、`coveredPct`、`step`、`t`、`saturated`。
- `__lab.budgetJson()`：直接导出 game-vfx-budget 要的预算 JSON（含 `_meta.peak_flashes_per_s`、`_meta.fullscreen_alarms`、`_meta.draw_calls_frame`）。
- `__lab.director.footprint(id)` / `footprintGroup(name)`：某预设或特效组「真会画的」draw call 峰值与结构上限 `drawCallsMax`。
- `__lab.director.layerManifest(id)`：层清单与 lint 结果。
- 读数不可用时显示「N/A（原因）」，不显示 0；导出时写「未测」，不写 0。

## 3 屏占比、高亮、闪光的读法

- 读回：最终画面（色调映射、sRGB 编码之后）缩到 256 × 144 的 RGBA8 目标，`renderer.readRenderTargetPixelsAsync(...)` 读回。WebGPU 第 0 行在顶部、WebGL2 在底部，先统一翻成顶部在前。
- 采样频率：平时 15 Hz；`meter=full` 每帧。读回有 1–3 帧延迟，按采样帧的帧号计时。
- 特效像素：场景 pass 的 MRT 加一路 `vfxMask`，特效材质写 1；辉光贡献亮度 >0.05 的像素也算特效像素。所以静态亮天空不算进来，这一点比录屏取证准。
- 高亮判据与 vfx_probe 逐值一致：Rec.601 亮度 ≥200，或 max(RGB) ≥240，或 max(RGB) ≥200 且饱和度 >0.65。
- HUD 颜色：高亮屏占比 >8% 变黄、>10% 变红。
- 闪光：块网格 64 × 36；逐块滞回，相对上一个极值反向变化 ≥0.10 且较暗一侧 <0.80 才算一次跳变；10° 视场窗口按整屏面积的 11.1% 换算，窗口内跳变块 ≥25% 算一次帧级跳变；一对相反跳变算 1 次闪光；1 秒闭区间滑窗。
- 全屏警报：≥80% 的块 100 ms 内同时变亮。Δ ≥0.10 → `FULLSCREEN_FLASH`；0.03 ≤ Δ <0.10 记一次弱提亮，1 秒内 >3 次 → `FULLSCREEN_PULSE_RATE`；减闪模式下任何一次 → `FULLSCREEN_PULSE_IN_REDUCED`。警报在 HUD 保持 2 s。

## 4 导出 JSON 格式

每帧一个对象的列表，或 `{"frames": [...]}`。参考 `scripts/stats.example.json`：

```json
{
  "source": "说明采样来源",
  "frames": [
    {"t_ms": 0.0, "draw_calls": 112, "triangles": 48210, "frame_ms": 9.8, "particles": 120},
    {"t_ms": 16.7, "draw_calls": 118, "triangles": 49020, "frame_ms": 10.4, "particles": 260}
  ]
}
```

在实验室页面采样（控制台或 Playwright `page.evaluate`）：

```js
const rows = [];
const t0 = performance.now();
const timer = setInterval(() => {
  const s = __lab.stats(), r = __lab.readings();
  rows.push({ t_ms: performance.now() - t0, draw_calls: s.drawCalls, frame_ms: s.cpuMs,
    particles: s.particles, batches: s.batches, active_instances: s.activeInstances,
    overflow: s.overflow, rejected: s.rejected, vfx_bright_pct: r.brightPct, flashes_1s: r.flashes1s });
}, 16);
// 播完后：clearInterval(timer); copy(JSON.stringify({ frames: rows }));
```

值为 `null` 的字段脚本会跳过，不会被当成 0。

## 5 在场粒子数的零成本估算

- quarks：遍历批里的系统，对 `particleNum` 求和；系统数用 `batch.systemToBatchIndex.size`。
- GPU 粒子（数据在显存里，读回贵）：照「到期队列」估算。每次 spawn 记下 `(到期时刻, 颗数)` 入队，每帧弹出已到期的项，队内颗数之和就是在场数上界；不读显存，零 GPU 成本。
- 以为 `maxParticle` 能封顶是反例（AP11）：上限要由 Director 限发射率、限 burst、限并发来保证，探针只负责如实读数。

## 6 本仓实验室 D1–D8 实测读数（参照值）

数字取自本仓 demo/engine/demos/d1–d8.budget.json（`lab_check.py` 实测导出：Chrome 无头、WebGPU、960 × 540、暗场、seed 1、high 档）。
八份都过 game-vfx-budget 的 `vfx_budget_check.py --input`（退出 0）。用来校准「合格的特效读数长什么样」，不是上限。

| 示范 | 整帧 draw call 峰值 | 粒子峰值 | GPU 帧 ms | 高亮屏占比峰值 | 1 秒闪光峰值 | 全屏警报 | overdraw 层数（各组最大） |
|---|---|---|---|---|---|---|---|
| D1 火球 | 30 | 65 | 0.11 | 2.65% | 0 | 0 | 4 |
| D2 三连刀光 | 38 | 29 | 0.471 | 2.211% | 0 | 0 | 4 |
| D3 溶解消失 | 20 | 233 | 0.108 | 0.323% | 0 | 0 | 3 |
| D4 护盾受击 | 30 | 266 | 0.147 | 6.315% | 2 | 0 | 4 |
| D5 落地冲击波 | 25 | 42 | 0.119 | 0.377% | 0 | 0 | 4 |
| D6 预警法阵 → 陨石 | 28 | 40 | 0.294 | 4.492% | 1 | 0 | 4 |
| D7 像素冲刺斩 | 14 | 0 | 0.025 | 1.706% | 1 | 0 | 3 |
| D8 冰冻 + 火把 + 拾取 + 高亮 | 42 | 79 | 0.268 | 4.744% | 0 | 0 | 4 |

几条从实验室笔记（本仓 source-notes/p2-notes.md）得来的取证经验：

- overdraw 第一次实测前，D1 用 CPU 包围盒估计写成 7 / 9 层；GPU 实测是 7 / 13 层，三档都超上限。同一个粒子批里的粒子彼此也叠层，包围盒估计不是上界（§8.10）。口径改为「第 N 高」后，改用贴图前 9 / 19 层，改后 4 / 4 层（§9.3）。
- D1 确定性：`?fx=D1&t=1.2&seed=7&paused=1&hud=0` 两次读回哈希相同、逐像素差 0；WebGPU 与 WebGL2 平均差 0.0005 / 255、高亮差 0（§3、§9.3）。
- D1 `?reduced=flash`（t = 1.25）：峰值块相对亮度 0.822 → 0.589（§9.3）。减闪段一定要单独读。
- D7 闪光来源靠逐层隐藏对照查出：加法残影每个亮起、淡出都是整片同向翻转，冲刺段一上一下就是 2 次跳变；改成抖动不透明后，冲刺段同时翻转块数从 145 / 141 降到 36 / 28（门槛 63）。读数在 1、2 之间随采样相位摆时，要多种子、多机位重跑（D7 共 42 组），不能只跑一次（§16.2、§16.3）。
- D7 首轮「≤1 次/秒」的结论只跑了种子 1 / 5，复审换种子 13 / 30 读到 2，被更正。单样本结论要封顶 3.5，原因就在这里（§16.2）。


## 7 面片流体运行时探针字段

- `inspect().fluid` / `__lab.budgetJson()._meta.fluid`：读取 `rt_kb`、`caps_85_kb`、`stepPassBudget`、各网格 `res` / `stateRes` / `jacobiGranted` / `passesPerStep` / `hz` 与 `cpuMs`；预算脚本只看常规字段，流体显存与 pass 须单独断言。
- 在途网格：`registry.used <= budget`；同时核对每个网格 `granted === true`、`offReason === null`，防止超预算后静默少跑模拟。
- 数值健康：分别运行 `probe('state')`、`probe('curl')`、`probe('obstacle')`、`probe('residual')`、`probe('nan')`；`nan` 必须全零，残差与边界障碍读数须留档。
- 对照与回退：`compareHits` 验证 D1 / D11 对照命中未被遮挡；`fallbackCount` 与 `dimCount` 在稳定循环中不得持续增长。
- 纯显示开关：开 / 关折射、焦散、闪点前后，模拟状态哈希必须一致；哈希变化说明显示开关误改了模拟或 RNG。
