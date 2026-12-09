# P2 实验室笔记（P2b：引擎核心 + D1）

2026-12-09（审查 FAIL 后返工同日更新）。记录实现与设计书（`skill-content-plan.md` §3）的偏差、实测数字、给下一步的接口，以及在自己的游戏里接入的最小示例（§6）。

## 1 结构

- 引擎真源 `code/threejs/`：`director.js`（Director / VFXHandle / VFXInstance）、`director-core.js`（池、闪光限流、全屏弱提亮守卫的纯逻辑，可在 Node 里测）、`rng.js`、`governor.js`、`meters.js`、`post.js`、`envelope.js`（分层时间曲线与色标渐变，纯函数）、`fx-nodes.js`（TSL 材质片段）、`textures.js`（程序贴图）、`recipes/`（K01 C01 C02 C12 M15）。
- 镜像 `skills/game-vfx-add/examples/threejs/`：`python source-notes/sync_examples.py`（`--check` 只校验）。
- 实验室 `demo/vfx-lab.html` + `demo/engine/`（`lab.js`、`hud.js`、`stage.js`、`hitfeel-demo.js`、`dissipation.js`（取证用消散终点，所有示范共用）、`demos/`）。
- 测试：`tests/engine/*.test.mjs`（Node 单测）；`tests/browser/lab_check.py`（Playwright 无头：实验室六项 + 预热后首播 + 引擎接入检查 + 场景地面、八个机位、`step(120)` 截图、`crowd=3`、钉相机裁框：用接触表同一个本体框，背景位移只在有纹理的块上测，静止画面与钉住相机后位移为 0，不钉时位移要更大）；`tests/browser/engine_check.py` + `game.html`（不依赖实验室的最小「游戏」页，三种接法 × 两种后端、泄漏浸泡、确定性、句柄、尺度、跟随等）；`_harness.py`（起停服务器与浏览器、退出码约定）。
- 取证：`tests/browser/contact_sheet.py`（接触表，截图只写系统临时目录）、`tests/browser/_metrics.py`（帧读数，纯 Python + PIL）、`tests/browser/test_frame_steps.py`、`test_metrics.py` 与 `test_lab_check.py`（不启浏览器）；`tests/engine/dissipation.test.mjs`（消散终点）。

## 2 与设计书的偏差

| 项 | 设计书 | 实现 | 原因 |
|---|---|---|---|
| warmup | `warmup(onProgress)`：`compileAsync` → 真渲一帧 | `warmup(renderOnce, onProgress)`：用调用方的管线渲一帧 → 等 GPU 做完（WebGPU `queue.onSubmittedWorkDone`，WebGL2 `fenceSync` 轮询）→ 再渲 2 帧 → 再等 → 回池；没给 `renderOnce` 时按接法 a 直接 `renderer.render` | `compileAsync(scene, camera)` 按画布上下文编译，接法 c 的 MRT 变体编不到；JS 返回时 GPU 还在编管线（见 §5 第 1 条） |
| `withVfxRng` | `withVfxRng(fn)` | `withVfxRng(rng, fn)`，显式传 rng；另有 `withNativeRandom(fn)` | 每个实例自带派生流，嵌套时逐层恢复；建对象时换回原生随机（§2.2） |
| 随机流 | 随机性只取决于「谁、第几个」 | 实例的 `start` / `update` 和它自己的粒子系统更新都在 `deriveSeed(seed, id, 出生序号)` 流里；冷建实例、quarks 批更新（可能扩容）、批材质同步包在 `withNativeRandom` 里 | three 的 `generateUUID` 调 `Math.random`，在流里建对象会多吃随机数（审查 P0-3）；共用一条 Director 流时，旁边多放一个特效就改变别的特效（审查 P1-8①）。例外：全局粒子上限触顶时 Director 按总量压发射率，别的特效会间接影响它 |
| MRT 接法 | 场景 pass 加 MRT，特效材质写 emissive / vfxMask（§3.4） | 默认不挂；`director.usePipeline(pipe)` 且 `pipe.mrt` 为真时才给网格与 quarks 批材质挂 `vfxMrtNode` | 挂了 MRT 的材质画到画布上：WebGPU 报 WGSL「struct OutputType has no members」、WebGL2 报 `GL_INVALID_OPERATION`，特效整个不见（审查 P0-1） |
| 软粒子深度 | quarks 默认：每个软粒子批各自 `viewportDepthTexture` | 所有软粒子批走 quarks 的 `depthTexture` 通道读同一张 `DepthTexture`；一个不可见的深度载体（`renderOrder -1000`）用 `getTextureForReference` 恒返回这张贴图的节点，每帧拷 1 次 | 原写法每帧每批拷一次全屏深度，而且每换一个渲染目标（重建管线、重建 Director）就多克隆一张贴图、永不释放（审查 P0-2）。载体兼做 WebGL2 的「替死」物体（冒烟 S5） |
| setTier | quarks `setProfile` + 发射乘子 + tierMask + 后处理开关 | 不换 profile、不重建批：只改发射乘子与 tierMask；med / low 关软粒子 = 载体隐藏（不拷深度）+ 批材质 `softNearFade = -1e6`（淡出系数恒为 1）。quarks profile 在构造时定（`quarksTarget: 'desktop' \| 'mobile'`） | `setProfile` 重建全部批与材质：重编译着色器（auto 档在掉帧时切档会更卡）、旧材质的深度贴图不释放。low 档原来切到 mobile profile（`fastColorDecode` 等），现在不切；med / low 的软粒子材质仍采样一次深度贴图（拷贝省掉了） |
| VFXHandle | 句柄随实例复用 | 每次 `spawn` 发新句柄（带代号）；实例回池再复用后旧句柄 `active = false`，旧句柄的 `kill()` 不碰新特效 | 审查 P1-4 |
| spawn `scale` | 参数表里有 | 已实现：Director 级 `worldScale`（游戏单位换算）× spawn `scale`（单次等比缩放）= 实例的 `scale`。投射物飞行速度只随 `worldScale`；软粒子淡出距离只随 `worldScale`（批级共享，单次 scale 不改） | 单次放大不该改变命中时刻；quarks 批跨实例共享材质 |
| spawn `follow` | `follow:{ getPosition(out) }` | 已实现：Object3D、`(out) => void` 回调、`{ getPosition(out) }` 三种；默认整组平移「目标相对出生时的位移」，投射物只在蓄力期间让起点跟随 | 已发出的世界空间粒子留在原地（拖尾自然留下） |
| lod | `def.lod { bounds, farFadeStart, maxDistance }` | 未实现，留给下一步（建议见 §4） | — |
| `pool:'shared'` | 命名共享池 / 整套实例池 | 未实现，留给下一步：只有每预设的实例池（`maxPool`） | — |
| spawn `quaternion` / `seed` / `element` / `tint` | 参数表里有 | 未实现，留给下一步（朝向可先用 `handle.setTransform(position, quaternion)`；元素 × 招式表留给 D2–D8） | — |
| 默认 tier | `'auto'` | 未改：默认 `'high'`，`'auto'` 要显式传 | 自动调速看墙钟，默认开会破坏 `?t=` 复现；是否改默认留给下一步定 |
| dispose 释放贴图 | 停全部 → 清池 → `batch.dispose()` → 释放贴图 | 释放实例的几何体与材质、quarks 批、光池、深度载体与共用深度贴图；`textures.js` 的程序化贴图是模块级缓存、多个 Director 共用，不释放（同参数复用，不会越建越多，浸泡测试见 §3.2） | 释放共用缓存会弄坏另一个还活着的 Director；要彻底清空留给下一步加 `disposeTextureCache()` |
| 读数分块 | — | 64 × 36 块（§3.4）；10° 视场按块面积折算，need = 63 块 | 探针脚本的 `flash_block_div` 用于离线视频，实验室按 §3.4 |
| 全屏弱提亮常数 | — | `pulse_min_delta 0.03`、`pulse_max_per_s 3` 只在实验室（`LAB_CONSTANTS`） | `vfx_probe.py` 还没有这条规则 |
| Node 单测命令 | `node --test tests/engine/` | `node --test "tests/engine/*.test.mjs"`；verify_repo 传显式文件列表 | Node 24 不接受目录参数 |
| GPU 帧耗时 | — | `resolveTimestampsAsync` 返回「最近一帧」之和；Chrome 默认量化时间戳 | 只作量级参考，HUD 标注 |
| D1 拖尾 / 余烬 | 寿命 0.5 s、余烬 200/s | 拖尾 0.2–0.36 s、余烬 70/s + 湍流 | 18 m/s 下原值拖成贯穿全程的「香肠」和一串虚线亮点 |
| C01 冲击粒子 | 火花 70 × 力量 | 火团 16 + 火花 30 + 烟 10 | 加了火团层，合计仍守 N1 命中子上限 60 |

## 3 D1 实测（Chrome，960 × 540，暗场，seed 1，两轮模拟 7.4 s）

数字来自 `python tests/browser/lab_check.py`（Playwright 无头，本机 Chrome `channel="chrome"`，无头模式能拿到 NVIDIA 硬件 WebGPU 适配器；截图和 D1 接触表默认存系统临时目录，不进仓），
也可以 `python source-notes/verify_repo.py --allow-missing-assets --browser`（默认门禁不跑；退出码 2 只表示环境问题，记 SKIP；页面初始化失败、超时、断言失败都是 1，记 FAIL）。
返工后随机流改成按实例派生，同 seed 的画面和返工前不同，下表是返工后的新值。

| 档 | 后端 | 高亮峰值 | 覆盖峰值 | 闪光/秒 | 全屏警报 | draw call 峰值 | 粒子峰值 | 平均帧 |
|---|---|---|---|---|---|---|---|---|
| high | WebGPU | 1.98% | 9.65% | 0 | 0 | 33 | 249 | 16.7 ms |
| med | WebGPU | 1.87% | 9.04% | 0 | 0 | 32 | 155 | 16.7 ms |
| low | WebGPU | 1.69% | 8.72% | 0 | 0 | 18 | 79 | 16.6 ms |

- 确定性：`?fx=D1&t=1.2&seed=7&paused=1&hud=0` 两次读回哈希相同（`6af8da4d`，返工前 `955572d8`），逐像素差 0。
- 后端一致：同参数 WebGPU 与 WebGL2 平均差 0.0003 / 255（最大 8）、高亮差 0；命中帧 t = 1.25 平均差 0.0003（最大 6）、高亮差 0。
- 预热后首播：`__lab` 就绪后 2 s 内最长帧 16.9 ms（两种后端；门槛 50 ms）。
- `?reduced=flash`（t = 1.25）：平均亮度 19.73 → 18.16，峰值块相对亮度 0.888 → 0.860。
- `?hitfeel=off`：hit 事件照发（shake 0.5 / hitStop 0.05），相机偏移 0、顿帧 0 帧；默认开启时偏移 0.016 m、顿帧 3 帧。
- 预算：`demo/engine/demos/d1.budget.json`（`lab_check.py --budget-out` 实测导出；`emitters` / `draw_calls` 改由 `director.footprint()` 实读：火球 3 / 6、命中 4 / 9）→ `vfx_budget_check.py` PASS（P0 0，P2 2 条 overdraw 未测）。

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
- 粒子系统用 `addSystem(ps, { layer, baseRate | baseBurst })` 挂上，`entry.phase` 控制持续发射，`fire(entry, scale)` 打一次爆发；网格用 `addMesh(mesh, emissiveWeight)`（只记 bloom 倍率；挂不挂 MRT 由 `usePipeline` 统一决定）。
- 接法：`director.usePipeline(pipe)`（接法 c，`post.js` 的 `buildPipeline` 返回值带 `mrt`）；请在 `warmup` 之前调用。每帧渲染前必须调 `director.beforeRender()`（同步批材质、把深度载体贴到相机前），三种接法都一样。
- 闪光与整屏提亮只能经 `director.requestFlash(k)` / `requestPulse(delta)`，返回放行强度；光源用 `director.light({...})` 光池。
- 命中：`director.emitHit(inst, { point, power, index, role, dir, shake, hitStop })`，消费端在 `director.on('hit')`；不传 `dir` 时事件里的 `dir` 是零向量。
- 后处理：`post.js` 的 `shockwave / ca / pixel / retro / outline / afterImage` 目前抛「P2c 实现」；bloom 与 vfxMask 已实接。
- 分层时间曲线：`envelope.js` 的 `envelope(t, { delay, attack, hold, release, attackEase, releaseEase, peak })` / `layerSpan` / `ramp` / `rampColor`；光源也能用 `light({ env })`。
- 材质片段：`fx-nodes.js` 的 `colorRamp`（多色标）、`erode` / `erodeEdge`（噪声侵蚀消散与亮边）、`fbm01`、`facing` / `fresnel`。
- 次级运动：K01 系统选项 `turbulence`（湍流，已固定 seed 并在出场时复位）、`drag`（阻尼）、`spin`（自转）；C12 另有 `fireBillowBurst`（爆炸火团）。
- 序列帧：K01 选项 `tiles: [列, 行]`、`blendTiles`、`startTile`（数或 `[min, max]`）、`frameOverLife: [起始帧, 结束帧]`，原样转发给 quarks 的 `uTileCount` / `vTileCount` / `blendTiles` / `startTileIndex` / `FrameOverLife`。
- 读数：`director.footprint(id)` 按实例结构实读 `{ emitters, meshes, batches, drawCalls }`（预算 JSON 的 `emitters` / `draw_calls` 用它）。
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

### 4.3 审查员的接口能力表（返工后状态）与接口建议

| 能力 | 状态 | 接口建议（留给做 D2–D8 的代理按美术标尺定） |
|---|---|---|
| 多层叠加与每层时间曲线 | 支持 | — |
| 色标渐变 | 支持 | — |
| 噪声侵蚀消散 | 网格层支持；粒子层不支持（quarks 只接收 map 和 blending） | K01 加 `nodeMaterial` 选项：批建好后在 Director 的 `_syncBatches`（MRT、软粒子已在这里同步）里替换批材质的 `colorNode` / `opacityNode`；粒子年龄要进 shader（quarks 现有 `color` / `uvTile` 等属性，年龄可编码进 `color.a` 或加属性）。退路是序列帧 |
| 尾迹带、刀光带 | 不支持（TrailBatch 没接） | 尾迹：K01 加 `trailSystem()`，接 quarks `RenderMode.Trail`（vendor 里有 `WebGPUTrailBatch`）。刀光：自写环形缓冲 ribbon 网格，固定步按挥砍点采样写顶点，用 `addMesh` 挂上，宽度与 UV 滚动按 C 系配方定 |
| 沿速度拉伸 | 支持 | — |
| 序列帧 | 支持（本轮 K01 转发 tile 参数） | — |
| 软粒子 | 支持；每帧 1 次深度拷贝，med / low 0 次（本轮 P0-2） | — |
| 扭曲、冲击波 | 不支持（`post.js` 直接抛错） | `post.js` 的 `shockwave`：场景 pass 的 MRT 加一路 `distortion`（rg = 屏幕偏移），特效材质经 `mrtNode` 写入，合成时偏移采样 `output`；只在接法 c 有，接法 a / b 要在文档里写明没有扭曲 |
| 贴花 | 只支持平面（M15） | 不平整表面用屏幕空间深度贴花：本轮的共用深度贴图已经在每帧更新，可以从它重建世界坐标；或 three addons 的 `DecalGeometry` 按目标网格投射（建网格有开销，要进池） |
| 动态光源 | 支持（光池 2 盏） | 抢灯问题见 §5 |
| 按移动距离发射 | 不支持（quarks 的 `emissionOverDistance` 不在线段上插值，照样成串） | Director 层做：配方每固定步算移动距离 d，按 `ceil(d / spacing)` 在上一步与这一步的位置之间插值调用 `ps.spawn(1, emissionState, matrix)`（在实例流里），不依赖 quarks 的按距离发射 |
| 子发射器 | 只能按 id 连环 spawn | 定义里声明 `children: { scorch: 'scorch', embers: 'embers' }`，spawn 参数可覆盖；`register` / `warmup` 时校验都已注册（顺带解决 §5 的「没注册时固定步里抛错」） |
| 跟随移动目标 | 支持（本轮实现 `follow`；`setTransform` 也可用） | — |
| 世界 / 本地空间 | 只有世界空间（K01 写死 `worldSpace: true`） | K01 放开 `worldSpace`；本地空间系统跟随时要让粒子随目标走（护盾、光环），基类的整组平移已能带动发射器，本地空间粒子会一起走 |
| 透明排序 | `renderOrder` 固定分层，跨实例不能按深度排 | quarks 按材质合批，跨实例排序要么拆批（每帧按到相机距离写 `renderOrder`，draw call 变多），要么接受固定分层；建议只给少数大块半透明体（烟柱、护盾）开 `sortByDepth` 选项 |
| 选择性 bloom | 支持，要求 pass 带 MRT（接法 c） | 接法 b 的游戏如果想要选择性 bloom，就把 `vfxMrtNode` 的 `emissive` 附件加进自己的 pass，再调 `usePipeline({ mrt: true })` |
| 按距离或屏占比降细节 | 不支持（网格还关了视锥裁剪） | `def.lod`：Director 每步算实例到相机的距离与屏占比，像档位乘子一样乘到发射率上，超出 `maxDistance` 提前 `stop`；配方给 `bounds` 后恢复视锥裁剪（现在关掉是因为网格边界随缩放动画变化） |

## 5 未决与留给下一步

- warmup 之后首播卡顿：原记录的「疑似 CPU 侧节点构建或 quarks 批缓冲扩容」是猜错了。审查实测的根因：warmup 的 JS 部分 78 ms 就返回，GPU 还在编译管线 610–710 ms，首播那一帧卡 567–700 ms；加 `await device.queue.onSubmittedWorkDone()` 后最长帧 16.9 ms。已修（§2 warmup 行，§3.2 有前后数字）。
- 美术（对照 _ref_/fx 返工）：蓄力的收拢颗粒只是散点，缺旋入轨迹和预兆形状；拖尾仍是一串等距小烟团、火球没有向后拖的火舌；爆心仍偏圆；烟团贴图缺体积感（暗场发白像棉花、正午偏薄）；整体在中景下仍偏小。
- 审查 P2，原样留给下一步：
  - 配方把 scorch / embers 的 id 写死，没注册时在固定步里抛错、那一步只做了一半（建议见 §4.3「子发射器」）。
  - 调速器吃的是 `tick` 传入的模拟 dt，2 倍速时被误降档（应该喂墙钟帧耗时）。
  - `maxDt` 0.05 让 10 fps 的游戏里特效只走半速（夹 dt 是防螺旋，但低帧率游戏要能调大或改成按欠账补步）。
  - 光池抢灯后，原主 `releaseLight` 会关掉新主的灯（`director.js` 的 `light` / `releaseLight`）：要给灯位加代号，原主释放时代号不符就不动。
  - `kernel.active()` 生成器每步分配 5 次（改成直接遍历活动槽数组）。
  - K01 把 `worldSpace` 写死；`renderOrder` 只能逐系统给定。
- overdraw 诊断模式（`?meter=overdraw`）未做，预算 JSON 的 `overdraw_layers` 留空。
- `stats().overflow` 统计的是「到达粒子上限的步数」，纯爆发预设打满上限时也会计数。
- 页面加了空 favicon（`data:,`），否则首次加载有一条 favicon 404 的 console error（Playwright 能收到，claude-in-chrome 的读取没显示）。
- 第 2 轮复核（2026-12-09）留下的问题，留给下一步：
  - P1，下一步先修：游戏在同一帧里再渲染一个视图（反射、小地图渲到贴图）时，共用深度贴图每帧被销毁重建 2 次，两种后端都这样；WebGPU 开抗锯齿时还报验证错误。§3.2 写的「每帧拷 1 次」在这种情况下不成立。建议只给主视图拷贝深度（`director.js` 里共用深度贴图的创建处与 `beforeRender`）。
  - 运行中先用接法 a、再切到接法 b，特效 bloom 减半（暖色像素 1075 → 500）。深度、模拟、材质重编译都已排除，原因未查清。
  - `follow` 的目标被 `removeFromParent()` 之后，特效跳到约 4 m 外。
  - C02 投射物只给 `follow`、不给 `from` 时，`start` 抛 TypeError。
  - 预热门禁是在 GPU 缓存已热的浏览器里测的，真冷启动退步时可能抓不到。
  - §6 示例用的 `THREE.Clock` 有弃用警告。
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
for ( const def of [ projectileDef( { id: 'fireball' } ), impactDef(), scorchDef(), embersDef() ] ) fx.register( def );
fx.on( 'hit', ( e ) => game.applyHit( e.point, e.power, e.shake, e.hitStop ) ); // 伤害、音效、震屏挂事件
// 放招：fx.spawn( 'fireball', { from: hand.position, to: enemy.position, follow: hand, floorY: groundY, scale: 1.5 } );
```

接法 a：游戏直接 `renderer.render`，没有后处理（特效完整可见，没有选择性 bloom）：

```js
const render = () => { fx.beforeRender(); renderer.render( scene, camera ); };
await fx.warmup( render ); fx.reset( 1 );
renderer.setAnimationLoop( () => { fx.tick( clock.getDelta() ); render(); } );
```

接法 b：游戏自己的后处理链（不认识本引擎的 MRT，照样不挂）：

```js
const sp = pass( scene, camera ), pipe = new RenderPipeline( renderer );
pipe.outputNode = sp.getTextureNode( 'output' ).add( bloom( sp.getTextureNode( 'output' ), 0.4, 0.2, 0.9 ) );
const render = () => { fx.beforeRender(); pipe.render(); };
await fx.warmup( render ); fx.reset( 1 );
renderer.setAnimationLoop( () => { fx.tick( clock.getDelta() ); render(); } );
```

接法 c：用本引擎 `post.js` 的管线（选择性 bloom + vfxMask 读数）：

```js
import { buildPipeline } from './threejs/post.js';
const pipe = buildPipeline( renderer, scene, camera, { bloom: { threshold: 0.7 }, vfxMask: true } );
fx.usePipeline( pipe ); // 在 warmup 之前：特效材质挂 MRT
const render = () => { fx.beforeRender(); pipe.render(); };
await fx.warmup( render ); fx.reset( 1 );
renderer.setAnimationLoop( () => { fx.tick( clock.getDelta() ); render(); } );
```

注意：接法 c 打开 MRT 后就不要再把同一场景直接 `renderer.render` 到画布（会报 WGSL empty struct / `GL_INVALID_OPERATION`）；重建管线（换档、改分辨率）后再调一次 `usePipeline(pipe)`。三种接法都在 `tests/browser/engine_check.py` 里两种后端验过（§3.2）。
