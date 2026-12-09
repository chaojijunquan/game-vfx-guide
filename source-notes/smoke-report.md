# P2 冒烟测试报告（S1–S13）

- 日期：2026-12-08（VFX-P2a）
- 依据：[`skill-content-plan.md`](skill-content-plan.md) §4 的清单与判据；[`adr-001-threejs-baseline.md`](adr-001-threejs-baseline.md) 的遗留项
- 被测库：`demo/vendor/` 里的 three 0.187.0（r187）、three.quarks 0.18.0、quarks.core 0.18.0（来源与 sha 见 [`../demo/vendor/README.md`](../demo/vendor/README.md)；唯一补丁见 [`../demo/vendor/PATCHES.md`](../demo/vendor/PATCHES.md)）
- 冒烟页：[`smoke/`](smoke/)，每项一个页面，结构化结果写在页面的 `<pre id="result">`，同时打一行 `console.log('[SMOKE Sxx] ' + JSON)`

## 环境

| 项 | 值 |
|---|---|
| 浏览器 | Google Chrome 158.0.8127.108（Windows），由 claude-in-chrome 扩展在新开的标签页里操作 |
| WebGPU | `navigator.gpu` 存在；adapter `vendor: nvidia`、`architecture: blackwell`、`isFallbackAdapter: false`，有 `timestamp-query`；`device` / `description` 字段为空（浏览器隐私限制） |
| WebGL2 | `ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| 服务 | `python -m http.server 8765 --bind 127.0.0.1 --directory game-vfx-guide`（只读静态服务，跑完已结束） |
| 后端判定 | 默认打开 = WebGPU 后端（`renderer.backend.isWebGPUBackend`）；`?forceWebGL=1` = WebGL2 后端（`isWebGLBackend`） |

复现：在仓库父目录起上面的静态服务，打开 `http://127.0.0.1:8765/source-notes/smoke/sNN-*.html`，各加或不加 `?forceWebGL=1`。改过 `smoke-common.js` 后要强制刷新（Ctrl+Shift+R），否则浏览器会用缓存里的旧模块。

## 结果总表

「通过」= 页面按 §4 判据自动判定 `pass: true`，且控制台 0 个非预期 error（`read_console_messages` 过滤 `error|Error|WebGPU` 为空）。

| ID | 项目 | WebGPU | WebGL2 | 关键证据（`#result` 摘录） | 结论 | 退路 |
|---|---|---|---|---|---|---|
| S1 | three.quarks/webgpu 两种后端都能跑 | 通过 | 通过 | `batches: 2`（`WebGPUSpriteBatch`、`WebGPUTrailBatch`）；`particleNum {billboard:108, trail:12}`；读回非空像素 1713 / 36864；`errors: []` | quarks 0.18 在 r187 两种后端都能跑 | 未启用 |
| S2 | 回退画面一致（S1 场景、种子 7、t = 1.2 s） | 通过 | 通过（对照） | 两边 CPU 状态相同 `stateHash 256.438789`、123 粒子；按行序对齐后 `meanAbsDiff 0, maxAbsDiff 0, changedPixels 0`，高亮屏占比差 0 个百分点；未对齐时 `meanAbsDiff 4.80`（两种后端读回行序相反，见 S7）；WebGL2 对 WebGL2 对照差值 0 | 两种后端逐像素相同（线性 RGBA8 离屏目标、加法混合粒子） | 未启用（不需要 `QuarksCompositor`） |
| S3 | WebGL2 回退后端能否跑 TSL compute | 三项都通过 | ① 通过；② 未通过；③ 不支持（预期） | ① 1024/1024 个粒子位置变化，`maxDy 0.8997`，前后两帧 3786 像素不同；② WebGPU 读回 `[-1.5,-1,0,_, 1.5,-1,0,_, 0,1.2,0,_]` 画出 2204 像素，WebGL2 读回三个顶点都是 `(-1.5,-1,0)`，画面空；③ WebGPU `atomicAdd` 得 256/256，WebGL2 **不抛异常**、值为 0，只有一条 `console.error: THREE.WebGLProgram: Shader Error ... VALIDATE_STATUS false` | 回退后端能跑 `instancedArray + compute + toAttribute`；T4 写法（compute 写普通 `StorageBufferAttribute` 再当顶点）不行；atomic 不行且是静默失败 | ② 启用「T4 只在 WebGPU 档」；③ 启用「WebGL2 关闭 atomic 类」 |
| S4 | importmap 下 three.quarks 基础包能否加载 | 通过 | 通过 | `three.quarks` 123 个导出、`three.quarks/webgpu` 147 个，缺失 0；webgpu 入口的 `BatchedRenderer === WebGPUBatchedRenderer`；静态核对 `three.quarks.esm.js` 从 `three` 具名导入的 52 个名字在 `three.webgpu.js` 里全有 | `"three"` 指向 `three.webgpu.js` 没问题 | 未启用（不需要 shim / esbuild） |
| S5 | r187 软粒子只按透视相机算，补丁后正交可用 | 通过 | 通过（附注） | 原版正交 10 块平面不透明度全部 0；补丁版正交读数与透视逐值相同 `[0.0039, 0.0431, 0.1255, 0.2431, 0.498, 0.7529, 0.8745, 0.9529, 1, 1]`，淡出宽度 0.7825 / 0.7825（比 1.000，解析期望 0.7813）；透视下补丁版与原版 `changedPixels 0` | 补丁生效，见 PATCHES P-001 | 未启用（补丁生效，正交场景可以开软粒子） |
| S6 | rollshade 与 r187 的版本范围 | 未测 | 未测 | `npm view rollshade@0.6.0 peerDependencies` → `three ">=0.186.0 <0.187.0"`、`react ">=19"`、`@react-three/fiber ">=9"` | **未实测**：peer 范围不含 r187，还要 React + R3F；按任务书不安装、不运行 | catalog 注明「peer 不含 r187，需实测」 |
| S7 | `readRenderTargetPixelsAsync` 签名与可用性 | 通过 | 通过 | 签名 `( renderTarget, x, y, width, height, textureIndex = 0, faceIndex = 0 )` → `Promise<Uint8Array>`（RGBA8 目标）；长度 = w×h×4（宽 100 的子区域也不带行填充）；**行序：WebGPU 第 0 行在顶部，WebGL2 第 0 行在底部**；10 次读回耗时 WebGPU 0.4–2.7 ms、WebGL2 9–23 ms；退路「2D canvas `drawImage` 拷贝」两种后端都可用 | 实验室读数可以用它 | 未启用 |
| S8 | quarks `maxParticle` 是否死参数；离开场景是否自毁 | 已查清 | 已查清 | 传 `maxParticle: 10`，1 s 后 `particleNum 501`，实例上没有这个字段；发射器移出场景一帧：触发 `destroy`、从批里注销，移回场景后不再更新（粒子数停在 84），重新 `batch.addSystem` 才恢复；只设 `emitter.visible = false` 一帧：不触发 `destroy`、继续更新 | `maxParticle` 是死参数；「移出场景」= 自毁 | 不适用（结论写进 director-design） |
| S9 | `renderer.info` 字段名；GPU 时间戳 | 通过 | 通过 | 字段：`info.render.{calls, frameCalls, drawCalls, triangles, points, lines, timestamp}`、`info.compute.{calls, frameCalls, timestamp}`、`info.memory.{…}`、`info.frame`、`info.autoReset`；20 个网格 + 2 个 quarks 批一次 `render()` 记 `drawCalls 24`；手动连调 `render()` 时同一 `info.frame` 内累加（24 → 48 → 72）；`trackTimestamp: true` 后 `resolveTimestampsAsync('compute')` WebGPU 0.066 ms、WebGL2 2.0 ms，`'render'` WebGPU 首次读到 0、WebGL2 22.2 ms（首帧含编译） | 字段名已核实；时间戳两种后端都可用 | 未启用 |
| S10 | 溶解时阴影同步镂空 | 通过 | 通过 | 不溶解阴影暗像素 2520；`opacityNode + alphaTest`：本体 0.476、阴影 **1.0（不跟）**；`colorNode.a + alphaTest`：0.476 / 0.476；`maskNode`：0.476 / 0.476；只设 `maskShadowNode`：本体 1.0、阴影 0.476 | 溶解要写在 `maskNode`（或 alpha 放进 `colorNode`），阴影才同步镂空；`opacityNode` 不进阴影 | 未启用 |
| S11 | tslfx 在 r187 上能否运行 | 通过 | 通过 | impact：`Loop(uniform)` 次数 5 → 3 画面变 362 像素，4 实例版画出 554 像素，两种后端一致；`vertexIndex.mod(3)` 与 tslfx 的绕路写法逐像素相同；shape：fade = 0 时 WebGPU 7312 像素（实心圆）、WebGL2 1404 像素（环），fade = 0.01 时两边都是 1452（解析期望约 1430） | 能跑；shape 在 fade = 0 时用了 `smoothstep(e, e, x)`（两端相等，未定义行为），两种后端结果不同 | 未启用；移植时给 fade 加下限 |
| S12 | MRT 按材质写不同值；quarks 批能否接 MRT | 通过 | 通过 | 方块 A（`mrtNode` 写 1）460/460 像素 `vfxMask≈255`；方块 B（不写）460/460 像素为 0；`objId` 两块分别 64 / 127（写入 0.25 / 0.5）；quarks 批材质建好后再挂 `mrtNode`：亮粒子像素 1650 个里 1432 个 `vfxMask > 200`、0 个为 0 | 按材质写 MRT 可行，quarks 批也接得上 | 未启用 |
| S13 | `retroPass`（S9）可用性 | 通过（附注） | 通过（附注） | `retroPass + MRT emissive + bloom + bayerDither + posterize` 两种后端都能跑、0 error；`posterize` 是 `three/tsl` 导出名，`bayerDither` 在 `examples/jsm/tsl/math/Bayer.js`；`emissiveNode`（节点材质）和 `emissive`（经典材质）都保留（红像素 1936 / 1936）；顶点吸附：经典 `MeshBasicMaterial` 被吸附（40 像素差异），`MeshBasicNodeMaterial` **没被吸附**（0），quarks billboard 批与 `Line2` **被画坏**（12 个粒子缩成一个方块、线变成整块矩形）；MRT 纹理类型 `output: HalfFloat`、`emissive: UnsignedByte`，写入 2.6 的 emissive 存成 1.004 | 管线能开，但 VFX 层不能直接放进 retroPass | 部分启用：quarks / Line2 不进 retroPass；S9 下 emissive 按 ≤1 设计 |

## 逐项细节

### S1 / S2：quarks 两种后端与画面一致

- 场景：`source-notes/smoke/quarks-scene.js`，1 个 billboard（锥形发射、120/s、程序生成的径向贴图、加法混合）+ 1 个 trail（12/s、长度 20），`Math.random` 在构造和每步 `batch.update` 期间替换成 mulberry32(7)。
- S2 在同一页里建两个渲染器，各自建场景各自读回；两边的 CPU 模拟逐位相同（`stateHash` 一致），像素差只可能来自后端。对齐行序后差值为 0，说明在这个场景下 WebGL2 回退与 WebGPU 的光栅化、混合、量化完全一致。
- quarks README 说的「WebGPURenderer 在线性帧缓冲里混合，比 WebGL 略亮」比的是 WebGPURenderer 与旧的 `WebGLRenderer`，不是 WebGPURenderer 的两个后端之间；本项没有用到 `QuarksCompositor`。
- 没比的：画布输出路径（sRGB 转换 + 色调映射），以及软粒子、bloom 等后处理。D1 做好后应再按原判据（`?fx=D1&t=1.2&seed=7`）补一次。

### S3：回退后端上的 compute

- ① 与官方 `webgpu_compute_particles` 同一写法；WebGL2 上走 transform feedback，结果与 WebGPU 一致。注意 `renderer.getArrayBufferAsync()` 读回 `vec3` 存储缓冲时，WebGPU 每项占 4 个 float（`storageFloats 4096`），WebGL2 占 3 个（3072），读回代码要按 `length / count` 算步长。
- ② 照 r187 `webgpu_compute_geometry` 的 `attribute('storagePosition')` 写法。WebGL2 上 compute 写普通 `StorageBufferAttribute` 时，每个元素都被写成第 0 个元素的值（换成线性映射、去掉 `select` 也一样）；写 `StorageInstancedBufferAttribute` 时读回正确，但它当顶点属性会按实例步进，画不出三角形（WebGPU 上同样画不出，属预期）。
- ③ WebGL2 不支持 atomic，而且失败方式是着色器编译报错进控制台、`computeAsync` 照常返回，`try/catch` 抓不到。实验室必须按 `renderer.backend.isWebGPUBackend` 预先关掉，不能靠捕获异常。
- 没测：回退后端上 compute 的性能（transform feedback 的开销）。

### S5：软粒子补丁

- 页面：黑墙在 z = 0，10 块白色软粒子平面贴在墙前（间隙 0.05–1.3），线性离屏目标读回值 = 不透明度。
- 补丁前（r187 原版）正交相机下全部不可见，证实了 G4 的源码判断；补丁后与透视逐值一致，见上表。
- **附注（三方库问题，与补丁无关）**：WebGL2 后端上，每次渲染里第一个读 `viewportDepthTexture` 的物体读到的不是本次渲染的深度（原版和补丁版都会；WebGPU 没有这个现象）。排查过程：连渲两帧不变（排除「首帧」）、换渲染顺序后受影响的配置跟着变、加一块不读深度的透明物体无效、加一块同样读深度的不可见「替死」软粒子后 10 块被测平面全部正确。页面默认带这块替死软粒子，`&sacrificial=0` 复现，`&order=ortho-first` 换顺序。

### S8：quarks 两个坑

- `maxParticle`：quarks 构造函数不读这个字段，封顶只能由 VFXDirector 做（限发射率、限 burst、限并发实例）。
- 自毁：`ParticleSystem.update` 发现祖先不是 `Scene` 就 `dispose()`（同时从批里注销）。对象池回收实例时**不能把发射器移出场景**；要么留在场景里 `visible = false` 加 `pause()`，要么取出时重新 `batch.addSystem()`。

### S9：读数字段

- draw call 用 `renderer.info.render.drawCalls`（不是 `calls`）。它在每个动画帧开头清零（`autoReset`）；不用 `setAnimationLoop` 而是手动连调 `render()` 时会累加，HUD 要在动画循环里每帧读一次，或自己 `info.reset()`。
- 一次 `render()` 的 `drawCalls` 比场景物体多（本例 20 + 2 → 24），包含渲染器自己的输出转换等。
- GPU 时间：构造时 `trackTimestamp: true`，之后 `await renderer.resolveTimestampsAsync('render' | 'compute')`，返回毫秒并写进 `info.render.timestamp` / `info.compute.timestamp`。WebGPU 的 render 时间戳在渲染后立刻读是 0，要在动画循环里隔帧读（本项没测隔帧读法）。

### S11：tslfx

- 移植文件 `smoke/lib/tslfx-port.js`：tslfx（MIT，commit `f8d6785`）的 impact、shape 及其工具函数，去掉类型后原样移植，文件头附 MIT 全文。
- `shape` 默认 `innerFade = outerFade = 0`，这时 `smoothstep(0 - innerFade, 0, dist)` 两个边界相等。WGSL / GLSL 都没定义这种情况，两种后端给出不同画面（WebGPU 是实心圆）。写 M13 时给 fade 设一个很小的下限（例如 1e-4）。
- r187 上 `vertexIndex.mod(3)` 已经可用，tslfx `grass.ts` 里的绕路写法不再需要。

### S12：MRT 遮罩

- 场景 pass `setMRT( mrt( { output, vfxMask: float(0), objId: float(0) } ) )`，特效材质 `material.mrtNode = mrt( { vfxMask: float(1) } )`，r187 会把材质的 MRT 合并进 pass 的 MRT（`NodeMaterial.js` 约第 564 行）。
- MRT 附件跟着材质的混合模式走：quarks 批是加法混合，`vfxMask` 实际存的是 α 的累加，粒子边缘小于 1。读数判「特效像素」要用 `> 0`（或一个小阈值），不要用 `== 1`。
- 给 quarks 批挂 `mrtNode` 是在批建好之后直接改材质；quarks 的 `setProfile` / `rebuildBatches` 会重建材质，挂上的 `mrtNode` 会丢（本项没测重建后的情况），实验室要在 `setTier` 之后重新挂，或按施工设计书的建议覆写 `createBatch`。

### S13：retroPass

- 换材质的逻辑（`RetroPassNode.js` 约第 84–111、198–202 行）：先建 `MeshBasicNodeMaterial` / `MeshPhongNodeMaterial` 并把 `vertexNode` 设成吸附函数，再把原材质上所有「替换材质也有的属性」逐个拷过去。节点材质自带 `vertexNode = null`，这一拷就把吸附函数冲掉了，所以节点材质不吸附；经典材质没有这个属性，吸附保留。
- quarks 批和 `Line2` 的顶点逻辑在它们自己的节点材质里，被换成 Basic / Phong 后整个画坏，不只是「不被吸附」。
- MRT 的 `emissive` 附件是 8 位，HDR 发光被截到 1，bloom 只能拿到 ≤1 的发光。
- 截图：页面下方的缩略图依次是各对象的 retro / 普通渲染（低分辨率原尺寸放大）。

## 对 P2 实验室设计的影响

1. **回退后端**：本机默认拿到 WebGPU；`forceWebGL` 回退可用，quarks 粒子在两种后端逐像素一致（S1、S2）。GIF 固定用 `forceWebGL` 录制的方案成立。
2. **compute**：回退后端能跑 `instancedArray + compute + toAttribute`（S3 ①），所以 K04–K06 里**不用 atomic、不用 T4 写法**的可以在 WebGL2 上开；T4 只在 WebGPU 档；atomic 类（流体、计数）只在 WebGPU 档，而且必须按 `isWebGPUBackend` 预先关闭，因为 WebGL2 上是静默失败（S3 ③）。回退后端的 compute 性能还没测，默认仍按 M 档上限。
3. **`renderer.info`**：draw call 字段是 `info.render.drawCalls`，HUD 在 `setAnimationLoop` 里每帧读；GPU 时间用 `trackTimestamp` + `resolveTimestampsAsync`，两种后端都可用（S9）。
4. **读回**：`readRenderTargetPixelsAsync( rt, x, y, w, h, textureIndex, faceIndex )` 返回 `Uint8Array`；**两种后端行序相反**，读数模块要统一翻成「第 0 行 = 顶部」（冒烟页 `smoke-common.js` 的 `rowOrder()` / `readTopDown()` 可直接参考）。WebGL2 一次读回 9–23 ms，15 Hz 采样可以接受，`?meter=full` 每帧读会明显拖慢回退后端（S7）。
5. **quarks**：`maxParticle` 是死参数，封顶由 Director 做；对象池不能把发射器移出场景（会自毁），用 `visible = false` + `pause()`，或取出时重新 `addSystem`（S8）。
6. **VFX 覆盖率遮罩**：MRT `vfxMask` 方案可行，quarks 批也能接；判定用 `> 0`；`setTier` 重建批之后要重新挂 `mrtNode`（S12）。
7. **软粒子**：正交相机补丁生效，G2 / G3 / G8 正交镜头的示范可以开软粒子（S5）。WebGL2 后端上每帧第一个软粒子可能读错深度，实验室在软粒子批之前固定放一个不可见的「替死」软粒子，或接受回退后端偶发的单块错误。
8. **溶解（D3）**：溶解写在 `maskNode`（推荐）或把 alpha 放进 `colorNode`，阴影才会同步镂空；`opacityNode + alphaTest` 只镂空本体（S10）。
9. **tslfx（M11 / M13）**：impact、shape 在 r187 两种后端都能跑，可以照接口写；shape 类配方给 fade 设下限，避免 `smoothstep` 两端相等（S11）。
10. **`retro=1`（S9 风格）**：可以开放，但要改实现：quarks 批、`Line2` 和自写节点材质的特效放在 retroPass 之外单独渲染再叠加；需要吸附的场景物体用经典材质，或给 RetroPassNode 打补丁让它不拷空的 `vertexNode`（未做）；S9 下 emissive 按 ≤1 设计，bloom 阈值相应调低（S13）。
11. **rollshade**：catalog 注明 peer 范围 `>=0.186.0 <0.187.0`、另需 React 与 R3F，r187 未实测（S6）。

## ADR 路径更正

- `SoftParticles.js` 在 r187 包里的路径是 `examples/jsm/tsl/utils/SoftParticles.js`（不在 `tsl/display/`）。
- P18 的 `bayerDither` 在 `examples/jsm/tsl/math/Bayer.js`；`posterize` 是 `three/tsl` 的导出。
- ADR §6 列出的 `build/three.webgpu.js`、`build/three.tsl.js`、`build/three.core.js`、`examples/jsm/tsl/display/*`、`examples/jsm/lines/webgpu/*`、three.quarks 的两个 ESM 文件、quarks.core 的 ESM 文件，在包里都存在，路径正确。

## 遗留

- S2 只比了 quarks 粒子场景；D1 做好后按原判据补测（含画布输出路径与 bloom）。
- 回退后端上 compute 的性能、WebGPU render 时间戳的隔帧读法、quarks `rebuildBatches` 后 `mrtNode` 是否丢失，都没测。
- WebGL2 后端「每帧第一个读深度拷贝的物体读错深度」只做了现象级排查，没定位到 three 源码；值得在升级 three 后复查，必要时给上游提 issue（需「通天大仙」决定）。
- RetroPassNode 拷属性冲掉 `vertexNode` 的问题：补丁或绕开的方案留给 P2 实验室实现时定。
- P4 的无头 Chromium / GIF 录制一致性（ADR §5）不在本步范围。
