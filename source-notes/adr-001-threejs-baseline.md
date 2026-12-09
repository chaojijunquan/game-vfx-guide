# ADR-001：three.js 技术基线（版本 · 渲染后端 · 候选库兼容性 · 实验室加载方式）

- 状态：已采纳（P0 spike，2026-12-08；同日按「通天大仙」拍板把渲染主线从 WebGL2 改为 WebGPU + TSL）
- 范围：`demo/vfx-lab.html`、`code/threejs/`、`skills/game-vfx-add/examples/threejs/`
- 取证方式：只读查询（`npm view`、`gh api`、unpkg 读源码），没有登录、fork、star，也没有下载库文件进仓库
- 2026-12-08 冒烟实测回写：P2 已把三个库 vendoring 进 `demo/vendor/`（清单与 sha 见 [`../demo/vendor/README.md`](../demo/vendor/README.md)），并在 Chrome 158 上跑完 S1–S13，结论回写到下文标「2026-12-08 冒烟实测」的句子，证据见 [`smoke-report.md`](smoke-report.md)
- 源码引用一律钉在 three.js 的 `r187` 标签（commit `456a78fd22f4ce11d929fd62c8579b83be06008a`，`gh api repos/mrdoob/three.js/git/ref/tags/r187` 查得），行号按该标签的文件

## 决定摘要

| 问题 | 决定 |
|---|---|
| three.js 版本 | 钉死 **`three@0.187.0`**（r187） |
| 渲染后端 | **`WebGPURenderer` + TSL 为主线；浏览器不支持 WebGPU 时自动退回 WebGL2 后端**（`WebGLBackend`，源码已确证，见第 2 节） |
| 粒子 | `three.quarks@0.18.0` 的 `three.quarks/webgpu` 入口（MIT，官方支持 WebGPURenderer 及其 WebGL2 回退）；超大数量的 GPU 粒子用 TSL compute 自写 |
| 后处理 | three.js 自带 TSL 后处理：`RenderPipeline` + `examples/jsm/tsl/display/` 节点（bloom、色差等）；冲击波用 TSL 自写 |
| 拖尾 / 刀光 | three.quarks/webgpu 的 trail 渲染模式；或用 TSL 自写带状网格（ribbon）；粗线用 three.js 自带 `Line2` + `Line2NodeMaterial` |
| 不进主线 | pmndrs/postprocessing、THREE.MeshLine（只支持 `WebGLRenderer`），放进 references 的「WebGL 生态对照」 |
| 实验室加载 | vendoring 到 `demo/vendor/<库名>/`，每个目录附原 LICENSE，用 importmap 引入，离线可跑；P2 下载 |

## 1. three.js 版本：0.187.0

查询命令与输出（2026-12-08）：

```text
$ npm view three dist-tags
{ latest: '0.187.0' }

$ npm view three version license
version = '0.187.0'
license = 'MIT'

$ npm view three time --json | grep -E '"0\.18[4-7]\.0"'
  "0.184.0": "2026-04-16T16:27:55.636Z",
  "0.185.0": "2026-06-25T09:41:41.326Z",
  "0.186.0": "2026-09-08T19:25:22.027Z",
  "0.187.0": "2026-10-30T08:09:24.504Z"
```

- 0.187.0 是当前 `latest`，发布已超过一个月，没有更新的补丁版。
- 主线不再依赖 pmndrs/postprocessing，所以它的 peer 上限（`three < 0.188.0`）不再约束主线升级，只影响 references 里的 WebGL 对照示例。
- 协议出处：<https://github.com/mrdoob/three.js/blob/dev/LICENSE>（`gh api repos/mrdoob/three.js/license` → `spdx: MIT`，首行 `The MIT License` / `Copyright © 2010-2026 three.js authors`）。

## 2. 渲染后端：WebGPURenderer + TSL，自动退回 WebGL2

### 2.1 自动回退的源码确证（r187）

1. **构造时挂回退函数**：`src/renderers/webgpu/WebGPURenderer.js`
   - 第 41 行，选项文档：`@property {boolean} [forceWebGL=false] - If set to true, the renderer uses a WebGL 2 backend no matter if WebGPU is supported or not.`
   - 第 57–71 行：`forceWebGL` 为真时直接用 `WebGLBackend`；否则用 `WebGPUBackend`，并设置 `parameters.getFallback = () => { warn( 'WebGPURenderer: WebGPU is not available, running under WebGL2 backend.' ); return new WebGLBackend( parameters ); }`
   - 第 2 行：`import WebGLBackend from '../webgl-fallback/WebGLBackend.js';`
   - 链接：<https://github.com/mrdoob/three.js/blob/r187/src/renderers/webgpu/WebGPURenderer.js#L57-L71>
2. **初始化失败时切换后端**：`src/renderers/common/Renderer.js` 的 `async init()`（第 899 行起）
   - 第 911–924 行：`try { await backend.init( this ); } catch ( error ) { if ( this._getFallback !== null ) { ... this.backend = backend = this._getFallback( error ); await backend.init( this ); } }`
   - 链接：<https://github.com/mrdoob/three.js/blob/r187/src/renderers/common/Renderer.js#L899-L930>
3. **什么情况算「WebGPU 不可用」**：`src/renderers/webgpu/WebGPUBackend.js`
   - 第 221 行：`await navigator.gpu.requestAdapter( adapterOptions )`；第 225 行：拿不到 adapter 时 `throw new Error( 'THREE.WebGPUBackend: Unable to create WebGPU adapter.' )`。`navigator.gpu` 不存在时这一行本身也会抛错，两种情况都会落进上面的 `catch`，走回退。
4. **回退后端是 WebGL2**：`src/renderers/webgl-fallback/WebGLBackend.js` 第 227 行 `renderer.domElement.getContext( 'webgl2', contextAttributes )`。
5. **运行时判断当前后端**：`WebGPUBackend.js` 第 92 行 `this.isWebGPUBackend = true`，`WebGLBackend.js` 第 61 行 `this.isWebGLBackend = true`。实验室会在界面上显示 `renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2'`。

约束：渲染前必须 `await renderer.init()`。`Renderer.js` 第 1823 行在未初始化时调用 `.render()` 会抛错 `Use "await renderer.init();" before rendering.`

以上是读源码得出的结论。2026-12-08 冒烟实测（S1、S2）：Chrome 158 默认拿到 WebGPU 后端，`forceWebGL: true` 拿到 WebGL2 后端；S1 的 quarks 粒子场景（固定种子）在两种后端读回逐像素相同。注意两种后端 `readRenderTargetPixelsAsync` 的行序相反（WebGPU 第 0 行在顶部，WebGL2 在底部），比较前要先对齐。

### 2.2 选择理由

- 「通天大仙」拍板以 WebGPU + TSL 为主线：TSL 一份节点代码同时编译到 WGSL（WebGPU）和 GLSL（WebGL2 回退），three.js 官方新特效示例（`webgpu_tsl_vfx_flames`、`webgpu_tsl_vfx_tornado`、`webgpu_tsl_vfx_linkedparticles`、`webgpu_compute_particles*`、`webgpu_particles_soft`）都在这条线上。
- 回退由 three.js 自己处理，主线代码不用写两套。

## 3. 候选库：协议、版本与对 WebGPURenderer 的兼容性

### 3.1 协议与版本（P0 首轮查得，未变）

| 库 | npm 包@版本（发布日期） | 协议 | 协议原文出处与首行 | peer 依赖 |
|---|---|---|---|---|
| three.quarks | `three.quarks@0.18.0`（2026-11-17） | MIT | <https://github.com/Alchemist0823/three.quarks/blob/master/LICENSE>：`MIT License` / `Copyright (c) 2019 Forrest Sun` | `three >=0.182.0` |
| quarks.core（three.quarks 依赖） | `quarks.core@0.18.0` | MIT | 同一仓库（`repository.url` 同为 Alchemist0823/three.quarks） | — |
| pmndrs/postprocessing | `postprocessing@6.39.6`（2026-11-01） | Zlib | <https://github.com/pmndrs/postprocessing/blob/main/LICENSE.md>：`Copyright © 2015 Raoul van Rüschen` / `This software is provided 'as-is', ...` | `three >= 0.168.0 < 0.188.0` |
| THREE.MeshLine | `three.meshline@2.0.0`（2026-10-13） | MIT | <https://github.com/spite/THREE.MeshLine/blob/master/LICENSE>：`MIT License` / `Copyright (c) 2016 Jaume Sanchez` | `three >=0.155.0` |

### 3.2 对 r187 WebGPURenderer 的兼容性

| 库 | 结论 | 出处 | 主线用法 / 替代方案 |
|---|---|---|---|
| three.quarks | **兼容** | `npm view three.quarks@0.18.0 exports` 有 `"./webgpu": { "import": "./dist/three.quarks.webgpu.esm.js" }`；README「WebGPU (three.js WebGPURenderer)」一节原文："It is built on TSL node materials, so it runs on the WebGPU backend **and** on WebGPURenderer's WebGL2 fallback"，功能对照表里 billboard / stretched / mesh / **trail**、软粒子在 WebGPU 版都打勾；`three.quarks.webgpu.esm.js` 的导入是 `three`、`three/webgpu`、`three/tsl`、`three.quarks` | 主线粒子与拖尾用 `three.quarks/webgpu` 的 `BatchedRenderer`。README 提醒：WebGPURenderer 在线性帧缓冲里混合，半透明叠加会比 WebGL 略亮，要 WebGL 一致的混合需用 `QuarksCompositor`（多两个全屏 pass）。2026-12-08 冒烟实测（S1、S4）：r187 两种后端都能跑 billboard 与 trail，importmap 下基础包与 webgpu 入口都能加载 |
| pmndrs/postprocessing | **不兼容** | 6.39.6 README 用法是 `import { WebGLRenderer } from "three"`，`build/index.js` 依赖 `WebGLRenderTarget`；维护者 vanruesc 在 [#700](https://github.com/pmndrs/postprocessing/issues/700)（2025-04-18）回复 "Postprocessing will eventually support WebGPURenderer, but it's not the focus right now"，并在 [#643 评论](https://github.com/pmndrs/postprocessing/issues/643#issuecomment-2251483124) 说要等 WebGPURenderer 正式取代 WebGLRenderer 才迁移。v7 预发布版 `7.0.0-beta.16` 的 peer 是 `three >= 0.179.0 < 0.184.0`，也不覆盖 r187 | 改用 three.js 自带 TSL 后处理（见下） |
| THREE.MeshLine | **不兼容**（读源码结论） | `three.meshline@2.0.0` 的 `src/THREE.MeshLine.js` 第 590 行 `class MeshLineMaterial extends ShaderMaterial`。r187 的 `src/renderers/webgpu/nodes/StandardNodeLibrary.js` 第 74–86 行只给标准材质（Phong / Standard / Physical / Toon / Basic / Lambert / Normal / Matcap / LineBasic / LineDashed / Points / Sprite / Shadow）登记了节点版；`src/renderers/common/nodes/NodeLibrary.js` 第 45–65 行 `fromMaterial()` 遇到没有登记的材质类型返回 `null`。所以 `ShaderMaterial` 子类不能被 WebGPURenderer 渲染。仓库搜索 "WebGPU" 无相关 issue | 拖尾 / 刀光用 three.quarks/webgpu 的 trail，或 TSL 自写 ribbon；粗线用 three.js 自带 `examples/jsm/lines/webgpu/Line2.js` + `src/materials/nodes/Line2NodeMaterial.js` |

### 3.3 主线替代方案（three.js r187 自带，MIT）

- **后处理管线**：`RenderPipeline`（`src/renderers/common/RenderPipeline.js`）。注意：任务书里提到的 `PostProcessing` 类在 r187 仍在，但 `src/renderers/common/PostProcessing.js` 第 5 行写明 `@deprecated since r183. Use RenderPipeline instead. PostProcessing has been renamed to RenderPipeline.`，主线代码一律用 `RenderPipeline`。
- **bloom / 选择性 bloom**：`examples/jsm/tsl/display/BloomNode.js`。第 33–45 行的文档写明：选择性 bloom 用 MRT 输出 `emissive`，只让自发光的物体参与 bloom（`scenePass.setMRT( mrt( { output, emissive } ) )`）。官方示例 `webgpu_postprocessing_bloom_selective.html`、`webgpu_postprocessing_bloom_emissive.html`。
- **色差**：`examples/jsm/tsl/display/ChromaticAberrationNode.js`、`RGBShiftNode.js`；官方示例 `webgpu_postprocessing_ca.html`。
- **冲击波**：r187 的 `examples/jsm/tsl/display/` 目录里（共 49 个文件，`unpkg.com/three@0.187.0/examples/jsm/tsl/display/?meta` 列出）**没有冲击波节点**，用 TSL 自写屏幕空间径向 UV 扭曲。
- **软粒子**：官方示例 `webgpu_particles_soft.html`；three.quarks/webgpu 也自动支持。r187 的 `examples/jsm/tsl/utils/SoftParticles.js` 只按透视相机换算深度，正交相机下整片不可见；vendoring 时已按上游 `depthToViewZ` 的思路打补丁（2026-12-08 冒烟实测 S5，见 [`../demo/vendor/PATCHES.md`](../demo/vendor/PATCHES.md) P-001）。
- **GPU 粒子**：官方示例 `webgpu_compute_particles.html`（以及 `_rain`、`_snow`、`_fluid`）、`webgpu_instance_points.html`。2026-12-08 冒烟实测（S3）：WebGL2 回退后端能跑 `instancedArray + compute + toAttribute`；compute 写普通 `StorageBufferAttribute` 再当顶点（T4）不行；atomic 不支持，而且是着色器报错进控制台、不抛异常，必须按 `renderer.backend.isWebGPUBackend` 预先关闭。回退后端的 compute 性能未测；实验室默认档位的粒子先走 three.quarks/webgpu，compute 粒子只放在高档位。
- 以上示例文件名用 `gh api "repos/mrdoob/three.js/contents/examples?ref=r187"` 查得。

## 4. WebGL 生态对照（只进 references，不进主线代码）

- `WebGLRenderer` 生态的成熟写法仍值得讲：pmndrs/postprocessing（`EffectComposer` + `SelectiveBloomEffect` / `ShockWaveEffect` / `ChromaticAberrationEffect`）、THREE.MeshLine、three.quarks 的 WebGL `BatchedRenderer`、three.js 的 `EffectComposer` / `UnrealBloomPass`。
- 放置位置：`skills/game-vfx-add/references/` 里单独一节「WebGL 生态对照」，逐项给出「TSL 主线写法 ↔ WebGL 写法」对照表，方便还在用 `WebGLRenderer` 的项目迁移或沿用。
- 这些库**不进 `demo/vendor/`、不进 `code/threejs/`、不进 `examples/threejs/`**。references 里引用它们的片段时注明来源仓库与协议（Zlib / MIT）。
- pmndrs/postprocessing 的 peer 上限 `three < 0.188.0` 写进对照表，提醒读者升级前先查。

## 5. GIF 录制风险

- 风险：无头 Chromium 里 `navigator.gpu` 可能不存在，或拿不到 adapter；按第 2.1 节的回退逻辑，此时会自动退到 WebGL2，但「有时 WebGPU、有时 WebGL2」会让录出来的画面不一致（three.quarks README 也说明两种后端的半透明混合有细微差别）。
- 对策：录制脚本给实验室加一个 URL 开关（例如 `?backend=webgl`），实验室据此用 `new WebGPURenderer( { forceWebGL: true } )`，所有 GIF 固定走 WebGL2 后端，保证每次重录画面一致；画面角落标注当前后端。
- `forceWebGL` 选项本身已在源码确证（第 2.1 节第 1 条），但**无头 Chromium 下 WebGPU 是否可用、`forceWebGL` 录出来的画面是否和有头 WebGPU 一致，留到 P4 实测**，结果写回本节。

## 6. 实验室加载方式：vendoring + importmap

方案（P0 时只定方案；2026-12-08 P2 已按此落地，实际拷贝的 32 个文件、sha 与补丁见 [`../demo/vendor/README.md`](../demo/vendor/README.md)、[`../demo/vendor/PATCHES.md`](../demo/vendor/PATCHES.md)）：

- 目录：每个库一个文件夹，附该库原 LICENSE 文件（verify_repo 的第三方协议检查会逐个核对）。

  ```text
  demo/vendor/three/          build/three.webgpu.js、build/three.tsl.js、build/three.core.js、
                              所需 examples/jsm/tsl/display/*.js 与 examples/jsm/lines/webgpu/*.js、LICENSE
  demo/vendor/three.quarks/   dist/three.quarks.esm.js、dist/three.quarks.webgpu.esm.js、LICENSE
  demo/vendor/quarks.core/    dist/quarks.core.esm.js、LICENSE
  ```

- 依据：r187 的 `build/three.webgpu.js` 从 `./three.core.js` 和 `./three.tsl.js` 导入，`build/three.tsl.js` 从 `./three.core.js` 导入，三个文件要一起放；`three.quarks.webgpu.esm.js` 导入 `three.quarks`，所以基础包也要带；`three.quarks.esm.js` 有 `export * from 'quarks.core'`。
- importmap 照 r187 官方示例 `examples/webgpu_postprocessing_bloom_selective.html` 的写法（`"three"` 与 `"three/webgpu"` 都指向 `three.webgpu.js`）：

  ```html
  <script type="importmap">
  {
    "imports": {
      "three": "./vendor/three/build/three.webgpu.js",
      "three/webgpu": "./vendor/three/build/three.webgpu.js",
      "three/tsl": "./vendor/three/build/three.tsl.js",
      "three/addons/": "./vendor/three/examples/jsm/",
      "three.quarks": "./vendor/three.quarks/dist/three.quarks.esm.js",
      "three.quarks/webgpu": "./vendor/three.quarks/dist/three.quarks.webgpu.esm.js",
      "quarks.core": "./vendor/quarks.core/dist/quarks.core.esm.js"
    }
  }
  </script>
  ```

- 2026-12-08 冒烟实测（S4）：`three.quarks.esm.js`（WebGL 基础包）在 `"three"` 指向 `three.webgpu.js` 时能正常加载；它从 `three` 具名导入的 52 个名字在 `three.webgpu.js` 里全部存在，两个入口都没有缺导出，不需要 shim。
- 路径补充（2026-12-08 按 r187 包核对）：上面清单里的路径都存在；另外用到的 `SoftParticles.js` 在 `examples/jsm/tsl/utils/`，P18 的 `bayerDither` 在 `examples/jsm/tsl/math/Bayer.js`，都一并拷进了 vendor。
- 不用 CDN：离线可跑、GitHub Pages 不依赖第三方 CDN 可用性、版本锁死不漂移。
- `code/threejs/` 的参考实现只写裸模块名（`'three/webgpu'`、`'three/tsl'`、`'three.quarks/webgpu'`），由使用者自己的打包器或 importmap 解析，不硬编码 vendor 路径。

## 与调研文档的差异

根目录 `threejs-vfx-projects.md` 记的是仓库「最近提交」日期，本 ADR 记的是 npm 发布日期，两者口径不同，不矛盾：

- THREE.MeshLine：调研记最近提交 2026-10-20，npm `2.0.0` 发布于 2026-10-13。
- three.quarks：调研记最近提交 2026-11-16（太平洋时间），npm `0.18.0` 发布于 2026-11-17T01:44Z，同一天。
- postprocessing：调研与 npm 都是 2026-11-01。

调研把 pmndrs/postprocessing 和 THREE.MeshLine 列为可直接引用的后处理与拖尾方案；在 WebGPU 主线下，它们都不能被 WebGPURenderer 使用，降级为 references 里的 WebGL 对照。调研没有记 peer 依赖与 WebGPU 兼容性，这两项以本 ADR 为准。

## 后果与遗留

- P2 冒烟测试清单：① three.quarks/webgpu 在 r187 上跑通，且两种后端下都能跑；② `forceWebGL` 回退画面；③ compute 粒子在 WebGL2 回退后端上的表现；④ importmap 下 three.quarks 基础包能否加载。
  - 2026-12-08 冒烟实测，四项状态：① 已关闭，两种后端都能跑（S1）；② 已关闭，quarks 粒子场景两种后端逐像素相同（S2，只比了粒子场景，D1 做好后补测）；③ 部分关闭，基本 compute 能跑、T4 写法和 atomic 不能，性能未测（S3）；④ 已关闭，能加载（S4）。详见 [`smoke-report.md`](smoke-report.md)。
- P4：无头 Chromium 下 WebGPU 是否可用，以及 `forceWebGL` 录制的一致性（第 5 节）。
- 三个库的版本号以 P2 实际下载时的 `npm view` 为准；如有变动，更新本 ADR 并在 P2 回执里写明。2026-12-08 下载时版本未变（three 0.187.0、three.quarks 0.18.0、quarks.core 0.18.0），tarball sha1 与 `npm view … dist.shasum` 一致。
