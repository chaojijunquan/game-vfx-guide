# 三档预算表与预算 JSON 填法

本文的数字与 `scripts/vfx_budget_check.py` 的 `DEFAULT_LIMITS`、`RED_LINES` 逐值一致。脚本改了，以脚本为准。
出处缩写：TA = 技术美术平台默认表（draw call 150 / 2000，粒子 200 / 1000，overdraw 3 / 5，low 档数量减半）；「自定」= 脚本作者定的起步值，待校准。

## 1 三档 × 平台上限

上限是「不能超过」，不是降档乘子。单特效粒子、整帧与单特效 draw call、单特效贴图、发射器按 med ≈ high × 0.75、low ≈ high × 0.5（向下取整）；其余各项单独定，见下表：全局粒子 = 单特效上限 × 同屏特效数（low 同屏特效降到 3，所以不是一半），overdraw 层数、后处理 pass、GPU 帧耗时各有取值。运行时发射乘子是 1 / 0.6 / 0.3，乘子算出的数量天然低于上限，中间留给 burst 波动。

| 字段（脚本键） | 移动 high | 移动 med | 移动 low | PC high | PC med | PC low | 出处 |
|---|---|---|---|---|---|---|---|
| 单特效粒子 `max_effect_particles` | 200 | 150 | 100 | 1000 | 750 | 500 | high：TA 第 49 行；low 减半：TA 第 55 行；med：自定 ×0.75 |
| 同屏特效 `max_concurrent_effects` | 4 | 4 | 3 | 4 | 4 | 3 | 自定 |
| 全局粒子 `max_global_particles` | 800 | 600 | 300 | 4000 | 3000 | 1500 | 自定：单特效上限 × 并发数 |
| overdraw 层数 `max_overdraw_layers` | 3 | 3 | 2 | 5 | 4 | 3 | high：TA 第 50 行；其余自定（取整） |
| 整帧 draw call `max_frame_draw_calls` | 150 | 112 | 75 | 2000 | 1500 | 1000 | high：TA 第 48 行；其余自定 |
| 单特效 draw call `max_effect_draw_calls` | 15 | 11 | 7 | 200 | 150 | 100 | 自定：整帧的 10% |
| 后处理 pass `max_post_passes` | 2 | 1 | 0 | 6 | 4 | 2 | 自定 |
| 单特效贴图 KB `max_effect_texture_kb` | 1024 | 768 | 512 | 4096 | 3072 | 2048 | TA 第 51 行单张 1024² / 2048² 按 8bpp 折算（口径自定） |
| 发射器 `max_emitters_per_effect` | 4 | 3 | 2 | 8 | 6 | 4 | 自定 |
| GPU 帧耗时 ms `max_gpu_frame_ms` | 16.7 | 16.7 | 33.3 | 16.7 | 16.7 | 16.7 | 自定：60 fps；移动 low 30 fps |

## 2 红线（与平台、档位无关）

| 键 | 值 | 规则码 |
|---|---|---|
| `max_vfx_screen_coverage_pct` | 10.0 | 超了 P0 `VFX_LIGHT_POLLUTION`（特效级和 `scene` 级都查） |
| `max_flashes_per_sec` | 3 | 任意闭区间 [t, t+1000 ms] 内超 3 次 P0 `FLASH_RATE_EXCEEDED` |
| `fullscreen_flash_forbidden` | true | `fullscreen_flash: true` 即 P0 `FULLSCREEN_FLASH_FORBIDDEN` |

- 红线字段缺失或类型错：P1 `REDLINE_UNTESTED`，结论 INCOMPLETE，退出 1。字符串 `"true"`、`"32"` 一律按类型错。
- 有闪光或全屏闪白却没有减闪开关：P0 `NO_REDUCED_FLASH_TOGGLE`；没闪光时同一码降为 P1。
- 闪光的场景级合并只在每个有闪光的特效都写了 `start_ms` 时才做；没写全给 P2 `SCENE_FLASH_NOT_MERGED`。
- 全屏弱提亮（Δ<0.10、每秒 ≤3 次、减闪模式关闭）是已拍板口径，脚本还没有对应字段，交 game-vfx-eval 的录屏取证。

## 3 严重度怎么来

- 性能类超标给基础级；超过 `max(上限 × 1.5, 上限 + 1)` 升一级（`ESCALATE_RATIO = 1.5`）。上限为 0 时超 1 个不升。
- 基础 P1：粒子、全局粒子、overdraw、单特效与整帧 draw call、后处理 pass、GPU 帧耗时。
- 基础 P2：贴图（升级后 P1）、发射器、同屏特效数、缺减动开关、只缺 `duration_ms`（`FIELD_MISSING`，它没有上限）。
- 缺其他必填数值字段，或 `scene` 缺失、为空：P1 `FIELD_UNTESTED`，算未测。`effects` 不是非空列表：读取失败，退出 2。
- `scene.frame_draw_calls`、`scene.bright_coverage_pct` 是可选项：缺了不报、也不查，PASS 不代表这两项达标。
- `NO_LOW_TIER_FALLBACK`：P1。
- 结论：有 P0 → FAIL；无 P0 但有未测项（`REDLINE_UNTESTED`、`FIELD_INVALID`、`FIELD_UNTESTED`）→ INCOMPLETE，退出 1；其余 → PASS。PASS 可以带 P1，要逐条处理。

## 4 设计书校准建议的落地状态

设计书 `source-notes/skill-content-plan.md` §5.1 给过一组校准建议。截至本文，脚本一条都没改，按下表理解：

| 建议 | 脚本现状 | 怎么办 |
|---|---|---|
| 全局粒子放宽到 PC 10000 / 7500 / 5000 | 未改，仍是 4000 / 3000 / 1500 | 只有引擎侧 `DIRECTOR_DEFAULTS.globalParticles` 用了放宽值（game-vfx-add 的 `examples/threejs/director.js`）。审计仍按脚本值判 |
| 后处理 pass 场景级去重 | 未改，逐特效相加 | 共用的 pass 只记在一个特效上，见第 6 节 |
| 实例级上限 `active_instances` | 无此字段 | Director 的 `maxActive`：PC 128、移动 32 |
| GPU 帧耗时改「最慢 0.25 s 窗口平均」 | 未改，填多少判多少 | 填法建议按 0.25 s 窗口取，避免编译尖峰误判；在 `_meta` 写明口径 |
| 特效级 `gpu_ms`、`first_spawn_hitch_ms` | 无此字段 | 写进 `_meta` 作参考，不进判定 |
| 全局特效批数 `vfx_batches` | 无此字段 | 参考：移动 ≤8–12、PC ≤20–40 |
| 全屏弱提亮 `fullscreen_pulses` | 无此字段 | 交 game-vfx-eval |

## 5 按需要的单特效子上限（参考，脚本不查）

在第 1 节的总上限之内，按特效的用途再收紧（PC 值，移动减半）：

| 需要 | 粒子上限 | 出处 |
|---|---|---|
| N1 命中 / 受击 | 60 | G3 §3.3；G1 §3.3 |
| N2 投射物拖尾 | 150 | G3 §3.3 |
| N3 AOE / 法阵 | 400 | G3 §3.3 |
| N7 大招 | 1000 | G3 写 1500，超过 PC 总上限，只许走 high 档 GPU compute 路线 |

G1 至 G4 指仓库 `source-notes/research/digests/` 下的四份拆解笔记。

## 6 后处理 pass 计数口径

- 脚本把各特效的 `post_passes` 相加，和上限比。pass 是整帧共享的，两个特效都用 bloom 只该算 1 次：只记在一个特效上，其余写 0。
- 本仓实验室的做法：一个示范里只有声明了后处理的那个特效组带数，值 = 管线 pass 数 + 色差 + 暗角 + 屏幕冲击波各 1。这比下面的计数规则严一点（暗角、冲击波按规则是 0），宁严勿宽。
- 计数规则（G4 §3.3）：bloom 按 1 项（内部 12 次全屏绘制不拆）；描边 OutlineNode 2；afterImage 1；motionBlur 1；godrays 1；Kuwahara 1；像素化、复古降采样 0（替代场景 pass）；并进输出 shader 的冲击波、受击脉冲、暗角 0。
- RTT 另计：色差、RGB 偏移、afterImage、Sobel、径向模糊等 display 节点，输入不是 `pass().getTextureNode()` 时各 +1（`convertToTexture`）。
- 移动 low 的上限是 0：low 档关 bloom 和扰动，高亮改用加色粒子或物体级发光。

## 7 硬规则（不进脚本，审查时人工看）

- 施法零分配：实例走对象池，spawn 不 new 网格、材质、贴图。
- 零新增着色器程序：预热阶段把每个预设画一遍；首次 spawn 比平时多出的帧时间不超过 1 帧。
- 光源数量固定（光池），运行时不增删灯；增删会触发全量重编译。
- 同类特效 instanced 一次绘制；同一下劈、同一批碎片合成一次绘制。

## 8 字段怎么填

| 字段 | 取自（本仓引擎） | 备注 |
|---|---|---|
| `particles` | 整段峰值：Director `stats().peakParticles`，按特效组分开记 | 每档各量一次 |
| `emitters` | `footprint(id).emitters` | 只数粒子发射器，网格层不算 |
| `draw_calls` | `footprint(id).drawCalls`（整段实画峰值） | 结构上限另记 `draw_calls_max`（脚本不读） |
| `overdraw_layers` | overdraw 诊断模式的层数读数（第 N 高像素，rasterized 计数） | 320×180 下 N = 64，按目标像素数等比缩放、至少 16 |
| `post_passes` | 见第 6 节 | 共享 pass 只记一次 |
| `texture_kb` | `textures(id)` 去重求和，RGBA8 + mipmap 估 | 压缩贴图按压缩后大小填 |
| `duration_ms` | 实测寿命（spawn 到正常回收） | 常驻、循环特效量不到就不写，脚本报 P2 缺失 |
| `flash_times_ms` / `start_ms` | Director 放行的闪光时刻（闪光限流器记录） | 没有闪光写 `[]` |
| `bright_coverage_pct` | 实时读数 vfxMask 高亮屏占比峰值 | 中景、近景各量一遍取大 |
| `fullscreen_flash` | 全屏警报次数 > 0 即 true | 必须是 JSON 布尔 |
| `scene.global_particles` | 全部特效同帧粒子峰值 | |
| `scene.frame_draw_calls` | `renderer.info.render.drawCalls` 峰值 | 在动画循环里每帧读一次 |
| `scene.gpu_frame_ms` | `renderer.resolveTimestampsAsync('render')` | 浏览器时间戳有量化，偏乐观，只看量级 |

自己的项目照上表逐字段取数。源码仓的实验室把这一步写成了 `__lab.budgetJson()`（`demo/engine/budget.js`，不随技能分发），可以照着写。


## 9 面片流体 `_meta.fluid` 填法

D9–D13 在 `budgetJson()` 顶层写入 `_meta.fluid`，供预算脚本之外的流体专项复核读取；字段缺失不能当成 0：

| 子字段 | 口径 | 复核规则 |
|---|---|---|
| `rt_kb` | high / med / low 三档流体渲染目标总显存（KB） | 分别对档内 85% 上限 **3480 / 2600 / 1740 KB**；同时保留 90% 告警线 3686 / 2764 / 1843 KB，不以告警线代替硬上限 |
| `caps_85_kb` / `caps_90_kb` / `total_ratio` | 三档上限与 `rt_kb / cap` 比例 | `total_ratio` 按各自档位计算，不跨档比较 |
| `stepPassBudget` | 单模拟步 pass 预算：high **64** / med **44** / low **24** | 与每个 `sim` 的 `passesPerStep` 对照；多网格场景还要核对同帧合计 |
| `sims` / `sims_peak` | 每个网格的分辨率 `res`、状态分辨率 `stateRes`、`jacobiGranted`、`hz`、`passesPerStep` 与峰值在途网格数 | 检查 `granted === true`、`present` 与实际 `onTier` 生效一致；被拒绝或缩水的档位必须记录原因 |
| `cpuMs` / `cpuPassesPerStep` | CPU 流体网格每步耗时与 pass 数 | 与 GPU pass 分开统计；CPU 步耗不塞进 `gpu_frame_ms`，但要核对主线程帧预算 |
| `sprite_kb` / `texture_kb` | 流体显示层图集与静态贴图占用 | 纳入对应特效 `texture_kb`，与 RT 显存分开列，不重复计数 |

`rt_kb` 为 `tier-off` 探针态时仅保留 1×1 RT（约 0.05 KB），不能据此宣称流体三档免费；必须同时列出 high / med 的真实运行读数。
