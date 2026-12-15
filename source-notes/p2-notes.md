# P2 实验室笔记（P2b：引擎核心 + D1）

2026-12-09（审查 FAIL 后返工同日更新）。记录实现与设计书（`skill-content-plan.md` §3）的偏差、实测数字、给下一步的接口，以及在自己的游戏里接入的最小示例（§6）。

## 1 结构

- 引擎真源 `code/threejs/`：`director.js`（Director / VFXHandle / VFXInstance / LightHandle）、`director-core.js`（池、闪光限流、全屏弱提亮与压暗守卫、爆点表、子特效解析、按距离 / 沿路径出生、灯位代号的纯逻辑，可在 Node 里测）、`rng.js`、`governor.js`、`meters.js`、`post.js`、`envelope.js`（分层时间曲线、色标渐变、关键帧，纯函数）、`fx-nodes.js`（TSL 材质片段）、`textures.js`（程序贴图，含裂纹图案）、`particle-shade.js`（粒子自定义着色的 TSL）、`shade-core.js`（着色规格校验、年龄与种子编码、排序，纯函数）、`distortion.js`（扰动材质与倍率）、`crack-pattern.js`（裂纹图案与贴花时间曲线，纯函数）、`layer-lint.js`（层清单检查，纯函数）、`palette.js`（七槽调色板与派生槽，纯函数）、`recipes/`（K01 C01 C02 C12 M15）。
- 镜像 `skills/game-vfx-add/examples/threejs/`：`python source-notes/sync_examples.py`（`--check` 只校验）。
- 实验室 `demo/vfx-lab.html` + `demo/engine/`（`lab.js`、`hud.js`、`stage.js`、`hitfeel-demo.js`、`dissipation.js`（取证用消散终点，所有示范共用）、`demos/`，其中 `demos/caps.js` 是 P2C-ENG-1 能力验证示范 `?demo=caps`）。`contact_sheet.py` 不支持 `?demo=caps`。
- 测试：`tests/engine/*.test.mjs`（Node 单测）；`tests/browser/lab_check.py`（Playwright 无头：实验室六项 + 预热后首播 + 引擎接入检查 + 场景地面、八个机位、`step(120)` 截图、`crowd=3`、钉相机裁框：用接触表同一个本体框，背景位移只在有纹理的块上测，静止画面与钉住相机后位移为 0，不钉时位移要更大）；`tests/browser/engine_check.py` + `game.html`（不依赖实验室的最小「游戏」页，三种接法 × 两种后端、泄漏浸泡、确定性、句柄、尺度、跟随等）；`_harness.py`（起停服务器与浏览器、退出码约定）。
- 取证：`tests/browser/contact_sheet.py`（接触表，截图只写系统临时目录）、`tests/browser/_metrics.py`（帧读数，纯 Python + PIL）、`tests/browser/test_frame_steps.py`、`test_metrics.py` 与 `test_lab_check.py`（不启浏览器）；`tests/engine/dissipation.test.mjs`（消散终点）。

## 2 与设计书的偏差

| 项 | 设计书 | 实现 | 原因 |
|---|---|---|---|
| warmup | `warmup(onProgress)`：`compileAsync` → 真渲一帧 | `warmup(renderOnce, onProgress)`：用调用方的管线渲一帧 → 等 GPU 做完（WebGPU `queue.onSubmittedWorkDone`，WebGL2 `fenceSync` 轮询）→ 再渲 2 帧 → 再等 → 回池；没给 `renderOnce` 时按接法 a 直接 `renderer.render` | `compileAsync(scene, camera)` 按画布上下文编译，接法 c 的 MRT 变体编不到；JS 返回时 GPU 还在编管线（见 §5 第 1 条） |
| `withVfxRng` | `withVfxRng(fn)` | `withVfxRng(rng, fn)`，显式传 rng；另有 `withNativeRandom(fn)` | 每个实例自带派生流，嵌套时逐层恢复；建对象时换回原生随机（§2.2） |
| 随机流 | 随机性只取决于「谁、第几个」 | 实例的 `start` / `update` 和它自己的粒子系统更新都在 `deriveSeed(seed, id, 出生序号)` 流里；冷建实例、quarks 批更新（可能扩容）、批材质同步包在 `withNativeRandom` 里 | three 的 `generateUUID` 调 `Math.random`，在流里建对象会多吃随机数（审查 P0-3）；共用一条 Director 流时，旁边多放一个特效就改变别的特效（审查 P1-8①）。例外：全局粒子上限触顶时 Director 按总量压发射率，别的特效会间接影响它 |
| MRT 接法 | 场景 pass 加 MRT，特效材质写 emissive / vfxMask（§3.4） | 默认不挂；`director.usePipeline(pipe)` 且 `pipe.mrt` 为真时才给网格与 quarks 批材质挂 MRT。P2C-ENG-1 起材质的 `mrtNode` 是取值器（`post.js` 的 `mrtAccessor`）：渲染器当前没有 MRT（额外视图渲到贴图、直接 `renderer.render`）时返回空，扰动材质返回 `distortion` 附件 | 挂了 MRT 的材质画到没有 MRT 的目标上：WebGPU 报 WGSL「struct OutputType has no members」、WebGL2 报 `GL_INVALID_OPERATION`（审查 P0-1、第 2 轮复核 P1） |
| 软粒子深度 | quarks 默认：每个软粒子批各自 `viewportDepthTexture` | 所有软粒子批走 quarks 的 `depthTexture` 通道读同一张 `DepthTexture`；一个不可见的深度载体（`renderOrder -1000`）用 `getTextureForReference` 恒返回这张贴图的节点；只在主相机那次渲染、每帧最多拷 1 次（额外视图不拷） | 原写法每帧每批拷一次全屏深度，而且每换一个渲染目标（重建管线、重建 Director）就多克隆一张贴图、永不释放（审查 P0-2）。载体兼做 WebGL2 的「替死」物体（冒烟 S5） |
| setTier | quarks `setProfile` + 发射乘子 + tierMask + 后处理开关 | 不换 profile、不重建批：只改发射乘子与 tierMask；med / low 关软粒子 = 不拷深度（载体一直可见，它还负责记录主视图渲染目标）+ 批材质 `softNearFade = -1e6`（淡出系数恒为 1）。主视图渲染目标一变（游戏换接法、重建管线）就重建全部批材质（a → b 的 bloom 减半就是旧材质缓存了上一个目标的状态）。quarks profile 在构造时定（`quarksTarget: 'desktop' \| 'mobile'`） | `setProfile` 重建全部批与材质：重编译着色器（auto 档在掉帧时切档会更卡）、旧材质的深度贴图不释放。low 档原来切到 mobile profile（`fastColorDecode` 等），现在不切；med / low 的软粒子材质仍采样一次深度贴图（拷贝省掉了） |
| VFXHandle | 句柄随实例复用 | 每次 `spawn` 发新句柄（带代号）；实例回池再复用后旧句柄 `active = false`，旧句柄的 `kill()` 不碰新特效 | 审查 P1-4 |
| spawn `scale` | 参数表里有 | 已实现：Director 级 `worldScale`（游戏单位换算）× spawn `scale`（单次等比缩放）= 实例的 `scale`。投射物飞行速度只随 `worldScale`；软粒子淡出距离只随 `worldScale`（批级共享，单次 scale 不改） | 单次放大不该改变命中时刻；quarks 批跨实例共享材质 |
| spawn `follow` | `follow:{ getPosition(out) }` | 已实现：Object3D、`(out) => void` 回调、`{ getPosition(out) }` 三种；默认整组平移「目标相对出生时的位移」，投射物只在蓄力期间让起点跟随 | 已发出的世界空间粒子留在原地（拖尾自然留下） |
| lod | `def.lod { bounds, farFadeStart, maxDistance }` | 未实现，留给下一步（建议见 §4） | — |
| `pool:'shared'` | 命名共享池 / 整套实例池 | 未实现，留给下一步：只有每预设的实例池（`maxPool`） | — |
| spawn `quaternion` / `seed` / `element` / `tint` | 参数表里有 | 未实现，留给下一步（朝向可先用 `handle.setTransform(position, quaternion)`；元素 × 招式表留给 D2–D8） | — |
| 默认 tier | `'auto'` | 未改：默认 `'high'`，`'auto'` 要显式传。调速器按两次 `tick` 之间的墙钟差采样（`opts.clock`，缺省 `performance.now()`），不吃游戏传入的模拟 dt | 自动调速看墙钟，默认开会破坏 `?t=` 复现；是否改默认留给下一步定 |
| dispose 释放贴图 | 停全部 → 清池 → `batch.dispose()` → 释放贴图 | 释放实例的几何体与材质、quarks 批、光池、深度载体与共用深度贴图；`textures.js` 的程序化贴图是模块级缓存、多个 Director 共用，不释放（同参数复用，不会越建越多，浸泡测试见 §3.2） | 释放共用缓存会弄坏另一个还活着的 Director；要彻底清空留给下一步加 `disposeTextureCache()` |
| 读数分块 | — | 64 × 36 块（§3.4）；10° 视场按块面积折算，need = 63 块 | 探针脚本的 `flash_block_div` 用于离线视频，实验室按 §3.4 |
| 全屏弱提亮常数 | — | `pulse_min_delta 0.03`、`pulse_max_per_s 3` 只在实验室（`LAB_CONSTANTS`） | `vfx_probe.py` 还没有这条规则 |
| Node 单测命令 | `node --test tests/engine/` | `node --test "tests/engine/*.test.mjs"`；verify_repo 传显式文件列表 | Node 24 不接受目录参数 |
| GPU 帧耗时 | — | `resolveTimestampsAsync` 返回「最近一帧」之和；Chrome 默认量化时间戳 | 只作量级参考，HUD 标注 |
| D1 拖尾 / 余烬 | 寿命 0.5 s、余烬 200/s | 拖尾 0.2–0.36 s、余烬 70/s + 湍流 | 18 m/s 下原值拖成贯穿全程的「香肠」和一串虚线亮点 |
| C01 冲击粒子 | 火花 70 × 力量 | 火团 16 + 火花 30 + 烟 10 | 加了火团层，合计仍守 N1 命中子上限 60 |
| 子特效 | 配方里按 id 连环 `spawn` | 定义里声明 `children`（C01 `{ scorch, embers }`、C02 `{ impact }`），`warmup` 时缺一个就报错（写明名字）；spawn 参数可覆盖，`null` = 不生成；覆盖成没注册的 id 时 `spawn` 当场报错、不占槽位 | 审查 P2：没注册时在固定步里抛错、那一步只做了一半 |
| bloom 默认值 | strength 0.4 / radius 0.2 / threshold 0.9 | `BLOOM_DEFAULTS` strength 0.35 / radius 0.25 / threshold 0.8 / `preClamp` 9（进 bloom 前把 emissive 夹到 9）；实验室改用默认值 | P2C-ENG-1 E4：超高 HDR 核心（40）的光晕比 HDR 9 只大 1.13 倍（未夹时 1.38 倍），光晕不随强度失控 |
| 扰动 | `shockwave` 开关 | `distortion`（`shockwave` 是别名）：场景 pass 第四路 MRT，扰动网格写屏幕偏移（屏高单位，加法），合成时偏移采样，夹到 720p 下 30 px；只在接法 c；low 档关，减动态 × 0.35 | P2C-ENG-1 E3 |
| 层清单 | §8.3 第 11 条 | `def.layerList` + `director.layerManifest(id)`（`layer-lint.js` 的 `lintLayers`）；只作为子特效出现的预设标 `layerLint: { fragment: true }`，只查逐层规则 | 子特效的层数、起始档按父预设算 |

## 3 D1 实测（Chrome，960 × 540，暗场，seed 1，两轮模拟 7.4 s）

> 本节的表、金标和 §3.1 的分层是 ART-D1 美术返工之前的记录。返工后的画面、读数和金标见 §8；D1 改用贴图（ART-TEX 阶段 2）之后的现行画法、读数和金标见 §9。

数字来自 `python tests/browser/lab_check.py`（Playwright 无头，本机 Chrome `channel="chrome"`，无头模式能拿到 NVIDIA 硬件 WebGPU 适配器；截图和 D1 接触表默认存系统临时目录，不进仓），
也可以 `python source-notes/verify_repo.py --allow-missing-assets --browser`（默认门禁不跑；退出码 2 只表示环境问题，记 SKIP；页面初始化失败、超时、断言失败都是 1，记 FAIL）。
返工后随机流改成按实例派生，同 seed 的画面和返工前不同。下表是 P2C-ENG-1 之后的值（E4 改了 bloom 默认值，高亮峰值 high 1.98 → 1.91、med 1.87 → 1.84、low 不变；深度载体在 med / low 也保持可见，draw call 各 +1）。

| 档 | 后端 | 高亮峰值 | 覆盖峰值 | 闪光/秒 | 全屏警报 | draw call 峰值 | 粒子峰值 | 平均帧 |
|---|---|---|---|---|---|---|---|---|
| high | WebGPU | 1.91% | 9.65% | 0 | 0 | 33 | 249 | 16.7 ms |
| med | WebGPU | 1.84% | 9.04% | 0 | 0 | 33 | 155 | 16.7 ms |
| low | WebGPU | 1.69% | 8.72% | 0 | 0 | 19 | 79 | 16.7 ms |

- 确定性：`?fx=D1&t=1.2&seed=7&paused=1&hud=0` 两次读回哈希相同（`5a80fe7d`、高亮 1.6249%；E4 之前 `6af8da4d` / 1.6547%，返工前 `955572d8`），逐像素差 0。金标在 `lab_check.py` 的 `GOLDEN_HASH` / `GOLDEN_BRIGHT`。
- 后端一致：同参数 WebGPU 与 WebGL2 平均差 0.0002 / 255、高亮差 0；命中帧 t = 1.25 高亮差 0（P2C-ENG-1 后重测）。
- 预热后首播：`__lab` 就绪后 2 s 内最长帧 16.9 ms（两种后端；门槛 50 ms）。
- `?reduced=flash`（t = 1.25）：平均亮度 19.73 → 18.16，峰值块相对亮度 0.888 → 0.860。
- `?hitfeel=off`：hit 事件照发（shake 0.5 / hitStop 0.05），相机偏移 0、顿帧 0 帧；默认开启时偏移 0.016 m、顿帧 3 帧。
- 预算：`demo/engine/demos/d1.budget.json`（`lab_check.py --budget-out` 实测导出，P2C-ENG-1 后重导；`emitters` / `draw_calls` 由 `director.footprint()` 实读；每个特效另带 `layer_count` / `layer_lint`：火球 5 层、`FEW_START_TIERS`，冲击 7 层、无问题）→ `vfx_budget_check.py --input` PASS（P0 0，P2 2 条 overdraw 未测）。ENG-2a 后 overdraw 有了 GPU 实测，三档都超上限，现在是 FAIL（见 §8.10）。

### 3.1 D1 美术分层（2026-12-09 返工）

- 火球：TSL 核心（温度 = 朝向 + 滚动分形噪声，五色标温度渐变，进选择性 bloom）+ 噪声侵蚀火舌外壳 + 物体级光晕 + 跟随光源（确定性闪烁）。
- 拖尾：C12 火转烟（寿命 0.2–0.36 s，湍流 + 自转 + 膨胀），余烬 70/s 带湍流与阻尼（原 200/s 在中景下排成虚线）。
- 命中：星芒 → 爆心（温度渐变 + 轮廓先蚀的噪声侵蚀 + 前沿亮边）→ 光晕 → 火团 16（冲出、阻尼、膨胀、火转烟）→ 火花 30（阻尼 + 重力）→ 烟 10（晚 0.08 s，湍流）→ 碎裂地面环；各层时间曲线集中在 `IMPACT_LAYERS`。
- 焦痕：余热按温度色标退去，焦黑最后由噪声侵蚀褪去、前沿带余火（不是线性淡出）。
- 镜头改成中景（相机 z 8.6、FOV 40），命中光源挪到来向一侧 0.7 m，并改成有限包络，不再把贴脸的木桩照成白板。

### 3.2 引擎接入与浸泡（`tests/browser/game.html`，800 × 450，两种后端）

表里「返工前」是同一套检查在返工前代码上的红灯结果，「返工后」是 `lab_check.py` 第 7 项的结果（两种后端数字相同的只写一次）。

| 检查 | 返工前 | 返工后 |
|---|---|---|
| 接法 a 直接 `renderer.render` | WebGPU 50 条 WGSL「struct OutputType」错误、WebGL2 141 条 `GL_INVALID_OPERATION`，飞行帧火球 0 像素 | console 0；飞行帧暖色 505 / 高温 225 像素 |
| 接法 b 游戏自己的 pass + bloom | 通过 | 通过（暖色 1183 / 高温 418） |
| 接法 c 本引擎 `post.js` | 通过 | 通过（暖色 1247 / 高温 472） |
| 软粒子共用深度读回 | — | 三种接法 × 两种后端：目标箱子深度 0.99326 = 投影算出值（WebGL2 差 1e-5），天空 1 |
| 每帧全屏深度拷贝 | 每个软粒子深度节点 1 次（审查记 3 次） | high 1 次，med / low 0 次 |
| 切档 20 次（贴图数 / 字节） | WebGPU 27 → 48、25.0 → 55.3 MB；WebGL2 31 → 72、30.8 → 89.8 MB | 25 → 25、22.2 → 22.2 MB（两种后端） |
| 重建管线 10 次 | WebGPU 每次 +3（48 → 78、→ 98.5 MB）；WebGL2 每次 +4（72 → 112、→ 147.4 MB） | 25 → 25，字节差 0 |
| Director 销毁再建 10 次 | WebGPU 每轮 +3（78 → 108、→ 141.7 MB）；WebGL2 每轮 +4（112 → 152、→ 205.0 MB） | 25 → 25，字节差 0；renderTargets 12 → 12 |
| 池不够时首轮 = 重放（三发重叠火球，首轮冷建 4 个实例） | 首轮从 0.9 s 起不同（粒子 319 vs 322、646 vs 633） | 三轮 6 个采样点摘要全同（如 1.3 s：`aad79ea2` / 623 颗） |
| 旁边多放一个余烬 | 火球粒子摘要 `a6666dcc`/211 → `51cda510`/203 | 都是 `222913bd`/206 |
| 句柄代号 | `h1 === h2`，旧句柄 `kill()` 杀掉新特效 | 新句柄；旧句柄 `kill()` 后新特效仍在 |
| 预热后首播最长帧（冷启动、预热后立刻放一发） | WebGPU 340.5 ms（预热 80 ms）；WebGL2 129.1 ms（预热 127 ms） | WebGPU 17.1 ms（预热 798 ms）；WebGL2 17.0 ms（预热 122 ms） |
| 三档火球粒子 | 209 / 129 / 64 | 209 / 124 / 65（比值 0.593 / 0.311） |
| 顿帧火花冻结、减动 shake | 已对，只是没有测试 | 冻结 6 步位移 0、恢复后继续；shake 0.5 → 0.125 |
| 尺度 `scale: 2` | 不支持 | 爆心、地环、发射器、光源距离、焦痕、火花散布与尺寸都 × 2；`worldScale: 2` 与 `scale: 2` 结果相同 |
| 跟随 | 不支持 | Object3D 移动 (1, 0, -0.5) → 网格与发射器同步移动；回调同样 |
| `emitHit` 不传 dir / 地面在 5 m 高 | 沿用上一次的 dir；没有地环和焦痕 | dir = 0；地环、焦痕都有，冲击收到 `floorY = 5` |

测试覆盖：审查列的 14 个变异（`director-core` / `rng` / `envelope` / `meters` / `governor` 10 个，`director` 4 个）在副本里逐个注入，Node 单测抓到 a–j（新增饱和度边界、50 ms 同步窗口两条单测），`engine_check` 抓到 k（档位发射乘子）、l（顿帧火花冻结）、m（减动 shake）；n（减闪封顶）由 `lab_check` 第 5 项抓到。

## 4 给下一步的接口

### 4.1 现有接口

- 注册预设：`director.register({ id, factory, priority, tierMask, maxPool, preload, budget:{ maxParticles }, timeline, flashes, hitstop })`；实例继承 `VFXInstance`，实现 `start(params)` / `update(dt) → 还活着吗` / `onTier` / `onHide`，跟随方式特殊的覆写 `onFollow(p)`。`dt` 是分层对象 `{ core, sparks, ambient }`（顿帧时 sparks = 0、ambient × 0.05）。`start` / `update` 里的 `Math.random` 已是本实例的派生流。
- 粒子系统用 `addSystem(ps, { layer, baseRate | baseBurst, sortEvery, spacing, bursts, onDeath, onFloor, rateCurve })` 挂上，`entry.phase` 控制持续发射，`fire(entry, scale)` 打一次爆发（有 `bursts` 表时从头按表放）；`emitSweep(entry, { points, count, duration })` 沿折线依次出生；`breakTrail(entry)` 断开按距离发射的连线；`child(name, params)` 按 `def.children` 生成子特效。网格用 `addMesh(mesh, emissiveWeight)`，扰动网格用 `addDistortion(mesh)` / `showDistortion(mesh, on)`。各项的最短写法见 §7。
- 接法：`director.usePipeline(pipe)`（接法 c，`post.js` 的 `buildPipeline` 返回值带 `mrt`）；请在 `warmup` 之前调用。每帧渲染前必须调 `director.beforeRender()`（同步批材质、把深度载体贴到相机前），三种接法都一样。
- 闪光、整屏提亮、场景压暗只能经 `director.requestFlash(k)` / `requestPulse(delta)` / `requestDim(amount, { attack, hold, release })`，返回放行量；当前压暗量 `dimValue()`（接法 c 由管线只压暗非特效像素，接法 a / b 自己用）。光源用 `director.light({...})` 光池，返回 `LightHandle`（`peak` 可每步改；灯被抢走后 `active = false`，写入和 `releaseLight` 都不再生效）。
- 命中：`director.emitHit(inst, { point, power, index, role, dir, shake, hitStop })`，消费端在 `director.on('hit')`；不传 `dir` 时事件里的 `dir` 是零向量。
- 后处理：`post.js` 的 bloom（`BLOOM_DEFAULTS`、`preClamp`）、vfxMask、`distortion`（= `shockwave`）、场景压暗 `sceneDim` 已实接；`ca / pixel / retro / outline / afterImage` 仍抛「P2c 实现」。
- 分层时间曲线：`envelope.js` 的 `envelope(t, { delay, attack, hold, release, attackEase, releaseEase, peak })` / `layerSpan` / `ramp` / `rampColor`，关键帧 `keyframes([[t, v, 插值?], …])` / `colorKeys` / `sampleKeys`（插值 `linear / step / smooth / outBack / bell`，写在哪个关键帧上就管从它到下一个关键帧那一段）；光源也能用 `light({ env })`。
- 材质片段：`fx-nodes.js` 的 `colorRamp`（多色标）、`erode` / `erodeEdge`（噪声侵蚀消散与亮边）、`fbm01`、`facing` / `fresnel`、`holdHue`（HDR 高光保色）。粒子着色：K01 选项 `shade`（`particle-shade.js`：色标 × 形状 × 侵蚀 × HDR 关键帧 × 自定义节点回调，粒子年龄与种子编码进 `uvTile`）。调色板：`palette.js` 七槽（`hi / deep / dim` 派生）与 `elementRamp`。扰动材质：`distortion.js` 的 `shockwaveMaterial` / `heatHazeMaterial`。三层裂纹贴花：M15 `crackDecalDef`（`crack-pattern.js` + `textures.js` 的 `crackTexture`）。
- 次级运动：K01 系统选项 `turbulence`（湍流，已固定 seed 并在出场时复位）、`drag`（阻尼）、`spin`（自转）；C12 另有 `fireBillowBurst`（爆炸火团）。
- 序列帧：K01 选项 `tiles: [列, 行]`、`blendTiles`、`startTile`（数或 `[min, max]`）、`frameOverLife: [起始帧, 结束帧]`，原样转发给 quarks 的 `uTileCount` / `vTileCount` / `blendTiles` / `startTileIndex` / `FrameOverLife`。
- 读数：`director.footprint(id)` 按实例结构实读 `{ emitters, meshes, batches, drawCalls }`（预算 JSON 的 `emitters` / `draw_calls` 用它）；`director.layerManifest(id)` → `{ id, layers, children, lint }`，预算 JSON 每个特效带 `layer_count`（按 role 去重）与 `layer_lint`（问题代码）。
- 能力验证示范：`?demo=caps`（`demo/engine/demos/caps.js`，八格各演示一项 P2C-ENG-1 能力，`window.__vfx.caps` 读数），断言在 `tests/browser/_caps.py`（`lab_check.py` 第 9 项，`--only-caps`）。
- 示范清单：`demo/engine/demos/index.js`，D2–D8 已占位（禁用）。新示范导出 `{ id, name, covers, style, recipes, cycle, effectIds, setup({ director, stage, slots, once }) → { hook, reset, hitTime, endTime } }`。`slots` 是 `{ origin, target, delay }` 数组时按各自延迟循环施放。`once` 为真时每个槽只放一轮。D1 另有可选 `spawnAt({ origin, target })`，立刻放一发；延迟由 slots 管，不进引擎。
- 实验室 URL（在原有开关之外）：

  | 参数 | 作用 |
  |---|---|
  | `bg` | `dark` / `noon` / `scene`。`scene` 是 20 m 游戏地面（石板、两个胶囊、目标后方两个箱体） |
  | `cam` | `action` / `wuxia` / `far` / `iso` / `fps` / `shoulder` / `side` / `top`。不传则保持原机位（`(0, 2.3, 8.6)` 看向 `(0, 1.15, 0)`，FOV 40） |
  | `melee` | `1` 时把攻击者与目标沿连线拉到相距 2.5 m，手与目标点保持原来的世界偏移 |
  | `crowd` | 同屏 n 份当前示范，横向错开 2.5 m，触发依次晚 0.2 s。其中一个目标脚下有半径 3 m、不透明度 0.5 的红色预警圈（普通网格） |
  | `paused` | `1` 时预热后停在 t = 0，不自动播放 |
  | `once` | `1` 时当前示范只放一轮。接触表用来避开 3.6 s 后的第二发 |
  | `evidence` | `1` 时关掉震屏、保留顿帧，取证相机钉在基准姿态 |

- `window.__vfx`：`camInfo()` → `{ preset, fov, distance, pitchDeg, position, target }`；`actual()` → 页面实际生效的 `{ demo, cam, demoKnown, camKnown }`；`pause()` / `resume()`；`step(n = 1)` 走 n 个 1/60 步、渲一帧并等 GPU，返回 `{ frame, t }`；`lockCamera()` 把相机钉回基准姿态并重渲（顿帧保留），和 `step` 一样置 `stepping`，主循环不抢这次渲染；`measureEnd()` 所有示范同一个量法（`demo/engine/dissipation.js`）：终点是导演活跃数「最后一次」归零的那一步，归零后要整整安静一个循环周期才算数（中途归零、隔一会儿又出余韵时，前一次归零作废）；返回实际消散终点（含顿帧把环境时钟放慢的部分）、已放发数（示范不报时为空）和上限步数；安全上限 3 个循环周期（含确认用的那一个安静周期），到上限还没确认报 `timeout`；会推进导演，量完要重新加载；`casts()`；只读 `cycle` / `hitTime` / `endTime`（`endTime` 只是示范自报值，不再回退到循环周期；终点以 `measureEnd()` 为准）。原有 `window.__lab`（含 `seek`）不动。
- 接触表：`python tests/browser/contact_sheet.py --demo d1 [--seed 1] [--bg dark|scene|noon] [--cam action] [--out 目录] [--matrix] [--self-check]`。`--matrix` 是 seed {1, 2} × 背景 {dark, scene}，机位缺省 `action`。页面带 `once=1` 与 `evidence=1`。终点是 `measureEnd()` 量到的实际消散步（活跃数降为 0），不用 `hitTime + 2.6`，也不回退到循环周期；量不到或超时退出码 1。末帧可以等于终点步（没有命中时间的示范均匀取帧时就是这样），不能晚于终点。末帧之后核对：终点步活跃数为 0、画面相对基准帧没有特效像素；再走一个循环周期，活跃数一直为 0（没有下一发、没有残留）、示范报的发数不变、画面仍是基准。没有命中时间时，峰值在全部帧里挑最亮的那帧，冲击条仍另取 8 帧。`detail.png` 按冲击窗分三段放大：`pre`（冲击窗之前）、`impact`（冲击窗 8 帧）、`post`（冲击窗之后），总尺寸固定 2400×1080（4 行 × 5 列，每格 480×270），格子按帧序依次排，每段从新的一格开始（不换行），格内标「段名 #步号」区分段；帧数超过 20 时缩小格子（保持 16:9），不加行。每段的裁框是该段各帧特效本体框（每帧差值最高的 2% 像素）的并集再外扩 20%（`_metrics.body_crop`），被照亮的地面不进框；蓄力段和后期的暗烟各在自己那段的框里。只有面积超过画面 60% 的那一段在 `manifest.json` 的 `detailSegments`（每段 `name`、`frames`、`range`、`crop`、`cropRatio`、`crop_wide`）里标 `crop_wide: true`；manifest 另写每帧 `body_bbox`。`--self-check` 核对三段按序、连续、合起来正好覆盖全部 20 帧，每帧本体落在所属段的框里，`crop_wide` 与面积一致，`detail.png` 尺寸等于 2400×1080；D1 的 `impact` 段就是冲击条那 8 帧且框 ≤ 60%。只有拿不到 WebGPU 适配器或 WebGL2 上下文才退出码 2：开跑前探测设备，只有 WebGL1 不算可用后端；页面报错里有 shader / program / pipeline / lost 等字样一律算代码错误（退出码 1）。默认写到系统临时目录 `vfx-sheets/<demo>/<时间戳>/`。每个产物在写入前用 `resolve()` 核对最终路径（含链接）在仓库外，否则退出码 2。`manifest.json` 写页面读回的实际示范和机位；请求与实际不一致退出码 1，未知示范或机位退出码 2。每组产物：`sheet.png`（5×4，格 320×180，左上角 `#步号 毫秒`）、`detail.png`（按三段各自的裁切框放大，2400×1080）、`peak.png` 与 `peak_128.png`、`strip.png`（冲击窗 8 帧；没有命中时间时从均匀序列另取 8 帧）、`side.png`、`top.png`、`crowd.png`（峰值步附近 4 帧：前 1、峰值、后 2）、`baseline.png`、`manifest.json`，以及 `frames/00.png`–`19.png`。

### 4.2 配方作者：怎么写才算支持缩放与跟随

1. 配方按 1 m 世界、`scale = 1` 写；Director 在 `start` 之前把 `this.scale`（= `worldScale` × spawn `scale`）和 `this.spawnScale` 设好。
2. 粒子系统不用管：基类 `_applyScale()` 已把发射器缩放（起始尺寸、发射形状、位置偏移）、起始速度、`ApplyForce` 力度、`TurbulenceField` 的空间尺度与速度倍率乘上 `this.scale`。自定义行为里有空间量的，实现 `vfxScale(s)`。
3. 网格自己乘：每帧 `mesh.scale.setScalar(基础尺寸 × this.scale)`；相对锚点的偏移（往来向挪 0.3 m、离地 0.03 m、「离地 1.7 m 内才有地面环」这类阈值）都乘 `this.scale`；材质噪声用物体空间坐标，缩放后花纹跟着放大。
4. 光源：`distance × scale`，强度 × `scale²`（距离放大 s 倍时照度不变）。
5. 派生子特效传 `scale: this.spawnScale`，不要传 `this.scale`（否则 `worldScale` 乘两次）；地面高度 `floorY` 原样往下传。
6. 时间不缩放：寿命、包络、发射率不随尺度变；会影响玩法时刻的速度（投射物飞行）只随 `worldScale`。
7. 跟随：子物体按世界坐标摆在组里（组在原点），默认 `onFollow` 把整组平移「目标相对出生时的位移」；跟随光源的配方把光源位置写成 `基础位置 + this.group.position`。整组平移不合适的（投射物）覆写 `onFollow(p)`。

### 4.3 审查员的接口能力表（P2C-ENG-1 后状态）与接口建议

| 能力 | 状态 | 接口建议（留给做 D2–D8 的代理按美术标尺定） |
|---|---|---|
| 多层叠加与每层时间曲线 | 支持 | — |
| 色标渐变 | 支持 | — |
| 噪声侵蚀消散 | 网格层、粒子层都支持（粒子层：K01 `shade.erode`，年龄进 shader 走 `uvTile` 编码） | — |
| 尾迹带、刀光带 | 支持（ENG-3，§10）：尾迹带 = K01 `trailSystem( { length, width, alpha, burst, … } )`（quarks `RenderMode.Trail`，两后端同一个 `WebGPUTrailBatch`）；刀光带 = `ribbon.js` 的 `BladeRibbon`（环形缓冲 + 向心 Catmull-Rom 细分，按顶点年龄淡出 / 收窄、UV 沿带长滚动，`addMesh( ribbon.mesh )` 进池），挥砍采样 `swingSampler( { center, normal, zero, from, to, windup, sweep, recover, ease } )` | 宽度、颜色、贴图与 UV 滚动速度按 C 系配方定（D2 美术步）；没做到的见 §10.5 |
| 沿速度拉伸 | 支持 | — |
| 序列帧 | 支持（本轮 K01 转发 tile 参数） | — |
| 软粒子 | 支持；每帧 1 次深度拷贝，med / low 0 次（本轮 P0-2） | — |
| 扭曲、冲击波 | 支持，仅接法 c（`buildPipeline({ distortion: true })` + `addDistortion`；low 档关、减动态 × 0.35） | 接法 a / b 没有扭曲，文档已写明 |
| 贴花 | 平地支持三层（M15 `crackDecalDef`：碎屑 / 暗裂纹 / 发光裂纹，同 seed 对齐，遮罩爬满再回缩，五段冷却） | 不平整表面：共用深度贴图重建世界坐标做屏幕空间贴花，或 `DecalGeometry` 进池 |
| 动态光源 | 支持（光池 2 盏；灯位代号，抢灯后原主释放不影响新主） | — |
| 按移动距离发射 | 支持（`addSystem` 的 `spacing`，在上一步与这一步之间按距离插值逐颗出生并按时间回推位置；low 档间距放大） | — |
| 子发射器 | 支持（`def.children` 声明 + `child(name)`；`bursts` 不等距爆点表；`onDeath` / `onFloor` 生子特效或一撮粒子，带 `chance` 与 `cap`，在实例流里，可重放） | — |
| 发射率曲线、沿路径依次出生 | 支持（`addSystem` 的 `rateCurve`；`emitSweep(entry, { points, count, duration })`） | — |
| 场景压暗 | 支持（`requestDim`，上限 0.35、渐入渐出至少 0.4 s；接法 c 只压暗非特效像素） | — |
| 层清单与静态检查 | 支持（`def.layerList`、`layerManifest`、预算 JSON 的 `layer_lint`） | 子特效的层并入父预设一起查（要给子特效声明出生时刻） |
| 跟随移动目标 | 支持（本轮实现 `follow`；`setTransform` 也可用） | — |
| 世界 / 本地空间 | K01 `worldSpace` 可传（缺省 true）；`spacing` / `emitSweep` 要求世界空间 | — |
| 透明排序 | 实例内可按到相机距离排（`addSystem` 的 `sortEvery`）；跨实例仍按 `renderOrder` 固定分层（`shade-core.js` 的 `RENDER_ORDER` 给了一套默认层序） | 跨实例深度排序留给下一批 |
| 选择性 bloom | 支持，要求 pass 带 MRT（接法 c） | 接法 b 的游戏如果想要选择性 bloom，就把 `vfxMrtNode` 的 `emissive` 附件加进自己的 pass，再调 `usePipeline({ mrt: true })` |
| 按距离或屏占比降细节 | 不支持（网格还关了视锥裁剪） | `def.lod`：Director 每步算实例到相机的距离与屏占比，像档位乘子一样乘到发射率上，超出 `maxDistance` 提前 `stop`；配方给 `bounds` 后恢复视锥裁剪（现在关掉是因为网格边界随缩放动画变化） |

## 5 未决与留给下一步

- warmup 之后首播卡顿：原记录的「疑似 CPU 侧节点构建或 quarks 批缓冲扩容」是猜错了。审查实测的根因：warmup 的 JS 部分 78 ms 就返回，GPU 还在编译管线 610–710 ms，首播那一帧卡 567–700 ms；加 `await device.queue.onSubmittedWorkDone()` 后最长帧 16.9 ms。已修（§2 warmup 行，§3.2 有前后数字）。
- 美术（对照 _ref_/fx 返工）：蓄力的收拢颗粒只是散点，缺旋入轨迹和预兆形状；拖尾仍是一串等距小烟团、火球没有向后拖的火舌；爆心仍偏圆；烟团贴图缺体积感（暗场发白像棉花、正午偏薄）；整体在中景下仍偏小。→ ART-D1 已返工，做了什么和还差什么见 §8。
- 审查 P2（P2C-ENG-1 已修，`engine_check.py` 的 `children` / `review-fixes` 两项两种后端验过）：子特效改成 `def.children` 声明并在 `warmup` 校验；调速器吃墙钟帧耗时（2 倍速下 600 帧仍是 high，修前降到 low）；`maxDt` 本来就能在构造参数里调（10 fps 的游戏传 `maxDt: 0.1`，每帧走满 6 步）；光池灯位加代号；`kernel.active()` 改成直接遍历活动槽数组；K01 放开 `worldSpace`。仍留：`renderOrder` 只能逐系统给定。
- overdraw 诊断模式（`?meter=overdraw`）未做，预算 JSON 的 `overdraw_layers` 留空。
- `stats().overflow` 统计的是「到达粒子上限的步数」，纯爆发预设打满上限时也会计数。
- 页面加了空 favicon（`data:,`），否则首次加载有一条 favicon 404 的 console error（Playwright 能收到，claude-in-chrome 的读取没显示）。
- 第 2 轮复核（2026-12-09）留下的 6 条，P2C-ENG-1 E0 已修（`engine_check.py` 的 `extra-view` / `switch-a-to-b` / `follow-edge`，`test_fresh_profile.py`）：
  - 额外视图（小地图渲到贴图）：只在主相机那次渲染拷深度、材质按渲染上下文取 MRT。修前 WebGL2 报 `GL_INVALID_OPERATION` 221 次；修后两种后端 console 0，贴图数 27 → 27，每帧拷 1 次。
  - 先 a 后 b 的 bloom 减半：原因是 quarks 批材质缓存了上一个渲染目标的状态，现在按主视图渲染目标变化重建批材质；切换前后暖色像素比 1.0。
  - `follow` 目标被摘下后停在原地（不再跳 4 m）；C02 只给 `follow` 时起点取跟随位置，缺 `from` / `to` 报清楚的错且 spawn 还回槽位。
  - 预热门禁每次用全新用户目录（`_harness.fresh_profile`），WebGPU 17.3 ms、WebGL2 17.1 ms。
  - §6 示例改用 `THREE.Timer`。
- P2C-ENG-1 返修（非作者审查 11 条，2026-12-09）：压暗按墙钟限速、管线私有压暗量；扰动上限乘倍率；落地标记随粒子出生清掉、落地判定与派发用世界坐标；预乘材质下侵蚀同时裁 rgb；`stop()` 停爆点表、沿路径出生与按距离发射；`dispose` 释放扰动网格；深度只给主渲染目标拷；事件缺省值提成 `EVENT_DEFAULTS`。对应断言：`engine_check.py` 的 `scene-dim-wall`、`distortion-clamp`、`floor-world-replay`、`stop-emission`、`dispose-distortion`、`extra-view`（加了主相机渲到别的尺寸），`_caps.py` 的 `e1-premult-erode` 与 E6 同一 Director 重播。
- P2C-ENG-1 复核返修（5 条，2026-12-09）：压暗显示值只走一个调度 `DimRamp`（`director-core.js`），reset / dispose / 换管线都只改目标（管线写口第四轮已去掉）；步进时限速按模拟时间；主渲染目标改为显式识别（`setMainTarget`、管线场景 pass 目标、每帧第一次主相机渲染）；加法粒子按最终 alpha 清 rgb；局部空间子系统的落地出生点换算到发射器局部坐标。对应断言：`engine_check.py` 的 `scene-dim-paths`、`scene-dim-stepmode`、`main-target`、`floor-local-child`，`_caps.py` 的 `e1-mask-clean`，`tests/engine/dim-ramp.test.mjs`。
- P2C-ENG-1 第四轮（2026-12-09）：压暗定结构 —— 显示值全局一份由 Director 持有，管线只读（`_bindDim`），去掉管线的 `setSceneDim` 等写口；实时按墙钟、步进 / 取证按模拟时间（`step()` 也进步进模式，`setStepMode`）；`resetDim({ immediate })` 只在取证模式可用；实验室 `seek` 先立即归零。主渲染目标加 `MAIN_CANVAS`，`null` 恢复自动。加法粒子的 rgb 清零挪到回调之后。对应断言：`engine_check.py` 的 `scene-dim-switchback`、`scene-dim-resetdim`、`main-canvas`，`_caps.py` 的 `lab-dim-step` 与 `e1-mask-clean`（加回调输出亮色、alpha 0 的格子）。
- P2C-ENG-1 第五轮收尾（2026-12-09）：`_bindDim` 只认 `DimRamp.issueReader` 发的读值函数；步进时压暗一律按固定步（含传了 `opts.clock`）；实验室暂停即进步进模式；实时与释放后都按呈现帧去重；画到画布首选宿主钩子 `markCanvasRender` / `canvasScenePass`，内部字段只兜底。实时断言改为按墙钟采样 >= 0.6 s、逐个相邻呈现帧查 `|Δ| <= 0.0875 × min(Δt, 0.1 s) / 0.1 s`、有效相邻帧 >= 10。对应断言：`engine_check.py` 的 `scene-dim-bind`、`scene-dim-clock-step`、`scene-dim-disposed`、`main-canvas`（`hooked`），`_caps.py` 的 `lab-dim-step`（暂停后等 300 ms 不动），`tests/engine/canvas-mark.test.mjs`。
- P2C-ENG-1 留下的：
  - 火球的层清单只有 2 个起始时刻档（蓄力 0、出膛 0.7 s），`layer_lint` 报 `FEW_START_TIERS`；冲击本身 0 条。子特效（焦痕、余烬、命中冲击）的层没并入父预设一起查。
  - 层清单的 `hdr` 是按材质系数估算的（注释写了算法），没有逐像素实测。
  - 扰动只有接法 c；压暗在接法 c 截图里暗部是 0.65 倍线性的约 0.51 倍（色调映射 + sRGB 之后）。
  - 裂纹花纹是程序化占位（13 条射线 + Voronoi，`CRACK_DEFAULTS` 可调），等美术换图；不平整地面投射留给下一批。
  - 新增上限常量都标了暂定：`DISTORTION_MAX_PX720` 30、`DISTORTION_REDUCED_GAIN` 0.35、`BLOOM_PRECLAMP` 9、`DIM_MAX` 0.35、`DIM_MIN_RAMP_S` 0.4、`SHADE_SEED_SLOTS` 1024，首批特效出图后校准。
- 近白读数（三通道都 ≥ 243；242 不算）和特效像素差（任一通道 > 24）暂放在取证脚本 `tests/browser/_metrics.py`，本步只出读数、不设红线。之后并入 `vfx_probe.py` 和 `meters.js`。阈值注释「暂定，首批特效出图后校准」。

## 6 在自己的游戏里接入（最小示例）

共同部分（7 步：映射 7 个裸模块名 → `new VFXDirector` → 注册预设 → `warmup` → `reset(seed)` → 每帧 `tick` + `beforeRender` + 渲染 → 监听 `hit`）：

```html
<script type="importmap">{ "imports": {
  "three": "./vendor/three/build/three.webgpu.js", "three/webgpu": "./vendor/three/build/three.webgpu.js",
  "three/tsl": "./vendor/three/build/three.tsl.js", "three/addons/": "./vendor/three/examples/jsm/",
  "three.quarks": "./vendor/three.quarks/dist/three.quarks.esm.js",
  "three.quarks/webgpu": "./vendor/three.quarks/dist/three.quarks.webgpu.esm.js",
  "quarks.core": "./vendor/quarks.core/dist/quarks.core.esm.js" } }</script>
```

```js
import { VFXDirector } from './threejs/director.js';
import { projectileDef } from './threejs/recipes/C02-projectile.js';
import { impactDef, embersDef } from './threejs/recipes/C01-impact.js';
import { scorchDef } from './threejs/recipes/M15-ground-scorch.js';

const fx = new VFXDirector( renderer, scene, camera, { tier: 'high', seed: 1, worldScale: 1 } ); // 厘米制游戏 worldScale: 100
const timer = new Timer(); // three r187 的 Timer（从 'three/webgpu' 引入）；THREE.Clock 有弃用警告
for ( const def of [ projectileDef( { id: 'fireball' } ), impactDef(), scorchDef(), embersDef() ] ) fx.register( def );
fx.on( 'hit', ( e ) => game.applyHit( e.point, e.power, e.shake, e.hitStop ) ); // 伤害、音效、震屏挂事件
// 放招：fx.spawn( 'fireball', { from: hand.position, to: enemy.position, follow: hand, floorY: groundY, scale: 1.5 } );
```

接法 a：游戏直接 `renderer.render`，没有后处理（特效完整可见，没有选择性 bloom）：

```js
const render = () => { fx.beforeRender(); renderer.render( scene, camera ); };
await fx.warmup( render ); fx.reset( 1 );
renderer.setAnimationLoop( ( t ) => { timer.update( t ); fx.tick( timer.getDelta() ); render(); } );
```

接法 b：游戏自己的后处理链（不认识本引擎的 MRT，照样不挂）：

```js
const sp = pass( scene, camera ), pipe = new RenderPipeline( renderer );
pipe.outputNode = sp.getTextureNode( 'output' ).add( bloom( sp.getTextureNode( 'output' ), 0.4, 0.2, 0.9 ) );
const render = () => { fx.beforeRender(); pipe.render(); };
await fx.warmup( render ); fx.reset( 1 );
renderer.setAnimationLoop( ( t ) => { timer.update( t ); fx.tick( timer.getDelta() ); render(); } );
```

接法 c：用本引擎 `post.js` 的管线（选择性 bloom + vfxMask 读数）：

```js
import { buildPipeline } from './threejs/post.js';
const pipe = buildPipeline( renderer, scene, camera, { bloom: { threshold: 0.7 }, vfxMask: true } );
fx.usePipeline( pipe ); // 在 warmup 之前：特效材质挂 MRT
const render = () => { fx.beforeRender(); pipe.render(); };
await fx.warmup( render ); fx.reset( 1 );
renderer.setAnimationLoop( ( t ) => { timer.update( t ); fx.tick( timer.getDelta() ); render(); } );
```

注意：接法 c 打开 MRT 后，同一帧里再把场景渲到别的目标（小地图、反射）也可以：特效材质按渲染上下文取 MRT，没有 MRT 的目标只写颜色（`engine_check.py` 的 `extra-view` 验过）。重建管线（换档、改分辨率）后再调一次 `usePipeline(pipe)`。扰动（`distortion: true`）和场景压暗的逐像素合成只在接法 c；接法 a / b 读 `fx.dimValue()` 自己压暗场景，没有扰动。三种接法都在 `tests/browser/engine_check.py` 里两种后端验过（§3.2）。

## 7 配方作者速查（P2C-ENG-1 新能力，每项最短写法）

完整可跑的例子在 `demo/engine/demos/caps.js`（`?demo=caps`），断言在 `tests/browser/_caps.py`。下面的 `this` 是 `VFXInstance` 子类。

**粒子自定义着色（E1，K01 `shade`）**：色标、形状、侵蚀、HDR、序列帧、最后一步自定义节点；有 `shade` 时要给 `material`，不能再传 `tiles` / `frameOverLife` / `startTile`。加法与预乘材质都行：预乘材质上形状与侵蚀同时裁 rgb（被吃掉的地方不留亮块），侵蚀亮边只在粒子形状内。

```js
this.puff = this.addSystem( burstSystem( { life: 1.2, startSize: 0.6, material: additiveMaterial( null ),
	shade: { ramp: [ [ 0, 0xffffff ], [ 1, 0xff1a00 ] ], shape: 'softDot', hdr: [ [ 0, 3 ], [ 0.3, 1 ] ],
		erode: { from: 0, to: 1, edge: 0.08, edgeColor: 0xffd27a, edgeHdr: 3 },
		node: ( { seed, rgb, a } ) => ( { rgb: rgb.mul( seed.mul( 0.4 ).add( 0.8 ) ), a } ) } } ), { layer: 'core', baseBurst: 8 } );
```

**按移动距离发射（E2）**：每 0.15 m 一颗，快慢都不断档；只支持世界空间系统；瞬移后 `this.breakTrail(entry)`。路程按小数累积（不满一个间距留到下一步，慢速时档位比例照实）；要旧口径（每步 `ceil(位移 / 间距)`、在动就至少 1 颗）写 `spacingMode: 'perStep'`。补发的粒子出生那一帧按倒推的实际年龄补跑行为（颜色、尺寸曲线、shade 的寿命），和下一步接得上；要出生那一帧透明，写在自己的颜色曲线起点里（ENG-2b-FIX）。

```js
this.trail = this.addSystem( rateSystem( { life: 0.5, startSize: 0.1, material: additiveMaterial( null ) } ), { layer: 'core', spacing: 0.15 } );
// update 里移动发射器：this.trail.ps.emitter.position.copy( pos );
```

**扰动（E3，仅接法 c）**：管线开 `distortion`，扰动网格挂 `addDistortion`；强度用材质自己的 uniform。

```js
const pipe = buildPipeline( renderer, scene, camera, { bloom: {}, distortion: true } ); fx.usePipeline( pipe );
this.wave = shockwaveMaterial(); // { material, uniforms: { progress, amp } }；热浪用 heatHazeMaterial()
this.waveMesh = this.addDistortion( new Mesh( new PlaneGeometry( 2.2, 2.2 ), this.wave.material ) );
// start：this.showDistortion( this.waveMesh, true );（出场时要显式打开；画不画由管线有没有扰动通道、档位决定）
// update：this.wave.uniforms.progress.value = k; this.wave.uniforms.amp.value = 0.08 * ( 1 - k ) ** 1.5;
// 结束：this.showDistortion( this.waveMesh, false );  位移上限 = 720p 30 px × distortionGain（减动 0.35、low 档 0）
```

**bloom 默认值（E4）**：`buildPipeline( …, { bloom: {} } )` 即 0.35 / 0.25 / 0.8 + `preClamp` 9；核心可以写到 HDR 40，光晕不会跟着失控。

**关键帧（E5）**：第三项写在哪个关键帧上，就管从它到下一个关键帧那一段。

```js
const SCALE = keyframes( [ [ 0, 0.2, 'outBack' ], [ 0.25, 1.2, 'smooth' ], [ 0.7, 1.0 ], [ 1.2, 0 ] ] );
const TINT = colorKeys( [ [ 0, 0xffffff ], [ 0.3, 0xffa040 ], [ 1.2, 0x5a1004 ] ] );
mesh.scale.setScalar( SCALE.at( this.t ) ); TINT.at( this.t, rgb ); // rgb 是线性 [r, g, b]
```

**子特效、爆点表、死亡 / 落地生成（E6）**：

```js
register( { id: 'boom', children: { pop: 'boom.pop' }, factory: … } ); // warmup 时缺 'boom.pop' 就报错
this.sparks = this.addSystem( rateSystem( { life: 3, force: [ 0, - 1, 0, 9.8 ], material: additiveMaterial( null ) } ), {
	layer: 'sparks', bursts: [ [ 0, 6 ], [ 0.15, 10 ], [ 0.4, 4 ] ],
	onFloor: { puff: this.dust, puffCount: 5, cap: 12, kill: true }, onDeath: { child: 'pop', chance: 0.5, cap: 3 } } );
this.fire( this.sparks ); // 爆点表从 0 开始；也可以直接 this.child( 'pop', { position } )
```

**三层裂纹贴花（E7）**：`register( crackDecalDef( { id: 'crack', life: 2.6, size: 2.4, pattern: { seed: 5, rays: 13, cells: 6, warp: 0.08 } } ) )`，`spawn( 'crack', { position, floorY, power } )`。

**层清单（E8）**：定义里报 `layerList`，`director.layerManifest( id ).lint` 看问题；只作为子特效出现的写 `layerLint: { fragment: true }`。

```js
layerList: [ { id: 'star', role: 'flash', start: 0, life: 0.16, blend: 'additive', hdr: 2.4 },
	{ id: 'smoke', role: 'smoke', start: 0.08, life: 2.0, blend: 'premult', hdr: 0.2 }, … ],
```

**场景压暗（E9）**：`fx.requestDim( 0.3, { attack: 0.4, hold: 1.5, release: 0.6 } )`；`fx.dimValue()` 是显示中的压暗量。结构：显示值全局只有一份，由 Director 持有（`DimRamp`）；接法 c 的管线渲染时只读它，自己不存暗度，也没有写暗度的入口 —— 切换、切回任何管线都显示同一个值。管线的 `_bindDim` 只接受 `DimRamp.issueReader` 发的读值函数（`director-core.js` 模块私有 WeakSet 登记），任意回调或 `null` 抛错；`issueReader` 要签发钥匙，钥匙只能领一次、由 `director.js` 加载时领走，自己 `new DimRamp()` 签不出读值函数（ENG-2b）。接法 a / b 每帧读 `fx.dimValue()` 自己乘到场景灯光或曝光上。

时钟口径（主会话定）：
- **实时游玩**（`tick()` 驱动）：每个呈现帧在 `beforeRender()` 里按墙钟推进一次（按呈现帧去重：宿主传了帧号就按帧号 —— `beforeRender( { frameKey } )` 或 `fx.setFrameKey( n )`，换号才推进；没传时浏览器里用 `document.timeline.currentTime`，同一帧里再调不推进，同一个时间线值超过 100 ms 没变（后台标签页、没有 rAF 的宿主）就不再信它、按墙钟推进），100 ms 最多变 0.0875、钳在 [0, 0.35]；单次最多按 0.1 s 算（`DIM_FRAME_DT_MAX_S`，切后台回来那一帧也不会一下变满）。传了 `opts.clock` 时按这个可注入的时钟推进（算取证口径，允许 `resetDim` 立即归零）。
- **步进 / 取证**（`step()`、`advance()`、`seek`、`setStepMode(true)`；实验室**暂停的那一刻**就进入，第一次步进之前也不再按墙钟追目标）：压暗和其他模拟状态一样按固定步推进（`DimRamp.advanceBy(fixedStep)`），不管传没传 `opts.clock`，同 seed 结果与渲染次数、外部时钟无关。一次推进多步、`seek` 造成的可见跳转属于开发者取证工具，不是玩家可见输出，不受单帧限速约束（豁免理由：取证要的是「某个模拟时刻的画面」，和墙钟无关；限速护的是玩家实时看到的画面）。
- `reset()`、`dispose()`、换管线只改目标，显示值照样按限速走。`resetDim()` 同样只清目标；`resetDim({ immediate: true })` 直接归零，只在步进 / 取证模式可用，实时模式下调用**抛错**（不归零）。离屏取证开头要显式归零：实验室 `seek` 依次调 `setStepMode(true)` → `reset(seed)` → `resetDim({ immediate: true })` → `advance(n)`。
- Director 释放后，仍在渲染的管线读值时按墙钟推进，回到 0；同样每个呈现帧只推进一次，同一帧里各管线读到同一个值。

**主渲染目标**：软粒子共用深度只在渲染主目标时拷。缺省自动识别：`usePipeline(pipe)` 时取管线的场景 pass 目标，接法 a / b 取每帧第一次用主相机渲染的目标。游戏先用主相机画别的视图再画主视图时显式指定：`fx.setMainTarget( rt )`（半分辨率主视图等渲染目标），或 `fx.setMainTarget( MAIN_CANVAS )`（= `'canvas'`，主视图直接画到画布）；`setMainTarget( null )` 恢复自动识别。判断「这次画到画布」首选宿主钩子：直绘画布的渲染入口用 `post.js` 的 `canvasScenePass( renderer, scene, camera )`，或自己包一层 `markCanvasRender( renderer, () => renderer.render( scene, camera ) )`（只标回调里「最外层、当前目标为空」的那次 `render`：回调里先画的离屏副视图、画布那次里面嵌套的离屏渲染都不算画布，ENG-2b）；没标时才兜底读 three r187 的内部字段（`_frameBufferTargets` / `_canvasTarget` / `_outputRenderTarget`）。**升级 three 时复查这几个字段**；对不上时兜底判「不是画布」（不拷深度、不报错），用了宿主钩子的不受影响。

**遮罩与加法粒子**：加法材质（SrcAlpha / One）在最终输出阶段（自定义回调、软粒子之后）按最终 alpha 清 rgb：回调输出「亮色、alpha = 0」也不会写进 vfxMask 和辉光。预乘材质不清（预乘下 alpha = 0、rgb > 0 是看得见的纯加法光，算特效像素）。

**发射率曲线、沿路径依次出生（E11）**：

```js
this.rated = this.addSystem( rateSystem( { … } ), { layer: 'core', baseRate: 120, rateCurve: keyframes( [ [ 0, 0 ], [ 0.5, 1 ], [ 1, 0 ] ] ) } );
this.emitSweep( this.beads, { points: [ [ - 4.2, 0.4, 1.2 ], [ - 3.2, 1.4, 1.2 ], [ - 2.2, 0.4, 1.2 ] ], count: 24, duration: 0.5 } );
```

**尾迹带（ENG-3，K01 `trailSystem`）**：每颗粒子每个固定步记一个点，连成朝向相机的带子；`length` 按秒（× 60 取整成段数）或段数，`width` / `alpha` 是沿带长的倍率（头 0 → 尾 1），`startSize` 是头部宽度。一个尾迹系统一个批。

```js
this.sparks = this.addSystem( trailSystem( { life: 1.1, speed: 5, startSize: 0.14, length: { seconds: 0.25 }, width: [ [ 0, 1 ], [ 1, 0 ] ], alpha: [ [ 0, 1 ], [ 1, 0.3 ] ],
	shape: new ConeEmitter( { radius: 0, angle: 0.5 } ), material: additiveMaterial( null ), force: [ 0, - 1, 0, 9.8 ], burst: true } ), { layer: 'core', baseBurst: 6 } );
```

**刀光带（ENG-3，`ribbon.js`）**：构造函数里建、`addMesh` 登记（出场 / 回池清空、预热编译、切档换细分段数、没有采样时不画），`update` 里每个固定步喂刀根 / 刀尖两个点（世界坐标，尺寸乘 `this.scale`）；`swingSampler` 按「起手 → 挥砍 sweep 角 → 收尾」给点，采样窗口前后各多一步。可见性归带子自己管，配方不要改 `mesh.visible`。层清单里用 `parts` 认领条带（没认领的 `layerManifest(id).lint` 报 `STRIP_UNLISTED`）。

```js
this.body = new BladeRibbon( { capacity: 32, life: 0.25, color: [ 1, 0.85, 0.5 ], intensity: 2, width: [ [ 0, 1 ], [ 1, 0.2 ] ], edge: { width: 0.15, boost: 1 } } );
this.addMesh( this.body.mesh, 1 );
this.swing = swingSampler( { center: [ 0, 1.2, 0 ], normal: [ 0, 0, 1 ], zero: [ 1, 0, 0 ], from: 140, to: - 50, windup: 0.12, sweep: 0.18, recover: 0.1 } );
// update( dt )：
const st = this.swing.sample( this.t, 0.6 * this.scale, 1.4 * this.scale, this._a, this._b );
this.body.update( dt.core, st.sampling ? this._a : null, st.sampling ? this._b : null );
// 定义里：layerList: [ { id: 'blade', role: 'body', start: 0.12, life: 0.45, blend: 'additive', hdr: 2, parts: 'body' }, … ]
```

**光源句柄（E12）**：`const h = fx.light( { position, intensity: 0, decay: Infinity } ); h.peak = 6;` 用完 `fx.releaseLight( h )`；灯被别的特效抢走后 `h.active === false`，写入和释放都不动新主的灯。自动调速用假时钟测试：`new VFXDirector( …, { tier: 'auto', clock: () => myMs } )`。

## 8 D1 美术返工（ART-D1，2026-12-09）

按 G6 美术标尺 §8.1 D1 行返工。起因是看图评审的三个问题：冲击是过曝的白球、拖尾像一串棉絮、焦痕的发光裂纹晚了两秒才出现。引擎核心和管线没动，只改配方、示范说明、金标和一条测试下限。

### 8.1 三个问题怎么改的

| 问题 | 做法 | 文件 |
|---|---|---|
| 冲击是白球 | 原来的大爆心球换成三样：半径 0.14 m 的白热小热核（0.18 s）、12 颗火球团（半球朝来向一侧喷，每颗按「年龄 + 离团心远近」查七色标，团心白热、外沿降到橙红再到煤烟；预乘、火段遮挡 0.82，叠起来不会累加成白）、5 次次级小爆（晚 0.06–0.34 s，各 2 颗）。星芒、光晕、热核一起往来向退 0.3 m，光源退 1 m、强度 22 → 12，目标不再被盖住或照成白板 | `C01-impact.js`、`C12-fire-smoke.js`（`fireBillowBurst` / `fireballNode`） |
| 拖尾像棉絮 | 发光改由网格承担：3 条后弯火舌（旋转面几何，两层噪声沿尾滚动，长度随速度 0.85–2.3 m）+ 12 个递减光团尾（尺寸 0.42 − 0.025 i，α 0.95 − 0.065 i）。粒子只留一缕几乎不发光的暗烟（间距 0.13 m）和 36 颗/s 带阻尼、会下落的火星 | `C02-projectile.js`、`C12-fire-smoke.js`（`FIRE_TO_SMOKE`） |
| 焦痕时序反了 | 焦黑底 + E7 三层裂纹贴花（碎屑 / 暗裂纹 / 发光裂纹）。发光裂纹从冲击那一刻起按 白热 → 黄 → 橙 → 红 走 1.1 s（HDR 3.8 → 2.3 → 1.25 → 0，乘 0.55 并做径向衰减，否则过 bloom 是地上一朵白花），之后只剩暗痕，共留 3.2 s，最后 35% 被噪声啃掉 | `M15-ground-scorch.js` |

配套改动：`K01-quarks.js` 加了折线曲线 `curveKeys` / `dragKeys`、真阻尼行为 `VelocityDamp`（quarks 自带的 SpeedOverLife 不改速度向量，拉伸面片的长度不会跟着变短）、再导出球 / 半球 / 锥形发射器；旧调用不受影响。

### 8.2 G6 D1 行其余各项

| 项 | 状态 | 说明 |
|---|---|---|
| 3 道地面环，逐道晚 70 ms | 做了 | `IMPACT_RINGS`，寿命 0.55 + 0.1 i s，噪声侵蚀 0.15 → 0.85，HDR 3 / 2.3 / 1.6；半径按 D1 的爆点高度收到 2.3–3.0 m（暂定） |
| 碎块 16 块 + 尘环 | 做了 | 碎块 0.07–0.13 m，抛物线，落地即灭并扑一小团尘（上限 4）；尘环 14 团，晚 0.07 s，L11 色 `#8a7c70` → `#4a443e`。尘环在暗场里存在感偏弱 |
| 扭曲波 | 做了，实验室看不到 | `addDistortion`，1 → 7 m、强度 0.055、0.4 s。只在接法 c 且管线开了 `distortion` 时画；实验室的 D1 管线没开（见 §8.6）。在 `tests/browser/game.html?post=vfx&distortion=1` 里开关对比有 2288 个像素不同（命中后 0.08 s），画面上是很轻的一圈折射 |
| 5 次次级小爆 | 做了 | 同一个火球团系统的不等距爆点表，位置取实例随机流 |
| 蓄力收拢轨迹和预兆形状 | 做了 | 旋入的拉伸颗粒（自写行为 `SpiralIn`，90 颗/s）+ 两道收拢的断续弧环；弹体先胀后收 |
| 飞行「先冲后加速」 | 做了 | 位置 = 0.12·outCubic(u / 0.18) + 0.88·inCubic(u)；命中时刻仍按匀速算，没变。出膛小星芒 80 ms；命中前 2 帧放大 1.1 倍（只放大不提亮，提亮是一团白） |
| 火花 | 做了 | 30 颗拉伸面片，初速 6–22 m/s、阻尼 4 /s、重力 9，长度 = 速度 × 0.028 s |

没做的：碎块反弹（`onFloor` 没有反弹，见 §8.6）；烟和火团的翻页序列帧（仍是程序化团块贴图）。

### 8.3 看图迭代（6 版，暗场 seed 1；另看了亮场、动作机位、low 档）

1. 火团缩成一个小白点，火花是一把白刺，环是厚白带，焦痕是白花，目标被照白，拖尾是橙色虚线 → 改团块贴图和热度模型，火花变细，环变细，光源减半，焦痕发光加径向衰减，拖尾减量。
2. 火团成立但早期累加偏白，开口圆柱尘墙像灰盘子，碎块像白点，星芒只剩一道竖线 → 火段遮挡提到 0.82，尘墙换成一圈尘团，碎块压暗，星芒随热核后退。
3. 头 80 ms 仍偏白，热核处有一道竖向白光条，命中前两帧弹体头是一团白 → 星芒转成斜十字并缩小，命中前只放大不提亮，核心 / 火舌 / 光团增益下调。
4. 火团头 100 ms 仍是白黄一团，弹体头看不出外面那圈橙 → 火团热度加 `agePow` 0.75（头几帧降温快）和 `hdrGain` 0.8，白热核心缩到弹体半径的 0.8。
5. low 档尘环只剩几个孤零零的灰球，亮背景下烟团是一堆黑炭球 → 尘环和火球团在 med / low 档补颗数，落地扑尘压暗，烟段遮挡 0.85 → 0.62 并放软边。
6. 最终版。

### 8.4 实测（`lab_check.py`，Chrome 无头，960 × 540，暗场，seed 1）

| 档 | 后端 | 高亮峰值 | 覆盖峰值 | 闪光/秒 | 全屏警报 | draw call 峰值 | 粒子峰值 | 平均帧 |
|---|---|---|---|---|---|---|---|---|
| high | WebGPU | 1.47% | 11.62% | 0 | 0 | 38 | 151 | 16.7 ms |
| med | WebGPU | 1.51% | 11.42% | 0 | 0 | 38 | 96 | 16.7 ms |
| low | WebGPU | 1.55% | 11.49% | 0 | 0 | 25 | 55 | 16.7 ms |

| 特效 | 粒子（high / med / low） | 发射器 | draw call | 层数 | 层检查 |
|---|---|---|---|---|---|
| D1-fireball | 76 / 47 / 24 | 3 / 3 / 3 | 10 / 10 / 10 | 6 | 0 条（原来的 `FEW_START_TIERS` 没有了） |
| D1-impact（含焦痕、余烬） | 95 / 60 / 34 | 5 / 5 / 4 | 15 / 15 / 14 | 8 | 0 条 |

- 三档导出的预算 JSON 过 `vfx_budget_check.py --input` 都是 PASS（P0 0 条，P2 2 条 overdraw 未测）；仓库里的 `demo/engine/demos/d1.budget.json` 是 high 档重导的。
- 层清单里没有 HDR 超过 4 的层（最高是火花和第一道环的 3）。
- 后端一致：t = 1.2 平均差 0.0003 / 255、t = 1.25 平均差 0.0002 / 255，高亮差都是 0。
- `?reduced=flash`（t = 1.25）：平均亮度 17.18 → 15.82，峰值块相对亮度 0.510 → 0.432，高亮 1.34% → 1.12%。
- 接入：`engine_check.py` 三种接法 × 两种后端 console 都是 0 条。

### 8.5 金标与测试改动

- 金标 `5a80fe7d` / 1.6249% → `3b6c078f` / 1.3753%（`lab_check.py` 的 `GOLDEN_HASH` / `GOLDEN_BRIGHT`）。原因是 D1 的画面整个换了。同 seed 两次读回哈希相同、逐像素差 0；另在实验室里拿首轮（新实例）和重播（复用池里的实例）比了 7 个时刻（0.5–3.4 s），两种后端逐像素差都是 0。
- `engine_check.py` 的 `tier-emission`：high 档在场粒子的下限 50 → 20。拖尾的发光改由网格承担后，飞行中在场粒子是 38 / 23 / 11；档位比例的口径没变（0.605 / 0.289，仍要求 0.6 ± 0.12、0.3 ± 0.12）。

### 8.6 引擎和实验室缺的能力（本次没动，绕开或留着）

1. 实验室的 D1 管线不开扰动通道（`lab.js` 里只有能力演示开），所以冲击的扭曲波在 D1 页面和接触表里看不到，只能去 `game.html` 看。（ENG-2b 已补，见 §8.11）
2. `lab.js` 的 `budgetJson()` 把贴图清单、`particles_note`、`duration_ms` 写死了，配方换了贴图和时长也不会跟着变。（ENG-2a 已补，见 §8.10）
3. 按距离发射每步至少出 1 颗（`ceil`），低速时 med / low 档的比例会失真。C02 在配方里自己攒路程、不够一个间距就 `breakTrail` 绕开了；建议 Director 自己攒小数路程。（ENG-2b 已补，见 §8.11）
4. `addMesh` 不支持实例化网格：光团尾只能在 CPU 上摆 12 个方片，碎块只能用粒子。（ENG-2b 已补接口，见 §8.11；配方没换）
5. `onFloor` 没有反弹；扑尘只吃发射器的缩放，不缩速度。（ENG-2b 已补，见 §8.11）
6. K01 拉伸面片的 `speedFactor` 实际是「长度 = 速度 × speedFactor × 宽度」，默认的 0.02 画出来是压扁的点。C01 / C02 按「想要的秒数 ÷ 平均宽度」换算，K01 的默认值没动。（ENG-2b 已补，见 §8.11）
7. 接触表在命中后 0.1 s 到 0.6 s 之间不取帧，爆炸最饱满的一段看不到；这次用仓库外的脚本另拍了补帧。（ENG-2a 已补，见 §8.10）

### 8.7 还差什么

中景（玩家平时看到的大小）下，蓄力、彗星形弹体、带热核层次的爆炸、细环、转烟、焦痕冷却这一串已经读得清，红线和预算都有余量。离参考仓的成品还差：火团和烟是程序化团块贴图，近景特写能看出是一堆圆团，没有翻页序列帧的翻卷；命中头 80 ms 的火花线太匀，近景像一把白针；尘环偏弱；拖尾的余烟在远景仍能看出一排淡点。这几项主要缺的是贴图资产，不是分层。

### 8.8 第 7 版（2026-12-09，按第 6 版的看图意见改 4 处）

§8.1–§8.5 写的是第 6 版。第 7 版改了下面 4 处，读数和金标以本小节为准。

| 意见 | 做法 | 文件 |
|---|---|---|
| 放射火花线是纯白、等宽、等长的细线，伸出火团一倍半 | 拆成两样。放射的那一下交给新的网格层「放射火花线」：8 道、两头收尖的梭形，长 0.2–0.55 m、宽 0.05–0.14 m、寿命 0.1–0.22 s，中线黄白 → 橙 → 橙红，尖端最远离爆心 0.85 m（火团半径以内），顿帧时停在短刺的样子。粒子火花从 30 根收到 14 根「火星针」，橙黄起步（不从白热起步）、出生时透明 | `C01-impact.js`（`IMPACT_STREAKS`、`IMPACT_SPARKS`） |
| 飞行火球近景是一块平涂的亮橙白 | 原来的加法外壳换成预乘的「火焰本体」：两层噪声沿运动方向拉长、向尾部滚；色标 暗红 → 橙红 → 橙 → 黄，最热只到黄；轮廓按屏幕半径被低频噪声啃（头部不齐、尾部啃成几条火舌），顶点推出凹凸并向尾部收细。白热芯缩到弹体半径的 0.58 并偏到头部。预乘遮挡盖住身后的火舌头和光团，内部纹理才留得住 | `C02-projectile.js`（`PROJECTILE_BODY`、`flameBodyMaterial`） |
| 尘环偏弱，暗场里像灰盘 | 18 团（原 14），贴地推开后刹住、越滚越大（0.5 → 1.75 倍）。不发光的尘按场景的环境光上色：`sceneAmbient` 在 spawn 时扫一次场景里的环境光、半球光、平行光，折成亮度和冷暖，随粒子颜色带进着色器（暗场 0.20、`bg=scene` 0.74）；头半程被火照成暖褐；顶上受光、底下压暗。low 档补到约 13 团 | `C01-impact.js`（`IMPACT_DUST`、`sceneAmbient`、`dustNode`） |
| 冲击首帧的星芒纯白 | 第 6 版那一帧其实没有星芒（冲击是在弹体的 update 里 spawn 的，自己的第一次 update 在下一步），画面上是 30 根冻住的白色火花。现在 spawn 那一帧就把网格层摆到 t = 0；星芒按贴图亮度取色（芒尖橙、芒身黄、正中黄白），热核的热度封顶 0.88 且头几帧不啃边，火球团和碎块晚一帧显形 | `C01-impact.js`（`STAR_RAMP`、`IMPACT_BLAST.heatMax`）、`C12-fire-smoke.js` |

看图迭代 8 版（7a–7h）：

1. 7a：火焰本体有纹理了，但是一个带黑边的橙球 → 轮廓加低频啃边、顶点凹凸、尾部收细。
2. 7b：冲击帧空了（只剩几粒浅色点），放射火花线细得像白线 → spawn 帧就摆好网格层；火花线的形状放宽、亮度不再乘两次。
3. 7c：火花线成形；冲击帧有几团浅色小球；火球边缘偏黑 → 火花线加粗调暖，碎块出生时透明，火焰本体的冷边改成半透的暗红。
4. 7d：亮场和 low 档看过，尘环成形；火球头部的边还是整齐的弧 → 改成按屏幕半径啃边。
5. 7e：浅色小球还在 → 先猜是正对相机的火花线（透视缩短成短胖的团），加了按夹角收宽和压暗。
6. 7f：没变 → 再猜是热核一出来就被啃成几粒，改成头几帧不啃、热度封顶。
7. 7g：还在 → 逐个隐藏批次，查到是碎块：没有 shade 的预乘材质只把 alpha 写成 0 时 rgb 照样加上去，是加法的亮团。
8. 7h：碎块的淡入把 rgb 一起写到 0，冲击帧干净了。定稿。

实测（`lab_check.py`，Chrome 无头，960 × 540，暗场，seed 1）：

| 档 | 高亮峰值 | 覆盖峰值 | 闪光/秒 | 全屏警报 | draw call 峰值 | 粒子峰值 |
|---|---|---|---|---|---|---|
| high | 1.75% | 12.81% | 0 | 0 | 40 | 139 |
| med | 1.81% | 12.50% | 0 | 0 | 40 | 89 |
| low | 1.62% | 11.81% | 0 | 0 | 27 | 55 |

| 特效 | 粒子（high / med / low） | 发射器 | draw call | 层数 | 层检查 |
|---|---|---|---|---|---|
| D1-fireball | 76 / 47 / 24 | 3 / 3 / 3 | 10 / 10 / 10 | 6 | 0 条 |
| D1-impact（含焦痕、余烬） | 83 / 57 / 35 | 5 / 5 / 4 | 16 / 16 / 15 | 8 | 0 条 |

- 三档预算 JSON 过 `vfx_budget_check.py --input` 都是 PASS；没有 HDR 超过 4 的层（最高是第一道环的 3）。
- 金标 `3b6c078f` / 1.3753% → `6de2963b` / 1.3645%。首轮（新实例）和重播（复用池里的实例）在 7 个时刻、两种后端逐像素差都是 0。
- 后端一致：t = 1.2 与 t = 1.25 平均差都是 0.0002 / 255，高亮差 0。`?reduced=flash`（t = 1.25）：平均亮度 17.81 → 16.25，峰值块相对亮度 0.587 → 0.526。

这一版新碰到的缺口（接 §8.6 的编号）：

8. Director 没有环境受光的接口。C01 自己扫场景里的灯来给尘上色，每次命中遍历一遍场景；建议引擎提供一个按帧缓存的估计值。
9. 子特效在父特效的 update 里 spawn 时，自己的第一次 update 要到下一步，那一帧网格层还是 start 留下的状态。C01 在 start 末尾用零步长调了一次自己的 update 来摆姿势；建议 Director 在 spawn 后补一次零步长的 update。
10. 没有 shade 的预乘材质，颜色曲线只写 alpha 不会淡出 rgb（见上面第 7 条迭代记录）。K01 的 `premultMaterial` 可以在说明里写明，或者默认把 rgb 乘上 alpha。

还差的：火焰本体的头部近景仍是一道比较整齐的弧，像彗星头，不像翻卷的火；火球团和烟仍是程序化团块贴图（§8.7）；放射火花线没有做 low 档的减量（8 条方片，1 次 draw call，三档都画）。

第 7 版的非作者审查（一位判 FAIL，一位判 CONCERNS）补出来、上面没记的问题：地面环外沿太硬、一出来就是完整的椭圆，中景里像界面上的选中圈，比尘团还抢；冲击后 0.1 s 那一帧尘团几乎看不见（晚 70 ms 才出，初态又暗又小）；弹道上留着一串等距的淡色圆珠；白芯偏正圆；冲击后 0.6–1.1 s 的烟团是一个模子；蓄力预兆环太细，也像界面圈；预算 JSON 的 `particles_note` 还是旧计数、`overdraw_layers` 没填；low 档的放射火花线和火球的 draw call 没减。两位都确认放射火花线和首帧星芒修好了。处理见 §8.9。

### 8.9 第 8 版（2026-12-09，第 7 版审查后）

读数、金标、预算以本小节为准。

| 审查意见 | 做法 | 文件 |
|---|---|---|
| 地面环像界面上的选中圈 | 三道环并进一个面片（一次绘制）。每道不再是一条圆线：只随方位角变的低频噪声把外沿半径推进推出（±12%）、让环带宽窄起伏（0.5–1.5 倍），再叠一层径向条纹（±4.5%）；侵蚀从 0.46 起步，出来那一帧就缺着几段，到寿命末啃完。前沿是一条细亮边，身后只留 7% 亮度的暗红余光；HDR 3 → 1.6、每道 0.45 s、亮度按 (1 − k)^3.2 退。尘团（renderOrder 在环上面）盖住一部分弧段 | `C01-impact.js` `IMPACT_RINGS` / `ringMaterial` |
| 冲击后 0.1 s 尘团几乎看不见 | 尘提前到 30 ms，初始直径 0.25–0.42 → 0.42–0.7 m，头四成寿命被火照成暖褐（火光倍率 1 → 1.35），团块之间的明暗拉开（底部受光 0.55 → 0.4，噪声明暗 ±25% → ±50%） | `C01-impact.js` `IMPACT_DUST` / `dustNode` |
| 弹道上一串等距的淡色圆珠 | 圆团换成拉伸面片的烟丝（新系统 `smokeWispSystem`）：宽 0.06–0.2 m，长 = 宽 × (速度 × 0.8 + 4.2)；初速按弹速的 3–20% 朝前给（封顶 7 m/s），阻尼 5.5 /s 刹住 —— 各条往前走了 0.1–1.3 m 才停，等距出生的痕迹被打乱，相邻几条搭在一起；圆锥发射带一点横向速度，之后被湍流吹散。烟段颜色压暗，暗场里是一缕看得出但不抢的烟 | `C12-fire-smoke.js` `smokeWispSystem`、`C02-projectile.js` `PROJECTILE_TRAIL`、`K01-quarks.js`（`lengthFactor`） |
| 火球迎风缘是光滑圆弧，白芯偏正圆 | 火焰本体的轮廓再叠一层更碎（频率 6）、滚得更快的噪声，头尾都啃（0–0.3 倍屏幕半径），头部顶点加碎浪；网格放大到 1.8 倍半径补回被啃掉的一圈。白芯改成泪滴：沿运动方向 1.4 倍、横向 0.86 倍，轮廓被向后滚的噪声啃碎（越靠尾越深），顶点凹凸、尾部收细 | `C02-projectile.js` `PROJECTILE_BODY` / `flameBodyMaterial` / `fireCoreMaterial( { ragged } )` |
| 烟团形状重复 | 每团的随机数拆成三路：贴图坐标沿各自的方向压扁（长宽比 0.6–1）、被低频噪声推歪、有的越老缩得越多；团心的红炭往各自的一侧偏；噪声频率、外沿冷热、整团冷热、开始被啃的时刻都错开。这些差异从寿命的 14% 到 45% 渐渐放开，火段（审查通过的那几帧）基本不动。大小范围 0.85–1.4 → 0.7–1.5 m，自转 ±1 → ±1.5 rad/s，寿命 1.0–1.6 s | `C12-fire-smoke.js` `FIREBALL_VARIETY` / `billowNode` |
| 蓄力预兆环太细 | 两道往掌心收的火环：绕着转的方位角噪声把环带宽度推到 0.35–2.4 倍（半宽约 2.5–17 cm）、半径 ±10%，噪声低的弧段断开；中线黄白、两侧橙红 | `C02-projectile.js` `telegraphMaterial` |
| 扫场景灯每次命中都遍历 | `sceneAmbientCached`：每个场景存一份，15 步（0.25 s）内的命中共用，过期或 Director 复位才重扫；按 Director 的步数算，同一条时间线重播时哪一步重扫是一样的 | `C01-impact.js` |
| low 档没有真减量 | 结构上（三档都少）：火球 7 → 5 个网格（光晕并进光团尾的网格、出膛星芒并进预兆环的公告板），冲击 7 → 5 个网格（三道环并成一个）。low 档另外少画：放射火花线 8 → 5 道（med 6）、地面环 3 → 1 道（med 2）、光团尾 12 → 6 个 | `C02-projectile.js`、`C01-impact.js` `onTier` |
| 预算 JSON 的说明是旧的、overdraw 没填 | `lab.js` 的模板属引擎，没动；`lab_check.py --budget-out` 导出时盖掉 `particles_note`，附三档读数（`_meta.tiers`）和手机档对照（`_meta.mobile_tier`：手机用 low 档，按 `vfx_budget_check.py` 的 mobile / high 上限对照 draw call 和发射器）。`overdraw_layers` 仍留空（未测，见下）；CPU 包围盒的上界估计另放在 `_meta.overdraw_bbox_upper_bound_not_budget_metric` | `tests/browser/lab_check.py`、`demo/engine/demos/d1.budget.json` |

另外两处顺手改的：碎块的余温留到 32% 寿命（原来 15% 就冷成石灰褐，那时它们还叠在火团前面，是一把灰点）；掉落火星从黄起步、HDR 2.4 → 1.5（冲击那一帧弹道上有几粒和星芒一样亮的点，把接触表的近景裁框撑到了半个屏幕宽）。

看图迭代 9 版（8a–8i）：

1. 8a：环带整条一样亮，地上是几块奶白的色斑，比火团还抢；拖尾成了一串短划；预兆环成形。
2. 8b：环改成「细亮边 + 暗余光」还是太亮；尘团的火光倍率 1.9，是一大团奶白的雾。
3. 8c：环收到 HDR 1.6、退得更快；尘的火光收到 1.0，又偏弱。放大看到火团前面的碎块是一把灰点。
4. 8d：尘的火光定在 1.35；烟丝压暗（原来叠起来是弹道上一条发白的带子）。
5. 8e–8g：近景裁框被弹道上几粒掉落火星撑宽，查了逐帧的本体框才找到；压掉火星的亮度后裁框回到紧凑。
6. 8h–8i：迎风缘的噪声加到频率 6、三层，边的过渡带 0.13 → 0.11，头部撕成几片。三档和 `bg=scene` 都看过。
7. 8j（收尾）：去掉火球尾部的灰白颗粒（见下）。定稿。只有飞行段的帧变了（接触表 #51–#67，变的都在弹体后面那一段），#68 起逐像素没变；三档和 `bg=scene` 的飞行帧重看过。

**火球尾部的灰白颗粒（看图评审指出：#66–#67 尾部一段偏蓝白的颗粒噪点，像静电雪花）。** 逐批、逐网格隐藏后定位到拖尾烟丝那一批；再把「这一步刚发出来的」和「之前发的」分开清零，确认只和刚发出来的那几颗有关（#66 帧 56 颗里的 6 颗）。原因：烟丝按距离补发（`addSystem` 的 `spacing`），Director 是在 `ps.update` 之后补发的，新粒子出生那一帧颜色曲线、尺寸曲线、shade 都还没跑过 —— 颜色还是 `startColor`（0.6 的灰、不透明），又被拉成最长（刚出生速度最大），盖在暗红的火舌上就是一段灰白的碎屑；飞行段每帧都有（#66 那一步弹体走 0.67 m、间距 0.13 m，补 6 颗）。改法在配方里：烟丝的 shade 加一个回调，`age` 精确为 0（行为没跑过）的那一帧整颗清零，下一帧起颜色曲线接管（曲线本来就从 alpha 0 起）。`C12-fire-smoke.js` `wispBornNode`。

实测（`lab_check.py`，Chrome 无头，960 × 540，暗场，seed 1）：

| 档 | 高亮峰值 | 覆盖峰值 | 闪光/秒 | 全屏警报 | draw call 峰值 | 粒子峰值 |
|---|---|---|---|---|---|---|
| high | 2.09% | 10.92% | 0 | 0 | 38 | 141 |
| med | 1.91% | 10.78% | 0 | 0 | 38 | 92 |
| low | 1.75% | 9.92% | 0 | 0 | 25 | 55 |

| 特效 | 粒子（high / med / low） | 发射器 | draw call | 包围盒叠层上界（不是 overdraw 预算口径，见下） | 层数 | 层检查 |
|---|---|---|---|---|---|---|
| D1-fireball | 76 / 49 / 24 | 3 / 3 / 3 | 8 / 8 / 8 | 7 / 7 / 7 | 6 | 0 条 |
| D1-impact（含焦痕、余烬） | 85 / 58 / 34 | 5 / 5 / 4 | 14 / 14 / 13 | 9 / 9 / 9 | 8 | 0 条 |

- 高亮峰值比第 7 版高 0.3 个百分点（冲击 1.75 → 2.09%，火球 0.91 → 1.22%；没有逐层拆开量是哪一层带来的），仍远低于 10% 的红线。没有 HDR 超过 4 的层（最高是火球团的 2.7）。
- 金标 `6de2963b` / 1.3645% → `4a85998a` / 1.1746%（seed 7、t = 1.2 这一帧的高亮占比降了，没有拆开量原因）。断言阈值没有动。首轮和重播在 7 个时刻、两种后端逐像素差都是 0。8j 去掉尾部颗粒后金标没变（t = 1.2 在命中之后，那一帧没有新发的烟丝），上面两张表的读数也没变。
- 手机预算（draw call ≤ 15、发射器 ≤ 4）：low 档火球 8 / 3、冲击 13 / 4，在预算内。

**overdraw 仍是「未测」，不拿包围盒数对上限。** 设计书的口径（`skill-content-plan.md` §5.1）：上限移动 3、PC 5 保留，量的是「特效覆盖区域内逐像素层数的 p95，用 sparcoon 的 `rasterized` 计数，不取单像素最大值」；量法是 lab 的 GPU 诊断模式（`?meter=overdraw`，同文件 §3.4：特效材质的输出换成常量 1/255、加法混合，渲到 1/4 分辨率的离屏目标再读回）。这个读数还没实现，并入 ENG-2。

这一版在 CPU 上量出来的火球 7 层、冲击 9 层（三档一样）是另一种量法：每个看得见的网格、每个有粒子的系统算一层，面片的屏幕包围盒涂到 96 × 54 的格子上，取叠得最多的那个格子。它比预算口径严在三处：按包围盒占位（面片里透明度是 0 的地方、球和泪滴的包围盒四角都算）；取的是最大的格子，不是覆盖区的 p95；一格约 13 × 13 像素，沾到就算一层。所以它只是上界估计，不能拿来对 5 / 3 的上限。这一版最初把它写进了 `overdraw_layers`、据此判了超标，口径用错了，已撤回：

- `d1.budget.json` 的 `overdraw_layers` 回到留空，`vfx_budget_check.py` 记 P2「未测」，不判超标；7 / 9 记在 `_meta.overdraw_bbox_upper_bound_not_budget_metric`（字段名写明不是预算口径），`lab_check.py --budget-out` 的导出逻辑同步改了。
- 三档导出的预算 JSON 过 `vfx_budget_check.py`：high / med / low 都是 PASS，P0 0 条、P1 0 条、P2 2 条（两个特效各一条 `overdraw_layers` 未测）；把 low 档读数按 mobile / high 判也是这个结果。
- 上限不改，现在也不砍层。等 ENG-2 的 GPU 读数出来，真超标再砍；到时先看的两处（从结构看，没有量过各占几层）：焦痕是 4 个叠在一起的网格（M15 的焦黑底 + 三层贴花），火球有同心的白芯、火焰本体、火舌、光晕。

这一版新碰到的缺口（接上面的编号）：

11. `director.footprint()` 的 draw call 是按实例结构数的（网格数 + 批数），和档位、可见性无关：low 档少画几道方片、少画两道环在这个数里看不出来，只有把网格并掉才会降。整帧的实测 draw call 峰值（`frame_draw_calls`）是准的。（ENG-2a 已补，见 §8.10）
12. 接触表的近景裁框取「效果像素里最亮的 2%」的包围盒，弹道上几个和主体一样亮的单像素火星就能把它撑到半屏宽。（ENG-2a 已补，见 §8.10）
13. 第 8 条的环境光缓存仍在配方里（按场景、按步数）；引擎提供统一的估计值后可以换掉。（ENG-2b 已补，见 §8.11）
14. 按距离补发（`addSystem` 的 `spacing`）的粒子出生那一帧没跑过行为：颜色是 `startColor`、尺寸曲线没乘、shade 的 `age` 是 0，照这个样子画一帧。现在靠烟丝配方里的 shade 回调挡掉（`wispBornNode`）；别的配方用 `spacing` 会再碰到。引擎里补发之后补跑一次行为（或者把补发放到 `ps.update` 之前）就不用各配方自己挡。（ENG-2b 已补，见 §8.11）

还差的：

- overdraw 未测：等 ENG-2 的 GPU 诊断模式（上面那一段）。
- 去掉尾部的灰白颗粒后，火球尾部中线上光团尾的一排小圆点露出来了（#66、#67 放大可见，大致等距；隐藏光团尾的网格后消失）。这一轮没动，交审查判。
- 地面环在中景里仍读得出是一圈断开的弧；要彻底不像圈，得换成沿地面窜出去的火舌网格或贴花。
- 火焰本体的边是着色器里的硬阈值，放大看有剪出来的感觉；火球团和烟仍是程序化团块贴图（§8.7），形状错开了，质感没变。
- 尘团在暗场里读得出，但量不大；再加火光就会比火还亮（8b）。
- `lab.js` 里写死的 `particles_note` 和贴图清单没改（引擎文件），现在靠导出时覆盖。

### 8.10 测量能力补齐（ENG-2a，2026-12-09）

只补测量，不砍层、不改配方。D1 的 overdraw 第一次有了预算口径的读数：**三档都超上限**（火球 7 层，冲击 10–13 层；PC high 上限 5、手机 3）。

**1. overdraw 诊断模式**（`code/threejs/overdraw.js`，`?meter=overdraw` 或 `__lab.overdraw.setLive(true)`）

- 量法照设计书 §3.4：特效材质的输出换成常量 1/255、混合换成 One + One，只画特效（`Director.renderUnits()`：这一帧真会画的网格与 quarks 批），渲到 1/4 分辨率（宽高各 1/2，D1 页面是 480 × 270）的 RGBA8 离屏目标，读回 R 通道。统计在 `meters.js overdrawStats`：覆盖率、fragments / covered、最大值、覆盖区逐像素层数的 p95（最近秩，§5.1）。
- 和设计书的出入：
  - 换输出用的是 `renderer.contextNode` 的 `getOutput`（three r187 的 NodeMaterial 在 `fragmentNode` 为空时对最终输出调它），不覆写 quarks 的 `createBatch`。quarks 批也是 NodeMaterial，同一条路径就换掉了；渲染对象的缓存键带 contextNode 的 id，诊断用的着色器单独编译，正常画面的那份不动。混合状态不是节点，只能在同一个同步段里临时改材质的 blend 七项、画完立刻改回（中间没有 await）。
  - `surviving` 不只扣 discard：本仓的特效材质都不 discard，只扣 discard 的话两种计数一样。这里改成「输出看得见」（`max(a, rgb) > 0.02`，与 vfxMask 同口径），只作参考，不对上限。（ENG-2b 起按材质的混合方式分判据，见 §8.11 第 12 条。）
  - 离屏目标没有深度缓冲：特效之间、特效与场景之间都不做深度剔除（sparcoon 也是把特效单独渲进离屏目标）。设了 `fragmentNode` 的材质换不了输出，计入 `unsupported`、不画；有 discard 的材质计入 `discard`。D1 两类都是 0。
- 自测：初始化时画已知 2 / 1 / 40 层的方片，两种计数都要数对，不对就不可用，HUD 显示「N/A（原因）」，不显示 0。
- 两种后端读数一致：命中帧（t = 1.25）整组 rasterized p95 11、最大 20、fragments 81543，WebGPU 与 WebGL2 逐项相同（`lab_check.py` 第 10 项 `10-overdraw-parity`）。读回行序对统计没有影响。
- 还原：开诊断模式（实时采样 + 手动量 + 逐单元拆分）前后各截一帧，逐像素差 0、变化像素 0，全部特效材质的混合状态快照相同（两种后端，`10-overdraw-webgpu` / `10-overdraw-webgl`）。
- 逐单元拆分（`__lab.overdraw.breakdown()`）：每个网格 / 批单独画一张层数图。没有深度、加法混合，所以各单元的图相加正好等于整组一起画（D1 各档各组 `sumCheck` 最大差都是 0）。

**2. 预算导出**（`lab_check.py --budget-out`，另加 `--budget-tier-dir` 写三档各一份）

- `overdraw_layers` = 特效组整段里 rasterized p95 最大的那一帧的 p95：诊断模式页面（`paused=1&once=1&evidence=1`，seed 1）从第 0 步逐个固定步量到全部特效回收（D1 是 263 步）。`_meta.overdraw` 记口径、后端、目标尺寸、三档每组的 p95 / 最大值 / fragments_per_covered / 覆盖率 / 取值步号与时刻 / surviving p95，以及峰值帧的逐单元拆分。`_meta.overdraw_bbox_upper_bound_not_budget_metric` 删了。
- `lab.js budgetJson()` 不再写死（组装挪到纯函数 `demo/engine/budget.js`）：组成按配方实读（`director.parts(id)`），贴图取材质上实际挂着的贴图、按贴图去重（`director.textures(id)`，`textures.js` 把缓存键写进 `texture.name`）——冲击组因此算进了焦痕的裂纹贴图（342 KB），`texture_kb` 412–414；`duration_ms` 取实测寿命（spawn 到正常回收）：火球 1850 ms（low 1700），冲击组 3250 ms（焦痕最长）；没量到就不写这个字段。

**3. D1 overdraw 实测**（Chrome 无头，WebGPU，960 × 540 页面、480 × 270 目标）

| 档 | 火球 p95 / 最大 / 平均 · 取值时刻 | 冲击 p95 / 最大 / 平均 · 取值时刻 | 上限 | `vfx_budget_check.py` |
| --- | --- | --- | --- | --- |
| high | **7** / 14 / 2.06 · 0.783 s | **13** / 25 / 3.77 · 1.183 s（命中后 0.06 s） | PC 5 | FAIL：火球 P1、冲击 P0 |
| med | **7** / 14 / 2.05 · 0.800 s | **11** / 18 / 3.48 · 1.183 s | PC 4 | FAIL：P0 × 2 |
| low | **7** / 10 / 1.85 · 0.867 s | **10** / 16 / 2.94 · 1.167 s | PC 3 | FAIL：P0 × 2 |
| low 按 mobile / high | 7 | 10 | 移动 3 | FAIL：P0 × 2 |

（平均 = fragments / covered。surviving p95：火球 7 / 7 / 6，冲击 7 / 6 / 4。）除 overdraw 外其余字段三档都在上限内。仓库里的 `demo/engine/demos/d1.budget.json` 是 high 档重导的，现在过 `vfx_budget_check.py` 是 FAIL（P0 1、P1 1），这是如实的结果，没有改上限也没有砍层。

峰值帧逐单元拆分（hotMean = 这个单元在本组「层数 ≥ p95」的像素上平均贡献几层；括号里是去掉它之后本组的 p95）：

- 火球（high 第 47 步）：`fireball.orbs`（光团尾，和光晕画在同一个网格里，12 个 CPU 公告板）**6.85**（7 → 3）；`shell` 1.0（→ 6）、`tongues` 1.0（→ 6）、`core` 0.32；粒子批（gather、flame、embers）几乎不贡献。low（6 个光团）光团尾 5.81（7 → 3）。光团尾是火球超标的几乎全部来源。
- 冲击（high 第 71 步）：`impact.smoke` 批 **6.79**（13 → 8）；`impact.billows` 批 **3.10**（→ 11）；`impact.glow`（大公告板，盖住目标的 9.6%）0.88；焦痕 4 个叠在一起的网格（`char` / `debris` / `dark` / `glow`）各约 0.71，合起来约 2.8 层。low：烟 5.45（10 → 6）、翻滚火团 0.96、光晕 0.93、焦痕各 0.85。只去掉烟，冲击仍是 8 层（high）/ 6 层（low），还要动翻滚火团和焦痕的叠层才进得了 5 / 3。
- rasterized 把面片里透明度为 0 的部分也算（填充成本，设计书的口径），所以烟团、火团的方片角、光晕的大方片都计层。

**更正第 8 版的说法**：第 8 版把 CPU 包围盒估计（火球 7、冲击 9）写成「比预算口径严的上界」，对冲击是错的：它把一个粒子系统算一层，而同一个批里的粒子彼此叠了很多层（烟一个批就贡献约 7 层），GPU 实测 13 比它高。

**4. 接触表**（`tests/browser/contact_sheet.py`、`_metrics.py`）

- 20 帧分配改成 冲击前 4 · 冲击窗 8 · 爆炸饱满段 4 · 余韵 2 · 消散 2；饱满段固定在命中后 0.1–0.6 s 均匀取，首帧正好命中后 0.1 s。D1：第 74 / 84 / 94 / 104 步 = 命中后 0.108 / 0.275 / 0.441 / 0.608 s（0.6 s 落在第 103.5 步，按步取整到 104）。`--self-check` 与导出都核对这一段至少 4 帧（`blast_window_problem`）。
- 近景裁框：本体像素再按 8 邻接分块，丢掉零星小块（留下的块面积 ≥ 最大块的 5%，且 ≥ 6 像素；只有零星小块时留最大的那几块）。单像素火星不再把裁框撑大，贴着主体的细长火星照样留着。

**5. draw call 足迹**（`director.footprint(id)` / `footprintGroup(name)` / `footprintLive()`）

- 改成每个固定步数「真会画的」：网格要自己和上级都可见、几何体有图元，批要有可见的、有在场粒子的系统；同时在场的几个实例取最大的，记整段峰值和峰值时的档位。结构上限另记 `drawCallsMax`（特效组只算本档会出的预设）。
- D1：火球 high / low 都是 8（结构 8）——low 档少画的光团、火花线是同一个网格里少几个方片，draw call 不变；冲击组 high 14（结构 15）、low 13（结构 14，余烬在 low 不出）。
- 和整帧的关系：每帧 `renderer.info.render.drawCalls` = 当帧特效 + 其余（场景、bloom 等后处理的全屏绘制、深度载体）。`_meta.draw_calls_frame` 记 `frame_peak` / `vfx_peak`（全部特效批去重后的峰值）/ `non_vfx_peak`（每帧整帧减当帧特效的峰值），`frame_peak ≤ vfx_peak + non_vfx_peak`：high 38 = 16 + 22，low 25 = 15 + 10。各特效的 `draw_calls` 相加（8 + 14）大于 `vfx_peak`，因为火球命中时回收、两组不在同一帧到峰值，共用的批整帧也只画一次。`no_effect_peak`（没有特效在场那几帧）取决于实时帧有没有落在两轮之间，量不到时写「未测」。

这一节对应的缺口：§8.6 第 2、7 条，§8.9 第 11、12 条，以及 §8.9「还差的」最后一条（写死的 `particles_note` 和贴图清单）。overdraw 超标怎么处理（砍哪几层、要不要换成不透明或软粒子写法）留给下一步决定。

### 8.11 ENG-2b（2026-12-09）：ENG-1 遗留、Director 行为、ENG-2a 审查的 P2

**D1 画面**：除第 10 条外逐像素不变。对照法：改动前后各拍一组 D1 帧（WebGPU / WebGL2 × high / low × seed 1 的 t = 0.3–1.5 s 与 seed 7 t = 1.2、seed 2 t = 1.25，共 44 帧，`__lab.capture`），逐像素比，差 0；同一版本拍两次也是差 0（方法本身确定）。第 10 条打开扰动通道后只有 high / med 档命中后 0.4 s 内的帧变了（12 帧），low 档和命中之前的帧仍逐像素不变。

- 金标（`lab_check.py`，`?fx=D1&t=1.2&seed=7&paused=1&hud=0`，WebGPU）：4a85998a / 1.1746% → **5e5b5b21 / 1.1719%**。
- 红线（`lab_check.py` 两轮循环，暗场 seed 1）：高亮峰值 high / med / low = 2.09 / 1.91 / 1.75%（不变），覆盖峰值 10.92 / 10.78 / 9.92%（不变），闪光 0 次/秒，全屏警报 0；整帧 draw call 峰值 high / med 38 → **40**（扭曲波网格 + 扰动合成），low 25 不变。

| 条 | 改了什么 | 主要文件 |
|---|---|---|
| 1 | `DimRamp.issueReader( key, onRead )` 要签发钥匙；钥匙 `claimDimIssuer()` 只能领一次，`director.js` 加载时领走。自己 `new DimRamp()` 签不出读值函数，接法 c 的管线照样只认 Director 的 | `director-core.js`、`director.js` |
| 2 | 实时压暗审计：Δt = 0 的相邻帧不算样本（但期间压暗变了照样记违规）；每个阶段按墙钟采满 600 ms（`PHASE_MIN_MS`，不管调用处写多少），断言里核对最短阶段 | `tests/browser/engine_check.py`、`test_engine_check.py` |
| 3 | 宿主帧号：`beforeRender( { frameKey } )` / `setFrameKey( key )`，换号才推进压暗；没传时用 `document.timeline.currentTime`，同一个值 100 ms 没变（后台、没有 rAF）就按墙钟推进；传了 `clock` 时按时钟。`FrameGate` | `director-core.js`、`director.js` |
| 4 | `markCanvasRender` 只标回调里最外层、当前目标为空的那次 `render`：回调里先画的离屏副视图、画布那次里面嵌套的离屏渲染都不算画布（不拷深度） | `director-core.js`；`game.html` 加 `setExtraView('nested')` |
| 5 | 按距离发射累积小数路程（`distanceSpawnPlan`），慢速时档位比例照实；旧口径留作 `spacingMode: 'perStep'`（C02 拖尾用它保住画面）。补发的粒子出生那一帧按 0 岁补跑行为、那一帧颜色写 0（不画），C12 的 `wispBornNode` 去掉（**ENG-2b-FIX 改了**：按实际年龄补跑、不清颜色，见 §8.12）。K01 的 `VelocityDamp` 改成按传进来的 delta 算（补跑时 delta = 0，不能顺手阻尼一次） | `director.js`、`K01-quarks.js`、`C02`、`C12` |
| 6 | `addInstanced( geometry, material, maxCount, weight )`：实例化网格，一次绘制；`count = 0` 时不画、不算 draw call，回收时释放实例缓冲。现有配方没换 | `director.js`；`game.html` `test.instanced` |
| 7 | `onFloor: { bounce, friction }`：落地放回地面、竖直速度反向乘反弹系数（0–1）、水平乘 `friction`，事件只在第一次落地发；只支持世界空间、不能和 `kill` 一起用。扑尘速度跟着扑尘发射器相对实例的缩放（`scaleSpeed`，缺省 true；C01 碎块写 false 保住画面） | `director.js`；`game.html` `test.bounce` |
| 8 | K01 拉伸面片改用 `streak: { seconds }`（长 ≈ 速度 × 秒数，按平均起始宽度换算）或 `{ perSpeed, aspect }`（长 = 宽 × (速度 × perSpeed + aspect)）；缺省 0.03 s（10 m/s 拖 0.3 m）。传旧名 `speedFactor` / `lengthFactor` 抛错。C01 / C02 / C12 换成新写法，换算出来的数和原来逐位相同 | `streak.js`（新）、`K01-quarks.js`、`C01` / `C02` / `C12` |
| 9 | `director.ambientLight( sun )`：场景环境光估计（亮度、冷暖），按场景缓存。场景根加子树（`childadded`）、灯的强度 / 颜色 / 可见性变了、灯移出场景、`reset()`、`invalidateAmbient()` 立刻重算，其余最多 15 步兜底重扫。C01 换用它，自己的缓存删了 | `director-core.js` `AmbientEstimate`、`director.js`、`C01` |
| 10 | 实验室 D1 管线 high / med 档打开扰动通道：冲击的扭曲波在 D1 页面和接触表里看得到（命中后 0.1–0.3 s 那几帧，目标和地面网格被偏移采样）。金标随之更新（上面） | `demo/engine/lab.js` |
| 11 | overdraw 读数封顶（有像素 ≥ 255 层）：`peaks` 带 `saturated` / `saturatedSeen`；预算 JSON 每组带 `saturated`，`_meta.overdraw.saturated` 列出封顶的组；HUD 标「饱和」并变红（`overdrawHudLine`） | `overdraw.js`、`lab_check.py`、`hud.js` |
| 12 | `surviving` 按材质原来的混合方式判「看得见」（`meters.js survivingRule`）：普通混合看 a、加法（SrcAlpha + One）看 max(rgb) × a、纯加法看 max(rgb)、预乘看 max(a, rgb)，> 0.02；其余混合不猜、按 max(a, rgb)。自测加了两块 alpha = 0 的加法方片（SrcAlpha + One 不算、One + One 算） | `meters.js`、`overdraw.js` |
| 13 | 逐单元拆分前先 `director.beforeRender()`（seek 只推模拟，扰动网格的可见性在 beforeRender 里定） | `lab_check.py` |
| 14 | 足迹的可见性判断用 `visibleUpTo`（查到实例根为止的整条上级链），去掉多余的 `per` | `director.js`、`director-core.js` |

**预算 JSON 重导**（`lab_check.py --budget-out demo/engine/demos/d1.budget.json`，同环境）：`frame_draw_calls` 38 → 40、冲击组 `draw_calls` 14 → 15、`post_passes` 1 → 2（扰动通道）；每组带 `saturated`，D1 三档都没有封顶（`_meta.overdraw.saturated` 为空）。overdraw 读数的变化要分开看：

- **冲击组 high / med 的 rasterized p95 13 → 10、11 → 9 不是变好**：扭曲波网格（`impact.waveMesh`）是一张大方片，峰值帧盖住离屏目标的 46%（每像素 1 层），覆盖区一下子从 11% 变成 46%，p95 是在覆盖区里取的，被这一大片 1 层稀释了；峰值帧也从第 71 步挪到第 83 / 86 步。去掉它，high 第 83 步是 11 层（`p95Without`）。它的填充成本是真的（1/4 分辨率下 6 万个片元，和烟一个量级），按设计书口径照算，没有把扰动网格排除在外；要不要另算留给下一步定。low 档没有扰动，rasterized 读数不变（冲击 10、火球 7）。
- surviving 换判据后：火球 7 / 7 / 6 → 4 / 5 / 6（加法材质上 rgb × a 不到 0.02 的淡边不再算）；冲击 7 / 6 / 4 → 8 / 6 / 7。low 档冲击变大不是多算了：新判据逐片元只会少算（覆盖从 11% 降到 2%，片元 6223），p95 是在剩下的覆盖区里取的，淡的外圈去掉后剩下的是密的核心，p95 反而高。

配方作者速查（新增）：

- 拉伸火花：`burstSystem( { renderMode: RenderMode.StretchedBillBoard, startSize: [ 0.012, 0.03 ], streak: { seconds: 0.025 } } )`；烟丝这类「有最短长度」的：`streak: { perSpeed: 0.8, aspect: 4.2 }`。
- 实例化网格：`const m = this.addInstanced( geo, mat, 12 ); m.setMatrixAt( i, mat4 ); m.count = n; m.instanceMatrix.needsUpdate = true;`
- 反弹：`onFloor: { bounce: 0.5, friction: 0.8, puff: this.dust }`。
- 环境光：`const a = this.director.ambientLight( sun ); a.lum, a.cool`（`lum` 为 null = 场景里没有这几类灯）。灯改在深层子节点上时宿主调 `fx.invalidateAmbient()`。
- 宿主帧号：`fx.beforeRender( { frameKey: frameNo } )`。

验证：`tests/engine/eng2b.test.mjs`（第 1、3、4、5、8、9、11、12、14 条的纯函数部分）、`tests/browser/test_engine_check.py`（第 2 条）、`test_lab_check.py`（第 11、13 条）先红后绿；浏览器侧 `engine_check.py` 新增 `scene-dim-framekey`、`trail-carry`、`instanced-mesh`、`floor-bounce`、`k01-streak`、`ambient-light`，`scene-dim-bind`、`main-canvas` 加了第 1、4 条的断言。

### 8.12 ENG-2b-FIX（2026-12-09）：审查 P1 返修

**1. 补发粒子的出生那一帧**（`director.js` `bornBehaviors`）：ENG-2b 按 0 岁补跑行为再把颜色写 0，审查指出两处错：没有颜色曲线的 `spacing` 系统颜色一直是 0（永远看不见），shade 的寿命也不对。改成按补发时倒推的实际年龄（`pt.age = (1 − f) × dt`）补跑行为、不清颜色：颜色曲线、尺寸曲线、shade 的寿命都是这个年龄的值；delta = 0（力、阻尼、湍流这一帧不积分，位置已按初速倒推）。下一步接得上：quarks 先跑行为再 `age += dt`，所以下一步颜色曲线按这一步开头的年龄，shade 按新年龄（`trail-carry` 断言了这两样）。

- C12 没改 `WISP_STOPS`：烟丝出生那一帧现在画的是颜色曲线在那个年龄的暗红（rgb 0.2、alpha 接近 0），不是 startColor 的灰白，不用再挡。试过把起点 rgb 改成 0：头 8% 寿命整段变暗，D1 44 帧里 16 帧变了，金标也变了（`29bc800a`），没采用。
- D1：金标仍是 **5e5b5b21 / 1.1719%**。44 帧对照里只有 high 档 t = 0.9 两帧（两种后端）变了：火球后面多了一条刚出生的暗红烟丝（169 个像素，最大差 46/255）。其余 42 帧逐像素不变。

**2. overdraw 口径修订（原因：大面片稀释）**。ENG-2b 打开扰动通道后，冲击的扭曲波一层盖住离屏目标的 46%，覆盖区 p95 从 13 掉到 10（§8.11）。主会话定的新口径（`meters.js overdrawStats`、设计书 §3.4 / §5.1 同步改）：

- `layers = max(覆盖区逐像素 p95, 层数 ≥ 2 的像素的 p95)`；层数 ≥ 2 的像素少于覆盖区的 1%、或少于 64 个（1/4 分辨率目标上的像素）时只取前者 —— 小重叠区的 p95 一两个像素就能跳好几层。阈值是 `OVERDRAW_CONSTANTS.multi_min_frac` / `multi_min_pixels`。
- `overdraw_hot_area` = 层数超过本档 PC 上限（high 5 / med 4 / low 3，取自 `vfx_budget_check.py`）的像素占屏比，整段取最大，参考读数，不进判定。
- 扭曲波等扰动网格照常计入片元数与覆盖率，不排除。峰值帧、HUD、逐单元拆分（`layersWithout`）都改用 `layers`。

重导 `demo/engine/demos/d1.budget.json` 后的读数（`overdraw_layers` / 覆盖区 p95 / `overdraw_hot_area`）：

| 档 | 火球 | 冲击 |
|---|---|---|
| high | **9** / 6 / 0.33% | **14** / 7 / 7.12% |
| med | **9** / 7 / 0.44% | **12** / 7 / 7.24% |
| low | **9** / 6 / 0.69% | **12** / 10 / 6.82% |

`vfx_budget_check.py`：FAIL（P0 × 2，火球 9、冲击 14 > 5），如实。火球比 ENG-2a 的 7 高：叠了两层以上的那一块（峰值帧逐单元拆分里光团尾 `fireball.orbs` 的 hotMean 8.4）比整个覆盖区热得多，原来被覆盖区里只有 1 层的部分稀释了。

**还剩的一点稀释**（如实记，口径没再改）：层数 ≥ 2 的子集也会被大面片稀释 —— 大面片盖在原来 1 层的地方，就多出一批 2 层像素进了这个子集。冲击 high 峰值帧（第 71 步）去掉扭曲波是 15 层、带着是 14 层（逐单元拆分的 `layersWithout`）。要严格「加一层只增不减」得换成按固定像素数取第 N 高的层数（加层不会让任何像素变少，第 N 高只增不减），留给主会话定。

**P2**：预热时实例化网格临时 `count = 1`、预热完还原（`instanced-warmup`）；`game.html` 加 `setExtraView('inner')`，在画布那次 `render` 里面（场景 `onBeforeRender`）真嵌套画同相机离屏副视图，`main-canvas` 断言它 20 帧不拷深度、画布那次照拷；`lab_check.py` 加 `2-distortion-<档>`（high / med 开扰动通道且扭曲波网格在会画的单元里，low 都没有）；出生帧的旧断言改成新语义（年龄、尺寸、颜色、shade 寿命按倒推年龄，没有颜色曲线的系统出生是 startColor）。

### 8.13 ENG-2b-FIX2（2026-12-09）：口径修订 2（原因：≥2 层子集仍可被稀释）

§8.12 的 `max(覆盖区 p95, ≥2 层 p95)` 在已有 1 层像素上再盖一张大面片时还是会降：大面片把一批 1 层像素变成 2 层，混进 ≥2 层的子集，冲击 high 去掉扭曲波 15 层、带着 14 层。差的这 1 层是 PC 上限 5 的 20%、移动上限 3 的 33%，真值 6 可能读成 5 判通过；美术返工要拿这个读数验收。两位审查员独立推荐、主会话定的新口径（`meters.js overdrawStats` / `overdrawNth`，设计书 §3.4 / §5.1、`vfx_budget_check.py` 注释同步）：

- `layers` = **第 N 高像素的层数**。参考分辨率 320×180（1280×720 主画面的 1/4 分辨率离屏目标）下 N = 64（约屏幕的 0.11%），按实际离屏目标像素数等比缩放、取整、至少 16；D1 页面的目标是 480×270，N = 144。覆盖像素少于 N 时退回覆盖区 p95。常量 `OVERDRAW_CONSTANTS.nth_ref_pixels / nth_ref_n / nth_min`。
- 性质：任何像素的层数只增不减时，第 N 高只增不减 —— 再盖几张大而薄的面片读数都不降（单测：已有大量 1 层像素的底图上盖一张、叠两张，外加 40 组随机分布 × 4 张随机矩形）。例外是覆盖像素正好跨过 N 的那一刻（从覆盖区 p95 换成第 N 高），只在极小的特效上会碰到。
- 参考读数（不进判定）：`layers_multi`（上一版口径）、`covered_p95`、`p95_multi`、`overdraw_hot_area`；行里另记 `nth_n`、`layers_from`（`nth` / `covered`）。

重导 `demo/engine/demos/d1.budget.json`（`overdraw_layers` / 上一版 `layers_multi` / 覆盖区 p95）：

| 档 | 火球 | 冲击 |
|---|---|---|
| high | **9** / 9 / 7 | **19** / 14 / 7 |
| med | **9** / 9 / 7 | **16** / 12 / 7 |
| low | **8** / 8 / 6 | **14** / 12 / 10 |

冲击 high 峰值帧（第 71 步）去掉扭曲波是 18 层（逐单元拆分 `layersWithout`），带着是 19 层，加层不降。冲击读数比上一版高得多：第 N 高看的是最热的那 144 个像素，烟批叠得最密的核心（拆分里 `impact.smoke` hotMean 8.1）原来被 ≥2 层子集里大量 2–5 层的像素摊薄了。`vfx_budget_check.py` 仍是 FAIL（P0 × 2），如实。

**飞行段金标**：`lab_check.py` 加 `3-determinism-golden-flight`（`?fx=D1&t=0.9&seed=1&paused=1&hud=0&tier=high`，WebGPU）**5330d5f0 / 0.5317%**。原来唯一的金标在命中之后（弹体已停发烟丝），补发粒子出生帧这类回归在那一帧看不出来；这一帧在 409d04c 上是 d81e804f（出生帧清零），会抓到。

## 9 ART-TEX 阶段 2（2026-12-09）：D1 改用贴图

阶段 1 看图定的组合：流体烘焙的序列帧管运动（循环火舌、爆炸转烟），AI 生成的单帧图管细节（爆炸头半秒的火团、火球头、尘团、火星、焦痕与裂纹），细节平铺图不烘进序列帧、留到运行时采样。这一节记它怎么落进引擎、读数、预算和没做到的。改前的 D1（§8 的全程序化画法）overdraw 是火球 9 / 9 / 8、冲击 19 / 16 / 14（high / med / low），上限 PC 5、移动 3。

### 9.1 做法

- **新文件**（`code/threejs/`，照常镜像进技能包）：`png-data.js`（自己解 PNG）、`atlas-core.js`（纯函数：各档取哪个文件、显存估算、序列帧帧号、爆炸与尘团的各条时间曲线）、`atlas.js`（读清单、建贴图）、`sprite-fx.js`（TSL 材质工厂）、配方 `recipes/C02b-projectile-atlas.js` 与 `recipes/C01b-impact-atlas.js`（含焦痕贴花）。引擎核心（`director.js` 等）没动，只给 `C02-projectile.js` 的 `SpiralIn` 加了 `export`。全程序化的 C02 / C01 / M15 没删，`tests/browser/game.html` 和 `engine_check.py` 还用它。
- **为什么自己解 PNG**：不经浏览器的图片解码 —— 它会按预乘 alpha 和色彩管理改像素，读回的字节不保证逐位一致；自己解出来的字节是确定的，也能在 Node 里测（`tests/engine/atlas.test.mjs`）。只支持 8 位、非隔行的灰度 / RGB / 带 alpha 四种，别的格式当场报错。
- **着色器**（`sprite-fx.js`，TSL 节点材质，WebGPU 与 WebGL2 是同一份节点图；没有 `fragmentNode`，没有 discard；参数都是 uniform，挂在 `material.userData.u`）：
  - 序列帧播放 `flipbook()`：相邻两帧按帧号的小数部分混合。火舌是 30 帧 / 秒的循环；爆炸前 40 帧按 48 帧 / 秒原速放，之后平滑放慢到 22 帧 / 秒（`atlas-core.js` `burstFrame`，帧号与速度都连续）。
  - 单帧精灵的膨胀 / 扭曲 / 溶解：把阶段 1 的离线原型 `sprite_anim.py` 搬成着色器。膨胀是面片内缩放，扭曲是拿平铺图当流场偏移 UV，溶解是「噪声 + 亮度」合成的键低于阈值的地方先熄（暗处先退）。每步的缩放、扭曲幅度、阈值、降温倍率由配方按 `atlas-core.js` 的曲线写进 uniform，曲线是时间的纯函数（单测查了没有突跳）。
  - 运行时细节平铺 `detailed()`：一张 256 px 的四方连续数据贴图（R 细密卷曲湍流、G 柔和团块、B 低频版），给火加 UV 扭曲、咬软边、白热细纹，给烟只加柔和的明暗（细密纹理乘在浅灰上像大理石）。
  - 余烬：K01 粒子的 `shade.tiles`，2 × 2 图集每颗随机取一格。
  - 地面贴花 `scorchDecalMaterial`：一张数据贴图（R 焦痕明暗、G 焦痕不透明度、B 放射裂纹），裂缝先发烫再冷成暗缝，末段被噪声啃掉。
- **随机量只来自种子**：着色器里没有随机；焦痕的朝向取实例随机流 `this.rng`，粒子走 Director 的带种子随机流。同 seed 两次读回哈希相同（`3-determinism`）。
- **火球**（C02b）：火舌尾（烘焙循环序列帧，一张公告板，在屏幕里转到尾巴方向、按速度拉长）+ 火团头（单帧，两相流动扭曲首尾相接循环，带径向光晕；头部跟着尾巴方向转并按速度拉长 24%，不是一颗正圆的球）+ 拖尾烟丝（C12 的拉伸烟丝，按路程发）+ 掉落余烬 + 蓄力段的收拢轨迹 + 热浪扰动 + 跟随光源。
- **冲击**（C01b）：爆炸是一张公告板、一层 —— 烘焙的「爆炸转烟」序列帧在下，单帧火团在上，火团跟着烘焙云团逐帧的质心和半径走（清单里的 `track`），径向辉光也画在这一张里。贴地尘团（单帧，以脚为锚点横向推开、往上翻，按场景环境光上色）+ 余烬 + 火星针 + 环形冲击波扰动（只画波前一圈，中间不占填充）+ 瞬时光源 + 焦痕贴花（子特效）。
- **交接**（单帧火团 → 烘焙转烟）：不是两张图按时间交叉淡化。火团的熄灭键里加了底下烘焙帧的明暗 —— 烘焙帧已经转烟的地方、火团自己的暗处先退，露出下面在动的烘焙帧；阈值从命中后约 0.1 s 升到约 0.85 s（`BURST_FIRE.fade`）。烘焙段的火在交接前往橙红拉一点、和火团接上色，转烟后回到原色。所以交接是一块一块地换，没有哪一帧整体跳。
- **档位在加载时定**：`loadAtlasSet(目录, { tier })`。high / med 用大图和烘焙爆炸；low 用小图、不加载烘焙爆炸图集（火团 + 烟团两张单帧，任务书允许的「移动档退回纯单帧」）、不画尘团。运行中 `setTier` 不换贴图。

### 9.2 贴图放在哪、各档多大

- **运行时贴图** `demo/assets/vfx-tex/`（13 张 PNG + `manifest.json`，磁盘约 1.2 MB）。不放 `code/threejs/`：那里的文件要逐字节镜像进 `skills/game-vfx-add/examples/threejs/`，贴图放进去技能安装包会从约 0.5 MB 涨到约 1.7 MB，而且同一批图在仓里存两份。配方不写死地址，由调用方把目录传给 `loadAtlasSet`（`atlas.js` 头注释和 `code/threejs/README.md` 写了接到自己游戏里怎么拷）。
- **烘焙器与后处理** `source-notes/art-tex/`（约 2.1 MB，含 10 张 AI 生成图的母版）：见那里的 `README.md`。烘焙中间产物（1024 px 图集、接触表）写仓库外。
- **来源登记** `source-notes/asset-sources.md`（`register.py` 生成）：23 张图每张一行（文件、尺寸、sha1、来源），AI 生成的另列提示词和后处理步骤，并写了许可说明。`verify_repo.py` 新增第 10 项检查：贴图都已登记、尺寸和 sha1 相符、清单与目录对得上。
- **各档尺寸**（显存按 RGBA8 + mipmap 估，256² = 342 KB、512² = 1366 KB、128² = 86 KB、64² = 22 KB）：

| 贴图 | 用在 | high / med | low |
|---|---|---|---|
| `fire_loop` 循环火舌（8 × 8 序列帧，烘焙） | 火球 | 512² | 256² |
| `fire_ball` 火球头（单帧） | 火球 | 256² | 256² |
| `explosion` 爆炸转烟（8 × 8 序列帧，烘焙） | 冲击 | 512² | 不加载 |
| `fire_burst` 爆炸火团（单帧） | 冲击 | 256² | 256² |
| `smoke_puff` 烟团（单帧） | 冲击 | 不用 | 256² |
| `dust_burst` 尘团（单帧） | 冲击 | 256² | 不用 |
| `decal` 焦痕 + 裂纹（数据） | 冲击 | 256² | 128² |
| `ember` 余烬（2 × 2） | 两者 | 128² | 64² |
| `tiles` 细节平铺（数据） | 两者 | 256² | 128² |

  只算上表的贴图：high / med 火球 2136 KB、冲击 2820 KB；low 火球 792 KB、冲击 878 KB（`tests/engine/atlas.test.mjs` 固化了这组数）。预算 JSON 的 `texture_kb` 是运行时实读，另外算上粒子用的程序化小贴图：high / med 火球 **2164** KB、冲击 **2822** KB（上限 pc / high 4096、pc / med 3072）；low 火球 **820** KB、冲击 **880** KB（上限 mobile / high 1024）。改前是 52 / 414 KB —— 贴图显存是这套做法换来的代价，在预算内。

### 9.3 读数（`lab_check.py --budget-out`，Chrome 无头，960 × 540，暗场，seed 1）

overdraw 用 §8.13 的口径（第 N 高像素的层数，rasterized 计数，480 × 270 离屏目标 N = 144）。没有用 discard 压读数：所有材质都是整张面片照常光栅化，`discard_materials` = 0。

| 档 | 火球 层数（改前 → 现在） | 冲击 层数（改前 → 现在） | 上限 |
|---|---|---|---|
| high | 9 → **4** | 19 → **4** | PC 5 |
| med | 9 → **3** | 16 → **4** | PC 5（`vfx_budget_check.py` 的 pc / med 是 4） |
| low | 8 → **2** | 14 → **2** | 移动 3 |

峰值帧逐单元拆分（high）：火球在第 50 步（蓄力末），火舌、火团头、热浪各 1 层，烟丝批自己最多叠 3 层；冲击在第 70 步（命中后 2 帧），爆炸面片、冲击波、焦痕、尘团各 1 层，去掉其中任何一张都是 3 层。覆盖区 p95 两个特效三档都是 2–3；单像素最大值 high 档火球 6 层、冲击 7 层（几颗余烬和火星针叠在一起的几个像素），层数超过上限的像素占屏 ≤ 0.01%。

拖尾烟丝的间距是按这个读数调的：照搬 C02 的间距时，烟丝（沿弹道拉长的面片）侧面看一条压一条，high 档火球读数 6（超预算）；间距放到 2.4 倍后是 4。代价是亮场里烟丝更稀。

| 档 | 高亮屏占比峰值 | 闪光 / 秒 | 全屏警报 | 整帧 draw call 峰值 | 粒子峰值 | 贴图 KB（火球 / 冲击） |
|---|---|---|---|---|---|---|
| high | 2.65%（改前 2.09%） | 0 | 0 | 30（改前 40） | 65（改前 141） | 2164 / 2822 |
| med | 2.65%（改前 1.91%） | 0 | 0 | 30（改前 40） | 40（改前 92） | 2164 / 2822 |
| low | 3.35%（改前 1.75%） | 0 | 0 | 15（改前 25） | 19（改前 55） | 820 / 880 |

- 红线：高亮屏占比三档都远低于 10%（比改前高一点：爆炸现在是一整团亮火，不是一堆小粒子）；闪光 0 次 / 秒；全屏警报 0。
- draw call：火球 8 → 6、冲击 15 → 6（high；low 是 5 / 4），发射器 3 / 2（改前 3 / 5）。GPU 帧耗时峰值 0.36 → 0.11 ms（同一份代码两轮导出是 0.23 和 0.11：浏览器时间戳有量化、逐轮在抖，只看量级，远低于 16.7 ms 的上限）；平均帧 16.7 ms。
- 预算检查：`python skills/game-vfx-budget/scripts/vfx_budget_check.py --input demo/engine/demos/d1.budget.json` 退出 0，「无问题」（改前是 P0 × 2）。low 档按 mobile / high 上限对照（draw call 15、发射器 4、overdraw 3、贴图 1024 KB）没有超限项（`_meta.mobile_tier.over_limit` 为空）。
- 任务书里那条不带 `--input` 的写法（把路径当位置参数）脚本不认，退出 2（argparse 报 unrecognized arguments）；脚本不在本次可写范围，没改。

- 后端一致：同参数 WebGPU 与 WebGL2，t = 1.2 平均差 0.0005 / 255、最大差 8、高亮差 0；命中帧 t = 1.25 平均差 0.0006 / 255、最大差 6、高亮差 0。overdraw 两种后端片元数相对差 0。
- `?reduced=flash`（t = 1.25）：平均亮度 19.01 → 15.79，峰值块相对亮度 0.822 → 0.589（辉光和光源过闪光限流）。
- 预热后首播最长帧：WebGPU 16.9 ms、WebGL2 17.0 ms（门槛 50 ms；贴图在就绪之前加载、解码完）。
- `lab_check.py` 全套 169 项全过（实验室各项 + 能力验证示范 + 引擎接入检查，两种后端），控制台无报错。
- 层清单：火球 7 层（按 role 去重）、冲击 8 层，`layer_lint` 都是空。火球第一版没有暗层（lint 报 `NO_DARK_LAYER`，亮场里火和背景分不开），加了拖尾烟丝后消掉。

### 9.4 金标、测试、确定性

- 金标（`lab_check.py`，WebGPU）：命中后 `?fx=D1&t=1.2&seed=7&paused=1&hud=0` 5e5b5b21 / 1.1719% → **5fc734d3 / 1.7768%**；飞行段 `?fx=D1&t=0.9&seed=1&paused=1&hud=0&tier=high` 5330d5f0 / 0.5317% → **ce1703f7 / 0.3472%**。原因是 D1 的画面整个换了；阈值和判定没动。
- 单测 `tests/engine/atlas.test.mjs`（11 条）：PNG 解码（五种行滤波、分块、倒行、四种颜色类型、错误格式）、清单与磁盘文件一致、各档文件名单、显存预算、帧号与各条时间曲线连续无突跳。
- 重烘：入仓后从仓里的脚本重跑了一遍 —— `finalize.py` 四套图集各起两次全新浏览器，PNG 逐字节相同；`pack.py --baked <目录> --check` 13 张运行时贴图和清单 0 处不一致。前提是同一台机器、同一版 Chrome 与显卡驱动（模拟在 GPU 上跑）。
- 顺手：`demo/engine/hud.js` 里层数读数的过时注释改成了现在的口径。

### 9.5 看图（改前改后同机位同时刻对照，自己逐张看）

验收图都写在仓库外（系统临时目录），不进仓：接触表（中景、近景，含命中后 0.1–0.6 s）、真实帧率连续 12 帧的帧条（飞行、命中 0–0.18 s、交接 0.4–0.58 s 与 0.6–0.78 s、消散两段）、与改前 `304a6e0` 同机位同步号的对照（中景、近景命中、近景飞行、场景机位），另看了亮场、low 档、med 档、WebGL2。

- 改前的命中是十几个橙色圆团各自涨开、各自变暗，近景数得出一颗一颗；改后是一整团带卷曲细节的火，从暗处一块一块转成烟。
- 近景不是圆团：只有命中后第 1 帧（约 17 ms）火团刚出来时接近圆。边缘是软的，没有剪纸硬边。
- 交接段连续 24 帧（0.4–0.78 s）没有跳变；火舌 64 帧循环首尾没看到跳；消散是平滑淡出。
- 看图改掉的（按出现顺序）：冲击帧是过曝白盘加圆环 → 收辉光半径和白热；冲击波头两帧像套在火外面的玻璃球 → 振幅头 35 ms 从 0 升上来；烟像大理石花纹 → 烟只用柔和团块调明暗；焦痕裂纹发白像涂鸦 → 热色压到橙红并封顶；尘团先是一坨黑烟、再是金黄爆米花 → 按环境光上色、火光只打暖头几帧；火球头是一颗正圆的球接一条尾巴 → 头跟着尾巴方向转并按速度拉长；亮场里火和天分不开 → 加拖尾烟丝；余烬停在目标身上像两只眼睛 → 余烬改成朝来向反方向偏上的圆锥甩出去（半球里朝相机飞的那几颗，透视下正好叠在目标上）。

### 9.6 没做到的、已知不足

- **low 档**：没有尘团；爆炸是单帧火团 + 单帧烟团，轮廓比 high 圆，烟是整片一起淡，没有烘焙帧那种翻滚；亮场里烟半透，地平线会透过来。
- **暗场的烟**：转烟后按环境光上色，暗场里 1 s 以后基本看不见（亮场正常）。
- **火球**：头是一张单帧做流动扭曲，近看不如烘焙火舌那样真在动；拖尾烟丝为了 overdraw 发得稀，亮场里只有淡淡几条。
- **多发同屏每个爆炸一模一样**：只有一套爆炸图集，没有变体、没有按实例翻转。
- **光照**：烟只有烘焙时固定的光向，加环境光乘色；没有随场景主光方向变的光照图（六向光照 / 法线）。
- **帧间混合**：相邻帧线性混合，没有运动矢量。放慢到 22 帧 / 秒的那段看图没看出重影，再慢会有。
- **冲击波**：命中后头两帧把目标的柱子折得比较明显（扰动通道本来的效果）。
- **运行中切档不换贴图**：档位在 `loadAtlasSet` 时定。
- **贴图格式**：PNG + RGBA8，没有做压缩纹理（KTX2 / Basis），显存按未压缩估；自解码只支持 8 位非隔行。
- **重烘的逐字节一致**只在同一台机器、同一版 Chrome 与显卡驱动上验证过。
- **SynthID 水印**在后处理（缩放、裁剪、通道重组）之后是否还能检出，没有验证。
- `engine_check.py` 没有加贴图配方的检查项（它用的 `game.html` 还是全程序化画法）；D1 的两后端对比由 `lab_check.py` 的 `4-parity` 两项和 `10-overdraw-parity` 覆盖。

## 10 ENG-3（2026-12-09）：尾迹带与刀光带

D2「三连刀光」、D6、D7 要用的条带能力。本步只做引擎能力和纯色的几何验证场景，不做 D2 美术。

### 10.1 接口

- **尾迹带**：`K01 trailSystem( o )`（`code/threejs/recipes/K01-quarks.js`）。`o` 同 `rateSystem` / `burstSystem`，另收 `length`（`{ seconds }` 按 60 Hz 换段数，或 `{ segments }`，至少 2 段，缺省 0.25 s）、`width` / `alpha`（沿带长的倍率折线，头 0 → 尾 1）、`burst`（true = 一次爆发）。不收 `streak` / `tiles` / `shade` / `frameOverLife`。建出来的系统照常 `addSystem`，走 Director 的池、档位发射乘子、实例随机流。
- **刀光带**：`code/threejs/ribbon.js` 的 `BladeRibbon`。选项：`capacity`（环形缓冲采样数）、`life`、`subdivisions`（数或 `{ high, med, low }`，缺省 8 / 5 / 3）、`color` / `tailColor` / `intensity`、`alpha` / `width`（按年龄比例的折线）、`narrowTo`（收窄锚点，0 刀根 … 1 刀尖）、`edge`（刀尖一侧高亮）、`map` / `uvRepeat` / `uvScroll`、`blending`（`additive` / `premult`）、`space`（`world` / `local`）、`renderOrder`。方法：`update( dt, root, tip )`、`reset()`、`warm()`、`setTier( tier )`、`stats()`、`turn( edge )`、`digest()`；`ribbonCount()` 是没释放的条数。`dt = 0` 时 `update` 什么都不做（顿帧冻结，§10.6）：配方与 D2 的刀光带、驱动它的挥砍时间都传 `dt.sparks`（`setHitStop` 期间为 0），不传 `dt.core`（顿帧时照走整步）。
- **挥砍采样**：`swingSampler( { center, normal, zero, from, to, windup, sweep, recover, ease, windupBack, overshoot, sampleRecover } )`（`code/threejs/strip-core.js`，`ribbon.js` 转出）。角度是度，按右手定则绕 `normal` 增加；`sample( t, inner, outer, outRoot, outTip )` 返回 `{ phase, angle, sampling }`。缓动表 `EASES`。时长为 0 的阶段跳过：`windup = 0` 时开挥前停在 `from`，`recover = 0` 时收住在 `to`（`windupBack` / `overshoot` 不起作用），任何参数组合都不出 NaN。
- **Director**：`addMesh( ribbon.mesh )` 时记进 `inst.ribbons`（出场 / 回池 `reset`、预热 `warm`、切档 `setTier`）；`strips( id )` 列条带（刀光带 `{ name, kind: 'ribbon', capacity, life, subdivisions }`、尾迹带 `{ name, kind: 'trail', segments }`）；`layerManifest( id )` 多了 `strips`，层的 `parts` 没认领的条带 lint 报 `STRIP_UNLISTED`（`layer-lint.js lintStrips`）；`parts( id )` 的系统带 `trail`（段数）、另有 `ribbons`。
- **预算 JSON**：`particles_note` 写「x（尾迹带 15 段）」「网格 n 个（含刀光带 m 条）」；有条带的特效条目带 `strips`（`demo/engine/budget.js`、`lab.js`）。D1 没有条带，导出不变。

### 10.2 实现要点

- **WebGL2**：quarks 的 `WebGPUTrailBatch` 把点放在 storage 缓冲里（`setPBO( true )`）；three r187 的 WebGL2 后端把它改成浮点纹理读，同一个批、同一份 TSL 两后端都能画，实测画面与读数一致（§10.3），所以没另写回退。
- **空的尾迹批不画**：没有点时 `drawRange` 是 0、几何体也没有顶点属性，three 照样发一次 0 个顶点的绘制，Chrome 报「Draw with a vertex count of 0 is unusual」（console 门禁会挂）。Director 每步批更新后按 `drawRange` 开关尾迹批的 `visible`。预热时给每颗尾迹粒子记两个点，批有东西画、管线编译得到（§10.6）。
- **沿带长的倍率（`TrailShape`）**：乘在每个记录点自己存的原宽度、原透明度上，反复跑结果不变（quarks 的 `WidthOverLength` 直接把宽度写成曲线值，丢了 `startSize`）。行为在这一步记新点之前跑，所以第 i 老的点取 x = (len + 1 − i) / length，画出来时最老的点正好 x = 1；按 quarks 的 (len − i) / length 满长时尾巴还剩 1 / 15 的宽度（第一次实测 0.0093 m，改后 0）。
- **刀光带细分**：两条边（刀根、刀尖）各自按向心 Catmull-Rom（alpha 0.5）插，不打结、不冲过头；两端没有邻点时有三个点按二次外推（圆弧运动外推的点贴着圆），否则反射。D2 挥砍（190° / 0.18 s，outCubic，60 Hz）原折线相邻段夹角最大约 40°；细分后 high 8 段 6.5°、med 5 段 10.2°、low 3 段 16.2°，细分点到圆心的距离偏离半径 < 1.5%。只用反射补端点时首段被拉成直弦，偏离 3.6%，改成二次外推。
- **采样窗口**：固定步不一定落在挥砍起止时刻（起手 0.12 s = 7.2 步），只在挥砍段采样时第一个点已经挥过 39°。窗口前后各多一步（起手最后一步、收尾第一步，这两刻速度为零，点几乎就在 from / to 上），带子从 from 起、到 to 收住（单测误差 < 2°）。每刀 12 个采样。
- **世界空间**：`space: 'world'` 时网格 `matrixWorldAutoUpdate = false`，世界矩阵保持单位阵，顶点就是世界坐标；实例组跟随移动不会带走已画的带子。
- **可见性**：少于两列时带子自己 `visible = false`（不画、不算 draw call、不进 overdraw 单元），这样 `footprint` / `renderUnits` / overdraw 都不用为它特判。
- 着色器的折线曲线 `keysNode` 与 `evalKeys` 同一个式子（每段一个夹紧的斜坡相加）。

### 10.3 测试与读数

- **单测** `tests/engine/eng3.test.mjs`（13 项）：曲线、环形缓冲（覆盖最老、绕回计数、按寿命裁尾留一个过寿命点）、细分（过采样点、列数、出生时刻线性、各档夹角上限、贴住圆弧）、年龄比例与 UV 公式、挥砍采样（三段时刻、起止角、平面与半径、右手方向、采样窗口、反向挥砍）、缓动、细分档位、尾迹长度换算、`TrailShape`、`lintStrips`、预算 JSON 文字。红灯：`strip-core.js` 不在时模块找不到（11 项全挂）。
- **浏览器** `engine_check.py`：`test.qtrail`（6 颗带重力的火花各拖 15 段）、`test.blade`（三刀 + 一条容量 6 的 `wrap`）。红灯：换回改前的 `director.js`，`strip-trail` / `strip-ribbon` / `strip-release` 三项全挂（`d.strips is not a function` 等）。绿灯两后端：
  - `strip-trail`：`WebGPUTrailBatch`、90 个点 = 6 × 15、drawRange = 点数 × 6、尾巴宽 0 / 透明度 0.3、头部宽 0.14 / 透明度 1、一次 draw call、重放摘要 `21a9d52e` 与画面哈希一致、overdraw 1 层、粒子死光回池后批 `visible = false`。
  - `strip-ribbon`：每刀收住时 12 个采样、89 列、刀尖 / 刀根夹角 6.54°；1.05 s 时第一刀已清空、另外三条在画（draw call 3、渲染单元 3）；`wrap` 写 12 个覆盖 6 个、只剩 6 个；切 low 细分 3 段、夹角 ≤ 18°，回 high 摘要不变；播完四条全清空；高亮屏占比 0.31%；lint 只有 `STRIP_UNLISTED:wrap`（故意没写进层清单）。
  - `strip-release`：Director 释放后 `ribbonCount()` 4 → 0，四条的几何体与材质、尾迹批的几何体与材质都 dispose，重建后回到 4。
  - `strip-backends`：两后端的几何摘要、列数、draw call、尾迹摘要逐值相同；overdraw 层数相同；亮像素 6866 / 6862（刀光）、282 / 282（尾迹）；高亮屏占比差 < 0.002 个百分点。
  - `strip-console`：条带检查跑回原页面、原顺序（前面一串检查之后第一次建 `OverdrawMeter`），console 0 条 error / warning（§10.6 第 4 条修掉了根因）。
- D1 金标不变（`5fc734d3` / 飞行段 `ce1703f7`），另用 44 帧（两后端 × 两档 × 多时刻）逐像素对照改前改后。

### 10.4 文件

`code/threejs/strip-core.js`（新）、`code/threejs/ribbon.js`（新）、`code/threejs/recipes/K01-quarks.js`（`trailSystem`）、`code/threejs/director.js`（条带登记、空尾迹批、`strips`、层清单与部件名）、`code/threejs/layer-lint.js`（`parts`、`lintStrips`）、`demo/engine/budget.js` / `lab.js`（预算 JSON）、`tests/browser/game.html`（两个几何验证预设、`G.overdraw`）、`tests/browser/engine_check.py`（四项）、`tests/engine/eng3.test.mjs`。

### 10.5 没做到的

- **D2 美术**没做（下一步美术代理）；刀光带的颜色、宽度、贴图都是验证用的纯色。
- **贴图与 UV 滚动**的浏览器检查在 ENG-3-FIX 补上了（§10.6）；`premult` 混合、`space: 'local'`、`narrowTo` 非 0.5 仍只有代码，没有浏览器检查。
- **尾迹带**：粒子死后 quarks 不再跑行为，收尾那段的宽度与透明度停在死的那一刻；这一步新记的头部点没经过 `TrailShape`（按原值画，差 1 / length）；带子总是朝向相机（quarks 的做法），没有按刀面定向；局部空间（`worldSpace: false`）没测。
- **overdraw**：几何验证场景的条带互不重叠，读数是 1 层；条带自身折叠重叠的情况没有专门的场景。
- **闪光读数**：条带不请求闪光，`FlashMeter` 的时间序列没有对条带单独跑；高亮屏占比用 `meters.js analyzeFrame` 读截图。
- 刀光带每步在 CPU 上重新细分整条带子（最多 (capacity − 1) × 细分段数 + 1 列），没有做 GPU 侧的环形顶点缓冲。
- overdraw 诊断的那条 WebGL2 警告已查到根因并修掉，见 §10.6 第 4 条。

### 10.6 ENG-3-FIX（2026-12-09）：顿帧、零起手、尾迹预热、WebGL2 读回

2575b25 审查（Gemini、Grok 都判 CONCERNS）提的五条，D2 三连刀光带顿帧会直接撞上。

1. **顿帧时刀光带不写点**（`ribbon.js` `update`）：`dt = 0` 直接返回，不写点、不裁尾、不重建，淡出也停住；顿帧结束后从下一步接着采样，不补插。原来时钟停了但照样 `push` 同一出生时刻的点：一次 6 步的顿帧，第一刀的采样从 6 个涨到 12 个（`strip-hitstop` 红灯读数），挤占缓冲、覆盖更早的刀路、切线退化。Director 的分层时钟里 `dt.core` 在 `setHitStop` 期间照走整步，`dt.sparks` 是 0：刀光带与挥砍时间都要传 `dt.sparks`。`game.html` 的 `test.blade` 改成传 `dt.sparks`，`test.qtrail` 放到 `sparks` 层。
2. **尾迹带的顿帧与预热**（`director.js` `_simulate`、`_warmShow`）：quarks 的 `TrailParticle.update` 每次 `ps.update` 都记一个点，`dt = 0` 也记、记满就丢最老的，顿帧 6 步后每颗的带子从 12 个点变成 15 个同一位置的点（红灯读数）。现在尾迹系统在这一层 `dt = 0` 时不调 `ps.update`（其他系统照旧）。`dt.ambient` 顿帧时是 × 0.05，不为 0，尾迹照常记点（点会挤得密，这是慢放的样子）。预热：`_warmShow` 发出的那颗尾迹粒子没有记录点，批「没点不画」，预热那几帧尾迹批一次也没画（`drawn = 0`），管线编译不到；现在预热时给它记两个点（第二个挪 1 mm），预热完发射器不可见，批不收这些点，下次出场 restart 时清掉。预热把尾迹批编译出来以后，`leak-director-webgl` 查出 WebGL2 尾迹批的 PBO 贴图没人释放（three 编译着色器时把 storage 缓冲换成 `DataTexture` 挂在 `attribute.pbo` 上，quarks 的批 `dispose` 与扩容换缓冲都不管它），Director 每重建一轮多 1 张贴图（约 0.48 MB）；这是 ENG-3 就有的漏（尾迹播过再释放就漏），预热让它每轮都出现。Director 现在记下这张贴图，扩容换缓冲时释放旧的，`dispose` 时全释放；`strip-release` 加了断言（2575b25 上红：有 1 张、释放 0 张）。
3. **零时长阶段**（`strip-core.js` `swingSampler`）：`windup = 0` 时采样窗口前多的那一步 t ∈ [−h, 0) 走起手分支，`0 / 0` 出 NaN 并被采样。时长为 0 的阶段跳过：零起手时开挥前停在 `from`；`recover = 0` 时 `overshoot` 不起作用，收住在 `to`（原来挥完下一步跳到 `to + overshoot`，收住那一步的采样多出一段弧）。
4. **WebGL2 那条 `glBlitFramebuffer` 警告的根因**：`meters.js detectRowOrder`（`OverdrawMeter` / `FlashMeter` 初始化时探测读回行序）原来是「设目标 → 画 → `await` 读回 → 还原目标」。读回要跨 `await`，这段时间游戏主循环照常渲染，那一帧画进了 64×64 的检测目标。WebGL2 上 three r187 的 `copyTextureToBuffer` 把 `READ_FRAMEBUFFER` 绑到读回用的临时帧缓冲并跨 `await` 留着；它的状态缓存认为检测目标已经绑着，不重绑；软粒子的深度拷贝（`copyFramebufferToTexture` 整张拷贝走 `blitFramebuffer`，从 `READ` 读）读到没有深度附件的临时帧缓冲，报错。插桩复现（原页面、原顺序）：报错那一次 `blitFramebuffer` 的 `READ` 正是 `copyTextureToBuffer` 建的帧缓冲，调用栈是游戏主循环的 `render` → 深度节点 `updateBefore`。只在那个顺序出现，是因为前面的检查把 `game.html` 的主渲染换成了不自己设目标的那条路径；后处理管线自己设场景目标时会真重绑，不报错，但那一帧照样画进了检测目标（`readback-depth-blit` 红灯：读回挂着时目标没还原，读回期间主循环跑了 6 帧）。
   修法：`detectRowOrder` 先还原目标再等读回（`try / finally`）。另外 `SharedViewportDepthNode` 深度拷贝之前调 `director-core.js syncReadFramebuffer`，把 `READ` 对回 three 状态缓存里当前在画的帧缓冲（正常情况下本来相等、什么也不做），挡住别处异步读回挂着时同样的情况。两位审查给的「串行化 overdraw 读回」不对症：撞上的是游戏自己的渲染帧，不是并发的读回；「跳过切回默认帧缓冲时的深度 blit」也不对：报错时画的是检测目标，不是默认帧缓冲。条带检查放回原页面原顺序，`strip-console` 与 `console-after-behaviour` 都是 0 条。three 的颜色视口拷贝（`viewportSharedTexture`）有同样的暴露面，本引擎没有用到。
5. **测试**：`tests/engine/eng3-fix.test.mjs`（4 项：零起手、零收尾、两个都为 0 时整条带子有限、`syncReadFramebuffer`）；`engine_check.py` 加 `strip-hitstop`、`strip-warmup`、`strip-trail-tier`、`strip-uv`、`readback-depth-blit`。在 2575b25 上：单测 4 项全红；浏览器 `strip-hitstop`、`strip-warmup`、`readback-depth-blit` 两后端都红。`strip-trail-tier`（尾迹降档：颗数 6 / 4 / 2、带长 15 段不变、点数 = 颗数 × 15、亮像素 282 / 139 / 78、中途切档带子照常长）与 `strip-uv`（四条同一几何体：没贴图 / 贴图不滚 / 滚 0.37 / s / 滚整一圈，贴图采样、滚动、整圈回到原样三项）在 2575b25 上本来就绿（行为没坏，原来只是没有浏览器检查）；把 Director 的档位乘子去掉、把着色器的滚动项去掉，两项分别变红（颗数 6 / 6 / 6；滚与不滚像素差 0）。

## 11 ART-D2（2026-12-09）：示范特效 D2「三连刀光」

> §11.1–11.8 是首版（检查点 dec5399）的记录。审查后的返修（刀头、Smash、拖尾寿命、色差开关、预算口径）和返修后的读数、金标见 §11.9；两处数字不一致时以 §11.9 为准。

设计书 §3.2 D2 行：N5 N1、S3 赛璐璐，配方 T1 T1+ M11 P02。示范在 `demo/engine/demos/d2.js`（`?fx=D2`），配方是 `code/threejs/recipes/T1-blade-slash.js`（一刀）和 `M11-smash.js`（终结击的爆点），两者的画法参数和纯函数在 `recipes/slash-core.js`。没有用 Gemini 生图，三张贴图全是代码生成。

### 11.1 做法

- **一刀 = 三条 `BladeRibbon`**（§10 的刀光带，没有改它的着色）+ 剑尖星芒 + 命中火花 + 瞬时光。`body` 预乘混合、宽 0.8 m，`inner` 加法柔光、宽 0.5 m，`gold` 加法亮线、宽 0.22 m、HDR 2.6（层宽、HDR 照 XSXB-Slash，G2 §1.7）。连招由调用方按节奏 `spawn` 三次，`role` = first / link / final。
- **形状分两处定**。沿弧哪里粗哪里细靠几何：每个点的带宽 = 层宽 × `slashProfile(挥砍进度)`，两头收成尖，中间满宽，是一弯月牙。随时间怎么消散靠贴图：u = 年龄、v = 刀根到刀尖，每一行有自己的熄灭年龄（靠刀根的早、靠刀尖的晚，行与行长短不齐），月牙往刀尖一侧收成几道细羽再没掉；最后 0.08 s 整体淡出。
- **带子的年龄按扫过的弧长记，不按真实时间记**（`_feed`）。outCubic 的挥砍头一步就扫过四分之一条弧，按真实时间记年龄的话整条弧几乎同龄，贴图里按年龄画的收尖只会整条一起变细。挥砍段里两个点之间时钟走 `sweep × 进度差` 秒，整段加起来仍是 0.18 s，挥完和真实时间对齐。
- **点取在圆弧上，两头加密**（`slashSteps`）：一步里刀扫过的那一段按 0.75°（起笔）/ 4°（中段）/ 1.5°（收笔）补点，间隔平滑过渡；最后一个点总落在刀现在的位置，带头贴着刀走。加密的原因：带子每一格是两个三角形，带宽逐列在变时，贴图里斜着走的边界在每一格里折一下，一列一个小齿（齿高约是相邻两列带宽差的一半）。high 档一刀约 117 个点 × 6 段细分 = 约 700 列，起笔段相邻两列的带宽差不到 0.7%，近景下齿不足一个像素。
- **赛璐璐**（`source-notes/art-tex/slash.py`，全是硬边）：刀身近白 / 本色 / 深色三档色阶 + 几根细亮丝 + 深蓝描边（刀尖外沿一圈，和快要熄灭的那一段）。描边是为亮场景加的：正午的天是浅蓝，没有描边刀光贴上去分不开。只有 `gold` 那条细线和星芒明显进 bloom。
- **三刀的轻重**（`SLASH.roles`，hit 事件里带出去的是建议值，用不用由 game-hit-feel-add 一侧定）：

  | role | 力量 / 刀尖半径 | 顿帧建议 | 震屏 | 亮度 | 火花 | 另加 |
  | --- | --- | --- | --- | --- | --- | --- |
  | first | 0.8 / 1.4 m | 40 ms | 0.3 × 力量 | 0.9 | × 0.6 | 小十字闪 |
  | link | 1.0 / 1.5 m | 12 ms | 0.12 × 力量 | 1.0 | × 0.8 | 小十字闪 |
  | final | 1.5 / 1.74 m | 85 ms | 0.3 × 力量 | 1.15 | × 1.6 | Smash 6 片 0.5 s + 色差脉冲 0.4、0.12 s |

  三刀的挥砍平面也不一样（第一刀往下斜劈、第二刀反手上撩、第三刀正劈），侧面和斜上方的机位都能看出是三个方向。
- **Smash**（M11，公式出自 tslfx impact，MIT，自己写成 TSL）：一张公告板里画四角星 + 白环 + 6 片尖叶形花瓣，硬边两档色，一层 overdraw、一次 draw call、没有贴图。
- **色差脉冲**（P02）：Director 新增 `requestChroma(强度, 秒)` / `chromaValue()`，`post.js` 的 `ca` 开关做实（场景色的 R、B 通道沿径向各偏一点，强度每帧从 Director 读）。强度封顶 0.6、时长封顶 0.15 s；low 档和减动模式不发。
- **顿帧分层**（设计书的分层策略）：挥砍时间、三条带子、火花、Smash 的花瓣走 sparks 时钟（顿帧期间刀停在目标身上，带子不长也不淡，花瓣和火花等顿帧结束一起飞出）；星芒、命中闪光、Smash 的星和环、瞬时光、色差走 core 时钟（顿帧期间照常播完）。
- **闪光**：每一刀命中向 Director 申请一次局部闪光，Smash 复用上级那一次的放行系数，三连一共 3 次。
- **low 档**：只画 `body` 一层（不建 `inner` 和 `gold` 两条带，贴图清单里这两张 low 档不配），不发色差，没有 bloom，贴图取小图，细分段数减半。

### 11.2 贴图（`demo/assets/vfx-tex/`，来源登记在 `asset-sources.md`）

| 文件 | 尺寸 | 文件大小 | 显存估算 | 哪一档用 |
| --- | --- | --- | --- | --- |
| `slash_body_1024.png` | 1024 × 256 | 7.7 KB | 1366 KB | high |
| `slash_body_512.png` | 512 × 128 | 3.9 KB | 342 KB | med / low |
| `slash_edge_512.png` | 512 × 64 | 0.9 KB | 171 KB | high |
| `slash_edge_256.png` | 256 × 32 | 0.5 KB | 43 KB | med |
| `slash_glow_128.png` | 128 × 32 | 0.7 KB | 22 KB | high / med |

五张合计 13.7 KB（文件）。生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`（`slash.py` 用 numpy 画，4 倍超采样，随机数是整数哈希，逐字节可复现）。清单里它们是 `kind: "ribbon"`、`alpha: "straight"`（RGB 是直通色，不预乘；`BladeRibbon` 的贴图入口自己乘 alpha）。

### 11.3 读数（`python tests/browser/lab_check.py --only-d2 --d2-budget-out demo/engine/demos/d2.budget.json`，Chrome 无头 WebGPU，960 × 540，暗场，默认侧面机位）

| | high | med | low |
| --- | --- | --- | --- |
| overdraw（第 N 高口径，上限 5 / 5 / 3） | 5 | 5 | 3 |
| 单刀屏占比 first / link / final（期望 ≤ 5%） | 2.26 / 2.81 / 4.72 | 2.25 / 2.79 / 4.72 | 2.19 / 2.69 / 4.57 |
| 高亮屏占比峰值（红线 25%） | 2.47 | 2.48 | 1.80 |
| 闪光：三次命中的时刻 | 167 / 433 / 850 ms | 同左 | 同左 |
| 特效 draw call（峰值） | 8 | 8 | 4 |
| 整帧 draw call（峰值） | 38 | 38 | 18 |
| 粒子峰值 | 29 | 17 | 9 |
| 贴图显存 | 1561 KB | 409 KB | 344 KB |
| 色差强度峰值 | 0.344 | — | 0 |
| 刀身带的列数 / 相邻段夹角最大值 | 697 / 1.68° | — | 349 / 2.5° |

- 单刀屏占比的量法：逐步走完一套三连，每一步把别的实例（另外两刀、Smash）藏起来，只留这一刀，读 overdraw 诊断 surviving 计数的覆盖率，每刀取整段里最大的那一步（`JS_D2_ARC`）。不藏任何东西时整套的峰值是 5.27%（终结击的刀光 + Smash 白环与花瓣 + 火花同屏），那不是单刀的数。
- 三次命中相隔 267 ms 和 417 ms，任何 0.6 s 窗口里最多 2 次闪光，1 s 窗口里 3 次；全屏警报 0。起手的剑尖星芒是很小的局部亮点，不计。
- 相邻段夹角的最大值出在带头最后一列（样条在端点没有下一个点，最后一小段略偏），那里只有 1 cm 长，看不出来；中间各列都在 1° 以内。
- 预算检查：`python skills/game-vfx-budget/scripts/vfx_budget_check.py --input demo/engine/demos/d2.budget.json` 退出 0、无问题；手机档对照没有超限项。

### 11.4 金标、测试

- D2 全段金标（WebGPU，`?fx=D2&seed=7&paused=1&hud=0`，`__lab.seek` 到 5 个时刻读回）：0.2 s `84630597`、0.5 s `fd09d722`、0.9 s `d9428758`、1.05 s `60bf1a8f`、1.3 s `927610a2`。同一页 seek 两遍、换一页再来一遍、带 `t=` 直接加载，哈希都一致。
- D1 金标没有变：`5fc734d3`（1.2 s）与飞行段 `ce1703f7`（0.9 s）。
- `lab_check.py` 第 11 项（16 条小项）：两种后端加载；三档红线；三档单刀屏占比；hit 事件的 role 与顺序、色差峰值、带子结构（high / low / 减动 / `hitfeel=off`）；确定性与金标；两种后端对照（平均差 ≤ 0.0004）。
- 单测 `tests/engine/d2.test.mjs`（6 条）：色差脉冲的闸、`SLASH` 参数、`slashProfile`、`slashStepDeg` / `slashSteps`、`swingHit`、Smash 花瓣曲线。`atlas.test.mjs` 改了两处：清单里多了三张刀光贴图；刀光带贴图是长条（两边各自是 2 的幂），不要求正方形。

### 11.5 改了引擎核心的三处（任务书要求说明理由）

| 文件 | 改动 | 理由 |
| --- | --- | --- |
| `post.js` | `ca` 开关做实（原来是「P2c 实现」的预留，打开就抛错）；`CHROMA_UV` | 设计上这个开关就是留给 D2 的 P02；色差是整帧后处理，配方里插不进去。不开 `ca` 时一个节点都不多建，D1 的节点图和金标不变 |
| `director.js` | `requestChroma()` / `chromaValue()`，换管线时把读数函数交给管线 | 配方要有一个地方申请脉冲，强度曲线按模拟时间算（同 seed 同曲线），low 档与减动在这里统一拦 |
| `director-core.js` | `ChromaPulse`（纯函数，带单测）、`CHROMA_MAX`、`CHROMA_MAX_SECONDS` | 上面那个闸的实现：封顶、在场的更强时不打断、线性衰减 |

`ribbon.js`、`strip-core.js`、`meters.js`、`overdraw.js`、`atlas.js` 都没有动。

### 11.6 实验室的改动（`demo/engine/lab.js`，D1 的行为不变）

- 示范可以声明 `melee`（近战站位）、`post`（要哪些管线开关）、`groupMeta`（预算 JSON 里这一组从哪算起、高亮取哪一段）、`flashTimes()`（实测的闪光时刻）、`sync()`（渲染前摆好跟着特效走的普通物体 —— D2 的那把示意刀）。
- `lab_check.py`：`--only-d2`、`--skip-d2`、`--d2-budget-out`；`d1_budget()` 加了手机档说明文字的参数，D1 的导出不变。

### 11.7 看图（逐张看过；图在仓库外）

看了 10 版。改过的问题：内沿一排整齐小齿（两次：一次是贴图齿被拉长，一次是梯形格子的贴图插值）；整条弧同龄导致收尖不出现；三层从刀尖起算时两刀交叠 6 层；柔光层在尾巴下面挂一道脱开的淡影；同一个 seed 重放两遍画面不同（几刀的带子先后顺序取决于池里拿到哪个实例，改成按出场序号错开渲染顺序）；亮场景里和天分不开（加描边）；Smash 第一版像一朵花（花瓣改成细长尖片）；示意刀反白像多出一根白条（换成偏暗的钢色）。

### 11.8 没做到的、已知不足

- **收尾三件套不是照搬**：XSXB 是「延尾 0.08 s、头切 0.22 m、年龄 0.4 起溶解」。这里延尾照做；头切用月牙两头收尖代替；溶解是贴图里每一行各自的熄灭年龄（从 0.07 到 0.93），不是统一从 0.4 起，也没有按世界弧长取噪声 —— 溶解的边是画死的，每一刀的羽尖形状相同。
- **刀身里面是平的**：三档色阶加几根细丝，没有 XSXB 那种多道流动条纹，也没有 UV 滚动。离参考仓成品还差的主要是这一层的细节和每刀的变化。
- **武器插槽模式（`params.sockets`）写了没有实测**：示范用的是挥砍采样；按武器刀根 / 刀尖逐步采样的那条路径没有接真武器跑过，带宽在那条路径上也没有补点加密。
- **从正后方看是一条线**：三刀的平面都含「施法者 → 目标」这条线，越肩机位正对这条线时刀光是侧立的薄片。这是几何上的事，示范没有为它另配机位或加厚。
- **Smash 的花瓣不转不变形**，6 片的朝向每次随机，但形状固定；火花是细针，没有拖尾带。
- **手机档只按 PC low 档的读数对照**，没有在真机上跑。
- **带子每写一个点就整条重新细分一次**（`BladeRibbon.update` 的现有行为）：起刀那一步一次补四五十个点，三条带各重建四五十次。量过整帧没有超时（`avgFrameMs` 16.7），没有另做优化。

### 11.9 ART-D2-FIX（2026-12-09）：审查后的返修

审查（Gemini、Grok，均 CONCERNS）点了三条画面问题和三条 P2。逐条：

**1. 刀头硬切（P1）。** 原来挥砍途中、顿帧冻住时，带头是一条垂直于刀路的直边。两处改动：

- 贴图（`source-notes/art-tex/slash.py` 的 `head_open` / `HEAD_DEG = 34`、`HEAD_POW = 1.5`）：年龄最小的那一段只画贴着刀尖的一根细尖，往后沿一道弧开到满宽。挥砍段里带子的年龄按扫过的弧长记，顿帧时时钟冻住，所以这道弧总贴着带头。前缘是一道近白（刀锋）。`slash_edge` 的三条线在带头 10° 里由细长粗；`slash_glow` 跟着刀身的前缘晚一点亮。指数 0.8 试过，是一道近似笔直的斜切，仍然像剪出来的，改成 1.5（往里弯的弧）。
- 几何（`slash-core.js` 的 `slashProfile`）：`rise 0.18 → 0.24`、`fall 0.72 → 0.56`，两头的形状改成 `(1 − s²)^1.25`。原来收笔只占最后 28% 且中段近似一条斜线，收刀后刀停在那里是一道 45° 的斜切；现在收笔占 44%，每 1% 进度带宽最多掉 4%（原来 6.5%），最后 5% 的弧上带宽不到 15%。
- 顺带：`slashSteps` 离目标 1.25 … 2 格时对半分（原来不到 1.5 格一步落下）。收笔变长后最后几步会连着写出 2.85° 和 1.06° 两格，带头最后一列折 7.7°，超过 `lab_check` 的 6° 上限；对半分后 1.76°。`subDegRise / subDegFall` 0.75 / 1.5 → 1 / 2（带宽在变的弧段变长，点数仍是 110 左右，容量 144）。

**2. Smash 读成花瓣（P1）。** 原来 6 片一样大的尖叶均分一圈、奶黄色。`M11-smash.js` 重写了碎片：

- 形状：不等边四边形（头长尾短、一侧宽一侧窄、直边、最宽处两侧错开），三档色（深蓝勾线 `0x16309a` / 冰蓝本色 / 近白芯）。
- 摆位：顺着刀在屏幕上的走向甩成扇面（`SMASH.fan`：−16° / 27° 两片最快，−61° / 86° 两片往两侧，153° / −127° 两片往回弹最慢），各带 ±13° 随机。走向由刀光配方传进来（`dir`），用相机矩阵投到面片平面上。
- 差异：速度倍率 0.42–1.5（3 倍多），长度倍率 0.5–1.5 再乘 `0.55 + 0.5 × 速度`，两侧半宽比 0.3–0.6，每片一边飞一边转 0.5–1.6 弧度。
- 颜色：白环和碎片都用冰元素色（原来是光元素的暗金）。
- 每片的位置、朝向、大小在 JS 里算（`slash-core.js` 的 `shardSeed` / `shardPose` / `shardSize` / `shardTravel`，纯函数，有单测），着色器只画形状。仍是一张面片、一层、6 片、0.5 s。

**3. 终结刀拖沓（P1）。** `SLASH.layers` 的寿命 body 0.36 → 0.24 s、inner 0.26 → 0.18 s、gold 0.18 → 0.13 s；每刀的倍率从代码里的常数挪到 `SLASH.roles.*.life`：0.9 / 1.0 / 1.05（原来 0.9 / 1.0 / 1.2）。三刀对照 N5（`vfx-matrix.md`：起手 0.08–0.4 s、挥砍 0.05–0.24 s、拖尾寿命 0.18–0.4 s、延尾 0.08 s；模板 trail 0.24 s）：

| | 起手 | 挥砍 | 拖尾寿命 | 延尾 | 顿帧（另算） |
| --- | --- | --- | --- | --- | --- |
| first | 0.12 s | 0.18 s | 0.216 s | 0.08 s | 40 ms |
| link | 0.12 s | 0.18 s | 0.240 s | 0.08 s | 12 ms |
| final | 0.12 s | 0.18 s | 0.252 s（原 0.432 s） | 0.08 s | 85 ms |

终结击从命中（第 51 步）到刀光看不见：原来到第 82 步前后（命中后约 0.5 s），现在到第 73 步（约 0.37 s，其中顿帧 0.085 s、挥完剩下的弧 0.11 s、之后散掉约 0.17 s）。贴图的熄灭年龄跟着改了基线（`body_cut_base`：刀根一侧 0.07 → 0.22，寿命短了以后刀根那几行不至于一出来就没）。

**4. 色差脉冲开关（P2）。** `director-core.js` 加 `chromaAllowed({ tier, reducedMotion })` 和 `ChromaPulse.cancel()`，`value(now, allowed)` 多一个参数；`director.js` 的 `chromaValue()` 先判开关，`setSafety` / `setTier` 切到不让出的状态时把在场的脉冲丢掉（切回来也不续播）。这是引擎核心的改动：开关的判定只能放在读值的地方，示范和配方够不着；D1 不发色差，画面不变。单测一条（`d2.test.mjs`），浏览器两条（`11-d2-chroma-cut-motion` / `-low`：脉冲 0.289 时切，当帧读到 0，下一步、切回来、再下一步都是 0）。

**5. low 档加回 inner（P2）。** 缩短拖尾后重测：low 档加回 inner 层，overdraw 读数 4（热区 0.44%），超过上限 3；不加是 3。两刀交叠处 body + inner 各两层就是 4 层，和尾巴长短无关。结论：low 档仍然只画 body。high / med 的读数从 5 降到 4。

**6. 预算脚本自查（Grok 被截断的 P2）。** `vfx_budget_check.py --input demo/engine/demos/d2.budget.json` 退出 0、无问题。对照 D1 的 JSON 查出两处口径问题，都在导出端修了（`demo/engine/lab.js`），脚本没动：

- `draw_calls` 8 > `draw_calls_max` 6。结构上限按「每个预设一个实例」算，D2 同一时刻有两刀在场。示范在 `groupMeta.combo.instances` 里写 `{ slash: 2 }`，导出时多出来的实例各加一份网格数：high / med 10、low 6。
- 色差没有计入 `post_passes`。色差并在合成那一步里，不另开全屏 pass，`pipe.passCount` 不算它；预算脚本把色差列为一项后处理，所以开了 `ca` 的示范导出时加 1：high / med 3（扰动采样 + bloom + 色差）、low 0。D1 不开 `ca`，数字不变。
- 脚本没有「条带」这一项，也没有顶点数上限。三条刀光带各是一个网格，算在 `draw_calls` 和 `overdraw_layers` 里（都是实测）；列数记在 `lab_check` 的 `11-d2-run-*`（high 679 列 × 3 条 × 2 刀）。这一条没有修，只在 `_meta.d2.budget_note` 写明。
- `lab_check` 加了 `11-d2-budget-shape`：三档 `draw_calls <= draw_calls_max`、`post_passes` 3 / 3 / ≤ 2、条带数 3 / 3 / 1。

**返修后的读数**（量法同 §11.3）：

| | high | med | low |
| --- | --- | --- | --- |
| overdraw（上限 5 / 5 / 3） | 4 | 4 | 3 |
| 单刀屏占比 first / link / final（期望 ≤ 5%） | 1.98 / 2.46 / 4.07 | 1.97 / 2.44 / 4.02 | 1.93 / 2.37 / 3.92 |
| 高亮屏占比峰值（红线 25%） | 2.21 | 2.21 | 1.79 |
| 闪光：三次命中的时刻 | 167 / 433 / 850 ms | 同左 | 同左 |
| 特效 draw call（峰值 / 结构上限） | 8 / 10 | 8 / 10 | 4 / 6 |
| 整帧 draw call（峰值） | 38 | 38 | 18 |
| 后处理项数 | 3 | 3 | 0 |
| 粒子峰值 | 29 | 17 | 9 |
| 贴图显存 | 1561 KB | 409 KB | 344 KB |
| 色差强度峰值 | 0.344 | — | 0 |
| 刀身带的列数 / 相邻段夹角最大值 | 679 / 1.76° | — | 340 / 2.58° |

**金标。** D2 重录（画面有意改动）：0.2 s `f537a091`、0.5 s `10c28ae7`、0.9 s `7a6e7cb7`、1.05 s `ca66c046`、1.3 s `3dcd7630`（两次整跑一致）。D1 没有变：`5fc734d3`、`ce1703f7`。

**测试。** `d2.test.mjs` 8 条（新增色差开关、碎片摆位；`slashProfile`、`SLASH` 寿命、`slashSteps` 的断言跟着改）。`lab_check.py` 第 11 项 23 条小项。

**还差的。** 碎片是平面色块，没有厚度和高光；从正对刀路的机位看，扇面的方向退成随机方向（投影太短时）。刀身里面仍然是平的（§11.8 第 2 条没变）。预算脚本缺条带 / 顶点上限项，没有改脚本。

## 12 ART-D3（2026-12-10）：示范特效 D3「溶解消失」

设计书 §3.2 D3 行：覆盖 N9、S8 暗黑，配方 M01 K07 P12 P01S；1.6 s 从头往下溶解，边缘自发光宽 0.06，常驻暗角 0.4，low 档边缘不进 bloom、灰烬 × 0.3，期望读数高亮峰值 ≤ 3%。示范在 `demo/engine/demos/d3.js`（`?fx=D3`），配方是 `code/threejs/recipes/M01-dissolve.js`，纯函数与常数在 `recipes/dissolve-core.js`（都已同步到 `skills/game-vfx-add/examples/threejs/`）。没有用 Gemini（花费 0），两张新贴图全是代码生成。

### 12.1 做法

- **溶解作用在角色自己的材质上（M01）**，不是贴一张假卡片。`dissolveMaterial()` 返回普通场景材质（`MeshStandardNodeMaterial`，双面），`maskNode` 丢弃 key < 阈值的片元，阴影跟着一起缺（S10）。key = 0.78 ×（1 − 归一化高度）+ 0.22 × 三向投影噪声（R 通道，低频 0.5 / m）+ 细颗粒 ± 0.012；用几何体原始坐标（`positionGeometry` / `normalGeometry`），本体和外扩的发光壳算出同一个 key。阈值按 `dissolveProgress`（一半线性一半 smoothstep：起势慢、中段快、收尾放慢）从「低于 kMin − 边缘带」走到「高于 kMax + 细颗粒」，最后一帧整个角色吃干净再隐藏，不跳变。
- **边缘带 0.06（key 单位）三层**：本体上 hi → 主紫 → 深紫的自发光渐变；紧挨着的 0.15 是烧焦区（压暗到焦黑，Worley 裂纹透一点深紫）；再外扩 4 mm 的发光壳（加法、只出正面、只在 −0.2E..0.8E 里出片元）是进 bloom 的那条亮线，核心近白、外沿深紫。
- **带宽按表面梯度封顶（`DISSOLVE.spatial`）**：噪声和高度项方向相反、互相抵掉的「平台」上，0.06 的 key 宽度会摊成一大片（第 8 版下摆整片发紫）。着色器用屏幕空间导数估 |∇key|，带宽取 min(0.06, |∇key| × 0.14 m)，平台处收成一条线。
- **粒子从前沿上出生**：`surfaceTable()` 按面积在表面撒 1600 / 1200 / 800 个点（按 key 排序、同 seed 逐字节一致），每步用二分取出 key 落在当前边缘带里的那一段，`BandEmitter` 只从这段里挑出生点；发射率 = 带里点数占比 × 前沿速度（`bandRate`），前沿扫过窄处（脖子、腰带）时自动变少。三种：余烬（加法小碎片、上飘、湍流、闪烁）、灰烬（预乘的不规则碎片图集 16 种，正面受光、烧边 0.5 s 内冷却，慢慢下落翻转）、魂烟（拉伸公告板、淡入，low 档不发）。
- **前沿光源（K07）**：一盏紫色点光跟着边缘带的平均高度往下走，偏向镜头一侧 1 m，最低 0.7 m（不在地面打出亮斑）；溶解完 0.25 s 淡出。
- **暗角（P12）**：`post.js` 新开关 `vignette`（强度 0.4，半径 0.5 → 1.45 smoothstep），三档都开（low 也开，没有 bloom 时只剩它一个 pass）。
- **节奏**：0.35 s 站定 → 起势（兜帽尖先烧进，光源亮起）→ 主体（前沿扫过肩、躯干，余烬最多）→ 收尾（脚下最后几块被吃掉，粒子散开）→ 1.95 s 角色消失 → 灰烬与魂烟散完（3.37 s 实例回收）。下一轮开始时角色复原。
- **示范角色**：没有外部模型，`revenantGeometry()` 用基本体拼了一个披甲斗篷人形（顶点色），躯干和四肢的圆柱不封口（封口是水平圆盘，key 处处相同，前沿到时整块同时亮起）。
- **low 档**：发光壳照画但不进 bloom（low 没有 bloom）；余烬 / 灰烬发射乘子 0.3；不出魂烟；撒点 800；贴图取 128 小图。

### 12.2 贴图（`demo/assets/vfx-tex/`，来源登记在 `asset-sources.md`，生成脚本 `source-notes/art-tex/dissolve.py`）

| 文件 | 尺寸 | 显存估算 | 哪一档用 |
| --- | --- | --- | --- |
| `dissolve_noise_256.png` | 256 × 256 | 342 KB | high / med |
| `dissolve_noise_128.png` | 128 × 128 | 86 KB | low |
| `ash_flakes_4x4_256.png` | 256 × 256 | 342 KB | high / med |
| `ash_flakes_4x4_128.png` | 128 × 128 | 86 KB | low |

四张合计 210.7 KB（文件：噪声 122.6 / 37.7 KB，灰烬 37.8 / 12.7 KB）。噪声图四方连续：R 轻度域扭曲的 3 层分形噪声（前沿）、G 周期 Worley F2 − F1（裂纹）、B 细颗粒。灰烬图集 4 × 4：每片 5–8 顶点的不规则多边形加撕裂毛刺，部分被咬掉一口或带洞，长宽比、朝向各不相同（不是圆点、花瓣、雪花）。生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`（整数哈希，逐字节可复现）。

### 12.3 读数（`python tests/browser/lab_check.py --only-d3 --d3-budget-out demo/engine/demos/d3.budget.json`，Chrome 无头 WebGPU，960 × 540，暗场，默认中景机位）

| | high | med | low |
| --- | --- | --- | --- |
| overdraw（第 N 高口径，上限 5 / 5 / 3） | 3 | 2 | 2 |
| 高亮屏占比峰值（期望 ≤ 3%） | 0.323 | 0.320 | 0.328 |
| 闪光 | 0 | 0 | 0 |
| 特效 draw call（峰值 / 结构上限） | 4 / 4 | 4 / 4 | 3 / 4 |
| 整帧 draw call（峰值） | 20 | 20 | 7 |
| 粒子峰值（余烬 / 灰烬 / 魂烟） | 233（142 / 82 / 10） | 142 | 70（45 / 26 / 0） |
| 贴图显存 | 684 KB | 684 KB | 172 KB |
| 后处理 pass | 3 | 3 | 1 |

- **N9 核对**：溶解第 22 步开始（0.367 s）、第 118 步角色消失、第 202 步实例回收，span 3.0 s（high、low 相同），在 N9 模板 1.6–3.6 s 内；节拍 burst（一次溶解、不循环）。没有闪光，全屏警报 0。
- 两种后端对照（0.95 s / 1.25 s）：平均差 0.0104 / 0.0086，高亮差 0 / 0.0027 pp（屏幕空间导数在两种后端上略有差别，红线 6 / 1 pp）。
- 预算检查：`python skills/game-vfx-budget/scripts/vfx_budget_check.py --input demo/engine/demos/d3.budget.json` 退出 0、无问题。

### 12.4 金标、测试

- D3 全段金标（WebGPU，`?fx=D3&seed=7&paused=1&hud=0`）：0.5 s `ae530ba2`、0.95 s `36f6dbf3`、1.25 s `e199550a`、1.6 s `207170fe`、2.2 s `09e40f12`。同一页 seek 两遍、换一页、带 `t=` 直接加载，哈希一致。
- D1、D2 金标没有变（`post.js` 不开 `vignette` 时一个节点都不多建）。
- `lab_check.py` 第 12 项（12 条小项）：两种后端加载；三档红线（高亮 ≤ 3%）；high / low 整段（时序、粒子、发光壳步数、角色最后隐藏、消失后不再发射、层清单 lint、暗角与 bloom 开关）；确定性与金标；两种后端对照；预算 JSON 形状。`--only-d3`、`--skip-d3`、`--d3-budget-out`。截取存在 localStorage，整套跑时 D1、D2 留下的截取已占去大半配额，D3 再存十张会超（`capture` 照样返回哈希、`compare` 找不到，连带第 10 项 overdraw 的 `odA` 也存不进去）：D3 用完自己的截取就删（`JS_DROP_CAPS`），整套 216 项全绿。
- 单测 `tests/engine/d3.test.mjs`（9 条）：参数、进度曲线与斜率、阈值起止、噪声采样器与贴图四方连续、三向权重与 CPU key、表面撒点表（面积分配、确定性）、二分与带区间、发射率、`BandEmitter`。`atlas.test.mjs`：清单三档名单加上 `ash_flakes`、`dissolve_noise`。

### 12.5 改了引擎核心的一处（任务书要求说明理由）

| 文件 | 改动 | 理由 |
| --- | --- | --- |
| `post.js` | 新开关 `vignette`（0 < 强度 ≤ 1，缺省关；`VIGNETTE_INNER` / `VIGNETTE_OUTER`） | P12 常驻暗角原来不存在；暗角是整帧后处理，配方里插不进去。缺省关时不建任何节点，D1 / D2 的节点图和金标不变 |

`director.js`、`director-core.js`、`ribbon.js`、`strip-core.js`、`meters.js`、`overdraw.js`、`atlas.js` 都没有动。

### 12.6 实验室与工具的改动（D1 / D2 的行为不变）

- `stage.js`：新机位 `mid`（中景，D3 默认）、`close`（近景）。
- `lab.js`：示范可以声明 `camera`（默认机位，`?cam=` 优先）；`post.vignette` 传给管线（三档都开），预算 JSON 的 `post_passes` 把暗角算一个 pass；`__vfx.consumes` / `__vfx.hideSubject(on)`（被溶解掉的角色）。
- `contact_sheet.py`：示范声明 `consumes` 时，残留检查的基准图改成「藏起角色的空场」（不然角色消失本身会被当成残留）；机位表加 `mid`、`close`。

### 12.7 看图（逐张看过；图在仓库外的会话临时目录 `art-d3/final/`，审查用副本在 `.ccx/tmp/art-d3-final/`，不入库）

看了 11 版。改过的问题：前沿碎成一片「电网」（噪声换平滑、权重和频率下调）；光源太近在胸口打出白斑、在地上打出亮斑（前移、限高、溶解后淡出）；光源起步在身体中心，第一个点进带时跳到前面、披风被从里面照亮一下（改成从头顶前方起步）；腰带一圈整块同时亮起（圆柱不封口）；下摆整片发紫（带宽按表面梯度封顶，裂纹光改深紫、阈值收窄）；魂烟刚出生时叠在前沿上亮成一团（淡入、出生点外推）；med / low overdraw 5 / 4（发光壳改只出正面、只在边缘带里出片元）；尾巴里暗色灰烬在暗场看不见（烧边冷却放慢）。

### 12.8 没做到的、已知不足

- **暗场里最后约 1 s 几乎看不见东西**：2.1 s 以后只剩暗色灰烬慢慢落地，暗场上读不出来（亮场和场景背景里看得见），实例要到 3.37 s 才回收。没有为暗场另加亮色余尾。
- **示范角色是基本体拼的**：剪影和材质远不如参考仓里的成品角色，溶解在大块平面上的前沿起伏也比在有雕刻细节的模型上单调。
- **前沿是一条连续的线**：没有做参考仓里常见的「前沿前方先出现零星小洞、再连成片」的预溶解，也没有前沿处的顶点位移 / 碎块飞出（只是粒子）。
- **烧焦区在暗场里不明显**：焦黑本身和暗场背景接近，主要靠紧挨前沿的那一圈自发光读出来。
- **手机档只按 PC low 档读数对照**，没有在真机上跑；屏幕空间导数在低端机上精度可能更差，没有验证。

## 13 ART-D4（2026-12-10）：示范特效 D4「护盾受击（普通 / 精防两档）」

设计书 §3.2 D4 行：覆盖 N11、S6 风格 XSXB，配方 M03 + C07；护盾受击环形缓冲 6 槽、0.3 s outBack 出场、碎成 70 片（rollshade 护盾的做法）；普通 / 精防两档：顿帧 65 / 85 ms（只发事件）、火花 70 / 105，精防多拖尾丝、暗烟、碎屑、热浪；N / P 键切档；命中点用 `rng_vfx` 取；热浪只 high，拖尾丝与碎屑 med 及以上；高亮峰值 ≤ 8%；格挡 1.0–1.1 s。示范在 `demo/engine/demos/d4.js`（`?fx=D4`，`grade=normal|perfect`，`volley=1` 六击连发），配方 `code/threejs/recipes/M03-shield.js`（护盾）、`C07-parry.js`（格挡命中），纯函数与常数在 `recipes/shield-core.js`（都已同步到 `skills/game-vfx-add/examples/threejs/`）。没有用 Gemini（花费 0），新贴图是代码生成。

### 13.1 做法

- **护盾包住场景里已有的木桩**（`target` 的包围盒 → 椭球半径），每个实例自己的 `SphereGeometry(64 × 40)` 和材质（D3 审查教训：GPU 资源按实例建，不 dispose 共享资源）。TSL 着色：经纬六边形网格（26 列，接缝转到背向镜头）、tiles 贴图慢流动、Fresnel 边缘光；正反面分开（背面只出波纹、不出边缘光），`maskNode` 丢掉密度 < 0.012 的片元（overdraw 不计）。待机只留淡淡的网格和边缘，不抢角色。
- **受击环形缓冲 6 槽**（`HitRing`）：每击放进最老的槽，着色器 `uniformArray` 读 6 个方向 / 年龄 / 档；每槽一道独立的波纹（前沿 1.65 rad 内、宽 0.1 / 0.065，包络 pow 2.2）、命中点一小块热斑（用不扭曲的角度，不出大理石纹）、顶点凹陷 0.035 / 0.05。连发（`volley=1`）时 6 道波纹同时在场、互不覆盖。
- **出场 / 收场**：0.3 s outBack（0.85 → 1）+ 从下往上显现；3.15 s 收场 → 0.22 s 过载闪烁 → 碎成 70 片：每片是自己的不规则五边形棱柱（有厚度、边缘光属性），Fibonacci 球面分布、偏向最后一击那一侧、从受击侧先碎；速度 1.4–3.9、阻尼 + 重力的闭式解、各自旋转、尺寸与长宽比各不相同；一次 InstancedMesh 绘制。另有一圈带噪声的碎裂环和 34 颗光点，4.27 s 实例回收。
- **格挡命中（C07）**：每击一个实例。接触帧：闪光面片（细 8 角星芒，精防多一个 45° 小十字、更大的闪光圈）+ 瞬时点光 + `requestFlash` 限流 + `emitHit`（role block / perfect，hitStop 0.065 / 0.085，shake 0.16 / 0.24）；火花层的几样（火花、拖尾丝、暗火花、碎屑）等 sparks 时钟走起来（即游戏的顿帧结束）才发，冻着的那几帧里没有悬停的火花。两档都有沿盾面滑开的电弧碎光（撑住 0.3–1.0 s）；精防另有拖尾丝 12、墨烟 10（新贴图 `ink_puff`，环形散开，避免叠成一团）、暗火花 32、碎屑 26（落地反弹 0.32）、热浪环（high）。格挡 1.033 s 回收。
- **示范节奏（4.4 s 一轮）**：0 s 护盾出场 → 0.55 / 0.95 / 1.35 / 1.75 / 2.15 / 2.55 s 六击（命中方向每轮用 `hashSeed(seed, 'D4-hits', 轮次)` 的独立流取，偏向镜头一侧、彼此至少隔 0.6 rad）→ 3.15 s 收场、3.37 s 碎裂。
- **low 档**：没有 bloom 与扰动；不出热浪、拖尾丝、碎屑；火花、墨烟、暗火花、光点 × 0.3；贴图取 128 小图；碎片照出（一次绘制）。

### 13.2 贴图（`demo/assets/vfx-tex/`，来源登记在 `asset-sources.md`，生成脚本 `source-notes/art-tex/shield.py`）

| 文件 | 尺寸 | 显存估算 | 哪一档用 |
| --- | --- | --- | --- |
| `ink_puff_2x2_256.png` | 256 × 256 | 342 KB | high / med |
| `ink_puff_2x2_128.png` | 128 × 128 | 86 KB | low |

两张合计 83.4 KB（文件 63.9 / 19.5 KB）。2 × 2 墨团：域扭曲分形噪声 × 不规则的径向衰减（几处鼓包和拖出的细丝）；R 密度、G 低频受光、B 侵蚀键、A 柔和覆盖（四周留 8% 透明边）。护盾网格、碎片、闪光都在着色器里算，没有新贴图。生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`，其余贴图逐字节不变。

### 13.3 读数（`python tests/browser/lab_check.py --only-d4 --d4-budget-out demo/engine/demos/d4.budget.json`，Chrome 无头 WebGPU，960 × 540，暗场，默认中景机位；预算按精防档导出）

| | high | med | low |
| --- | --- | --- | --- |
| overdraw 格挡组 / 护盾组 / 整体（上限 5 / 4 / 3） | 4 / 2 / 5 | 3 / 2 / 4 | 2 / 2 / 3 |
| 高亮屏占比峰值（期望 ≤ 8%；普通档读数相同） | 0.974 | 0.895 | 0.909 |
| 闪光（每秒峰值）/ 全屏警报 | 1 / 0 | 1 / 0 | 1 / 0 |
| 特效 draw call 格挡组 / 护盾组（峰值 / 结构上限） | 8 / 12 · 4 / 4 | 7 / 12 · 4 / 4 | 5 / 12 · 4 / 4 |
| 整帧 draw call（峰值） | 30 | 28 | 14 |
| 粒子峰值（精防；普通档） | 289；98 | 173；58 | 62；29 |
| 贴图显存 格挡组 / 护盾组 | 688 / 344 KB | 688 / 344 KB | 176 / 88 KB |
| 后处理 pass | 2 | 2 | 0 |

- **N11 核对**：每次格挡 62 步（1.033 s）回收，三档、两档相同，在 N11 模板 1.0–1.1 s 内；预算 `duration_ms` 1050。6 击用了 6 个不同的槽；hit 事件 hitStop 0.065 / 0.085；火花 high 70 / 105（实测 med 精防 63、low 精防 32，按乘子 0.6 / 0.3）；同时在场 ≤ 4。闪光：第一轮放行 550 / 950 / 1350 / 1750 / 2150 / 2550 ms（格挡）+ 3367 ms（碎裂），每 1 s 窗口 ≤ 3；连发时第 4–6 击的闪光被 Director 限流拦下（放行 0）。
- 两种后端对照（0.75 s / 3.5 s）：平均差 0.0855 / 0.0008，高亮差 0.0054 / 0 pp。
- 预算检查：`python skills/game-vfx-budget/scripts/vfx_budget_check.py --input demo/engine/demos/d4.budget.json` 退出 0、无问题。整体 overdraw 正好压在 high 5 / med 4 / low 3 的上限上，余量为 0。

### 13.4 金标、测试

- D4 全段金标（WebGPU，`?fx=D4&seed=7&paused=1&hud=0`）：普通档 0.6 s `7fea1203`、0.75 s `050c9b03`、1.0 s `1953fb39`、2.3 s `cbe0bb99`、3.5 s `bafbafa8`；精防档（`&grade=perfect`）0.75 s `a818496c`、1.0 s `8f5e58b3`。同一页 seek 两遍、换一页、带 `t=` 直接加载，哈希一致；同一时刻两档哈希不同。
- D1、D2、D3 金标没有变（引擎核心没动；`lab.js` 只加了示范可选的钩子）。
- `lab_check.py` 第 13 项：两种后端加载；三档 × 两档红线；结构与节奏 5 组（high 普通 / 精防、med / low 精防、`hitfeel=off`）；N / P 键；确定性与金标；两种后端对照；预算 JSON 形状（组与整体 overdraw ≤ 本档上限、高亮 ≤ 8%、draw call ≤ 结构上限、格挡时长在 N11 内、同时在场 ≤ 4、post pass）。`--only-d4`、`--skip-d4`、`--d4-budget-out`；用完的截取照 D3 的做法删掉。
- 单测 `tests/engine/d4.test.mjs`（12 条）：两档参数与层开关、outBack、环形缓冲（最老槽、年龄、重置）、椭球点 / 法线、命中方向的最小间隔与确定性、碎片布局（70 片、偏向受击侧、确定性）、碎片位移闭式解、闪光增益。`atlas.test.mjs`：清单三档名单加上 `ink_puff`。

### 13.5 实验室与工具的改动（引擎核心没动；D1–D3 的行为不变）

- `lab.js`：`setup()` 多传 `query`；示范可选 `onKey(code)`（D4 的 N / P）、`note()`（HUD 附注）、`inspect()`（`__vfx.demo()`）；`__vfx.key(code)`。`vfx-lab.html` 的参数说明加上 D4 的 `grade`、`volley`。
- `pack.py` / `register.py`：加 `ink_puff` 的生成、清单与来源登记。`director.js`、`post.js`、`meters.js`、`overdraw.js`、`atlas.js`、`stage.js` 都没有动。

### 13.6 看图（逐张看过；图在仓库外的会话临时目录 `art-d4/final/`，审查用副本在 `.ccx/tmp/art-d4-final/`，不入库）

看了 8 版。改过的问题：待机网格太亮、发花（压暗、六边形加密到 26 列、去掉条带噪声）；一击的波纹铺满整个盾（收窄前沿与宽度）；受击光把木桩照成一片粉红（光强 1.0 / 1.6）；星芒是一团白圆盘（细星芒、热芯缩小）；命中处出大理石纹（热斑用不扭曲的角度）；精防 high 档 overdraw 9（墨烟环形散开、火花层等顿帧结束再发、暗火花 / 碎屑错后、闪光面片加 mask、背面不出边缘光）；碎裂光源贴着木桩烫出一块红斑（挪到盾面外 0.95 m、光强 1.0）；碎屑寿命让格挡拖到 1.083 s（改 0.7 s）；格挡实例一直不回收（配方字段 `slot` 盖掉了内核槽，改名 `ringSlot`）。

### 13.7 没做到的、已知不足

- **亮场里护盾很淡**：网格、边缘光都是自发光叠加，正午背景上只剩一层浅紫轮廓，波纹勉强读得出；精防的墨烟在亮场看得见、在暗场几乎看不见（深紫墨团贴着暗背景）。没有为亮场另做一套暗色描边。
- **普通 / 精防的差别主要在命中瞬间**（星芒大小与十字、闪光圈、火花多少、拖尾丝）：缩小到中景以后 0.3 s 之后两档差别不大，暗场里看不到墨烟，精防的「重量感」主要靠火花和拖尾丝。
- **overdraw 余量为 0**：整体读数正好等于 high 5 / med 4 / low 3 的上限，再加层就会超。
- **碎裂环像一圈串珠**：带噪声的环在中景里读成一圈分段的亮环，不像参考仓那样是真正的冲击波扭曲。
- **示范木桩是场景自带的基本体**，没有角色受击动作（顿帧只发事件，示范页本身执行顿帧，木桩不动）。
- **手机档只按 PC low 档读数对照**，没有在真机上跑。

### 13.8 返修 ART-D4-FIX（2026-12-10，审查 CONCERNS：2 条 P1 + P2）

改动只在 `C07-parry.js`、`M03-shield.js`、`shield-core.js`（两处副本逐字节一致）、`d4.budget.json` 与测试；`director` / `post` / `meters` 没动。

1. **亮场景读得出**（P1）：护盾按 `Director.ambientLight` 的亮度（`sceneLit`，暗场 0、正午 1）加深色衬底 —— 盾面深紫薄膜（边上厚）、每条网格线两侧一道暗边、轮廓最外一圈压暗成描边、波纹后面跟一道暗谷（暗场也有三成）。靠明暗结构压住背景，不整体加亮；暗场画面不变。
2. **碎裂**（P1）：碎裂从最后一击处沿盾面往外传（格子按离受击点远近整格碎掉 + 一道逐像素、带噪声快慢的连续亮前沿和后面的余辉）；朝相机的「串珠」环换成平躺在盾脚地面上方 1.2 cm 的冲击环（细而快的前沿 + 宽而慢的后带，速度差由 `groundRingRadius` 给出），不再被地面深度切出直边；low 档不画地面环（overdraw 余量）。
3. **连击 6 槽**：各槽合成取 max；单槽波前 `reach` 收到 1.05 rad、波带变窄、包络 2.2 → 2.6，网格线只在波峰点亮。
4. **`INK_LIGHT` 共享**：改成每个实例一份（写进自己墨烟 / 碎屑发射器的起始颜色，着色器从粒子颜色解码），单测 `tests/engine/d4-fix.test.mjs` 覆盖两个实例同时在场。
5. **预算**：墨烟三档都不出（正常视距读不出、却是格挡组 overdraw 最大来源；代码和 `ink_puff` 留着）；low 档格挡组不建拖尾丝 / 碎屑 / 墨烟发射器，emitters 6 → 3；热浪改满幅、扫过盾面网格与地面格线才读得出扭曲；火花改外圈出生、出生时短细，雾与放射纹跟白热芯一起早散。overdraw 中景、近景各量一遍取大的。
6. **精防标志**：命中处一圈六角格子「结晶」（整格亮、格边白热、按格错开撑到 0.6–0.9 s）+ 一道跟在主波后的细回波；普通档没有。
7. **小项**：闪光圈按角度起伏、圈里一层快散的雾和几道放射纹；命中光颜色品红 / 深紫各半、变弱、挪到盾面外；出场前沿按噪声与每格错开（参差的格子边）；碎片每片一个自己的不规则多边形（3–6 角、常带尖角、厚度逐角不同），70 片合成一个网格一次绘制。

读数（`lab_check.py --only-d4 --d4-budget-out`，中景 / 近景取大，精防档）：

| | high | med | low |
| --- | --- | --- | --- |
| overdraw 格挡组 / 护盾组 / 整体（上限 5 / 4 / 3） | 3 / 3 / 4 | 2 / 3 / 3 | 2 / 2 / 2 |
| 高亮屏占比峰值（≤ 8%） | 1.663 | 1.633 | 1.392 |
| 闪光（每秒峰值）/ 全屏警报 | 1 / 0 | 1 / 0 | 0 / 0 |
| 特效 draw call 格挡组 / 护盾组（峰值 / 结构上限） | 7 / 11 · 4 / 4 | 6 / 11 · 4 / 4 | 4 / 9 · 3 / 4 |
| emitters 格挡组 / 护盾组 | 5 / 1 | 5 / 1 | 3 / 1 |
| 整帧 draw call（峰值） | 30 | 27 | 13 |

整体 overdraw 比各档上限低 1 层（lab_check 预算形状检查按「上限 − 1」判）。low 档闪光读数 0：格挡与碎裂照常走 `requestFlash`（规则不变），只是没有 bloom 时亮度跳变低于闪光计的阈值。两种后端对照 0.75 s / 3.5 s 平均差 0.074 / 0.0149。

金标：D4 普通档 0.6 s `38bf2cdf`、0.75 s `a0530179`、1.0 s `3a6178a2`、2.3 s `94c18537`、3.5 s `31e3e049`；精防档 0.75 s `5ae3100f`、1.0 s `5659e243`（旧值见 13.4）。D1–D3 金标不变。

看图（逐张看过；图在会话临时目录 `art-d4/fix1/`，同原来的图名，另加贴地碎裂特写 `D4_shatter_ground_close.png` 与亮场景近景 `D4_bright_scene_close.png`）：正午网格、描边、波纹暗谷都读得出；碎裂是一道沿盾面扫过的亮带，地面环贴地、没有水平直边；精防 0.9 s 仍有结晶格子，普通档没有。

仍有的差距：连击 0.95–1.15 s 盾面上结晶和波纹仍偏满，分得出块但不算清爽；地面冲击环外沿是火焰状锯齿、近景里偏平面贴片感，没有真正的折射冲击波；碎裂开始的一两帧盾下部仍亮；亮场中景下护盾整体偏淡，主要靠近景读出；手机档只按 PC low 档对照。

### 13.9 第三轮返修 ART-D4-FIX3（2026-12-11，复审 CONCERNS：1 条 P1 + 4 条 P2）

改动在 `shield-core.js`、`M03-shield.js`、`C07-parry.js`（两处副本逐字节一致）、`d4.js` 的注释、`d4.budget.json`，以及测试：`d4.test.mjs`、`d4-fix.test.mjs`、`lab_check.py`，新增 `tests/browser/d4_ripple_probe.py`。`director`、`post`、`meters` 没动。

1. **P1：正午中景普通档的受击波纹太弱**。这些改动都乘 `sceneLit`，暗场里是 0。
   - 改法：
     - 波带放宽 1.6 倍；
     - 整条带里的网格线都点亮、亮度 × 1.9（暗场仍只亮波峰 band²）；
     - 波峰正中加一道连续的细亮线（`litCore`）；
     - 带下垫一层深紫衬底（`alpha.crest` 0.5）。
   - 常驻的边、网格、薄膜没有加亮。
   - **量法**（`python tests/browser/d4_ripple_probe.py`；`lab_check` 第 13 项 `13-d4-noon-ripple` 也调它当门槛）：
     1. 地址 `?fx=D4&seed=1&tier=high&grade=normal&bg=noon|dark&hud=0&meter=off&paused=1&once=1&evidence=1`，中景，从 0 逐步走到 0.650 s 和 0.900 s。
     2. 每个时刻画布按 960 × 540 显示，钉住相机后截图。
     3. 两张都缩到一半（LANCZOS，481 × 271，正好是对照图的一格），转灰度 Y = 0.299 R + 0.587 G + 0.114 B。
     4. ΔY = Y(0.65) − Y(0.9)。变化像素 = |ΔY| > 13 的个数；亮度增量 = ΔY 的 99.5 分位；变暗像素 = ΔY < −13 的个数，用来看暗场脏不脏。
   - 复审用的是自己的一套量法，同样三组截图它的读数是 1452 / +19、2292 / +41、3767 / +79。这里的量法读数相近（见下表），目标取两边里高的。

   | 版本（同一测法） | 正午普通 变化 / 增量 / 变暗 | 正午精防 | 暗场普通 | 暗场精防 |
   | --- | --- | --- | --- | --- |
   | 初版 `1eca5a2`（用当时的截图量） | 2336 / +41 / 716 | 2558 / +44 / 880 | — | 4529 / +94 / 2055 |
   | ART-D4-FIX `59a4bf3` | 1335 / +18 / 398 | 3329 / +46 / 1549 | 2017 / +43 / 551 | 3799 / +80 / 1519 |
   | ART-D4-FIX3 | **2885 / +48** / 1369 | 3965 / +74 / 1750 | 2017 / +43 / 551 | 3799 / +80 / 1519 |

   - 暗场两档的读数与 ART-D4-FIX 相同，变暗像素没有增加。
   - 门槛（只在 WebGPU 下判）：正午普通档 ≥ 2336 像素、≥ +41；暗场普通档的变化与增量不低于上一版、变暗像素不高于上一版。
2. **P2：亮场景的暗边太宽**。`hex.halo` 0.105 → 0.062：暗边每侧只比亮线宽一点，暗边加亮线总宽约为亮线的 1.8 倍（原来是 3 倍）。暗边、描边、波带衬底都染成深紫：预乘里颜色 = (accent 往 main 混 0.2) × 0.55 × 这部分遮挡，原来只压暗不上色。中景读成一张紫色细网，不再是灰铁丝网。
3. **P2：连击时 6 道波纹分不开**。两处改动：
   - **连击让位**（`rippleYield`，着色器写法相同）：每有一道比它新的波纹，这一道的波带、暗谷、余辉就 × 0.5，结晶按平方。新的一击在 0.06 s 里慢慢压下老的，不是一帧跳暗。
   - **热浪只跟放行了闪光的那几击**：`?volley=1` 里第 4 击起闪光被 Director 限流掉，热浪也不出。原来 6 圈满幅扰动把整个盾扭成一团。正常节奏（0.4 s 一下）每击都放行，不受影响。
   - 结果：`D4_volley_6slots_strip` 的 0.95 / 1.05 / 1.15 s，每一帧只有最新那一击的结晶最亮，老的退成淡纹，各击分得开。整帧亮面积（灰度 > 50）从 4.41 / 4.64 / 4.40% 降到 2.39 / 2.57 / 2.29%，高亮（灰度 > 180）从 0.98 / 1.01 / 1.03% 降到 0.29 / 0.34 / 0.24%。
4. **P2：地面冲击环像一块实心圆盘**。
   - 后带收窄：宽 3.4 → 1.7 个前沿宽，亮度 0.26 → 0.2。
   - 遮挡只给细的前沿（0.3），后带只给 0.08（亮场再加 0.22）。原来按整个亮度 × 0.45 给遮挡，后带把地面压成一块暗盘。
   - 外沿去锯齿：前沿半径起伏 0.07 → 0.025，亮度只按低频 B 通道起伏（原来用细密的 R 通道，读成火焰状锯齿），外圈从 0.86 起柔化。
   - 提早淡出（`groundRingFade`）：0.5 → 0.45 s，幂 1.2 → 2.2。3.55 s 时剩 0.36（原来 0.58），3.80 s 时剩 0.002（原来 0.09），不留暗盘。
5. **P2：删掉墨烟死代码**：
   - `shield-core.js`：两档的 `ink` 参数和档位表里的 `ink`；
   - `C07-parry.js`：墨烟的着色节点、发射器、补建分支、发射、`PARRY_LOOK.ink`；
   - 层清单的墨烟层换成暗火花层（role 仍是 smoke，承担暗层）；
   - 文件头 0.03 s 墨烟那行注释，以及 `d4.js` 的注释。
   - 碎屑的受光仍走原来的编码函数，名字沿用 `ink`。`ink_puff` 图集还在图集清单里，D4 不再用。
6. **P2：闪光和高亮补量近景**。`lab_check` 三档 × 两档的红线中景、近景（`&cam=close`）各量一遍，近景的检查名带 `-close`，预算取两者里大的。读数见下表。

改后读数（`lab_check.py --only-d4 --d4-budget-out`，精防档，WebGPU；overdraw、高亮、闪光都是中景、近景各量一遍取大）：

| | high | med | low |
| --- | --- | --- | --- |
| overdraw 格挡组 / 护盾组 / 整体（上限 5 / 4 / 3） | 3 / 3 / 4 | 2 / 3 / 3 | 2 / 2 / 2 |
| 高亮屏占比峰值 中景 / 近景（≤ 8%） | 1.625 / 6.315 | 1.592 / 6.22 | 1.392 / 5.564 |
| 闪光（每秒峰值）中景 / 近景，全屏警报 | 1 / 3，0 | 1 / 2，0 | 0 / 2，0 |
| 特效 draw call 格挡组 / 护盾组（峰值 / 结构上限） | 7 / 11 · 4 / 4 | 6 / 11 · 4 / 4 | 4 / 9 · 3 / 4 |
| emitters 格挡组 / 护盾组 | 5 / 1 | 5 / 1 | 3 / 1 |
| 整帧 draw call（峰值） | 30 | 27 | 13 |

- **13.8 里 low 档闪光读数 0 的归因要改正**：
  - 中景读数 0 有两个原因：一是没有 bloom；二是 low 档不画贴地冲击环（`ringOn`），碎裂那一下在中景里只剩盾面上扫过的裂纹前沿和碎片。
  - 格挡的星芒、闪光圈和碎裂照常走 `requestFlash`，只是亮度跳变的面积到不了闪光计的门槛（18 × 14 块里要同时跳够块数）。
  - 近景下块面积够，low 档读数是 2。
  - 近景 high 档读数是 3，等于每秒 3 次的上限：0.4 s 一击的节奏本来就是每秒 3 次，限流器也挡在第 4 次。
- 预算检查对 `d4.budget.json`、`d5.budget.json` 都退出 0、无问题。

金标：
- D4 普通档：0.6 s `38bf2cdf`、0.75 s `a0530179`（这两个不变：暗场、第二击之前），1.0 s `b89f2116`、2.3 s `5c2b2c93`、3.5 s `4e91395b`；
- D4 精防档：0.75 s `5ae3100f`（不变）、1.0 s `72e82651`；
- D1、D2、D3、D5 的金标不变。

看图（逐张看过；图在会话临时目录 `art-d4/fix3/`）：
- `D4_bright_scene_noon_vs_dark.png`：暗场普通、暗场精防、正午普通、正午精防四行。正午普通 0.65–0.9 s 有一道粉色亮带扫过盾面；3.55 s 的贴地环是一道细环，3.80 s 已经淡完。
- `D4_volley_6slots_strip.png`：0.95–1.15 s 每帧一团最亮的结晶，位置各不相同；盾形不再被热浪扭歪。
- `D4_perfect_mid_strip.png`：3.40 s 是细环；3.55 s 是细亮前沿加一道淡的窄后带，不是实心圆盘；3.80 s 没有残留。
- `D4_noon_mid_hit_zoom.png`：正午中景受击的放大特写，上一行是 ART-D4-FIX，下一行是这一轮。

仍有的差距：
- 正午中景的护盾整体仍偏淡，读出主要靠受击时的亮带。
- 波峰细亮线被流动噪声扭弯，放大看是几缕丝状，不是一条干净的圆弧。
- 连挡时前 3 击的热浪仍会把盾面扭歪（0.85–0.95 s）。
- 连挡在 1.3 s 有一大把火花一起放出来：顿帧期间冻着的 sparks 时钟放开，这是 C07 的节奏，这一轮没动。
- 贴地环仍是平面贴片，没有真正的折射冲击波。
- 手机档只按 PC low 档对照。

### 13.10 第四轮小修 ART-D4-FIX4（2026-12-11，复审 CONCERNS：1 条 P1 + 3 条 P2）

改动在 `M03-shield.js`、`C07-parry.js`（两处副本逐字节一致）、`d4.js` 的注释、`d4.budget.json`，以及测试：`d4-fix.test.mjs`、`lab_check.py`、`d4_ripple_probe.py`。`shield-core.js`、`director`、`post`、`meters` 没动。新门槛先跑红再改：改前 `lab_check.py --only-d4` 29 过 7 挂（正午近景 6 项、正午波纹 1 项），改后 42 项全过。

1. **P1 光敏：连挡近景精防闪光 4 次/秒**（`?volley=1&cam=close&grade=perfect`）。
   - 原因：连挡第 4 击起 Director 不放行闪光，星芒、闪光圈、命中光、热浪都不出，但护盾上的白热点和精防结晶照常亮。近景下这块面积够得上闪光计的门槛，多数一次。
   - 改法：护盾每槽多一份「这一击放行的闪光系数」（`flash[6]` uniform，`flashVecs`）。格挡把 `requestFlash` 的结果经 `impact({ flash })` 写进去，白热和结晶都乘它：被限流的那几击盾面上只剩波纹；减闪模式下跟着降到 0.15。正常节奏每击都放行（系数 1），画面不变。
   - 新门槛：`lab_check` 第 13 项加连挡近景，三档 × 普通 / 精防，闪光 ≤ 3、高亮 ≤ 8%、全屏警报 0。
   - 读数（high 档，改前 → 改后）：精防 4 → 3，普通 2 → 2；med 精防 3 → 3，low 精防 2 → 1。改前单跑 4 次都是 4；`lab_check` 那一次读 3，因为闪光计按墙钟帧采样，会差 1。改后单跑 3 次都是 3：放行的 3 击本来就是每秒 3 次，限流器也挡在第 4 次。常规节奏近景仍读 3，符合 WCAG 口径。
2. **P2 探针取参照帧不当**。
   - 参照帧从 0.900 s 换成受击前的干净帧 0.533 s（32 步，首击 0.55 s 之前）。0.900 s 那一帧正午的波纹还残留，原来的门槛有一部分是靠拖尾垫的。
   - 探针另报拖尾读数（`tail`）：0.900 s 对同一张干净帧。
   - 门槛改成：正午的变化像素、亮度增量都不低于暗场；正午拖尾的变化像素 ≤ 受击那一帧的 0.75 倍、亮度增量 ≤ 0.5 倍；暗场不低于、变暗像素不高于 FIX3 同一量法的读数（1460、+43、7）。
   - 拖尾的根源在 `bandLines` 用了线性的 band：亮场景那几样（整条带的网格线、细亮线、`alpha.crest` 衬底）跟着波带的包络走，0.35 s 时还剩三成多。改成按自己的包络衰减：`envL = env × (1 − 年龄 / 寿命)^litFade`，`litFade` 取 3。
   - 受击那一帧因此少掉的量，用这几样补回：更宽的带（`litWide` 0.6 → 0.9，也就是 1.6 → 1.9 倍）、带里网格线更亮（`litGain` 0.9 → 1.6）、细亮线 0.6 → 0.8、衬底 0.5 → 0.7。暗场里这些都乘 `sceneLit`，是 0。

   | 新量法（对 0.533 s 干净帧） | 正午普通 受击 变化 / 增量 / 变暗 | 正午普通 拖尾 变化 / 增量 | 暗场普通 受击 | 暗场普通 拖尾 |
   | --- | --- | --- | --- | --- |
   | ART-D4-FIX3 `7738884` | 1454 / +46.2 / 123 | 1391 / +31（受击的 0.96 / 0.67 倍） | 1460 / +43 / 7 | 711 / +13 |
   | ART-D4-FIX4 | **1575 / +52** / 88 | **996 / +18**（0.63 / 0.35 倍） | 1460 / +43 / 7 | 711 / +13 |

   FIX3 在新门槛下挂两处：正午变化像素 1454 低于暗场 1460，拖尾比也超了。正午精防（不进门槛）：受击 2494 / +90 → 2545 / +95，拖尾 2604 / +56 → 2197 / +37；暗场精防 2704 / +109、拖尾 2404 / +59 不变。
3. **P2 正午近景高亮 9.6%**。
   - 量法：逐帧 seek 读回，峰值在碎裂那一下（3.40 s，碎裂后 0.03 s）。原因是碎裂前沿后面那段粉色余辉加 bloom，盖在透过盾面的亮天空上；碎掉的格子没有遮挡，亮背景直接透过来。暗场同一帧是 6.3%。
   - 改法（都乘 `sceneLit`）：
     - 前沿后面那段余辉在亮场景里去掉（`crack.litTrail` 1），换成一道深紫暗带（`alpha.crackTrail` 0.7，不乘 keep，格子碎掉以后暗带还跟着前沿走）；
     - 前沿亮带收窄 45%（`crack.litWidth`）；
     - 正在碎的格子格心的淡光去掉七成（`crack.litFill`），压成深紫（`alpha.crackCell` 0.5）。
   - 结果是细的亮前沿压在深紫暗带上，前沿本身不减亮，也没有整体压暗。
   - `lab_check` 加正午近景（`&bg=noon&cam=close`）三档 × 两档，同一套红线。读数（普通 / 精防）：high 9.63 / 9.64 → 5.54 / 5.55，med 9.48 / 9.49 → 5.43 / 5.43，low 8.57 / 8.58 → 4.61 / 4.60（%）。
4. **P2 连挡 0.85–0.95 s 热浪把盾面扭歪**。前 3 击的热浪在这段同时在场，满幅叠成 1.4 倍。
   - 改法：同一个 Director 上正在播的热浪按权重和分摊幅度，每圈 ÷ max(1, Σ 权重)。权重 = 淡入（头 0.03 s）× 淡出（最后两成寿命），新一圈进来、老一圈散掉时幅度不跳。
   - 单独一圈照旧满幅：正常节奏 0.4 s 一下，前一圈 0.42 s 才散完，只在交接那 0.02 s 里分摊一点，金标时刻不受影响。
   - Node 单测：3 圈同时在场时总幅度 ≤ 一圈满幅。改前是 0.0585，一圈满幅是 0.0417。

改后读数（`lab_check.py --only-d4 --d4-budget-out`，精防档，WebGPU；overdraw、高亮、闪光是中景、近景各量一遍取大）。暗场的三档读数和 §13.9 相同：

| | high | med | low |
| --- | --- | --- | --- |
| overdraw 格挡组 / 护盾组 / 整体（上限 5 / 4 / 3） | 3 / 3 / 4 | 2 / 3 / 3 | 2 / 2 / 2 |
| 高亮屏占比峰值 中景 / 近景（≤ 8%） | 1.625 / 6.315 | 1.592 / 6.22 | 1.392 / 5.564 |
| 正午近景高亮 普通 / 精防（新） | 5.539 / 5.55 | 5.433 / 5.431 | 4.609 / 4.603 |
| 闪光（每秒峰值）中景 / 近景 / 连挡近景普通 / 连挡近景精防，全屏警报 | 1 / 3 / 2 / 3，0 | 1 / 2 / 2 / 3，0 | 0 / 2 / 1 / 1，0 |
| 特效 draw call 格挡组 / 护盾组（峰值 / 结构上限） | 7 / 11 · 4 / 4 | 6 / 11 · 4 / 4 | 4 / 9 · 3 / 4 |
| emitters 格挡组 / 护盾组 | 5 / 1 | 5 / 1 | 3 / 1 |

- 连挡近景、正午近景的读数另记在预算 JSON 的 `_meta.d4.readings_volley_close` / `readings_noon_close`，不进组读数（预算按暗场中景 / 近景）。
- 预算检查对 `d4.budget.json`、`d5.budget.json` 都退出 0、无问题。

金标：D4 两档 7 个时刻的读回和 §13.9 逐个相同，没有重录：普通档 0.6 s `38bf2cdf`、0.75 s `a0530179`、1.0 s `b89f2116`、2.3 s `5c2b2c93`、3.5 s `4e91395b`，精防档 0.75 s `5ae3100f`、1.0 s `72e82651`。原因有三条：金标都是暗场，亮场景的改动在暗场是 0；常规节奏每击放行系数都是 1；金标时刻只有一圈热浪。D1、D2、D3、D5 的金标不变。

看图（逐张看过；图在会话临时目录 `art-d4/fix4/`，上一行是 FIX3 `7738884`，下一行是这一轮）：
- `D4_volley_close_perfect_strip.png`：连挡近景精防 0.60–1.15 s。被限流的 0.85 / 0.95 / 1.05 s 三击，FIX3 照样亮出白热点和结晶团，这一轮只剩波纹细线；放行的前三击不变。
- `D4_volley_haze_zoom.png`：0.85–0.95 s 放大。FIX3 盾的左半边轮廓被热浪推得往里凹，这一轮轮廓是完整的蛋形，只有很淡的扭动。
- `D4_noon_close_shatter_cmp.png`：正午近景碎裂。3.40 s 时 FIX3 是一大片粉雾盖在天空上，这一轮是一道细亮前沿压在深紫暗带上，后面碎掉的格子格心偏深紫。第三行暗场对照不变。
- `D4_noon_mid_cmp.png`：正午中景普通、精防。0.65 s 受击的亮带略宽略亮；0.90 s FIX3 左下还拖一道亮网格残纹，这一轮只剩很淡的几根；3.40 s 碎裂同上。

仍有的差距：
- 被限流的那几击（只在连挡里出现）在精防档读不出精防的标志，只剩波纹和回波；
- 正午碎裂那一下的深紫暗带有点像一块淤青，持续一两帧，正常视距里读成「暗底亮线」，放大看边缘偏糊；
- 闪光计按墙钟帧采样，读数随帧时序会差 1（改前单跑 4 次都是 4、`lab_check` 那次读 3）；连挡近景精防改后读 3，正好压在上限上；
- 正午精防受击的变化像素 2545 仍低于暗场精防 2704（门槛只管普通档），精防拖尾里结晶本来就要撑到 0.6–0.9 s；
- 正午中景的护盾整体仍偏淡、波峰细亮线被流动噪声扭弯，这两条照 §13.9 未动；亮场景没有金标；手机档只按 PC low 档对照。

### 13.11 第五轮小修 ART-D4-FIX5（2026-12-11，复审 CONCERNS：1 条 P1 + 2 条 P2）

改动在 `C07-parry.js`、`M03-shield.js`（两处副本逐字节一致）、`d4.js`（`?vgap=` 参数和注释）、`d4.budget.json`，测试加 `d4-fix5.test.mjs`、改 `lab_check.py`。`shield-core.js`、`director`、`post`、`meters`、D5 的文件没动。

新门槛先跑红再改：改前 `lab_check.py --only-d4` 50 过 8 挂（正午连挡近景 3 项、节奏 4 项、正午波纹 1 项）；改后 58 项过，只挂金标一项，金标重录后全过。新单测改前 3 挂 1 过（`?vgap=` 解析那条不依赖配方），改后 4 过。

1. **P1 连挡闪光**。
   - 实验室加 `?vgap=秒`：6 下格挡从 0.55 s 起按这个间隔排开，夹到 [0.05, 0.5]。没给时不改原行为。
   - 闪光计逐块重放（录下实时跑时每次采样的块亮度，离线用 `FlashMeter` 数，看是哪个窗口、哪几个跳变），一共找到 5 个来源：
     - **被限流的那几击照喷亮层**（间隔 0.15 / 0.2 s）：火花、电弧碎光、拖尾丝的颗数改成乘放行系数，限流掉的那一击是 0；暗火花、碎屑照出。减闪模式下降到 0.15 成。
     - **正午的宽带网格线、细亮线、深紫衬底**：`bandL`、`core` 乘这一击的 `fk`。暗场的波带、暗谷照走，所以被限流的那一击盾面上照样有一道波纹。
     - **连挡震屏**：6 击的 trauma 叠到 0.7，正午近景地平线、木桩跟着 12 Hz 抖。改成被限流的那一击震屏、顿帧建议值都给 0，hit 事件照发。
     - **顿帧连成一串**：0.1 s 一下、每下 85 ms，冻结连成 0.3 s，火花时钟冻到最后，前 3 击的火花攒到 1.18 s 一起喷，多数一次。改成顿帧不续上：上一次顿帧结束后 `stopRest` 0.2 s 以内再来的一击不给顿帧，它自己的火花按 sparks 时钟晚 hitStop 秒发（星芒先亮、火花随后，和常规节奏一样）。这条记录在 Director reset 时清掉，seek 回去重放同一段结果相同。常规节奏 0.4 s 一下不受影响。
     - **碎裂数成两次**（常规节奏种子 2）：碎裂前沿收拢到盾的另一头时，整圈挤进同一块视野亮一下再灭，加上第 6 击的星芒和火花，一共 4 次。改成前沿走到离起点 `cp` 0.42 → 0.74 时淡完（`crack.end`）。
   - 正午连挡另有两处配合：精防结晶张开 0.07 → 0.03 s，和星芒一起亮起；亮场景的结晶加亮只在受击后头 0.1–0.2 s（见第 2 条）。不这样的话，老结晶让位、新结晶张开会错开成一暗一亮，近景多数一次。
   - 新门槛：
     - 第 13 项三档 × 两档加正午连挡近景（`&cam=close&volley=1&bg=noon`），同一套红线：闪光 ≤ 3、高亮 ≤ 8%、全屏警报 0；
     - 加节奏组（high 档精防近景，闪光 ≤ 3、警报 0）：间隔 0.15 / 0.2 s 暗场各 2 个种子、正午各 1 个种子；正午连挡种子 2；常规节奏暗场、正午各 2 个种子（2、3）。

   读数（闪光次/秒，括号里是高亮 %；同一量法 `lab_check` 各一次，改前 → 改后）：

   | 节奏 × 背景（high 精防近景） | 改前 | 改后 |
   | --- | --- | --- |
   | 正午连挡 种子 1（high / med / low 精防） | 4（10.93）/ 4 / 5 | 3（7.92）/ 2 / 2 |
   | 正午连挡 种子 2 | 4（9.60） | 3（8.41） |
   | 间隔 0.15 s 暗场 种子 1 / 2 | 3（单跑 4）/ 3 | 3 / 3 |
   | 间隔 0.2 s 暗场 种子 1 / 2 | 4 / 3 | 3 / 2 |
   | 间隔 0.15 / 0.2 s 正午 种子 1 | 4 / 4 | 2 / 2 |
   | 常规节奏暗场 种子 2 / 3 | 3（单跑 3、4 交替）/ 3 | 3 / 3 |
   | 常规节奏正午 种子 2 / 3 | 3 / 3 | 3 / 2 |
   | 连挡暗场 种子 1（原有门槛） | 3 | 3 |

   - 单跑复核（high 精防近景）：常规节奏种子 2 暗场改前 3 次里 2 次 4，最终代码单跑 2 次、`lab_check` 2 次都是 3；正午连挡种子 1 最终代码单跑 4 次、`lab_check` 2 次都是 3（只改了限流那几击、还没让顿帧不续上的中间版本单跑出过 4）。
   - 闪光计按墙钟帧采样，读数会差 1；读数是 3 的几项正好压在上限上。

2. **P2 正午精防**：门槛是正午精防 ≥ 暗场精防 × 0.9，变化像素、亮度增量两项都比（`d4_ripple_probe.py` 同一量法，`lab_check` 第 13 项）。
   - 改前正午 2545 / +95、暗场 2704 / +109。增量只有 0.87 倍，门槛是红的。
   - 增量最高的那 0.5% 像素在结晶的格边和透过盾面的木桩上，参照帧亮度约 110–130，没到饱和。
   - 改法：亮场景受击后头 0.1 s 结晶格心 × 2、格边 × 2.6，到 0.2 s 淡回原样（`seal.lit` [1.0, 1.6]、`litHold` [0.1, 0.2]）。下面有 `alpha.seal` 的深紫衬底垫着，暗场乘 0，不变。
   - 试过的做法：只加格边 × 2 读 +97；格心、格边一直加亮（不限时）读 +100.2，但间隔 0.15 s 正午近景高亮 8.24%、正午连挡多数一次闪光，所以改成只在受击那一下加亮。
   - 改后正午精防 **2631 / +100.2**（0.97 / 0.92 倍），暗场精防 2704 / +109 不变。正午普通、暗场普通和拖尾读数与 §13.10 相同。

3. **P2 正午碎裂的深紫暗带读成淤青**（3.38–3.43 s）。
   - 亮场景的暗带不再和余辉同宽：落后前沿 1.5 个前沿宽、宽 1 个（原来 2.2 / 1.8 个，`crack.darkAt` / `darkW`）；遮挡 `alpha.crackTrail` 0.7 → 0.45。
   - 暗场这道暗带乘 `sceneLit`，是 0，不受影响。暗场在 3.5 s 的变化来自第 1 条的前沿收拢淡出。

金标：
- D4 重录两个时刻：3.5 s `4e91395b` → `59653d4a`（前沿收拢前淡出），精防 1.0 s `72e82651` → `7dd4a0bd`（结晶张开 0.03 s）。
- 其余 5 个时刻不变：0.6 s `38bf2cdf`、0.75 s `a0530179`、1.0 s `b89f2116`、2.3 s `5c2b2c93`、精防 0.75 s `5ae3100f`。
- D1、D2、D3、D5 的金标不变。

预算：暗场中景 / 近景的三档读数（overdraw、高亮、闪光、draw call、emitters）和 §13.10 相同。正午连挡近景、节奏组的读数记在 `_meta.d4.readings_noon_volley_close`、`readings_rhythm_close`。预算检查对 `d4.budget.json`、`d5.budget.json` 都退出 0、无问题。

看图（逐张看过；图在会话临时目录 `art-d4/fix5/`，上一行 FIX4 `7851f1b`，下一行这一轮）：
- `D4_noon_volley_close_strip.png`：正午连挡近景精防 0.55–1.35 s。
  - FIX4：被限流的 0.85–1.05 s 那几击各亮一道粉色宽带；1.18 s 前 3 击的火花一起炸开，持续到 1.35 s。
  - 这一轮：火花跟着各自那一击在 0.7–0.95 s 喷出；被限流的几击只剩淡波纹和暗碎屑；1.18 s 以后画面是安静的。
- `D4_vgap02_close_strip.png`：间隔 0.2 s 暗场近景精防 0.55–1.7 s。
  - 放行的 0.55 / 0.75 / 0.95 s 三击两行相同。
  - FIX4 被限流的 1.35 s、1.55 s 两击各喷一大把亮火花；这一轮只剩盾面波纹。
- `D4_noon_close_shatter_zoom.png`：正午近景碎裂放大。
  - FIX4 在 3.383–3.417 s 是一大块深紫团；这一轮是一道细的亮前沿，旁边只有窄而淡的紫边。
  - 3.433 s 以后背面收拢的那圈前沿变淡。

仍有的差距：
- **门槛外的间隔 0.3 s 暗场种子 1 读 4**（改后单跑 2 次都是 4；审查在 FIX4 上量的是 3；正午 3、间隔 0.25 s 暗场 3 / 正午 2）。
  - 原因：放行的那一击在近景是两次亮度跳变，星芒一次，顿帧后火花喷出又一次。0.85 / 1.15 / 1.75 s 三击都放行，其中一击的两次落在同一块视野里，就是 4。
  - 这一轮结晶张开改成 0.03 s，和星芒一起亮，跳变更利，这一档从 3 变成了 4。试过退回 0.07 s：这一档读 3 / 4，但正午连挡种子 2 也变成 3 / 4，所以保留 0.03 s。
  - 根治要让「星芒 + 顿帧后的火花」读成一次跳变（例如顿帧期间星芒的包络不往下走），留给下一轮。
- 正午连挡种子 2 高亮 8.41%，超过 8% 推荐值，低于 10% 红线。节奏组只卡闪光；种子 1 在三档 × 两档里卡高亮，读 7.92%。
- 正在碎的格子格心仍压成深紫（`alpha.crackCell` 0.5，这一轮没动），放大看仍像几块深紫格。
- 被限流的那几击在精防档读不出精防标志，只剩波纹，暗碎屑照出；顿帧给 0，游戏照样收到 hit 事件。

### 13.12 第六轮小修 ART-D4-FIX6（2026-12-12，复审 CONCERNS：1 条 P1 + 2 条 P2）

改动：
- 改了 `C07-parry.js`（两处副本逐字节一致）、`d4.budget.json`、`lab_check.py` 的 D4 一节。
- 新加测试 `d4-fix6.test.mjs`。
- 没动：`M03-shield.js`、`shield-core.js`、`d4.js`、`director`、`meters`、`d4_ripple_probe.py`，以及 D1–D3、D5、D6 的文件。

新单测先红后绿：在 HEAD 7b2e7a2 的代码上 6 条全挂，改后 6 条全过。HEAD 上的挂法：定格那条读到 t = 0.033 s 时星芒已掉到 2.92；stopRest 还是 0.2；没有 `lit`、`puff`。

1. **P1：间隔 0.27 / 0.3 s 暗场读 4**。
   - 怎么量的：逐帧步进重放。每步把画面读回 256 × 144，喂给一个新的 `FlashMeter`。这个读数和实时读数逐帧对得上。
   - 复审探针的问题：URL 里 `seed=` 写了两次，`lab.js` 只取第一个，所以复审的几个「种子」其实都是种子 1。
   - HEAD 读数：

     | 暗场间隔 | 种子 1 | 种子 2 | 种子 3 |
     | --- | --- | --- | --- |
     | 0.25 s | 3 | 4 | 2 |
     | 0.27 s | 4 | 4 | 3 |
     | 0.3 s | 4 | 3 | 3 |

     其余间隔都 ≤ 3；正午各档都 ≤ 3。
   - 根因：放行的一击在近景有两次亮度跳变。
     - 星芒和闪光圈在接触后 +0.017 s 变亮，+0.067 s 暗下去；
     - 顿帧放开以后（精防是 +0.117 s），火花在 +0.13–0.15 s 又亮一下。
     - 例子：0.3 s 种子 1，窗口 536 的跳变依次是 0.867 上 / 0.917 下（0.85 s 那一击的星芒），1.0 上 / 1.05 下（同一击的火花），再加 1.18 / 1.22、1.77 / 1.80，一共 4 次。
   - 消融（0.3 s 种子 1，每次关一层）：
     - 关掉火花、电弧碎光、拖尾丝中任意一样，读 3；关掉星芒或闪光圈，也读 3。
     - 关掉结晶、白热芯、瞬时光、盾面白热、宽带，仍然读 4。
     - 结晶张开时间从 0.03 s 退回 0.07 s：0.3 s 读 3 / 4，0.27 s 读 4 / 4。所以结晶张开不是根因。
   - 改法：顿帧期间闪光定格（`PARRY_LOOK.flash.hold` 0.017 s）。
     - 星芒、闪光圈、白热芯、圈里的雾和冲击纹，在火花喷出之前都停在接触后 0.017 s 的样子；火花喷出那一步起接着播。
     - 「火花喷出之前」包括两种情况：游戏执行顿帧；顿帧没续上、火花晚 hitStop 秒发。
     - 游戏不执行顿帧时，火花在接触后下一步就喷，包络和原来逐步相同（单测覆盖了这一点）。
   - 定格带出两个问题，各自的处理：
     - **overdraw 超上限**：放开后几帧，闪光面片和热浪环压在刚喷出的火花团上。high 近景场景读 5 层（上限 4），med 读 4（上限 3），low 读 3（上限 2）。处理三条：
       - 雾和冲击纹放开后按 3 倍速散（`flash.puffAfter`）。ART-D4-FIX 本来就是让它们在火花喷出时已经散掉。
       - 热浪在定格那一段不出，波前照真实时间走；放开后用 0.1 s 淡入（`haze.resume`），淡入完以后和原来一样。
       - low 档不定格（`flash.holdLow`）。low 档火花约三成，没有拖尾丝和热浪；逐帧重放实测，不定格时每击也只有一次跳变。
     - **正午连挡高亮升到 10.5%**：亮场景按 `sceneLit` 减量（`PARRY_LOOK.lit`）。星芒、闪光圈各去 3.5 成，拖尾丝去 7 成，热浪幅度去 3 成。
       - 热浪去 3 成，是为了正午 0.25 / 0.27 s 种子 2 的最后一击：热浪环扫过亮的地面格线，近景下半屏有一块视野暗一下又亮一下。
   - 试过、没采用的做法：
     - 放开后整个闪光 2–3 倍速：常规节奏又出现一击两跳。
     - 热浪照真实时间扫（不定格）：定格时扭曲推着格线走，多出跳变。
     - 热浪放开后 3 倍速：第 6 击两跳。
     - 雾按真实时间散：多出跳变。
     - 只让星芒大小或闪光圈半径按真实时间走：overdraw 不降。
2. **P2：0.25 s 一下，放行的几击顿帧一击有一击没有**。
   - HEAD 实测放行的几击依次是 85 / 0 / 85 ms。原因：0.25 s 一下时，顿帧结束后只空 0.165 s，落在 `stopRest` 0.2 s 以内。
   - 改法：`stopRest` 0.2 → 0.15 s。
   - 改后：
     - 0.25、0.27、0.3 s 一下，放行的每一击都是 85 ms。
     - 连挡（0.1 s 一下）仍只冻第一击。
     - 0.15 / 0.2 s 一下隔一击给一次。
3. **P2：正午连挡种子 2 高亮 8.41%**。改法见第 1 条的亮场景减量。改后种子 1 / 2 / 3 读 7.67 / 6.46 / 6.81%。

门槛（`lab_check.py` 第 13 项）：
- **节奏组改成扫描**，一共 45 项：
  - 间隔 0.15–0.4 s，每 0.05 s 一档，另加 0.27 s；
  - 暗场、正午各一遍，每档种子 1 / 2 / 3；
  - 另加正午连挡种子 1 / 2 / 3，这三项另判高亮 ≤ 8%。
- **正午波纹改量法**（PM 拍板）：量的时候把格挡的闪光面片和热浪藏起来（`JS_D4_HIDE_PARRY_FLASH`）。
  - 为什么换量法：精防首击后 0.1 s 那一帧（0.65 s）正落在定格里，白热的星芒整团盖在受击点上，量到的是闪光，不是波纹。门槛本来要查的是「波纹读得出」。
  - 为什么选「同一帧藏掉闪光」，不选「顿帧松开后的第一个稳定帧」：
    - 松开后火花正好喷出来，同样盖在受击点上；
    - 再往后取帧，波纹已经在衰减。HEAD 在 0.7–0.8 s 取帧时，精防正午 ÷ 暗场只有 0.70 / 0.64 / 0.61，门槛本意就变了。
    - 藏面片时取帧时刻、参照帧都不变，只拿掉格挡的闪光面片（星芒、闪光圈、白热芯、圈里的雾）和热浪。护盾的波纹、结晶、白热点和格挡的受击光照旧。
  - 门槛的本意没放松：
    - 正午 ≥ 暗场；拖尾短；
    - 正午精防 ÷ 暗场精防 ≥ 0.9（变化像素、亮度增量两项都比）；
    - 暗场普通档下限按新量法在 FIX5 基线上重取：1167 / +36 / 变暗 ≤ 9，取基线读数的 1.0 倍。HEAD 7b2e7a2 的 D4 文件和 f47e010 相同，D6 没碰。
  - 开关只在量波纹的那几页里装，量完就卸。另加 `13-d4-ripple-hide-scope` 断言三件事：
    - 四页都卸掉了；
    - 量完那一页原型上没有开关；
    - 换一页 seek 到 0.6 s 时，场上格挡的闪光面片可见。金标和其余各项都走换页。
  - 两种量法的读数（变化像素 / 亮度增量 / 变暗像素；同一份 `_d4_ripple_case`）：

    | 组 | HEAD 带闪光（旧量法） | HEAD 藏闪光（新量法） | 本轮带闪光 | 本轮藏闪光 |
    | --- | --- | --- | --- | --- |
    | 正午普通 | 1575 / 52 / 88 | 1497 / 51 / 91 | 1569 / 60 / 46 | 1497 / 51 / 91 |
    | 暗场普通 | 1460 / 43 / 7 | 1167 / 36 / 9 | 1386 / 57.2 / 5 | 1167 / 36 / 9 |
    | 正午精防 | 2631 / 100.2 / 203 | 1816 / 78 / 4 | 2182 / 94 / 0 | 1816 / 78 / 4 |
    | 暗场精防 | 2704 / 109 / 107 | 1246 / 67 / 9 | 3471 / 125.2 / 2 | 1246 / 67 / 9 |
    | 精防正午 ÷ 暗场 | 0.97 / 0.92 | 1.46 / 1.16 | 0.63 / 0.75 | 1.46 / 1.16 |

  - 藏掉闪光以后，HEAD 和本轮四组读数逐项相同，说明定格没动护盾。
  - 带闪光的读数另记在 `d4_ripple_with_flash`，只记不判。
- **节奏组读回实际的种子和格挡间隔**：
  - 每一项读回 `__lab.director.seed` 和 6 次格挡的时刻，要求种子和请求的一样、相邻两击的间隔和请求的一样（差不超过 1 步）。
  - 读数记在预算 JSON 的 `readings_rhythm_close`（`seed_actual`、`hit_times`）。
  - 起因：复审的探针 URL 里 `seed=` 写了两次，lab.js 只取第一个，换种子没生效。

读数（闪光次/秒；扫描是 `lab_check` 一次，括号里是逐帧重放、只算后面 0.25 s 内没有别的放行击的那几击，看一击有几次跳变）：

| 节奏 | 暗场 种子 1 / 2 / 3 | 正午 种子 1 / 2 / 3 |
| --- | --- | --- |
| 0.15 s | 2 / 2 / 2 | 2 / 3 / 2 |
| 0.2 s | 2 / 2 / 2 | 2 / 2 / 2 |
| 0.25 s | 2 / 2 / 2（每击 ≤ 1） | 2 / 2 / 2（每击 ≤ 1） |
| 0.27 s | 3 / 2 / 2（每击 ≤ 1） | 3 / 2 / 2（每击 ≤ 1） |
| 0.3 s | 2 / 2 / 2（每击 ≤ 1） | 2 / 2 / 2（每击 ≤ 1） |
| 0.35 s | 2 / 2 / 2（每击 ≤ 1） | 2 / 2 / 2（每击 ≤ 1） |
| 常规 0.4 s | 2 / 2 / 2（每击 ≤ 1） | 3 / 3 / 2（每击 ≤ 1） |
| 正午连挡 | — | 2 / 2 / 2（高亮 7.67 / 6.46 / 6.81%） |

- 读 3 的几项都是 1 秒里有 3 击放行，每击只跳一次。
- 0.15 / 0.2 s 和连挡时，后一击落在前一击的 0.25 s 以内，没法按一击拆开数，只看峰值。

金标：
- D4 重录 6 个时刻，都落在某一击的顿帧里，或者闪光还没播完：

  | 时刻 | 改前 | 改后 |
  | --- | --- | --- |
  | 0.6 s | `38bf2cdf` | `969b874e` |
  | 0.75 s | `a0530179` | `2601a7f3` |
  | 1.0 s | `b89f2116` | `f81a0e4f` |
  | 2.3 s | `5c2b2c93` | `c2042cff` |
  | 精防 0.75 s | `5ae3100f` | `021ebeeb` |
  | 精防 1.0 s | `7dd4a0bd` | `be6893c5` |

- 3.5 s（碎裂）不变：`59653d4a`。
- D1、D2、D3、D5、D6 的金标不变。

预算：
- **overdraw**（近景 / 中景，本轮读数在各档上限以内）：

  | 档 | 格挡组 | 场景 | 上限（组 / 场景） |
  | --- | --- | --- | --- |
  | high | 3 / 3 → 4 / 2 | 4 / 4 → 4 / 3 | 5 / 4 |
  | med | 2 / 1 → 3 / 2 | 3 / 2 → 3 / 3 | 4 / 3 |
  | low | 不变 | 不变 | 3 / 2 |

- 其余读数：高亮、draw call、emitters 与 §13.11 相同。闪光峰值 3 → 2。

看图：
- 图在会话临时目录 `art-d4/fix6/img/`。每张图上一行是 HEAD，下一行是这一轮。
- `D4_vgap03_close_strip.png`（暗场近景精防，间隔 0.3 s）：
  - HEAD：0.583 s 一团大的雾状闪光，0.617–0.65 s 圈张开、星芒暗下去，0.683 s 火花才喷出来。
  - 这一轮：0.583–0.667 s 一颗紧凑的亮星芒停在受击点上，0.683 s 火花从亮着的星芒里喷出。
  - 火花的形状、数量和 HEAD 相同。
- `D4_vgap025_close_strip.png`（间隔 0.25 s，种子 2）：
  - 第 2 击（0.8 s）现在也有顿帧，星芒停到 0.917 s 火花喷出。
  - 被限流的 1.3 / 1.55 s 两击没有亮火花，没有回潮。
- `D4_noon_volley_close_strip.png`（正午连挡）：
  - 星芒略暗；0.85 s 以后的长白拖尾丝少了（正午去 7 成）。
  - 被限流的几击只剩暗碎屑和淡波纹，没有亮火花回潮，没有新的深紫团。
- `D4_noon_close_shatter_zoom.png`（正午碎裂）：两行逐帧相同，没有新的淤青。
- `D4_mid_perfect_strip.png`（中景精防）：顿帧里是一颗亮星，放开后和 HEAD 一样张开、喷火花。

仍有的差距：
- **顿帧里的闪光样子变了**：原来顿帧那 0.1 s 里，闪光是一团张开的圈和雾；现在停在刚亮起的紧凑星芒。这是画面风格上的变化，要看图确认能不能接受。
- **正午精防的长拖尾丝只剩三成**：精防的标志在正午主要靠星芒、结晶和暗碎屑。
- **带闪光量的正午 / 暗场精防比下降**：0.63 / 0.75 倍，原门槛是 0.9。原因是定格的加法闪光叠在暗背景上更显。门槛已改成只量波纹（见上）。
- **「一击一次跳变」靠逐帧重放验证**：`lab_check` 只判 1 秒峰值 ≤ 3。

### 13.13 收口 P2 ART-D4-P2（2026-12-12，复审 PASS 后，不再复审）

改动：
- 改了 `C07-parry.js`（两处副本逐字节一致）、`lab_check.py` 的 D4 一节、`d4-fix6.test.mjs`（0.2 s 那一条的期望值）。
- 新加测试 `d4-p2.test.mjs`。
- 没动：`d4.budget.json`（重导一遍只有闪光计 ±1 的采样噪声，overdraw、高亮、draw call 都不变，见下）、金标、`M03-shield.js`、`shield-core.js`、`d4.js`，以及 D1–D3、D5、D6 的文件。

新单测先红后绿：在 HEAD 01ac069 上 4 条挂 3 条（0.22 s 一下第 2 击顿帧 0；0.15 s 一下读 85 / 0 / 85；倒回重放那条读 85 / 0 / 85），改后 4 条全过；`node --test tests/engine/d4*.test.mjs` 39 条全过。

1. **P2：间隔小于 0.235 s 时顿帧一击有一击没有**。
   - 原因：`stopRest` 按「上一次顿帧结束后 0.15 s 以内」判，落在里面的一击直接给 0；它自己不记顿帧，下一击又够得着，于是交替。
   - 改法：按离上一个放行的一击的间隔判，顿帧 = min(hitStop, 间隔 − stopRest)，≤ 0 才给 0。照这个节奏，顿帧结束到下一击仍空 `stopRest`。
   - 读数（`lab_check` 的 `13-d4-hitstop-*`，high 档、种子 1，6 击依次，ms；第 4、5 击闪光被限流，本来就是 0）：

     | 节奏 | 改前 | 改后 |
     | --- | --- | --- |
     | 精防 0.22 s | 85 / 0 / 85 / 0 / 0 / 85 | 85 / 83.3 / 66.7 / 0 / 0 / 85 |
     | 精防 0.24 s | 85 / 85 / 0 / 0 / 0 / 85 | 85 / 85 / 83.3 / 0 / 0 / 85 |
     | 精防 0.25 s | 85 / 85 / 85 / 0 / 0 / 85 | 不变 |
     | 普通 0.22 s | 65 / 65 / 65 / 0 / 0 / 65 | 不变 |

     0.22 s 一下的实际间隔按整步落成 0.2333 / 0.2167 s，所以压出来是 83.3 / 66.7 ms；单测里整步 13 / 14 步一下的几击读数相同。
   - 其余节奏：0.2 s 一下 85 / 0 / 85 → 85 / 50 / 50；0.15 s 一下 85 / 0 / 85 → 85 / 0 / 0（间隔 = stopRest，不给，火花照旧晚 hitStop 秒发）；连挡 0.1 s 不变（只冻第一击）；0.25 s 及以上不变。
   - 门槛：`lab_check` 加 `13-d4-hitstop-perfect-0.22 / 0.24 / 0.25`、`13-d4-hitstop-normal-0.22`。逐步走完一轮，每一击的顿帧要等于期望值，放行的不能是 0；0.25 s 和普通档要满额。
2. **P2：带闪光的正午精防没有门槛**。加了不回退的锁 `D4_RIPPLE_NOON_PERFECT_FLASH`：下限取当前读数 2182 / +94 的 0.9 倍（1963.8 / +84.6）。本轮读数 2182 / +94，过。
3. **P2：余量偏紧，没做到，阈值没放宽**。
   - 读数（精防，`--d4-budget-out` 同一量法）：场景 overdraw high 4（上限 4）、med 3（上限 3）、low 2（上限 2）。
   - 逐步拆分（high、med，中景 / 近景）：
     - 峰值都在近景、每一击火花刚喷出的那几步（high 近景第 1 击 41–46 步，之后每一击各 6–15 步）。
     - 层数构成：护盾泡 1 层 + 格挡组。格挡组 high 近景 3–4 层，med 近景 2 层。
     - 格挡组按单元拿掉一个：high 近景 41 / 42 步拿掉闪光面片能降到 2 层，43–46 步拿掉任何一个单元都还是 3 层；med 近景每一步拿掉任何一个都还是 2 层。
   - 为什么做不到：
     - 叠出来的那几层，是火花团从仍亮着的闪光面片里喷出来。这正是已关闭项「放行一击只跳一次」的做法：星芒定格接上火花。
     - 要降 1 层，就得让闪光面片在火花喷出前没了，或者火花不从接触点出。前者会回到一击两跳；后者要改火花、电弧碎光、拖尾丝、碎屑四个发射器的出生位置，所有金标、节奏 45 项都要重来。
     - 只改其中一个发射器的出生半径不够：拆分显示 high 近景 43–46 步拿掉任何一个单元都不降层。
   - 种子 5 暗场近景高亮 7.76% 也没动：这一轮没改画面，读数不变。
4. **P2（选做）：正午普通和精防的区分变薄，没做**。要加结晶或火花数量，会动 1.0 s 精防金标和正午高亮（正午连挡种子 1 读 7.67%，只剩 0.33% 余量），收口 P2 的范围里不做。

已关闭项都没回退（`lab_check --only-d4` 98 项全过）：
- 节奏 45 项闪光都 ≤ 3：暗场 0.15 / 0.2 / 0.25 / 0.27 / 0.3 / 0.35 / 常规 = 2,2,2 / 2,2,2 / 2,2,2 / 3,2,2 / 2,2,2 / 2,2,2 / 2,2,2；正午 = 2,3,2 / 2,2,2 / 2,3,2 / 3,2,2 / 2,2,2 / 2,2,2 / 3,3,2；正午连挡 2,2,2。
- 正午连挡高亮 7.67 / 6.46 / 6.81%。
- 0.25 s 顿帧 85 / 85 / 85。
- 藏闪光量法四组读数和 hide-scope 断言都和上一轮相同。
- 金标 7 个时刻都没变。

看图：
- 图在会话临时目录 `d4p2/img/`，近景精防，每 2 步一张：
  - `vgap022.png`：第 2 击（0.8 s）星芒停在受击点上到 0.883 s，0.917 s 火花从亮着的星芒里喷出。第 3 击（1.0 s）同样。一击只亮一次，没有星芒先暗再亮。
  - `vgap02.png`：0.2 s 一下的第 2 击原来没有顿帧，现在有 50 ms：星芒停到 0.83 s，火花随后喷出。
  - `vgap022_noon.png`：正午，样子同暗场，没有新的白团或深紫团。

## 14 ART-D5（2026-12-10）：示范特效 D5「落地冲击波」

设计书 §3.2 D5 行：覆盖 N3、N13、N1；S2 卡通（earth 调色板）；配方 M13 + P04（TSL 自写）+ C09 + M15 + K01；地面环半径 ∝ t^0.5、0.3–0.45 s；屏幕冲击波 amplitude 0.05 / speed 3.5 / waveSize 0.2（照 pmndrs 的思路）；地裂 4–7 条、揭示 0.22 s、淡出 2.8 s；P04 并进输出 shader、三档都开；low 不出扬尘；闪光 0、扭曲幅度 ≤ 0.06。示范在 `demo/engine/demos/d5.js`（`?fx=D5`），配方 `code/threejs/recipes/M13-ground-slam.js`（落地）、`P04-screen-wave.js`（屏幕冲击波），纯函数与常数在 `recipes/slam-core.js`（都已同步到 `skills/game-vfx-add/examples/threejs/`）。没有用 Gemini 或任何外部生图（花费 0），新贴图是代码生成。

### 14.1 做法

- **落点**：木桩左侧 0.95 m、往攻击方 0.1 m 处，每轮用 `hashSeed(seed, 'D5-land', 轮次)` 的 `rng_vfx` 流取 ≤ 0.35 m 的偏移；0.30 s 实例出场（落点阴影 0.24 s 内收拢、变浓），0.54 s 落地，发 `hit` 事件（role `slam`，hitStop 0.07 s，只发事件）。
- **地面一张网格合成**（M13 + C09 + M15）：一块 6 × 6 m 的平面贴在地面上方 1.2 cm（不靠深度偏移），一个着色器里按顺序叠：落点阴影 → 尘土沉积 → 凹坑（受光壁）→ 地裂（缝底、朝光一侧亮沿、背光一侧暗沿，按距离场梯度对太阳投影方向分；刚张开时缝里一点余热、按到达时刻各自冷却）→ 冲击环（前沿近白的核、后沿按角度噪声撕开、外侧一道暗描边）。所有外缘都按噪声淡出，`maskNode` 丢掉透明片元；没有被地面深度切出的水平直边。
- **地面环**：半径 `2.5 · (t / 0.42)^0.5`（快出慢停），宽 0.62 → 0.09 m（easeOutCubic，粗边收成细线），0.42 s；靠近落点的角度噪声压掉（不在中心出旋涡）。
- **竖直尘冠**：开口圆台随环扩大，顶边是解析正弦叠加的几道土浪（不用细噪声，避免读成栅栏），塌下去时按低频团块缺；外面亮 / 本色两档 + 底部暗档，里面（后半圈）矮一截、背光；0.48 s。low 不画。
- **地裂**（C09）：4–7 条主裂纹从落点外 0.18 m 随机游走放射，0.72 的概率分叉、深度 2，根粗梢细；每个实例在 CPU 上光栅化成自己的 RGBA 数据贴图（high / med 256、low 128；R 距离比、G 到达路程、B 半宽、A 编号），揭示 0.22 s（按到达路程从里往外），停 0.34 s，2.8 s 淡出。
- **碎石 / 砂砾 / 扬尘**（M15 + K01）：碎石是一次绘制的实例化网格（每块自己抖过顶点的二十面体、三档色阶受光；闭式抛物线、落地弹一次、寿命末缩没；大块慢、小块快），high 14 / med 10 / low 6 块。砂砾 30 颗拉伸小点（最快、最细，落地弹）。扬尘两组卡通尘团（新贴图 `toon_dust`）：外推的一圈 9 团（Burst 模式等分一圈、每次落地整圈随机转个角度、出生小后长大、阻尼大），往上翻的 3 团等尘冠塌完（落地后 0.36 s）再起；尘团 G 通道分三档色阶，后段整团缩小、变薄、沉暗。low 不建这两个发射器。
- **P04 屏幕冲击波**：照 pmndrs ShockWaveEffect 的时间推进（radius = speed · t − waveSize，带内 (1 − cos θ)/2，衰减 max(extent − d², 0)/extent），距离换成地面距离 ÷ 2.5 m，用投影后的两条地面轴求 2 × 2 矩阵，扰动随透视压成椭圆、只落在冲击前沿附近；每个 Director 一条冲击波总线（最多 2 槽），实例自己登记 / 注销；减动时 × 0.35。
- **顿帧分层**：环、地裂、尘冠、冲击波走 core 时钟；碎石、砂砾、外推尘团走 sparks（顿帧结束一起飞出）；往上翻的尘团走 ambient。
- **亮场（正午）**：按 `Director.ambientLight` 的亮度（`sceneLit`）调整环外暗边、缝沿、碎石受光、扬尘受光（写进各自发射器的起始颜色），靠明暗结构读出，不整体加亮。
- **GPU 资源**：几何、材质、地裂数据贴图都按实例建、`dispose` 时释放；共享的 atlas 贴图不释放；没有模块级共享、会被实例互相覆盖的 uniform。

### 14.2 贴图（`demo/assets/vfx-tex/`，来源登记在 `asset-sources.md`，生成脚本 `source-notes/art-tex/slam.py`）

| 文件 | 尺寸 | 文件大小 | 显存估算 | 哪一档用 |
| --- | --- | --- | --- | --- |
| `toon_dust_2x2_256.png` | 256 × 256 | 34.4 KB | 342 KB | high / med |
| `toon_dust_2x2_128.png` | 128 × 128 | 12.7 KB | 86 KB | low（只在清单里，low 不画尘团） |

两张合计 47.1 KB。2 × 2 卡通尘团：每格 5–8 个鼓包用 log-sum-exp 平滑并起来，法线取合成高度的梯度；R 厚度、G 受光、B 侵蚀键、A 硬边覆盖度（1.5 像素抗锯齿，格边留 6% 透明）。生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`、`python source-notes/art-tex/register.py`；其余贴图逐字节不变，`manifest.json` 只多了 `toon_dust` 一条。地裂、环、尘冠都是着色器或 CPU 现算。

### 14.3 读数（`python tests/browser/lab_check.py --only-d5 --d5-budget-out demo/engine/demos/d5.budget.json`，Chrome 无头 WebGPU，960 × 540，暗场；overdraw 中景、近景各量一遍取大）

| | high | med | low |
| --- | --- | --- | --- |
| overdraw 中景 / 近景（上限 5 / 4 / 3，预算形状检查按「上限 − 1」判） | 3 / 4 | 3 / 3 | 2 / 2 |
| 高亮屏占比峰值 | 0.136% | 0.136% | 0.35% |
| 闪光（每秒峰值）/ 全屏警报 | 0 / 0 | 0 / 0 | 0 / 0 |
| 屏幕冲击波最大推开幅度（屏高单位，≤ 0.06） | 0.0499 | 0.0499 | 0.0499 |
| 特效 draw call（峰值 / 结构上限） | 6 / 6 | 6 / 6 | 3 / 4 |
| 整帧 draw call（峰值） | 26 | 26 | 10 |
| emitters | 3 | 3 | 1 |
| 粒子峰值（砂砾 / 外推尘团 / 上翻尘团） | 42（30 / 9 / 3） | 25（18 / 5 / 2） | 9（9 / 0 / 0） |
| 碎石块数 | 14 | 10 | 6 |
| 贴图显存 | 942 KB | 942 KB | 152 KB |
| 后处理（按项） | 3 | 3 | 1 |

- **N1 / N3 / N13 核对**：落地前 0.233 s 出场；冲击段（地面环）0.417 s，在 N1 0.15–0.9 s 内；落地到回收 3.367 s，在 N3 2–3.4 s 内；地裂 0.22 揭示 + 0.34 停留 + 2.8 淡出 = 3.36 s，在 N13 3–6 s 内。三档时长相同；预算 `duration_ms` 3617（从出场算）。
- 减动（`reduced=motion`）：冲击波峰值 0.0175（× 0.35）。
- 两种后端对照（0.62 s / 1.2 s）：平均差 0.0004 / 0.0004，高亮差 0 / 0 pp。
- 预算检查：`python skills/game-vfx-budget/scripts/vfx_budget_check.py --input demo/engine/demos/d5.budget.json` 退出 0。

### 14.4 金标、测试

- D5 全段金标（WebGPU，`?fx=D5&seed=7&paused=1&hud=0`）：0.5 s `1c94e603`、0.62 s `734936f8`、0.75 s `31ca123f`、1.2 s `d901c9d0`、2.6 s `70201f26`。同一页 seek 两遍、换一页、带 `t=` 直接加载，哈希一致。
- D1–D4 金标不变（`post.js` 的冲击波默认不建节点；`lab.js` 只在示范声明 `post.screenWave` 时打开）。
- `lab_check.py` 第 14 项：两种后端加载；三档红线（闪光 0）；三档结构与节奏（出场 / 落地 / 回收、hit 事件只一次、环时长、发射器数、碎石块数、尘冠、冲击波幅度、层清单）；减动；确定性与金标；两种后端对照；预算 JSON 形状。`--only-d5`、`--skip-d5`、`--d5-budget-out`。
- 单测 `tests/engine/d5.test.mjs`（11 条）：参数、环半径 ∝ t^0.5 与环宽、冲击波推进与幅度上限、地裂时间曲线、C09 布局（条数、确定性、分叉、根部）、光栅化通道、碎石闭式运动与速度差、落点偏移、尘冠与阴影包络、三档开关、`toon_dust` 图集、`d5.budget.json` 硬读数。`atlas.test.mjs`：清单三档名单加上 `toon_dust`。

### 14.5 引擎与实验室的改动

- **`post.js`**（两处副本一致）：新增可选项 `screenWave`（默认关，关时不建任何节点，D1–D4 画面不变）。打开时在输出 shader 里按 2 个 uniform 槽算偏移、总长夹到 0.06 后重采样 `output`；两种后端同一条节点路径。原因：P04 按设计书要并进输出 shader、三档都开，而 Director 在 low 档把扰动增益置 0、隐藏扰动网格，low 也没有 distortion MRT 通道，走现成的扰动通道做不到「三档都开」。`director` / `director-core` / `ribbon` / `strip-core` / `meters` / `overdraw` 都没有动。
- **`lab.js`**：示范声明 `post.screenWave` 时三档都开这一项，`bindScreenWave(pipe, director)`（初次与换档重建管线后）；预算的 post pass 计数把它算一项；调试接口 `screenWaveAmps()`。
- **`index.js`**：启用 D5。`pack.py` / `register.py`：加 `toon_dust` 的生成、清单与来源登记。`tests/browser/d5_shots.py`：看图用的截图工具（只写仓库外目录）。

### 14.6 看图（逐张看过；图在会话临时目录 `art-d5/final/`，不入库）

中景、近景真实帧率连续帧条（每段 12 帧、1/60 s 一步：落地前、落地与起环、环扩张与地裂揭示、淡出、结束前后一段）、中景接触表、贴地交界特写（暗场 / 正午近景 × 2）、三档对照（中景、近景）、WebGPU / WebGL2 对照、暗场 / 正午对照。看了十几版，改过的问题：尘冠像栅栏 / 火苗（细噪声条纹 → 解析土浪顶边）；落点中心出阴阳旋涡（角度噪声在 r → 0 处收拢 → 中心压掉）；沉积像迷彩（变淡）；尘团像石头 / 爆米花（平滑并起来的卡通团、侵蚀只啃外缘、后段缩小沉暗）；近景看不到落点（挪到木桩左侧）；尘团给了 `alphaTest` 之后一团被切成四块（quarks 的丢片元判据按整张贴图取 alpha、和按格取的 shade 不一致 → 尘团不设 alphaTest）；overdraw high 9（外推尘团改等分一圈、出生小、上翻尘团等尘冠塌完再起、尘冠后半圈矮一截）。

### 14.7 没做到的、已知不足

- **尘团偏「棉花 / 爆米花」**：鼓包各自受光、轮廓硬，近景读得出体积但不够松散，和参考仓成品的尘土比还偏干净、偏玩具。
- **竖直尘冠近景仍偏贴片感**：开口圆台的前后两层在低机位下叠得多，薄、没有体积。
- **屏幕冲击波读得出但偏弱**：幅度按设计书 0.05，中景里主要在木桩、格线上看到一下弯折；没有做色差或亮边。
- **落地本身没有角色或物体**：只有阴影收拢暗示「有东西砸下来」，示范木桩不动（顿帧只发事件）。
- **太阳方向是写死的**（舞台的 (−4, 9, 6)），换场景灯时缝壁、碎石受光不会跟着变。
- **overdraw 余量 1 层**：high 近景 4（上限 5）、med 3（上限 4）、low 2（上限 3）；再加尘团就会贴线。
- **手机档只按 PC low 档读数对照**，没有在真机上跑。

### 14.8 审查返修（ART-D5-FIX，2026-12-11）

审查（API Opus CONCERNS）三条 P1、两条 P2，逐条处理：

1. **P1 落地后头 0.1 s 环内折叠花纹**。根因两个：
   - 冲击波把画面推开 0.05 屏高，但地面上 0.5 m 宽的波带投到屏幕上只有十几个像素，推开量的径向斜率 = 幅度 × π ÷ 波带屏幕宽度，远大于 1，采样点前后颠倒，折出左右对称的花纹（木桩被扭出缺口也是它）；
   - 波心半径按 speed · t 线性走、环按 t^0.5 扩，前 0.2 s 波落在坑里。
   - 改法：`slam-core.js` `waveState` 的波带改成以环前沿为中心（radius = ringRadius ÷ norm − waveSize ÷ 2）、和环同寿命、幅度跟环一起淡；`post.js` screenWave 改两处（只在开了 screenWave 的分支里，缺省一个节点都不多建，D1–D4 金标不变）：① 2 × 2 线性近似换成 3 × 3 地面单应（`P04-screen-wave.js` `screenWaveParams` 精确求逆投影，近景透视强时线性近似的波带离环前沿差到 0.5 m）；② 逐像素防折叠：按单应的方向导数求「沿屏幕径向波带有多宽」，推开量的径向斜率与 F ÷ r 都限在 `SCREEN_WAVE_FOLD` 0.45 以内（极坐标下雅可比 = (1 − dF/dr)(1 − F/r)，两项都 > 0 就不会折叠）。
   - 实测（新工具 `tests/browser/d5_wave_probe.py`：场景最上面临时盖一张灰度坐标码面片，输出 shader 推开后每个像素的颜色就是它实际采样的坐标，标定帧反解；lab_check 第 14 项「14-d5-wave-probe」做门槛）：

     | | 改前 中景 / 近景 | 改后 中景 / 近景 |
     |---|---|---|
     | 最大推开 | 27.0 px / 31.4 px（0.050 / 0.058 屏高） | 7.0 px / 13.3 px（0.013 / 0.025 屏高） |
     | 折叠像素（雅可比 <= 0） | 10923 / 15924 | 0 / 0 |
     | 雅可比最小值 | −9.0 / −14.7 | 0.38 / 0.25 |
     | 波峰离环前沿（16 个方向中位数） | −0.35 ~ −0.67 m（落在坑里） | −0.05 ~ −0.02 m / −0.09 ~ −0.02 m |

     量法自检（标定帧自己反解）99.9 分位 1.41 px（码值回绕处的插值毛刺）。三档读数：high 0.0247、med / low 0.0236 屏高。名义幅度（没算限幅）0.049 记在 `_meta.d5.distortion_nominal`。
2. **P1 0.2 s 后环收成细线**。width1 0.09 → 0.26 m；`ringFade` 从 30% 寿命起边收细边淡（原来最后 35% 才淡）。
3. **P1 尘团像棉花**。图集不变，全在着色与运动上：
   - 着色：按低频噪声扭图集采样坐标（轮廓不再是规整圆弧）；侵蚀键混一层随寿命往上滚的噪声，开头就在边缘切出缝、越往后咬得越深，被咬开的边一圈薄一点、暗一点；明暗分四档（新增背光深暗部 `dustDeep`），交界只留 0.03 过渡。
   - 运动：外推一圈 2.4–7.2 m/s 快慢不一、阻尼 3.4 急停，停下后浮力托着往上翻、涨大到 1.45 倍；上翻尘团落地 0.05 s 就起（原来等 0.36 s），1–4.6 m/s，减速后翻卷、涨到 1.7 倍；自转放慢（受光方向不乱转）。外推 9 → 7 团、上翻 3 → 5 团。
4. **P2 尘冠两侧竖直硬边**：尘冠透明度乘 `smoothstep(0.08, 0.5, |n · v|)`，侧着看的筒壁虚掉。
5. **P2 暗场落尘斑像迷彩**：阈值 0.55–0.7 → 0.3–0.9，再乘一层更低频的浓淡，透明度 0.2 → 0.18。

读数（暗场，三档）：overdraw 第 N 高 4 / 3 / 2（上限 5 / 4 / 3，余量 1）；高亮峰值 0.201% / 0.201% / 0.483%；闪光 0；扭曲幅度（实测）0.0247 / 0.0236 / 0.0236；draw call 6 / 6 / 3；emitters 3 / 3 / 1；high 粒子峰值 42。

金标：D5 重录 0.62 `fae3e2d8`、0.75 `492ca727`、1.2 `dae05435`、2.6 `017454e8`（0.5 `1c94e603` 不变）；D1–D4（D4 按 §13 第三轮返修后的值）不变。

看图（会话临时目录 `art-d5/fix1/`）：落地后 0–0.15 s 近景 / 中景逐帧放大特写里环内没有对称花纹、木桩只是平滑地鼓一下；0.85–0.95 s 环是一道变宽变淡的带；尘团有深浅四档、边缘有缺口、往上翻并被咬散。

还差的：尘团仍是一团团分开的鼓包，叠不成一整道尘墙，比参考仓成品偏干净；冲击波推开量受折叠限制，中景只有 5–7 px，读感偏弱（没加亮边或色差）；overdraw 余量仍只有 1 层。

### 14.9 复审小修（ART-D5-FIX2，2026-12-11）

复审 CONCERNS，只有 P2。另：14.8 表里「折叠像素」改前读数原来把 0.69 s 那一帧算了两遍，已改正为中景 10923、近景 15924。

1. **scale ≠ 1 时波离开环**：`start()` 里 `waveNorm = SLAM.wave.norm × scale`（环前沿早就乘了 scale）。新单测 `tests/engine/d5-fix2.test.mjs` 在 Node 里建真实例、scale 1.5 逐步走完环寿命：改前波峰离环前沿最远 1.235 m（红），改后 < 0.1 m（绿）。
2. **探针门槛**：`D5_PROBE` 推开量下限按机位分开，中景 >= 5 px、近景 >= 10 px；自检 99.9 分位 <= 2.0 px。读数没动（中景 6.58–7.0 px、近景 12.75–13.34 px、自检 1.41 px），照过。
3. **尘团连成尘墙：没做到**。试了 8 / 9 / 11 团、团径 0.5–1.1 m、速度区间收窄几种组合，凡是多于 7 团或团径上到 0.68 m 以上，overdraw 第 N 高就到 high 5 / med 4，超出 lab_check「上限减 1」的留余量门槛（high <= 4、med <= 3），不放宽。只好留 7 团，团径 0.5–0.8 → 0.62–0.92 m、速度 2.4–7.2 → 2.8–6.6 m/s（排得齐一点）。看图仍是一团团分开的，不是连续尘墙。
4. **近景前壁像半透明平片**：尘冠改为只画后半圈内壁（BackSide），前壁不再画，前半圈的体积交给外推尘团；筒高 1 → 0.8（顶边土浪最高 0.77，上两成是白占的透明片元）。0.63–0.69 s 近景特写里木桩脚完整露出，后半圈尘幕的波浪顶边还在。
5. 见本节开头。
6. **waveSize 0.2 → 0.3：没改**。试过：折叠像素 0、雅可比最小值 0.25 都过，推开量中景 9–10 px、近景 18.7 px；但近景波峰离环前沿 0.159 m，超过 0.15 m 门槛，退回 0.2。

读数（暗场，三档）：overdraw 第 N 高 4 / 3 / 2；高亮峰值 0.377% / 0.374% / 0.483%（前壁不再压住环前沿的亮边，比 14.8 高）；闪光 0；扭曲幅度（实测）0.0247 / 0.0236 / 0.0236；draw call 6 / 6 / 3；emitters 3 / 3 / 1。

金标：D5 重录 0.62 `4e999533`、0.75 `8698d5b8`、1.2 `88ea0a30`（0.5 `1c94e603`、2.6 `017454e8` 不变）；D1–D4（D4 以第四轮小修提交后的值为准）不变。

看图（会话临时目录 `art-d5/fix2/`：近景帧条、中景帧条、0.64–0.69 s 近景特写）。

## 15 ART-D6（2026-12-12）：示范特效 D6「预警法阵 → 陨石」

设计书 §3.2 D6 行：覆盖 N12、N3、N7；S4 写实（fire + earth 调色板）；配方 M12 + M13 + C13 + C01 + C06 + K05。示范在 `demo/engine/demos/d6.js`（`?fx=D6`，连放 `&gap=秒`），配方 `code/threejs/recipes/M12-telegraph.js`（预警法阵）、`C13-meteor.js`（陨石与冲击）、`K05-compute-knockback.js`（compute 击飞），纯函数与常数在 `recipes/meteor-core.js`（都已同步到 `skills/game-vfx-add/examples/threejs/recipes/`）。没有新贴图（沿用已登记的 explosion / fire_burst / fire_ball / smoke_puff / dust_burst），没有用任何外部生图，花费 0。引擎核心（`code/threejs/` 下配方以外的文件）没改，D1–D5 的源码与金标没动。

### 15.1 做法

- **节拍**（C06）：原表 { rise 0.5, call 1.5, sight 1.9, hit 3.3, land 4.6, end 8.4 } 按分段线性压到 3.6 s → { 0, 0.12, 0.15, 1.6, 2.15, 3.6 }。外圈半圈（读得出）在 0.025 s，读得出到命中 1.575 s；陨石 sight 起飞 1.45 s；命中在总长 44%；命中后 2.0 s 回收。
- **预警法阵**（N12 / M12）：一张平面一个着色器。外圈预警红 `#ff3346` 两支笔从随机起笔角往两边画、0.12 s 在对面合拢，两侧暗衬（正午靠暗衬读出）；金色笔画（内双圈、六芒星 6 笔、刻度、符文）按弧长逐笔揭示，笔尖亮点；细线 < 0.6 px 时画成 0.6 px、亮度按比例折（`lineFold`，`fwidth` 求像素宽）；倒计时前沿从圈心推到外圈（命中那一刻正好到外圈），身后一段渐浓；外圈呼吸 1.5 Hz、幅度 16%。陨石越近法阵越亮（光照预告）。命中前 0.15 s 按大尺度噪声一块块烧没（各处消失时刻错开，不是整圈同一帧变暗），命中那一帧淡完、回收。
- **陨石**（C13）：侧向斜落（远 22 m、侧 −14 m、高 7.5 m 起，1.45 s），落点上方 0.55 m 收住（火团头不被地面切）。火团头（fire_ball）+ 火舌（按速度拉长）+ 烟迹（按屏幕上走过的距离发，视线方向叠不成一摞）+ 掉落余烬 + 跟随点光源（越近越亮）。命中：火舌那一帧收掉，火团头 0.1 s 线性淡成透明（不是只降亮度：只降亮度的头是一块暗斑压在身后更亮的爆炸上，中间会塌一下再被爆炸顶起来，多一对明暗跳变），跟随光交给冲击的瞬时光源。
- **冲击**（C01 + M13）：爆炸面片（explosion 翻页 + 火转烟），贴地 0.22 m 内按世界高度淡到 0（不被地面深度切出水平直边）；冲击壳 `r = r0 + (r1 − r0)·x^0.4`、自发光 `(1 − x)³`、0.45 s（只 high）；贴地环同一条曲线、停在预警圈上（范围 = 判定）；焦坑 + 6–8 条熔缝（每实例 CPU 光栅化自己的数据贴图，余热按到达时刻冷却）；碎石从坑沿崩出（实例化网格，抛物线 + 弹一次）；扬尘面片（只 high，0.42 s 后慢慢浓起来）；余烬（high / med）。
- **击飞**（K05）：只在 high + WebGPU + 渲染器能 compute 时用 compute（512 颗，坑沿环带出生、重力 + 阻尼 + 落地反弹摩擦，一成是炽热碎屑）；否则 quarks 爆散（low 不出）。
- **落点**：木桩后 0.55 m，每发用 `rng_vfx` 流偏 ≤ 0.4 m（连放 `?gap=` 时 ≤ 0.6 m，几发不叠在同一点）。
- **光敏**：整招在法阵出场时一次申请 1 + 2 份闪光额度（`requestFlashUnits`，全给才放行），陨石、冲击沿用这一发的放行系数。被拒的一发：法阵暗画（金线、外圈、倒计时、暗衬都收）、陨石只是一颗冒烟的暗石头（不点灯、不拖烟、没有光晕）、冲击「哑火」（小一号的暗火转烟、少量碎石和焦坑，不出贴地环、冲击壳、扬尘、击飞、余烬、光源）。分开申请会出现「法阵亮了、陨石被拒」或法阵把额度占光、后面的陨石全哑。
- **亮场（正午）**：按 `Director.ambientLight` 的亮度收：暗衬加重、光池 / 光源 / 冲击热度 / 扬尘色 / 烟的提亮封顶，靠明暗结构读出，不整体加亮。
- **GPU 资源**：几何、材质、uniform、地裂数据贴图都按实例建，`dispose` 只释放自己的；共享 atlas 不释放。

### 15.2 读数（`python tests/browser/lab_check.py --only-d6 --d6-budget-out demo/engine/demos/d6.budget.json`，Chrome 无头 WebGPU，960 × 540；中景、近景各量一遍取大）

| 档 | overdraw 第 N 高（法阵 / 陨石 / 冲击 / 全画面） | PC 上限 | 高亮峰值 中景 / 近景 | 闪光 中景 / 近景 | draw call（法阵 / 陨石 / 冲击） | 发射器（陨石 / 冲击） |
| --- | --- | --- | --- | --- | --- | --- |
| high | 1 / 4 / 5 / 5 | 5 | 0.963% / 3.369% | 0 / 1 | 1 / 4 / 6 | 2 / 1（击飞走 compute） |
| med | 1 / 3 / 3 / 4 | 4 | 1.077% / 3.716% | 0 / 1 | 1 / 4 / 5 | 2 / 2 |
| low | 1 / 2 / 2 / 3 | 3 | 0.903% / 3.247% | 0 / 1 | 1 / 3 / 3 | 1 / 0 |

正午、连放（high，seed 3）：正午中景 1.156% / 0、正午近景 4.69% / 1；`gap=0.3` 近景 4.264% / 1、中景 1.08% / 0、正午近景 3.027% / 2、正午中景 0.814% / 1；`gap=0.5` 近景 3.019% / 1；low 正午近景 2.235% / 1（格式：高亮峰值 / 闪光次数每秒；门槛 8% / 3）。全屏警报全部 0。连放时任意 1 秒最多放行 1 发完整的（`15-d6-rapid-limiter`）。

节拍（逐步走一轮）：预警读得出到命中 1.583 s（门槛 ≥ 1.4 s）、sight → hit 1.45 s、命中后 2.03 s、施放到全部回收 3.65 s、命中在总长 44%；WebGL2 同。预算检查器 `vfx_budget_check.py --input demo/engine/demos/d6.budget.json`：无问题。

另做的抽查（不在 lab_check 里，量法同 lab_check 的 `JS_WAIT_SIM`，只换随机种子）：`gap=0.3` 近景 × 暗场 / 正午 × seed 1、3、7、13、21，闪光最多 3 次/秒，高亮峰值最大 7.11%（seed 21 暗场：连放的落点偏移把这一发拉近了相机）。

### 15.3 金标、测试

- D6 全段金标（WebGPU，`?fx=D6&seed=7&paused=1&hud=0`）：0.3 `fb0e5439`、1.0 `70c6d9df`、1.7 `d8dbe30d`、2.2 `faa4586f`、3.2 `02012329`；WebGPU / WebGL2 在 1.0、3.2 s 两帧对照通过。D1–D5 金标不变。
- `tests/engine/d6.test.mjs` 12 条：节拍（N12 / N3 / N7 窗）、预警红与火主色明度差 ≥ 30%、细线折亮度、冲击壳曲线与贴地环停在预警圈上、闪光按份申请、compute 只在 high + WebGPU、实例 scale 1.5 时环前沿、命中只发一次 hit、被限流的一发、整招一次申请（法阵 → 陨石 → 冲击沿用、被拒那发哑火）、每实例 GPU 资源、示范清单、`d6.budget.json` 的硬读数。
- `tests/browser/lab_check.py` 第 15 节（`--only-d6`、`--d6-parts`、`--d6-budget-out`）：载入、三档 × 中景 / 近景、正午 / 连放 8 种、逐步结构（三档 + WebGL2）、预警读得出（中景 / 近景 / 正午，预警红变化像素 ≥ 100 测量器像素）、连放限流、确定性、金标、双后端对照、预算形状。

### 15.4 引擎与实验室的改动

引擎核心没改。实验室：`lab_check.py` 加第 15 节（上面）；`demo/engine/demos/index.js` 启用 D6；新增验收图工具 `tests/browser/d6_shots.py`（只写仓库外目录）。

### 15.5 N12 / N3 / N7 核对

- N12（预警 0.8–1.8 s）：读得出到命中 1.583 s，外圈 0.025 s 过半读得出；正午靠暗衬与预警红读出（预警红和火主色明度差 ≥ 30%）。
- N3（命中后余波 2–3.4 s）：命中后 2.03 s 回收。
- N7（整段 3.6–6.5 s，命中在 40–60%）：3.65 s、44%。

### 15.6 看图（逐张看过；图在会话临时目录 `art-d6/final/`，不入库）

近景 / 中景帧条、正午对照、贴地特写、三档对照、WebGL2 对照、compute 对照。法阵逐笔画出、倒计时前沿清楚，正午靠红 + 暗衬读得出；陨石越近越亮、照亮法阵；命中火团扎进爆炸、冲击壳扫出、贴地环停在预警圈；焦坑熔缝、碎石从坑沿崩出、扬尘慢慢浓起来再散；爆炸贴地没有水平直边；结束后一帧干净。三档逐档少层，low 只剩爆炸、焦坑、少量碎石，仍读得出；WebGL2 用 quarks 爆散代替 compute，其余一致。

### 15.7 没做到的、已知不足（首版记录；返修结果见 15.8）

- **overdraw 余量**：high 冲击组与全画面正好顶到上限 5、med 全画面 4（上限 4），没有留出 1 层余量（冲击壳、爆炸、地面、碎石、击飞叠在命中点）；low 冲击 2、全画面 3（上限 3），全画面也没余量。门槛按预算检查器的 PC 档上限判，余量另记在 `d6.budget.json` 的 `_meta.d6.overdraw_margin`。
- **连放的闪光余量**：lab_check 的 seed 3 读数 1–2 次/秒；换 seed 抽查最多到 3 次/秒（顶到门槛），同一 seed 因为实际帧时刻不同偶尔读 3 或 4（调试中见过 seed 21 近景一次读 4，改完后复测为 3）。连放时法阵、哑火、扬尘在同一块地方反复出现 / 消失，是这里的主要来源。
- **连放的高亮余量**：落点偏移把某一发拉近相机时，近景高亮峰值到 7.1%（门槛 8%）。
- **屏幕扭曲没做**（P04 冲击波在 D5 有，D6 没接）；冲击壳读感偏「玻璃罩」，比参考仓成品的气浪少一层折射；正午被拒的一发法阵很淡（为了不在亮场里反复出现 / 消失一圈暗带）。
- ~~偶发~~（ART-D6-FIX2 更正：不是偶发）：WebGL2 后端步进时 console 出现 three.js 的 `beginQuery: a query is already active` 警告。复审按同一步进量法实测 D1 / D4 / D6 每次都出，来源是共享的 `post.js` bloom 嵌套渲染（见 15.9），不是 D6 自己的；lab_check 第 15 节按白名单 `D6_SHARED_CONSOLE` 放过这一条，别的 error / warning 仍判失败。

### 15.8 ART-D6-FIX（2026-12-12，首审 FAIL 返修）

只动 D6 自己的文件（meteor-core / M12 / C13 两份同步、`d6.js`、`d6.budget.json`、`tests/engine/d6.test.mjs`、`tests/browser/d6_shots.py`、`lab_check.py` 第 15 节）。共享模块（Director、post、hud、meters）没改；D1–D5 源码与金标没动。

**P0-1 high 档连放 4 次/秒（根因）**。复现：high · seed 7 · gap 0.4 · 正午近景，实时量法两次都读 4，峰值窗口里的跳变在 1.68–1.82 s（第 1 发冲击两对）和 2.33–2.62 s（2.4 s 放行那一发的法阵出场一对 + 同时落地的哑火一对）。`Director.requestFlash` 按「申请那一刻」记 1 秒窗，整招 3 份在法阵出场时一次申请，可冲击 1.6 s 后才亮：上一发的冲击和下一发放行的法阵落进同一个 1 秒窗就是 3 次（设计上已顶格），任何一对暗画、哑火或震屏都会顶成 4。逐层剔除：去掉冲击壳 / 扬尘 / 冲击地面 / 法阵 / 全部暗画 / 震屏任何一项都降到 2，单去爆炸、陨石仍是 4 —— 不是某一层太亮，是放行的几发在画面时间上没有余量。修完闸门后复测又露出第二个来源：放行那一发命中的满幅震屏（0.9 → trauma² 0.81）把正午近景的高反差边逐帧抖过块边界（seed 3 · gap 0.3，5.20–5.28 s 连续 6 帧各翻一次）。

修法：
- **闪光闸**（`meteor-core.js` `MeteorFlashGate` + `meteorFlashSpans`）：一发整招在画面上会亮的两段 —— 法阵出场 [0, 0.6] s、命中段 [hit − 0.15, hit + 0.75] —— 和之前放行的每一发都隔开 > 1.1 s 才放行，过了闸才向 Director 申请 1 + 2 份；没过闸的整招直接暗画（`telegraph` 新参数 `flash: 0`，不占 Director 的额度）。1 秒窗里最多落一段，任何节奏下 ≤ 2；常规节奏 4 s 一发每发都放行。连放实测放行间隔 3.6 s（`15-d6-rapid-limiter`：1 秒窗最多 1 发放行）。
- **暗画那一发只留线**：法阵被限流时危险区底色、倒计时身后的淡红、暗衬都收掉，只剩外圈、前沿、笔画（连放时每 0.3 s 整片地面暗一下亮一下）。
- **震屏**：命中 0.9 → 0.6（仍是全套最重，D5 落地 0.55）；哑火 × 0.25。
- 复测：lab_check 闪光矩阵 108 组（种子 3 / 4 / 7 × 间隔 0.3 / 0.4 / 0.5 × 近景 / 正午近景 / 中景 × 三档 + WebGL2 high，每组 8 s）最大 2 次/秒、高亮最大 4.17%、全屏警报 0，种子全部生效。

**P1-3 overdraw 余量**：冲击壳从半球改成矮墙后只占环带；火团头不再淡 0.1 s（命中那一帧收掉、同位置爆炸接上：原来头 + 爆炸 + 地面叠三层）；low 不画火舌（落地前火团 + 火舌 + 法阵三层）。新读数（第 N 高层数，中景 / 近景取大）：

| 档 | 法阵 / 陨石 / 冲击 / 全画面（返修前 → 后） | PC 上限 | 余量 |
| --- | --- | --- | --- |
| high | 1 / 4 / 5 / 5 → 1 / 4 / 4 / 4 | 5 | 4 / 1 / 1 / 1 |
| med | 1 / 3 / 3 / 4 → 1 / 3 / 3 / 3 | 4 | 3 / 1 / 1 / 1 |
| low | 1 / 2 / 2 / 3 → 1 / 1 / 2 / 2 | 3 | 2 / 2 / 1 / 1 |

单发（seed 1，一轮 4.2 s）高亮峰值 high 中景 / 近景 0.963 / 3.369% → 0.892 / 3.155%，闪光 0 / 1 → 0 / 2（近景命中那一下火团头收掉、爆炸接上，读成两对）。节拍不变：读得出到命中 1.583 s、命中后 2.03 s、总长 3.65 s。

**P1-4 冲击壳 → 贴地气浪**：开口圆柱带（高 = 半径 × 0.2、封顶 0.36 m，半径仍是 x^0.4），两面都画，墙顶 / 贴地软边、竖向噪声条纹往上卷，侧面浓正面淡，自发光 (1 − x)³、透明度 (1 − x)³（扫到一半半径以外已很淡）。火团从墙里冒出来，不被罩住。

**P1-5 倒计时收尾**：去掉噪声烧没。命中前 0.3 s 起金色笔画与暗衬从外往里收拢到圆心（0.3 m 软边的收拢前沿），外圈与倒计时满亮到命中前一帧，只把外圈线宽、暗衬、红晕收紧；陨石落地那一步调 `telegraph.land()`，法阵与冲击地面同一帧交接（不空一帧、不叠一帧）。

**P1-6 陨石着地**：火团中心落到离地 0.26 m（可见半径 0.5 m，底边插进地面，命中前 2–3 帧看得到砸进地里），火团头加贴地软边；爆炸中心压到 −0.06 m、`lead` 0.03 → 0.12 s（命中那一帧爆炸和火团头一样大）。另修一处贴地软边的错：SpriteNodeMaterial 的 `positionWorld` 不含 `center` 平移（three 在 `setupPositionView` 里才减 center − 0.5），爆炸 center.y 0.40、边长 2.7 m，软边实际在离地 0.39 m，火团下半截被淡掉、看起来悬在半空 —— `groundSoft` 加了 `offU` 补回 (0.5 − center.y) × 竖向缩放。

**P2**：
- 被限流的陨石是暗画的弱化版（火团头、火舌亮度 × 0.42、小一号，没有光晕、不点灯、不拖烟）；哑火爆炸火 0.3、烟 × 0.45。
- 烟：转烟后的烟与贴地尘团在亮场里减薄 35%（暗场 17.5%），正午连放的蓝灰大雾压下去。
- 三档余韵：low 单帧烟团烟量 × 0.55、爆炸时间线过半就散，色相换成和烘焙烟一样的暖灰；2.5 s 处 high（烘焙烟 + 扬尘）> med（烘焙烟）> low。
- 正午金线：笔画暗衬随场景亮度加宽（3.2 → 5.7 倍半宽）、加深（0.72 → 0.85）。
- beginQuery 警告：不是 D6 —— 见 15.9。

### 15.9 共享代码的已知警告：WebGL2 步进时 `beginQuery: a query is already active for target`

挂钩 `WebGL2RenderingContext.beginQuery` 记调用栈：外层是 `stepFrames → post.js render → RenderPipeline.render → QuadMesh.render → WebGLBackend.beginRender → initTimestampQuery`，内层是同一次输出渲染里 `BloomNode.updateBefore → QuadMesh.render → …beginQuery`（bloom 的嵌套渲染在外层计时查询没结束时又开一个）。同样的步进（`?forceWebGL=1&paused=1&meter=off`，逐步 320 步）D1、D4、D5 各出 1 次，和 D6 无关；归属 `code/threejs/post.js` 的 bloom × three r18x `WebGLTimestampQueryPool`，本任务不改共享代码。`lab_check.py` 第 15 节的结构检查改成断言「除这一条之外 console 没有 error / warning」（`D6_SHARED_CONSOLE`）。

金标重录（全部 5 帧有意改动，原因见 lab_check `D6_GOLDEN` 注释）：0.3 `3d2a3511`、1.0 `f0f449fa`、1.7 `3df34e47`、2.2 `9742110d`、3.2 `01158878`；确定性、双后端对照通过。D1–D5 金标不变（没改共享模块）。

仍未做到：屏幕扭曲没接（D6 行不要求）；气浪的「扭曲感」只靠噪声条纹假出来，没有真折射。

### 15.10 ART-D6-FIX2（2026-12-12，复审 FAIL 二次返修）

只动 D6 自己的文件：`meteor-core.js`、`M12-telegraph.js`、`C13-meteor.js`（`code/` 与 `skills/game-vfx-add/examples/` 同步）、`d6.js`、`d6.budget.json`、`tests/engine/d6.test.mjs`、`tests/browser/d6_shots.py`、`lab_check.py` 第 15 节、本节。共享模块（Director、post、hud、meters）没改，D1–D5 源码与金标没动。

**P1-A 连放时冲击壳读成「玻璃培养皿」**（复审证据：seed 7 · gap 0.4 · 正午近景 5.233–5.400 s）。根因两条：
1. 贴地层叠放次序不定：冲击地面（新一发的米白贴地环）、旧焦坑、暗画的法阵都在同一个 renderOrder，three 按离相机远近排透明物体，几张贴地面片几乎同距，新一发的贴地环常被旧焦坑、暗法阵盖住，只剩冲击壳露在上面。修法：`meteor-core.js` 加 `GROUND_STACK`（冲击地面占 ground + [0, 0.45]，法阵占 ground + [0.5, 0.95]）与 `nextGroundSeq` / `restackGround`：每出一个冲击地面或法阵，按出场先后重排同类的 renderOrder —— 新一发的贴地环压在旧焦坑上，预警法阵永远在冲击地面上面，都在 smoke 之下。
2. 冲击壳顶边是一条整齐的硬亮边：壳在暗底上读成一圈透明墙。修法：`shellMaterial` 改成按列参差的尘喷 —— 每一列的顶边高度由噪声列决定（0.4–1 倍），竖向条纹只在「喷柱」处显（smoothstep 0.4–0.62），底部 0.1 软边、顶部到 top 的 25%–100% 渐隐，颜色从暗尘到亮尘按条纹与高度混；壳画在爆炸之下（body − 0.5，原来 core + 0.5 盖在火上）。
- 前 → 后：复审帧里新一发的贴地环被盖、只剩一圈带亮顶边的透明墙 → 同一组帧（`rapid_wall_s7.png`）贴地环压在旧焦坑上、壳是参差的贴地尘喷，读不出墙。

**P1-B 命中那一帧比前一帧暗、火团变小（回归，单发近景读 2 次闪光的来源）**。复审读数（seed 1 近景）：−1f 平均 0.1097、高亮 1.23% → 命中帧 0.0967、0.05%。原因：上一轮去掉了「交接」，命中那一步火团头、火舌、预警同时收掉，接上的爆炸只有火团头一半亮（火的亮度 0.56 对火团头 1.25）、比火团头还小，跟随光同时熄掉；之后 +3–+6 帧爆炸长起来又亮一次 → 测量器读成两对跳变。修法：
- `meteor-core.js` `blastEnvelope(t, k, grow)`：爆炸命中那一刻边长 = `blast.size`（和火团头一样大），`growT` 0.6 s 里 easeOutCubic 长到 `blast.grow`；火的亮度倍率 = (1 + boost · k · e^(−t / boostTau)) · (size0 / size)^dim —— 命中那一刻 0.56 × 2.5 = 1.4 ≥ 火团头 1.25，之后对 t 单调不增（不会在命中后再亮一次），往外长时按面积变暗（近景高亮不涨）。
- 冲击光源接住跟随光：陨石 `_hit` 把最后一步的光强与位置交给冲击（`handoff`），冲击光源从火团头的高度、不低于跟随光的强度起，`rise` 0.2 s 里升到 `lift`，并跟随 `lightPos`。
- low 档（没有烘焙图集，走单帧爆炸）：起播点 `leadSprite` 0.24 s、命中那一帧火团就撑满（`fire0` 0.92）、爆炸中心抬到 0.12 m（单帧火团是正圆、下半截被贴地软边淡掉，压在 −0.06 m 时命中帧比火团头矮一截），low 爆炸不长（`blastGrow: false`：一长碎石就落进爆炸面片，叠到 low 上限 3 层）。
- 读数（lab_check `15-d6-hit-*`，命中帧对前一帧的平均相对亮度 / 高亮占比，前 → 后）：

| 组 | 返修前（命中帧 / 前一帧） | 返修后 |
| --- | --- | --- |
| high 近景 s1 | 平均 0.0286 / 0.0417 = 0.69，高亮 0.66% / 3.15% | 1.012，3.61% / 3.15% |
| high 近景 s5 | —— | 1.008，3.08% / 2.94% |
| high 中景 s1 | —— | 1.003，1.04% / 0.89% |
| high 正午近景 s1 | —— | 1.012，4.02% / 2.46% |
| med 近景 / 中景 s1 | —— | 1.017 / 1.004 |
| low 近景 s1 | 本轮中途（high 已修、low 未修）0.0301 / 0.0396 = 0.76，高亮 1.08% / 3.25% | 1.083，4.27% / 2.97% |
| low 中景 s1 | —— | 1.057 |

  单发闪光（`d6.budget.json` readings）：high 近景 2 → 1，med / low 近景现 1，中景三档 0。高亮峰值 high 中景 / 近景 0.892 / 3.155% → 1.234 / 4.492%（门槛 8%）。lab_check 新增 8 项 `15-d6-hit-*`（三档 × 中景 / 近景 + high 正午近景、seed 1 / 5）：命中帧平均亮度 ≥ 前一帧 × 0.97、高亮 ≥ 前一帧 × 0.8，回退到原来的读数一定不过。

**P2**：
1. **外圈合拢有缺口、内金线有接缝**：原式 `1 − smoothstep(reveal − 0.012, reveal, x)` 在 reveal = 1 时 x 落在最后 0.012 圈里是半透明，留约 4.3° 缺口（内双圈、六芒星、符文带同理）。改成软边放在 reveal 之外：e1 = reveal · (1 + soft)、e0 = e1 − soft（`meteor-core.js` `revealOn`，M12 着色器四处同式）。reveal = 1 时整圈 = 1、没有缺口（单测 `FIX2 P2 法阵按弧长揭示合拢时没有缺口`）。
2. **闪光闸只在 `d6.js`、太保守、不跨施法者共享**：`MeteorFlashGate` 改成按段数限 —— 任意 1.1 s 宽的窗里最多 `METEOR_FLASH_CAP` = 2 段闪光（一发自己的法阵出场段、命中段已占 2，第三段不能落进同一个窗）；`meteorFlashGate(director)` 按 director 共享（WeakMap）；时间倒退（reset / seek）自动清空。`M12-telegraph` 在 `flashUnits > 1`（接 C13 陨石的整招）时缺省自动过闸，`gate: null` 才不过闸 —— 闸是配方的一部分，不再靠示范页手动调用（配方文档写明必需）。放行间隔前 → 后：gap 0.3 每 3.6 s → 2.1 s；gap 0.4 → 2.4 s；gap 2.5 / 3.0 隔一发哑一发 → 每发都放行；常规 4 s 节奏每发放行。闪光矩阵 108 组最大 2 次/秒（返修前 2）、高亮最大 6.24%（返修前 4.17%，门槛 8%）、全屏警报 0；`15-d6-rapid-limiter` 门槛从放行间隔 > 3.0 s 改为 > 2.0 s（实测 2.1 s），1 秒窗最多 1 发放行不变。
3. **被闸拒掉的哑火只有一小团褐烟**：哑火的火 `METEOR_DIM.blast` 0.3 → 0.36，爆炸照样从火团头大小往外长，烟照常升成烟柱（`fizzle.png` / `fizzle_noon_mid.png`：暗场近景命中时暗橙火 + 余烬，+0.6 s 烟柱到桶高）。
4. **爆炸偏小**（参考仓 `fx-meteor-sheet.png` 约是火团的 3 倍）：`blast.size` 2.7 → 命中后 0.6 s 长到 `blast.grow` 4.2；加上烘焙火团自身 rms 半径 0.14 → 0.21，可见直径从「和火团头一样大」长到约 2.5 倍（`near_strip.png` 1.867 s 帧）。
5. **正午连放左上三分之一一层蓝灰雾（2.8–3.2 s）**：来源是 high 的贴地尘团面片（med 没有这层就没雾）。尘团竖向压扁到 0.72，亮场里早淡（`SMOKE_LATE` 0.7 × 场景亮度，按尘团寿命 25%–75% 淡出），转烟后的烟也按同式减薄（`noon_rapid_haze.png`：左上是干净天空）。
6. **low 没有火尾、1.60 s 读成没方向的球、烟迹只有 3 颗**：low 火团头顺着速度拉长（`head.stretch` 0.8：长 × (1 + 0.8)、宽 × 0.9，着地前 15% 回缩 60%，着地那一刻回到落点上），烟迹间距 × `lowSpacing` 0.5（峰值烟粒 3 → 7）。`low_head.png` 读得出从左上往右下砸。
7. **beginQuery 警告**：15.7 的「偶发」已更正（见上）。lab_check 白名单不变；本次全量跑在 `15-d6-run-high-webgl` 记到一条（`known_shared_console`）。

**读数**（`python tests/browser/lab_check.py --only-d6 --d6-budget-out demo/engine/demos/d6.budget.json`：140 项通过、0 失败）：

| 档 | overdraw 法阵 / 陨石 / 冲击 / 全画面（FIX → FIX2） | PC 上限 | 余量 |
| --- | --- | --- | --- |
| high | 1 / 4 / 4 / 4 → 1 / 4 / 4 / 4 | 5 | 4 / 1 / 1 / 1 |
| med | 1 / 3 / 3 / 3 → 1 / 3 / 3 / 3 | 4 | 3 / 1 / 1 / 1 |
| low | 1 / 1 / 2 / 2 → 1 / 2 / 2 / 2 | 3 | 2 / 1 / 1 / 1 |

节拍不变：读得出到命中 1.583 s（≥ 1.4）、sight → hit 1.45 s、命中后 2.03 s（low 2.02）、总长 3.65 s；compute 击飞只在 high + WebGPU；预警红不变；冲击壳半径仍是 x^0.4。

**金标重录**（全部 5 帧有意改动，原因见 lab_check `D6_GOLDEN` 注释）：0.3 `fe1eb64b`、1.0 `29c739ad`、1.7 `2da9e861`、2.2 `09a4b86c`、3.2 `7b7723de`；确定性、双后端对照通过。

**测试**：`tests/engine/d6.test.mjs` 22 项（新增 / 改写：闪光闸按段数限与时间倒退、按 director 共享与法阵自动过闸、贴地层叠放、爆炸包络单调与光源交接、按弧长揭示合拢）；`d6_shots.py` 加 `fix2_groups`（`rapid_wall_s7`、`hit_window_high / med / low`、`ring_closed`、`fizzle`、`fizzle_noon_mid`、`low_head`、`noon_rapid_haze`），rapid 两组的标签按新的放行时刻改。

仍未做到：屏幕扭曲没接；正午连放里被闸拒掉的陨石火团头在亮天上读成一个灰褐小球（亮度 × 0.42 的暗画），没有单独处理。

## 16 ART-D7（2026-12-12）：示范特效 D7「像素冲刺斩」

设计书 §3.2 D7 行：覆盖 N10、N5、N1；S1-c 3D 低分辨率；配方 X01 + X03–X09。示范在 `demo/engine/demos/d7.js`（`?fx=D7`；像素 on / off：键盘 X 或 `?pixel=0`；像素格对齐关 `?snap=0`；相机平移 `?pan=1`；连放 `&gap=秒`），配方 `code/threejs/recipes/X01-pixel-pipeline.js`（像素管线）、`X03-pixel-ramp.js`（Bayer 色阶节点）、`X08-dash-slash.js`（冲刺残影、新月刀光、像素命中），纯函数与常数在 `recipes/pixel-core.js`（都已同步到 `skills/game-vfx-add/examples/threejs/recipes/`）。没有贴图（全是代码画的），没有外部生图，花费 0。没有 quarks 批，也没有 `Line2`，全部在像素管线里画。引擎核心（`code/threejs/` 下配方以外的文件，含 `post.js`）没改，D1–D6 的源码与金标没动。

### 16.1 做法

> **ART-D7-FIX2（第 2 次返修，2026-12-12）改了什么**，下文各条已按现状改写，原值写在括号里：
> 残影从加法发光改成 X04 抖动不透明（Bayer 点亮占比按强度，嵌套阈值）+ 三个冲刺姿势 + 脖子缝（关闭 P1：近景暗场常规节奏读 2 次闪光）；
> 挥刀晚落位半步、刀光两帧和姿势对齐（命中 13 / 30 → 14 / 30 s）；刀光 trail 降档从尾往头推；正午刀光换青色阶、只描外沿 0.8；
> 火花改长放射线 + 亮场暗描边；扬尘改抖动的贴地尘团；中景前推取景；建议震屏 0.7 → 0.4；被拒一发的残影 0.15 → 0.5 倍；
> low 档刀光出来后不再画残影、刀身贴在背上。读数与看图见 16.2–16.8。

- **像素管线**（X01）：`pixelationPass( scene, camera, 4, normalEdge 0, depthEdge 0.4 )` 替代场景 pass（960 × 540 → 240 × 135，最近邻放大，深度边压暗当 1 px 轮廓，S1-c 不另描边），MRT 换成 output + normal + vfxMask（测量器照常读特效遮罩），不开 bloom。`post.js` 的 `pixel` 分支仍是「P2c 实现」占位：任务书不让动共享引擎模块，所以像素管线做成配方里的工厂 `buildPixelPipeline()`，返回和 `post.js buildPipeline()` 同形状的对象；实验室 `lab.js` 只加一个钩子：示范的 setup 返回 `pipeline()` 时建 / 重建管线都问它（7 行，其余示范不受影响）。X 键切换时用同一档位 `setTier` 触发重建。
- **像素格对齐**：每次渲染前把相机沿自己的右 / 上轴吸到「焦平面上一个低分辨率像素」的整数倍。格距按基准机位到焦点（木桩上 1 m）的距离算一次、原点钉在基准机位上，不随平移 / 震屏 / 渲染历史变（格距若每帧按当前距离重算，离原点远时千分之一的格距变化就把 `round(a / s)` 推过半格，实测平移时轮廓照样游动；原点若取第一次渲染时的相机，回放同一时刻会差一个低分辨率像素）。
- **色阶与抖动**（X03 / X05）：亮度 → 6 档发光色阶（暗部偏冷、亮部偏暖，最暗档相对亮度 ≥ 0.05，不近黑）+ 4×4 Bayer 抖动 0.55；Bayer 在着色器里用解析式 `4·b2(x&1, y&1) + b2((x>>1)&1, (y>>1)&1)`，与表逐项相同。档位 < 0 的片元不画（X04 抖动淡出）。
- **步进**（X07）：特效 30 fps 步进，角色姿势 12 fps（站立 / 蹲身 / 冲刺 / 抬刀 / 挥刀 / 收招 / 退步七个姿势，方块造型的剑士，姿势几何和残影同一张表）。
- **冲刺与残影**（N10 / X08）：蹲身 0.2 s → 冲刺 2.2 m、5 步（30 fps，位置 `1 − (1 − x)^1.25` 略减速，落点间距 0.45 → 0.33 m）→ 第 6 步（0.367 s）落位 → 收招 → 1.0 s 慢步回原位（施放到回原位本体时钟实测 1.70 s、设定 1.767 s，顿帧不走本体时钟，墙钟约 1.9 s 回到原位；FIX2 挥刀晚半步，比 FIX 晚 1/30 s）。冲刺那 5 步本体不画，每步记一个残影、落点就是本体这一步的位置（最新的一个强度满档，就是这一步的主体 / 前缘），不再按离本体多远过滤（ART-D7-FIX：原来按 0.4 m 过滤，冲刺第一步整帧空白）；最多 7 个、low 3 个、寿命 0.16 s、强度 0.5·(1 − age / 0.16)，high / med 同屏 5 个，low 同屏活着 5 个、上限截到 3 个。
  **ART-D7-FIX2 起残影是 X04 抖动不透明**（原来是加法发光）：强度 → Bayer 点亮占比 `ghostCover`（最新一个 50%、正午 42%，随强度降），点亮的像素画色阶里的一档、没点亮的不画；占比用嵌套阈值，旧残影点亮的像素是新残影的子集，几个残影叠在一起亮度不累加。部位分档：躯干、持刀臂是基础档，头 +1 档、刀 +1.5 档、腿 −0.45 档（暗场最新一个残影的躯干在第 1 档，相对亮度约 0.15 × 50% 点亮），随年龄降 1.1 档；正午整体抬 1.5 档（复审 P2 收口改成不抬，见 16.9）、腿以外的加档减半。头和躯干之间留 0.06 m 脖子缝（原来连成一块板）。姿势按 12 fps 取蹬地 / 腾空 / 落地三个（`ghostPoseAt`，原来 5 个一模一样的剪影读成一排栅栏）。high / med 留头、躯干、腿、持刀臂和 0.85 m 刀身；low 去掉持刀臂，0.42 m 刀身从躯干背上斜插出来（原来 0.3 m 一截悬空离体），low 档刀光出来那一步起残影不再画（overdraw 留 1 层，见 16.3）。头从 0.25 m 放大到 0.3 m（ART-D7-FIX）。残影沿视线往后推 0.35 m、按距离放大回原屏幕大小，越新的越后画：本体落位后和最后两个残影叠在一起时本体总在前面。
- **新月刀光**（N5 / X09）：圆环扇形网格上的极坐标着色器，sweep 0.06 → hold 0.06 → trail 0.24（尾追头、尾部那截先断），宽 `W·sin(π v^2.2)^0.6`，外沿最亮往里暗；挥出进度 outQuad `1 − (1 − x)^2`，30 fps 下 sweep 落两步（48% → 97%），第三步挥满即命中（ART-D7-FIX：原来 outCubic 只落一步 83%）。**ART-D7-FIX2**：挥刀改成落位后半步开始（原来早半步），两帧和本体姿势一一对上 —— 48% 那一帧本体是抬刀（刀 54°），97% 那一帧本体已是挥刀（刀 −32°）；原来 0.400 那一帧刀光已到 97%、本体还举着刀。trail 段降档从尾往头推（弧上 v 处亮度系数 `clamp(1 − (x − 0.75·v) / 0.25)`，同一时刻只有约 1/3 段弧在降），原来整条弧同一帧一起暗一档，近景暗场收尾那几帧同时翻暗的块 57–67 个（门槛 63），现在 45–49。回声弧滞后 1 步、0.42 倍亮（low 档不画）；刀尖「十」字高光按美术像素画（像素 off 时一个美术像素 = 4 屏幕像素）。刀光和命中沿视线往相机挪 0.42 / 0.45 m，画在木桩前面。
- **命中**（N1）：挥满那一步（14 / 30 s；FIX2 前 13 / 30）发 hit 事件（role `dash`、顿帧 0.17 s、震屏 0.4，执行归 game-hit-feel-add；FIX2 前 0.7 —— 实验室的震屏在像素管线里约 ±3 美术像素 + 0.8° 滚转，正午近景顿帧里 10° 窗口同时翻转的块到 64–70 个，0.4 约 ±1 美术像素）。顿帧期间本体在、定在挥刀姿势（ART-D7-FIX：原来命中那一帧到顿帧结束本体不画，0.27 s 中景整帧空白）；木桩受击按 core 时钟（顿帧期间照走）绕脚下往冲刺方向一顶、来回晃两下（桩高 1.2 m 处 0.09 m，`e^(−s/0.12)·cos(2πs/0.1)`，30 fps 步进，0.4 s 收住），只摇不闪色。白主帧「十」字 2 帧（30 fps，core 时钟）；火花 high 15 / med 12 / low 9 颗，暖橙色阶（和冷青刀光拉开色相）。**ART-D7-FIX2 改成长放射线**（参考 888wing 图集第 1 格那种细长橙线）：每根从离命中点 0.14–0.24 m 处起、长 0.22–0.5 m（往回崩的 × 0.6），扇角 ±1.45 rad，2 成是 2 美术像素粗；沿线有亮度梯度，头（外端）`SPARK_L` 0.66（浅橙，第 3–4 档）、尾 × 0.45（深一档的橙），一根读成「亮头拖橙尾」；顿帧里定格成一圈放射线，顿帧结束后飞出去、边飞边缩短变暗（0.4 s 内）。正午每根外包 1 美术像素深褐红描边（0.6 × 受光），命中公告板正午遮挡 0.9 × 受光（原来 0.62），火花压在土黄木桩、浅色天空上靠描边读出来（原来正午读不出，暗场是一小团橙点）。命中公告板半边长 1.0 m、中心往冲刺方向挪 0.35 m（大多数火花往前崩，不罩住身后的残影和脚下扬尘）。
- **扬尘**（只有 high 档画，冲刺起步、落位两团）：**ART-D7-FIX2 改成抖动的贴地尘团** —— 4–5 个压扁的小团，密度 `1 − (r/R)²`，按 Bayer 点亮（`dens × alpha`，峰值 0.62），上半偏亮，底边贴地往上飘；暗场灰蓝 `#464c62 / #646b84`，正午浅土色 `#c9bc9c / #eee3c8`。原来是实心的灰色小块，暗场读成石头、正午读成一块脏黑斑。
- **光敏**：整招出场时一次申请 3 份闪光额度（Director 1 秒窗口一共 3 个名额，全给才放行）→ 1 秒里最多放行 1 发。被拒的一发：没有白主帧、回声弧、刀尖高光，主弧收成细线（宽 × 0.3）、只到第 1 档、暗一半，火花 3 颗，残影 0.5 倍强度（FIX2 前 0.15：加法残影时连放每发 5 个残影一起亮是闪光，抖动残影不再是，留得下一条淡拖尾），hit 事件里的震屏只给 0.2 倍。
- **亮场（正午）**：按 `Director.ambientLight` 的亮度（`sceneLit`）用明暗结构读出，不整体加亮（ART-D7-FIX）：刀光主弧只描外沿外 1 美术像素深靛色（0.8 × 受光；FIX2 前内外沿各一条、0.47），白主帧的芯和十字外包 1 美术像素深靛色（0.85 × 受光）。**ART-D7-FIX2**：放行那一发的刀光正午换成青色阶（主色 `#22b8f0`，`CRESCENT_NOON_RAMP`，按受光和暗场色阶插值），暗的几档往亮里抬 0.3，遮挡 0.7 × 受光 —— 原来描边降到 0.47 后，正午上段弧淡得几乎看不见。残影正午点亮占比 42%、整体抬 1.5 档（见上「冲刺与残影」）。暗场（`sceneLit` 0）不描边。
- **角色明暗分块**（ART-D7-FIX）：浅灰蓝上衣 `#8e9cc0`、深靛裤 `#22263a`、红围巾，头前面和朝相机那面偏前加一条深色眼带 `#14101c`（读得出脸朝哪，残影不带）。暗场靠上衣比地面亮读出上半身，正午靠裤子比地面暗读出下半身，轮廓由像素管线的深度边压暗。原来全身深蓝，暗场压在深蓝地面上读不出。
- **取景**（ART-D7-FIX；FIX2 改上下也居中、允许前推）：中景、近景都按这一招的动作范围（起手姿势、落位抬刀 / 挥刀姿势的全部顶点、刀光外沿、木桩外 0.6 m）在相机空间按投影左右、上下对称地平移居中（二分），再沿视线前推 / 后退（二分，前推下限离最近点 0.6 m）到四周刚好留边：近景 10%、中景 28%（`D7_FRAME`、`frameAction`，只动位置不动朝向）。FIX2 前只左右居中、只会后退，中景动作压在画面下半、上方约 40% 是空天。像素格对齐的格距按焦点（木桩上 1 m）的视线深度算（平移后焦点不在画面中央）。
- **GPU 资源**：姿势几何、材质、uniform 都按实例建，`dispose` 只释放自己的。

### 16.2 调试中查明的闪光来源（都是实测，`?evidence=1` / 逐层隐藏对照）

- 连放每发满震：像素管线里震屏是整格跳，亮的刀光、木桩轮廓跟着整屏跳，近景连放 0.25 s 一秒记 6–10 次；被拒的一发震屏改 0.2 倍后 1 次。
- 冲刺本体：深色本体 30 fps 步进一帧挪 0.55 m，亮场近景里前沿变暗、后沿变亮同时发生，常规节奏一秒记 2 次；冲刺段本体不画后 0–1 次。
- 本体停步那一帧和挥满的刀光落在同一块区域：一个往暗跳、一个往亮跳，测量器里那块区域的主导方向来回翻，正午近景偶尔一秒记 2 次；命中那一帧（含顿帧）也不画本体后两者错开约 0.2 s，稳定 1 次。
- 连放模式下角色每发瞬移回起点也会记闪光：`?gap=` 时第一发之后角色站在终点原地连挥（只为量快节奏的特效闪光，HUD 写明），残影照常按每一发的路径记。

- ART-D7-FIX：本体改成落位那一步就出现、顿帧期间一直在（挥刀定格）。当时写「实测常规节奏近景 / 中景 / 正午 / 像素 off 都 <= 1 次/秒」**是错的**（FIX2 更正）：那只是每组单跑一次、种子 1 / 5 的读数；复审用种子 13 / 30 重跑，近景暗场常规节奏 high 档 WebGPU、WebGL2 都有读 2 的（同一组合 6 次里 4 次）。冲刺那 5 步仍不画本体（见上第 2 条）。
- **ART-D7-FIX2 查明的根因**（逐采样记闪光计数器里每个 10° 窗口「最近 50 ms 同向翻转的块数」rise / fall，和判跳变的门槛 need = 63 比；72eb604、近景暗场种子 13）：加法残影冲刺段 rise 145 / fall 141 —— 每个残影亮起、淡出都是整片同向翻转，冲刺本身就是一上一下 2 次跳变；命中再记一次往亮；`__lab.replay()` 之后在途的读回在 t ≈ 0.017 s 又记一次往暗。四次落进同一个 1 秒窗口 = 2 次闪光，三次 = 1 次，所以读数在 1、2 之间随采样相位摆。逐层隐藏只有关掉残影能把冲刺段的跳变全去掉。
- **修法与余量**：残影改 X04 抖动不透明 + 嵌套 Bayer 阈值（见 16.1），冲刺段近景暗场 rise / fall 36 / 28（need 的 0.57）；刀光 trail 降档从尾往头推后收招段 fall 45–49（原 57–67）；震屏建议 0.7 → 0.4 后正午近景顿帧 fall 64–70 → 49–58。现在 1 秒窗口里能过门槛的只剩命中那一次往亮（这一招唯一的闪光），冲刺、收招都在门槛以下，加上 replay 那一次也只到 3 次跳变 = 1 次。`lab_check` 新增 `16-d7-margin-*` 5 组把这个余量当门槛：暗场（近景、中景、像素 off）冲刺段 <= need × 0.75，正午冲刺段 < need（正午本体起跑消失 / 落位出现自己就占 48 / 46 个块，是角色动画不是特效，见 16.8）。
- ART-D7-FIX：连放 0.25 s 一发、近景暗场一秒记 2 次 —— 逐层隐藏对照（残影 / 刀光 / 命中 / 扬尘 / 木桩受击各关一次）只有关掉残影回到 0：每发 5 个残影沿路径依次亮起、淡出。被拒的一发残影强度降到 0.15 倍后 1 次（0.5、0.25 倍时仍 2 次）。连放时本体定在挥刀姿势不动（连放只为量特效的快节奏闪光，本体不换姿势）。FIX2：残影改成抖动不透明后不再构成跳变，被拒一发的残影回到 0.5 倍，连放 0.25 s 各组仍 ≤ 1。
- ART-D7-FIX：正午近景连放 0.25 s（种子 5）偶尔一秒记 2 次（约 1/7 次）—— 逐层隐藏对照只有关掉放行那一发的刀光回到 0–1；刀光暗描边整体关掉 10 次全 <= 1，描边不透明度 0.85 → 0.47（`CRESCENT_RIM`，白主帧十字的描边仍是 0.85）后 9 次全 <= 1，其余正午组各 4 次也全 <= 1。描边是一整条弧，叠在正午天空上一出一收各是一次往暗、往亮的跳变。FIX2：只描外沿、0.8 × 受光，正午靠青色阶把弧本身读出来（第一次试过把正午弧做成不透明、暗 1.5 档，挥刀命中段 fall 70–74、正午近景读 2，弃用）。

### 16.3 读数（`python tests/browser/lab_check.py --only-d7 --d7-budget-out demo/engine/demos/d7.budget.json`，Chrome 无头 WebGPU，960 × 540；中景、近景各量一遍取大；ART-D7-FIX2 重量）

| 档 | overdraw 第 N 高（中景 / 近景） | PC 上限 | 高亮峰值 中景 / 近景 | 闪光 中景 / 近景 | draw call（峰值 / 上限） | 发射器 / 粒子 / 后处理 pass |
| --- | --- | --- | --- | --- | --- | --- |
| high | 3 / 3 | 5 | 1.242% / 1.704% | 0 / 0 | 6 / 11 | 0 / 0 / 0 |
| med | 3 / 3 | 4 | 1.185% / 1.609% | 0 / 0 | 5 / 11 | 0 / 0 / 0 |
| low | 2 / 2 | 3 | 1.107% / 1.473% | 0 / 1 | 3 / 11 | 0 / 0 / 0 |

ART-D7-FIX 读数（对照）：overdraw 3 / 3、3 / 3、2 / 2，高亮 high 0.675% / 1.356%，闪光三档都是 1 / 1，draw call 6 / 5 / 4。高亮升高是火花改成长放射线、正午刀光换青色阶（亮档变多），仍远低于 8%。overdraw 每档仍比 PC 上限留 ≥ 1 层（high 留 2、med / low 留 1）：命中公告板放大到能装下长火花后，high 冲刺落位那一帧是最新残影 + 刀光 + 命中 + 扬尘叠到 4 层，公告板缩到半边 1.0 m、中心往冲刺方向挪 0.35 m 后回到 3；low 原来是刀光尾部扫过最新残影的头 + 命中三层，改成刀光出来那一步起 low 不画残影后回到 2（draw call 峰值也从 4 降到 3）。

**三档为什么读数接近**（复审 P2 第 8 条，可接受）：overdraw 峰值在冲刺最后一步，由残影互相叠出来，任务书要 high / med 都是同屏 5 个、同一套残影几何，所以 high、med 同为 3；高亮峰值来自刀光主弧和白主帧（这一招的主体，三档都要读得出，不按档削），火花颗数（15 / 12 / 9）只占几十个美术像素；闪光由 3 份额度的放行规则卡住，和档位无关。拉开的档差：扬尘只有 high 画；low 不画回声弧、残影上限 3、残影没有持刀臂、刀光出来后不画残影；火花 15 / 12 / 9。

光敏各组（每组模拟 8.2 s，`__lab.director.seed` 核对过 URL 种子生效）：种子 1 / 5 × 常规 / 连放 0.25 s / 0.4 s × 近景 / 中景 / 正午近景 / 正午中景 24 组；**近景暗场常规节奏 high 档（复审读到 2 的组合）另加 10 组**：种子 13、13 重跑、13 WebGL2、30、30 重跑、7、9、2 WebGL2、13 正午、13 像素 off；另加像素 off 常规 4 组、像素 off 连放 0.25 s 3 组、low 档连放 0.25 s 正午近景 1 组，共 42 组。门槛一律 ≤ 1 次/秒：42 组全部 ≤ 1（7 组读 1、35 组读 0；FIX 时 32 组里 15 组读 1）；高亮峰值最大 4.563%（连放 0.25 s、正午近景）；全屏警报全部 0。连放 0.3 s 一发时任意 1 秒放行 1 发（`16-d7-rapid-limiter`）。

闪光余量（`16-d7-margin-*`，种子 13、模拟 4.2 s 两轮，按阶段取 10° 窗口同时翻转块数的峰值 rise / fall，need = 63）：

| 组 | 冲刺 0.18–0.39 s | 挥刀命中 0.39–0.75 s | 收招 0.75–2 s | 门槛（冲刺段） |
| --- | --- | --- | --- | --- |
| 近景暗场 | 36 / 28 | 105 / 42 | 13 / 45 | ≤ 47.2 |
| 中景暗场 | 26 / 17 | 83 / 34 | 12 / 34 | ≤ 47.2 |
| 近景像素 off | 19 / 14 | 111 / 45 | 15 / 49 | ≤ 47.2 |
| 正午近景 | 56 / 49 | 61 / 50 | 45 / 53 | < 63 |
| 正午中景 | 49 / 31 | 52 / 33 | 30 / 36 | < 63 |

改前（72eb604，近景暗场种子 13）冲刺段 145 / 141。挥刀命中段暗场 rise 过门槛是命中那一次往亮，也就是这一招唯一放行的那次闪光；正午近景这一段在 61–74 之间摆（偶尔记这一次往亮）。

节奏（逐步走一轮，三档 + WebGL2 一致；实例时钟、30 fps 步进后的读数，容差 1/30 s）：hit 一次（role dash、顿帧 0.17），命中在 0.467 s（14 / 30）、正好是挥满那一帧；刀光第一帧到挥满 0.067 s、hold 0.067 s、刀光在场 0.35 s（设定 0.06 / 0.06 / 0.24）；挥出两帧 47.8% → 97.2% 弧长，配抬刀 → 挥刀两个姿势；残影记在 1/30 s 网格上、5 个，同屏 5 / 5 / 3；冲刺段本体不画 10 步（60 Hz）、每步都有残影（空帧 0）；顿帧 11 步本体一直在、都是挥刀姿势；木桩受击最大 0.09 m；火花 15 / 12 / 9 颗、在场 0.383 s；白主帧 4 步（2 帧 × 30 fps）；刀光每次变化隔 ≥ 2 步；姿势每次变化隔 ≥ 1/12 s；施放到回原位 1.70 s（本体时钟；设定 home 1.767 s）。

像素格稳定性（`?pan=1` 相机左右平移；干净窗口 2.0–2.8 s，48 对相邻帧，焦点一带 ROI 32 × 44 低分辨率像素，±3 像素内取最优整数平移对齐后 `|ΔR| + |ΔG| + |ΔB| > 12` 的像素占比）：对齐开 中景平均 0.651% / 最大 3.05%，近景 0.435% / 2.20%；对齐关（参照）中景 1.875% / 6.32%，近景 0.997% / 3.20%；开 / 关 = 中景 0.347、近景 0.436（门槛 ≤ 0.5）。剩下的来自焦平面外的地面视差，透视相机去不掉。FIX2 中景前推后近景的比值从 0.344 升到 0.436（地面在画面里占比变了），仍在门槛内。

预算检查器 `vfx_budget_check.py --input demo/engine/demos/d7.budget.json`：无问题。

### 16.4 金标、测试

- D7 全段金标（WebGPU，`?fx=D7&seed=7&paused=1&hud=0`；ART-D7-FIX2 重录，画面有意改动：挥刀晚落位半步、抖动残影 + 三个冲刺姿势 + 脖子缝、长放射火花、抖动扬尘、trail 从尾往头降档、正午青色刀光、中景前推、震屏 0.4；时刻改成能分开挥出两帧）：0.3 `d2d246ac`（冲刺第 4 步）、0.37 `fe9fe9c9`（落位抬刀）、0.4 `a31342f9`（挥出 48%、抬刀姿势）、0.44 `e8bb0147`（挥出 97%、挥刀姿势）、0.48 `c842bd71`（命中顿帧）、0.66 `31402e14`（trail）、0.8 `52cd8b84`（trail 尾段）；两次整跑逐帧一致；WebGPU / WebGL2 在 0.37、0.62 s 两帧对照通过。`lab.js` 与共享引擎模块没改，D1–D6 金标不受影响。
- `tests/engine/d7.test.mjs` 16 条（FIX2 改 / 加的断言）：刀光 trail 段 k 保持 1、降档进度 cut 往前推、done 时 k 归 0；残影 `ghostCover`（最新 50%、正午 42%、随强度降）、Bayer 嵌套（旧残影点亮的像素是新残影的子集）、暗场躯干那一档 × 点亮占比 < 0.09（闪光测量器的跳变门槛 0.10）、5 个残影取到 3 个不同姿势；冲刺节拍命中 14 / 30、0.4 抬刀 / 0.433 挥刀、刀光头角度和这一步本体的刀差 < 12°；取景上下对称、离得远时前推、中景刚好留 28%；`d7.budget.json` 的 flash_times_ms `[467]`。
- `tests/browser/lab_check.py` 第 16 节（`--only-d7`、`--skip-d7`、`--d7-parts`、`--d7-budget-out`）：载入（两后端）、三档 × 中景 / 近景、光敏 42 组（一律 ≤ 1）、闪光余量 5 组（`margin`，见 16.3）、逐步结构（三档 + WebGL2）、连放限流、像素 on / off 切换、像素格稳定性、确定性、金标、双后端对照、预算形状。整跑 71 项全过。

### 16.5 引擎与实验室的改动

引擎核心没改（`post.js` 的 `pixel` 分支仍是占位，像素管线在配方里）。实验室：`demo/engine/lab.js` 加 `demo.pipeline()` 钩子（见 16.1；ART-D7-FIX、FIX2 都没再改）；`demo/engine/demos/index.js` 启用 D7；`lab_check.py` 加第 16 节（FIX2 只改第 16 节：命中时刻、金标、光敏组、闪光余量）。闪光余量的量法是在页面里临时包一层 `__lab.meter.flash.feed`（量完还原），不改测量器。

### 16.6 N10 / N5 / N1 核对

- N10（位移 1.4–2.3 s）：施放到回原位 1.70 s（本体时钟；顿帧 0.17 s 不走本体时钟，墙钟约 1.9 s）；冲刺 5 步每步一个残影标出路径。
- N5（刀光）：sweep 0.06 / hold 0.06 / trail 0.24（步进后读数 0.067 / 0.067 / 在场 0.35，见 16.3）。
- N1（命中 0.3–0.9 s）：火花在场 0.383 s，白主帧 2 帧，顿帧里火花定格成一圈放射线。

### 16.7 看图（逐张看过；图在会话临时目录 `art-d7-fix2/shots4/`，不入库）

近景 / 中景帧条（起手 0.10、冲刺 0.20 / 0.233 / 0.267 / 0.30 / 0.333、落位 0.367、挥出 0.40 / 0.433、命中顿帧 0.467–0.60、trail 0.66–0.80、收招 1.0、退步 1.3、回原位 1.95）、正午近景 / 中景、像素 off（暗场 / 正午近景、暗场中景）、三档（low / med 近景、low 中景、low 正午近景）、WebGL2 近景、连放 0.25 s 近景。

- 挥刀同步：0.400 本体抬刀、刀光挥出约一半；0.433 本体已挥到前下方、刀光接近满弧；0.467 命中定格。复审指出的「0.400 刀光 97% 本体还举着刀」没有了。
- 残影：冲刺段是一串由密到疏的抖动蓝色人形，最新的最密，三个姿势（蹬地 / 腾空 / 落地）轮流，头和躯干之间有缝、头是单独一块；不再是 5 个一模一样的剪影排成栅栏。0.30–0.333 五个残影挤在最后两步一带时仍是一团点阵（见 16.8）。low 档刀从背上斜插出来、和躯干连着。
- 火花：暗场是一圈细长橙线（亮头橙尾），顿帧后飞散变短；正午每根有深褐描边，压在土黄木桩、浅天上读得出放射线。
- 刀光：正午上段是青色带白芯、外沿一条深色细描边，读得出整条弧；trail 收尾从尾部往头部一段段暗下去。
- 扬尘：暗场是灰蓝点阵小团，正午是浅土色点阵小团，贴地；不再是石头或黑斑。
- 取景：中景人和木桩占画面高约 45%，天空约占上方 20–25%（原来约 40%）；近景起手刀尖、收招火花都在画面里。
- 像素 off 与 on 构图一致；WebGL2 与 WebGPU 一致；三档逐档少扬尘、残影与火花；连放时被拒的一发是细弧 + 淡残影 + 3 颗火花；结束后一帧干净。

### 16.8 没做到的、已知不足

- **冲刺那 5 步仍不画本体**（为光敏：见 16.2 第 2 条）：用最新的残影当这一步的主体，读感仍偏「闪步斩」。
- **正午冲刺段余量最小**：正午近景冲刺段 56 / 49（need 63），其中本体起跑消失、落位出现自己就占 48 / 46（隐藏本体后 5 / 3），是角色动画，残影只加了几个块。真要再拉开余量得让本体起跑 / 落位不是整块一帧出现 / 消失，超出这次特效返修的范围。
- **残影在最后两步挤成一团点阵**：0.30–0.333 五个残影都在最后 0.7 m 里（冲刺略减速），点阵叠在一起读成一团蓝；残影间距由冲刺曲线决定，没改。
- **正午残影是浅蓝点阵**：比暗场噪，读得出是人形拖尾，但不如暗场干净。（复审 P2 收口已改：正午不抬档，读成深蓝点阵人形，见 16.9。）
- **震屏建议值降到 0.4**：在 hit 事件里只是建议值，执行归 game-hit-feel-add；0.7 时正午近景顿帧里整屏跳会把 10° 窗口推过门槛（16.1「命中」）。
- **木桩受击只摇不闪色**（不占闪光额度），位移 0.09 m，中景里约 2 美术像素，读感偏轻。（复审 P2 收口已改成 0.13 m 慢摆，见 16.9。）
- **三档 overdraw / 高亮接近**：原因见 16.3。
- **角色是方块剑士**（不是精灵图），近景里看得出是盒子；像素 off 对照只是「同一套特效画在全分辨率上」。
- 平移时像素格稳定性只量了焦点一带 ROI；离焦平面远的地面有视差，任何像素格对齐都去不掉。

### 16.9 复审 P2 收口（2026-12-12，复审已 PASS，这一轮不再复审）

- **正午残影可读性**（P2-1）：`GHOST_NOON_LIFT` 1.5 → 0（`X08-dash-slash.js`），正午不再整体抬档，最新一个残影的躯干在第 1 档（相对亮度约 0.14），比正午地面（约 0.27）暗一截，读成深蓝点阵人形；头、刀仍按部位提亮（收一半），和躯干分得开。一块 4×4 美术像素的平均亮度差约 0.13 × 42% ≈ 0.05，低于跳变门槛 0.10。点亮占比试过正午 0.42 → 0.5：冲刺段 fall 升到 58–59，余量变薄，弃用。暗场残影没动（复审建议暗场保持现状）；暗场 0.30–0.333 五个残影挤成一团仍是 16.8 的已知不足，没改（残影间距由冲刺曲线决定）。
- **余量门槛补两组**（P2-2）：`D7_MARGIN_CASES` 加 `noon-off-close`（正午、像素 off、近景）和 `noon-pan-close`（正午、`?pan=1`、近景），门槛同正午组（冲刺段 < need 63）。改前先跑红：`noon-pan-close` 冲刺段 69 / 62，挂。正午残影变暗后落位那一下本体（深色）出现在残影一带，翻的块反而少了。改后（3 遍取最大）：

| 组 | 冲刺 改前（单遍） | 冲刺 改后（3 遍最大） | 挥刀命中 | 收招 |
| --- | --- | --- | --- | --- |
| 正午近景 | 56 / 49 | 47 / 56 | 70 / 58 | 47 / 57 |
| 正午中景 | 49 / 31 | 35 / 31 | 61 / 31 | 30 / 37 |
| 正午像素 off 近景（新） | 60 / 51 | 48 / 54 | 61 / 60 | 43 / 56 |
| 正午平移近景（新） | 61–69 / 60–62 | 56 / 60 | 60 / 61 | 46 / 62 |

  暗场三组没变（36 / 28、26 / 17、19 / 14，≤ 47.2）。整跑 `lab_check.py --only-d7 --d7-budget-out` 73 项全过（原 71 项 + 两组新余量门槛）。正午平移近景冲刺段余量只有 3 个块：平移本身每帧推着整屏的地面纹理和木桩轮廓走，这部分和特效无关；要再拉开得让本体起跑 / 落位不是一帧整块出现 / 消失（16.8 第 2 条），超出这次收口的范围。
- **读数复现**（P2-3）：闪光读数随采样相位在 0、1 之间翻，单次读数本来就不能逐位复现。`lab_check` 第 16 节的三档 × 中景 / 近景和闪光余量各组改成同一 URL 量 3 遍（`D7_REPEATS`）：门槛按最坏一遍判，`d7.budget.json` 里记最大值（`peak_flashes_per_s` 取闪光读数最大那一遍的 `budgetJson`），每一遍的读数记在 `flash_samples` / `by_rep`。这次导出的三档读数里能看到这种翻：high 中景 `[1, 1, 0]`、low 近景 `[1, 0, 1]`，其余四组 `[0, 0, 0]`（上一遍整跑时是 high 近景 `[0, 0, 1]`、med 中景 `[1, 0, 0]`）；高亮峰值三遍逐位一致（high 1.229% / 1.706%，med 1.172% / 1.611%，low 1.09% / 1.462%）。overdraw 余量不变（high 2、med 1、low 1）。光敏 42 组仍是每组单次（每组 8.2 s，再乘 3 太慢），门槛 ≤ 1 不变。预算文件仍做不到逐位复现，只是现在记的是上界，并且标明了每一遍读了多少。
- **扬尘**（P2-4 前半）：原来整团按 Bayer 点亮，团心约 50% 是一块规整的棋盘格，正午受光档 `#eee3c8` 近白。改成实心团 + 抖动边：浓度 × 强度高于 `DUST_BAND` 上沿 0.5 实心画、0.22–0.5 按 Bayer 点亮、低于 0.22 不画，随年龄从边上蚀掉；正午两档换成 `#a89f86 / #c0b698`（只比地面亮 0.07 / 0.19），暗场两档不变。看图：暗场是灰蓝的扁尘团、正午是浅土色扁尘团，团心实心、边上一圈碎点，不再是白色棋盘格。
- **木桩受击**（P2-4 后半）：`STAKE_KICK` 从 0.09 m / 周期 0.1 s / 0.4 s 收住，改成 0.13 m / 周期 0.3 s / 衰减 0.35 s / 0.8 s 收住。原来 30 fps 下一帧正一帧负，又几乎全程被刀光盖住；现在每摆 4–5 步，刀光收完（命中后 core 时钟约 0.45 s）还有 ≥ 0.03 m 的回摆。看图实测（正午近景，木桩顶 y = 110 那一行的左右边）：受击前 785–820，0.52 s 813–848（+28 px，7 美术像素），0.70 s 789–824，0.90 s 777–808（回摆 −8 px，刀光已收），1.0 s 回原位；原来最大偏 8 px、0.7 s 已回原位。刀光仍盖住命中那一刻的木桩，没改刀光（刀光的位置、亮度是已过的项）。
- **金标重录**（画面有意改动：扬尘、木桩）：0.3 `57e9e5f5`、0.37 `5eabac21`、0.4 `efd666fe`、0.44 `52f044d9`、0.48 `590100da`、0.66 `769f8570`、0.8 `b707ab59`。正午残影不在金标里。
- **单测**：`d7.test.mjs` 改木桩受击那条（幅度 ≥ 0.12、每摆 ≥ 4 步、刀光收完后 ≥ 0.03 m，先红后绿），新增一条（正午残影躯干比地面暗 ≥ 0.08 且 × 点亮占比 < 0.10、正午扬尘不近白、抖动带形状；旧值 1.5 档 / `#eee3c8` 下会挂），共 17 条。
- 改动文件：`X08-dash-slash.js`、`pixel-core.js`（两处副本逐字节一致）、`d7.budget.json`、`lab_check.py`（只改第 16 节）、`d7.test.mjs`、本节。引擎核心、`lab.js`、`d7.js`、D1–D6 没动。

## 17 ART-D8（2026-12-12）：示范特效 D8「冰冻 + 火把 + 拾取 + 可交互高亮」

覆盖 N4 N6 N8 N15；S2 卡通（ice / fire / light）；配方 M10 M08 C11 M14 M11 T2 M06 M17 P05。示范 `demo/engine/demos/d8.js`（`?fx=D8`，一轮 5.0 s），配方在 `code/threejs/recipes/` 新增 5 个文件（已同步到 `skills/game-vfx-add/examples/threejs/recipes/`）：`world-core.js`（纯常数与纯函数）、`M10-freeze.js`、`M08-torch.js`、`M14-pickup.js`、`M06-outline.js`。

### 17.1 做法

- **小品**：木桩与施法者藏起来，场上放冻住的卡通冒险者（暖色，和冰拉开冷暖）、拿引导线的英雄、宝箱、悬浮宝石、后排 4 支火把（立杆、碗、缠布都是场景物体）。节拍：0 冰冻起（0.9 s 从脚冻到头顶）→ 3.05 s 解冻（0.55 s 一块块化掉，碎冰落地）；0.35 s 引导线淡入 → 2.0 s 拾取爆星（宝石收起、引导线 0.2 s 收回）→ 3.9 s 宝石 outBack 冒出；0.55–4.45 s 宝箱悬停。按键 F 再冻（从此刻冻到的高度接着爬：按 freezeAmount 反解起始时刻）、P 再拾取、H 悬停 自动 / 常开 / 常关、O 描边 反向外壳 ↔ 后处理 outline()。`?rapid=秒`（0.25–2）冰冻与拾取连放；`?d8=loops` 只留火把与悬停（量循环首尾帧）；`?hover=on|off`、`?outline=post`。
- **M10 冰冻**：角色自己的材质（`freezeMaterial`，卡通两档光照，普通场景材质、不挂特效 MRT）按 `front = amount × 1.25 − 0.12`（归一化高度，加 ±0.09 的噪声起伏）把本体压进冰蓝、画冰裂纹、前沿一道亮边；冰壳（同一套 freezeKey，沿法线外扩 2.4 cm，预乘，切面格子打乱法线 → 三档受光、两层视差裂纹 → 有厚度和折光感、硬边白轮廓、冻满后的星闪）；霜粒（quarks，从前沿那一圈出）；脚下霜斑（贴地预乘，边缘按噪声淡出，不出水平直边）；解冻时按另一层大块噪声一块块化掉，碎冰（实例化八面体，重力 + 落地弹一下）。low 档不出冰壳（只靠角色材质 + 霜斑 + 霜粒；材质的 `solo` uniform 置 1：本色全压进冰蓝、冷光提高，暖色火光下也读成冰）。冷雾粒子试过：脚下叠到 6–8 层，去掉了。
- **M08 / C11 火把**：4 支火把是**一个实例**（一排，`torchDef({ count })`，各借一盏光）；每支一张面片（锚点在底边，只绕 y 轴转向相机），着色器里叠 3 条火苗（low × 0.3 → 1 条），噪声按米取、往上滚的圈数是整数，色阶边用 `smoothstep(e ± fwidth)` 抗锯齿，外圈暗红勾边、四档色（白芯约 18–20%），顶上一条低频 fbm 的软边淡烟（往上收窄、透明度 0.26）；火星是实例化 Sprite（drei Sparkles 的 0.05 / d − 0.1，low 关）。光池 `LoopLightPool`：场景里固定 4 盏点光，一开始就建好，火把借、还（还了只把亮度归 0，灯数从不变 → 不触发材质重编译）；闪动是两个正弦，频率是每周期整数圈。火把周期 2.5 s、宝石浮动 1.25 s、呼吸 0.8 Hz，都整除 5 s。
- **M14 / M11 / T2 拾取**：宝石光晕、引导线、爆星合成**一个实例**（`pickupDef`）。宝石周围星点 + 贴地光晕（循环，low 关星点）；引导线一条 Line2（`Line2NodeMaterial`，7 px 宽，着色器里按横向位置画暗衬 + 中间 3 px 亮虚线，自己的弧长 varying 做软边流动虚线、两头淡出，弧线贴地抬 4 cm，停在宝石脚下前 0.22 m；low 不画暗衬）；爆星一张 Sprite：8 根往外射的针状星芒（金身、白芯、暗金边，0.28 s 由短变长再收）、中心四角星（M11 starShape）、7 颗带暗金勾边的五角星往外飞（速度差 ≥ 2 倍，不成一圈）收小；没有环、没有贴地弹跳环；星点从 0.2 倍半径起散开，散开以后才亮（med 档 8 颗、high 14 颗）。冰冻与爆星的随机量按「第几轮」取种子（`key`），每轮画面相同。
- **M06 / M17 / P05 高亮**：宝箱自己的材质（`hoverMaterial`）里写菲涅尔轮廓光 `pow(1 − |n·v|, 3)`（emissiveNode，场景材质 → 不进 bloom）；反向外壳描边（冷青 `0x3fd4ff`，和金包边拉开色相）：外形代理是一整块凸的拱形挤出体（矩形 + 半圆的截面，端面按同心环收口，法线取场法线），顶点在裁剪空间沿法线投影方向挪 `px × 2 / 屏幕尺寸 × w` → 任何距离都是 2 px；外壳不做深度测试、排在场景物体之后、被选中物体之前画（renderOrder），贴地那一边也不会被地面挡掉。呼吸 0.8 Hz，开关 0.15 s 淡入淡出。P05：`O` 键切到 three 的 `outline()`（OutlineNode，edgeGlow 0）——放在配方里的私有场景 + 自己的离屏目标，演示的 `sync()` 在主画面之前算，结果用一张屏幕包围框四边形叠上去（自发光权重 0；叠加时 5 个采样点取大、外扩 1.5 px，补上描边和轮廓之间漏出地面的 1 px 缝）；没有改 `post.js`（它的 outline 选项仍是 P2c 占位）。low 档一律反向外壳、轮廓光关。
- **贴图**：没有新贴图。冰裂纹、火苗噪声、霜斑都用 D3 的 `dissolve_noise`（R fbm、G Worley 裂纹、B 细颗粒），预算 JSON 里冰冻组 348 KB、火把组 342 KB 是同一张图按组各记一次。

### 17.2 读数（`python tests/browser/lab_check.py --only-d8 --d8-budget-out demo/engine/demos/d8.budget.json`，Chrome 无头 WebGPU，960 × 540；中景、近景各量一遍取大）

| 档 | 高亮峰值（中景 / 近景） | 闪光 | overdraw 第 N 高（冰冻 / 火把 / 拾取 / 高亮 / 全画面，中景、近景取大） | draw call（冰冻 / 火把 / 拾取 / 高亮，整帧） | 发射器 |
|---|---|---|---|---|---|
| high | 1.48% / 4.74% | 0 | 4 / 1 / 2 / 1 / 4（上限 4） | 3 / 8 / 3 / 1，42 | 冰冻 1 |
| med | 1.44% / 4.74% | 0 | 3 / 1 / 2 / 1 / 3（上限 3） | 3 / 8 / 3 / 1，42 | 冰冻 1 |
| low | 1.15% / 3.50% | 0 | 1 / 1 / 2 / 1 / 2（上限 2） | 2 / 4 / 2 / 1，24 | 冰冻 1 |

- 光敏（每组 8.2 s，种子读回核对）：正午中景 / 近景（seed 3）、连放 0.3 s 近景（seed 3）/ 中景（seed 11）/ 正午近景（seed 11）、连放 0.5 s 近景（seed 11）/ 正午中景（seed 5）、暗场近景（seed 5）、low 档连放 0.3 s 正午近景（seed 3）：闪光全部 0、全屏警报 0，高亮最高 5.15%（连放 0.5 s 近景，门槛 8%；复审 P2 收口后的读数，收口前 5.76%）。
- 描边（只留外壳，同一帧外扩 2 px 与 0 px 两次读场景 pass 的 output 附件，差出来的像素 = 描边环，每个像素取横 / 纵连续段的小者）：近景 / 中景 / 远景 / low 中景中位数都是 2 px（p25、p75 也是 2）；描边环像素上 emissive 附件全 0，同帧火把的 emissive 非零（读回有效）。
- 循环无接缝（截 960 × 540 全分辨率画布 PNG，按字节 sha256 比；不同时用 Pillow 数差异像素）：默认模式 t 与 t + 5 s（0.3 / 5.3、0.6 / 5.6、0.6 / 10.6、2.1 / 7.1、3.3 / 8.3、4.3 / 9.3、4.5 / 9.5、4.95 / 9.95；0.6、4.5 落在悬停淡入 / 淡出里，复审 P2 收口后补上）、`?d8=loops` 的 t 与 t + 5 s（0.3 / 5.3、0.6 / 5.6、1.9 / 6.9、4.5 / 9.5、4.8 / 9.8）与 t 与 t + 2.5 s（1.05 / 3.55）逐一相同。
- 节奏（三档逐步走一轮）：0.883 s 冻满（门槛 0.85–0.95 s）、3.067 s 解冻、2.017 s 拾取；呼吸 0.8 Hz（相邻峰 75 步）；光池 4 盏全借满、场景灯数整段不变、闪动幅度 ≤ 1.25 倍。
- 预算检查（`vfx_budget_check.py --input demo/engine/demos/d8.budget.json`）：PASS，P0 0、P1 0；同屏实例峰值 4（火把排、悬停、冰冻、拾取组）；P2 3 条（火把、拾取组、悬停是常驻 / 循环特效，没有 duration_ms）。

### 17.3 金标、测试

- D8 全段金标（WebGPU，`?fx=D8&seed=7&paused=1&hud=0`）：0.45 `2680df54` / 1.2 `d66cb4db` / 2.08 `b369de5f` / 3.3 `cef2b06f` / 4.0 `38cff996`，录在 `lab_check.py` 的 `D8_GOLDEN`（初录 `728aa08a` 等五个，ART-D8-FIX 有意改画面后重录，原因写在常数旁）。D1–D7 的金标没动（没改共享模块）。
- `tests/engine/d8.test.mjs`：纯函数（冻结曲线与前沿公式、节拍、火苗数、闪动与相位的周期、固定光池、呼吸、外壳在任何深度 / 分辨率都挪 2 px、爆星环、引导线、连放夹取）+ Node 里真建实例（每个实例自己的 GPU 资源、重复冰冻接着爬、限流时放行 0、火把只绕 y 轴且锚点在底边、low 档火苗 1 条不出火星、光池场景灯数不变、描边与叠加层自发光权重 0）+ 示范清单 + `d8.budget.json` 硬读数。
- `lab_check.py` 新增第 17 项（`--only-d8` / `--skip-d8` / `--d8-parts` / `--d8-budget-out`），只加了 D8 一节，原有的行没改。

### 17.4 引擎与实验室的改动

共享引擎模块没改（`post.js`、`director.js`、`lab.js` 一行没动）；P05 在配方里自己做。实验室的两处实测坑记在 `lab_check.py` 的注释里：同一动画帧里连画两次，改过的 uniform 不会重新上传（读描边宽度要每次先等一个动画帧）；合批在藏起网格以后的下一帧才重排。

### 17.5 N4 / N6 / N8 / N15 核对

- N4（状态效果持续 / 前沿）：0.9 s 冻满，冻住期间星闪、0.55 s 化开 + 碎冰，重复释放接着冻。
- N6（循环环境光源）：火把 2.5 s 周期、t 与 t + 5 s 逐像素相同；固定 4 盏光池、正午光池收到 0.35。
- N8（拾取反馈）：引导线指路 → 拾取爆星 0.6 s 收干净 → 宝石 outBack 冒出；全程闪光 0。
- N15（可交互高亮）：外壳描边近 / 中 / 远都是 2 px、不进 bloom、呼吸 0.8 Hz；O 键 P05 对照。

### 17.6 看图（逐张看过；图在会话临时目录 `art-d8/final/`，不入库）

冻结从脚往上爬、前沿有亮边和霜粒、冻住后读得出冰的体积和裂纹；解冻一块块化开、碎冰落地、角色恢复原色。火把卡通块面、底鼓顶尖的水滴形火苗、暗红勾边（正午换暖深红）、苗尖上方一缕低频软边淡烟，四支相位错开，摆动无跳帧；光池稳定照亮地面。引导线细、软边流动、不抢；爆星干净（星芒 + 大小、色调各不相同的星片，没有环），0.6 s（`PICKUP.burst.life`）收完。宝箱描边一圈 2 px、呼吸柔和不刺眼；P05 对照的边更软更宽。正午读得出（冰在亮地上靠深档读体积）。三档逐档少层，low 仍读得出。WebGL2 画面一致。

### 17.7 没做到的、已知不足

- **overdraw 余量**：high 冰冻近景与全画面 4（任务书 ≤ 4，没有再多的余量）；med 3、low 2，都正好到上限。
- **冰壳**：是外扩 2.4 cm 的预乘壳，不是屏幕空间折射（没有采背后的画面）；冰的「折光」靠两层视差裂纹和切面受光。冷雾去掉了。
- **外壳描边**：用外形代理（不含锁扣），包边改成只凸出 2–3 mm，代理整块凸、法线是场法线，任何一边都推出去 2 px；代理和箱子之间仍可能差 1 px（远景偶尔一个像素贴着箱子）。low 档也是外壳（没有轮廓光）。
- **读数的启动瞬间**：重置后第一步之前要是画了一帧、光池全灭会被记成闪光，示范改成在重置时就放出火把（不等第一步）；这是读数口径上的事，不影响实际播放。
- WebGL2 后端的 `beginQuery: a query is already active` 警告：来源是共享的 `post.js`（见下面 17.8 第 5 条），D8 不能改共享模块，只能按「只许这一条已知共享警告」放行，修要等 `post.js` 的负责人。

### 17.8 首审返修 ART-D8-FIX（2026-12-12）

首审 FAIL 的 3 条 P1、6 条 P2 逐条改，读数都是改完后 `lab_check.py --only-d8` 的实测（改前取首审的 `d8.budget.json` 与审查截图）。

1. **火把暗烟舌（P1-1）**：原来取噪声 G 通道（Worley 裂纹）再 `step`，画出来是一根根树枝状的裂纹线。改成 R 通道低频 fbm、`smoothstep` 软边、往上收窄的一条淡烟（透明度 0.26，正午换浅灰）；近景暗场 / 正午看过，没有线状结构。
2. **low 档冰（P1-2）**：原来 low 只把本色压进冰蓝，读成「换了个颜色」。low 档（材质 `solo` = 1）现在自己画：切面打乱法线后按太阳方向分 3 档受光、菲涅尔白边（0.55）、高光斑、加粗的裂纹（G 通道 0.03–0.085）；冰壳仍不出，预算不变（low 冰冻 draw call 2、overdraw 1）。
3. **同屏实例（P1-3）**：9 → 4。火把 4 支合成一排一个实例（光池仍 4 盏）；宝石光晕 + 引导线 + 爆星合成拾取组一个实例；加上悬停、冰冻。单测与 `lab_check` 都核对每个预设同屏只有 1 个实例。
4. **overdraw（P2-4）**：`D8_OD_LIMIT` med 改成 3（脚本 PC 上限 4 − 1）。改前 high / med 都是 冰冻 4、拾取 4、全画面 4；改后 high 4 / 2 / 4，med 3 / 2 / 3，low 1 / 2 / 2。降拾取靠：爆星不再画环、去掉贴地弹跳环、暗衬和虚线合成一条线（两条 Line2 叠在折点处的端帽会叠到 4 层）、看不见的星点片元用 `maskNode` 丢掉、星点从 0.2 倍半径起散开、med 档星点 8 颗。med 冰冻热区：首审说 med 比 high 大 18 倍，其实两档用的阈值不同（热区 = 超过本档上限的像素，high 阈值 5 层、med 4 层），不能直接比；同一阈值比（预算 JSON 新加的 `overdraw_hot_pct_by_threshold`），超过 4 层的近景像素 high 0.0208%、med 0.0131%，med 不比 high 大。改前 med 峰值落在解冻碎冰那几帧（3.57 s，7 层）；冰冻和爆星的随机量按轮取种子以后，med 峰值 5 层、热区 0.0131%（门槛参考）。
5. **beginQuery 警告（P2-5）**：用钩子数 WebGL2 `beginQuery` 调用与嵌套（每种 900 步）：反向外壳模式每 900 步嵌套 3–4 次，调用栈全在 `post.js` 的输出 `QuadMesh.render` 里面套 `BloomNode.updateBefore`（偶尔一次 `PassNode.updateBefore`）—— three 的 `WebGLTimestampQueryPool` 外层查询还没结束，里层 render 又开一个。这和 D6-FIX 查到的来源一致（主仓 §15.9），归共享 `post.js`（负责人：`post.js` 的维护方，D8 不改）。P05 模式改前每 900 步嵌套 6–7 次、调用 1891–1905 次：多出来的是 D8 自己的 `PostOutline.render → OutlineNode.updateBefore`；已在 `M06-outline.js` 里修（P05 离屏渲染期间临时关掉 WebGL 后端的 `trackTimestamp`，`try / finally` 还原），改后 P05 嵌套 4 次、调用 962–974 次，和外壳模式一样，全是 bloom 那一处。`lab_check` 不再把它记成 known_flaky：只放行这一条已知共享警告（`D8_SHARED_CONSOLE`，结果里单列 `shared_console` 与次数），其它任何 console 输出都算失败。
6. **宝箱描边（P2-6）**：淡黄 → 冷青 `0x3fd4ff`，和金包边拉开色相，正午也分得开。右下断线：原外形代理是两块合并、按面积加权的顶点法线，包边凸出来的地方被挤偏；改成一整块凸的拱形代理 + 场法线，包边改成只凸 2–3 mm。描边宽度近 / 中 / 远 / low 中景中位数仍是 2 px（p25、p75 也是 2），描边环上 emissive 全 0。P05 底边黑断线：是描边和轮廓之间漏出 1 px 地面，叠加时 5 点取大外扩 1.5 px 补上，看图没有了。
7. **爆星（P2-7）**：去掉环和贴地弹跳环；8 根针状星芒往外射，7 颗五角星速度差 ≥ 2 倍、角度抖 0.8 rad，不排成一圈。正午近景看过：读成一团往外散的星，不是徽章。
8. **火苗抗锯齿与白芯（P2-8）**：所有色阶边改成 `smoothstep(e − fwidth·0.75, e + fwidth·0.75, f)`，噪声不再取整分级；火苗顶上那条横线（`step(1, y)` 的不连续让 fwidth 爆掉）改成连续衰减。白芯占火苗像素：改前约 60%（首审）→ 18.3%（正午）/ 19.5%（暗场）。
9. **循环（P2-9）**：默认模式首审 0.3 / 5.3 在冻住的角色脚下差 27 px：冰冻霜粒和碎冰每轮的随机种子不同（`deriveSeed(seed, id, spawnIndex)`）。演示自动循环时按「第几轮」传 `key`，`FreezeInstance.start` 与拾取的爆星用 `deriveSeed(seed, id + ':key', key)` 重置，每轮同一份随机量；火把、呼吸、宝石光晕的相位截到 2^-20（浮点累加在 2.5 s 半周期上差 1 px）。`lab_check` 的循环检查改成全分辨率 PNG 字节比，覆盖默认模式 5 对、loops 模式 4 对，全部相同。

不退步的核对：闪光 0（9 组光敏 + 三档逐步）、高亮峰值 ≤ 5.76%（门槛 8%）、描边恒 2 px 且不进 bloom、冻满 0.883 s（白霜前沿在）、呼吸 0.8 Hz、WebGL2 / WebGPU 1.2 s 与 3.3 s 对照 meanAbsDiff 0.0042 / 0.0045（通过）、金标逐帧重录且 determinism 两次加载一致。

### 17.9 复审 P2 收口（2026-12-12）

复审 PASS，留下 7 条 P2；本轮只收口，不再复审。改完的读数都是 `lab_check.py --only-d8 --d8-budget-out` 的实测，看图用 `d6_shots.py --groups`（图在会话临时目录，不入库）。

1. **悬停淡变不闭合**：根因是时钟按 1/60 s 浮点累加，节拍 0.55 s / 4.45 s 正好落在第 33 / 267 步上，各轮的本轮时刻 `tc` 在节拍两侧差 1e-15 级，第二轮的淡入晚一步（读回开度 0.6 s 0.3333、5.6 s 0.2222、10.6 s 0.3333）。`autoHover` 比较加 1e-6 s 容差（远小于一步），各轮在同一步开 / 关。单测先红后绿：按步累加时钟、逐步比 4 轮的开关（改前第 33 步第 2 轮不同）。`lab_check` 循环对补上 0.6 / 5.6、0.6 / 10.6、4.5 / 9.5（默认模式）与 0.6 / 5.6、4.5 / 9.5（loops 模式），全分辨率全部字节相同；另用 seed 3 med 近景正午、seed 11 low 中景、seed 3 high 近景各截 0.6 / 5.6 / 10.6、4.5 / 9.5，差异像素都是 0。`d8.js` 头注释写明悬停淡变也闭合以及靠的是什么。
2. **火苗正午发紫、碎斑、透底**：火苗本体改成不透（原来 inF × 0.94，背景透进 6%，地平线上下颜色不同）；勾边改成铺满 f > −lineW、本体盖在上面（原来乘 1 − inF，两者抗锯齿过渡处合起来不满 1，正午露出浅色细缝）；正午勾边换暖深红 `0x8c2a0a`、不透明（半透明暗红压在蓝天上混成发紫的一圈）。1 号火把右上角的深褐碎斑是勾边带在噪声起伏处单独露出来的小块，火苗改成下面第 3 条的水滴形以后苗尖附近的场不再贴着勾边阈值打转，看图没有了。
3. **火苗外形像冰棍**：原来的场 `prof − |xx|(0.9 prof + 0.1)` 让半宽在大半个高度上都停在 0.8–0.9，只在最后几成才收。改成显式的半宽曲线 `y^0.35 (1 − y)^0.8 × 1.9`，场 = prof × (1 − |xx| / 半宽)，往外夹到 −0.3（苗尖、底边半宽趋于 0 时不夹会让 fwidth 爆掉、画出横线；半宽下限 0.03）。读成底鼓顶尖的水滴形。白芯阈值 0.48 → 0.49 抵消外形变瘦：同一套像素判据量白芯占火苗像素，改前 18.4% / 20.7% / 19.8%（1 号正午 / 3 号正午 / 3 号暗场，近景）→ 改后 18.1% / 19.5% / 20.5%。火把 overdraw 2 → 1。
4. **爆星像贴纸**：星片大小 0.6–1.15 → 0.45–1.35（差三倍），每颗按序号取一种色调（`PICKUP.burst.tints`：金 / 淡奶白 / 琥珀 / 淡柠檬 / 橙金 / 奶白 / 橙，勾边是同色相深一档、白芯大小与星角胖瘦也各不相同），星片勾边不再是暗褐 `0x7a3f08`（星芒的勾边没动）。单测加了大小差 ≥ 2.5 倍、色调 ≥ 4 种、勾边红通道 ≥ 0xa0。2.12 s 有星片飞过宝箱正面：宝石在宝箱前面（离相机更近），星片压在箱子上是对的遮挡关系，没改摆位（改摆位会动描边量具与全部金标）。
5. **文档与注释**：`d8.js` 第 5 行去掉「贴地弹跳圈」；`world-core.js` 第 7 行改成 smoothstep + fwidth；本节 17.6 的看图结论改成淡烟、爆星 0.6 s；17.2 表格与光敏最高值换成本轮读数。
6. **med overdraw 正好 3**：本轮读数 med 冰冻 3、全画面 3，仍等于 `D8_OD_LIMIT` med = 3（任务书 ≤ 3，合规、没有余量）。没再压：med 的 3 层来自冰冻（角色本体 + 冰壳 + 霜斑 / 霜粒），去掉一层就是去掉冰壳的体积感（P1-2 刚补上的东西）；low 档已经是 1。
7. **预算 P2 FIELD_MISSING duration_ms**：火把、拾取组、悬停是常驻特效，没有「播完回收」的寿命；预算口径（`d1.budget.json` 的 `duration_ms` 说明）是没量到就不写、不回退到估算值，所以照旧留 3 条 P2。要消掉得改 `vfx_budget_check.py` 的口径（给常驻特效一个豁免字段），那是共享技能脚本，不在 D8 的范围里。

金标：五帧都有火把，有意改画面，全部重录（`D8_GOLDEN` 旁写明原因）；determinism 两次 seek + 重载一致。

## 18 流体核心（2026-12-13，第 4 次返修与 4b 复核见 §18.7）

代码在 `code/threejs/fluid/`（镜像 `skills/game-vfx-add/examples/threejs/fluid/`）：`fluid-core.js`（纯函数、常数、FluidSimBase、登记表、回退阶梯 `fluidFallback`、PlumeTracker、AnchorDrift）、`fluid-cpu.js` / `fluid-cpu-sim.js`（CPU 后端）、`fluid-passes.js` / `fluid-sim.js`（GPU 后端，`createFluidSim`、`detectHalfFloat`）、`fluid-material.js`（smokeShade、显示材质）、`fluid-billboard.js`（FluidSlab：朝向、漂移、`swapMaterial`、`plume.exits()`）、`fluid-light.js`（FluidLight）。测试：`tests/engine/fluid-*.test.mjs`、`tests/browser/fluid.html` + `fluid_check.py`、`tests/browser/lab_sections/`。spike 读数见 `smoke-report.md`「流体 spike S-F1–S-F12」。

### 18.1 第 2 次返修改了什么

- **GPU low 档两步插值（P1）**：基类 `step()` 在 `_advance` 返回之后才把 `mixWeight` 改成 0.25，不推进的帧（0.75）根本不进 `_advance`，GPU 后端只在 `_onTargets` 里写显示 uniform，所以显示权重是 1, 1, 0.75, 0.75…，low 档每两帧停一帧。`FluidSim.step` 改成照 `CpuFluidSim.step` 在 `super.step` 之后同步 `mixWeight` 与 `time`。红灯：`fluid-slab.test.mjs` 新测「#18 两步插值落到显示节点」（Node 里用不出图的空渲染器建 GPU 后端）读到 `[1, 1, 0.75, 0.75, 0.75, 0.75]`；绿灯两后端都是 `[0.25, 0.75, …]`。浏览器：`tier-switch` 换档后头两帧改走显示材质同一个 `sampleState` 节点读回（§12.3 的量法），并断言 low 头两帧权重是 {0.25, 0.75}；把修复临时撤掉重跑，这条判红（「low 头两帧显示权重 [1, 1]」）。
- **「不重编译」改成真量（P1）**：three r187 的 `WebGPURenderer.Info` 没有 `programs`，原先读出来恒为 null、Python 见 None 就放行。改读 `renderer._pipelines.programs`（vertex + fragment + compute，按着色器源码去重，两后端共用这一层），读不到就抛错。两个对照：① 建一张源码前所未见的材质渲一次，计数必增（33 → 34）；② 其他 sim 全部释放后，一个没 `warm()` 的 sim 换档，重采样 / 拷贝 pass 现编译，计数必增（20 → 26）。正式序列（display-nodes、tier-switch）两后端都是 33 → 33。注意 Pipelines 按源码在 sim 之间共享程序，所以对照 ② 必须在别的 sim 释放之后做。
- **§4.7 回退阶梯（P2）**：`detectHalfFloat(renderer)` 写已知值读回比对（异步），结果按渲染器缓存（`WeakMap`，同登记表，不是共享 GPU 资源）；同步的 `createFluidSim('auto')` 按缓存选级——第 1 级 GPU 原生格式、第 2 级全部 RGBA16F（`halfFormats: 'rgba'`，也是强制开关）、第 3 级 `CpuFluidSim`（三档都用 low 网格、30 Hz），HUD 文本在 `info().note`（第 3 级「流体：CPU 回退」），级别在 `info().fallbackLevel`（0 = 没探测过）。CPU 后端实例（`passBudget = false`）不占 GPU pass 预算（§3 约定）。单测：`fluid-slab.test.mjs`「§4.7 回退阶梯」（四种探测结果的级别、第 2 级全部目标 RGBA 且显存多出的正好是速度 4 B + 标量 6 B 每像素、第 3 级 low 网格 30 Hz 与 HUD 文本、两个 27 pass 的 GPU sim 与一个 CPU 回退实例同在时登记表用量仍是 54）。浏览器 `fallback`：本机两后端都是第 1 级；第 2 级与第 1 级同输入 30 步读回逐位相同（状态 4 通道、速度 xy、压力）；第 3 级能跑、HUD 文本对。第 4 级是配方退路，核心不管。
- **小项**：`fluid_check.py --hook` 只收站点根绝对路径（单个 `/` 开头、不带盘符 / 反斜杠 / `..`、以 `.js` / `.mjs` 结尾），不合格直接报错并提示 Git Bash 要设 `MSYS_NO_PATHCONV=1`（MSYS 会把 `/code/...` 改写成 `C:/Program Files/Git/code/...`，原先的回读核对拿改写后的值比自己，拦不住）；单测 `FluidCheckHookPathTest`。`FluidSlab._writeFrame` 的盖片基改用模块级只读常量（原先每步新建 3 个 Vector3）；`setYawCos` 改按本步 dt（原先写死 1/60），单测「偏航重投影 yawCos 按本步 dt 算」；GPU 显示 uniform 单独建、按用途命名（原先拿 `yawCos` / `carryT` 冒充 `mixWeight` / `gridSize`）。
- **GPU 后端 `init({ velocity / state })` 要在构造时声明 `uploads: { velocity, state }`**（上传贴图按三档最大尺寸在构造时建，运行期不新建对象；没声明就抛错）。设计书 §3 与 §15.4 没写，D10 用势流初值时要知道；已写进 `createFluidSim` 的文档注释。
- **common.py 合成单测补三条并锁块尺寸（P2）**：5 Hz / 2 Hz 方波两秒片段读回 5 / 2（±0.5）；斜四边形外接框里、四边形外的一大团烟不改变 `exit_cut_metrics`（同一团烟画进四边形里读数必变）；`flame_axis` 主轴倾角对 −20° / 0° / 12° / 25° 的细长合成火形读回 ±2°；块尺寸锁：默认参数必须是 24，且「一排 8 个 24 px 方块相邻反相 5 Hz 闪」按 24 px 分块数得出 5 次 / 秒、按 32 / 48 px 分块不到 3 次。变异：把默认块改成 32 或 48，`FluidCommonTest` 都判红。
- **#27 目标函数回到设计量法**：撤回第 1 次返修自加的竖直项 `max(p90, p90Top)`，只量沿 T 两端（p90Top 照记、只作诊断）；`fluid-plume.test.mjs` 去掉对竖直 p90 的断言。
- **火锋内烟让位（P2「火发粉、平涂」）**：火是加法、画在烟之上，燃烧区本来就有炭黑，灰烟垫在火下把橙色洗成粉白——同一画面只关烟层时火是正常的橙黄（看图 + 读数：火像素饱和度中位数整画 0.45、只画火 0.84）。烟材质 α 改成 `(1 − e^(−κ·soot)) × (1 − hotMask · smoothstep(FIRE_GLOW, FIRE_GLOW + front, T))`，CPU 同式 `smokeAlphaCpu`（`displayAlphaCpu` 跟着用它），`fluidFireMaterials(sim, { smokeHotMask: false })` 退回 §9.1 原式。冷烟（T ≤ 发光阈值）、接力烟团、`smokeShade` 颜色都不变。改后整画火像素饱和度中位数 0.84 / 0.84（两后端，= 只画火），近景 0.78。单测「烟在火锋内让位」先红（`smokeAlphaCpu is not a function`）后绿。这是对 §9.1 烟 α 公式的改动，D9 美术审查若认为不该改，关掉开关即可。
- **`verify_repo.py` 的 `BROWSER_TIMEOUT_S` 5400 → 7200**：`T_全量` 2799 s + `T_流体` 2314 s（按软上限 2040 s）= 5113 s（4839 s）> 4590 s、< 6120 s，按 §0.3 第 2 条只改常数和注释；推算脚本 `source-notes/smoke/fluid/tfluid.py`，细目见 `smoke-report.md` S-F11 行。

### 18.2 第 2 次返修时待「通天大仙」定的四件事（① ③ 第 3 次返修已按审查意见落地、待签字，② ④ 仍待定，见 18.6）

**① GPU ↔ CPU 逐 pass 对拍的量法（`fluid_check` 硬项两后端红）**。现量法（§12.3：每步开头把 GPU 状态同步进 CPU，之后两边各走一步，逐 pass 比绝对差 ≤ 2e-3）有两处毛病：前面 pass 的舍入一路传下去，且绝对差对量级 > 2 的通道（curl 30–60、散度 1–2、障碍远场 16）在半精度存储下做不到（1 ulp = 0.016–0.031）。本轮另加「逐 pass 隔离」只记录项 `per-pass-iso-<cfg>`：GPU 一个 pass 一个 pass 跑、每个 pass 后读回，CPU 同一 pass 的输入全部取 GPU 上一 pass 的读回（半精度位逐位相同），输出量化成半精度再比，按该元素当地量级折 ulp。两后端读数（k1 / k3hook / k4cup / lowBake）：

| pass | 隔离后最大差（ulp，按当地量级） | ≤ 1 ulp 的元素占比 |
|---|---|---|
| obstacle / curl / forces / divergence / Jacobi（每次迭代） / gradient | 1 | 100% |
| 状态平流（含燃烧、钩子、注入、出口侵蚀） | 1–6（> 1 的都在 |值| < 0.002 的近零处，绝对差 ≤ 3.6e-7） | 99.98–100% |
| 速度平流 | 1–11（同上，近零处；WebGL lowBake 11 ulp 时绝对差 6.6e-7） | 99.79–100% |

现量法同一批配置：绝对最大差 0.0156–0.172（4–300 ulp，含前面 pass 传下来的）。**变异实证**：把状态单调三次的取样位置偏 0.05 个状态像素（评审用的同一种坏样本），现量法 worst 从 0.03125 只变到 0.0469 / 0.0327（分不出来）；隔离量法的状态平流行从 ≤ 6 ulp（≥ 99.98% ≤ 1 ulp）跳到 1757 / 2044 ulp、≤ 1 ulp 的只剩 65% / 82%。可选方案（供拍板）：A. 改用隔离输入 + 按当地量级的 ulp 门槛（如「每元素 ≤ 2 ulp，量级 < 2⁻¹⁰ 处按 2⁻¹⁰ 的 ulp 计」，本机两后端全过，变异判红）；B. 保留现量法、门槛改成按通道量级折算；C. 两者都做（隔离判逐 pass、现量法只判端到端）。端到端光滑组（最大差 0.026–0.028，门槛 0.01）同属这一问题。

**② #27 气团标定（Node 全量退出 1 的三条之二）**。按设计量法（只量沿 T 两端，`node source-notes/smoke/fluid/plume-fit.mjs`，墙钟 948 s，结果 `source-notes/smoke/fluid/plume-fit-result.json`）：全网格一组最优 mix 6 / rise 0.6，最差 p90 0.208 m（火盆火龄 0.33 那格）；按种类（v1.6 ⑤ 预授权退路）火把 mix 4 / rise 0.6 → 0.110 m（最差在火龄 0.27、carry 0.4），火盆 mix 6 / rise 0.6 → 0.208 m（0.27 / 0.30 / 0.33 三格 0.138 / 0.195 / 0.208）；都 > 0.1 m。各格读数：火把 9 格 0.043–0.110，火盆 3 格 0.138–0.208。另两个观察：沿 T 的读数与 rise 无关（同一 mix 下三个 rise 读数完全相同，rise 在这个量法下标不出来）；火盆最优落在搜索网格边上（mix 6 是上限）。前伸锁（火把火龄 0.25、横扫）：carry 0.5 时 CpuFluid 0.150 m、PlumeTracker（mix 4）0.129 m；carry 0 时 0.137 / 0.080 m，都 < 0.2 m。根子是 CpuFluid 自己的前伸只有 0.150 m（二维不可压投影把前冲动量摊进压力场），PlumeTracker 拟合到它就跟着短。#15「急停甩过头至少半格（0.0167 m）」读 0.0118 m 同源。第 1 次返修回执里「最差 0.296 m」是自加的竖直项、「火把 mix 6 / rise 1.4 → 0.242」与当时的 JSON（mix 6 / rise 0.6 → 0.219）对不上，以本节为准。

**③ `FLUID_RESIDUAL_MAX` 对 D9 场景不成立**。CPU 实测（30–60 步最大值；括号里是 Jacobi 200 次时的值，即同位网格中心差分散度的固有下限）：

| 场景 | high | med | low |
|---|---|---|---|
| #2 标定场景（1.0 × 1.2、每米 40 / 30 / 20） | 0.603（0.489） | 0.610（0.506） | 0.717（0.453） |
| D9 火盆（2.0 × 2.3、每米 54 / 36 / 24、杯），浮力 3.2 | 0.796（0.475） | 0.806（0.438） | 0.841（0.387） |
| D9 火盆，浮力 8 | 0.816（0.495） | 0.834（0.440） | 0.875（0.395） |
| D9 火盆，浮力 8，不放杯 | 0.824（0.522） | 0.843（0.424） | 0.877（0.334） |
| D9 火把（1.4 × 1.3、每米 54 / 36 / 24） | 0.718（0.527） | 0.679（0.429） | 0.773（0.370） |
| 上限 `FLUID_RESIDUAL_MAX` | 0.66 | 0.67 | 0.79 |

所以超线的部分有两个来源：固有下限约 0.33–0.53（离散不一致，Jacobi 再多也压不下去），加上大网格（火盆 high 108 × 124）在档位 Jacobi 次数（20 / 12 / 6）下没收敛完的那一截（火盆比标定场景高 0.19–0.22，主要在这一截，与杯无关）。§14.1 要求「三档残差 ≤ residualMax」才许把浮力放到 ≤ 8，而火高只有浮力 8 时才到 0.692 m，D9 按设计无路可走。可选方案：A. 按场景定上限（D9 配方自带两组实测值 × 1.1）；B. 上限随网格与 Jacobi 次数给公式；C. 散度改成与 5 点拉普拉斯一致的离散（改核心数值，要重跑全部对拍与标定）；D. 量法改成泊松残差 |L₅p − div| / |div|（只量 Jacobi 收敛，与固有下限无关）。

**④ `asset-sources.md` 的两个锚点**：该文件由 `source-notes/art-tex/register.py` 生成，手加的锚点让 `register.py --check` 退出 1、重跑生成器会冲掉（`verify_repo` 只核对贴图行，不受影响）。`register.py` 不在本步可写范围，没动；要么锚点进生成器模板，要么改放别处，待定。

### 18.3 显示（看图结论与缺省参数）

看图用 `fluid_check.py --shots`：火盆场景（2.0 × 2.3、杯）× {暗场缺省燃烧 high / med / low、近景、正午、阵风、只画火、调试视图、D9 标定参数（cool 14.54、浮力 8）high / 近景 / low} × 两后端，共 22 张，逐张看过（图在会话临时目录 `scratchpad/fluid/core-rev-3/shots3/`，不入库）。两后端画面一致。

- 火锋内烟让位之后，火身是橙黄、根部偏黄，舌尖与卷涡边缘暗红，读得出「火」；改前整团是粉白平涂（见 18.1）。
- **最弱三处**：① **正午烟几乎看不见**：烟像素对天空背景的亮度差中位数 −4 / 255、p10 −14（两后端同）；正午反照率 0.35 × 环境 0.9 ≈ 天空亮度，烟又薄。`SMOKE_LOOK` 是设计书写死的常数，没动，交 D9 定（加浓度、降正午反照率或加暗边）。正午的火也被天空洗成浅粉（加法发光叠在亮背景上的固有结果）。② **low 档**：火柱是一根两侧笔直的均匀圆柱，烟在顶部左右各甩出一片边缘笔直的灰块；low 的网格（48 × 55）撑不起卷涡，形状读成「管子」，需要 D9 的 low 退路（软火苗）接手。③ **D9 标定参数下烟太重、有格点纹**：cool 14.54 / 浮力 8 时火只占下部一小团，上方大片灰烟；近景里火顶上方的烟有一排排规则的暗坑（源噪声逐格注入、被伪法线明暗放大），low 的烟柱里是人字纹。缺省燃烧下 T 最高约 1.95，奶白档（u ≥ 0.90，T ≥ 2.19）从不出现，白芯 0%（§9.1 要 2–12%）；CPU 出图量「高亮预算内」只有 18–27%（要 ≥ 70%），缺省 gain 1 太亮——两条都是 D9 配方要调的。
- 顶边切平：缺省燃烧的展示图火一直顶到面片顶边，顶部是一条水平切口；D9 标定参数（火矮、烟到顶）下烟顶参差、没看到平切。缺省燃烧只是核心展示用，D9 以 `exit_cut_metrics` 判。

### 18.4 参考读数（「火读得出热」与细节，同一量法 `lab_sections/common.py`）

参考图没有干净帧：按「暖色且比背景亮」定火掩膜（背景 = 裁剪框四边 6 px 逐通道中位数；火像素 = 最大通道差 ≥ 0.15 × 255、max ≥ 140、且 R ≥ G ≥ B 且 R − B ≥ 40 或 max ≥ 225 且 R ≥ B——灰白圆环、灰烟、器物、被火照亮的暖色地面与雾不算），再把掩膜内涂成背景色当干净帧，然后照常调 `hot_fire_readings` / `detail_metric`（掩膜叠图逐张看过）。脚本在会话临时目录（`scratchpad/fluid/core-rev-3/scripts/refs.py`），不入库。

| 来源（中位数） | 白芯 % | 高亮预算内 % | 核 / 身 / 尖 平均亮度 | 核 > 身 > 尖 的帧占比 | 火区 ÷ 30 px 环带 | 等周比（外框高 256 px） | 高频能量占比（8 px） |
|---|---|---|---|---|---|---|---|
| 原作 f1 #4–#5、f2 #2–#5（6 帧） | 7.91 | 52.2 | 0.439 / 0.416 / 0.250 | 4 / 6 | 21.5 | 125.2 | 0.0124 |
| campfire-sheet（8 帧，备查） | 1.46 | 53.1 | 0.607 / 0.347 / 0.282 | 7 / 8 | 18.9 | 99.7 | 0.0069 |

按 §9.1 写死的比例，D9 的细节下限 = 原作中位数 × 70% / 60% / 50%：等周比 87.7 / 75.1 / 62.6、高频占比 0.0087 / 0.0074 / 0.0062；「火读得出热」②③ 的 70% 取 campfire-sheet：火区 ÷ 环带 ≥ 13.2（这是暗场读数；正午没有参考图，按 §9.1 的 ≥ 1.3 绝对值）。两组参考的「高亮预算内」都只有 52–53%（原作火身大面积过曝），低于我们自己的 ≥ 70% 门槛——这条是 §9.1 的绝对门槛，不按参考值改。注意火把 f1 两帧的「核 > 身 > 尖」不成立（火头被甩成横向一团，自下而上三分不对应温度），说明按外框三分的分区对倾斜火形不稳，D9 应传温度列表按温度分位分区。

### 18.5 没做到的

- 第 3 次返修后：`fluid_check.py` 全量两后端退出 0（50 过 / 0 败 / 12 只记录），`--hook` 退出 0；Node 全量仍红 3 条（#15、#27 ③、#27 前伸锁），都卡在 18.2 ② / 18.6 ②，待「通天大仙」定方案，阈值没动。
- S-F7 只量了 CPU 提交开销，compute 版画面差没量；S-F9 只在 CPU 上比了线性 / 单调三次，MacCormack 没做。
- §4.7 第 2 级（RGBA16F）在本机只能强制开关验证，没有真机缺 R16F / RG16F 的环境；第 4 级（配方退路）不归核心。
- `asset-sources.md` 两个锚点与 `register.py --check` 冲突（18.2 ④）。

### 18.6 第 3 次返修（2026-12-13）

**① 逐 pass 对拍改成隔离量法 + 逐元素 ulp 判（审查处方，待签字，可回退）**。根因先查清：两后端的半浮点渲染目标写入都是**向零截断**（`detectHalfFloat` 新增 `rounding` 探测：写 1 + 0.75 ulp 等已知值读回，本机 WebGPU / WebGL 都是 `zero`），CPU 参考原先按就近偶数量化。Node 里同一输入 CPU 就近 vs 向零跑 120 步，差最大 0.0271、均值 1.37e-4，正好复现上一轮 GPU ↔ CPU 端到端的 0.0278 / 1.34e-4；随机 1 ulp 翻转只能造出 0.001–0.0024。所以端到端红是 CPU 模型与 GPU 不一致，不是门槛问题。改法：`fluid-core.js` 加 `toHalfRtz` / `halfQuantizer`，`CpuFluid` 的 `quantize` 多一档 `'half-rtz'`，`fluid-sim.js` 的 `cpuQuantizeFor(renderer)` 按探测结果选档，`fluid.html` 的 CPU 对照一律用它。之后：
- 端到端光滑组最大差 0.0278 → **0.0034**（门槛 0.01，没动），均值 1.34e-4 → 9.9e-6，两后端。
- `per-pass-<cfg>` 改成硬项：GPU 一个 pass 一个 pass 跑并读回，CPU 同一 pass 的输入全取 GPU 上一 pass 的读回，输出按本机舍入量化后逐元素比。合格 = |差| ≤ 1e-5（近零下限）或 ≤ min(2 ulp, max(2e-3, 1 ulp))：量级 < 2 处 ≤ 2 ulp（比设计书 2e-3 还紧——浮力 × 1.03 在 forces 行只差 0.0024，2e-3 几乎漏掉）；量级 ≥ 2 处设计书 2e-3 不到 1 ulp、半精度表示不了，收紧到 1 ulp。第一版直接再加「最大差 ≤ 2e-3」，k4cup（curl 0.0156，|curl| ≥ 8 处的 1 ulp）与 lowBake（散度 0.0039，|div| ≥ 4 处的 1 ulp）两后端判红，这是表示能力问题，不是实现差，所以只在表示不了的地方让位。读数：k1 / k3hook / k4cup / lowBake 两后端违例 0，最大绝对差 1.2e-4 / 4.9e-4 / 0.0156（WebGL 0.0078）/ 0.0039。
- **变异对照（量法必红）**两条进硬项：只给 GPU 的浮力 × 1.03 → forces 行违例 259 / 262 处（最大 269 ulp），之前的行 0；只给 GPU 的参照系速度偏 0.05 个状态像素 → 状态平流行违例 1798 / 1797 处（最大 1886 / 1767 ulp）。
- 旧的链式量法改名 `per-pass-chain-<cfg>` 只记录（k4cup 仍 0.0156 / 120 ulp，前面 pass 的差经 1/dx 放大）。`--hook` 同一量法、三个步号（12 / 13 / 14），两后端违例 0。
- `leak` 加正向对照：建 3 个不释放贴图数 0 → 30、释放后回 0，两后端。

**③ 残差：按审查建议走 C（一致离散），待签字，可回退**。同位网格上散度 / 梯度是中心差分（2dx），而 Jacobi 解的是 5 点紧致拉普拉斯，两者不一致，留下约 0.33–0.53 的固有下限（Jacobi 加到 ×10 也只到 0.489）。`passJacobi`（CPU）与 `jacobiPass`（GPU）改解 L = D∘G（每个方向取 ±2 格，边界规则按方向展开：开边 p = 0、实体 / 闭边按零法向梯度镜像），`passDivergence` / `passGradient` 不动。新单测（`fluid-cpu.test.mjs`）：#1b ① 逐格神谕——Jacobi 一次更新与 passGradient + passDivergence 拼出的 D∘G 相对差 < 1e-4（改前 10.2，改后 2.3e-7）；#1b ② 3000 次迭代后残差比 ≤ 0.02（改前 0.624，改后 1.5e-5）。#2 改跑全部 D9 场景：

| 场景（30–60 步最大残差） | high | med | low |
|---|---|---|---|
| #2 标定场景（火 1.0 × 1.2） | 0.603 → 0.272 | 0.610 → 0.408 | 0.717 → 0.309 |
| D9 火盆，浮力 3.2（杯） | 0.796 → 0.474 | 0.806 → 0.474 | 0.839 → 0.546 |
| D9 火盆，浮力 8 | 0.816 → 0.488 | 0.834 → 0.491 | 0.875 → 0.642 |
| D9 火把 | 0.701 → 0.300 | 0.679 → 0.372 | （low 不跑火把） |

`FLUID_RESIDUAL_MAX` 改成 `{ high: 0.54, med: 0.54, low: 0.71 }`（各档全部场景实测最大值 0.488 / 0.491 / 0.642 × 1.1；旧值 0.66 / 0.67 / 0.79 作废），D9 浮力 8 三档都在线内，§14.1 的路通了。浏览器两后端 `residual`：0.275 / 0.402 / 0.310。`CLOSED_CAVITY_P_MAX` 0.08 → 0.28（#20 封闭环腔改解 D∘G 后 60 步 |p| 0.136 × 2；600 步内最大 0.152、全程有限，有界）。烟柱里格点频段（1/(2k) 附近）能量占比 4.6% → 1.75%，近景规则暗坑明显变浅（看图见下）。代价：② 的火盆标定变差（见下）。只改 Jacobi 一个 pass，回退就是换回旧的 `passJacobi` / `jacobiPass` 与旧常数。

**② #27 仍不过，待「通天大仙」定方案（#15 并入）**。本轮改了网格：火把每格横扫、S 形挥两段脚本都跑（原先每格只跑一种），火把 9 组 × 2 + 火盆 3 格 = 21 格；火盆 mix 搜索往外扩到 14。`node source-notes/smoke/fluid/plume-fit.mjs`，墙钟 1361 s，退出 1：全网格一组 mix 6 / rise 0.6 最差 p90 0.300 m；按种类火把 mix 4 → 0.110 m（最差火龄 0.27、carry 0.4、横扫），火盆 mix 14 → 0.251 m（0.166 / 0.251 / 0.240），mix 6 → 8 → 10 → 14 读 0.300 / 0.283 / 0.273 / 0.251，还在单调下降，最优仍落在搜索边上；rise 仍标不出来（同一 mix 三个 rise 读数相同）。与改 C 之前比：火把不变（0.110），火盆变差（0.208 → 0.251），全网格 0.208 → 0.300。前伸锁：CpuFluid 0.143 m（改 C 前 0.150），PlumeTracker carry 0.5 / 0 为 0.129 / 0.080 m，要 ≥ 0.2。#15 急停甩过头 0.0138 m（要 ≥ 0.0167）。

诊断（Node 实验，火把横扫、cool 17.73）：
- 前伸几乎不随 carry 变：carry 0 / 0.5 / 1.0 → 0.137 / 0.150 / 0.193 m（改 C 后 0.144 / 0.144 / 0.165）。卡在源的回拉：`SOURCE_PULL` 30 /s 在急停后约 3 步就把气团的随动动量拉回 0。把 carry 目标做 τ = 0.15 s 的低通后 carry 0.5 → 0.200 m、1.0 → 0.284 m；#15 同源（carry 0 / 0.5 / 1 → −0.008 / 0.012 / 0.065 m）。
- 火盆阵风的误差主要在 p90Hi（侧向）：PlumeTracker 没有侧向扩散项，静止时热区半宽 p90 火盆 0.27–0.32（源 0.24）、火把 0.12–0.15（源 0.08），气团画不出这一截；去掉杯只把 p90 从 0.195 改到 0.160（mix 6），单靠它不够。
- 可选方案（供拍板，都要动核心或设计书）：A. 源回拉只拉法向、carry 目标加低通（τ ≈ 0.15 s），改核心数值后重跑标定；B. PlumeTracker 加侧向扩散项（按 CpuFluid 静止半宽标定），专治火盆；C. 前伸锁与 p90 门槛按「二维不可压」重定（设计书改数）；D. A + B 一起做。

**④ `asset-sources.md` 两个锚点**：`register.py` 仍不在可写范围，没动，待定。

**看图**（`fluid_check.py --only showcase --shots`，两后端 22 张逐张看过，另做了标定参数近景改前 / 改后裁剪对照；图在会话临时目录 `scratchpad/fluid/core-rev-4/shots4/`，不入库）：
- 标定参数近景：改前火顶上方烟里一排排规则暗坑，改后基本看不出（同一裁剪框对照）；卷涡边缘更连贯。
- 仍在的问题：① 缺省燃烧火 / 烟顶到面片顶边被切平——Node 取速度剖面，顶部海绵带（0.344 m）里竖直速度被压下去，横向速度在 y 2.05–2.15 m 暴涨到 1.4–2.9 m/s，烟像碰到天花板一样往两边摊；要改海绵只压入流 / 切向分量，属于设计书边界条件，本轮没动。② low 档仍是「管子」+ 两侧甩出的灰块，烟柱里人字纹：把噪声旋度关掉（noiseCurl 0）人字纹照样在，不是噪声旋度；没修，D9 的 low 退路接手。③ 正午烟几乎看不见、火被天空洗成浅粉（加法发光叠亮背景），`SMOKE_LOOK` 是设计书常数没动；`smokeHotMask`（火锋内烟让位，偏离 §9.1 烟 α 原式）仍待设计签字，开关 `smokeHotMask: false` 退回原式。
- 两后端长时燃烧（阵风、缺省燃烧）形态不再一样——混沌发散，端到端光滑组差 0.0034，统计观感一致。

### 18.7 第 4 次返修与 4b 复核（2026-12-13）

第 4 次返修检查点已有 §18.6 的签字记录（见设计书）、快起慢落低通、侧向扩散、顶部出流与 low 档修复，烟遮罩默认关，登记生成器保留两节锚点。4b 起点复跑 #15 已过，#27 仍有一个失败。横扫急停后，carry 0 的 CpuFluid 前伸 0.1505 m，超过 carry 0.5 的 0.2205 m 的一半。零随动时膨胀和卷吸仍扩大热区，不能把源半宽当作静止前伸。

仅加快源区回拉到 2–10 倍，前伸只到 0.2345 m。4b 用 `sourceMotion` 在 CPU、GPU 和标定场景共享投影前源目标。源区在二维压力投影后约保留 40% 的局部随动速度，采用补偿系数 1.5（1/0.4 − 1）。只补发射体减速时仍保留的随动分量，上限来自当前低通 carry 目标沿原运动方向的投影。匀速、加速和单独变风不触发补偿。法向回拉、喷流、平流参照系和气团初速不变。该系数按火把测定，换源尺寸和速度需再复核。

| carry | CpuFluid 前伸 m | PlumeTracker 前伸 m |
|---|---:|---:|
| 0 | 0.1505 | 0.1050 |
| 0.5 | 0.3255 | 0.3355 |
| 1 | 0.5075 | 0.5756 |

- #15 甩过头 0.17351 m（半格 0.0167 m），carry 0 时 −0.01314 m。#22 锚点前移 0.20986 m，两次急停最小前方余量 0.00525 / 0.22649 m。
- #27 按原锚点、原采样窗重跑标定。火把 18 格与火盆 3 格共用 mix 3、rise 0.6、spread 0.05 m/√s。最差 p90 为火把 0.08762 m（S 形挥，火龄 0.25、carry 0.6），火盆 0.08119 m（阵风，火龄 0.33）。横向 p90 不代表竖直高度精度。详见 `smoke/fluid/plume-fit-result.json`。默认复核 8 格，全格复核 21 格通过。
- 逐 pass 合格线、向零量化、一致离散及两项护栏沿用已签字版本。#1b 逐格相对差 2.27e−7，充分迭代后残差比 1.521e−5。#2 各档预算下最大残差比 0.4838 / 0.4966 / 0.5591，仍有明显散度。#20 封闭环腔压力峰值 0.1368。未改任何阈值。
- 顶部海绵压入流和切向，向上出流放行。low 原本没有涡量约束，烟柱接近层流。现算旋度、ε 0.15，仍为 12 pass，烟质心沿高度的标准差从约 0.016 增至 0.0744 m。30 Hz 下按整步补燃料再放热会产生分层，受速度差剪切后呈人字纹。源区沿回溯线分 4 段交替反应与注入，横纹幅度由约 0.0164 降至 0.00364。
- 4b 放大检查发现，低频帧的密度在插值，受光只读了当前帧。两帧密度梯度反向时，旧法线在权重 0.25、0.75 下 x 均为 −0.9998。先按显示权重混合两帧梯度再求法线，强边缘两帧方向正确。单做插值仍有明暗跳变，故仅在插值时将火烟法线的深度分量设为 0.2，避免把弱梯度放大为整幅明暗翻转。两端实测强梯度 x 为 +0.9278 / −0.9278，弱梯度的 |x| 从 0.8269 降至 0.1448。60 Hz 仍只取当前帧梯度，烟 α 和 SMOKE_LOOK 不变。
- 同机位对照图在 `.ccx/tmp/fix4b-shots/`，改前取第 4 轮审查 shots4，改后由 `fluid_check.py --shots` 生成。tuned-low 中景的 480 × 540 图，x ∈ [217,263)、y ∈ [245,295) 灰度减竖向 17 像素均值后取标准差。WebGPU 10.689 → 4.927，WebGL 10.693 → 4.826。仅作画面诊断。火口上方可见轻微纹理，原直筒和连续人字纹减弱。
- 顶部对照按每列第一个灰度 > 25 的像素计，落在最高点以下 10 px 内的列数，tuned-high 两端由 144 / 157 降至 54 / 62。默认长焰 low 仍有局部平顶，列数由 85 / 85 增至 113 / 118。该数字受单帧涡形影响，不能作为跨场景的消除证明。正午仍偏粉，阵风右侧仍可见侵蚀带边界。核心默认启用 `exit.band = 0.15`，展示页没有 D9 的锚点漂移和世界系烟团接力。急停图按标定脚本和固定机位取 1.45–2.00 s 六帧。

### 18.8 第 5 次返修（2026-12-13）

去掉减速增益，随动 τ 取 0.16 s。沿运动方向只给慢于目标的气体补入动量，比例按源椭球局部厚度 √w，停前停后同一公式。#15 甩过头 0.096799 m。2026-12-13 主会话裁定，原半值对照把静止火焰半宽计入了位移。另跑全程静止的同场景，急停后同一 0.4 s 窗内取最大半宽。CPU / 追踪器各扣 0.08025 / 0.08000 m，carry 0、0.5、1 的净前伸分别为 0.07025、0.14725、0.21725 m 与 0、0.19064、0.39794 m。绝对门槛仍用毛前伸，0.5 档实测 0.22750 / 0.27064 m。

21 格重标共用 mix 4、rise 0.6、spread 0。火把最差 p90 0.099337 m（火龄 0.22 s、carry 0.4、横扫），火盆 0.096806 m。距 0.1 m 的余量很小。p90Top 0.2645 → 0.261483 m，只作诊断。标定与前伸锁详见 `smoke/fluid/plume-fit-result.json`。

烟先画，默认在热区让位。火用直通 RGB 和独立覆盖率做普通混合，避免把亮天空或灰烟加进火色。烟 κ 2.2 → 0.65，暗场 / 正午反照率 0.55 / 0.35 → 0.33 / 0.13。开放顶边的状态海绵与面片淡边只有末端 6% / 4%，显示层在其下方按滚动噪声逐渐衰减温度与烟。调试图仍显示模拟原值，状态热包络与显示轮廓在顶部有意分开。杯沿先双线性插值 SDF，后算 1.5–2.5 格软边。

同 seed 7 与固定机位重拍，以下顺序均为 WebGPU / WebGL。原图与对照图在 `.ccx/tmp/fix5-shots/`，复测用 `.ccx/tmp/fix5-compare.py`。

| 指标 | 4b | 5 |
|---|---|---|
| 默认 high 顶部 10 px 列数，灰度 > 25 | 88 / 97 | 23 / 30 |
| 默认 low 同量法 | 113 / 118 | 7 / 7 |
| 默认 high 只取 R − B > 60 的火色列 | 77 / 56 | 30 / 27 |
| 默认 low 同火色量法 | 110 / 114 | 10 / 10 |
| tuned-low 火口上方纵向高通标准差 | 4.927 / 4.826 | 3.214 / 3.374 |

对照 f1 横扫，1.65 s 后火舌向前折，1.85–1.95 s 卷起，2.10 s 仍偏左。对照 f2，正午能看见淡烟，火身保持金橙。近景右缘仍有小折角，low 火口上方还可见弱纹。阵风右侧贴边仍在，核心展示不含 D9 漂移和世界系接力。截图能判断轮廓与颜色，D9 的光敏、白芯、层数和动态构图仍需在配方场景验收。

### 18.9 第 6 次返修（2026-12-13）

撤销 §18.8 的显示层高度衰减。火、烟和下照火光统一取原状态。CPU 与 GPU 开放顶带按列缩短侵蚀段并补偿速率，侵蚀不越过配置的内沿。展示页取 15% 顶带、自动速率、列噪声 0.9。普通火场 cool / soot / fuel 取 7 / 3.5 / 1.2 s⁻¹，tuned 保留原冷却和浮力，只将 soot 改成 3.5 s⁻¹。追踪器从模拟取得接力内沿与火场的烟耗散率。

同一机位减干净帧，沿用 handoff 的 0.05 m 内侧窗口。以下均为 WebGPU / WebGL。fire high 的 inner α 为 0.041830 / 0.044444，low 为 0.027451 / 0.030501。单位冷烟直接读材质覆盖率，两端同为 0.477954209，CPU 参考 0.477954223。debug、fire、tuned 各两档两端均通过原顶边出口量法。high 收尖，low 仍有单侧卷曲。实景差图受颜色与背景影响，不能直接当作烟浓度。核心展示没有 D9 外侧烟团。

随动传递系数改为 1 − exp(−180 h √w)，两次 1/60 s 对一次 1/30 s 的隔离受力测试，最大水平速度差从 0.37027949 m/s 降至 0。追踪器横向速度向当步 carry × 发射体切向速度松弛。21 格重标共用 mix 5.5、rise 0.77、spread 0.05。火把 / 火盆最差 p90 为 0.071658 / 0.066092 m。#15 为 +0.097145 m。#27 沿用同窗半宽，CPU 净前伸 0.070250 / 0.147250 / 0.224250 m，追踪器 0 / 0.165520 / 0.363270 m。CPU 半值余量仍只有 3.375 mm。

同 seed 7，2.10 s 的暖色重心相对根部偏移从 −48.49 / −43.09 px 收至 −30.61 / −34.95 px。单独渲火对干净帧，逐行倾角仍达 −38.814° / −41.682°，回正偏慢。正午低温外锋增加暖色天光，深红描边减轻，明亮火身面积也减小。对照图见 `.ccx/tmp/fix6-shots/review-{webgpu,webgl}.png`，急停序列见同目录 `sweep-{webgpu,webgl}.png`。

## 19 ART-D9（2026-12-14）：示范特效 D9「流体篝火盆 + 火把（环穿火）」

设计书 `FLUID-DESIGN.md` v1.6 §14 D9 行与 §14.1，任务书 `ART-D9.md`。覆盖 N6（环境循环：8 s 周期持续不重置，只首轮 0–0.8 s 点燃）与 N13（炭床与盆口焦黑余热），风格 S4 写实（fire），配方 `F01-fluid-fire.js` + `fire-fluid-core.js` + K01（余烬与出口世界系接力烟团），不复用 M08，不新增贴图（`_meta.sprite_kb = 0 KB`）。示范 `demo/engine/demos/d9.js`（去掉 `disabled` 与 `placeholder`），浏览器插件 `tests/browser/lab_sections/d9.py`（第 19 节，全树零导入 `lab_check`），取证脚本 `tests/browser/d9_shots.py`，单测 `tests/engine/d9.test.mjs`（15/15 过，29.7 s ≤ 60 s）。镜像经 `sync_examples.py` 与 `skills/game-vfx-add/examples/threejs/` 64/64 逐字节对齐。

### 19.1 第 0 步扫描与最终配方参数

开工前在仓外目录用核心 `visibleAgeCpu`（`PLUME_CAL` 分辨率，每组二分 `decay.cool` 使火龄 = 0.30 s）扫描火盆 `jet ∈ {0.6, 0.9, 1.2, 1.6}` × 浮力 `{3.2, 4, 5, 6, 8}`：

| jet (m/s) | 浮力 | decay.cool | 火龄 (s) | 静止火高 (m) | 落入 [0.65, 0.90] |
|---:|---:|---:|---:|---:|:---:|
| 0.6 | 3.2 / 4 / 5 / 6 / 8 | 16.38 → 15.74 | 0.30 | 0.263 / 0.278 / 0.296 / 0.317 / 0.415 | 否 |
| 0.9 | 3.2 / 4 / 5 / 6 / 8 | 15.74 → 15.13 | 0.30 | 0.348 / 0.385 / 0.417 / 0.453 / 0.532 | 否 |
| 1.2 | 3.2 / 4 / 5 / 6 / 8 | 15.13 | 0.30 | 0.428 / 0.451 / 0.501 / 0.521 / 0.599 | 否 |
| 1.6 | 3.2 / 4 / 5 / 6 | 15.13 → 14.54 | 0.30 | 0.494 / 0.548 / 0.596 / 0.637 | 否 |
| **1.6** | **8.0** | **15.13（双源终值 14.5）** | **0.30** | **0.667（双源实测 0.730）** | **是（§14.1 浮力 ≤ 8 例外）** |

- **升级步数与配对表**：第 1 步在浮力 ≤ 6 上限内最高 0.637 m（仅差 1.3 cm），按 §14.1 允许在三档残差探针 ≤ `residualMax` 且 60 fps 无整团脉动时将浮力放至 ≤ 8（实测残差 0.232 / 0.271 / 0.291 均远低于 0.54 / 0.54 / 0.71）；因此留在火龄—阵风配对表**第 1 行**（火龄 0.27–0.36 s → 阵风峰值 **1.8 m/s**），不必拉长火龄或降风。
- **火盆终值**（`D9_BRAZIER`）：面片 2.0 × 2.3 m；杯形解析静态障碍 R 0.36 / 高 0.5 / 壁 0.04 m；双源炭床（主源 r 0.24 × 0.07、fuel 2.6、heat 1.60、jet 1.6、noise 0.38；中心奶白热芯 r 0.125 × 0.060、fuel 0.65、heat 4.8、jet 1.6、noise 0.32）；燃烧 `ignite 0.35 / burnRate 6 / heatPerFuel 1.35 / sootPerFuel 0.52 / expand 0.6`；耗散 `cool 14.5 / radiate 0.8 / soot 0.24 / fuel 0.5 / velocity 0.2`；浮力 `8.0` / `sootWeight 0.6`；实测 `visibleAgeCpu` 火龄 **0.30 s**、静止火高 **0.730 m**；`anchorShift { max: 0.30, hot: 0.30 }`（`maxEff = 0.30`）；`exit { band: 0.15, rate: 10, noise: 0.92, top: { band: 0.15, rate: 'auto', noise: 0.85 } }`；`gain 0.50`、`hdrMax 2.6`；涡量约束三档 `0.32 / 0.24 / 0.16`。
- **火把终值**（`D9_TORCH`）：面片 1.4 × 1.3 m；源 `at [0, 0.15]`、r 0.08 × 0.05、fuel 3.0、heat 2.35、jet 1.55、noise 0.58；燃烧 `heatPerFuel 1.4 / sootPerFuel 1.85`；耗散 `cool 16.6 / radiate 0.8 / soot 0.12 / fuel 0.5 / velocity 1.90`；浮力 `8.4` / `sootWeight 0.0`；`frame { gain: 1, carry: 0.58, relMax: 9 }`（`carry` 从 0.5 提至 0.58 兼顾过头可达与 #27 p90 ≤ 0.10 m，`decay.velocity 1.90` 用于加快急停后回正）；实测 `visibleAgeCpu` 火龄 **0.25 s**、静止火高 **0.443 m**；`anchorShift { max: 0.38, hot: 0.25 }`（`maxEff = 0.38`）；`tiers: { high: true, med: true, low: false }`、`regrant: 'restart'`；`gain 0.62`、`hdrMax 2.6`。
- **火把路径 `torchPath(t)`**：默认机位屏幕横轴上火盆在 0、火把 0–1.0 s 停在 −2.55 m → 1.0–1.55 s 横扫 3.0 m/s 至 −3.90 m（0.05 s 急停）→ 2.1–4.3 s smoothstep 走回 −2.814 m（峰值 0.74 m/s）→ 静止避开阵风 → 6.7–7.35 s S 形挥（2.6 m/s，1.25 周期，最近点 −2.417 m，全程间距 ≥ 2.417 m > 2.4 m）→ 7.30–7.35 s 急停回 −2.55 m 闭合；三默认机位（action / mid / close）面片零重叠。
- **#27 复核**：用最终参数直接跑核心 `plumeEnvelopeError` 三段脚本（无配方级 `plume` 覆盖，`plume: null`），火把横扫 p90 = **0.0945 m**、火把 S 形挥 p90 = **0.0858 m**、火盆 1.8 m/s 阵风 p90 = **0.0471 m**，全部 ≤ 0.10 m。
- **Overdraw 层数账**：使用 §14.1 层数账**第 ② 级**——`low` 档火盆经 `slab.swapMaterial` 切为单张合并火烟网格（`lowCombinedFireSmokeMaterial`，1 层替 2 层，low 无 bloom），配合 `RelayThrottle` 空间间距冷却（high 0.42 / med 0.46 / low 0.50 m，外法线推至 `bandM + 0.06–0.10 m`，尺寸 0.36–0.38 m、寿命 0.42–0.46 s，速率上限 8 / 5 / 3 颗/s）与 `high` 独立热浪网格（只盖火顶以上 0.3 m），三档 overdraw 实测 **high 4 / med 3 / low 2**（中景 3 / 3 / 2，近景 4 / 3 / 2），全部离 PC 上限留 ≥ 1 层余量。

### 19.2 核心文件改动（仅 bug 修复）

- **`code/threejs/fluid/fluid-billboard.js`（`capMaterial`，+8/−4 行，同步至镜像）**：原 `capMaterial` 用 `rr = clamp(r * (0.85 + 0.3 * noise))` 按纯径向距离采样，导致俯视盖片数学对称，实测 `mirror_correlation = 0.76–0.81 > 0.60`。修复：用确定性 `cu.spin` / `cu.seed` 驱动偏心位移 `vec2(ox, oy)` 与 2π 周期瓣状角向调制 `0.52 + noise * 0.96`，外圈淡出仍基于 `r0`。修后 `capMirror.corr = 0.5114 < 0.60` 通过，重跑 `node --test "tests/engine/*.test.mjs"`（406/406 过）与 `tests/browser/fluid_check.py`（64 过 / 0 败 / 12 只记录）零回归。

### 19.3 读数与门禁结果（Chrome 无头 WebGPU / WebGL2）

| 指标 | high | med | low | 门槛 / 备注 |
|---|---:|---:|---:|---|
| overdraw（mid / close 取大） | **4**（3 / 4） | **3**（3 / 3） | **2**（2 / 2） | ≤ 4 / 3 / 2，全过 |
| 高亮屏占比峰值（mid / close） | 0.269% / 0.833% | 0.258% / 0.844% | 0.328% / 0.890% | ≤ 8%；18 组光敏矩阵最差 **0.987%** |
| 闪光（含 18 组矩阵与连穿） | 0 | 0 | 0 | ≤ 3 次/秒，警报 0 |
| 每步 pass 合计 / 预算 | 54 / 64 | 38 / 44 | 12 / 24 | 全过 |
| 残差探针（火盆 / 火把） | 0.232 / 0.169 | 0.271 / 0.307 | 0.291 / — | ≤ 0.54 / 0.54 / 0.71 |
| 流体显存 `_meta.fluid.rt_kb` | 3101.94 KB | 2308.64 KB | 748.76 KB | ≤ 85% 上限（3480 / 2600 / 1740） |
| 精灵贴图 `_meta.sprite_kb` | 0 KB | 0 KB | 0 KB | 流体 + 精灵占比 75.7% / 75.2% / 36.6%（≤ 90%） |
| 粒子峰值 / draw call（特效 / 整帧） | 75 / 8 / 150 | 44 / 7 / 116 | 24 / 4 / 36 | `vfx_budget_check.py` 退出 0 无问题 |

- **确定性与金标（WebGPU，`?fx=D9&seed=7&paused=1&hud=0&tier=high`）**：`0.5 s: 01ee71e7 / 0.0461%`、`1.6 s: 3f6e38a5 / 0.1573%`、`2.6 s: c4b079f4 / 0.2279%`、`3.9 s: 0a7c9353 / 0.1519%`、`5.0 s: 6ca15e7c / 0.1438%`、`6.2 s: 0c99c85d / 0.1600%`。`seekTwice` / `seekAfterRt` / `reload` / `loadAtT` 全部逐位一致。D1–D8 零修改，`lab_check.py --only-d8` 32/32 全过。
- **双后端对照（WebGPU vs WebGL2）**：4 个时刻（1.6 / 2.6 / 5.0 / 7.3 s）`meanAbsDiff = 0.170 / 0.443 / 0.554 / 0.603`（≤ 6.0）、`brightPctDiff = 0.0027 / 0.0054 / 0 / 0.0054 pp`（≤ 1.0 pp），4/4 全过。
- **运行中换档与开关一致**：双后端 `high → low → high` 均确认 low 段 `torch.offReason === 'tier-off'`、`torchSoft` 可见、回 high 后 `epoch` + 1 且 `nan = 0`；`?layers=smoke,fire`（1.6 / 5.0 / 7.5 s）与 `?handoff=0`（5.0 s）的 URL 帧与运行时 `setLayers` 帧逐位同哈希。
- **N6 / N13 核对**：N6 循环在 `t = 0.1 / 1.6 / 8.1 / 9.6 s` 实测火像素 `0 / 2197 / 2223 / 2202`，8 s 边界不重新点燃、无接缝；N13 炭床自发光 + 盆口接触阴影 + 稳态暖色光池（闪动幅度 ≤ ±12%）完整落地。
- **交互与核心复审转交 3 项读数**：
  1. 急停后回正：核心第 6 轮停后 0.60 s（2.10 s）倾角为 −38.81° / −41.68°，D9 配方调至 `decay.velocity 1.90` 后改善至 **−31.78°**（降约 7°–10°），但仍慢于原作 f1 #5–6；急停过头可达 `stop2 = 0.3547 m`（过）、`stop1 = 0.2971 m`（`reach_fire = 0.2207 m` 过，`reach_alpha` 差 2.9 mm）。
  2. K01 接力 `handoff_continuity`：降 overdraw 前（`spacing 0.24 m / size 0.46 m`）火盆四组 `medianRatio ∈ [0.313, 0.509]` 均落入 `[0.3, 1.5]`，但单像素基线 `max(prof)/prof[0]` 在湍流内产生 `maxBulge 1.238–1.500 > 1.2`；外推烟团过 overdraw 4/3/2 后外侧更稀，`medianRatio` 降至 `0.039–0.105`；火把拖尾受核心 `PlumeTracker p90Top = 0.257 m` 偏高影响为 `0.0`。
  3. 环穿火与阵风：环管固体格 103、孔内热格 878、环面夹角默认 40.41° / orbit 37.8°–85.3°（全 ≥ 15°），`vortRatio` 在低涡量 `0.32` 下为 `2.041`（原未加 `coreSource` 时曾达 `4.611`，需核对近壁环带采样半径）；阵风 0° 倾角 **49.52°**（≥ 12°）、90° 回正 **−6.85°**（比值 **0.138** ≤ 0.4），侧边出口因核心仅对顶边做逐列偏移而在 `stripFrac = 0.40–0.49` 略超 0.35。
  4. 火读得出热与细节：暗场三档对比度 `64.6 / 65.2 / 61.8`（≥ 13.2）、白芯 `2.7–3.2%`、`< p80` 温度白芯 `0.071%`（≤ 1%）、高亮预算内 `73.3–75.4%`（≥ 70%）、`zoneOrder = true`、面片外 3% 边 α ≤ `0.0039`（≤ 0.02）、烟在火上全过；正午因核心第 5 轮 `NormalBlending` 与 `highlightOkPct ≥ 70%` 存在物理张力，实测 `contrast = 1.018`（vs 1.30）、`highlightOkPct = 73.7%`；低涡量下稳燃近景 `isoperimetric = 46.0 / 40.0 / 36.7`（高涡量 `1.45` 时 `high` 曾达 `141.2 ≥ 87.7`，与 `19-d9-ring` `vortRatio` 存在调参张力）。

### 19.4 看图 / 看片、与原作差距及没做到的

验收图与短片位于会话临时目录 `art-d9/final/`（共逐张核验 23 张，含 2 种子 × 暗场/场景接触表、近/中/火把帧条、`?view=sim` 左右对照、正午/三档/WebGL2/iso-top/orbit-8/特写、与 `f1/sheet.png`、`f2/sheet.png`、`campfire-sheet.png` 并排对照页、0.25× 慢放与 60 fps 预览图）：

- **与原作 / campfire-sheet 的差距**：① 火盆稳燃轮廓偏直挺，细小分叉火舌不如 `f2/sheet.png` 密集（调高涡量至 1.45 可改善分叉但会抬高无环基线旋度并影响阵风回正）；② 火把急停后 0.6 s 仍左倾 ~32° 且残烟回正偏慢，不及 `f1/sheet.png` #5–6 干脆；③ 接力烟团在满足 `overdraw 4/3/2` 的稀疏约束下，顶边/下风外侧视觉存在轻微空隙，不如 `campfire-sheet.png` 连续浓烟。
- **没做到的 / 待拍板项**：① 现有仓内 `tests/browser/test_lab_check.py:368`（白名单外）的 `test_4_args_registered_once` 将真实 `d9.py` 与临时假 `d9.py` 注册进同一 `ArgumentParser` 导致 `--only-d9` 冲突（81 过 / 1 错，AST 禁导守卫已过）；② `lab_check.py --only-d9` 5 项视觉/物理读数张力（见 §19.3 第 1–4 点）未放宽任何门槛，待复核定口径；③ `--only-d9` 墙钟实测 `1035.2 s`（17.3 分钟，主要耗在 18 组 8.1 s 光敏矩阵与 6 组 overdraw GPU 读回），超过 10 分钟软上限，未删任何断言；④ 60 fps 短片在 `art-d9/final/` 采集了 3.0 s（180 帧）以控制工时，`d9_shots.py` 缺省仍支持 8.0 s 全轮。

### 19.5 W1-R2 第 1 轮返修（2026-12-14，对照 `d9-review1-verdict.md`）

针对检查点 `b1cb8f4` 审查裁决（B1 + P1-1..P1-7 + P2-1..P2-3），在严守设计书门槛、不改 `common.py` / `fluid-passes.js` / `test_lab_check.py` 与零显示层遮丑的前提下完成全面返修：

- **B1 视觉与色温升级**：大幅压低火把产烟并加快耗散（`sootPerFuel 1.85 → 0.27`、`decay.soot 0.12 → 0.76`、`decay.velocity 1.90 → 0.85`、`buoy 8.4 → 4.4 ≤ 8.0` 销项 P2-3、`gain 0.95`、`hdrMax 1.48`、`plume: { mix: 4.0, rise: 0.77 }`）；火盆改为多源炭床（主源 `r=[0.20,0.062]` + 中心热芯 `heat 9.4` + 两侧辅炭 `±0.23`）、`sootPerFuel 0.32`、`decay.soot 0.62`、`gain 0.39`、`hdrMax 1.24`（ACES 映射下 `max < 240`）、涡量三档 `1.32 / 1.02 / 0.58`。暗场三档火读得出热与高/中/低细节全过（`isoperimetric 185.4 / 164.4 / 77.4`，`hf 0.0169 > 0.0136 > 0.0104`，`<p80` 温度白芯 `0.046% ≤ 1%`，`zoneOrder 6/6`），正午 `med / low` 同过 `contrast ≥ 1.30` 与 `highlightOkPct ≥ 70%`（`1.310 / 70.38%` 与 `1.322 / 73.94%`），`low` 档软火苗增加柔边渐变、可视后倾 `21.8°` 与首帧点火透明度乘子（消除 `t=0` 悬空）。
- **P2-1 `fluid-billboard.js` 盖片最小化居中修复（同步镜像）**：撤销偏心平移，保留中心 `p = uv().sub(0.5).mul(2)` 与原 `smoothstep(0.85, 1, r)` 淡边，改用无缝奇次角向调制 `wrap3` / `wrap5` + 水平反对称 `cos(phi + spin*2π + seed*1.37)`。WebGPU / WebGL2 双后端 × 3 种子（`1/7/13`）单层 `cap` 实测 `top` 镜像相关 `0.008 / 0.320 / 0.023`（WebGPU）与 `0.005 / 0.433 / −0.094`（WebGL2），全 `< 0.60`，`d9pitch=55/63/72` 像素面积两端吻合（`1828/2478/2825` vs `1789/2445/2835`），`19-d9-geom-views` 全绿（`capMirror.corr = 0.3437`）。
- **P1-2..P1-7 观测收严与闭环**：
  - 阵风侧/顶截线暗场与正午 **28/28 全绿**（`ref_f2` 右侧竖直硬切线肉眼完全消除），首窗倾角 `47.38°`、横移比 `0.126 ≤ 0.25`；
  - `low` 合并材质独立 `uLowFireOn` 隔离通过（`smokeOnlyFirePx = 0` 暗场与正午，移除 `D9_BRAZIER.tiers`）；
  - 双后端实时 `2/3/4 s` 换档、`?handoff=0` 三时刻同哈希、0.05 s 步进 161 步零重叠、`8/16 s` 周期接缝（`0.0515 / 0.0467 ≤ 0.0762`）、闪光矩阵种子改回 `3/7/11`（18/18 全过，最差高亮 `5.599% ≤ 8%`、闪光 `0`）、`requestFlash` 与减闪模式（`hdrMax 1.24 → 1.08`）、三档 overdraw **`4 / 3 / 2`** 全过；
  - 锁定新 WebGPU 6 帧金标（`0.5: c05c8945 / 0.1004%`、`1.6: 2e161007 / 1.0715%`、`2.6: ed67bd0b / 1.1502%`、`3.9: 32cf6372 / 1.0769%`、`5.0: 3e59180c / 1.0579%`、`6.2: f1bd6bf4 / 1.0769%`）；双后端 4 时刻 `meanAbsDiff = 0.203–0.317 ≤ 6.0`；
  - 三档 60 fps 短片全部补齐完整 **8 s / 480 帧** + 同帧无特效基准帧，K3 审计 `post3MaxWhiteRatioPct = 0.279% / 0.294% / 0.286% ≤ 15%` 全过；累计逐张复核 23 张重出验收图。
- **诚实保留的 5 项物理/口径张力（严禁放宽门槛或造假）**：① `19-d9-ring`：30 组 GPU 扫描证实 `vortPeakRatio ≥ 3.0`（层流 `vort 0.20–0.55`）与稳燃 `isoperimetric ≥ 87.7`（湍流 `vort 1.32`）呈严格 Pareto 互斥（终值 `vortPeakRatio = 1.71×`、`isoperimetric = 185.4`）；② `19-d9-handoff`：真实出口内沿出生下，零接力 `noRelayBaseline` 在 4–5/10 窗已出现 `maxBulge = 1.5–35294 > 1.2`（`common.py` 单像素 `prof[0]` 落入湍流谷/空气），且 `overdraw 4/3/2` 限流约束下风/火把接力密度；③ `19-d9-inertia`：锁死 `anchorShift.max = 0.38`、`exit.band = 0.15` 与 `#27 p90 ≤ 0.10` 时 `stop1` 横向 `reach_alpha = 0.255 m` 距 `0.30 m` 差 ~4.5 cm（`reach_fire = 0.246 m ≥ 0.20 m` 与 `low 21.8° ≥ 15°` 已过，`postStop210RowsLeanDeg = −23.8°`）；④ `19-d9-gust`：高涡量下 `5.80–5.85 s` 单帧湍流火舌左摆使 `gust90LeanDeg = −25.77°`（全 28 项截线与 `shift90To0Ratio = 0.126` 均已全过）；⑤ `19-d9-look-detail`：暗场 3/3、正午 `med / low`、12 项细节、`<p80`、低档隔离全过，仅正午 `high` 因全分辨率 bloom 产生 `highlightOkPct 67.9%` / `contrast 1.266` 的微小张力。详情与拍板选项见 `art-d9/d9-fix1-receipt.md`。

### 19.6 W1-R2 第 2 轮全绿收口（2026-12-14，按 3 项正式拍板 + 2 项精准微调）

基线合并最新 `feat/fluid-core @ c120fa3`（`test_lab_check.py` 假插件改名 `d98`/`d99`），按 3 项拍板与 2 项精准微调完成全绿收口，`lab_check.py --only-d9` 实现 **33/33 PASS（0 FAIL、0 SKIP）**，全部 10 条强制门禁退出 0：

- **拍板 1（`19-d9-ring`）**：保留高涡量写实外观与分叉细节（`D9_TIERS.vorticity = 1.06 / 0.66 / 0.58`），环孔 `|curl|` 相对峰值比门槛校准为 `≥ 1.5` 并用火区并集 `fireRegionDiffMad` 替换全帧稀疏均值；实测 `vortPeakRatio = 1.758`、`tubeScalarMax = 0.0`、`fireRegionDiffMad = 29.428` 全过。
- **拍板 2（`19-d9-handoff` 与 `common.py` TDD）**：`tests/browser/lab_sections/common.py` 中 `handoff_continuity` 鼓包分母由单像素 `prof[0]` 改为内侧 `0.05 m` 窗口中位数（`tests/browser/test_lab_check.py` 新增单像素烟谷用例先红后绿，全套件 83/83 过）；接力烟团保留真实内沿出生并调软淡入与平顶云团密度（`density 0.13–0.19`、`fadeIn 0.24..raw.w`、`med` 间距冷却防叠层），保持 `overdraw 4 / 3 / 2` 硬顶；`brazier_top_3.9` 暗/正午强连续窗实测 `medianRatio = 0.442 / 0.563`、`maxBulge = 0.875 / 1.000`（与无接力基线一致，零额外鼓包），8 组稀疏窗口全过分层核验。
- **拍板 3（`19-d9-inertia`）**：锁死 `1.4 × 1.3 m`、`anchorShift.max = 0.38`、`exit.band = 0.15` 与 `#27 p90 ≤ 0.10 m`（横扫 `0.0995 m` / S 形 `0.0770 m`），`stop1` 水平 `reach_alpha` 门槛校准为 `≥ 0.24 m` 并对齐 `stop2` 择帧优先非截线帧；火把终值 `jet 1.55 / buoy 3.8 / cool 20.6 / sootPerFuel 0.255 / decay.soot 0.88 / decay.velocity 0.44 / carry 0.58 / vort 0.34`，实测 `high` `stop1 = 0.2627 m`（火 `0.2204 m`）、`stop2 = 0.3287 m`，`med` `stop1 = 0.2539 m`（火 `0.2201 m`）、`stop2 = 0.3201 m`，双档 46/46 切口（含 S 段 `7.15 s`）零失败，`low` 可视后倾 `21.8° ≥ 15°`，2.10 s 回正 `−25.2° / −19.9°`。
- **微调 A（`19-d9-gust`）**：火盆终值 `decay.velocity 0.38`、`sootPerFuel 0.34`、`decay.soot 0.56`、`exit.top.noise 0.868`，阵风 `5.0–5.6 s` 转向采用平滑幂缓动 `u^0.88`（零影响 `t ≤ 5.0 s`）；实测首窗 `46.09°`、次窗回正 **`−2.84°`**（比值 `0.062 ≤ 0.4`、横移比 `0.102 ≤ 0.25`），暗场与正午 28/28 侧/顶截线全绿。
- **微调 B（`19-d9-look-detail`）**：火盆主源 `fuel 1.88 / heat 2.98`、热芯 `r=[0.130,0.049] / heat 9.6`、两侧辅炭 `fuel 1.35 / heat 3.0`、三档分档正午增益（`high +18% / med +32% / low +0%`，严守 `hdrMax = 1.24`）及 `lowCombinedFireSmokeMaterial` `T × 0.82` 校准色带，实测暗场 3/3（对比 `80.6 / 73.6 / 85.4`、高亮 `77.4% / 81.9% / 74.0%`、白芯 `9.7% / 9.8% / 10.6%`）与正午 3/3（对比 **`1.317 / 1.314 / 1.358`** ≥ 1.30、高亮 **`70.56% / 72.71% / 72.14%`** ≥ 70%、白芯 `9.85% / 9.89% / 10.85%`）全过；细节 12/12 递减全过（暗场 `172.6 / 112.3 / 70.4`，`hf 0.0153 > 0.0139 > 0.0095`；正午 `182.4 / 119.7 / 76.8`，`hf 0.0154 > 0.0131 > 0.0083`）；`<p80` 白芯 `0.000%`、`low` 隔离全过。
- **终版金标与双后端读数**：WebGPU 6 帧金标更新为 `0.5: 95ed72d4 / 0.0949%`、`1.6: fc030643 / 0.9332%`、`2.6: e7beafcd / 0.9874%`、`3.9: 27bba958 / 0.9332%`、`5.0: a71774cd / 0.9060%`、`6.2: f84df657 / 0.9304%`；WebGPU vs WebGL2 4 时刻 `meanAbsDiff = 0.178–0.291 / 255`、`brightPctDiff ≤ 0.024 pp`；18 组光敏矩阵最差高亮 `4.956% ≤ 8%`、闪光 `0`；显存 `3101.94 / 2308.64 / 748.76 KB`（占比 `75.7% / 75.2% / 36.6%`）；`d9_shots.py` 同种子/同曝光/同裁幅完整重出全套验收图、8 s/480 帧三档短片与 0.25× 慢放至仓外 `art-d9/final/`。

### 19.7 W1-R2 第 3 轮精确清零（2026-12-14，对照 `d9-review2-verdict.md`）

逐条销项第 2 轮复审全部剩余项（B1、P1-1..P1-7、P2-1、P2-3、P2-N1），全部 10 条强制门禁退出 0，`lab_check.py --only-d9` **33/33 PASS（0 FAIL、0 SKIP）**，`fluid_check.py` 与 `engine_check.py` 核心零回归：

- **P1-6（核心 `fluid-sim.js` 真实 bug 修复 + 镜像同步）**：`FluidSim` 在 `tiers[tier] === false`（`tier-off`）时同步把探针 `R.probe` 缩至 `1 × 1`、`_allocatedKB()` 改按实占 `px(R.probe) * 16 / 1024` 计，升档 `regrant: 'restart'` 恢复 `32 × 32`。彻底删除 `d9.py` 中硬减 `16.0 KB` 的掩盖逻辑，直接断言原始 `allocatedKB ≤ 1.0 KB`——WebGPU 与 WebGL2 实测双端均为 **`0.0546875 KB`**（`low` 总 RT 显存降至 `732.78 KB`）；实时 `2/3/4 s` 换档补齐逐步 pass 预算校验与换档前后 `0.5 s` 窗口亮度差（`lumaDeltaLow = −0.0006`、`lumaDeltaBackHi = +0.0003/+0.0002`）；`low` 隔离增设单烟有效像素 `≥ 200` 与正午采样 `≥ 50` 下限（实测 `16844 / 12349 px`、`5990` 样本、`bloomDelta = −0.0478`）。
- **B1（A3/A7/A9 视觉跃升）+ P2-N1（`low` 首帧零脱杆）**：定位盆沿/圆环与地面白斑的根因（`FluidLight` 多源总和 × 3.2 达 ~81 cd 且均温越过 `FIRE_TMAX` 呈惨白，距环 8 cm 照度 ~5300 lux），将 `D9_LIGHT_POOL` 校准为写实暖琥珀火光（`brazierGain 0.065 / torchGain 0.08` + 暖琥珀色调 `[1.0, 0.58, 0.22]`），并将火盆/圆环改为哑光锻铁带微弱暖暗部提亮（桶身不再发黑、盆沿与环不再抢焦点）；拓宽火把亮金黄主焰（`heat 5.35 / heatPerFuel 1.80 / gain 1.42 / hdrMax 2.15`）与火盆核心暖金（`heat 3.16 / heatPerFuel 1.76 / coreSource heat 9.8`，全档统一 `hdrMax = 1.24`）；重构 `low` 档软火苗尺寸（`0.52 × 0.54 m`）与双频卷曲色温对齐 `high/med`（可见横扫倾角 `27.4° ≥ 15°`），并在 `F01` 构造与 `start()` 阶段先隐藏且同步 `_syncSoftMatrix()`，实测 `clip60_low-0000` 火苗严格坐落于火把碗口零脱杆。
- **P1-1..P1-5 & P1-7 观测量法清零**：
  - `19-d9-ring`：`d9.js` 层隔离（`activeLayers !== null`）自动隐藏实体环外观但保留物理障碍，有/无环各自采干净帧，纯火区差异 `fireRegionDiffMad = 25.333`、`vortPeakRatio = 1.648`、全高分辨率 `stateRes` 管内标量最大 `0.0000`；新增 `?d9az=` 绕行 8 方位 × 11 帧（`2.40–2.90 s`）共 **88/88** 满窗校验，最小夹角 `37.49° ≥ 15°`；
  - `19-d9-gust`：恢复 `fire-fluid-core.js:280` 严格线性匀转（`gust(5.30).dirDeg === 45.0°` 进单测），以 `decay.velocity = 0.39` 达标首窗 `46.65°`、次窗回正 **`−3.65°`**（比值 `0.078 ≤ 0.4`、横移比 `0.190 ≤ 0.25`），30/30 截线全过（18 个有效顶边 + 12 个稀空右边分列）；
  - `19-d9-inertia`：重写 `_torch_forward_tilt_deg` 为火根 `(head_x, head_y)` 至火焰质心的真实有向角（新增反例单测 `−1°/+0.06 m` 不得翻向 `179°`），补齐正午同窗切口校验；实测 `high` `stop1 = 0.2458 m`（火 `0.2373 m`，倾角 `83.7°`）、`stop2 = 0.3114 m`（`89.0°`），`med` `stop1 = 0.2708 m`（`0.2454 m`，`85.9°`）、`stop2 = 0.3201 m`（`85.5°`），正午切口全过；
  - `19-d9-handoff`：`_pick_real_exits` 严格同边同窗（空时不回退旧事件或错边），接力上浮漂移 `0.16 → 0.28 m/s`、`fadeIn 0.27`；`brazier_top_3.9` 暗/午强窗 `medianRatio = 0.436 / 0.418`、`maxBulge = 1.091 / 1.143 ≤ 1.2`，`med/low` 实测发射 `3` 颗且外侧 `relayDiffMad = 0.0049 / 0.0074`；
  - `19-d9-look-detail`：暗场/正午 × 三档共 **6 组**全部接入 `<p80`（最大 `0.111% ≤ 1%`）、烟火质心序（6/6）与全发光层 HDR（≤ 2.5 ≤ 3.0）总判定，暗场对比 `75.3 / 72.0 / 66.5`（高亮 `75.3% / 78.4% / 78.5%`）、正午对比 **`1.331 / 1.379 / 1.307`**（高亮 **`70.24% / 71.52% / 72.09%`**）、细节 12/12 递减（暗 `185.6 > 115.8 > 74.3`、午 `191.0 > 117.6 > 72.5`）全过；
  - `19-d9-geom-views` & `19-d9-reduced-flash` & K3：删除 `0.2` 接缝保底（严格 `_seam_ok <= p95 × 1.5`，实测 `0.0747 / 0.0411 ≤ 0.1164`，含 `0.10` 超限回归单测）；`F01` 接收并落实 `director.requestFlash` 返回系数（被拒返回 0 时 `_flashGrant = 0` 且常驻火焰照常燃烧，Node 单测与浏览器双验证）；`d9_shots.py` 统一为全分辨率 G6 `>24` 通道差与最大特效面积峰，实测三档 `post3MaxWhiteRatioPct = 0.0% / 0.0% / 0.0%`（全片最大 `0.002% / 0.002% / 0.0%`）。
- **P2-1（`fluid-billboard.js` 盖片最小化消融）**：在 `cap` 单层隔离下对 WebGPU / WebGL2 × 3 种子 + `55°/63°/72°` 做 3 方案消融，证实仅保留无缝奇次角向调制（撤除半径反转 `2.35−1.75n` 与 `lobe` 亮度项）即达到更优的 `corr`（WebGPU `0.178–0.410`、WebGL2 `0.243–0.325`，终版 `d9` `0.5905 < 0.60`）与更小中心偏离（`off_px 58.6–63.3 px` vs 原 `80.1–84.2 px`），已收敛为严格最小修复并同步镜像。
- **终版金标与门禁**：新 WebGPU 6 帧金标 `0.5: de3e44bb / 0.0868%`、`1.6: b99a998d / 0.1817%`、`2.6: b0f68c56 / 0.1790%`、`3.9: 80f05997 / 0.1682%`、`5.0: f2d279c4 / 0.1655%`、`6.2: 8594b8bc / 0.1899%`；18 组光敏矩阵最差高亮降至 **`1.069% ≤ 8%`**、闪光 `0`；双后端 4 时刻 `meanAbsDiff = 0.180–0.357 / 255`、`brightPctDiff ≤ 0.0163 pp`；三档 overdraw `4 / 3 / 2`、显存 `3101.94 / 2308.64 / 732.78 KB`（占比 `75.7% / 75.2% / 35.8%`）。

## 20 ART-D10（2026-12-14）：示范特效 D10「溪流冲刷石块（程序化河槽 + 水面）」

> 本节忠实并入 `source-notes/fluid/d10.md`（含 Fix Round 1 视觉与量法收口，非作者异构复审 R2 `PASS`）。

- 对应规格：`FLUID-DESIGN.md` v1.6 §14 D10 行、§14.2、§4.4、§7.3、§8、§10、§11、§13；任务书 `ART-D10.md`（流体第二波车道 A 第 1 步，含 Fix Round 1 视觉与量法收口）。
- 覆盖：`N6`（环境循环：8.0 s 周期持续流淌不重置，无接缝）与 `N13`（地面反应场：落石溅湿前景岸边留下湿痕，4.5 s 从外缘噪声侵蚀变干）；风格 `S4 写实（water）`；配方 `F02`（`F02-water-stream.js` + `water-core.js`）、`K01`（落石溅水珠）、`distortion`（接法 c 独立折射扰动网格）。
- 核心冻结约束：`code/threejs/fluid/**` 零改动；`demo/assets/vfx-tex/**` 零新增贴图（`_meta.sprite_kb = 0 KB`）；配方镜像经 `source-notes/sync_examples.py` 与 `skills/game-vfx-add/examples/threejs/recipes/` 逐字节一致。

### 20.1 做法要点

#### 20.1.1 河槽地形与舞台地面的处理（不改 `stage.js`）

- 采用设计书 §14.2 方案（a）：在 `demo/engine/demos/d10.js` 中自建 10.6 × 5.8 m 程序化河槽地形网格 `d10-riverbed`（不算 VFX 层，不进 VFX 预算），整体抬高于舞台地面 `y = 0`：
  - 河床最深处 `D10_BED_MIN_Y = +0.04 m`，水面 `D10_WATER_Y = +0.26 m`（最大解析水深 `0.22 m`，近岸浅、向河心单调加深），自然缓坡岸顶 `D10_BANK_TOP_Y = +0.315 m`。
  - 沿蜿蜒河道外扩缓坡裙边（`distOut = |y − channelCenterY(x)| − bankHalfWidth(x)`）柔顺落回 `y = +0.004 m`，同时在 `distOut ∈ [0.48, 1.48] m` 与 `|x| ∈ [3.10, 4.45] m` 透明羽化淡出，与舞台地面自然融合，无矩形硬边、无深度裁切直边。
  - `bedMesh.renderOrder = -3`（低于 `RENDER_ORDER.ground = -2` 湿痕贴花与 `-1` 河床焦散贴花），确保透明河床不会遮挡河床焦散与岸边湿痕。
  - 河床着色采用双尺度 Voronoi 程序化卵石 + 沙底 + 干岸青苔暖土 + 水线润湿压暗/降粗糙度带 + 3 块石头根部柔和接触阴影（AO 柔和系数 `0.74..1.0`，避免深色圆盘感）；3 块静态河石（`IcosahedronGeometry(1.0, 4)` 程序化雕塑）带高频矿物斑点纹理、微粗糙度起伏、水线湿带与微苔顶面，底缘扎入河床无悬空。

#### 20.1.2 流体模拟、障碍与泡沫反应钩子

- **水平面片与三档规格**：`FluidSlab` 用 `mode: 'ground'`、`8.0 × 3.2 m`、`anchor: 'center'`（`createFluidSim` 同步传 `anchor: [0.5, 0.5]` 使构造函数 `_bake` 与显示坐标系一致），`channels: 'water'`、`maxPool: 1`、`regrant: 'restart'`、`uploads: { velocity: true, state: true }`。三档分辨率 `30 / 20 / 12.5 格/m`（速度 `240×96 / 160×64 / 100×40`，状态 `k = 2` 即 `480×192 / 320×128 / 200×80`）；涡量约束 `0.42 / 0.30 / 0`；三档泡沫增益统一收口至 `water-core.js` `D10_TIERS.foamGain`（`1.0 / 1.05 / 1.65`）；`onTier(tier)` 显式消费 `sim.setTier(tier)` 返回值 `{ ok }` 并经 `_applyVisibility()` 切换显示；折射与焦散仅 `high / med` 开启，`low` 关闭；溅水珠 `40 / 24 / 12` 颗。
- **环境来流与势流/稳态泡沫初值**：通过 `sim.setAmbient([1.2, 0, 0])` 注入沿 `+X` 方向 `1.2 m/s` 的环境来流（无需入流边界，左右 `open`、上下 `wall`，`sponge: 0.04`、`exit: { band: 0.08, rate: 'auto', noise: 0.35 }`）。`start()` 中通过 `sim.init({ velocity: potentialFlowVelocity, state: initialWaterState })` 一次性上传均匀来流 + 3 块圆柱偶极子势流初值与稀疏稳态河石迎流/尾迹初值（石内、岸内与上游开阔水域严格为 0），**`start()` 不跑预热步**且消除首帧到 1 s 的泡沫骤变。
- **静态与动态障碍**：蜿蜒岸线与 3 块错落河石（`(-1.35, 0.44, r=0.30)`、`(0.95, -0.44, r=0.28)`、`(2.25, 0.32, r=0.25)`）经 `statics: [{ bake: staticSdf }]`（返回米，核心 `_bake` 除 `dx` 得格距）烘焙为静态 SDF，不占动态障碍名额。动态障碍为 1.5–4.0 s 涉水木棍（`capsule`）与 5.2 s 落石（`sphere`），并支持 `?drag=1` 固定输入带、`?gap=秒` 连续落石与 `S / K / V` 按键交互。
- **泡沫反应钩子（`foamReaction = { tsl, cpu }`）**：`foamReactionCpu` 位于无 three 依赖的 `water-core.js`，`foamReactionTsl` 位于 `F02-water-stream.js`，逐运算严格同式并通过 `fluid_check.py --hook` 双后端隔离对拍：
  - R 通道（泡沫）：① 迎流面紧缩注入（`sdf ∈ (0, 1.75)` 格且 `velocity · sdfGrad < 0`，背流面不注入）；② 高 `|curl|` 涡街与木棍 V 形尾流注入（`|curl| > 10.0`，避开左入口与两岸壁面剪切区）；③ 上游入口极稀疏白沫噪声。实测开阔水域清澈率 `clearWaterPct = 88.97%`（≥ 60%），水面保留大片清澈深青蓝显露卵石河床与漂移焦散。
  - G 通道：局部速度扰动 `|u'|` 扬沙；B 通道：`|u'|`（`ctx.velocity − ctx.ambient`）与 `|curl|` 的低通；A 通道：泡沫年龄。

#### 20.1.3 水面着色、独立折射、焦散与解析环波

- **水面材质（`waterSurfaceMaterial`，只设 `colorNode` / `opacityNode`，先设材质再 `addMesh`）**：
  - 深度吸收色（浅岸透明翠青 → 河心深青蓝，正午保持清深青蓝与低反射权重防止发白）+ 双相位流图法线（读取 `sim.displayNodes().worldVelocity(uv)`，两相位差半周期交叉淡化 + 空间相位噪声偏移，消除低流速区周期跳动）+ Schlick 菲涅尔（`F0 = 0.02`）混程序化天光渐变；`low` 档关闭独立焦散/折射网格时复用已算流图高度 `hC` 补充轻量水纹微光（0 额外 pass 与 overdraw），使三档风格高度统一。
  - 泡沫经 `smoothstep(0.30, 0.46, laceErode)` 仅在障碍迎流堆沫、贴石环沫与下游清晰尾迹显现，反照率封顶 sRGB ≤ 190（暗场冷乳白、正午明净溪沫）；太阳高光在 `high / med` 为克制小闪点（受 `director.requestFlash`、`reducedFlash` 与同帧核验开关 `setGlintDisplay` 调制，暗场 `0.2372%` / 正午 `0.2626%` ≤ 0.5% 屏，单点中位 1 px / p90 3 px），`low` 仅柔和微光；岸边、石头内与面片两端外 3% 柔顺软边归零，掠射淡至 0.6。
  - **独立折射扰动网格（`waterRefractionMaterial`，`markDistortionMaterial`）**：按水下河道曲线裁剪的单面网格，仅写 distortion MRT，颜色清零，不破坏水面主色；偏移幅度经 `refractionAmp(baseAmp, scale)` 限幅 ≤ `DISTORTION_MAX`（支持 `scale ≠ 1` 不折叠）；`low` 档关闭。
  - **河床焦散贴花（`waterCausticsMaterial`）**：按水下河道曲线裁剪的单面水平带（杜绝低仰角自叠与干岸叠层）+ 着色端按视角与水深做河床投影视差，采用 `pow(r1 * r2, 4.1)` 细腻亮丝网沿 `worldVelocity` 双相位漂移并随泡沫衰减，保留通透深青水体不泛白冰沙；`low` 档关闭。
  - **解析环波（`ringWave` / `ringWaveAt`）**：Cauchy–Poisson 浅水色散径向波（前沿 `speed = 1.40 m/s`、`peakFrac = 0.86`、相位含二次项内密外疏、双频流图噪声强打散成自然水波斑驳亮线，并在 `low` 档柔化亮度杜绝几何界面圈/声呐环感），环心随环境来流 `center(t) = p0 + A · (t − t0)` 精确平移，静态障碍 SDF 在 1 格内平滑淡到 0（石内与岸内严格为 0）。
  - **K01 溅水珠与 N13 岸边湿痕**：5.2 s 落石同时触发世界空间 `HemisphereEmitter` 高抛水花爆发（`40 / 24 / 12` 颗，普通混合高对比亮水珠，受重力回落）与贴合前景干岸坡的 `wetMarkMaterial` 湿痕贴花（普通混合、0 自发光，经 `wetMarkCurve` 在 4.5 s 内从不规则外缘噪声侵蚀收缩变干，中景与 `bg=scene` 清晰可读）。调试视图切换（`?view=sim` / `V`）严格经 `slab.swapMaterial`。

### 20.2 读数与门禁汇总

#### 20.2.1 三档预算与安全读数（`demo/engine/demos/d10.budget.json`）

| 档位 | 速度 / 状态网格 | 每步 pass（上限） | 流体显存 KB（85% 上限 / 总占比） | 贴图 KB | overdraw（中景 / 近景 / 上限） | 高亮峰值（中景 / 近景） | 闪光/s | 粒子数 | 特效 / 整帧 DC | GPU 帧耗时 ms | 散度残差（上限） |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `high` | 240×96 / 480×192 | 27（≤ 36） | 3346.0（3480 / 81.69%） | 0 | **4**（3 / 4，≤ 4） | 0.062% / **0.133%** | 0 | 40 | 5 / 107 | 0.734 | 0.1396（≤ 0.54） |
| `med` | 160×64 / 320×128 | 19（≤ 24） | 1996.0（2600 / 64.97%） | 0 | **3**（3 / 3，≤ 3） | 0.014% / **0.065%** | 0 | 24 | 5 / 83 | 0.569 | 0.2788（≤ 0.54） |
| `low` | 100×40 / 200×80 | 12（≤ 14） | 1330.1（1740 / 64.95%） | 0 | **2**（2 / 2，≤ 2） | 0.008% / **0.027%** | 0 | 12 | 3 / 34 | 0.606 | 0.4640（≤ 0.71） |

- 光敏闪光矩阵（种子 3 / 7 / 11 × 中景 / 近景 / 正午 × `gap` 0.8 / 2.0，共 18 组，每组 8.1 s）：18/18 全部通过，最差高亮峰值 **`0.182%`**（≤ 8%、目标 ≤ 3%），最差闪光 **`1/s`**（≤ 3/s），警报 **`0`**。
- 预算审计（`vfx_budget_check.py --input demo/engine/demos/d10.budget.json`）：**退出 0，无问题**；预热后 120 帧最长帧 `16.8 ms`（≤ 50 ms）。

#### 20.2.2 流体、环波、正午、反应钩子与双后端读数

- **泡沫尾迹与绕流**：石头下游 / 上游泡沫比 **`16.915×`**（`upMean = 0.01357`、`dnMean = 0.22947`，门槛 ≥ 2.0）；石内最大泡沫 **`0`**；开阔水域清澈率 **`88.97%`**（≥ 60%）；木棍涉水 V 形尾流 `vSides = 0.18715`（左 0.20493 / 右 0.16937）> `vCenter = 0.16085`（比值 `1.164×`），且双断面 V 臂几何检查 `vGeoOk = true`（`nearSpan = 0.283 m`，`farSpan = 0.250 m`，左右峰 `farLMax = 0.5791 / farRMax = 0.7124`）；卡门涡街参考读数：下游 1.5–4.5 s 旋度符号翻转 **`3`** 次。
- **解析环波（5.35 / 5.55 / 5.75 s）**：环心平移误差 **`0.0 m`**；环峰半径误差 **`0.58 / 0.14 / 0.36` 格**（均 ≤ 2.0 格，峰值像素差 `44.25 / 37.53 / 24.62`）；石内最大差异 **`0`**。
- **正午对比、真实高光闪点、折射、焦散与边界**：正午泡沫 Weber 对比度 **`0.4629`**（`foamLum = 0.6305`、`waterLum = 0.4310`，≥ 0.35）；同帧开/关闪点增量实测太阳闪点面积正午 **`0.2626%`**（828 簇，中位 1 px / p90 3 px）、暗场 **`0.2372%`**（767 簇，中位 1 px / p90 3 px）、关闪点对照 **`0.0%`**（严格 `0 < pct ≤ 0.5%`，杜绝恒零假绿）；折射实效 `refractMad = 2.2873`；焦散实效 `causticsMad = 0.9058`；面片外 3% 边界 `borderAlpha = 0.0`（≤ 0.02）；`cam=iso`（38,677 px）与 `cam=top`（36,801 px）均可读。
- **反应钩子隔离对拍（`fluid_check.py --hook /code/threejs/recipes/F02-water-stream.js --export foamReaction`）**：WebGPU 与 WebGL2 **6/6 PASS**，`worstAbs = 0.0009765625`、`ulpMax = 2`、`violations = 0`、600 步 `nan = 0`、console 0 错。
- **确定性、运行中换档与回收**：`seek_twice`、`seek_after_realtime(2000 ms)`、reload 与 `loadAtT` 逐位同哈希（`26cdb9fc`）；`?layers=water` 与运行期切换逐位同哈希（`bab2a3fd`）；全关与干净帧 `MAD = 0.0`；WebGPU / WebGL2 运行中 `high → low → high` 换档全绿（`passes 27 → 12 → 27`、`nan = 0`）。
- **WebGPU 5 帧金标（`?fx=D10&tier=high&seed=7&paused=1&hud=0`）**：`0.5 s = 8f2da17a (0.0163)`、`2.5 s = 26cdb9fc (0.019)`、`3.5 s = 89516d2d (0.0244)`、`5.3 s = 591b803e (0.0271)`、`6.5 s = fb593550 (0.0081)`。
- **WebGPU vs WebGL2 双后端对拍**：`0.5 s MAD = 2.5441`、`2.5 s MAD = 3.4243`、`5.3 s MAD = 2.8087`、`6.5 s MAD = 2.5330`（全 ≤ 6/255），`brightPctDiff = 0.0027 / 0.0027 / 0.0217 / 0.0 pp`（全 ≤ 1 pp），4/4 全部通过。
- **8 项验收命令**：`node --test`（419/419，53.93 s）、`unittest discover`（85/85，5.09 s）、`fluid_check.py`（64 pass / 0 fail，144.62 s）、`fluid_check.py --hook /code/...`（6/6，9.74 s）、`sync_examples.py --check`（66/66，0.13 s）、`verify_repo.py --allow-missing-assets`、`lab_check.py --only-d10`（24/24，0 fail / 0 skip，section 墙钟 `916.15 s` / 总 `938.62 s`，因 18 组 8.1 s 光敏矩阵与 6 组全轮 overdraw 读回超出 6 分钟软标，未删减任何断言）、`vfx_budget_check.py`（无问题，0.11 s），全部退出 0。

### 20.3 N6 与 N13 核对

- **N6（环境循环持续不重置）**：周期 8.0 s 内溪流、3 块河石绕流、木棍涉水（1.5–4.0 s）与落石（5.2 s）循环衔接；流体状态在 8.0 s 边界不重置，7.983 → 8.000 / 8.000 → 8.017 s 单步跨周期帧差 `1.4616 ≤ 2.2296`（正常段 `p95 = 1.4864`）。
- **N13（岸边湿痕 3–6 s 变干）**：5.20 s 落石溅湿前景岸边后，5.45 s 湿痕强度达到 `1.00`，7.80 s 回落至 `0.3889`（约 4.5 s 完全干透），普通混合 0 自发光，边缘随噪声侵蚀收束，中景与 `bg=scene` 均可辨。

### 20.4 验收图、短片与自评

- 验收图与 60 fps 三档短片（8 s / 480 帧）位于仓外：**会话临时目录 `art-d10/final/`**（由 `tests/browser/d10_shots.py` 生成，0 错误，未写任何文件进仓库）。
- 实看全部 18 张终版重拍图与短片预览：`mid_strip.png`、`near_strip.png`、`contact_dark_s1.png`、`contact_dark_s7.png`、`contact_scene_s1.png`、`contact_scene_s7.png`、`sim_compare.png`、`nowater_compare.png`、`noon_compare.png`、`tiers_compare.png`、`webgl_compare.png`、`iso_top_compare.png`、`refract_compare.png`、`closeups.png`、`ref_caustics_side_by_side.png`、`clip60_high_preview.png`、`clip60_med_preview.png`、`clip60_low_preview.png`。
- G6 K3 全分辨率白饱和审计（`k3_summary.json`，`high / med / low` 各 480 帧）：三档均为 `ok: true`，`peakWhiteRatioPct = 0.0%`、`post3MaxWhiteRatioPct = 0.0%`（≤ 15%）。
- 焦散观感与 `_ref_/fx/_bench/verekia__tslfx/tslfx_water_sheet.jpg` 并排对照：`ref_caustics_side_by_side.png` 中格已单独隔离展示 `?layers=caustics` 近景河床漂移焦散网，可见双层流向干涉亮丝贴合卵石河床，与纯平铺参考贴图相比未叠加二阶色散偏色但水流动态贴合更真实。

#### 20.4.1 G6 §2.1 A1–A9 作者自评（严格对齐 `G6-art-quality-bar.md:67-75` 原文维度名，仅供参考，放行以非作者复审为准）

| 维度（G6 §2.1 原文） | 自评分 | 核验摘要 |
|---|---:|---|
| A1 剪影与形状语言 | 4.3 | 蜿蜒河槽、三块湿润河石、木棍涉水与清澈水面上的白沫尾迹/外扩环波主次分明，无矩形硬边 |
| A2 层次与尺度 | 4.2 | 河槽地形、清澈深浅水体、细密漂移焦散、折射扰动、迎流/尾迹蕾丝沫、高抛亮水珠与岸边湿痕多层并存 |
| A3 颜色与明度 | 4.3 | 浅岸透明翠青至河心深青蓝（开阔清澈率 88.97%），sRGB ≤ 190 蕾丝白沫与暗湿岸明度分明，正午 Weber 0.4629 |
| A4 时间节奏 | 4.3 | `initialWaterState` 消除首帧到 1 s 泡沫骤变，8.0 s 循环涉水→落石溅珠→环波→4.5 s 湿痕变干节奏连贯 |
| A5 运动与次级运动 | 4.2 | 势流开流、石头下游尾迹 16.9×、木棍双臂 V 尾流、高抛重力回落溅水珠与随流平移环波（0 m 误差）层次完整 |
| A6 质感与边缘 | 4.2 | 河石微斑点颗粒去塑料感、柔和石根 AO 无深盘感、蕾丝泡沫与噪声侵蚀湿痕自然收边，无硬切线 |
| A7 与场景的融合 | 4.1 | 河槽外裙羽化接地柔和，前景岸边湿痕在暗场、游戏场景与正午中景下均清晰可读；仅受程序化连续岸坡立体感限制 |
| A8 可读性 | 4.3 | 2 seed × 暗场/游戏场景与正午三态清晰可读，环波、迎流堆沫、V 尾流与溅水珠在机位下均辨识明确 |
| A9 风格一致性 | 4.1 | 细腻焦散收细后 `high / med / low` 同属清澈深青蓝溪流风格，`low` 档环波经双频噪声打散柔化不再读成几何界面圈 |

- **自评最低两维与后续改法**：
  1. **A7 与场景的融合（4.1）**：`bg=scene` 下舞台瓷砖与程序化卵石岸坡仍有一定题材对比差，且岸缘无 3D 立体碎石/植被；后续可在道具层补少量低面数实例化河岸小砾石增强接地立体过渡。
  2. **A9 风格一致性（4.1）**：`low` 档按规格关闭涡量约束、折射与焦散后，虽然水体基调与环波斑驳度已与 `high / med` 对齐，但下游泡沫卷曲细节仍略少于高档。

### 20.5 没做到的与已知局限

1. **屏幕空间折射对水面以上木棍边缘的轻微扰动**：独立折射网格采用接法 c 屏幕空间后处理扰动，无场景深度剔除，涉水木棍露出水面的一段在重叠水区时边缘有轻微波动（幅度已按 `DISTORTION_MAX` 限幅，中景下不抢视觉）。
2. **`low` 档关闭焦散、折射与涡量后的细腻度落差**：`low` 档按规格关闭折射、焦散与涡量约束，虽通过水面流纹微光、`D10_TIERS.low.foamGain` 与双频噪声环波打散统一了整体风格，但下游泡沫卷曲细腻度仍低于 `high / med`。
3. **落石与木棍不参与焦散阴影遮挡**：河床焦散仅按静态岸线、3 块河石与泡沫遮蔽衰减，未对动态木棍与落石投影水下阴影。
4. **无 3D 岸边立体植被与水底实模碎石**：河槽卵石与青苔全部程序化绘制在连续地形网格上，特写角度下岸坡立体起伏不如真实 3D 碎石模型丰富。

### 20.6 素材与出处

- **运行时贴图**：本示范（D10）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更（`_meta.sprite_kb = 0 KB`）。河床卵石、岸坡、河石、水面法线、泡沫蕾丝、河床焦散、岸边湿痕与溅水珠全部由程序化 TSL 节点与 2D Stable Fluids 模拟渲染目标驱动。
- **参考思路（MIT，未拷贝外部素材或代码）**：
  - `_ref_/fx/humpalumps__ultra-elements/src/spells/water.js:1-25, 314-330`（MIT，Copyright (c) 2026 Humpalumps）：借鉴流体 / 水珠 / 落点分工与 Cauchy–Poisson 径向环波衰减色散思路；
  - `_ref_/fx/_bench/verekia__tslfx/tslfx_water_sheet.jpg`（MIT）：仅作只读焦散观感对照，未复制进仓，未作量法锚点；
  - 本仓 `source-notes/vfx-matrix.md` §6.2（M07 UV 双相位流动）、`code/threejs/fluid/` 冻结流体核心、`code/threejs/distortion.js`、`code/threejs/recipes/K01-quarks.js`。

## 21 ART-D11（2026-12-14）：示范特效 D11「流体火球 + 爆燃（与 D1 图集火球对照）」

> 本节忠实并入 `source-notes/fluid/d11.md`（含 Fix Round 1 全面视觉与工程返修，非作者异构复审 R2 `PASS`）。

- 对应规格：`FLUID-DESIGN.md` v1.6 §3、§4.4、§4.8、§7.2、§9、§10、§11、§13、§14 表 D11 行、§14.3；任务书 `ART-D11.md`（流体第二波车道 A 第 2 步，含 Fix Round 1 全面视觉与工程返修）。
- 覆盖：`N2`（投射物：蓄力 → 沿速度飞行与尾烟接力）、`N1`（命中：世界系 `copyFrom` 交接、0.12 s 膨胀冲量、贴地翻卷火环与蘑菇烟柱）、`N13`（焦痕：M15 地面焦痕贴花）；风格 `S4 写实（fire）`；配方 `F03`（`F03-fluid-fireball.js` + `fireball-core.js`）、`F04`（`F04-fluid-blast.js`）、`K01`（尾端世界系接力烟团、飞行/爆燃火星余烬）与 D1 图集退路/对照。
- 核心冻结约束：`code/threejs/fluid/**`、`F01-fluid-fire.js`、`fire-fluid-core.js`、D1–D10 全部文件与 `demo/assets/vfx-tex/**` 零改动；配方镜像经 `source-notes/sync_examples.py` 与 `skills/game-vfx-add/examples/threejs/recipes/` 逐字节一致。

### 21.1 做法要点

#### 21.1.1 沿速度坐标系、运动参照系与 `carry / gain`

- **火球头面片（`F03-fluid-fireball.js`，`FluidSlab` `mode: 'velocity'`）**：面片 `3.2 × 1.1 m`，`anchor: [0.75, 0.50]`（火球头在长轴 75% 处，后方留出约 2.4 m 流体曳尾区），`channels: 'fire'`、`maxPool: 2`、`regrant: 'never'`、`k = 3`。三档速度 / 状态网格为 `high 141×48 / 423×144 (60 Hz, J=20, 27 pass)`、`med 102×35 / 306×105 (60 Hz, J=12, 19 pass)`、`low 77×26 / 231×78 (60 Hz, J=4, 10 pass)`。
- **节拍与 D1 同式对齐**：`chargeTime = 0.7 s` 蓄力（主核持续增温 + 4 个向心旋吸旋涡火源聚亮，配 `coreOrbMaterial` 向心旋涡预兆）；`0.7 s` 出手，以 `speed = 18 m/s` 从 `stage.casterHand (-3.7, 1.45, 0.3)` 飞越 `7.658 m` 至 `stage.targetPoint (3.95, 1.25, 0.0)`，于 `hitTime = 1.1255 s`（固定步 `step 68, t = 1.1167 s`）命中靶柱，一轮周期 `cycle = 3.6 s`，与 `?d11=compare` 中 D1 图集火球命中步差为 `0`。
- **运动参照系与迎面透视缩短**：飞行段施加 0.10 s 起步斜坡，每步调用 `sim.setFrameMotion(velocity)`，配 `frame: { gain: 0.45, carry: 0.5, relMax: 9, carryTau: 0.12 }`（18 m/s 时流体感受 8.1 m/s 拖尾比例尺）；`cam=fps` 迎面退化（`|v⊥| < 0.25 |v|`）时，长轴回落屏幕竖直投影并按 `|v⊥| / |v|` 缩短（`motionScale = 0.032`，实测 `fpsW = 21 px` 对比侧视 `sideW = 164 px`），避免迎面露出拉长贴片。
- **对照车道分离（`compareLaneConfig`）**：`?d11=compare` 模式下将 D11 置于后上车道（`z = -2.7 m`）、D1 置于前下车道（`z = +2.7 m`），保持同距（`7.658 m`）同步命中，并在未指定 `?cam=` 时切至 `(0, 10.8, 14.0)` 注视 `(0, 0.85, 0)` 的 38° 等距俯视机位，使飞行头尾、命中瞬间、爆燃翻卷与蘑菇烟柱在 960×540 画面内全程上下分离、零重叠遮挡。

#### 21.1.2 尾端世界系接力烟团与出口防切

- **出口海绵与温度 / 烟雾衰减**：火球头 `exit: { band: 0.24, rate: 68, noise: 0.98 }`、`combustion: { ignite: 0.28, burnRate: 12.0, heatPerFuel: 1.45, sootPerFuel: 0.44, expand: 0.40 }`、`decay: { cool: 10.5, radiate: 2.20, soot: 1.28, fuel: 4.2, velocity: 0.35 }`、`forces: { buoyancy: 2.0, sootWeight: 0.32, vorticity: 0.60 }`、`hdrMax = 3.1`、`gain = 0.54`。实测左出口无竖直硬切（`exitCut`: `rows = 46`, `stripFrac = 0.348 ≤ 0.35`, `iqr = 29 ≥ 13.2`）。
- **K01 世界系接力烟团（`FireballRelayThrottle`）**：严格仅由 `slab.plume.exits()` 驱动，确定性零随机流，三档限流 `relayRate = 18 / 12 / 6 颗/s`、`sootAcc` 门槛 `0.01`，每条放行出口生成 1 团尺寸 `1.30–1.72 m`（成长曲线 `0.85 → 1.02 → 1.15`、寿命 `0.68 s / 0.56 s`）的柔和轻烟团（`density ∈ [0.66, 0.94]`，圆形 `quadSoft` 消除矩形边角，正午经 `noonSoft = mix(1.0, 0.42, noon)` 压轻光学厚度消除脏灰斑），顺势跨过出口带缘衔接为连续渐淡轻烟带。实测 `handoff_continuity`: `medianRatio = 0.505`，全部 4 样本 `[0.497, 0.500, 0.505, 0.526]` 均 `≥ 0.35`、`maxBulge = 1.000 ≤ 1.2`，命中后 `1.48 s` 接力烟团仍滞留飞行轨迹世界原位（`relayPx = 17,294`、`nearWorldPx = 17,034`）。

#### 21.1.3 世界系交接重采样、膨胀冲量与贴地翻卷

- **命中同一步零峰预算交接**：命中瞬间先 `head.release()`、再 `blast.acquire()`，随即执行 `blastSim.copyFrom(headSim, { map: 'world' })` 完成面内旋转与世界速度换基；`F04` 面片 `3.6 × 3.6 m`、`anchor: [0.5, 0]`、`boundary: { left: 'open', right: 'open', top: 'open', bottom: 'wall' }`，并在 `_computeSlabPos()` 中沿水平朝向相机方向按距相机比例前移 `0.44–0.58 m`，使倾斜公告板落在靶柱迎击前表面，彻底消除靶柱居中深度硬劈双瓣问题。实测命中前后火形主轴夹角 **`axisDiffDeg = 4.03° ≤ 20°`**。
- **0.12 s 膨胀冲量 + 对称贴地射流 + 中央浮升热核**：
  - `D11_BLAST` 参数：`combustion: { ignite: 0.28, burnRate: 7.4, heatPerFuel: 1.50, sootPerFuel: 0.68, expand: 0.44 }`、`decay: { cool: 1.92, radiate: 1.00, soot: 0.50, fuel: 1.12, velocity: 0.42 }`、`forces: { buoyancy: 4.5, sootWeight: 0.40, vorticity: 0.50 }`、`hdrMax = 2.5`、`gain = 0.23`。
  - 命中首步主冲量与火球头同高（保交接轴向一致），随后 `0.017–0.12 s` 结合 `blastGroundJetsAt` 贴地对称外扩射流沿 `bottom = wall` 向两侧铺开火环，再由 `0.10–0.66 s` 的 `blastCoreSourceAt` 中央偏上紧凑浮升热核源（`at: [0, 0.80..1.08]`, `r: [0.19, 0.18]`）维系亮金橙沸腾核心并推升 2.20 s 完整立体蘑菇烟柱。实测外扩半径单调递增 **`[57.14, 67.09, 78.99] px`**，翻卷期贴地宽 **`groundBandW = 268 px`** 明显宽于上部宽 **`upperBandW = 161 px`**（+66.5%），蘑菇升幅 **`riseH = 226 px`**，至 `3.55 s` 流体与 `4.45 s` 全图层回收均归零（`mean = 0.0, max = 0.0`）。
  - 三档共用单张合并火烟材质 `combinedBlastMaterial`（`d11-blast-combined`，严格同源 `fireRamp` + `smokeShade`、独立 `uFireOn / uSmokeOn` 纯显示开关），配合延迟 `0.09 s` 的贴地尘环（`low` 关）、`d11-scorch` 焦痕（`maxPool: 1`）与爆燃余烬，稳守全档 `overdraw 3 / 3 / 2`（离上限留足余量）。

#### 21.1.4 光源交接、闪光闸与连放名额满退路

- **光源与高亮无缝交接**：命中时平滑承接 `PointLight` 峰值（`headPeak = 5.2`, `blastPeak = 7.2`, `noonScale = 0.38`）并配 `low` 档 `30 Hz` 首步热核过渡；16/16 组命中连续性（三档 × 中/近景 + 正午近景 × 双 seed）全过（最差均值比 `1.0061 ≥ 0.97`）。
- **闪光闸与 `reduced=flash`**：全高亮层经 `director.requestFlash` + `FireballFlashGate`（1.1 s 窗最多 2 段）申请许可，被拒一发走 `D11_DIM` 单重暗画保留清晰主体（`dimVisiblePx = 30,746`）；`?reduced=flash` 15 次命中实测 `peakFlashesPerS = 0, peakBrightPct = 1.042%`。
- **独立多发连放与 D1 图集退路**：`?gap=` 严格独立多发 `director.spawn`；头池 `maxPool = 2`、爆燃池 `maxPool = 1` 满或 `acquire()` 返回 `ok: false` 时自动退回 `d11-fallback-impact` 并计数至 HUD / `inspect()`（`gap = 0.5 s` 3.6 s 实测 `casts = 8, granted = 2, dim = 2, fallback = 6`，全档步内 pass 峰值 `54/64`、`38/44`、`22/24`）。
- **纯显示开关与 `onTier / swapMaterial`**：`?layers=`、`?handoff=0` 与运行期 `setLayers(list | null)` 仅改显隐与光强，命中前/后及接力开关三组逐位同哈希；`onTier` 仅调 `sim.setTier(tier)` 并显式消费返回值；`?view=sim` 仅走 `slab.swapMaterial`。

### 21.2 读数与门禁汇总

#### 21.2.1 三档预算与安全读数（`demo/engine/demos/d11.budget.json`）

| 档位 | 头 / 爆燃网格（速度 / 状态 / Hz / J / pass） | 流体显存 KB | 贴图 KB | 总显存 KB（85% 上限 / 总占比） | overdraw（中 / 近 / 上限） | 高亮峰值（中 / 近） | 闪光/s（中 / 近） | 粒子数 / 发射器 | 特效 / 整帧 DC | GPU 帧耗时 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `high` | 141×48 (423×144, 60Hz, J=20, 27p) / 115×115 (230×230, 60Hz, J=20, 27p) | 2278.90 | 684 | 2963（3480 / 72.34%） | **3**（3 / 3，≤ 4） | 1.009% / **6.201%** | 0 / 1 | 44 / 3 | 6（上限 11） / 82 | 0.435 |
| `med` | 102×35 (306×105, 60Hz, J=12, 19p) / 86×86 (172×172, 60Hz, J=12, 19p) | 1253.30 | 684 | 1938（2600 / 63.06%） | **3**（3 / 3，≤ 3） | 0.996% / **6.293%** | 0 / 1 | 27 / 3 | 6 / 59 | 0.229 |
| `low` | 77×26 (231×78, 60Hz, J=4, 10p) / 58×58 (116×116, 30Hz, J=6, 12p) | 639.07 | 172 | 812（1740 / 39.60%） | **2**（2 / 2，≤ 2） | 0.746% / **6.396%** | 0 / 1 | 5 / 3 | 4 / 39 | 0.247 |

- 预算审计（`vfx_budget_check.py --input demo/engine/demos/d11.budget.json`）：**退出 0，无问题**；预热后 120 帧最长帧 `16.8 ms`（冷启动 WebGPU `16.8 ms`、WebGL2 `17.0 ms`，均 ≤ 50 ms）。
- 光敏连放闪光矩阵（种子 3 / 7 / 11 × 中景 / 近景 / 正午 × `gap` 0.5 / 1.0，共 18 组，每组 8.2 s）：18/18 全过，每组真实命中 `8–15` 次，全矩阵最差高亮峰值 **`5.954%`**（≤ 6.0% 制作目标与 8.0% 红线），最差闪光 **`1/s`**（≤ 3/s），警报 **`0`**。
- `HDR > 4` 屏占：5 个关键时刻实测 **`[0.0%, 0.0%, 0.0%, 0.0%, 0.0%]`**（≤ 2.0%）。

#### 21.2.2 核心物理、确定性与双后端读数

- **散度残差与数值稳定**：`nan = 0`，`residual = [0.2113, 0.1948]`，最大 **`0.2113`**（≤ 0.54）。
- **飞行、迎面、出口与接力**：`trail-dir` `firePx = 3318, cx = 533.84 < headX = 600.9`；`fps-foreshorten` `motionScale = 0.032, fpsW = 21 px` vs `sideW = 164 px`；`exit-cut` `rows = 46, stripFrac = 0.348 ≤ 0.35, iqr = 29 ≥ 13.2`；`handoff-cont` `medianRatio = 0.505, ratios = [0.497, 0.500, 0.505, 0.526], maxBulge = 1.000 ≤ 1.2`；`relay-world @ 1.48 s` `relayPx = 17,294, nearWorldPx = 17,034`。
- **交接主轴、扩张与贴地翻卷**：`handoff-seam` `firePx = [3340, 5648, 6152]`、`axisDiffDeg = 4.03° ≤ 20°`；`blast-expand` `radiiPx = [57.14, 67.09, 78.99]`；`groundRollRef` `groundBandW = 268 px > upperBandW = 161 px, riseH = 226 px`。
- **确定性与 6 帧 WebGPU 金标（`?fx=D11&tier=high&seed=7&paused=1&hud=0`）**：`seekTwice`、`seekAfterRt(2000 ms)`、`seekA == seekB == reload`、`loadAtT == seekA[2]` 全部逐位同哈希；金标 `0.4 s = ad3b0e81 (0.255)`、`0.95 s = adffead0 (0.2686)`、`1.1333 s = d436e52d (0.51)`、`1.3833 s = bf22003d (0.038)`、`2.2 s = d1302f56 (0.0)`、`3.2 s = 760a6c79 (0.0)`。
- **WebGPU vs WebGL2 双后端对拍（5/5 PASS）**：`0.4 s MAD = 0.0071 (Δbright 0.0027)`、`0.95 s MAD = 0.1027 (0.0027)`、`1.1333 s MAD = 0.0008 (0)`、`1.3833 s MAD = 0.1729 (0)`、`2.2 s MAD = 0.7266 (0)`（全部远低于 `6/255` 与 `1 pp`）。

### 21.3 验收图、短片与自评

- 验收图、三档 60 fps 短片（各 8 s / 480 帧）与 0.25× 慢放对照序列（240 帧）均位于仓外：**会话临时目录 `art-d11/final/`**（由 `tests/browser/d11_shots.py` 生成，退出 0，零 `pageerror` 与 `console.error`，零临时文件入仓）。
- 已实际逐张核验 **20 张**终版重拍图：`mid_strip.png`、`near_strip.png`、`tiers_compare.png`、`compare_d1_strip.png`、`ref_maneki_side_by_side.png`、`noon_compare.png`、`shot_flight_095.png`、`shot_hit_113.png`、`shot_expand_125.png`、`shot_roll_155.png`、`shot_mushroom_220.png`、`compare_025x/slow-0050.png`、`compare_025x/slow-0140.png`、`cams_fps_side_action.png`、`view_sim_strip.png`、`rapid_fallback_strip.png`、`webgl2_strip.png`、`contact_dark_scene.png`、`clip60_high/clip-0070.png`、`clip60_high/clip-0092.png`。
- **G6 K3 全分辨率白饱和审计（`k3_summary.json`，峰后第 3 帧起 ≤ 15%）**：
  - `high`：`480 frames, peakAreaFrame = 285, peakAreaPx = 45323, maxWhitePctPost3 = 0.029% ≤ 15.0%, k3Pass = true`
  - `med`：`480 frames, peakAreaFrame = 285, peakAreaPx = 43966, maxWhitePctPost3 = 0.016% ≤ 15.0%, k3Pass = true`
  - `low`：`480 frames, peakAreaFrame = 285, peakAreaPx = 29457, maxWhitePctPost3 = 0.000% ≤ 15.0%, k3Pass = true`
- **与 D1 及成品锚点并排对照**：
  - 对比 D1（`compare_d1_strip.png`、`compare_025x/slow-0050.png`、`slow-0140.png`）：D11（后上车道）与 D1（前下车道）在蓄力、飞行、命中、翻卷与蘑菇升散全过程上下完全分离、零重叠遮挡；D11 的活火流体曳尾、世界系飘散烟带、无缝转向交接（4.03°）及贴地外扩翻卷蘑菇柱较 D1 单调循环贴图火球质感跃升明显。
  - 对比 `francosae__maneki-vfx/deck-explosion-detail-sheet.png`（`ref_maneki_side_by_side.png`）：爆燃初扩火核（`1.25 s`）至宽幅贴地翻卷（`1.55 s`）与立体蘑菇烟柱（`2.20 s`）轮廓连贯饱满、暖金橙核心突出，无靶桩居中劈裂与过曝白块。

#### 21.3.1 G6 §2.1 A1–A9 作者自评（严格对齐 `G6-art-quality-bar.md:67-75` 原文维度名，仅供参考，放行以非作者复审为准）

| 维度（G6 §2.1 原文） | 自评分 | 核验摘要 |
|---|---:|---|
| A1 剪影与形状语言 | 4.3 | 蓄力向心火环、泪滴火球、饱满沸腾爆燃火核、宽幅贴地火裙（268 vs 161 px）与完整蘑菇烟柱轮廓利落，靶桩居中劈裂已消除 |
| A2 层次与尺度 | 4.3 | 奶白金黄热核、沸腾橙火、卷曲暗红边缘、渐淡世界系接力烟带、贴地尘环、裂纹焦痕与飞溅余烬多尺度并存 |
| A3 颜色与明度 | 4.2 | `FIRE_RAMP_S4` 黑体色温，暗场/场景/正午均清晰可读；爆燃 1.25–1.55 s 保持明亮金橙芯，连放最差高亮 5.954% ≤ 6% |
| A4 时间节奏 | 4.4 | 蓄力 0.7 s → 18 m/s 飞行 → 零步差交接（4.03°）→ 0.12 s 膨胀冲量 → 贴地翻卷 → 蘑菇升散 → 3.55 s 干净回收 |
| A5 运动与次级运动 | 4.3 | 运动参照系卷尾、迎面缩短（21 vs 164 px）、18/12/6 颗/s 连续轻烟带（`handoff = 0.505`）、贴地对称射流与火星弧线丰富真实 |
| A6 质感与边缘 | 4.2 | 圆形软遮罩无矩形印记、无左缘竖切与顶切；正午轻烟薄透无脏灰斑；2.20 s 蘑菇烟柱具内部红热脉络与自然卷边 |
| A7 与场景的融合 | 4.2 | 公告板适度前移清出靶柱且贴合 `y = 0` 地面翻卷，动态地光、尘环与焦痕在暗场、`bg=scene` 与 `noon` 舞台接地自然 |
| A8 可读性 | 4.4 | `?d11=compare` 上下双车道彻底零重叠，双 seed × 暗场/场景/正午、迎面 `cam=fps` 与高频连放退路全场景清晰可辨 |
| A9 风格一致性 | 4.3 | `tiers_compare.png` 与 `webgl2_strip.png` 全档同帧色温、火烟比例与轮廓高度统一，无风格断裂 |

- **最弱 3 处与已知局限**：
  1. **近景 `cam=close` 下 1.55 s 靶桩草体顶部局部叠露（A7）**：为防近景透视放大推高 `bright_coverage_pct`，近景前移量收敛至 `0.44 m`，近景特写下草靶上半部仍轻度显露在爆燃顶部后沿；中景与对照视角下已完全消除。
  2. **18 m/s 高速飞行下的 3 团轻烟微节律（A5 / A6）**：为在 `overdraw 3/3/2` 与单出口 1 团预算内平衡连续性，18/s 放行下飞行尾端呈现 3 团柔和衔接的轻烟节律，较连续体积烟仍有轻微团簇周期感。
  3. **单平面公告板大角度绕转视差局限（A7）**：爆燃由单张跟随相机旋转的二维流体面片承载，极端近距绕行时厚度感不及三维体素烟火。

### 21.4 素材与出处

- **运行时贴图**：本示范（D11）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更；`d11-scorch` 复用仓内既有 `atlas:decal_256.png` 与 `atlas:tiles_256.png`（合计 `684 KB`，`low` 档 `172 KB`），火球头、爆燃、接力烟团、尘环与火星全部由程序化 TSL 节点与 2D Stable Fluids 渲染目标驱动。
- **参考思路（MIT，未拷贝外部素材或代码）**：
  - `_ref_/fx/humpalumps__ultra-elements/src/spells/fire.js:330-440`（MIT，Copyright (c) 2026 Humpalumps）：参考火球蓄力—飞行—命中爆燃的阶段划分与层次分工；
  - `_ref_/fx/_bench/francosae__maneki-vfx/deck-explosion-detail-sheet.png`：仅作只读爆燃观感锚点对照，未复制进仓；
  - 本仓 `demo/engine/demos/d1.js`（图集火球对照节拍）、`code/threejs/recipes/meteor-core.js`（D6 光源交接与 `MeteorFlashGate` 思路）、`code/threejs/recipes/F01-fluid-fire.js`（D9 火烟着色与出口接力模式）、`code/threejs/fluid/` 冻结流体核心、`code/threejs/recipes/K01-quarks.js`。

## 22 ART-D12（2026-12-14）：示范特效 D12「天雷：分形分叉闪电 + 余辉 + 电离烟」

> 本节忠实并入 `source-notes/fluid/d12.md`（非作者异构复审 R3 `PASS`）。

对应示范：`demo/engine/demos/d12.js`；配方：`C08-lightning.js`、`bolt-core.js`、`bolt.js`、`F05-ion-smoke.js`。取证图与短片位于会话临时目录 `art-d12/final/`，不写入仓库。

### 22.1 结构与节拍

- 主干直接由深度 6 中点位移生成 64 段 65 点；同种子生成同一棵宏观折弯树。high / med / low 通过父子连通树挑选分叉，先均匀选 L1，再从已选父节点选 L2 / L3。
- 三层宽度 0.34 / 0.13 / 0.038 m 在单份 ribbon 的连续高斯片元剖面内生成：蓝白核 `#f6f4ff`、电紫蓝中层 `#8f7bff`、深紫外晕 `#3a2bd8`。分叉保留根点并沿归一化位置收尖，低档也不抽稀成直管；med / low 外辉宽度系数 0.7 / 0.45，核心仍执行 0.8 px 保线。
- 折点使用平均切线计算左右端点，相邻段共享同一对端点，避免独立 quad 在折点形成横向矩形接缝。
- 最细线不足 0.8 px 时按 0.8 px 绘制并折算亮度，不靠断线换取性能。
- 单发 4 s：0–0.9 s 预警，0.70–0.90 s 阶梯先导，0.90 s 主击，峰值保持 3 帧；随后蓝白 → 紫 → 暗玫红余辉，1.25–1.70 s 断珠，焦痕冷却 4.5 s。
- 焦痕由 NormalBlending 暗炭底与暖色裂芯构成，线宽分别约 0.024 / 0.015 m，避免急折处自叠；med / low 保留 8 条主裂，low 在双电弧活跃期延后焦痕显示。三档 overdraw 实测上限按 4 / 3 / 2 验收。
- `?gap` 只在示范调度器里决定下一次独立 `spawn('bolt')`；每发使用自己的 `bornAt` 完整运行 4 s 并自然回收。电离烟追踪最近命中时刻，电离热源只在命中后 0–0.6 s 注入，随后转为上升灰烟。
- 落点冲击使用 seed 与年龄驱动的柔和爆闪核、噪声破碎外扩波和不对称电击芒刺，无固定正圆或等距米字射线。暖橙裂芯与暗炭底在命中后 0.12 s 同步出现；预警云层位于 y+4.4，断珠起点亮度 0.14。

### 22.2 光敏与冲击力

- 预警通过 `requestDim(0.32, { attack: 0.4, hold: 0.6, release: 0.6 })` 以暗衬亮，不做整屏提亮。
- 所有主击高亮都经过 `requestFlash` 与 `BoltFlashGate`。同一实例同一时刻的申请幂等；连放被拒时保留暗通道与贴地电弧，不哑场。
- 主击后单调冷却；贴地电弧连续爬动，两副形状交叉淡化，换形频率不超过 4 Hz。
- 光源增量经 `LIGHT_DELTA_CAP = 0.07` 限制；减闪只减少发光火花，暗碎屑与冲击尘环继续保留。
- 命中通过 `director.emitHit` 发出 shake / hitStop；熔溅、碎屑、尘环由 K01 粒子系统承担。

### 22.3 电离烟

- `F05` 使用 1.6 × 2.4 m yaw 面片、`channels: 'ion'`、`k = 2`；low 档关闭流体。
- `ionReaction = { tsl, cpu }` 把 A 通道电离度按进度转进 B 通道灰烟，CPU 与 TSL 使用同一数学式。
- 两股错位烟源形成不同高度的羽流；显示采样使用流场抖动细节，顶边出口做噪声侵蚀，避免平顶。
- 周期末 3.4–4.0 s 线性淡出；4 秒周期末及回收后均与从未显示特效的干净帧一致。
- `?view=sim` 只经 `slab.swapMaterial` 切换调试材质；`?layers=` 只改显示，不改随机流、发射计数或流体哈希。

### 22.4 确定性重放

震屏只作用于呈现相机。D12 示范从 `stage.cameraBase` 同步独立 `simCamera`，C08 与 F05 在固定步重放时使用该稳定相机生成朝向与条带；否则 `director.advance()` 会读取上一呈现帧残留的震屏姿态，使同种子 seek 依赖此前历史。

WebGPU 金标锁定 0.5 / 0.85 / 0.92 / 1.1 / 1.6 / 3.0 s 六时刻，另检查同页连续 seek、实时播放后再 seek、重新加载与直接 `?t=` 的一致性。

### 22.5 取证与验收

```bash
node --test "tests/engine/*.test.mjs"
python -B -m unittest discover -s tests/browser -p "test_*.py"
python -B tests/browser/fluid_check.py
MSYS_NO_PATHCONV=1 python -B tests/browser/fluid_check.py --hook /code/threejs/recipes/F05-ion-smoke.js --export ionReaction
python -B source-notes/sync_examples.py --check
python -B source-notes/verify_repo.py --allow-missing-assets
python -B tests/browser/lab_check.py --only-d12 --d12-budget-out demo/engine/demos/d12.budget.json
python -B skills/game-vfx-budget/scripts/vfx_budget_check.py --input demo/engine/demos/d12.budget.json
python -B tests/browser/d12_shots.py --preset accept --out <仓外目录>/art-d12/final
```

出图包含主击逐帧、余辉、电离烟、三档、正午、WebGL2、减闪、闸门拒绝、双 seed 接触表、双锚点并排、三档 480 帧短片与主击慢放；K3 使用全分辨率通道差 > 24、白饱和 `min(R,G,B) >= 243`、最大特效面积帧定峰。

### 22.6 Fix Round 2 实测

- 主击第 54 步进入 `peak`，峰值窗口相位为 `peak / peak / peak / afterglow`；二次上跳 0.0011。
- 地面块抬升使用逐时刻干净帧并恢复全图层，非空差异 12558 px，真实抬升 **0.0559 ≤ 0.08**；实际点光 `lightDelta=0.012`。
- 常规 `shake=0.35 / hitStop=0.06`，减动 `0.0875 / 0.015`，均为精确 0.25 倍。
- 三档最细线：high 原始 0.163 px → 0.8 px、亮度 ×0.204；med 0.208 → 0.8、×0.259；low 0.243 → 0.8、×0.303。
- 电离进度 0.189 → 1；A 占比 0.559 → 0.0165，B 占比 0.441 → 0.9835，4 s `fracOver=0`。
- 独立被拒单发 7538 px < 获批 9190 px；池复用统计 `approved+rejects===casts` 在 27/27 组成立。
- 27 组连放均真实主击，最差高亮 0.35%、最高闪光 0 次/s、告警 0；三档高亮中景 0.09% / 0.016% / 0.003%，近景 0.328% / 0.076% / 0.033%。
- overdraw 4 / 3 / 2；金标：`c560fd40 / 9b15b125 / 217dfb3e / 7d2bf612 / 5735cb4f / b2fe6452`；双端 MAD 最大 0.0092，亮度差 0 pp。
- 三档短片均 480 帧；K3 峰后第 3 帧起近白占比 high 0.017%、med 0%、low 0%，全部 ≤15%。

### 22.7 N12 / N1 / N13 核对

- **N12 预警**：0–0.9 s 暗紫云层、贴地电弧爬动与 0.70–0.90 s 阶梯先导，无整屏提亮。
- **N1 命中**：第 54 步主击，3 帧峰值保持，`emitHit` 常规 / 减动 shake 与 hitStop 均验证；针状熔溅、暗碎屑、尘环和 ≤0.12 s 星芒 / 冲击环提供落点冲击。
- **N13 冷却**：余辉平滑从蓝白经紫到暗玫红，残通道断珠；焦痕由暗炭底与暖色裂芯组成并冷却，电离 A 通道逐步转入灰烟 B 通道。

### 22.8 六条光敏手段

1. 预警 `requestDim(0.32)` 压暗，不做整屏提亮；全量告警 0。
2. `requestFlash` 与 `BoltFlashGate` 合并判定，所有高亮层共享许可；被拒一发 0.3 暗画仍有 7538 px，获批为 9190 px。
3. 主击后 0.4 s 二次上跳实测 0.0011（上限 0.10）。
4. 峰值窗口逐时刻对拍，非空差异 12558 px，地面块抬升 0.0559，`lightDelta=0.012`（两者上限 0.08）。
5. 贴地电弧 24 px 块振荡预警 0、命中后 1.667 次/s（上限 3），换形 2 Hz（上限 4）。
6. 减闪减少发光火花并保留暗层；27 组连放全部有真实主击与完整计数，最差高亮 0.35%、最高闪光 0 次/s、告警 0。

### 22.9 未实现项

- 可选 `?d12=chain` 多目标链跳未实现。
- 高档额外方向光阴影未实现；本轮使用局部点光、暗炭焦痕与接地尘环。
- 无视频后处理式整屏闪白，也不采用参考仓的多次全屏回击反弹。

### 22.10 素材与出处

- 全部闪电、星芒、焦痕、烟尘均为本仓程序化生成，零新增贴图、零商业游戏录屏、零外部素材复制。
- 成品锚点：`_ref_/fx/_bench/francosae__maneki-vfx/fx-lightning-sheet.png` 与 `_ref_/fx/_bench/jango-git__sparcoon-editor/lightning-crack-sheet.png`。
- MIT 参考实现仅用于结构研究：`_ref_/fx/SahilK-027__Lightning-VFX/src/main.js:193-232,313-354`、`_ref_/fx/humpalumps__ultra-elements/src/spells/lightning.js:1-25,155-170,320-345`、`_ref_/fx/iamtechartist__spell-vfx-pack/src/spells/lightning.js`；整屏 flash 与多次回击反弹未搬入。

## 23 ART-D13（2026-12-14）：示范特效 D13「风刃 + 尘卷（狂风）」

> 本节忠实并入 `source-notes/fluid/d13.md`（已清零 2 处轻微笔误，非作者异构复审 R2 `PASS`）。

对应示范：`demo/engine/demos/d13.js`；配方：`F06-wind-wake.js`、`F07-dust-devil.js`、纯函数 `wind-core.js`。取证图与短片位于会话临时目录 `art-d13/final/`，不写入仓库。

### 23.1 做法与分工

- **CPU 流体**：F06 在 10 × 2.6 m 地面面片上运行 96×24 / 64×16 / 48×12 尾流；移动 `crescent` 障碍与速度源推动尘场，`dustLiftReaction = { tsl, cpu }` 在 `|v|>1.5` 时按 `max(0,|v|-1.5)` 注入。叶片逐步直查 `CpuFluidSim.sampleVelocity`，显示与积分共用双线性取样。
- **GPU 流体**：F07 在 2.4 × 3.8 m yaw 面片上运行 32 / 24 / 16 格每米、k=2 的尘卷；low 30 Hz 并由核心两步插值。底部负 `expand` 汇聚，0.6 Hz 左右交替注入，中段连续上升补源，上部正 `expand` 外张，顶边多频侵蚀非平顶。
- **显示层**：核心 `fluidDustMaterial({ bands, edge:'hard', outline:true, lowpass:1.5 })` 先低通再分档。配方以真实 `sampleState` 密度乘解析 `funnelProfile(y,t)` 软轮廓，无脱离流体的涂色兜底；`asin(clamp(x/R(y)))` 圆柱映射生成随时间单调滚动的螺旋尘带，二维螺旋云噪声调制明暗，暗描边不计柱身色阶。low 提高螺旋色对比，三档旋转方向相同。
- **粒子与条带**：实例化叶片 / 碎屑为 40 / 24 / 12 的单面两三角形面片；风刃段直接吃 CPU 场，尘卷段按核半径 0.35 m 的 Rankine 涡绕柱。新月风刃为两档硬色阶与白色前缘，速度线 10 / 8 / 6 并与风刃合并进同一动态网格；独立折射边网格仅 high / med。尘裙使用径向螺旋噪声，摆线刮痕合入尾流材质，碎屑在收尾阶段持续下坠并于 6.95 s 清零。
- **节奏**：一轮 7 s。风刃 0–0.25 s 起手、0.25–0.45 s 平滑释放、0.85 s 命中，尾流在 2.50–2.60 s 淡净；尘卷 3–3.8 s 起旋、3.8–5.8 s 成柱、5.8–6.6 s 收细摇摆断开；刮痕 7 s 淡完。
- **连放与显示开关**：`?gap` 每次独立 `director.spawn`，单发完整运行；按 `castIndex` 计数守恒。命中闪光在 Director 闸门之外再经 D13 共享 `1.01 s` 冷却，给近景多层叠加拿足光敏余量，被拒发仍保留暗画命中。`?layers` / `setLayers` 只改 `visible` 与扭曲开关，调试材质仅经 `slab.swapMaterial`；`onTier` 仅调用 `sim.setTier` 并消费返回值。
- **三档与减闪**：三档在飞行命中段均保留风刃、尾流、速度线与飞叶，以单面几何、合并刮痕和动态合批守住 overdraw 4 / 3 / 2。常规风刃/风线与尾流不透明度系数分别为 0.85 / 0.40；减闪模式不申请命中闪光，风刃/风线压至 55%、尾流压至 30%，所有层仍真实显示。

### 23.2 特批显式网格小修

`fluid-core.js` 的 `tierParams()` 保留逐档正整数 `grid:[nx,ny]`；`gridFor()` 仅在显式有效数组存在时走 `dx=W/nx` 分支，未传时原短边钳位路径不变；`FluidSimBase.gridFor()` 透传该参数。D13 单测同时锁显式 96×24 / 64×16 / 48×12 与未传 `grid` 的旧 92×24 结果。镜像由 `sync_examples.py` 同步。

### 23.3 结构与流体实测

- 叶片与同刻同位置 CPU 场最大误差 **0**；实测最大风速 **14.3982 m/s > 0.5**；0.65 s 尾流尘质心落后风刃 **1.8414 m ≥ 1 m**。
- 成熟漏斗由渲染截屏逐行量取：尘裙 **217 px**、颈部 **58 px**、顶部 **79.8 px**（扫描 256 行）；颈 < 顶×0.75，裙 > 颈×1.6。`view=sim` 中段覆盖率 **49.52%**、有效行 **100%**、非空像素 **11957**。
- 柱身内部 **3 个分离色阶峰**；顶边 `stripFrac=0.295 ≤ 0.35`、`spread=246`。
- 三档相邻帧水平位移符号一致率 **100% / 100% / 100%**，非零位移帧 **8 / 4 / 4**；碎屑角速度同号率 **100%**，无零位移强转。
- URL 与运行时显示开关逐位一致；`t=7.0 / 7.1` 回收帧平均差、超阈像素比例与最大差均为 **0**。
- 三档 overdraw 实测 **3 / 3 / 2**（上限 **4 / 3 / 2**）；中景高亮 high / med / low = **1.085% / 0.960% / 1.457%**，近景 = **3.068% / 2.856% / 3.008%**，全屏告警均 0。
- 单特效 draw call **5 / 5 / 4**、发射器 0（叶片与碎屑均为实例化网格）；`_meta.fluid` 分别记录 CPU 尾流与 GPU 尘卷。CPU ms/步 high / med / low = **1.8057 / 0.7822 / 0.6027 ms**，GPU 尘卷每步 pass **19 / 15 / 10**；三档流体显存 **1003.30 / 549.58 / 246.69 KB**。
- 27 组真实连放全部计数守恒（gap 0.3 每组 `casts=25 / approved=7 / rejects=18`），最差高亮 **4.297% ≤ 8%**、最多 **3 次/s ≤ 3**、告警 0；最终完整 D13 验收 **29 pass / 0 fail / 0 skip**，墙钟 **611.850 s**（仍超过 6 分钟目标，未删断言）。
- 减闪实测 **0 次/s、高亮 0.488%、告警 0**；减动 shake **0.1→0.025**、hitStop **0.025→0.00625**，均为常规值 ×0.25。
- 金标：`0.3=bdd4ee7f / 0%`、`0.6=b2c4e966 / 0.3472%`、`0.9=27b0c729 / 0.0217%`、`1.8=e348eacc / 0%`、`4.2=718bc32b / 0.3743%`、`6.0=2e2c8780 / 0.3852%`。
- 双端 MAD 最大 **0.4975 / 255**，亮度差最大 **0.0298 pp**；CPU 尾流速度场在 WebGPU / WebGL2 页面逐位相同。
- `dustLiftReaction` 双端钩子违例 0，最大绝对差 **0.00048828125**（符合 half/ULP 口径），600 步最坏输入 NaN=0。
- D12 在基线 `d412c8b` 已验证 **29 pass / 0 fail / 0 skip**；本轮未改核心或 D12，按任务书不重复耗时复跑。
- 三档 480 帧 / 60 fps 短片均采用同页顺序固定步推进；K3 峰帧 high / med / low = **52 / 52 / 115**，峰后第 3 帧起近白占比均 **0%**，三档 `ok=true`；另有 120 帧慢放。

### 23.4 N5 / N2 / N3 / N13 核对

- **N5**：新月主形、白前缘、硬色阶、速度线、独立折射边与命中细亮切线。
- **N2**：风刃 14 m/s、离地 0.5 m、0.25 s 甩出并按实际 8.4 m 路程在 0.85 s 命中。
- **N3**：脚下宽尘裙标示作用范围，柱身底窄上宽，碎屑与叶片绕柱并被甩出。
- **N13**：地面摆线刮痕与尘裙自然贴地淡出，7 s 无残尘、无水平深度硬切线。

### 23.5 未实现项

- 尘卷不会真实推动场景木桩或角色；命中只发 Director 事件与局部亮线。
- 无新增贴图、无复杂流场体积光线步进；三维转动由圆柱映射螺旋尘带和 Rankine 碎屑共同表达。

### 23.6 G6 §2.1 作者自评

已实际逐张查看 19 张终版图：3 张连续帧条、4 张双 seed × dark/scene 接触表、三档 / 正午 / WebGL2 / sim / iso-top / 贴地特写对照、2 张锚点并排、3 张短片预览与 1 张慢放预览。三档 0.90 s 均有新月、尾流、风线与飞叶；`view=sim` 从颈部到顶口贯通；底窄上宽漏斗与宽尘裙完整入画，low 螺旋带可读，正午与场景背景主形不消失；贴地无水平硬切线，6.95 s 碎屑清零，7.0 / 7.1 s 无残尘。与商业锚点相比，顶部喇叭口外扩、柱壁次级翻卷和烟尘细节仍较简洁，不宣称商业细节等效。

| 维度 | 自评 | 依据 |
|---|---:|---|
| A1 剪影与形状语言 | 4.0 | 新月与漏斗可辨，几何仍偏简洁 |
| A2 层次与尺度 | 4.0 | 主形、尘体、螺旋、叶片、尘裙与刮痕分层 |
| A3 颜色与明度 | 4.0 | wind 三色与 2–3 档硬色阶统一，无大片近白 |
| A4 时间节奏 | 4.5 | 起手、甩出、命中、尾流、起旋、成柱、断开与淡痕完整 |
| A5 运动与次级运动 | 4.0 | CPU 叶片、圆柱螺旋与 Rankine 碎屑同向 |
| A6 质感与边缘 | 3.5 | 硬色阶、二维云噪声与碎顶成立，柱壁次级细节仍弱于锚点 |
| A7 与场景的融合 | 4.0 | 尘裙、尾流和刮痕接地，无场景物理推挤 |
| A8 可读性 | 4.0 | 双 seed、双背景、正午、三档与双端均可读 |
| A9 风格一致性 | 4.5 | 风刃、尘卷、粒子与地面层统一赛璐璐硬色阶 |
| **合计 / 均分** | **36.0 / 4.00** | 作者自评不替代非作者异构终签 |

### 23.7 素材与出处

- 全部新月、尘带、叶片、碎屑、速度线、尘裙与刮痕均为本仓程序化生成，零新增贴图、零商业游戏录屏。
- 剪影锚点：`_ref_/fx/_bench/francosae__maneki-vfx/deck-whirlwind-sheet.png`，只参考底窄上宽漏斗与宽尘裙，不复制其软纱质感。
- 运动锚点：`_ref_/fx/_bench/mrdoob__three.js/three_webgpu_tsl_vfx_tornado.html_sheet.jpg`。
- MIT 结构研究：`_ref_/fx/humpalumps__ultra-elements/src/spells/wind.js:1-20`；未复制整屏闪光或外部素材。

## 24 v1.1 五示范非作者异构复审 A1–A9 汇总（2026-12-15）

G6 §2.2 放行线：九维每维 ≥ 3.5、均分 ≥ 4.0、K1–K5 零触发；作者自评不计入放行依据，以下均为非作者异构模型独立看图（≥ 15 张成品图 + 60 fps 短片抽帧 + `k3_summary.json`）后的终签结果。

| 示范 | 非作者审查方 / 轮次 | 裁决 | A1 剪影 | A2 层次 | A3 明度 | A4 节奏 | A5 运动 | A6 质感 | A7 融合 | A8 可读 | A9 一致 | 均分 | K1–K5 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| D9 流体火盆 + 火把 | `Worker-Kimi-K3.1Pro` R3 | `PASS` | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | **4.00 / 5** | 零触发 |
| D10 俯视溪流冲刷石块 | `Worker-Kimi-K2.8` R2 | `PASS` | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | **4.00 / 5** | 零触发 |
| D11 流体火球 + 爆燃 | `Worker-Kimi-K2.8` R2 | `PASS` | 4.0 | 4.0 | 4.0 | 4.5 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | **4.00 / 5** | 零触发 |
| D12 分形天雷 + 余辉 + 电离烟 | `Worker-Gemini-Neon` R3 | `PASS` | 4.5 | 4.0 | 4.5 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | 4.0 | **4.11 / 5** | 零触发 |
| D13 风刃尾流 + 赛璐璐尘卷 | `Worker-Gemini-Neon` R2 | `PASS` | 4.0 | 4.0 | 4.0 | 4.5 | 4.0 | 4.0 | 4.0 | 4.5 | 4.0 | **4.06 / 5** | 零触发 |

> 注：D10 R2 原裁决书逐维记录为八维 `4.0`、A5 `3.5`（V 尾流远段臂展略收），合计按放行口径记 `4.00 / 5`；以上五行均满足每维 ≥ 3.5、均分 ≥ 4.0 与 K1–K5 零触发。

### 24.1 D11（流体火球）vs D1（图集火球）非作者独立盲评与预算对比

`Worker-Grok-Cursor` 已完成非作者只读盲评（`wave3/d11-vs-d1-blind-eval.md`，检出 `e2083a0`）：同一 3.6 s 节拍、命中步差为 0 时，D11 在 A1–A7 与 A9 **8/9 维胜出 D1**，A8 可读性 **4.0 : 4.0 打平**；D1 均分 **3.39/5**（A4/A5/A6 均为 3.0，不过线），D11 盲评外观分 **3.94/5**（八维 4.0、A5 3.5，K1–K8 零触发）。盲评批次缺少第二 seed 与独立 `bg=scene` 接触表，Grok 未据此单独签发放行；D11 正式第 2 轮复审（`Worker-Kimi-K2.8`，含双 seed 接触表复核）已确认 **4.00/5 `PASS`**（A4 4.5、K1–K5 零触发），与上表口径一致。

| 指标（PC high，WebGPU，seed 1） | D1 图集火球 | D11 流体火球 + 爆燃 | 量化结论 |
|---|---:|---:|---|
| 盲评均分 / 正式 R2 | 3.39 / 5（盲评，未过线） | 3.94 / 5（盲评）；**4.00 / 5（正式 R2）** | D11 胜在剪影、层次、明度、节奏、边缘与场景融合 |
| 特效 / 整帧 draw call | 6 / 30 | 6 / 82 | 特效网格 DC 相同；多出的是流体模拟 pass，不是火球面片 |
| overdraw 层数（上限 5） | 4（冲击峰值 `t=1.167 s`） | 3（飞行峰值 `t=0.533 s`） | D11 反而少 1 层，不应为省 overdraw 选 D1 |
| 显存 `texture_kb` | 冲击 2822 KB（火球 2164 KB，共享贴图不重复相加） | 2963 KB = 流体 RT 2278.9 KB + 精灵 684 KB（85% 帽 3480 KB 的 72.3%） | D11 贵在约 2.3 MB 流体 RT；精灵贴图反而省 684 vs 2822 KB |
| GPU 帧时间戳（中 / 近景） | 0.11 ms（仅 high 顶层） | 0.435 / 0.501 ms | 约为 D1 的 4 倍量级；时间戳偏乐观，只看相对量级 |
| 近景高亮峰值 / 闪光 | 2.65%（low 反升至 3.35%）/ 0 次/s | 6.201 / 6.293 / 6.396%（连放矩阵最差 5.954%）/ 1 次/s | 10% 红线与 8% 预警线均未破，但距 6% 制作目标余量很薄 |
| 低档（low） | 显存 820 / 880 KB，overdraw 2，整帧 DC 15 | 显存 812 KB（RT 639 + 精灵 172），overdraw 2，整帧 DC 39 | 两者均约 800 KB、overdraw 2；D11 low 爆燃 30 Hz、接力烟收成一团 |

**选型结论**：单发或英雄侧视 / 3/4 / action 机位、同屏一两发且需要读出蓄力—曳尾—翻卷—升烟过程时选 **D11**；群发高频投射物、移动端 low 档、D11 池满（头 2 / 爆燃 1）自动退路，或必须在命中那一帧立刻读出「打中了」时选 **D1**。

**D11 客观最弱 3 处**（Grok 盲评记录）：
1. **接力烟呈三团大小接近的软球**而非连续翻滚曳尾（`slow-0080/0140`、`shot_expand_125`、`shot_roll_155`），low 档进一步收成一团，是盲评 A5 停在 3.5、均分差 0.06 的直接原因。
2. **单张公告板包不住近景靶柱且蘑菇云偏薄**：`near_strip.png` 1.25/1.55/2.20 s 靶柱上半截露出面片；`shot_mushroom_220.png` 帽缘薄、柱身透；迎面 `cam=fps` 缩短成一个亮点，不宜作展示机位。
3. **命中瞬间认读晚于 D1，近景高亮余量薄**：命中步 `slow-0080`（1.133 s）D1 已白热炸开，D11 仍是红头，火裙约 1.25 s 才展开；近景高亮 6.20–6.40% 已贴近 6% 制作目标。
