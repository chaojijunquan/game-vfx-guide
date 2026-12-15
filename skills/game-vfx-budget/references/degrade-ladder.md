# 降档阶梯：超标了先砍什么

排序依据：省得多、画面损失小的在前（G3 §1.8、§3.3；G2 §1.2；G4 §3.3）。G1 至 G4 指仓库 `source-notes/research/digests/` 下的拆解笔记。
本仓引擎（`code/threejs/`）已经实现的步骤标「已实现」，并写出参数在哪。

## 1 阶梯

| 步 | 手段 | 省什么 | 本仓状态与参数 |
|---|---|---|---|
| 1 | 不创建低优先级对象（`tierMask`） | 整个对象的模拟、draw call、overdraw | 已实现：预设定义写 `tierMask: ['high']` 之类，当前档不在表里时 spawn 返回 rejected 句柄（`director-core.js` PoolKernel） |
| 2 | 降 `pixelRatio` | 片元数，粒子的第一瓶颈 | 已实现（实验室）：上限 high 2 / med 1.5 / low 1（`demo/engine/lab.js` `PIXEL_RATIO_CAP`）；quarks 建议移动 ≤1.5、桌面 ≤2 |
| 3 | 发射率乘子，同时缩尺寸或透明度 | 粒子数、overdraw | 已实现：`TIER_MULT` high 1 / med 0.6 / low 0.3（`director-core.js`）；刀光带细分段数 1 / 0.6 / 0.35（`strip-core.js` `RIBBON_TIER_SCALE`） |
| 4 | 关软粒子、帧混合，开 `fastColorDecode` | 深度读取、贴图带宽 | 已实现：只有 high 开软粒子；`setTier` 不重建批，关软粒子 = 淡出系数恒为 1，不重编译 |
| 5 | 距离 LOD | 远处特效少发、变暗 | 未内置：照 plume 的 `farFadeStart` 线性衰减、`maxDistance` 停发自写 |
| 6 | 排序降频或关闭，烟改加法 | CPU 排序 | 已实现接口：`addSystem(ps, { sortEvery })` |
| 7 | 屏外实例 `pause()` | 模拟开销 | 对象池回收用 `visible = false` + `pause()`；quarks 的 `visible = false` 本身不省模拟 |
| 8 | 关 MRT 和 bloom，改物体级发光 | 约 2.6 次全屏绘制 + MRT 带宽 | 已实现（实验室）：high 全分辨率 bloom、med `resolutionScale 0.5`、low 关 bloom 和扰动；色差脉冲 low 档恒为 0 |
| 9 | 渲染比例每次 −0.05，下限 0.5 | 全部片元 | 未实现：本仓调速器只在三档之间切换 |
| 10 | 锁 30 fps | 最后手段 | 未实现：ultra 的做法是超过 1/4 的帧掉 vsync 才锁 |

## 2 硬规矩

- **不补面积**：发射率降了，单颗粒子不放大。放大会把省下的 overdraw 还回去，还会让亮团变大，抬高高亮屏占比。
- **画缎带的发射器不降出生数**：拖尾、刀光带按间距出生，降出生数会断带。改为降细分段数或缩短寿命。
- **主体不按档削**：特效的读招主体（刀光主弧、预警圈、命中核心）三档都要读得出；削的是火花、尘、余烬、光晕这些点缀层。
- **切档不重编译**：只改 uniform、乘子、可见性和尺寸。换 quarks profile 会重建全部批和材质，不在运行时做。
- **降档不碰红线判定**：红线在每一档都要过；low 档的高亮屏占比可能反而升高（D1 low 3.35% 高于 high 2.65%），要单独量。

## 3 规则码 → 首选手段

| 审计码 | 先试 | 再试 |
|---|---|---|
| `PARTICLE_BUDGET_EXCEEDED`、`GLOBAL_PARTICLE_POOL_OVERFLOW` | 3（乘子） | 1（低优先级系统只在 high 出） |
| `OVERDRAW_EXCEEDED` | 拆开峰值帧看哪一层叠出来的，挪开或缩小那一层 | 3、6（烟改加法）、2 |
| `DRAW_CALL_EXCEEDED` | 同类合批、instanced、共用图集 | 1 |
| `POST_PASS_EXCEEDED` | 8；能并进输出 shader 的并进去 | 去掉 RTT（让 display 节点直接吃 pass 纹理） |
| `TEXTURE_MEM_EXCEEDED` | low 档换 128 小图 | 烘焙精灵表降到 15 fps 重烘（体积减半），或写豁免理由 |
| `EMITTER_COUNT_EXCEEDED` | low 档不建点缀发射器（tierMask） | 合并同贴图的发射器 |
| `FRAME_TIME_EXCEEDED` | 2、8 | 9、10 |
| `NO_LOW_TIER_FALLBACK` | 写出 low 档版本：粒子约三成、关后处理、小贴图 | — |
| 红线 P0 | 不走本阶梯：改特效本身（局部高亮、降亮、限频） | 交 game-vfx-add |

## 4 本仓示范的 low 档砍法（来自各 `d*.budget.json` 的 `_meta.mobile_tier.note`）

| 示范 | low 档砍掉的 |
|---|---|
| D1 火球 + 冲击 | bloom、扰动；贴图取小图；爆炸用单帧不加载烘焙图集；不画尘团；粒子约三成 |
| D2 三连刀光 | 柔光层、gold 层；色差脉冲；bloom；刀身贴图取小图；细分段数减半；火花约三成 |
| D3 溶解 | bloom；不出魂烟；余烬、灰烬约三成；撒点 800；贴图 128；暗角照开 |
| D4 护盾受击 | bloom、扰动；护盾只画正面；不出热浪、拖尾丝、碎屑；火花约三成；碎片 70 片一次绘制照出 |
| D5 落地冲击 | bloom；不出扬尘、不画尘冠；砂砾约三成；碎石 6 块；屏幕冲击波照开（并进输出 shader） |
| D6 预警 → 陨石 | bloom；不画冲击壳、贴地尘团、火舌；碎石 5 块；只剩烟迹 1 个发射器 |
| D7 像素冲刺斩 | 残影最多 3 个；火花 9 颗；没有 bloom、没有发射器；整招 7 次以内绘制 |
| D8 冰冻 + 火把 + 拾取 + 高亮 | bloom；火苗 ×0.3；关星点光晕；高亮只留反向外壳描边；碎冰 5 块 |

共同点：low 档先关 bloom（移动 low 的后处理上限是 0），再用 tierMask 拿掉点缀层，最后靠乘子 0.3 压粒子。

## 5 WebGL2 回退后端

- 判据：`renderer.backend.isWebGPUBackend === false`。预先判断，不靠捕获异常：atomic 在回退后端上静默失败、不抛错。
- 不论选哪一档，compute 粒子降到 M 档上限（G4 §3.3：M ≤2 万），atomic 类功能（流体等）关闭。
- 只用 `instancedArray + compute + toAttribute`、不用 atomic 的写法可以照开，但先按 M 档上限。
- 降级要在 HUD 或日志里明说「compute 不可用，已降级」，不静默缩量。
- 回退后端的 compute 性能本仓没测过。


## 6 面片流体的专项降档顺序

流体超标时按以下顺序处理，保持主轮廓、命中时刻与 RNG 序列不变：

1. **先砍独立光学与贴花层**：关闭独立折射网格、河床焦散贴花或独立尘环层；主火 / 主烟仍保留可读暗层与核心形状。
2. **合并显示材质**：把火 + 烟双网格合并为单张 `combined*` 材质与一次绘制，减少 pass、draw call 与重复 overdraw；合并不改变模拟网格数量。
3. **降模拟成本**：下调 `cellsPerM` 与 Jacobi 迭代数；30 Hz 流体步配两步显示插值，或降低喷溅更新步长。禁止靠把导出字段写成 0 掩盖缩档。
4. **最后关闭流体**：走 `tier-off` 软形状 / 图集退路（如 D1 火球图集），保留命中节奏、主色与四段结构；RT 缩到 1×1（约 0.05 KB）只代表流体关闭，不代表省掉退路本身的贴图与绘制成本。

硬约束：`onTier` 必须消费 `sim.setTier` 的返回结果 `{ ok }` 并同步 `_applyVisibility()`；切档不重建显示材质、不改 RNG、不靠全屏提亮补偿被削掉的层次。
