# WebGL 生态对照（给还在用 WebGLRenderer 的项目）

本技能主线是 `WebGPURenderer` + TSL（three r187，自动回退 WebGL2）。下面这些 WebGL 生态的成熟写法不进 `examples/threejs/`，只在这里对照，方便迁移或沿用。
出处（纯文本）：仓库 `source-notes/adr-001-threejs-baseline.md` §3、§4，`source-notes/research/digests/G4-shader-post-trail.md` §1.3–§1.10、§2.2、§2.3，`source-notes/research/digests/G2-spells-slash.md` §3.2。

## 1 为什么不进主线

- `ShaderMaterial` / `RawShaderMaterial` 子类：r187 的 `NodeLibrary.fromMaterial()` 只认登记过节点版的标准材质（Basic / Standard / Physical / Phong / Toon / Lambert / Sprite / Points / LineBasic 等），别的返回 `null`，WebGPURenderer 渲染不了。WebGL2 回退后端也一样，因为它走的仍是节点系统。
- `onBeforeCompile`：改的是 GLSL 字符串，节点系统不经过它。
- `EffectComposer` 与 pmndrs/postprocessing：依赖 `WebGLRenderTarget` 与 `WebGLRenderer`。维护者表示要等 WebGPURenderer 正式取代后才迁移；v7 预发布版 peer `three >= 0.179.0 < 0.184.0`，也不覆盖 r187。
- 结论：这三样在主线里一律不用。项目要上 WebGPURenderer，就按下表把写法换成节点材质与 `RenderPipeline`。

## 2 主线 ↔ WebGL 对照

| 需要 | 主线（本技能） | WebGL 写法 | 协议 / 版本 |
|---|---|---|---|
| 选择性 bloom | MRT `emissive` + `bloom()`，`post.js` 的 `bloom` | pmndrs `SelectiveBloomEffect`（多一次深度 pass）；three `UnrealBloomPass` | Zlib，`postprocessing@6.39.6`，peer `three < 0.188.0` |
| 屏幕冲击波 | `post.js` 的 `screenWave`（算法移植自 pmndrs） | pmndrs `ShockWaveEffect`（speed 2、maxRadius 1、waveSize 0.2、amplitude 0.05） | Zlib |
| 色差 | `post.js` 的 `ca` | pmndrs `ChromaticAberrationEffect` | Zlib |
| 像素化 | `pixelationPass`（X01，真降分辨率） | three `RenderPixelatedPass`；pmndrs `PixelationEffect` 只量化 UV、仍全分辨率渲染，两者不是一回事 | MIT / Zlib |
| 描边 | 反向外壳 M06、`outline()` 节点 | pmndrs `OutlineEffect`；drei `Outlines`；gkjohnson `PixelOutlinePass` | Zlib / MIT |
| 刀光粗线 | `BladeRibbon`（T1）、`Line2NodeMaterial`（T2） | `THREE.MeshLine`（`MeshLineMaterial extends ShaderMaterial`）；drei `<Trail>` | MIT，`three.meshline@2.0.0` |
| 运动拖尾 | quarks trail（T3） | TrailRendererJS（**无协议**，只借思路） | — |
| 溶解、受击闪色 | 节点材质的 `maskNode`、`emissiveNode` | THREE-CustomShaderMaterial（CSM，`onBeforeCompile` 路线） | MIT，v6.4.0 |
| 水墨 / 油画 | 自写 TSL（很重） | react-postprocessing `KuwaharaEffect`（radius 4、8 扇区） | MIT |
| 粒子 | `three.quarks/webgpu` 的批渲染 | three.quarks 的 WebGL `BatchedRenderer` | MIT，`three.quarks@0.18.0` |
| 元素法术 | 本仓配方（C12、C13、M12、M15 改写自它） | ultra-elements（WebGL2 GLSL `RawShaderMaterial`） | MIT |
| 解析式粒子 | K03 思路，TSL 重写 | wawa-vfx（`InstancedMesh` + `ShaderMaterial`） | MIT |

## 3 版本与差异

- pmndrs/postprocessing 6.39.6 的 peer 上限 `three < 0.188.0`：升级 three 前先查。主线不依赖它，不受这条约束。
- three.quarks 在 WebGPURenderer 里于线性帧缓冲混合，半透明叠加会比 WebGL 略亮；要和 WebGL 一致的混合可用 `QuarksCompositor`（多两个全屏 pass）。本仓冒烟实测 quarks 粒子场景两种后端逐像素相同，没有启用。
- gkjohnson sandbox 依赖 three 0.116–0.130，只看算法；realism-effects 依赖 `three ^0.151.3`；react-postprocessing v3.2.2 依赖 `three >=0.156.0`。
- drei `Outlines` 的 `screenspace` 选项疑似命名与实现相反（false 分支才是裁剪空间恒定像素宽）；移植时以 shader 实际行为为准。

## 4 迁移顺序（WebGLRenderer → WebGPURenderer）

1. 换渲染器：`new WebGPURenderer()`，渲染前 `await renderer.init()`；拿不到 WebGPU 适配器时 three 自动退到 WebGL2。运行时用 `renderer.backend.isWebGPUBackend` 判断。
2. 换材质：`ShaderMaterial` 改写成 `MeshBasicNodeMaterial` 等节点材质，GLSL 片段改成 `colorNode / opacityNode / emissiveNode / maskNode / positionNode`。数值和算法可以照搬（MIT / Zlib 仓）。
3. 换后处理：`EffectComposer` 链改成 `RenderPipeline` + `three/addons/tsl/display/` 节点，或直接用本技能的 `buildPipeline`。
4. 换粒子入口：`three.quarks` 改 `three.quarks/webgpu`；importmap 里 `three` 与 `three/webgpu` 都指向 `three.webgpu.js`（冒烟实测基础包与 webgpu 入口都能加载，不需要 shim）。
5. compute：WebGL2 回退后端能跑 `instancedArray + compute + toAttribute`；compute 写普通 `StorageBufferAttribute` 当顶点（T4）不行；atomic 静默失败，按后端预先关。

## 5 只能 WebGL 的情形

可玩广告、低端机、必须 WebGL1：不走主线，参考 sparcoon-editor（`three@^0.157`，自带 WebGL1 / WebGL2 两档、降档 100% / 60% / 30%）或 quarks 的 WebGL `BatchedRenderer`。预算按 game-vfx-budget 的 L 档。
