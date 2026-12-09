# G4 shader、后处理、拖尾与官方 TSL 示例 拆解笔记

- 拆解代理：G4（shader / 后处理 / 拖尾 / 官方 TSL 示例）
- 日期：2026-12-08
- 覆盖 10 个仓：`verekia__tslfx`、`mrdoob__three.js`（稀疏检出，HEAD `4ac024e`）、`FarazzShaikh__THREE-CustomShaderMaterial`、`gkjohnson__threejs-sandbox`、`pmndrs__postprocessing`、`pmndrs__react-postprocessing`、`0beqz__realism-effects`、`spite__THREE.MeshLine`、`pmndrs__drei`、`mkkellogg__TrailRendererJS`
- 取证方式：CodeGraph `codegraph_explore` 7 次（tslfx、three.js BloomNode、CSM、MeshLine、postprocessing EffectPass 等），Markdown、GLSL 字符串和 HTML 示例用 Read / Grep 补；HEAD 与 r187 的差异用 `gh api repos/mrdoob/three.js/contents/<path>?ref=r187` 只读拉取 r187 原文后做 `diff --strip-trailing-cr`。仓里的文件没有执行，也没有安装或构建。
- 行号：three.js 一律写 HEAD 的行号。下文「r187 = HEAD」表示两者逐行一致（去掉 CRLF 后 diff 为空），这时 HEAD 行号也就是 r187 行号。
- 引用规则：每段片段 ≤15 行，注明 `仓/路径:行号` 和协议。TrailRendererJS 没有协议，只描述思路。
- 「自写示意」是本笔记自己写的 TSL 草稿，没有实跑，交给 P2 冒烟测试验证。

---

## 0 摘要（10 条最重要的洞见）

1. **tslfx 给出了主线配方的统一接口**：每个特效是一个工厂函数 `fx(uniforms?, options?) → { uniforms, nodes: { colorNode } }`，`time` 统一归一化到 0–1，时长交给外部换算（`time += delta / duration`）。颜色一律预乘 alpha（`multiplyRgbByAlpha`），用 `pipe(blendAlpha, a, b, c)` 叠层，同一套节点既能做全屏平面，也能接 `instanceIndex` 做 300 个实例的粒子（`verekia__tslfx/src/shaders/impact.ts:28-87`、`util.ts:4-10`）。`game-vfx-add` 的 TSL 配方建议照这个接口写。
2. **打击感时间轴可以写成数据**：tslfx 的 timing 示例用 `{ startAt, duration }` 表（相对总时长 0–1）驱动 9 层 shape，三连爆分「落点 → 冲击白环 → 橙色爆炸」三段，错开 0.1（`src/pages/composition/timing.tsx:12-33`）。整体变速只改一个 `duration`，所以子弹时间和顿帧可以直接套用。
3. **pmndrs 的 ShockWaveEffect 只是一次 UV 偏移，移植成 TSL 不难**：环带内按 `(1-cos(θ))/2` 推开 UV，再乘一个距离衰减；默认值 speed 2、maxRadius 1、waveSize 0.2、amplitude 0.05，自动结束条件是 `radius ≥ 2·(maxRadius+waveSize)`（`pmndrs__postprocessing/src/effects/glsl/shock-wave.frag:10-36`、`ShockWaveEffect.js:32-37,258-301`）。移植后直接在 `RenderPipeline.outputNode` 里改采样 UV，不会多出 pass。见 §2.1 R9b。
4. **three.js 的 BloomNode 每帧固定 12 次全屏绘制**（1 次高通 + 5 级 mip × 横竖 2 次模糊 + 1 次合成），默认在半分辨率下做（`_resolutionScale = 0.5`）。默认参数 strength 1、radius 0、threshold 0，等于全屏都参与 bloom。官方 tornado 示例用 `bloom(color, 1, 0.1, 1)`，阈值只有 0.1，光污染风险很高。主线必须用 MRT emissive 做选择性 bloom，并把 threshold 提到 ≥0.8（`mrdoob__three.js/examples/jsm/tsl/display/BloomNode.js:33-45,66-70,125,156,348-401`）。
5. **算后处理开销时要数 `convertToTexture`**：ChromaticAberration、RGBShift、AfterImage、Sobel、radialBlur 等 24 个 display 节点会把输入转成纹理。直接接在 `pass().getTextureNode()` 上时不增加 pass；接在别的计算节点后面，就会多出一次 RTT（render to texture，渲染到纹理）。`game-vfx-budget` 统计 pass 时要计入这一项。
6. **r187 的 SoftParticles 只按透视相机换算深度**。r187 的 `SoftParticles.js` 写死了 `perspectiveDepthToViewZ`，HEAD 才改成能识别相机类型的 `depthToViewZ(depth, near, far, camera)`。G2 斜俯视、G3 MOBA、G8 RTS 常用正交相机，在 r187 上软粒子会算错。vendoring 时要打补丁，或者自己写正交分支（§5 第 2 条）。
7. **WebGPU 主线下拖尾没有现成库，要自己写**：MeshLine 和 drei Trail（底层也是 meshline）都继承 `ShaderMaterial`，WebGPURenderer 渲染不了。核心算法只有两步：每个点复制成两个顶点（side = ±1），在屏幕空间按相邻点方向算 miter 法线（`spite__THREE.MeshLine/src/THREE.MeshLine.js:141-152,497-524`）。刀光的标准做法是「剑柄 + 剑尖两点采样带」（T1）。粗弹道线用官方 `Line2NodeMaterial`（T2）。
8. **S1 像素风有官方现成方案**：`PixelationPassNode` 按 `floor(width/pixelSize)` 降分辨率渲染场景，用最近邻过滤，再根据深度和法线画 1 像素明暗描边，默认 pixelSize 6、normalEdge 0.3、depthEdge 0.4，r187 = HEAD（`PixelationPassNode.js:27-33,84-90,157-199`）。PS1 风格有 `RetroPassNode`（顶点吸附到像素、仿射 UV、0.25 分辨率）。gkjohnson 的 PixelOutlinePass 用 4 邻域颜色 ID 比较画像素级精确描边，可以移植成 TSL。
9. **受击闪白和溶解在 TSL 里不需要 CustomShaderMaterial**：CSM 的做法是往 WebGL 的 shader chunk 里做字符串替换（`csm_DiffuseColor`、`csm_Emissive`、`csm_Position`、`csm_DepthAlpha`）。到 NodeMaterial 里，这些分别对应 `colorNode`、`emissiveNode`、`positionNode`、`opacityNode`/`alphaTestNode`，直接赋值即可（`FarazzShaikh__THREE-CustomShaderMaterial/package/src/maps/patchMap.ts:6-122`）。闪白建议加到 `emissiveNode` 上，不要改 `colorNode`，这样光照不受影响，强度也能单独封顶，不会顶到 bloom 阈值。
10. **官方 compute 示例有两条红线**：`webgpu_tsl_vfx_linkedparticles` 在 WebGPU 不可用时直接 `throw`，没有回退，而且每个粒子都要遍历全部 8192 个粒子找最近邻（O(N²)，约 6700 万次/帧），只能当「compute 写顶点缓冲」的写法参考，不能进默认档。`webgpu_compute_particles` 跑 20 万个粒子，没有判断后端；流体示例用了 atomic，WebGL2 回退后端不支持。凡是用 compute 的配方，都放到 budget 的 H 档。

---

## 1 逐仓卡片

### 1.1 verekia__tslfx（主线 TSL 配方库，拆得最深）

- **来源与协议**：<https://github.com/verekia/tslfx>，MIT，HEAD `f8d6785`（2026-11-19）。**可以引用**（附 MIT 声明）。
- **技术栈**：TSL + `MeshBasicNodeMaterial` / `SpriteNodeMaterial`，示例用 R3F v9 和 Next.js；钉 `three@0.182.0`，peer 依赖 `three >=0.182.0`（`package.json:51,57`）。对 three 打了一个补丁：`build/three.webgpu.js` 里 `GPUShaderStage` 加了 `self.GPUShaderStage` 判空（`patches/three@0.182.0.patch`），应该是 SSR / Node 环境下的兜底，浏览器里用不到。
- **架构（CodeGraph）**：
  - 入口是 `src/shaders/index.ts`，导出 `sdCircle / sdHeart / sdVesica`、`gradient`、`simplex2d/3d`、`dotNoise`、`template`、`impact`、`scatter`、`shape`、`grass`、`util`、`easing`。
  - 调用链：页面 `src/pages/composition/*.tsx` → 工厂函数 `impact()/shape()/scatter()` → 用 `sdCircle/sdVesica`（`sdf/*.ts`）加 `uvCenterNdc/multiplyRgbByAlpha`（`util.ts`）拼出 `colorNode` → 页面赋给 `meshBasicNodeMaterial colorNode` → `useFrame` 里推进 `uniforms.time`。
  - `waterfall()`（`waterfall/waterfall.ts:310-319`）返回 4 组节点 `{river, fall, impactFoam, impactWaves}`，分别挂到 GLB 的 4 块网格上（`src/pages/waterfall.tsx:20-65`）。
  - `grass()`（`grass/grass.ts:243-279`）返回 `{positionNode, geometry}`，CPU 生成草叶几何，GPU 负责公告板朝向和风动。
- **技术清单**：
  - **impact**：一个圆环加 N 片随机旋转的 vesica（尖叶形）花瓣，花瓣从中心飞出（`impact.ts:44-84`）。
  - **scatter**：只有花瓣、没有圆环的 impact（`scatter.ts`）。
  - **shape**：圆环 SDF，参数逐项在起止值之间插值：颜色、尺寸、粗细、内外羽化、偏移；提供 4 种缓动和 boomerang 往返（`shape.ts:8-34,70-110`）。
  - **timing**：数据表驱动多层 shape 的时间编排（`timing.tsx:12-33`）。
  - **particles**：impact 加 `instanceIndex` 做 300 个公告板实例，加法混合（`particles.tsx:8-49`）。
  - **water**：`mx_noise_vec3` 叠 FBM（分形布朗运动），倍频数在 JS 侧展开（`water.ts:21-43`）。
  - **waterfall**：卡通瀑布。噪声经 `step` 阈值切出硬边泡沫，UV 沿 y 随时间滚动；落水点泡沫加顶点扰动；落水点同心波纹用 `step(fract(phase))`（`waterfall.ts:122-307`）。
  - **grass**：顶点着色器里做公告板 + 风动（`grass.ts:200-241`）。
  - **SDF**：从 iq（Inigo Quilez）移植的 circle、vesica、heart 三个 2D 距离场（`sdf/*.ts`）。
  - **dot noise**：Xor 的「点积噪声」，`dot(cos(G·p), sin(G·p·φ))`，只用三角函数，不查纹理（`dot-noise.ts:13-30`）。
  - **缓动**：linear、easeIn/Out/InOutCubic（`easing.ts:1-11`）。
- **关键参数与默认值**：
  - impact（`impact.ts:8-19`）：`time 0, aspect 1, circleColor (0,0,0,1), vesicaColor (1,1,1,1), duration 1, seed 0, vesicaCount 5, circleSizeStart 0, circleSizeEnd 1, circleThickness 0.2`。
  - 半径曲线 `radius = t^0.5`：开头快、末尾慢，正好是冲击波需要的 ease-out（`impact.ts:53`）。花瓣尺寸 `2t(1-t)` 在 t=0.5 时最大，同时沿自身方向位移 `0.9t`（`impact.ts:64-67`）。
  - new-impact 预设（`src/pages/composition/new-impact.tsx:14-49`）：Smash 橙色 6 片、0.5 s；Void Blast 紫色 6 片、0.7 s；Cherry Blossom 粉色 10 片、0.7 s。
  - shape 默认（`shape.ts:8-34`）：`easing 0..3（线性 / 渐入 / 渐出 / 渐入渐出）`、`boomerang`、`proportional`（粗细和羽化随尺寸缩放）。
  - 瀑布（`waterfall.ts:73-120`）：河流流速 0.2、瀑布 1.0；泡沫噪声尺度 33/30/26/32/25，`step` 阈值依次 0.5/0.6/0.55/0.72/0.68；波纹 waveSpeed 0.6、waveFrequency 8.0。
  - 草（`grass.ts:258-276`）：`windSpeed 0.8, windSize 1.5, windDisplacement 0.4, upBias 1.5, bladesPerPoint 30, clusterRadius 0.5, height 0.3–0.7, width 0.1–0.2`。
- **性能开销**：
  - impact 的花瓣用 `Loop(u.vesicaCount)` 在片元里循环，单个平面每像素 5 次 SDF，很便宜。
  - 300 个实例的粒子页每个实例都要算这套循环，再加上加法混合，**overdraw（像素重复绘制）是主要开销**。
  - 瀑布每像素 5–6 次 `mx_fractal_noise_vec3`，3 个倍频叠起来，在中低端移动 GPU 上偏重。主线移动档应该改成烘焙好的噪声纹理（官方 flames 示例就是这么做的）。
- **值得借鉴的写法**：
  - 预乘 alpha 叠层是整套库的基础：

    ```ts
    // verekia__tslfx/src/shaders/util.ts:4-13（MIT）
    export const pipe = (fn: (firstNode: Node, secondNode: Node) => Node, firstNode: Node, ...moreNodes: Node[]) => {
      return moreNodes.reduce((acc, node) => fn(acc, node), firstNode)
    }

    export const blendAlpha = (a: Node, b: Node) => mix(a, b, b.w)

    export const multiplyRgbByAlpha = (color: Node | UniformNode<unknown>) => vec4(color.xyz.mul(color.w), color.w)

    export const uvCenter = () => uv().sub(0.5)
    export const uvCenterNdc = () => uv().mul(2).sub(1)
    ```

  - 实例错相：粒子不需要每个都单独赋时间，用 `instanceIndex/instanceCount*0.3` 偏移相位后对 1 取模：

    ```ts
    // verekia__tslfx/src/shaders/impact.ts:44-61（MIT）
    const seedAndIndex = u.seed.add(options.instanceIndex ? options.instanceIndex.toFloat() : 0)
    const position = uvCenterNdc().mul(vec2(u.aspect, 1))
    const tWithOffset =
      options.instanceIndex && options.instanceCount
        ? u.time.add(options.instanceIndex.toFloat().div(options.instanceCount).mul(0.3)).mod(1)
        : u.time
    const radius = tWithOffset.pow(0.5)
    const thickness = u.circleThickness.mul(0.5)
    const circleSize = u.circleSizeStart.add(u.circleSizeEnd.sub(u.circleSizeStart).mul(radius)).sub(thickness)
    const circle = sdCircle(position, circleSize)
      .abs()
      .step(thickness)
      .oneMinus()
      .toVec4()
      .mul(multiplyRgbByAlpha(u.circleColor))
    ```

  - 时间编排表加上钳制换算：

    ```tsx
    // verekia__tslfx/src/pages/composition/timing.tsx:12-33（MIT）
    const timings = {
      drop1: { startAt: 0, duration: 0.12 },
      blow1: { startAt: 0.15, duration: 0.12 },
      explosion1: { startAt: 0.3, duration: 0.45 },
      // ...（另 6 项同构，错开 0.1）
    }
    const updateShape = (target, timing, totalTime) => {
      target.uniforms.time.value = clamp((totalTime - timing.startAt) / timing.duration, 0, 1)
      target.uniforms.visible.value = Number(target.uniforms.time.value !== 0 && target.uniforms.time.value !== 1)
    }
    ```

    （已省略类型注解，并把 9 项缩成 3 项示意。）
  - 卡通瀑布泡沫的思路：多层噪声，每层用不同尺度和不同 `step` 阈值，最后取 `max` 合并，就是硬边卡通泡沫（`waterfall.ts:187-215`）。落水点波纹用 `step(fract(dist*freq - t*speed), 0.3)` 叠 3 层，再乘 `smoothstep(0.5, 0, dist)` 让边缘淡出（`waterfall.ts:269-307`）。
- **坑与限制**：
  - 文档说「还没有组合 API」，组合要手写 `pipe`。
  - `duration` 虽然作为 uniform 传进去了，shader 里并没有用，是外部 JS 换算的。
  - impact 圆环用 `step` 硬切边，大尺寸时有锯齿。软边版本要用 shape 的 `smoothstep` 羽化。
  - grass 注释写明 `mod(int(vertexIndex), 3)` 不能用，改用 `vertexIndex - floor(vertexIndex/3)*3` 绕开（`grass.ts:209-211`）。r187 上是否还要这样绕，待核。
  - 钉的是 0.182，r187 兼容性待 P2 实跑。
- **矩阵坐标**：S2/S3/S6/S7（硬边 SDF、卡通水），S1（把 `step` 结果再量化到像素），S5（cherry blossom 花瓣），G1/G3/G5/G6/G7/G9；N1（impact）、N3（shape 圆环、AOE 预警）、N6（水、瀑布、草）、N7（timing 多段爆炸）、N8（shape boomerang 弹跳圈）、N9（scatter 碎片四散）。

### 1.2 mrdoob__three.js（官方 TSL 示例、compute 粒子、TSL 后处理；HEAD `4ac024e`，2026-12-08）

- **来源与协议**：MIT，**可以引用**。稀疏检出只有 `examples/webgpu_tsl_vfx_{flames,tornado,linkedparticles}.html`、`webgpu_compute_particles{,_rain,_snow,_fluid}.html`、`webgpu_particles{,_soft}.html`、`webgl_points_*.html`、`jsm/tsl/**`、`jsm/postprocessing/**`、`jsm/objects/**`，**没有 `src/`**。核心 API 的 r187 / HEAD 对比靠 `gh api` 拉 `src/nodes/...` 原文核对。
- **技术栈**：`WebGPURenderer` + TSL、`RenderPipeline`、`SpriteNodeMaterial`、`instancedArray`/`storage` + `.compute()`、`renderer.inspector = new Inspector()`。
- **架构（CodeGraph + Read）**：
  - 后处理链：`new THREE.RenderPipeline(renderer)` → `pass(scene, camera)` → `scenePass.getTextureNode('output')` → `bloom(...)` 等 display 节点 → `renderPipeline.outputNode = color.add(bloomPass)`（`webgpu_tsl_vfx_tornado.html:295-302`、`linkedparticles.html:363-370`）。
  - BloomNode 内部：`updateBefore()` 依次做高通、5 级 mip 的横竖模糊、合成，共 12 次 `_quadMesh.render`（`BloomNode.js:348-401`）；`setup()` 建 NodeMaterial（`BloomNode.js:409-462`）。
  - compute 粒子：`instancedArray(N,'vec3')` → `Fn(()=>{...})().compute(N)` → `renderer.compute(node)`；渲染侧 `SpriteNodeMaterial.positionNode = positions.toAttribute()`，再设 `sprite.count = N`（`webgpu_compute_particles.html:74-143`）。
- **技术清单与关键参数**：

| 示例 / 节点 | 技术要点 | 关键默认值（文件:行） | r187 vs HEAD |
|---|---|---|---|
| `webgpu_tsl_vfx_flames` | `SpriteNodeMaterial`；`spherizeUV`，用 `pow` 拉长；查 voronoi 和 perlin 噪声纹理；128×1 canvas 渐变色带做颜色查找；`billboarding({horizontalRotation:true})` 只在水平方向朝向相机 | 渐变色 `#090033→#5f1f93→#e02e96→#ffbd80→#fff0db`（:74-80）；flame2 用 `step(0.01, shape)` 得到卡通硬边（:180） | r187 = HEAD |
| `webgpu_tsl_vfx_tornado` | `toRadialUv`（极坐标 UV）、`toSkewedUv`（斜切 UV）；`twistedCylinder` 在顶点上做抛物线半径 + 正弦湍流；`outputNode` 输出自发光 × 3；bloom | `timeScale 0.2, parabolStrength 1, parabolOffset 0.3, parabolAmplitude 0.2`（:114-118）；`bloom(color, 1, 0.1, 1)`（:300） | r187 = HEAD |
| `webgpu_tsl_vfx_linkedparticles` | compute 生成、更新粒子，并把连线四边形写进 `StorageBufferAttribute`；`pcurve` 寿命曲线；`hue` 旋转色相 | `nbParticles 2^13`（:60）；`particleLifetime 0.5`；`turbFriction 0.01`；`bloom(c, 0.75, 0.1, 0.5)`（:368）；WebGPU 不可用时 `throw`（:87-93） | HEAD 去掉了 `storage()` 的第 3 个参数，加了 `setName` |
| `webgpu_compute_particles` | 20 万个公告板粒子，带重力、地面反弹、点击冲击 | `gravity -0.00098, bounce 0.8, friction 0.99, size 0.12`（:47-50）；冲击半径 3、`power=(3-d)*0.01*rand(0.5–2)`（:181-188） | r187 = HEAD |
| `webgpu_compute_particles_rain` | 正交相机俯拍一张 1024² 半浮点高度图做碰撞；落地后生成涟漪实例 | `maxParticleCount 50000`（:46）；涟漪 `opacity=(1-0.3t)*0.5` | 只有 setName 不同 |
| `webgpu_compute_particles_snow` | 同上，碰撞图用 RedFormat | `maxParticleCount 100000`（:51） | 地面材质改成 NodeMaterial，效果一样 |
| `webgpu_compute_particles_fluid` | MLS-MPM 流体，用 atomic 定点数累加 | `workgroupSize 64`（:56） | WebGL2 回退后端不支持 atomic |
| `webgpu_particles` | `range()` 给每个实例随机属性，写法很省；烟和火两层 | 烟 2000、火 1000 个实例 | r187 = HEAD |
| `webgpu_particles_soft` + `tsl/utils/SoftParticles.js` | 软粒子：`softParticles({opacity, distance, contrast, viewportDepth})`，用 NVIDIA 对称对比曲线 | `distance 1, contrast 2`（`SoftParticles.js:42`） | **HEAD 改用 `depthToViewZ` 区分正交和透视相机，r187 只支持透视** |
| `BloomNode` | 高通 + 5 级 mip 高斯模糊 + 带 `lerpBloomFactor` 的合成 | `strength 1, radius 0, threshold 0`（:66-70），`smoothWidth 0.01`（:107），`_resolutionScale 0.5`（:125），`_nMips 5`（:156），核尺寸 `[6,10,14,18,22]`（:425），`bloomFactors [1,.8,.6,.4,.2]`（:435） | 只有调试名不同 |
| `ChromaticAberrationNode` | R 通道放大、B 通道缩小，再叠加一个按离中心距离增长的偏移 | `strength 1.0, center null→(0.5,0.5), scale 1.1`（:149-154），算法在 :80-118 | r187 = HEAD |
| `RGBShiftNode` | R 和 B 沿某个角度各偏移 `amount` | `amount 0.005, angle 0`（:23-26） | r187 = HEAD |
| `PixelationPassNode` | 降分辨率渲染，最近邻过滤，MRT 输出法线 + 深度，画明暗描边 | `pixelSize 6, normalEdgeStrength 0.3, depthEdgeStrength 0.4`（:27-33） | r187 = HEAD |
| `OutlineNode` | 选中物体描边，分可见边和被遮挡边 | `edgeThickness 1, edgeGlow 0, downSampleRatio 2`（:69-72） | HEAD 改用 `depthToViewZ` |
| `GodraysNode` | 沿阴影图做光线步进 | `raymarchSteps 60, density 0.7, maxDensity 0.5, distanceAttenuation 2`（:83-107），`resolutionScale 0.5`（:114） | **HEAD 修了平行光阴影的 viewZ 换算** |
| `MotionBlur.js` | 沿速度向量采样 | `numSamples 16`（:13） | **HEAD 修正了采样分布** |
| `AfterImageNode` | 残影：旧帧乘 damp 后与新帧取 max | `damp 0.96`（:29），合成在 :199-208 | 只有调试名不同 |
| `SobelOperatorNode` | 对颜色做 Sobel 边缘检测 | 无参数（:168） | r187 = HEAD |
| `radialBlur` | 径向模糊（体积光 / 冲刺感） | `center (0.5,0.5), weight 0.9, decay 0.95, count 32, exposure 5`（:13-19） | r187 = HEAD |
| `CRT.js` | `barrelUV` 桶形畸变、`scanlines` 扫描线、`vignette` 暗角、`colorBleeding` 渗色 | curvature 0.1；扫描线 0.3 / 240 行；暗角 intensity 0.4、smoothness 0.5；渗色 0.002（:10-140） | 待核（本次未 diff） |
| `RetroPassNode` | PS1 风格：顶点吸附到屏幕像素、仿射贴图、0.25 分辨率、最近邻 | 文档 :1-44 | r187 = HEAD |
| `LensflareNode` | 由亮点生成鬼影光斑 | `threshold 0.5, ghostSamples 4, ghostSpacing 0.25, ghostAttenuationFactor 25, downSampleRatio 4`（:32-37） | 待核 |

- **性能开销**：
  - Bloom 共 12 次全屏绘制，分辨率从 0.5 开始逐级减半，大约相当于 1.3 次全分辨率绘制，再加 1 次合成。
  - Outline 要额外渲染 2 次场景（非选中物体的深度、选中物体的遮罩），再做降采样、边缘检测和 2–3 次模糊，代价很高，只适合少量物体。
  - Godrays 每像素 60 步，半分辨率，属于重效果。
  - linkedparticles 的更新是 O(N²)。
  - 20 万粒子的 compute 在桌面 WebGPU 上没问题，WebGL2 回退后端待测。
- **值得借鉴的写法**：
  - 选择性 bloom 的官方写法（文档注释）：

    ```js
    // mrdoob__three.js/examples/jsm/tsl/display/BloomNode.js:33-45（MIT）
     * const renderPipeline = new THREE.RenderPipeline( renderer );
     *
     * const scenePass = pass( scene, camera );
     * scenePass.setMRT( mrt( {
     * 	output,
     * 	emissive
     * } ) );
     *
     * const scenePassColor = scenePass.getTextureNode( 'output' );
     * const emissivePass = scenePass.getTextureNode( 'emissive' );
     *
     * const bloomPass = bloom( emissivePass );
     * renderPipeline.outputNode = scenePassColor.add( bloomPass );
    ```

  - 软粒子工具（HEAD 版，能识别相机类型）：

    ```js
    // mrdoob__three.js/examples/jsm/tsl/utils/SoftParticles.js:42-52（MIT，HEAD）
    export function softParticles( { opacity = float( 1 ), distance = 1, contrast = 2, viewportDepth = viewportDepthTexture() } = {} ) {
    	const sceneViewZ = Fn( ( { camera } ) => depthToViewZ( viewportDepth, cameraNear, cameraFar, camera ) )().toConst();
    	const depthDelta = positionView.z.sub( sceneViewZ ).div( distance ).saturate();
    	return opacity.mul( contrastCurve( depthDelta, contrast ) );
    }
    ```

    （已删去注释。r187 第 47 行是 `perspectiveDepthToViewZ( viewportDepth, cameraNear, cameraFar )`。）
  - compute 冲击（N1 / N3 范围击飞粒子）：

    ```js
    // mrdoob__three.js/examples/webgpu_compute_particles.html:176-190（MIT，r187 = HEAD）
    const computeHit = Fn( () => {
    	const position = positions.element( instanceIndex );
    	const velocity = velocities.element( instanceIndex );
    	const dist = position.distance( clickPosition );
    	const direction = position.sub( clickPosition ).normalize();
    	const distArea = float( 3 ).sub( dist ).max( 0 );
    	const power = distArea.mul( .01 );
    	const relativePower = power.mul( hash( instanceIndex ).mul( 1.5 ).add( .5 ) );
    	velocity.assign( velocity.add( direction.mul( relativePower ) ) );
    } )().compute( particleCount ).setName( 'Hit Particles' );
    ```

  - flames 用 `billboarding({ horizontalRotation: true })` 让火苗只绕 y 轴朝向相机（`flames.html:189-190`），配合 `sprite.center.set(0.5, 0)` 把锚点放在底边，是火把类 N6 环境特效的标准做法。
  - tornado 的「暗色圆柱 + 自发光圆柱」双层结构：暗层用 `parabolAmplitude`，亮层用 `parabolAmplitude - 0.05`，内外错开，形成有体积感的龙卷（`tornado.html:185-240`）。
- **坑与限制**：
  - 示例目录里的文件是 HEAD 版本，有 API 差异，见 §5。
  - linkedparticles 没有 WebGL 回退。
  - tornado 的地面自发光 `×3` 加上 bloom 阈值 0.1，大面积高亮。直接照抄会违反 10% 高亮屏占比红线。
  - `webgl_points_*` 是旧版 `PointsMaterial` 的写法（`sizeAttenuation`、加法混合、`depthTest:false`），只当 WebGL 对照。
- **矩阵坐标**：flames 对应 S2/S3/S6、N6/N4（燃烧）；tornado 对应 S4/S6、N3/N7；compute 粒子对应 G1/G3/G7/G8、N1/N3/N6（雨雪）；soft 对应 S4、N6；bloom 全风格（S1 慎用）；Pixelation/Retro 对应 S1/S7；Outline 对应 S2/S3、N8/N12；AfterImage 对应 N10；radialBlur 对应 N7/N10。

### 1.3 FarazzShaikh__THREE-CustomShaderMaterial（CSM，WebGL 对照）

- **来源与协议**：MIT，v6.4.0，peer 依赖 `three >=0.159`。**可以引用**。
- **技术栈**：WebGL `onBeforeCompile` 字符串补丁，提供 R3F 封装。
- **架构（CodeGraph）**：
  - `CustomShaderMaterial` 构造时实例化 `baseMaterial`，`ShaderMaterial` 和 `RawShaderMaterial` 在黑名单里（`package/src/index.ts:23-55`）。
  - 构造函数返回一个合并了基础材质属性的代理对象（`index.ts:57-115`）。
  - `update()` 里的 `runPatchMap` 先按关键字检查当前材质类型能否用，再把 `#include <...>` 替换成对应代码（`index.ts:289-349`），用的是 `defaultPatchMap`（`maps/patchMap.ts:6-122`）。
- **技术清单（关键字 → 注入位置）**（`maps/keywordMap.ts:1-26`、`patchMap.ts`）：
  - `csm_DiffuseColor`（vec4，在 `color_fragment` 之后覆盖 diffuseColor）
  - `csm_Emissive`（替换 `totalEmissiveRadiance = emissive`）
  - `csm_Roughness`、`csm_Metalness`、`csm_AO`、`csm_FragNormal`
  - `csm_FragColor` + `csm_UnlitFac`（在 `opaque_fragment` 之后做 mix）
  - `csm_Position`（替换 `begin_vertex` 里的 transformed）、`csm_PositionRaw`（直接写 gl_Position）
  - `csm_Normal`、`csm_PointSize`
  - `csm_DepthAlpha`（用于 MeshDepthMaterial，让阴影跟着溶解、镂空）
  - clearcoat、transmission、iridescence 系列
- **值得借鉴的写法**：溶解时让阴影也一起镂空：主材质写 `csm_DiffuseColor`，另挂一个 `customDepthMaterial`（baseMaterial 为 `MeshDepthMaterial`），写 `csm_DepthAlpha = color.a`：

  ```glsl
  // FarazzShaikh__THREE-CustomShaderMaterial/examples/src/Examples/Shadows/fs.glsl:1-9（MIT）
  uniform sampler2D uMap;
  varying vec2 vUv;
  void main() {
      vec4 color = texture2D(uMap, vUv);
      csm_DiffuseColor = color;
      csm_DepthAlpha = color.a;
  }
  ```

  挂载方式见 `examples/src/Examples/Shadows/Scene.tsx:97-98`（`attach="customDepthMaterial"`、`baseMaterial={MeshDepthMaterial}`）。
- **WebGPU 对应做法**（主线，见 §2.1 R1/R2）：

| CSM 关键字 | NodeMaterial 属性 / TSL |
|---|---|
| `csm_DiffuseColor` | `material.colorNode`（rgb）+ `material.opacityNode`（a） |
| `csm_Emissive` | `material.emissiveNode`（`MeshStandardNodeMaterial` 等） |
| `csm_Roughness` / `csm_Metalness` | `roughnessNode` / `metalnessNode` |
| `csm_FragNormal` / `csm_Normal` | `normalNode` |
| `csm_Position` | `positionNode`（局部空间，例如 `positionLocal.add(normalLocal.mul(k))`） |
| `csm_PositionRaw` | `vertexNode`（直接给裁剪空间坐标，`billboarding()` 就是这样实现的） |
| `csm_FragColor` + `csm_UnlitFac` | `outputNode` 或 `fragmentNode`（tornado 示例用 `outputNode`） |
| `discard` / `csm_DepthAlpha` | `alphaTestNode` 或 `opacityNode` + `alphaTest`；`Fn` 内 `Discard()`；阴影同步用 `castShadowNode` / `maskNode`（r187 是否有、名称是否如此，**待核**） |
| `csm_PointSize` | `SpriteNodeMaterial.scaleNode` / `PointsNodeMaterial.sizeNode` |

- **坑与限制**：
  - 靠字符串匹配 three 内部 chunk，three 升级就可能失效。
  - `availabilityMap` 不匹配时只打 `console.error` 然后 return，shader 会静默缺失一段补丁（`index.ts:300-311`）。
  - WebGPURenderer 下完全不能用（基础材质必须是 WebGL 材质）。
- **矩阵坐标**：仅作 WebGL 对照；N1（闪白）、N4（石化灰度、冰冻）、N9（溶解）、N6（水波顶点）。

### 1.4 gkjohnson__threejs-sandbox（描边、动态模糊、镜头效果、体积光、GTAO）

- **来源与协议**：MIT。**可以引用**。依赖的 three 很旧（0.116–0.130，通过 skypack CDN 引入）（`pixel-outline-pass/src/PixelOutlinePass.js:1-13`、`sobel-outline/src/SobelOutlineShader.js:1`），只看算法。
- **技术栈**：WebGL `EffectComposer` 的 Pass，`ShaderReplacement`（整场景替换材质渲染）。
- **技术清单与算法**：
  - **PixelOutlinePass（像素级精确描边）**：用 `ShaderReplacement` 把要描边的物体换成纯色 `MeshBasicMaterial` 渲染到一张 RT（颜色就是 ID，其他物体 opacity 0）。合成时对中心和上下左右 4 个邻居各采样 1 次，满足「中心有 alpha 且与某个邻居 rgb 不同」或「中心透明但邻居有 alpha」就是边。默认 `thickness 1, opacity 1`，README 的 TODO 写明还不支持被遮挡的描边（`PixelOutlinePass.js:36-76,160-163`）。
  - **SobelOutline**：深度和法线各取 4 邻域差的绝对值，减去 bias，取 max 后 `pow(x, 4)` 压低弱边，最后和描边色混合（`sobel-outline/src/SobelOutlineShader.js:62-127`）。README 列了可改进项：用 3×3 采样、阈值二值化、指数参数化。
  - **motionBlurPass（逐物体动态模糊）**：记录物体上一帧的矩阵，渲染速度缓冲（可以沿运动方向拉伸几何），合成时沿速度方向采 30 次，抖动策略有规则、随机、蓝噪声三种（`motionBlurPass/src/CompositeShader.js:3-80`）。README 默认 `samples 15, expandGeometry 0, interpolateGeometry 1, smearIntensity 1, blurTransparent false, renderCameraBlur true`。
  - **lens-effects**：镜头畸变做成折射色散（`baseIor 0.075, bandOffset 0.003, CHROMA_SAMPLES 1`，按 R/G/B 或 6 个色带分别用 `refract`）加胶片颗粒（`lens-effects/src/LensDistortionShader.js:10-95`）。
  - **volume-lights**：沿网格表面移动点光源，多帧累积成面光源（不是屏幕空间的上帝光），离线味道重，和打击感关系弱。
  - **gtaoPass**：基于 Asylum 教程的 GTAO，three.js 已有 TSL 版 `GTAONode`，不需要移植。
- **TSL 移植评估**：
  - PixelOutline：**可以移植，推荐用于 S1**。场景 pass 加一个 MRT 输出 `outlineId`（选中物体写颜色、其余写 0），在 outputNode 里对 `getTextureNode('outlineId')` 按 `1/textureSize` 偏移 4 次采样，逐通道比较。和 `pixelationPass` 一起用时，采样尺度就是美术像素，描边正好 1 个像素宽。注意 MRT 会让所有材质都输出这个通道，需要用 `mrtNode` 或 `material.mrtNode` 给物体设不同的值（具体用法**待核**）。
  - Sobel：**不需要移植**。`PixelationPassNode` 的 `depthEdgeIndicator / normalEdgeIndicator`（:113-155）已经是深度加法线的边缘检测，`SobelOperatorNode` 处理颜色 Sobel。
  - MotionBlur：官方 TSL 有 `motionBlur(input, velocity, samples)`，速度来自 MRT 的 `velocity` 节点，逐物体方案不需要移植。
  - Lens 色散：用 `chromaticAberration` 或 `rgbShift` 代替，颗粒用 `film`。
- **矩阵坐标**：PixelOutline 对应 S1/S7、N8/N12（选中）；Sobel 对应 S2/S3（漫画线）；MotionBlur 对应 S4、G4、N10；Lens 对应 S4/S6、N7。

### 1.5 pmndrs__postprocessing（WebGL 对照，重点 ShockWave）

- **来源与协议**：Zlib（`Copyright © 2015 Raoul van Rüschen`），v6.39.6，peer 依赖 `three < 0.188.0`（ADR）。**可以引用，需注明 Zlib**。
- **技术栈**：WebGL `EffectComposer` + `EffectPass`。多个 Effect 合并进**同一个全屏 shader**，每个 Effect 只提供 `mainUv` / `mainImage` / `mainSupport` 三个片段。
- **架构（CodeGraph）**：
  - `EffectPass.updateMaterial()` 先按属性排序 effect，再逐个 `integrateEffect("e"+id)` 拼成一个 shader。**带 `CONVOLUTION` 属性（需要额外采样输入）的 effect，一个 EffectPass 里最多一个**，超过就抛 `Convolution effects cannot be merged`（`src/passes/EffectPass.js:415-509`，`:427-431`）。
  - 这就是它比 three.js 旧版 `EffectComposer` 省 pass 的原因。TSL 节点图天然会融合，只要不触发 `convertToTexture`，效果相当。
- **ShockWaveEffect 算法（重点，供 TSL 移植）**：

  ```glsl
  // pmndrs__postprocessing/src/effects/glsl/shock-wave.frag:14-28（Zlib）
  vec2 aspectCorrection = vec2(aspect, 1.0);
  vec2 difference = uv * aspectCorrection - center * aspectCorrection;
  float distance = sqrt(dot(difference, difference)) * vSize;
  if(distance > radius) {
  	if(distance < radius + waveSize) {
  		float angle = (distance - radius) * PI2 / waveSize;
  		float cosSin = (1.0 - cos(angle)) * 0.5;
  		float extent = maxRadius + waveSize;
  		float decay = max(extent - distance * distance, 0.0) / extent;
  		uv -= ((cosSin * amplitude * difference) / distance) * decay;
  	}
  }
  ```

  - 顶点阶段算 `vSize = (0.1 * cameraDistance) / size`（`shock-wave.vert:6-10`）：离相机越远，波看起来越大。实际效果是「同一世界尺寸下，远处的波在屏幕上更小」。
  - CPU 侧 `update()`：震源在相机背后就关掉；把世界坐标 `position` 投影成屏幕 `center`；`time += delta*speed`；`radius = time - waveSize`；`radius ≥ (maxRadius+waveSize)*2` 时自动熄灭（`ShockWaveEffect.js:258-301`）。`explode()` 把 time 归零并激活（`:242-248`）。
  - 默认 `speed 2.0, maxRadius 1.0, waveSize 0.2, amplitude 0.05`（`:32-37`），uniform 初值 `radius = -waveSize`（`:46`）。
  - 时长推算：默认参数下从 `time=0` 到熄灭要 `(1.2·2 + 0.2)/2 ≈ 1.3 s`。可见的扭曲集中在前 0.6 s（decay 随 `distance²` 下降）。打击感建议把 speed 提到 3–4，让主波在 0.3–0.4 s 内结束。
  - 环带剖面 `(1-cos)/2` 是一个从 0 升到 1 再回到 0 的平滑钟形，边缘不会有硬折痕；UV 沿径向往里拉（`uv -= dir·…`），看起来像透镜外推。
- **其他 Effect 的参数与默认值**：

| Effect | 默认值（文件:行） | 算法要点 |
|---|---|---|
| BloomEffect | `luminanceThreshold 1.0, luminanceSmoothing 0.03, mipmapBlur true, intensity 1.0, radius 0.85, levels 8, resolutionScale 0.5, blendFunction SCREEN`（`BloomEffect.js:40-54`） | mipmap 模糊 8 级 |
| SelectiveBloomEffect | 继承 Bloom，另加 `selection`、`inverted false`、`ignoreBackground false`，需要深度（`SelectiveBloomEffect.js:36-120`） | 额外跑一个 DepthPass，不在选中集合里的物体写成黑色遮罩 |
| ChromaticAberrationEffect | `offset (1e-3, 5e-4), radialModulation false, modulationOffset 0.15`（`ChromaticAberrationEffect.js:23-27`） | 在顶点阶段算 R、B 的 UV 偏移，偏移量乘了宽高比（`chromatic-aberration.vert`） |
| GlitchEffect | `delay (1.5,3.5) s, duration (0.6,1.0) s, strength (0.3,1.0), columns 0.05, ratio 0.85, dtSize 64`，模式 `SPORADIC`（`GlitchEffect.js:50-59,147`） | 按行或列翻转 UV，再加扰动贴图 |
| OutlineEffect | `edgeStrength 1.0, pulseSpeed 0, visibleEdgeColor 0xffffff, hiddenEdgeColor 0x22090a, kernelSize VERY_SMALL, blur false, xRay true, resolutionScale 0.5`（`OutlineEffect.js:48-65`） | 选中遮罩、边缘检测、可选模糊 |
| GodRaysEffect | `samples 60, density 0.96, decay 0.9, weight 0.4, exposure 0.6, clampMax 1.0, blur true, resolutionScale 0.5`（`GodRaysEffect.js:58-73`） | 屏幕空间径向模糊（光源遮罩） |
| PixelationEffect | `granularity 30`（`PixelationEffect.js:20`）；`d = (g/w, g/h, w/g, h/g)`（`:113-123`） | `uv = d.xy*(floor(uv*d.zw)+0.5)`（`glsl/pixelation.frag`），**只量化 UV，不降低渲染分辨率，没有描边** |
| VignetteEffect | `offset 0.5, darkness 0.5, technique DEFAULT`（`VignetteEffect.js:24-30`） | 默认 `color *= smoothstep(0.8, offset*0.799, d*(darkness+offset))`；ESKIL 模式用 `dot(coord,coord)` 混到 `1-darkness`（`glsl/vignette.frag`） |

- **性能开销**：Bloom 8 级 mip，半分辨率；SelectiveBloom 多一次深度 pass；Outline 至少多 2 次场景渲染；GodRays 60 次采样。ShockWave、ChromaticAberration、Pixelation、Vignette、Glitch 都只是改 UV 或颜色，和其他 effect 合并在一个 shader 里，**单独看几乎零开销**。
- **坑与限制**：
  - 不兼容 WebGPURenderer（ADR）。
  - `GlitchMode.CONSTANT_WILD` 每帧都在大幅撕裂，违反「每秒闪光 ≤3 次」。
  - SPORADIC 平均每 1.5–3.5 s 触发一次，可以接受，但持续 0.6–1.0 s 的高强度撕裂对光敏用户仍有风险。建议持续时间压到 ≤0.15 s。
  - ShockWave 的 `amplitude` 超过 0.1 时扭曲很明显，容易晕。
- **矩阵坐标**：ShockWave 对应 N1/N3/N7、G1/G4/G7/G8；SelectiveBloom 对应 S3/S4/S6；Glitch 对应 S6、N1（受击）/N7；Pixelation 对应 S1；Outline 对应 S2、N8/N12；GodRays 对应 S4/S5、N7；Vignette 对应 S8、N1（低血量）/N7。

### 1.6 pmndrs__react-postprocessing（R3F 封装，简记）

- **来源与协议**：MIT，v3.2.2，依赖 `postprocessing ^6.36.0`、`three >=0.156.0`。
- **要点**：
  - `<EffectComposer>` 加上各 effect 的 JSX 组件，内部仍是 pmndrs EffectPass。
  - `ShockWave.tsx` 因为构造函数必须传 camera 而手写（:1-20），可调属性 `position, speed, maxRadius, waveSize, amplitude`。
  - **自带几个 postprocessing 本体没有的 effect**，对风格有参考价值：
    - `Kuwahara.tsx`：油画 / 水墨风的分扇区均值滤波，`radius 4, sectorCount 8`，注释写明开销随 radius 线性增长（:83-100）。可作为 S5 水墨的后处理候选，要自己写成 TSL。
    - `Linocut.tsx`：版画。
    - `Halftone.tsx`：半调网点，适合 S3 漫画。
    - `Ramp.tsx`：渐变遮罩。
    - `Water.tsx`：`factor 0`，水下扭曲。
- **矩阵坐标**：Kuwahara 对应 S5；Halftone 对应 S3；其余同 1.5。WebGPU 主线不用。

### 1.7 0beqz__realism-effects（简记）

- **来源与协议**：MIT，v1.1.2，依赖 `three ^0.151.3`、`postprocessing ^6.34.1`。README 说 v2 在另一个分支开发中。
- **要点**：
  - 提供 SSGI、TRAA、动态模糊（`MotionBlurEffect.js:14` 默认 `{ intensity 1, jitter 1, samples 16 }`，依赖 VelocityPass）、SSAO/HBAO、`SparkleEffect`（利用速度、深度、法线缓冲做闪烁）。
  - 都是写实画质方向，和打击感关系弱。
  - three.js TSL 已有 `SSGINode`、`TRAANode`、`MotionBlur`、`GTAONode`，**主线用官方节点即可**。
- **矩阵坐标**：S4；G4（写实 FPS 动态模糊）；N10。

### 1.8 spite__THREE.MeshLine（粗线 / 带状网格算法）

- **来源与协议**：MIT，`three.meshline@2.0.0`。**可以引用**。
- **架构（CodeGraph）**：
  - `MeshLine`（几何体）：`setPoints(points, widthCallback)` → `process()` 生成 `position/previous/next/side/width/uv/counters/index`（`src/THREE.MeshLine.js:95-279`）；`advance(position)` 在定长环形中前移一个点（`:282-308`）。
  - `MeshLineMaterial extends ShaderMaterial`（`:590`），uniform 包括 `lineWidth 1, map, alphaMap, color, opacity 1, resolution, sizeAttenuation 1, dashArray 0, dashOffset 0, dashRatio 0.5, visibility 1, alphaTest 0, repeat (1,1)`（`:594-612`）。
- **算法**：
  1. **每个点复制成两个顶点**，`side` 分别为 +1/-1，`counters = j/count`（`:141-152`）。
  2. 索引按 `[n, n+1, n+2, n+2, n+1, n+3]` 组成三角带（`:220`）。
  3. 闭合线的首尾互认前后点（`:195,211-212`）。
  4. **顶点着色器在屏幕空间算 miter（斜接）**：把当前点、前点、后点投影后乘宽高比，方向取两段单位向量之和再归一化，法线是它的垂直方向乘 `0.5*w`；`sizeAttenuation=0` 时按像素宽度换算，否则按世界单位乘投影矩阵对角元素（`:486-526`）。
  5. 片元里用 `visibility`（按 counters 裁掉一段，可做「画线」动画）和 dash 做 `discard`（`:566-575`）。

  ```glsl
  // spite__THREE.MeshLine/src/THREE.MeshLine.js:497-524（MIT）
  vec2 dir;
  if ( nextP == currentP ) dir = normalize( currentP - prevP );
  else if ( prevP == currentP ) dir = normalize( nextP - currentP );
  else {
  	vec2 dir1 = normalize( currentP - prevP );
  	vec2 dir2 = normalize( nextP - currentP );
  	dir = normalize( dir1 + dir2 );
  }
  vec2 normal = vec2( - dir.y, dir.x ) * 0.5 * w;
  if ( sizeAttenuation == 0.0 ) {
  	normal *= 2.0 * finalPosition.w / resolution.y;
  	normal.x /= aspect;
  } else { normal.x *= projectionMatrix[ 0 ][ 0 ]; normal.y *= projectionMatrix[ 1 ][ 1 ]; }
  finalPosition.xy += normal * side;
  ```

  （最后一个 else 原文分 4 行，这里合成 1 行。）
- **TSL 移植思路**（主线不要用 MeshLine）：
  - **方案 A：粗线用 `Line2` + `Line2NodeMaterial`**（three 自带，ADR 已确认），适合弹道、激光、锁定线。像素宽度恒定，支持虚线。
  - **方案 B：自写带状网格（ribbon）**。几何体沿用 MeshLine 的数据布局（`position/previous/next/side/width/counter` 都写成 `BufferAttribute`，CPU 每帧 `advance`）。材质用 `MeshBasicNodeMaterial`，写 `vertexNode = Fn(()=>{ 把 position、previous、next 用 cameraProjectionMatrix·modelViewMatrix 投到裁剪空间 → 按上面的公式算 normal → clip.xy += normal*side })()`，`attribute('previous', 'vec3')` 读自定义属性。片元用 `uv().x`（沿线方向）乘寿命渐隐，用 `uv().y`（横向）做中心亮、两边暗的剖面。
  - 刀光需要的是**挂在剑身上的世界空间朝向**，不是朝向相机的屏幕空间朝向，所以用 T1 的两点采样，而不是 miter 方案。
- **坑与限制**：
  - `setPoints` 点数变化就要释放旧 buffer、重新分配（`:248-273`）。drei Trail 每帧调用 `setPoints`，好在点数不变，会走复用 buffer 的分支（`:235-246`）。
  - miter 在急转弯处会尖刺（没有限制 miter 长度）。
  - `ShaderMaterial` 子类在 WebGPURenderer 下不能渲染（ADR §3.2）。
- **矩阵坐标**：N2（弹道、激光）、N5（拖尾）、N8（引导线）；G3/G4/G7/G8。

### 1.9 pmndrs__drei（只看 src/core 里的 6 个组件）

- **来源与协议**：MIT。**可以引用**。全部基于 WebGL `ShaderMaterial` 或 `onBeforeCompile`。
- **Trail**（`src/core/Trail.tsx`）：
  - 依赖 `meshline` 包（:4）。默认 `width 0.2, length 1, decay 1, local false, stride 0, interval 1`（:27-34）。
  - 点数组长度为 `length*10*3`（:53），每帧 `shiftLeft` 一格再写入新位置。`decay` 控制每帧推进几格，`stride` 是最小位移，`interval` 是隔几帧采样一次（:60-84）。
  - 材质 `lineWidth = 0.1*width`、`sizeAttenuation 1`（:125-130）；`attenuation(width)` 回调让宽度从头到尾递减（:161）。
  - **算法**：CPU 环形缓冲加 MeshLine。缺点是每帧对整个数组做 `subarray`/`set`，复杂度 O(length·10)，可以忽略；但每帧 `setPoints` → `process()` 会重算所有属性，几百个点以上就有 CPU 开销。
- **TrailTexture**（`TrailTexture.tsx:58-68`）：
  - 默认 `size 256, maxAge 750 ms, radius 0.3, intensity 0.2, interpolate 0, smoothing 0, minForce 0.3, blend 'screen', ease = easeCircOut`。
  - 在 2D canvas 上画指针轨迹圆点，随年龄淡出，结果当纹理用。适合鼠标或触摸拖尾、地面足迹、水面拖痕这类「纹理型拖尾」（N8、N6），不适合刀光。
  - TSL 版可以改用 compute 写 `StorageTexture`，或者保留 canvas 生成 `CanvasTexture`（CanvasTexture 在 WebGPU 下照样可用）。
- **Sparkles**（`Sparkles.tsx:7-49`）：
  - 点精灵，顶点里用 `sin/cos(time*speed + x*noise*100)*0.2` 抖动，`gl_PointSize = size*25*pixelRatio/-viewZ`。
  - 片元 `strength = 0.05/d - 0.1`：双曲线衰减的星点光晕，没有任何纹理。
  - 默认 `count 100, speed 1, opacity 1, scale 1, noise 1, size 随机`（:129）。
  - TSL 移植：`SpriteNodeMaterial.opacityNode = float(0.05).div(uv().distance(vec2(0.5))).sub(0.1).saturate()`，位置抖动写 `positionNode`。
- **Outlines（反向外壳描边）**（`Outlines.tsx:8-61`）：
  - `side: BackSide`，按法线外推。`screenspace` 为 true 时在世界空间外推 `thickness`；为 false 时在裁剪空间按 `thickness/size*w*2` 外推，得到**恒定像素宽度**。
  - 默认 `color black, opacity 1, thickness 0.05, angle π`（`toCreasedNormals` 按折角重算法线，避免硬边处裂开，:84-97,137）。
  - **坑**：属性注释写的是 `screenspace` = 「宽度不随缩放变化」，shader 分支看起来是反过来的，**待核**（§5）。
  - TSL 移植：克隆一个网格，用 `MeshBasicNodeMaterial({side: BackSide})`，`positionNode = positionLocal.add(normalLocal.mul(thickness))`。蒙皮网格要确认 `positionNode` 是在蒙皮之后生效（**待核**）。
- **MeshDistortMaterial**（`MeshDistortMaterial.tsx`）：
  - 顶点 `position*(snoise(position/2 + t/50*5)*distort² + radius)`，默认 `distort 0.4, radius 1`（:20-22,41-43）。
  - 用途：能量球、软体怪、蓄力球（N7/N4）。TSL：`positionNode = positionLocal.mul(mx_noise_float(positionLocal.mul(0.5).add(time.mul(0.1))).mul(distort.mul(distort)).add(radius))`。
- **MeshWobbleMaterial**（`MeshWobbleMaterial.tsx`）：
  - `theta = sin(time + position.y)/2*factor`，绕 y 轴旋转，默认 `factor 1`（:17-18,33）。
  - 用途：果冻感、受击抖动（N1 小档）。
- **矩阵坐标**：Trail 对应 N5/N10；TrailTexture 对应 N8/N6；Sparkles 对应 N8/N6/N4（Buff 光点）；Outlines 对应 S2/S3/S7、N8/N12；Distort 对应 N7/N4；Wobble 对应 N1/S2。

### 1.10 mkkellogg__TrailRendererJS（无协议，只描述思路）

- **来源与协议**：**仓里没有协议文件**，按 README 和 `js/TrailRenderer.js`（701 行）的结构描述思路，**不贴任何代码**。
- **思路**：
  - **头部截面几何**：使用者提供一组局部空间的点作为拖尾的横截面。3 个共线点就是扁平带；一圈点就是管状。
  - **节点环形缓冲**：定长的节点数组循环使用。每次「前进」时，用目标物体当前的世界矩阵把截面点变换到世界空间，作为新的头节点，和上一个节点连成面。
  - **前进频率与更新分离**：按固定频率（默认 60 Hz，可设置）前进，和渲染帧率脱钩。
  - **按 ID 做插值**：每个顶点带一个节点 ID 属性，另外带该节点中心点的属性。着色器根据当前最小和最大 ID 算出 0–1 的年龄比例，用它在**头色和尾色之间插值**，同时把顶点**向节点中心收缩**，尾部自然变细。
  - 可选让截面朝向运动方向（orientToMovement）。贴图有两种模式：沿拖尾拖动，或按年龄平铺。
- **借鉴价值**：「截面几何 × 节点环」比 MeshLine 的屏幕空间线更通用，可以做立体管状拖尾（魔法弹、导弹尾迹），也可以做世界空间朝向的刀光。「按 ID 算年龄插值」把渐隐和变细都放在 GPU 上，CPU 每次前进只写一个节点。T1、T4 的设计采用这个思路。
- **矩阵坐标**：N2（投射物尾迹）、N5（刀光）、N10（冲刺尾迹）；G1/G3/G4/G7。

---

## 2 shader 配方清单 + 后处理对照表 + 拖尾和刀光对比

### 2.1 shader 配方清单（TSL 主线写法 + WebGL 对照）

编号约定：R = 物体或材质级配方，P = 后处理，T = 拖尾（后两类见 2.2、2.3）。「自写示意」没有实跑。

#### R1 溶解（N9 死亡消散 · N4 石化碎裂 · 传送出入场）
- **TSL 主线**：噪声（`mx_noise_float(positionLocal.mul(s))` 或噪声纹理 `texture(noiseTex, uv())`）和 `progress` 比较。实体部分用 `opacityNode = step(progress, n)` 配合 `alphaTest = 0.5`（或 `alphaTestNode`）；也可以在 `colorNode` 的 `Fn` 里 `If(n.lessThan(progress), () => Discard())`。溶解边缘的亮线写在 `emissiveNode` 上，让它进入 MRT emissive，走选择性 bloom。

  ```js
  // 自写示意（未实跑）
  const progress = uniform( 0 ), edgeW = uniform( 0.06 ), edgeCol = uniform( color( '#ff7a1a' ) );
  const n = mx_noise_float( positionLocal.mul( 3 ) ).mul( 0.5 ).add( 0.5 );
  const solid = step( progress, n );
  material.opacityNode = solid;              // 配 material.alphaTest = 0.5
  const edge = solid.mul( float( 1 ).sub( smoothstep( progress, progress.add( edgeW ), n ) ) );
  material.emissiveNode = edgeCol.mul( edge ).mul( 2 );   // 进 MRT emissive → 选择性 bloom
  ```

- **要点**：
  - 阴影要跟着镂空。WebGL 用 CSM 的 `csm_DepthAlpha` 加 `customDepthMaterial`；TSL 用 `castShadowNode` 或 `maskNode`（**待核**）。
  - 卡通风格（S2/S3）把边缘的 `smoothstep` 换成 `step`，得到硬边。
  - S1 先把 `positionLocal` 或 uv 量化到像素网格再算噪声。
- **WebGL 对照**：CSM 写 `csm_DiffuseColor.a` 加 `discard`，`csm_Emissive` 写边缘；或者 `onBeforeCompile`。

#### R2 受击闪白 / 闪色（N1 · N11 弹反成功 · 不可挡攻击预警用红闪）
- **TSL 主线**：一个 `uniform hitFlash`（0–1），命中时设为 1，按 `dt` 指数衰减，2–4 帧（33–67 ms）衰减到 0。PBR 材质写 `emissiveNode = materialEmissive.add(flashColor.mul(hitFlash).mul(k))`，k 取 0.6–1.0；无光照或卡通材质写 `colorNode = mix(baseColor, flashColor, hitFlash)`。实例化敌人用 `instancedBufferAttribute` 或 `storage` 给每个实例存一个 flash 值。

  ```js
  // 自写示意（未实跑）
  const hitFlash = uniform( 0 ), flashCol = uniform( color( 1, 1, 1 ) );
  material.emissiveNode = materialEmissive.add( flashCol.mul( hitFlash.mul( 0.8 ) ) );
  // 每帧：hitFlash.value = Math.max( 0, hitFlash.value - dt / 0.05 );
  ```

- **红线**：
  - 闪的只是受击物体本身，屏占比小，**严禁改成全屏闪白**。
  - 同一物体 1 s 内触发 >3 次时，后面几次降到 0.4 强度或改成同色调闪（暖色），避免高频亮暗交替。
  - k 要让闪白峰值的亮度低于 bloom 阈值，或者闪色不进 emissive MRT。
- **WebGL 对照**：CSM 写 `csm_Emissive = mix(emissive, vec3(1.), uFlash)` 或 `csm_DiffuseColor = mix(...)`；drei Wobble 可以叠一个小幅抖动。

#### R3 菲涅尔护盾（N11 格挡 · N4 护盾 Buff · 场景力场）
- **TSL 主线**：`fres = (1 - |normalView·positionViewDirection|)^p`，p 取 2–4。叠加 UV 流动的六边形或噪声纹理，再叠受击涟漪：用 uniform 数组保存最近 4 个命中点和时间，`ring = 1 - smoothstep(0, w, |distance(positionLocal, hit) - t*v|)`。材质设 `transparent`、`depthWrite:false`、`side:DoubleSide`，用加法混合。
  - 和地面相交的亮边：参考软粒子反过来用，`depthDelta = positionView.z - depthToViewZ(viewportDepth)`，越接近 0 越亮。

  ```js
  // 自写示意（未实跑）
  const fres = float( 1 ).sub( normalView.dot( positionViewDirection ).abs() ).pow( 3 );
  const flow = texture( hexTex, uv().mul( 4 ).add( vec2( 0, time.mul( 0.2 ) ) ) ).r;
  material.colorNode = shieldColor;
  material.opacityNode = fres.add( flow.mul( 0.25 ) ).mul( shieldAlpha );
  ```

- **红线**：护盾大面积加法叠加，进入 bloom 后容易超过 10% 高亮屏占比。护盾 emissive 默认不进 bloom，只让受击涟漪那一圈进。
- **WebGL 对照**：`ShaderMaterial`，或 CSM 写 `csm_FragColor` / `csm_UnlitFac`（另见 G 组的 lejrimostfa、cortiz2894 仓）。

#### R4 软粒子（N6 烟尘、雾 · N1 命中烟团 · N3 落地扬尘）
- **TSL 主线**：`material.opacityNode = softParticles({ opacity: base, distance: 0.5–1, contrast: 2 })`，来自 `three/addons/tsl/utils/SoftParticles.js`。需要 `depthWrite:false`，渲染器会自动提供 `viewportDepthTexture`（不透明 pass 的深度拷贝）。
- **坑**：r187 只按透视相机计算（§5）。正交相机项目必须用 HEAD 版或自己补正交分支。
- **WebGL 对照**：three.quarks 软粒子（ADR）；或者手动用 `DepthTexture` 加 `ShaderMaterial` 计算 `linearizeDepth` 差值。

#### R5 扭曲热浪（N4 燃烧光环 · N6 熔岩、沙漠 · N7 大招蓄力空气扭曲）
- **TSL 主线（物体级）**：在透明网格上采样已渲染的不透明场景。`colorNode = viewportSharedTexture(screenUV.add(noiseOffset))`，`noiseOffset = mx_noise_vec3(vec3(uv*6, t*2)).xy*0.01*strength`（`viewportSharedTexture` 在 r187 的命名**待核**）。
- **TSL 主线（后处理级）**：把扭曲量通过 MRT 写进 `distortion` 通道（vec2），outputNode 里 `scenePassColor.sample(screenUV.add(distortionTex.xy))`。不增加 pass，和 R9b 屏幕冲击波共用同一套「UV 偏移合成器」。
- **红线**：扭曲幅度 ≤0.01 UV，范围限定在局部；全屏抖动会晕。
- **WebGL 对照**：postprocessing 自定义 Effect 的 `mainUv`；three.js `Refractor`；react-postprocessing `Water`（`factor`）。

#### R6 描边（N8 拾取或交互高亮 · N12 选中 · S2/S3 漫画轮廓）
- **反向外壳（每个物体）**：克隆网格，`MeshBasicNodeMaterial({ side: BackSide })`，`positionNode = positionLocal.add(normalLocal.mul(thickness))`。要恒定像素宽度就写 `vertexNode` 在裁剪空间外推（drei Outlines 的 `thickness/size*w*2`）。硬边模型先做 `toCreasedNormals` 或平滑法线。
- **后处理选中描边**：`outline(scene, camera, { selectedObjects, edgeThickness, edgeGlow })`，用 `visibleEdge`/`hiddenEdge` 自己组合颜色（`OutlineNode.js:20-40`）。开销高，见 2.2 P5。
- **像素描边（S1）**：P7，自写 4 邻域 ID 比较。
- **WebGL 对照**：drei `<Outlines>`；pmndrs `OutlineEffect`；three `OutlinePass`；gkjohnson Sobel / PixelOutline。

#### R7 UV 流动（N6 水、瀑布、传送门、岩浆 · N4 中毒雾流 · N3 法阵旋转）
- **TSL 主线**：`texture(tex, uv().add(vec2(0, time.mul(speed))))`，纹理设 `wrapS/T = RepeatWrapping`。噪声版照 tslfx 瀑布：`mx_fractal_noise_vec3(vec3(uv.x*scale, uv.y - t*speed, z)).x`，经 `step` 阈值切出卡通泡沫，多层取 `max`（`waterfall.ts:187-215`）。
  - 极坐标流动用 tornado 的 `toRadialUv(uv, multiplier, rotation, offset)`，做法阵、旋涡、传送门（`tornado.html:68-80`）。
  - 斜向流动用 `toSkewedUv`。
- **WebGL 对照**：`texture.offset` 动画；`ShaderMaterial`。

#### R8 噪声火焰（N4 燃烧 · N6 火把篝火 · N2 火球）
- **TSL 主线（贴图版，推荐移动端）**：照官方 flames。`SpriteNodeMaterial` + `spherizeUV(uv,10)` + 拉伸 + voronoi 和 perlin 噪声纹理滚动 + 渐变色带纹理查色 + `billboarding({horizontalRotation:true})`；卡通版用 `step(0.01, shape)` 硬切（`flames.html:108-190`）。
- **TSL 主线（程序版）**：`mx_fractal_noise_float` 或 tslfx 的 `dotNoiseFn`（只用三角函数），不需要纹理，但更耗 ALU。
- **WebGL 对照**：`ShaderMaterial`，或 three.quarks 的精灵序列帧。

#### R9 冲击波环（N1 重击 · N3 落地、AOE · N7 大招爆发）
- **R9a 网格环（物体级，推荐默认）**：用 tslfx 的 `shape()` 或 `impact()`，地面贴片或公告板。半径 `t^0.5`（`impact.ts:53`），粗细从 1 收到 0，颜色从白过渡到主题色，用 easeOutCubic（`shape.ts:82-90,99-110`）。时长：小档 0.15–0.25 s，重档 0.3–0.45 s（参考 timing 表的 0.12/0.45 归一化段）。
- **R9b 屏幕扭曲（后处理级，自写，移植 pmndrs）**：

  ```js
  // 自写示意（未实跑）；算法移植自 pmndrs__postprocessing/src/effects/glsl/shock-wave.frag:14-28（Zlib）
  const swC = uniform( vec2( 0.5 ) ), swR = uniform( - 0.2 ), swW = uniform( 0.2 );
  const swMax = uniform( 1 ), swAmp = uniform( 0.05 ), swSize = uniform( 1 ), aspect = uniform( 1 );
  const shockUV = Fn( ( [ p ] ) => {
  	const d = p.mul( vec2( aspect, 1 ) ).sub( swC.mul( vec2( aspect, 1 ) ) );
  	const dist = d.length().mul( swSize );
  	const band = dist.greaterThan( swR ).and( dist.lessThan( swR.add( swW ) ) );
  	const cs = float( 1 ).sub( cos( dist.sub( swR ).mul( TWO_PI ).div( swW ) ) ).mul( 0.5 );
  	const ext = swMax.add( swW );
  	const decay = max( ext.sub( dist.mul( dist ) ), 0 ).div( ext );
  	return select( band, p.sub( d.mul( cs ).mul( swAmp ).div( max( dist, 1e-4 ) ).mul( decay ) ), p );
  } );
  renderPipeline.outputNode = scenePassColor.sample( shockUV( screenUV ) ); // CPU 侧照 update() 推进 swR、投影 swC
  ```

  - 多个冲击波可以用 uniform 数组循环（上限 4）累加偏移。
  - 和 bloom 合用时，bloom 应该采样同一个偏移后的 UV，否则辉光会和扭曲错位。也可以接受错位：bloom 半分辨率加模糊，肉眼不明显。
- **WebGL 对照**：pmndrs `ShockWaveEffect`（`explode()`）；react-postprocessing `<ShockWave>`。

#### R10 SDF 爆点 / 花瓣四散（N1 命中火花 · N9 碎裂 · N8 拾取爆星）
- **TSL 主线**：tslfx `impact()` 或 `scatter()`。`vesicaCount` 取 5–10，seed 每次命中随机（`blending.tsx` 示例在 time>1 时重新随机 seed）。预设按风格选色：Smash 橙、Void Blast 紫、Cherry Blossom 粉（`new-impact.tsx:14-49`）。
- **WebGL 对照**：精灵序列帧（G1 组像素仓），或 three.quarks 的爆发发射器。

#### R11 时间轴合成（N1/N7 多段演出）
- **TSL 主线**：每层一个 `{startAt, duration}`（相对总时长 0–1），外部按 `clamp((T - start)/dur, 0, 1)` 写每层的 `time`，0 或 1 时 `visible = 0`（`timing.tsx:24-33`）。整体变速只改总时长，顿帧时让 T 暂停，子弹时间时降低 T 的推进速度。
- 这个模式应该成为 `game-vfx-add` 的标准「特效时间轴」数据结构，并和打击感七通道的顿帧节拍对齐。

#### R12 卡通阈值（S2/S3/S7 风格层）
- 统一手法：噪声或渐变经 `step(th, x)` 二值化（tslfx 瀑布、flames 的 flame2），颜色分 2–3 档（`floor(x*n)/n` 或渐变纹理最近邻采样），描边见 R6。S1 再叠加时间量化 `floor(t*12)/12`（12 fps 抽帧）。

#### R13 compute 粒子（N1 大量火花 · N3 范围击飞 · N6 雨雪 · N7 万剑类）
- **TSL 主线**：`instancedArray(N,'vec3')` 加 `Fn().compute(N)`，渲染侧 `SpriteNodeMaterial.positionNode = buf.toAttribute()`，`sprite.count = N`（`webgpu_compute_particles.html:74-143`）。冲击用 `computeHit`（见 1.2）。雨雪碰撞用俯视正交相机生成高度 RT（`rain.html:79-88,143-160`）。
- **budget**：只进 H 档；WebGL2 回退待测，atomic 不可用。

#### R14 公告板火苗 / 光点（N6 · N8 · N4）
- `billboarding({horizontalRotation:true})`（柱状火苗、雨丝），`SpriteNodeMaterial`（全向）。drei Sparkles 的 `0.05/d - 0.1` 星点光晕可以直接写成 `opacityNode`。

### 2.2 后处理对照表

开销栏：「全屏次数」指每帧额外的全屏 quad 或场景渲染次数（按 r187 = HEAD 的节点源码数出）。风险等级：高 = 默认参数就可能违反红线；中 = 参数调大才违反；低 = 基本不涉及亮度。

| 编号 | 效果 | WebGPU 主线节点（three r187） | WebGL 对照库（默认值） | 主线默认参数 → 建议值 | 开销（全屏次数） | 光污染风险 |
|---|---|---|---|---|---|---|
| P1 | Bloom（全屏） | `bloom(node, strength, radius, threshold)`（`BloomNode.js`） | pmndrs `BloomEffect`（threshold 1.0, smoothing 0.03, intensity 1.0, radius 0.85, levels 8）；three `UnrealBloomPass` | 1 / 0 / 0 → **不推荐全屏用法** | 12 次（半分辨率起） | **高**：threshold 0 等于全屏都参与 bloom |
| P1s | 选择性 Bloom | `pass.setMRT(mrt({output, emissive}))` + `bloom(emissivePass, s, r, th)` | pmndrs `SelectiveBloomEffect`（多一次深度 pass） | 建议 strength 0.4–0.8，radius 0.2–0.5，threshold 0.6–0.9（emissive 通道亮度） | 12 次 + MRT 附件 | 中：要限制 emissive 面积 |
| P2 | 色差 | `chromaticAberration(node, strength=1, center=null, scale=1.1)` | pmndrs `ChromaticAberrationEffect`（offset (1e-3,5e-4), radialModulation false, modulationOffset 0.15） | 1.0 → 受击脉冲 0.3–0.6，持续 ≤150 ms；常驻 ≤0.15 | 0（输入是 pass 纹理时）/ +1 RTT | 低（不改亮度）；会造成眩晕感 |
| P3 | RGB 偏移 | `rgbShift(node, amount=0.005, angle=0)` | three `RGBShiftShader` | 0.005 → 受击 0.002–0.004，按受击方向设 angle | 0 / +1 RTT | 低 |
| P4 | 屏幕冲击波 | **没有官方节点**，用 §2.1 R9b 自写 | pmndrs `ShockWaveEffect`（speed 2, maxRadius 1, waveSize 0.2, amplitude 0.05） | amplitude 0.03–0.06，speed 3–4 | 0（同一个输出 shader） | 低；amplitude >0.1 会晕 |
| P5 | 选中描边 | `outline(scene, camera, {selectedObjects, edgeThickness=1, edgeGlow=0, downSampleRatio=2})` | pmndrs `OutlineEffect`（edgeStrength 1, visible 0xffffff, hidden 0x22090a, xRay true, resolutionScale 0.5）；three `OutlinePass` | edgeGlow 默认 0；脉冲 ≤1 Hz | 2 次场景渲染 + 约 5 个 quad | 低；`edgeGlow` 脉冲 >3 Hz 违规 |
| P6 | 像素化 + 明暗描边 | `pixelationPass(scene, camera, pixelSize=6, normalEdge=0.3, depthEdge=0.4)` | three `RenderPixelatedPass`（同样默认 0.3/0.4）；pmndrs `PixelationEffect`（granularity 30，只量化 UV） | pixelSize 3–6（按目标分辨率 320–480 宽换算） | 场景渲染降到 1/pixelSize²，**反而更省** | 低 |
| P7 | 像素级精确描边 | 自写（gkjohnson PixelOutline 4 邻域 ID 比较，MRT `outlineId`） | gkjohnson `PixelOutlinePass`（thickness 1, opacity 1） | thickness 1 个美术像素 | +4 次采样（同一 shader），MRT 附件 | 低 |
| P8 | Sobel / 漫画线 | `sobel(node)`（颜色）；深度和法线边缘复用 P6 内部算法 | gkjohnson `SobelOutlineShader`（深度、法线 bias，pow 4） | — | 0 / +1 RTT | 低 |
| P9 | 残影 / 余像 | `afterImage(node, damp=0.96)` | three `AfterimagePass`（damp 0.96） | 0.96 → 冲刺残影 0.80–0.88，只作用于角色层 | 2 个 quad + 1 张历史 RT | 中：全屏余像加高亮物体会拖出长光带 |
| P10 | 动态模糊 | `motionBlur(input, velocity, numSamples=16)` + MRT `velocity` | realism-effects `MotionBlurEffect`（intensity 1, jitter 1, samples 16）；gkjohnson 逐物体（samples 15） | 8–16 次采样；只在 H 档开 | 0 个额外 quad，16 次采样 + velocity 附件 | 低 |
| P11 | 体积光 / 径向模糊 | `godrays(depth, camera, light)`（60 步，0.5 分辨率）；`radialBlur(tex, {center, weight .9, decay .95, count 32, exposure 5})` | pmndrs `GodRaysEffect`（samples 60, density 0.96, decay 0.9, weight 0.4, exposure 0.6） | radialBlur 的 exposure 5 偏亮，建议 1–2；大招冲刺用 count 16 | godrays 重；radialBlur 32 次采样 | **中到高**：exposure 高时整屏泛白 |
| P12 | 暗角 / CRT / 胶片 | `vignette(color, intensity .4, smoothness .5)`、`scanlines(color, .3, 240, 0)`、`barrelUV(.1)`（CRT.js）；`film(input, intensity)` | pmndrs `VignetteEffect`（offset .5, darkness .5）；`ScanlineEffect`；`NoiseEffect` | 低血量暗角 0.3–0.5（不闪烁，或 ≤1 Hz 呼吸） | 0 | 低；滚动扫描线（speed>0）要防频闪 |
| P13 | PS1 复古 | `retroPass(scene, camera, {affineDistortion})` | 无直接对照 | 默认 0.25 分辨率 | 降分辨率渲染，更省 | 低 |
| P14 | 故障 / 撕裂 | **没有官方节点**，自写（行列 UV 翻转 + 扰动） | pmndrs `GlitchEffect`（delay 1.5–3.5 s, duration 0.6–1.0 s, strength 0.3–1.0, columns 0.05, ratio 0.85, SPORADIC）；three `GlitchPass`（每 120–240 帧大故障一次） | 持续 ≤150 ms，1 s 内 ≤1 次 | 0 | **高**：CONSTANT_WILD 或高频触发违反「每秒闪光 ≤3 次」 |
| P15 | 镜头光斑 | `lensflare(node, {threshold .5, ghostSamples 4, ghostSpacing .25, ghostAttenuationFactor 25, downSampleRatio 4})` | pmndrs 无（react-postprocessing 有 `LensFlare`） | threshold 提到 0.8 以上 | 1/4 分辨率多次采样 | 中：鬼影叠加亮斑 |
| P16 | 水墨 / 油画（Kuwahara） | **没有官方节点**，自写 | react-postprocessing `KuwaharaEffect`（radius 4, sectorCount 8，开销随 radius 线性增长） | radius 3–4 | 每像素 8 扇区 × r² 次采样，**很重** | 低 |
| P17 | 转场 | `transition(a, b, mixTex, ratio, threshold, useTexture)`（TransitionNode） | three `RenderTransitionPass` | — | +1 个场景 RT | 中：转场过程中不要全白 |

**链路建议（主线）**：

```text
pass(scene,camera) ──setMRT{output, emissive[, velocity][, outlineId][, distortion]}
  output ──(UV 偏移合成：P4 冲击波 + R5 扭曲，都在 sample 的 UV 上)──┐
  emissive ─ bloom(P1s) ─────────────────────────────────────────────┤ add
                                                                     ├─ P2/P3（受击脉冲，直接采样 pass 纹理，避免 RTT）
                                                                     └─ P12 暗角 → 输出
```

### 2.3 拖尾和刀光对比

| 编号 | 方案 | 后端 | 朝向 | 宽度和渐隐 | CPU / GPU 负担 | 适用 | 出处 |
|---|---|---|---|---|---|---|---|
| T1 | **TSL 双点刀光带**（自写）：每帧采剑柄和剑尖两个世界坐标写进环形顶点缓冲（N 个采样 × 2 个顶点）；`opacityNode` 用年龄 `attribute('aAge')` 的 `(1-a)^2` 乘横向剖面 `sin(π·uv.y)` | WebGPU + WebGL2 回退 | 世界空间，贴合剑身平面 | 年龄控制渐隐；尾部可以把两点向中线收缩（照 TrailRenderer 向节点中心收缩的思路） | CPU 每帧写 2 个点（约 64 个顶点），GPU 一个 draw | **N5 刀光首选**（G1/G2/G9） | 思路综合自 MeshLine 布局、TrailRenderer 节点年龄 |
| T1+ | T1 加子步插值：低帧率或快速挥砍时，在相邻两帧之间用 Catmull-Rom 补 2–4 个采样 | 同上 | 同上 | 同上 | CPU 略增 | 重武器大弧斩、60 fps 以下 | 自写 |
| T2 | `Line2` + `Line2NodeMaterial` 粗线 | WebGPU（three 自带） | 屏幕空间，恒定像素宽度 | 支持虚线；渐隐要自定义 | 低 | N2 弹道、激光、锁定线、N8 引导线 | ADR §3.3 |
| T3 | three.quarks/webgpu trail 渲染模式 | WebGPU + WebGL2 | 粒子尾迹 | 由粒子寿命控制 | 中 | N2 魔法弹尾迹、N10 冲刺粒子尾 | ADR（G1/G2 组拆） |
| T4 | compute 写顶点带（linkedparticles 模式：compute 把四边形顶点写进 `StorageBufferAttribute`，几何直接用它当 position） | **仅 WebGPU** | 任意 | 在 compute 里算 | GPU | 大量尾迹（弹幕 G7 上千发子弹尾巴） | `linkedparticles.html:179-214,273-312` |
| T5 | `afterImage` 全屏余像 | WebGPU + WebGL2 | — | `damp` 指数衰减 | 2 个 quad + 历史 RT | N10 冲刺残影（要分层，只对角色 pass 用） | `AfterImageNode.js:199-208` |
| T6 | 网格残影：每隔 2–3 帧克隆角色姿态（`SkinnedMesh` 冻结骨骼，或用烘焙好的静态网格），材质设菲涅尔 + 透明度随寿命衰减，最多 3–5 个 | WebGPU + WebGL2 | 世界空间 | 每个残影的 opacity 线性衰减 | 每个残影多一次 draw | N10 冲刺、闪避（魂类、动作） | 通用做法 |
| W1 | MeshLine（`advance()` 环形 + 屏幕空间 miter） | **仅 WebGL** | 屏幕空间 | `widthCallback`、visibility | 低 | WebGL 对照 | `THREE.MeshLine.js:282-308,497-524` |
| W2 | drei `<Trail>`（meshline，`length*10` 点，每帧 `setPoints`） | **仅 WebGL** | 屏幕空间 | `attenuation(w)`、`decay`、`stride`、`interval` | 每帧重算全部属性 | WebGL 对照（R3F） | `Trail.tsx:27-87,159-162` |
| W3 | TrailRendererJS（截面 × 节点环，按 ID 插值头尾色并收缩） | **仅 WebGL**，**无协议** | 世界空间（可朝向运动方向） | 头尾色 + 收缩 | GPU 插值 | 只借鉴思路 | `js/TrailRenderer.js`（只描述） |
| W4 | drei `TrailTexture`（canvas 指针轨迹纹理） | 纹理型（CanvasTexture 在 WebGPU 下也能用） | 纹理空间 | maxAge 750 ms | CPU canvas 绘制 | N8 指针或触摸拖尾、地面拖痕 | `TrailTexture.tsx:58-68` |

**刀光要点（写给 add 和 eval）**：
- 刀光宽度只取剑身前 60–100%（剑柄端收窄），避免糊住角色剪影。
- 持续 4–8 帧（67–133 ms）就淡出。
- 颜色用主题色的低饱和亮版，只有中心细线进 emissive。
- 屏占比：单次刀光弧面积 ≤ 屏幕 5%（和 10% 高亮红线分开统计）。
- 像素风（S1）：刀光带的顶点吸附到像素网格（`floor(clip.xy*res/pixelSize)`），alpha 用 Bayer 4×4 抖动代替半透明。

---

## 3 写进四个技能的落点

### 3.1 game-vfx-brief（风格对应的 shader 和后处理组合）

| 风格 | 物体级配方 | 后处理组合（主线） | 禁忌 / 提示 |
|---|---|---|---|
| S1 像素 / 低分辨率 | R12（`step` + 时间量化 12 fps）、R10（SDF 爆点量化）、R9a 网格环（硬边）、R1 溶解（量化 uv 后加 Bayer 抖动） | **P6** pixelationPass（pixelSize 4–6）+ **P7** 像素描边；可选 P12 扫描线；**不用全屏 bloom**（会糊掉像素） | 半透明改成抖动；刀光顶点吸附到像素网格 |
| S2 卡通 toon | R12、R6 反向外壳描边、R7（tslfx 卡通水）、R8 flame2 硬边版、R10 | P1s 小强度 bloom（strength ≤0.5）、P4 冲击波、可选 P8 | 色阶 2–3 档；描边宽度跟着镜头距离变化 |
| S3 日式赛璐璐 | R12（两档色阶 + 高光块）、R6 描边、R10（Smash / Cherry Blossom 预设）、R9a 白环 | P1s（threshold 0.8）、P2 受击脉冲、P4、可选 Halftone（WebGL 对照，TSL 需自写） | 白环只闪 2–4 帧；集中线不铺满全屏 |
| S4 写实 / PBR | R4 软粒子、R5 热浪、R8 贴图火焰、R13 compute 雨雪、R2 发热色闪（不用纯白） | P1s 小强度、P10 动态模糊（H 档）、P11 godrays（演出）、P15 镜头光斑（threshold ≥0.8） | 闪白改成发热的橙红色，强度更低 |
| S5 东方水墨 / 仙侠 | R1 溶解（墨散，边缘深色不发光）、R7 墨流 UV、R10 花瓣（Cherry Blossom）、R3 法盾菲涅尔（低饱和） | P16 Kuwahara（自写，H 档）、P12 暗角、P1s 只给金色法相细线 | 发光以金线、细环为主，避免大块高亮 |
| S6 科幻霓虹 / 赛博 | R3 护盾、R7 扫描流动、R9a 霓虹环、T2 激光 | P1s（这一风格最依赖 bloom，必须选择性）、P3 RGB 偏移、P14 故障（≤150 ms，1 s 内 ≤1 次）、P12 扫描线 | 最容易超 10% 高亮红线，emissive 面积要预算 |
| S7 低多边形 / 极简 | R12、R9a、R10（几何化花瓣）、平直着色 | P13 retroPass（PS1 风）或不加后处理；P6 加大 pixelSize 作为可选风格 | 少用粒子，多用几何形 |
| S8 暗黑 / 哥特 | R1 溶解（灰烬、血雾）、R4 软粒子烟、R8 暗色火焰（渐变色带改成暗红） | P12 暗角（常驻 0.3–0.5）、P1s 只给血色或魂火、P2 低血量脉冲 | 高亮稀少，可以作为点睛 |

### 3.2 game-vfx-add（TSL 配方；WebGL 对照另起一节）

**主线章节结构建议**：
1. **配方接口规范**（照 tslfx）：`export const fxName = (uniforms = {}, options = {}) => ({ uniforms, nodes: { colorNode, opacityNode?, emissiveNode?, positionNode? } })`。`time` 归一化到 0–1，颜色预乘 alpha，用 `pipe(blendAlpha, …)` 叠层，带 `options.instanceIndex` 时自动错相（`impact.ts:44-51`）。
2. **时间轴**：R11 的 `{startAt, duration}` 表和 `updateLayer()`，与 hit-feel 的顿帧共用一个全局 `T`。
3. **14 条配方**：R1–R14，每条给出 TSL 片段（自写示意，P2 实跑后定稿）和参数表，参数取值引用本笔记 §1 的默认值。
4. **后处理管线模板**：2.2 的链路图，提供 `buildPipeline({ bloom, shockwave, ca, pixel, outline, afterImage })` 开关式工厂，每个开关对应 2.2 的编号。
5. **拖尾**：T1 双点刀光（含子步插值）、T2 `Line2NodeMaterial`、T6 网格残影、T5 afterImage（只用于角色层）。
6. **vendoring 时打的补丁**：SoftParticles 用 HEAD 版 `depthToViewZ` 写法，或补正交分支；MotionBlur 用 HEAD 版的采样分布（§5）。

**WebGL 生态对照（另起一节）**：

| 主线 | WebGL 对照写法 | 出处与协议 |
|---|---|---|
| R1/R2 `colorNode`、`emissiveNode`、`opacityNode` | CSM `csm_DiffuseColor`、`csm_Emissive`、`csm_DepthAlpha` | CSM（MIT） |
| R6 反向外壳 `positionNode` | drei `<Outlines thickness screenspace angle>` | drei（MIT） |
| R9b TSL 冲击波 | `new ShockWaveEffect(camera, pos, {speed, maxRadius, waveSize, amplitude}).explode()` | postprocessing（Zlib，peer `three<0.188`） |
| P1s MRT emissive | `SelectiveBloomEffect(scene, camera, opts).selection.add(obj)` | postprocessing（Zlib） |
| P6 pixelationPass | `RenderPixelatedPass(pixelSize, scene, camera, {normalEdgeStrength, depthEdgeStrength})`；或 pmndrs `PixelationEffect(granularity)` | three（MIT）/ postprocessing（Zlib） |
| P5 outline | `OutlineEffect` / `OutlinePass` | 同上 |
| T1/T2 | `MeshLine` + `MeshLineMaterial`；drei `<Trail>` | MeshLine（MIT）/ drei（MIT） |
| P16 Kuwahara | react-postprocessing `<Kuwahara radius sectorCount>` | react-postprocessing（MIT） |

### 3.3 game-vfx-budget（pass 数、开销、分档开关）

**每帧额外全屏次数（以 1080p 为基准估算，0.5 分辨率的 quad 按 0.25 折算）**：

| 项 | 全屏次数（折算） | L 档（移动、集显） | M 档 | H 档 |
|---|---|---|---|---|
| 基础场景 pass + 输出 | 1 + 1 | ✔ | ✔ | ✔ |
| MRT emissive 附件 | 带宽 ×1.3 左右 | ✗（L 档用物体级发光，不走 bloom） | ✔ | ✔ |
| P1s bloom | 约 2.6（12 个 quad，0.5 分辨率起） | ✗ | ✔（`setResolutionScale(0.5)`） | ✔ |
| P4 冲击波、P2/P3 受击脉冲、P12 暗角 | 0（并进输出 shader） | ✔ | ✔ | ✔ |
| P6 pixelationPass | 场景降到 1/36（px=6） | ✔（S1 本身就省） | ✔ | ✔ |
| P7 像素描边 | +4 次采样 + MRT | ✔ | ✔ | ✔ |
| P5 OutlineNode | 2 次场景渲染 + 约 1.5 | ✗（改用 R6 反向外壳） | 只描 ≤3 个物体 | ✔ |
| P9 afterImage | 约 2 | ✗（改用 T6 ≤3 个残影） | ✔ | ✔ |
| P10 motionBlur | 16 次采样 + velocity 附件 | ✗ | ✗ | ✔ |
| P11 godrays | 60 步 × 0.25 | ✗ | 演出时临时开 | ✔ |
| P16 Kuwahara | 8 扇区 × r²（r=4 时约 128 次采样） | ✗ | ✗ | 演出时临时开 |
| R13 compute 粒子 | — | ✗（three.quarks 或 CPU 粒子） | ≤2 万 | ≤20 万（只限 WebGPU 后端） |
| R4 软粒子 | 每个粒子片元读一次深度 | ✗（不用软边，或用淡入） | ✔ | ✔ |
| linkedparticles 式 O(N²) | — | ✗ | ✗ | ✗（只作参考） |

**分档规则**：
- `renderer.backend.isWebGPUBackend === false` 时，不管选的哪一档，compute 都降到 M 档上限，atomic 类功能关闭（流体）。
- 后处理 pass 预算：L ≤2（场景 + 输出），M ≤6，H ≤12（不算 bloom 内部的 12 个 quad；bloom 整体按 1 项计）。
- `convertToTexture` 计数：display 节点不直接接 `pass` 纹理时，每个算 +1 RTT。budget 脚本可以扫描管线代码里 `rgbShift(`、`chromaticAberration(`、`afterImage(` 等调用的第一个参数是不是 `getTextureNode(...)`。
- overdraw：加法混合的粒子（tslfx 300 个实例、linkedparticles 8192 个）是移动端首要瓶颈。L 档同屏特效粒子 ≤500、公告板平均覆盖 ≤4 层。
- 噪声：程序噪声（`mx_fractal_noise_*`）每次大约相当于十几次 ALU 迭代，L 档统一换成 256² 噪声纹理（flames 示例的做法）。

### 3.4 game-vfx-eval（光污染风险、可观测指标）

**红线**：高亮屏占比 ≤10%、每秒闪光 ≤3 次、禁止全屏闪白。

**风险源（本组拆出）**：
1. **BloomNode 默认 threshold 0**，加上官方示例的阈值 0.1（tornado、linkedparticles）→ 必须检查 `bloom(` 的第 4 个参数 ≥0.6，且输入是 emissive MRT（静态扫描）。
2. **tornado 地面 emissive ×3**、linkedparticles 粒子 `pulse` 最高 ×11 亮度（`linkedparticles.html:152-158`）→ 自发光强度上限：HDR emissive ≤2.0（参照 tonemapping 前的线性值）。
3. **GlitchEffect CONSTANT_WILD / GlitchPass goWild** → 禁用；SPORADIC 的 duration 上限 0.15 s。
4. **ChromaticAberration 默认 strength 1**：屏幕边缘 R 和 B 分离约 2.2% + 0.5%，常驻会晕 → 常驻 ≤0.15，受击脉冲 ≤150 ms。
5. **afterImage damp 0.96** 加高亮物体，形成持续约 75 帧的光带（亮度衰减到 5% 要 `ln 0.05 / ln 0.96 ≈ 73` 帧）→ 冲刺残影 damp ≤0.88（约 23 帧）。
6. **R2 闪白**：每个物体每秒 ≤3 次全强度；全屏闪白一律禁止（hit-feel 已有规则，这里补「后处理链禁止整屏 `mix(color, white, k)`」的静态扫描）。
7. **radialBlur exposure 5** → ≤2。

**可观测指标（自动化采样）**：
- **采样方式**：每帧把 `renderPipeline` 的输出渲染到 64×36（或 128×72）的小 RT，`await renderer.readRenderTargetPixelsAsync(...)` 读回，在 CPU 上统计。r187 这个异步读回 API 的名称**待核**。只在 eval 模式开启。
- **E-HL 高亮屏占比**：tonemap 之后亮度 `Y = 0.2126R + 0.7152G + 0.0722B`，`Y > 0.8` 的像素比例，滑动窗口内峰值 ≤10%，均值 ≤5%。
- **E-FL 闪光次数**：相邻帧平均亮度差 `|ΔY_mean| ≥ 0.1`，且较暗一帧的 `Y < 0.8`，计为一次跳变；一对相反方向的跳变算一次闪光；任意 1 s 窗口内 ≤3 次（参照 WCAG 2.3.1 的一般闪光阈值，按全屏统计偏严）。
- **E-WF 全屏闪白**：任意一帧 `Y_mean > 0.9`，或 `Y > 0.95` 的像素比例 ≥50% → 直接不通过。
- **E-RED 红色闪**：饱和红 `R > 0.8 且 G,B < 0.2` 的像素比例跳变 ≥20% → 警告（WCAG 红闪条款）。
- **E-PASS**：Inspector 或 `renderer.info` 统计的每帧 render 调用次数和 compute 调用次数，对照 3.3 的档位上限。
- **E-TRAIL**：刀光 mesh 的屏幕投影面积（包围盒近似）≤5%，持续 ≤133 ms。
- **静态扫描清单**：`bloom(` 第 4 个参数；`GlitchMode.CONSTANT_WILD`；`chromaticAberration(` strength >0.5 且常驻；`afterImage(` damp >0.9；`radialBlur` exposure >2；display 节点的输入不是 pass 纹理（RTT 计数）。

---

## 4 矩阵覆盖

图例：单元格写配方编号（R / P / T，见 §2）；「—」表示本组仓没有直接素材。

**新增编码提议**：
- **S9 复古低保真 3D（PS1/N64）**：`RetroPassNode` 正好对应，介于 S1 和 S7 之间。
- **N12 选中 / 可交互高亮**：描边类（R6/P5/P7）的主要用途，和 N8 的拾取爆星性质不同。

### 4.1 S × N

| S \ N | N1 命中 | N2 投射物 | N3 AOE | N4 状态 | N5 刀光 | N6 环境 | N7 大招 | N8 拾取 / UI | N9 溶解 | N10 冲刺 | N11 格挡 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| S1 像素 | R10 量化、R2、P6 | T2 吸附像素 | R9a 硬环 | R12 色阶 | T1 吸附像素 + 抖动 | R7 量化、P6 | R11 + P4 小幅 | P7 描边、R14 | R1 + Bayer | T6 抖动残影 | R2 色闪 |
| S2 卡通 | R10、R2、P4 | T2、R8 硬边 | R9a、R7 极坐标 | R8 flame2、R3 | T1 硬边 | R7 卡通水 | R11、P1s 小 | R6 外壳描边 | R1 硬边 | T6 | R3 硬边菲涅尔 |
| S3 赛璐璐 | R10 Smash、R9a 白环、P2 | T2 | R9a、R11 | R12 两档 | T1 + 中心细线 emissive | R7 | R11 + P1s + P4 | R6、P5 | R1 | P9 角色层 | R2 白闪（≤4 帧） |
| S4 写实 | R4 烟、R13 火花、R2 暖色 | T3 粒子尾 | R13 冲击、R4 扬尘、P4 | R5 热浪、R8 贴图 | T1 + 软渐隐 | R13 雨雪、R4 雾 | P11、P15、P10 | R14 | R1 灰烬 | P10、T6 | R3 能量盾 |
| S5 水墨仙侠 | R10 花瓣、R1 墨散 | T1 剑气（细） | R7 法阵（极坐标） | R3 低饱和法盾 | T1 墨色（不发光） | R7 墨流、R10 落花 | P16 + P1s 金线 | R14 | R1 墨散 | T6 淡墨残影 | R3 |
| S6 霓虹赛博 | P3、R9a 霓虹环、P14 ≤150 ms | T2 激光 | R9a、R7 扫描 | R3 护盾 | T1 + P1s | R7 广告流光 | P1s + P3 + P4 | R6 霓虹描边、P5 | R1 数字溶解（量化噪声） | P9 | R3 六边形盾 |
| S7 低多边形 | R9a、R10 几何花瓣 | T2 | R9a | R12 | T1 平直 | R7 | R11 | R6 | R1 碎块（几何） | T6 | R2 |
| S8 暗黑哥特 | R4 血雾、R2 暗红闪 | T3 魂火尾 | R4、R9a 暗环 | R8 暗火、R5 | T1 暗色 | R4 烟、R8 暗火把 | P12 暗角 + P1s 魂火 | R14 | R1 灰烬 | T6 | R3 暗盾 |

### 4.2 G × N

| G \ N | N1 | N2 | N3 | N4 | N5 | N6 | N7 | N8 | N9 | N10 | N11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| G1 动作 / ARPG | R2+R10+P4（重档） | T3 | R9a+R13 冲击 | R8/R3 | **T1+T1+** | R7/R8 | R11+P4+P1s | R14 | R1 | T6/P9 | R3+R2 |
| G2 魂类 / 斜俯视 | R2（克制）、R4 | T3 | R9a 地面环（R4 正交相机注意 §5） | R8 | T1 | R4 雾 | R11 | P5/R6 | R1 灰烬 | T6 翻滚残影 | R2 弹反闪 + P4 小幅 |
| G3 MOBA / 俯视多人 | R10（小）、R2 | T2 弹道 | R9a 技能圈 + R7 极坐标（预警） | R3/R8 | T1（短） | R7 | R11 | P5 选中、R6 | R1 | T6 | R3 |
| G4 射击 FPS/TPS | R13 火花、R4 弹孔烟 | **T2 曳光弹**、T3 | P4+R13 | R5 | — | R13 雨雪 | P10/P11 | P5 敌人描边 | R1 | P10 | R3 |
| G5 回合 / 卡牌 | R10+R11（演出） | T2 | R9a | R12/R3 | T1 | R7 | R11+P1s | R14、R6 卡牌描边 | R1 卡牌烧毁 | — | R3 |
| G6 休闲 / 超休闲 | R10、R2 | T2 | R9a | R12 | T1 | R7 | R11 | R14+R10 爆星 | R1 | — | — |
| G7 弹幕 / STG | R10（小）、R13 | **T4 大量尾迹**、T2 | R9a 炸弹环 + P4 | R3 | — | R7 背景卷轴 | R11 + P4（炸弹） | R14 | R1 | T6 | R3 擦弹盾 |
| G8 塔防 / RTS | R10（小）、R2 | T2 | R9a+R13 | R3/R8 | — | R13 天气 | R11 | **P5/R6 选中**（P7 像素） | R1 | — | R3 |
| G9 平台 / 横版 | R10、R2、P4 小 | T2 | R9a | R12 | T1（2D 平面内） | R7 视差水 | R11 | R14 | R1 | T6/P9 | R2 |

---

## 5 疑点与待核（特别是 HEAD 与 r187 的 API 差异）

### 5.1 HEAD（`4ac024e`）与 r187（`456a78f`）的实测差异

以下都用 `gh api ...?ref=r187` 拉取原文后 `diff --strip-trailing-cr` 得出，r187 和 HEAD 之间相隔 403 个提交。

1. **`storage()` 签名**：r187 是 `storage(value, type = null, count = 0)`（`src/nodes/accessors/StorageBufferNode.js:396`），count 为 0 时自动取 `value.count`（`:54-80`）；HEAD 是 `storage(value, type = null)`（`:337`），去掉了 count。
   - 结论：**省略 count 的写法在两边都能用**，主线统一不传 count，或者用 `instancedArray`。HEAD 的 linkedparticles 已经去掉了第 3 个参数（`linkedparticles.html:126-127,210,273-274`）。
2. **`depthToViewZ(depth, near, far, camera)` 是 HEAD 新增的**（`ViewportDepthNode.js:342`）；r187 只有 `perspectiveDepthToViewZ` 和 `orthographicDepthToViewZ`，需要自己选。
   - 影响 `SoftParticles.js`：r187 第 47 行写死透视换算，**正交相机下软粒子会算错**；HEAD 已修。
   - 影响 `OutlineNode.js`：r187 用 if/else 分别处理两种相机，结果正确，只是写法不同。
   - 处理：vendoring r187 时，自写 `softParticlesOrtho`，或在 SoftParticles 里按 `camera.isOrthographicCamera` 分支（Fn 的 builder 参数里能拿到 camera，**待 P2 实跑**）。
3. **`MotionBlur.js` 采样修正**：r187 用中心样本初始化，再循环 i=1..N（共 N+1 次，偏移 `i/(N-1)-0.5`，分布不对称）；HEAD 改为 i=0..N-1 对称分布在 `[-0.5, 0.5]·velocity`（`MotionBlur.js:19-28`）。r187 的模糊会偏向速度正方向。**vendoring 时建议换成 HEAD 版本这一段**（MIT，可以直接拷贝）。
4. **`GodraysNode.js`**：HEAD 把阴影的 viewZ 换算从 `perspectiveDepthToViewZ` 改成 `orthographicDepthToViewZ`（`:413`）。平行光阴影相机是正交的，**r187 的 godrays 在平行光下体积光位置有误**。如果要用，打补丁或改用 `radialBlur`。
5. **`GTAONode.js`**：HEAD 去掉了 `sampleCenterDepth`（gather 取 min/max，原本用来防止半分辨率下的条带），改成别的实现，`thickness` 的文档语义也重写了。和打击感无关，只记一笔。
6. **只有 HEAD 有、r187 没有**：`tsl/display/ReprojectedBeautyNode.js`、`tsl/utils/HierarchicalHashedWeyl.js`、`tsl/utils/traceLinear.js`、`objects/Impostor.js`。r187 的 `tsl/display` 有 49 个文件，HEAD 50 个，只多了 ReprojectedBeautyNode。**技能里不能引用这几个**。
7. **只是改名（不影响功能）**：BloomNode、AfterImageNode、OutlineNode 的 RT 和 quad 调试名；compute 节点的 `setName` 文案（如 `'Update Particles'` → `'Linked Particles / Update'`）；snow 示例的地面材质 `MeshStandardMaterial` → `MeshStandardNodeMaterial`。
8. **逐行一致（可以放心用 HEAD 行号引用）**：`ChromaticAberrationNode.js`、`RGBShiftNode.js`、`PixelationPassNode.js`、`SobelOperatorNode.js`、`radialBlur.js`、`FilmNode.js`、`RetroPassNode.js`、`webgpu_tsl_vfx_flames.html`、`webgpu_tsl_vfx_tornado.html`、`webgpu_particles_soft.html`、`webgpu_compute_particles.html`、`webgpu_particles.html`。
9. 没有逐个 diff 的：`CRT.js`、`LensflareNode.js`、`TransitionNode.js`、`DotScreenNode.js`、`GaussianBlurNode.js`、`SSRNode.js`、`Lut3DNode.js` 等，引用前要补一次 diff。
10. `RenderPipeline` 和 `Inspector`：HEAD 示例全部用 `new THREE.RenderPipeline(renderer)` 和 `renderer.inspector = new Inspector()`。flames 示例两版完全一致，说明 r187 也已经有 `Inspector`，和 ADR「r183 起 PostProcessing 改名为 RenderPipeline」一致。

### 5.2 其他待核

1. **NodeMaterial 的阴影遮罩属性**：溶解（R1）要让阴影同步镂空，TSL 用 `castShadowNode`、`maskNode` 还是 `alphaTestNode` 就自动生效，r187 的确切行为待 P2 实测。
2. **`viewportSharedTexture`**（R5 物体级热浪）在 r187 的导出名称和行为（是否要求透明队列）待核。
3. **`readRenderTargetPixelsAsync`**（eval 采样）在 r187 WebGPURenderer 上的签名，以及在 WebGL2 回退后端是否可用，待核。
4. **compute 在 WebGL2 回退后端的表现**：`webgpu_compute_particles` 没有判断后端；fluid 用了 atomic，WebGL 不支持；linkedparticles 直接 throw。ADR 已列为 P2 冒烟项，这里补充：**用 compute 写 `StorageBufferAttribute` 再当几何顶点（T4）在 WebGL2 下能否工作**，要单独测。
5. **drei `Outlines` 的 `screenspace` 语义**：注释说 screenspace=true 表示「宽度不随缩放变化」，shader 里 true 分支却是世界空间外推，false 分支才是裁剪空间恒定像素宽度（`Outlines.tsx:42-51,67`）。疑似命名和实现相反，移植时以 shader 实际行为为准。
6. **`positionNode` 与蒙皮的先后顺序**：反向外壳描边（R6）和 MeshDistort 移植到 SkinnedMesh 时，`positionNode` 是作用在蒙皮之前还是之后，待核。
7. **tslfx 的 `vertexIndex` 取模问题**（`grass.ts:209-211`）在 r187 是否还存在。
8. **tslfx 在 r187 上能否运行**：它钉 0.182，并对 `GPUShaderStage` 打了补丁，大概率只影响 SSR / Node 环境；r187 上 `Loop(uniform)` 的写法要实跑确认。
9. **MRT 给每个物体写不同 `outlineId`**（P7）的写法（`material.mrtNode` 还是全局 `mrt()` 加 per-object uniform）待核。
10. **ShockWave 移植**：原版 `difference` 已乘宽高比，再从未校正的 uv 里减，横纵会有轻微不一致。TSL 版要不要把偏移除回 `aspect`，看画面决定（建议除回去，让圆是正圆）。
11. **pmndrs PixelationEffect 和 three PixelationPassNode 不是一回事**：前者只量化 UV，仍以全分辨率渲染；后者真正降分辨率并加描边。brief 里要写清楚，不能混用名字。
12. **CSM 的 `availabilityMap`** 不匹配时是静默缺失（只打 console.error），WebGL 对照章节要提醒读者看控制台。
