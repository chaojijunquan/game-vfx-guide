# G3 粒子引擎与编辑器 拆解笔记

- 拆解日期：2026-12-08；拆解代理：G3（粒子引擎与编辑器）
- 范围：`_ref_/fx/` 下 8 个仓：`Alchemist0823__three.quarks`（主线，最深）、`creativelifeform__three-nebula`、`wass08__wawa-vfx`、`mustache-dev__Three-VFX`、`travisdmathis__plume`、`azakhary__nixie-fx`、`tigerabrodi__webgpu-vfx`、`jango-git__sparcoon-editor`
- 方法：每仓先用 CodeGraph（`codegraph_explore`，projectPath 指向仓目录）找入口符号与调用链，再用 Read / Grep 补 README、文档、JSON 预设和字符串常量。**没有执行仓内任何文件，没有 npm install，没有构建。** 仓内 README / CLAUDE.md / AGENTS.md / skills 一律当被分析材料，不照做。
- 引用格式：`仓简称/相对路径:行号`。仓简称：quarks / nebula / wawa / tvfx（Three-VFX）/ plume / nixie / wgvfx（webgpu-vfx）/ sparcoon。8 个仓协议文件均为 MIT 文本（见 `_ref_/fx/README.md`；nebula 的 LICENSE.md 首行是 `Copyright (c) 2018 a-jie & rohan-deshpande`，正文为 MIT 许可条款），引用片段每段 ≤15 行并注明出处即可。
- 标注约定：**[源码]** = 读源码确认；**[文档]** = 只在 README / docs 里写着，源码未逐行核对；**[推断]** = 由源码推出、未实测，放第 5 节待核。

---

## 0 摘要（最重要的 10 条洞见）

1. **three.quarks 的 WebGPU 入口只换了「画」，没换「算」**：`three.quarks/webgpu` 只把 `BatchedRenderer` 换成 TSL 节点材质版（`WebGPUBatchedRenderer`），粒子模拟仍是 CPU 上逐粒子 JS 循环（`ParticleSystem.update`），每帧把粒子写进交错缓冲上传 GPU（每粒子 48–64 字节）。所以它的上限是 **CPU 模拟 + 上传带宽**，不是 GPU。几万粒子以上的大群体（雨、雪、星尘、万剑）要另走 TSL compute。[源码] quarks/packages/three.quarks/src/webgpu/index.ts:1-25、ParticleSystem.ts:966-1058
2. **three.quarks 没有「最大粒子数」**：README 和全部示例都写 `maxParticle: 100`，但 `ParticleSystemParameters` 根本没有这个字段，构造函数不读它，是个**静默失效的参数**；粒子数组和批缓冲都是「不够就翻倍」无限增长。预算闸门必须由 `VFXDirector` 自己做（限发射率、限 burst、限并发实例）。[源码] quarks/.../ParticleSystem.ts:712-779（无 maxParticle）、BaseSpriteBatch.ts:103-127（expandBuffers 翻倍）
3. **three.quarks 的随机数无法注入**：quarks.core 里约 80 处直接调用 `Math.random()`（分布在 28 个文件：生成器、形状、行为、burst 概率、Simplex 噪声构造），没有 seed / rng 参数。唯一可行的 `rng_vfx` 隔离办法是在 quarks 的**构造 / 克隆 / 每帧 update 期间临时替换 `Math.random`**，结束后恢复；或者玩法侧绝不用 `Math.random`。[源码] quarks.core/src/functions/IntervalValue.ts:19-22、ParticleSystem.ts:1093
4. **确定性做得最好的是 three-nebula 与 nixie-fx，思路可直接照搬到 `rng_vfx`**：nebula 用「系统种子 → `hashSeed(系统种子, 发射器序号)` → `hashSeed(发射器种子, 出生序号)`」三级派生，每个粒子一条独立 mulberry32 流，随机性与更新顺序无关，可寻址；nixie 把每个粒子出生时抽一个 seed 存进实例数据，之后全部用「出生数据 + 年龄 + seed」解析求值，因此能 `seek(t)`（重置后按 1/60 固定步重放）。[源码] nebula/src/math/rng.ts:20-50、nebula/src/emitter/Emitter.ts:792-803、nixie/src/runtime/three/effectInstance.ts:292-314
5. **GPU 侧随机：整数哈希比 `sin` 哈希可靠**：Three-VFX 与 webgpu-vfx 用 TSL `hash()`（`fract(sin(x)*43758.5453)` 一类，Three-VFX 的 CPU 回退也照抄成 `Math.sin`），不同 GPU 的 `sin` 精度不同，跨设备不可复现；nixie 的 GPU 发射器用 uint 位运算哈希（xor-shift-multiply），位运算在各家 GPU 上结果一致。`rng_vfx` 的 GPU 版应选整数哈希。[源码] tvfx/packages/core-vfx/src/webgl-fallback/hash.ts:6-9、nixie/src/runtime/three/gpu/emitter.ts:75-81
6. **`VFXDirector` 最好的蓝本是 plume 的 `Manager`**：`register(id, factory)` 注册预设 → `preload(id, n)` 预建并预编译 → `spawn(id, {position, quaternion, scale, intensity, parent, follow, lod})` 从对象池取实例 → `tick(dt, camera)` 统一驱动（可选固定步长）→ 死亡后自动回池（每预设池上限 `maxPoolPer=8`，全局并发 `maxActive=128`，超限 `spawn` 返回 null）。LOD 按距离把强度线性衰减到 0、包围球视锥剔除，所有活跃系统的 compute 合并成**每帧一次** `computeAsync`。[源码] plume/packages/plume/src/manager.ts:146-182、265-306、363-405
7. **降档的经验数字来自 sparcoon**：三档质量 High / Medium / Low，粒子出生数 100% / 60% / 30%，低档排序更稀、不投影；对象可标「只在 Medium 以上 / 只在 High 出现」，**省掉整个对象比减粒子更省**；降档时应**降尺寸或透明度而不是放大粒子去补面积**，因为粒子主要贵在填充率（overdraw）。[文档] sparcoon/README.md「Quality levels」
8. **「高亮屏占比 ≤10%」可以直接量**：sparcoon 的 overdraw 视图把特效着色器改成「每片元写 1/255」，加法混合累加后回读，得到 `fragments`（总片元）、`covered`（被覆盖像素）、`max`（单像素最大层数）。`covered / (w*h)` 就是屏占比，`fragments / covered` 是平均叠层。eval 技能可原样借这个做法（WebGPU 下用 TSL 输出常量色 + 加法混合）。[源码] sparcoon/src/render/overdrawShader.ts:8-16、overdrawPass.ts:136-150
9. **两种池化哲学，选型要分清**：(a)「共享粒子池 + 轻量发射器」——wawa、Three-VFX：一个命名粒子系统一块固定容量环形缓冲，任意多个发射器往里写，满了覆盖最旧的，草稿调用数恒为 1；(b)「整套系统实例池」——plume、quarks（加载一次 JSON 再 `clone()`）：每次 spawn 拿一整套多发射器实例，生命周期清楚，但实例多了 draw call 和 compute 派发跟着涨（quarks 靠「相同材质设置自动合批」缓解）。命中火花、受击碎屑这类高频同质特效适合 (a)；大招、法阵这类多层组合适合 (b)。
10. **WebGPU 的「首帧卡顿」要专门治**：WebGPU 首次用到某个管线要现场编译 WGSL（plume 注释里说 WGSL→MSL 编译可达「数帧到数秒」）；quarks 0.18 让同类批共用一份节点图，50 个不同批的建批时间从 329–373 ms 降到 97–111 ms。`VFXDirector` 必须在载入期 `warmup`：每个预设各建一份、挂进场景、`renderer.compileAsync` 后真渲一帧再回池。[源码] plume/.../manager.ts:184-253；[文档] quarks/CHANGELOG.md:17

---

## 1 逐仓卡片

### 1.1 three.quarks（Alchemist0823__three.quarks）——主线库

**来源与协议**：<https://github.com/Alchemist0823/three.quarks>，HEAD `9d0445c`，`three.quarks@0.18.0`，MIT（`Copyright (c) 2019 Forrest Sun`）。可引用片段、可作依赖。注意 `packages/quarks.examples/public/textures/` 里有 `cfxr smoke cloud x4.png`、`cfxr spikes impact.png`、`cfxr stretch trait.png`，文件名前缀像 Unity 商店资源包 Cartoon FX Remaster，**协议不明，不要 vendoring 这些贴图**（见第 5 节）。

**技术栈**：TypeScript；lerna 单仓 6 个包：
- `quarks.core`：与渲染无关的数学、行为（Behavior）、发射形状、值生成器（零依赖）
- `three.quarks`：three.js 绑定，含 WebGL 批渲染器、`/webgpu` 子入口、JSON 加载器
- `quarks.r3f`：React Three Fiber 组件
- `quarks.nodes`：实验性节点式 VFX，带**原生 WebGPU**（不是 three 的 WebGPURenderer）compute 渲染器
- `quarks.examples` / `quarks.playground`：示例与沙盒
- peer：`three >=0.182.0`；仓内测试已升到 three 0.187.0（CHANGELOG 0.18.0）

**架构（CodeGraph 调用链）**：

```
BaseBatchedRenderer.update(delta)                 three.quarks/src/BaseBatchedRenderer.ts:198
 ├─ for 每个已登记系统: ParticleSystem.update(delta)  ParticleSystem.ts:966
 │    ├─ 祖先不是 Scene → dispose() 并返回             :969-976
 │    ├─ prewarm（looping 且 prewarm）递归 duration*60 次 :987-993
 │    ├─ delta 截断到 0.1 s                             :995-997
 │    ├─ emit() → spawn(count)                          :1066 → :804
 │    │    └─ 每粒子：各生成器 startGen/genValue → emitterShape.initialize → behaviors[j].initialize
 │    ├─ emitterShape.update；behaviors[j].frameUpdate；behaviors[j].update(粒子)  :1009-1017
 │    ├─ 积分 position += velocity*delta*speedModifier；age += delta          :1018-1038
 │    └─ 死亡粒子与末尾交换、particleNum--、派发 particleDied 事件             :1048-1057
 └─ for 每个批: VFXBatch.update()（CPU 把粒子写进交错实例缓冲）
```

- 合批：`addSystem` 用 `BaseBatchedRenderer.equals` 比较「材质 side / blending / blendSrc / blendDst / blendEquation / premultipliedAlpha / transparent / depthTest / 材质 type / alphaTest / **map 贴图对象同一性** / renderMode / blendTiles / soft 三参数 / uTile / vTile / instancingGeometry / renderOrder / layers」，全相同就进同一个 `VFXBatch`（= 1 个 draw call）。[源码] BaseBatchedRenderer.ts:104-128、142-160
- 发射器对象：`ParticleEmitter extends Object3D`（`type='ParticleEmitter'`），持有 `system`；场景树里挂的是发射器，批渲染器（也是 Object3D）另外 `scene.add`。
- WebGPU：`webgpu/index.ts` 重导出全部 `three.quarks`，只把 `BatchedRenderer` 别名成 `WebGPUBatchedRenderer`，**一行 import 切换**。`createBatch` 按渲染模式建 `WebGPUSpriteBatch`（billboard / 竖直 / 水平 / 拉伸 / mesh）或 `WebGPUTrailBatch`。[源码] webgpu/WebGPUBatchedRenderer.ts:41-53
- 事件：`emitEnd` / `destroy` / `particleDied`。[源码] quarks.core/src/IParticleSystem.ts:93-98
- 插件：`loadPlugin({id, initialize, emitterShapes, behaviors})` 往全局注册表 `EmitterShapes` / `BehaviorTypes` 里加类型，JSON 加载时按 `type` 字符串反查。[源码] quarks.core/src/Plugin.ts:4-29

**能力清单**：
- 渲染模式 6 种：`BillBoard=0`、`StretchedBillBoard=1`、`Mesh=2`、`Trail=3`、`HorizontalBillBoard=4`、`VerticalBillBoard=5`。[源码] VFXBatch.ts:22-47
- 发射形状：Point / Sphere / Hemisphere / Cone / Circle / Donut / Rectangle / Grid / MeshSurface（网格表面发射在 three.quarks 包内）
- 行为 21 个：ApplyCollision、ApplyForce、ApplySequences、ChangeEmitDirection、ColorBySpeed、ColorOverLife、EmitSubParticleSystem、ForceOverLife、FrameOverLife、GravityForce、LimitSpeedOverLife、Noise、OrbitOverLife、Rotation3DOverLife、RotationBySpeed、RotationOverLife、SizeBySpeed、SizeOverLife、SpeedOverLife、TurbulenceField、WidthOverLength
- 值生成器：ConstantValue、IntervalValue、PiecewiseBezier、Gradient、ColorRange、RandomColor、RandomColorBetweenGradient、RandomQuatGenerator、AxisAngle、Euler、Vector3Function……
- 子发射器：`EmitSubParticleSystem`，模式 `Death / Birth / Frame`，带 `emitProbability`。[源码] quarks.core/src/behaviors/EmitSubParticleSystem.ts:7-11、53-61
- 碰撞：`ApplyCollision` 只调用外部注入的 `PhysicsResolver.resolve(pos, normal)`，库本身不做场景碰撞。[源码] ApplyCollision.ts:5-16、31-35
- 软粒子：WebGL 下需要深度预渲染 + `setDepthTexture`；WebGPU 下默认读 `viewportDepthTexture()`（three 在第一个透明物体绘制前复制一次深度），也可 `setDepthTexture`。拖尾（Trail）**不支持**软粒子。[源码] webgpu/WebGPUBatches.ts:227-228 `options.softParticles = false`
- 帧动画：`uTileCount / vTileCount / startTileIndex / blendTiles`（双纹理采样帧混合）、`FrameOverLife` / `ApplySequences`
- 光照网格粒子：WebGPU 下 `MeshStandardMaterial` / `MeshPhysicalMaterial` 转成 `ParticleMeshStandardNodeMaterial` / `ParticleMeshPhysicalNodeMaterial`
- JSON：`QuarksLoader extends ObjectLoader`，读编辑器（quarks.art）导出的 JSON；`QuarksUtil` 提供 `addToBatchRenderer / play / stop / pause / restart / endEmit / setAutoDestroy`（都会递归子发射器）。[源码] QuarksLoader.ts:48-93、QuarksUtil.ts:11-89
- Unity Shuriken：README 写「Import particle systems from Unity's Shuriken system」，仓内**没有 Unity 解析代码**；示例 `explosionDemo.js` 读的是「Unity Exported」的 `ps.json`，转换在外部（编辑器 / 导出插件）。可确认的只有：多个行为的参数语义按 Unity 对齐过（CHANGELOG 0.10.x「match unity」）、ColorSpaceMode 注释提到「quarks editor / Unity exports」。[源码] quarks.examples/explosionDemo.js:9、40-43

**关键参数与默认值**（`ParticleSystem` 构造函数，[源码] ParticleSystem.ts:712-779）：

| 参数 | 默认 | 备注 |
|---|---|---|
| `duration` | 1 | 秒 |
| `looping` | true | 一次性特效务必显式 `false` |
| `prewarm` | false | 递归模拟 `duration*60` 步，长 duration 会卡首帧 |
| `autoDestroy` | false | 发射结束且粒子清空后 `dispose()` |
| `startLife` | `ConstantValue(5)` | |
| `startSpeed` | `ConstantValue(0)` | |
| `startSize` | `ConstantValue(1)` | |
| `startColor` | 白色 (1,1,1,1) | |
| `emissionOverTime` | `ConstantValue(10)` | 粒子/秒 |
| `emissionOverDistance` | `ConstantValue(0)` | 粒子/米 |
| `emissionBursts` | `[]` | `{time, count, cycle, interval, probability}`；**cycle / interval 只序列化、`emit()` 不执行**（见第 5 节） |
| `shape` | `SphereEmitter()` | |
| `worldSpace` | false | 局部空间：粒子随发射器移动 |
| `renderMode` | BillBoard | |
| `softParticles` / `softNearFade` / `softFarFade` | false / 0 / 0 | 开软粒子必须同时设两个距离，否则 `1/(far-near)` 除零 |
| `renderOrder` | 0 | 参与合批键 |
| `onlyUsedByOther` | false | 只当子发射器模板 |

WebGPU 性能档（[源码] webgpu/PerformanceProfile.ts:67-124）：

| 开关 | desktop | mobile |
|---|---|---|
| `softParticles` | true | **false**（读深度会迫使 tile GPU 把深度解析回内存、拆分渲染通道） |
| `frameBlending` | true | true |
| `fastColorDecode` | false | true（无 pow 的多项式 sRGB 解码，误差 ≤0.3%） |
| `halfFloat` | false | false（float16 打包省 25–38% 上传，但桌面 Chrome 上转换 CPU 开销更大） |
| `colorSpaceMode` | `'webgl-compatible'` | 同左 |
| `initialSpriteCapacity` | 1000 | 256（翻倍增长） |
| `initialTrailCapacity` | 10000 | 4096 |
| 推荐 `pixelRatio` | `min(dpr, 2)`、antialias、high-performance | `min(dpr, 1.5)`、无 AA、low-power |

`target: 'auto'` 用 `navigator.userAgentData.mobile` / UA 正则 / iPadOS 触点数判断移动端。[源码] PerformanceProfile.ts:52-62

**性能数据**（仓内只有基准场景定义，**没有提交实测数字**）：
- 基准矩阵（`benchmark.js` 的 `DEFAULT_MATRIX`）：billboard 1 万 / 5 万；stretched 2 万；光照 mesh 5000；trail 400 条 × 30 段；软粒子 3000 + 400 个不透明网格；50 个不同贴图的批（1 万粒子）；另测 WebGPURenderer 的 WebGL2 回退后端 5 万 billboard。每帧拆成 sim / fill / submit / gpu 四段计时。[源码] quarks.examples/benchmark.js:1-11、420-437
- 上传量：sprite 批每粒子每帧 48–64 字节；WebGPU 拖尾每个轨迹点 48 字节存储缓冲记录，顶点着色器展开，比 WebGL 版少约 3 倍上传。[文档] README「Data layout」、CHANGELOG:16
- 建批：50 个不同批从 329–373 ms 降到 97–111 ms（同类批共享节点图与着色器）。[文档] CHANGELOG:17
- `QuarksCompositor`（WebGL 一致混合）多两次全屏 pass。[源码] webgpu/QuarksCompositor.ts:23-48

**确定性**：不能注入种子。
- `GeneratorMemory` 设计本身是好的：每粒子一个数组，出生时生成器 `startGen` 抽一次随机数存槽位，之后每帧 `genValue` 读回，同一粒子终生同一个随机样本，且所有生成器按固定顺序调用。[源码] quarks.core/src/functions/GeneratorMemory.ts:1-49
- 但抽样本身是 `Math.random()`：

```ts
// quarks/packages/quarks.core/src/functions/IntervalValue.ts:19-22（MIT）
    startGen(memory: GeneratorMemory) {
        this.indexCount = memory.length;
        memory.push(Math.random());
    }
```

```ts
// quarks/packages/three.quarks/src/ParticleSystem.ts:1089-1101（MIT）
        while (
            emissionState.burstIndex < this.emissionBursts.length &&
            this.emissionBursts[emissionState.burstIndex].time <= emissionState.time
            ) {
            if (Math.random() < this.emissionBursts[emissionState.burstIndex].probability) {
                const count = this.emissionBursts[emissionState.burstIndex].count.genValue(this.memory, this.time);
                emissionState.isBursting = true;
                emissionState.burstParticleCount = count;
                this.spawn(count, emissionState, emitterMatrix);
                emissionState.isBursting = false;
            }
            emissionState.burstIndex++;
        }
```

- `TurbulenceField` 和 `Noise` 在**构造时**就 `new SimplexNoise()`（默认用 `Math.random` 初始化置换表），`TurbulenceField` 构造函数里还用 `Math.random()` 设时间偏移。所以替换 `Math.random` 必须覆盖：JSON 加载 / `clone()` / 每帧 `update`。[源码] quarks.core/src/behaviors/TurbulenceField.ts:11、22-24、Noise.ts:27
- quarks.core 自己的 `MathUtils.seededRandom` 是全局种子（`let _seed = 1234567`），库内其他地方不用它。[源码] quarks.core/src/math/MathUtils.ts:6、131-137

**值得借鉴的写法**：
1. 一行切 WebGPU（下游代码不用写两套）：

```ts
// quarks/packages/three.quarks/src/webgpu/index.ts:12-25（MIT）
import {WebGPUBatchedRenderer} from './WebGPUBatchedRenderer';

export * from 'three.quarks';
export * from './ParticleNodes';
export * from './ParticleNodeMaterials';
export * from './PerformanceProfile';
export * from './WebGPUBatches';
export * from './WebGPUBatchedRenderer';
export * from './QuarksCompositor';

/**
 * WebGPU batch renderer (alias of {@link WebGPUBatchedRenderer}).
 */
export const BatchedRenderer = WebGPUBatchedRenderer;
```

2. 运行时切档不丢模拟状态：`setProfile({target:'mobile'})` → `rebuildBatches()` 拆掉所有批、按系统重新 `addSystem`、立刻 `batch.update()` 回填，下一帧不空。`VFXDirector.setTier()` 可以直接调它。[源码] WebGPUBatchedRenderer.ts:59-89
3. 可见性只看 `emitter.visible`，并复用内部数组避免每帧分配。[源码] VFXBatch.ts:103-121
4. `QuarksCompositor` 解决「WebGPU 线性空间混合 vs WebGL sRGB 空间混合」的观感差：场景（含不透明粒子）→ 色调映射 + sRGB 编码到 8 位目标 → 透明粒子在显示空间混合（深度测试在着色器里做）→ 拷到画布。只在需要与旧 WebGL 版像素一致时用。[源码] QuarksCompositor.ts:23-48、101-142

**坑与限制**：
- **自动销毁陷阱**：`update` 发现发射器祖先不是 `Scene` 就 `dispose()`（从批里删掉）。所以对象池**不能**用「从场景移除」来休眠实例，要么留在场景里 `visible=false + pause()`，要么回池前先 `batchRenderer.deleteSystem`，取出时再 `addSystem`。[源码] ParticleSystem.ts:969-976
- `visible=false` 只省绘制，**模拟照跑**（`BaseBatchedRenderer.update` 无条件调每个系统的 `update`）；要省 CPU 必须 `pause()`。[源码] BaseBatchedRenderer.ts:198-205
- 批 `frustumCulled = false`，库内**没有视锥剔除和距离 LOD**，要 `VFXDirector` 自己做。[源码] VFXBatch.ts:81
- 批内**不做深度排序**（BaseSpriteBatch 无排序逻辑），NormalBlending 的半透明烟雾互相穿插会有前后错；加法混合不受影响。烟雾类要么用加法 / 预乘、要么拆 renderOrder。[源码] BaseSpriteBatch.ts（grep 无 sort）
- WebGPU 下自定义材质只继承 `map / alphaTest / 混合状态 / side / USE_COLOR_AS_ALPHA`，sprite 材质 `lights=false`、`fog=false`，**用户的 ShaderMaterial / 自定义 TSL 节点不会带过去**。要给粒子加溶解、扭曲等 TSL 效果，需继承 `WebGPUBatchedRenderer` 覆写 `createBatch`（或继承 `WebGPUSpriteBatch.rebuildMaterial` 改 `colorNode`）。[源码] WebGPUBatches.ts buildMaterialOptions、ParticleNodeMaterials.ts:161-179
- `EmitSubParticleSystem.emit` 每次 `new Matrix4()`，高频死亡子发射（烟花）会产生 GC 压力。[源码] EmitSubParticleSystem.ts:63-67
- 示例里 `clone(true)` 每次 spawn 都新建对象（行为、生成器全复制），没有内置对象池。
- 渲染中途改 `layers` 要手动 `neededToUpdateRender = true`。[源码] ParticleSystem.ts:475-482
- 移动端档默认关软粒子：在 `target:'auto'` 下手机上烟雾贴地会出硬边，要么接受、要么 `softParticles:true` 显式打开并承担 tile 解析代价。
- three r187 的 CubeTexture 未加载完就绑定会触发 WebGPU 校验错误，库内已绕开（先不绑 envMap，加载完再重建）。[源码] WebGPUBatches.ts rebuildMaterial 注释

**矩阵坐标（自带示例覆盖）**：示例文件：muzzleFlash（G4·N2）、explosion（N7/N1，Unity 导出）、trail（N5）、subEmitter（N1→N9 链式）、softParticle（N6 烟）、turbulence（N6）、followObject（N2/N10 跟随）、meshMaterial（S4/S7 网格粒子）、billboard、alphaTest、customBlending、emitterShape、sequencer（帧动画）、nodeBasedVFX；r3fDemo：FireParticles、SmokeParticles、SparkParticles、MagicOrb、Fountain（N6/N1/N3）。风格以 S4 写实、S2 卡通贴图为主。

---

### 1.2 three-nebula（creativelifeform__three-nebula）

**来源与协议**：<https://github.com/creativelifeform/three-nebula>，HEAD `1264b62`，`three-nebula@13.3.0`，MIT 条款（版权 a-jie & rohan-deshpande，2018）。可引用。

**技术栈**：TypeScript（老项目已迁移），vite 构建，vitest；`three@0.185.1` 测试；`three-nebula/webgpu` 子入口（需 three r167+）。

**架构（CodeGraph）**：`System.update(delta)`（src/core/System.ts:384）→ 倒序遍历 `emitter.update(d)`（src/emitter/Emitter.ts:830）→ `generate` / `integrate` / 死亡粒子 `pool.expire(particle.reset())`（src/core/Pool.ts:106）→ 派发 `PARTICLE_DEAD`、`SYSTEM_UPDATE`。渲染器是观察者：`onParticleCreated / onParticleUpdate / onParticleDead / onSystemUpdate`。
- 初始化器（Initializer）：Body、BodySprite、Life、Mass、Position、Radius、Rate、Rotation、Texture、Velocity（Radial / Polar / Vector）
- 行为（Behaviour）：Alpha、Attraction、Collision、Color、CrossZone、CurlNoise、Force、Gravity、RandomDrift、Repulsion、Rotate、Scale、Spring、Vortex
- 区域（Zone）：Point / Line / Sphere / Box / Cone / Cylinder / Disc / Ring / Mesh / Screen
- 渲染器：`SpriteRenderer`（每粒子一个 `THREE.Sprite`，**每粒子一个 draw call**）、`MeshRenderer`（每粒子一个网格，带池）、`RibbonRenderer`、`CustomRenderer`、GLSL `GPURenderer`（Desktop / Mobile，`gl_PointSize` 点精灵）、WebGPU `GPURenderer`（`SpriteNodeMaterial` 实例四边形，单 draw call，多贴图 potpack 打包成图集）
- 发射器层级：`childNodes`、`trigger`（birth / death / spawn）、`inherit {position, rotation, scale}`、`orphanPolicy`（父粒子死了子发射器 detach 继续排空还是一起死）

**能力清单**：JSON 实例化（`System.fromJSONAsync(json, THREE)`，先等贴图加载完；同步 `fromJSON` 已弃用）；生命周期钩子 `system.emit({onStart, onUpdate, onEnd})` 返回 Promise；`FollowEmitter` 跟鼠标；固定步长 `tick(realDt)`；种子 `setSeed`。

**关键参数与默认值**：`DEFAULT_SYSTEM_DELTA = 0.0167`、`DEFAULT_MAX_SUB_STEPS = 6`（src/core/constants.ts:125、134）；GPURenderer `DEFAULT_MAX_PARTICLES = 10000`（src/renderer/GPURenderer/common/ParticleBuffer/constants.ts:2）；`SystemJSON = {preParticles, integrationType, emitters[]}`（src/core/fromJSON.ts:122-126）；`Rate(new Span(particlesMin,particlesMax), new Span(perSecondMin,perSecondMax))`（src/initializer/Rate.ts:108-115）。

**性能数据**：无基准数字。结构性判断：CPU 模拟、每粒子是带行为数组的对象；`SpriteRenderer` / `MeshRenderer` 每粒子一个 Object3D，只适合几百粒子；量大必须用 GPURenderer（WebGPU 版每帧对每粒子做一次 `Map<string,number>` 查表写属性）。

**确定性**（本组最完整的实现，**直接作为 `rng_vfx` 设计模板**）：

```ts
// nebula/src/math/rng.ts:20-31（MIT）
export const mulberry32 = (seed: number): RNG => {
  let a = seed >>> 0;

  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
```

```ts
// nebula/src/emitter/Emitter.ts:795-803（MIT）
    // Deterministic identity + stream, derived from the emitter seed and a
    // monotonic spawn index (assigned before initializers run so they draw from
    // the particle's own seeded stream).
    const spawnIndex = this._spawnCount++;

    particle.id = `particle-${this.seed}-${spawnIndex}`;
    particle.rng = mulberry32(hashSeed(this.seed, spawnIndex));
```

- 种子层级：`System.seed`（默认 `randomSeed()`）→ `addEmitter` / `setSeed` 时 `emitter.reseed(hashSeed(systemSeed, index))` → 每粒子 `hashSeed(emitterSeed, spawnIndex)`；子发射器实例 `reseedFromParent(nodeId, parentParticleId)`，与数组位置无关。`hashSeed` 是 FNV-1a。[源码] rng.ts:40-57、Emitter.ts:196-221
- 所有区域、Span、ColorSpan、ArraySpan 都接受可选 `rng` 参数，不传才回退 `Math.random`；残留的 `Math.random` 只有 `Force.ts:65` 的 id 和 `Particle` 默认值。[源码] grep 结果
- `tick` 是实时驱动（固定步 + 累加器，最多 6 子步，超了丢弃欠账）；要逐字节复现请用 `update()` × N。README 的选法表：实时渲染用 `tick`，离线 / 测试 / 回放用 `update` × N，自有固定步游戏循环里用 `update(dt)` 不要嵌套两层累加器。[源码] System.ts:409-440；[文档] README「Determinism & seeding」

**值得借鉴的写法**：
- 上面的种子层级（让每个特效实例的随机流只取决于「谁、第几个」，不取决于更新顺序）。
- 「不要嵌套两层累加器」这条规则写进 add 技能。
- `sandbox/experiments/determinism/`：两套同种子系统并排锁步运行、实时比对状态摘要，一个「desync」按钮改种子立刻分叉。这是 eval 技能「确定性回归」的现成测试形状。[源码] sandbox/experiments/determinism/index.js:19-31

**坑与限制**：
- WebGPU `GPURenderer.slot()` 在空闲槽用完后 `freeSlots.pop()` 返回 `undefined`，没有上限保护，`highWater` / `instanceCount` 可能变成 NaN（[推断]，见第 5 节）。[源码] src/webgpu/GPURenderer/index.ts:146-159
- 发射器本身没有粒子上限，只有渲染器有。
- 只有 camera-facing 四边形（WebGPU 版），没有拉伸、mesh 的 WebGPU 批渲染。
- Sprite 尺寸语义：WebGPU 版是世界单位 `scale*radius`，GLSL 版是 `gl_PointSize` 像素，两者不能混用参数。[源码] src/webgpu/GPURenderer/index.ts 类注释

**矩阵坐标**：`sandbox/experiments/` 34 个、`sandbox/examples/` 16 个，相关的：blade-arc（N5）、rune-circle（N3）、meteor-strike（N2/N7）、summoning-vortex（N7/N3）、arcane-vortex（N3）、fireworks（N8/N7）、ember-storm / cauldron-smoke / spirit-wisps（N6）、cosmic-nebula（S6·N6）、ribbon-trails / ribbon-spiral（N5/N10）、`examples/EightDiagrams`（八卦，S5·N3）、SpriteRendererSnow（N6 天气）、MeshRendererCollision（N9 碎块）。

---

### 1.3 wawa-vfx（wass08__wawa-vfx）

**来源与协议**：<https://github.com/wass08/wawa-vfx>，HEAD `b280ce8`，MIT（© Wawa Sensei）。可引用。

**技术栈**：两个包 `wawa-vfx-vanilla`（原生 three）与 `wawa-vfx`（R3F，带 Leva 调试面板）；全局状态用 zustand vanilla store；渲染是 `InstancedMesh + ShaderMaterial`（GLSL），**仅 WebGLRenderer，没有 WebGPU / TSL 版**。

**架构（CodeGraph）**：
- `VFXParticlesCore(name, settings)`：建一块容量 `nbParticles` 的 `InstancedMesh`，在全局 store 里 `registerEmitter(name, this.emit)`。[源码] packages/vanilla/src/core/VFXParticlesCore.ts:70-119
- `VFXEmitterCore(emitterName, settings)`（是 Object3D）：`update(time, delta)` 按 `duration` 与 `nbParticles` 算本帧该发几个，用 `store.emit(name, rate, setupFn)` 回调式把每个粒子的出生参数交给粒子系统。[源码] VFXEmitterCore.ts:164-238
- `VFXParticlesCore.emit`：环形游标 `cursor` 写实例矩阵与 6 个实例属性，满了从 0 覆盖。`update(time)` 只更新 uniform，并用 `addUpdateRange` 只上传本帧写过的区段（处理环绕成两段）。[源码] VFXParticlesCore.ts:444-570

**能力清单**：渲染模式 billboard / stretchBillboard / mesh（自定义几何）；外观 Square / Circular；42 种缓动（Power1–4、Quad、Cubic、Quart、Quint、Sine、Expo、Circ、Back、Elastic、Bounce 的 in / out / inOut，加 linear）；`shadingHooks` 六个 GLSL 注入点（`customUniforms / customVaryings / vertexBeforeMain / vertexBeforeOutput / fragmentBeforeMain / fragmentBeforeOutput`）；spawnMode `time` / `burst`；`emitAtPos`；速度为负时倒放。[源码] types.ts:1-20、94

**关键参数与默认值**：粒子系统 `nbParticles=1000、intensity=1、renderMode=mesh、stretchScale=1、fadeSize=[0.1,0.9]、fadeAlpha=[0,1]、gravity=[0,0,0]、frustumCulled=true、easeFunction='easeLinear'、blendingMode=Additive、depthTest=true`；发射器 `duration=1、nbParticles=1000、spawnMode='time'、loop=false、delay=0、colorStart=['white','skyblue']、particlesLifetime=[0.1,1]、speed=[5,20]、size=[0.1,1]、startPositionMin/Max=±1、方向/旋转区间默认 0`。[源码] VFXParticlesCore.ts:81-96、VFXEmitterCore.ts:54-73。核心参数约 32 个 + 6 个着色钩子，README 宣称「40+」。

**性能数据**：无基准。结构优势：**粒子运动在顶点着色器里解析求值**（出生时刻、方向、速度、重力写死在实例属性里），CPU 每帧只改 uniform，上传只发生在出生时：

```glsl
// wawa/packages/vanilla/src/core/VFXParticlesCore.ts:216-234（MIT，GLSL 模板字符串内）
  float age = uTime - startTime;
  ...
  float progress = clamp(age / duration, 0.0, 1.0);
  ...
  vec3 gravityForce = 0.5 * uGravity * (age * age);
  ...
  offset += gravityForce;
```

（省略号处为原文中间行，见原文件。）代价是只能做「出生后无交互」的弹道（重力、缓动、旋转），做不了湍流、吸引子、碰撞。

**确定性**：发射器全部用 `Math.random()`（VFXEmitterCore.ts:76-82），无种子。但因为运动是「出生参数 + 时间」的纯函数，只要把发射器的随机数换成 `rng_vfx` 并由游戏传入 `time`（`update(time)` 接受外部时间），即可整段复现与暂停。

**值得借鉴的写法**：
- 「命名粒子池 + 任意多发射器」的解耦：一个火花池服务全场所有命中点，draw call 恒 1。
- 环形缓冲只上传脏区间（`clearUpdateRanges / addUpdateRange`）。
- 解析式运动 → 天然支持时间缩放（顿帧 / 子弹时间）：改 `uTime` 推进速度即可，粒子不需要逐帧模拟。

**坑与限制**：WebGL 专用（WebGPURenderer 不认 `ShaderMaterial`），**不能进主线**，只能当「解析式粒子」写法参考，主线要用 TSL 重写；容量满时静默覆盖最旧粒子（长寿命粒子可能被提前「吃掉」）；`emit` 回调里每粒子 `new THREE.Vector3`（VFXEmitterCore.ts:124）；全局 store 名字冲突只 `console.warn`。

**矩阵坐标**：demo（fire、fireworks、magic spells、custom geometry），在线 Wizard Game demo（G1 动作·N2 法术弹道·N1 命中）；示例组件 Basic、AlphaMap、CustomGeometry、Emitter、MultipleEmitters、Reverse、StretchedBillboard（N1 火花拉伸）。风格 S2 卡通 / S6 霓虹偏多。

---

### 1.4 Three-VFX（mustache-dev__Three-VFX）

**来源与协议**：<https://github.com/mustache-dev/Three-VFX>，HEAD `c553309`，MIT。可引用。

**技术栈**：`three/webgpu` + TSL compute；包：`core-vfx`（核心）、`r3f-vfx`（主推）、`vanilla-vfx` / `tres-vfx`（Vue）/ `threlte-vfx`（Svelte）（实验）、`debug-vfx`（调试面板 + 代码生成）；拖尾依赖 peer `makio-meshline`。

**架构（CodeGraph）**：`VFXParticleSystem`（core-vfx/src/particle-system.ts）
- `spawn(x,y,z,count,overrides)`（:580-619）：临时把 overrides 写进 uniform（`applySpawnOverrides`，用完 restore），设环形区间 `[spawnIndexStart, spawnIndexEnd)` 与 `spawnSeed`，然后 `renderer.computeAsync(computeSpawn)`；spawn 着色器对**全部 maxParticles 线程**判断「是否在区间内」。[源码] shaders/spawn.ts:27-47、352
- `update(delta)` → `runUpdate`（:640-719）：`computeAsync(computeUpdate)`（同样派发 maxParticles 线程，`lifetime>0` 才算）→ 可选 GPU 双调排序（距离 pass + 若干 bitonic pass，可隔 N 帧）→ 可选拖尾历史环形缓冲。
- WebGL 后端或「开了排序但 GPU 排序不可用」时整体切 CPU 模拟（`cpuSpawn / cpuUpdate` + CPU 基数排序），把类型化数组标脏上传。[源码] particle-system.ts:222-227
- `EmitterController`（core-vfx/src/emitter.ts）：发射器与粒子系统解耦，按名字找系统，`burst(count, pos, quat)` / `emit(...)`，支持 `localDirection` 与 `onEmit` 回调。

**能力清单**：形状 Point / Box / Sphere / Cone / Disk / Edge；重力、摩擦（带缓动）、湍流（curl noise：intensity / frequency / speed）、最多 4 个吸引子（point / vortex）、平面碰撞（bounce / friction / die / sizeBasedGravity）；Bezier 曲线（尺寸 / 不透明度 / 速度 / 旋转，烘成一张曲线纹理 R=size G=opacity B=velocity）；按速度拉伸（factor / maxStretch）；软粒子（`viewportDepthTexture`，`softDistance` 世界单位）；排序（`sortParticles`，GPU bitonic，`sortFrameInterval`）；几何体粒子 + BASIC / STANDARD / PHYSICAL 光照与完整 PBR 参数（含 transmission、iridescence）+ 阴影；meshline 拖尾（segments / width / taper 函数 / TSL opacity 回调 / fragmentColorFn）。[文档] README；[源码] shaders/update.ts:38-99、shaders/material.ts:183-194

**关键参数与默认值**：`maxParticles=10000`、`autoStart=true`、`delay=0`（0=每帧发）、`emitCount=1`、`size=[0.1,0.3]`、`fadeSize=[1,0]`、`fadeOpacity=[1,0]`、`appearance=GRADIENT`、`blending=NORMAL`、`side=DOUBLE`、`lifetime=[1,2]`、`speed=[0.1,0.1]`、`gravity=[0,0,0]`、`friction.intensity=0`、`emitterAngle=π/4`、`trail.segments=32 / width=0.1 / length=0.5s`、`softDistance=0.5`、`sortParticles=false`。[文档] README 表格

**性能数据**：无基准数字（README 只说「79% 全球 WebGPU 支持」）。结构性：每帧 update compute 与每次 spawn compute 的线程数都是 `maxParticles`，**成本跟容量走，不跟在场数走**；一帧多次 spawn = 多次 compute 派发。所以 `maxParticles` 要按特效实际峰值设，不要无脑 10000。[源码] shaders/update.ts:311、spawn.ts:352

**确定性**：

```ts
// tvfx/packages/core-vfx/src/particle-system.ts:593-601（MIT）
    const startIdx = this.nextIndex
    const endIdx = (startIdx + count) % this.normalizedProps.maxParticles

    u.spawnPosition.value.set(x, y, z)
    u.spawnIndexStart.value = startIdx
    u.spawnIndexEnd.value = endIdx
    u.spawnSeed.value = Math.random() * 10000

    this.nextIndex = endIdx
```

每次 spawn 只有**这一个** CPU 随机入口，粒子级随机全由 GPU `hash(slot + seed + 常数)` 派生。把这一行换成 `rng_vfx.next()*10000` 就能在同一设备上复现；跨设备仍不一致（sin 哈希，见摘要第 5 条）。

**值得借鉴的写法**：
- 「每次 spawn 一个种子、粒子随机全在 GPU 上由（槽位 + 种子）哈希」——CPU 侧零逐粒子工作，种子入口单一，好接 `rng_vfx`。
- `spawn(x,y,z,count,overrides)` 的「临时覆盖 uniform、派发后还原」模式：同一个系统发不同颜色 / 方向的粒子而不新建系统，`VFXDirector.spawn(id, params)` 的 params 可以照这个走。
- 调试面板调好参数后「复制生成代码」的工作流（debug-vfx/src/code-generation.ts）。

**坑与限制**：spawn / update 派发全容量；`update` 内部用 promise 合并 delta（`updateInFlight`），不是严格逐帧锁步；WebGL 回退时整套 CPU 模拟（大容量会掉帧）；拖尾需要额外 peer 依赖；vanilla 包标注实验性，主维护在 R3F 版。

**矩阵坐标**：r3f 示例 Boom（N1/N7 爆炸）、Witch-test（G1·N2 法术）、Player（角色绑定发射）、WobblySphere、WebGPUPostprocessing（配合 bloom）。偏 S6 霓虹、S2 卡通。

---

### 1.5 plume（travisdmathis__plume）

**来源与协议**：<https://github.com/travisdmathis/plume>，HEAD `7ec1d66`，`three-plume@0.1.1`（pre-1.0，API 会变），MIT。可引用。

**技术栈**：`three@^0.184` + `WebGPURenderer` + TSL compute（ESM only）；编辑器 `plume-editor` = Svelte 5 + @xyflow 节点图 + 实时 WebGPU 预览。

**架构（CodeGraph）**：
- `Manager`（packages/plume/src/manager.ts）：`register(id, def|factory)`（:146）、`unregister`、`preload(id,count)`（:169-182）、`warmup()`（:196-253）、`spawn(id, options)`（:265-306）、`tick(dt, camera)`（:316-334，可选固定步长 + `maxAccumulatedTime` 夹紧）、`_stepOnce`（LOD / 视锥 / tick / 回池 / 合并 compute）、`clear()`、`dispose()`。
- `System`：多个 `Emitter` 共用一个变换；`play / warmup / stopSpawning / hardStop / isAlive / setIntensity / setFollowPosition / tick / syncRender / dispose`。
- `Emitter`：SoA 存储缓冲；模块四类 `emitter_spawn`（CPU 决定本帧出生数：SpawnRate / SpawnBurst / SpawnFromEvents）、`particle_spawn`（往 spawn 内核贡献 TSL）、`particle_update`（往 update 内核贡献 TSL，可有 `beforeUpdate` 同步 uniform）、`render`。[源码] modules/module.ts:55-126
- 每帧内核顺序：reset 事件计数 → update（线程数 = `_aliveHighWater`）→ spawn（线程数 = 本帧出生数）→ 渲染模块的 postUpdate（拖尾历史、光源回读）→ 深度排序。[源码] emitter.ts:318-416

**能力清单**：形状发射、网格表面面积加权采样 / 体积拒绝采样（init-from-mesh）；力：drag、gravity、curl noise、vortex、point attractor、flowmap（贴图驱动速度）；碰撞：plane、sphere、**深度缓冲碰撞**（深度梯度重建法线，bounce / stop / kill）、**SDF 碰撞**；事件：粒子死亡原子追加事件，另一个发射器 `SpawnFromEvents` 在事件点出生（烟花、雨滴溅射）；渲染：sprite（sub-UV 帧动画）、instanced mesh、ribbon（每粒子历史缓冲）、beam（激光）、light-emission（粒子驱动点光源）；**follow**（每帧 `getPosition(out)` 采样骨骼 / 剑尖 / 枪口插槽，配合 `trail(...)` 做刀光）；每个渲染器 `textures: {base, mask,…}` + `colorNode: (ctx)=>vec4` 完整 TSL 片元控制；shader dump 导出全部 WGSL；种子确定性。

**关键参数与默认值**：`Manager` 的 `maxActive=128`、`maxPoolPer=8`、`globalIntensity=1`、`fixedTimestep` 未设（=变步长）、`maxAccumulatedTime=0.25`（[源码] manager.ts:130-139）；`SpawnFromEvents` 的 `perEvent=1`、`maxEventsPerFrame=64`；`DepthCollision` 的 `mode='bounce'`、`normal='depth-gradient'`、`restitution=0.5`、`friction=0.9`、`thickness=0.0005`（[源码] depth-collision.ts:93-101）；LOD `SystemCulling = {bounds, farFadeStart, maxDistance}`（[源码] manager.ts:56-63）。

**性能数据**：无数字；结构性：所有活跃系统的 reset / update / spawn 内核合并成**每帧 1 次** `computeAsync([...])`，GPU 提交次数与系统数无关（ribbon / light 的 postUpdate 和排序除外）。[源码] manager.ts:338-405

**确定性**：`def.seed` 给了就完全确定：CPU 侧 `RNG`（mulberry32，`u32 / next / range / rangeInt / 球面单位向量`）既驱动 spawn 模块的决策，又每次出生 `uSeedBase = rng.u32()` 喂 GPU；`play()` 时 seeded 发射器重置到初始种子；不给 seed 则 `Math.random()*0xffffffff` 起种。配合 `Manager.fixedTimestep` 可逐帧复现。[源码] math/rng.ts:5-38、emitter.ts:155-161、261-264、382-388

**值得借鉴的写法**：

```ts
// plume/packages/plume/src/manager.ts:265-272（MIT）
  spawn(id: string, options: SpawnOptions = {}): System | null {
    const input = this._prefabs.get(id);
    if (!input) return null;
    if (this._active.length >= this.maxActive) return null;

    const pool = this._getPool(id);
    const system = pool.pop() ?? this._createSystem(input);
```

```ts
// plume/packages/plume/src/manager.ts:370-384（MIT，节选 LOD 计算）
        const maxDist = entry.lod.maxDistance;
        if (maxDist !== undefined) {
          const fadeStart = entry.lod.farFadeStart ?? maxDist;
          if (dist >= maxDist) {
            lodScale = 0;
          } else if (dist > fadeStart && maxDist > fadeStart) {
            lodScale = 1 - (dist - fadeStart) / (maxDist - fadeStart);
          }
        }
        if (entry.lod.bounds !== undefined) {
          this._cullSphere.set(this._systemWorldPos, entry.lod.bounds);
          visible = this._frustum.intersectsSphere(this._cullSphere);
        }
      }
      sys.object3D.visible = visible;
```

```ts
// plume/packages/plume/src/emitter.ts:382-393（MIT）
      const spawnCount = Math.min(requested, this.buffer.capacity);

      if (spawnCount > 0) {
        this.uSpawnCount.value = spawnCount;
        this.uSpawnBase.value = this._ringHead;
        this.uSeedBase.value = this.rng.u32();
        this._ringHead = (this._ringHead + spawnCount) % this.buffer.capacity;
        if (this._aliveHighWater < this.buffer.capacity) {
          this._aliveHighWater = Math.min(this._aliveHighWater + spawnCount, this.buffer.capacity);
        }

        this._spawnKernel.count = spawnCount;
```

- `warmup()` 的做法（建实例 → 挂场景 → 先 compute 内核预编译 → 强制可见并把 InstancedMesh.count 设 1 → `compileAsync` → 真渲一帧 → 还原 → 回池），理由在注释里：只 `compileAsync` 不够，three 会按真实绘制状态延迟特化管线。[源码] manager.ts:196-253
- 强度（intensity）同时作为「LOD 衰减」与「全局亮度」乘子传到 spawn 与渲染：远处特效既少发又变暗，到 `maxDistance` 不再出生。这正好可以挂「闪光频率 / 高亮屏占比」红线的全局旋钮（`globalIntensity`）。

**坑与限制**：pre-1.0；`SpawnFromEvents` 每帧固定请求 `maxEventsPerFrame × perEvent` 个出生槽，不读回 GPU 事件数，环形头每帧照推进（[推断] 会空耗容量，见第 5 节）；`DepthCollision` 不能从 JSON 反序列化（需重新传深度贴图和相机）；视锥剔除只把 `visible=false`，模拟照跑；必须是 WebGPU 渲染器（WebGL2 回退后端能否跑 compute 见第 5 节；nixie 文档明确说 WebGPURenderer 的 WebGL2 回退**不能**跑 compute）。

**矩阵坐标**：编辑器图库 12 个预设：Arcane starburst（N3/N7）、Cinematic fire plume（N6）、Hero smoke bloom（N7/N9）、Black-hole galaxy（S6·N7）、Monsoon sheet（N6 天气）、Storm strike（N7 雷击）、Nova lances（N2）、Prismatic confetti burst（N8）、Dream snowfield（N6）、Crystal shatter（N9/N1）、Living ember lights（N6）、Finale fireworks（N8/N7）；playground：spawnExplosion、spawnSmoke、spawnFireworks、spawnRainWithSplash；README 的 `rising-fang` 剑尖缎带（N5·G1/G2）。风格 S4 写实 + S6 科幻为主。

---

### 1.6 nixie-fx（azakhary__nixie-fx）——确定性重点

**来源与协议**：<https://github.com/azakhary/nixie-fx>，HEAD `339c1ec`，MIT。可引用。（仓内 `AGENTS.md`、`skills/` 是写给 AI 的材料，按规定只当数据读，未照做。）

**技术栈**：TypeScript；核心模拟与渲染器无关，渲染适配 `nixie-fx/pixi`（PixiJS 2D）与 `nixie-fx/three`（含 `nixie-fx/three/webgpu` 的 TSL 节点适配）；编辑器（nixiefx.com）导出 `out/vfx` 包；CLI `nixie-fx effect create / validate / export / export-status`；材质节点图编译到 GLSL（legacy WebGL）或 TSL（WebGPU / WebGL2 回退）。

**架构（CodeGraph）**：
- `ParticleEffectRunner`（src/engine/particles.ts，5432 行）：CPU 模拟，一个效果一个 `ParticleRng`（LCG），`reset(effect, position, time, seed)` 时 `rng.reset(seed ^ hashString(effect.id))`。[源码] particles.ts:2792-2803、3072-3091
- 粒子状态：`instanceData`（步长 `PARTICLE_INSTANCE_STRIDE`），第 8 位存出生时抽的 seed；`sampleParticleSimulationMotion(emitter, state, index, age, normalizedAge, …)` 用「出生位置 / 速度 + 年龄 + seed」**解析求值**位置速度（重力 `-g*age²`、drag、速度曲线积分平均），不是逐帧积分。[源码] particles.ts:3667、4239-4349
- `ThreeEffectInstance.seek(t)`：清拖尾 → runner 与 GPU 发射器都用同一 seed 重置 → 以 1/60 s 固定步重放到 t → 绘制。[源码] src/runtime/three/effectInstance.ts:48、292-314
- GPU 模拟（`independent-v1` 档）：`ThreeGpuParticleEmitter`，每次逻辑更新 2 次派发（发射计数 pass + 独立模拟 pass），零回读；整数哈希随机。[源码] src/runtime/three/gpu/emitter.ts:75-84

**能力清单**：Unity Shuriken 风格模块（velocity over lifetime 的 linear / orbital / radial、speed modifier、`axisRandom: "independent"` 按轴独立随机——注释写「Unity draws one per axis」）；拖尾（docs/unity-trails.md）；软粒子（docs/soft-particles*.md）；粒子光源 + 聚簇光照（clustered lighting）；网格发射；材质节点图（noise、panner、polar coordinates、tiling offset、子图）；导出包带源哈希、`export-status` 检测过期；效果模板 profile（如 `pixi-ui-2d`）。

**关键参数与默认值**：`CPU_PARTICLE_CAPACITY = 4096`、`GPU_PARTICLE_CAPACITY = 262144`、`GPU_PARTICLE_STATE_BYTES = 96`（6 个 vec4）、`requirements: {nativeWebGPU: true, storageBuffers: 7, workgroupSize: 64}`、`overflow: "replace-oldest"`、`seek: "reset-fixed-step"`、默认 bounds ±100、CPU 回退上限默认 512（最大 4096）。[源码] src/engine/particleSimulation.ts:4-40、67-77

**性能数据**（本组少有的硬数字）[文档] docs/gpu-simulation.md：
- GPU 状态内存：4096 粒子 = 0.375 MiB；65536 = 6 MiB；262144 = 24 MiB（不含驱动和渲染器开销）
- 曲线 / 渐变烘成 256 采样 LUT
- 编辑器长 seek 分块：每显示帧最多 12 步、≤6 ms CPU 提交
- GPU 发射：环形头 + 整数计数，超容量替换最旧；粒子 id 2^32 次出生后回绕

**确定性**（和 `rng_vfx` 直接相关）：

```ts
// nixie/src/engine/particles.ts:2792-2803（MIT）
class ParticleRng {
  constructor(private state: number) {}

  reset(seed: number): void {
    this.state = seed >>> 0 || 0x7f4a7c15;
  }

  next(): number {
    this.state = (this.state * 1664525 + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }
}
```

```ts
// nixie/src/runtime/three/gpu/emitter.ts:75-81（MIT）
const random = (id: Node<"uint">, salt: number) => {
  // Integer hash; random identity remains on GPU. No CPU population walk.
  const x = T.uint(id).add(T.uint(salt)).toVar();
  x.assign(x.bitXor(x.shiftRight(16)).mul(T.uint(0x7feb352d)));
  x.assign(x.bitXor(x.shiftRight(15)).mul(T.uint(0x846ca68b)));
  return T.float(x.bitXor(x.shiftRight(16))).div(4294967296);
};
```

要点：
1. 每个效果实例一个流，种子 = 外部 seed ⊕ hash(effect.id)：同一 seed 下不同效果的流也不相同。
2. 每个粒子出生时抽一个 seed 存下来，此后所有「随机区间 / 两曲线之间随机」都用这个 seed 采样（同 quarks 的 GeneratorMemory，但只占 1 个 float）。
3. 运动解析求值 → seek 只需「重置 + 固定步重放」，不需要存快照。
4. CPU 运行器为 GPU 发射器保留「禁用的单槽占位」，**保住发射器下标和旧的种子顺序**——加了 GPU 发射器也不改变其他发射器的随机流。[文档] docs/gpu-simulation.md「Contract and capacity」
5. 文档明确声明：GPU 积分 / 随机分布是「质量档」，**不是与 CPU 逐位一致，也不保证跨设备确定**；复现条件是「同 seed + 同后端 + 同定义 + 同时间步」，并建议「游戏 dt 要有界、检查点比较用固定步」。这条口径可以原样写进 `rng_vfx` 规范。[文档] docs/gpu-simulation.md「Lifecycle」前一段
6. 缺点：单流 LCG 按出生顺序推进，发射器更新顺序或出生数一变，后续全部漂移（nebula 的「按身份派生」更稳）。

**值得借鉴的写法**：GPU 能力检测与回退的显式策略——`resolveParticleSimulation` 返回 `{target: 'gpu'|'cpu'|'blocked', capacity, messages}`：没有原生 WebGPU compute（含 WebGPURenderer 的 WebGL2 回退）时，若作者声明了 CPU 回退就降到 CPU 并**把容量降到回退上限并提示「噪声 / 积分保真度不同」**，否则 `blocked` 不画；**不静默缩量**。[源码] particleSimulation.ts:147-179

**坑与限制**：GPU 档不支持碰撞、子发射器、事件、拖尾、网格、帧动画、排序（见 docs 支持矩阵）；Pixi 不能跑 GPU 档；`bounds` 要手填，太小会把粒子剔掉（无自动扩展、无回读）；three r184/r185 初始化会起一个私有 rAF，库用「兼容缝」停掉，升级 three 要跟着改。[文档] docs/webgpu.md

**矩阵坐标**：示例 soft-particles、starter-project、gpu、shared-lights、pixijs、threejs、webgpu；`pixi-ui-2d` 档面向 2D UI 特效（S1/S7·G5/G6·N8）。效果内容需打开 `.prj` 才知道，未逐个拆。

---

### 1.7 webgpu-vfx（tigerabrodi__webgpu-vfx）

**来源与协议**：<https://github.com/tigerabrodi/webgpu-vfx>，HEAD `cac6e79`，`webgpu-vfx@0.1.1`，MIT。可引用；随包 15 张贴图（`package/textures/source/*.png`，glow-soft / glow-sharp / flame / streak / burst / wisp / smoke / dust / cloud-chunky 等），README 说「shipped with the library」，按 MIT 随包。

**技术栈**：`three/webgpu` + TSL compute；React + Vite 的 playground 与文档站。

**架构（CodeGraph）**：`ParticleEffect extends THREE.Group`（package/src/core/effect.ts:47）组合 `ParticleBuffers`（SoA `instancedArray`：positions / velocities / ages / maxAges / alphas / rotations / rotationSpeeds）、`ParticleEmitter`（spawn compute）、`ParticleSimulator`（update compute）、`ParticleSorter`（bitonic，容量补齐到 2 的幂）、`ParticleRenderer`。`update(renderer, dt, camera)` → `advance`：dt 夹到 `[0, 1/20]` → 发射 → burst 计时 → 模拟 → 需要时排序 → 用 CPU 侧「到期队列」估算在场数。[源码] effect.ts:195-282

**能力清单**：形状 point / disc / box / sphere-volume / sphere-surface / cone / line；修饰器 gravity / wind 等（modifier.ts）；生命周期样条（lifetime-spline）；渲染器 billboard / camera-facing-quad / trail / ribbon / mesh-instanced；alpha 与 additive；软粒子（需要宿主传入场景深度 `PassNode` 作 `softDepthPass`，`softFalloff=0.18`）；`triggerBurst({duration, spawnRate, reset})` 一次性爆发；`stats {alive, spawnRate, computeMs, sortMs}`。

**21 个预设与 README 给出的「游戏类型 → 预设」对照**（可直接搬进 brief 技能）：
- FPS / 动作：muzzle flash、impact sparks、impact dust、explosion cloud、ember fountain
- 奇幻魔法：magic wisp、magic orb（蓄力）、magic beam、healing aura
- 科幻：jet flame（推进器）、burst flash（能量闪）、spark streaks（等离子）、poison cloud
- 恐怖氛围：smoke、steam plume、ground mist、ash plume
- 户外生存：rain、snow、dust cloud、fire（营火 / 火把）
- 渲染器选法：软体积用 billboard，快速条纹用 trail / ribbon，实心碎块用 mesh-instanced。[文档] README:262-320

**关键参数与默认值**：`capacity=1000`、`burst=null`、`softFalloff=0.18`、dt 上限 `1/20`。[源码] effect.ts:38-45、224

**性能数据**：无数字。结构性：emitter / simulator 内核都 `.compute(capacity)` 全容量派发；`stats.computeMs` 量的是 CPU 提交耗时，不是 GPU 时间；`stats.alive` 是估算：

```ts
// wgvfx/package/src/core/effect.ts:270-281（MIT）
    while (
      this.expirations.length > 0 &&
      (this.expirations[0]?.time ?? Number.POSITIVE_INFINITY) <=
        this.simulationTime
    ) {
      const expiredBatch = this.expirations.shift()
      if (!expiredBatch) break

      this.aliveEstimate = Math.max(0, this.aliveEstimate - expiredBatch.count)
    }

    this.stats.alive = this.aliveEstimate
```

（每批出生数按「当前时间 + 平均寿命」入队，到期扣减；不回读 GPU。eval 技能的「在场粒子数」指标可以照这个零成本估算。）

**确定性**：spawn 种子 `spawnSeedNode.value = this.totalSpawned`（累计出生数，不用 `Math.random`），粒子随机 = `hash21(slot + spawnSeed, 常数)`。同一发射历史 + 同设备可复现；`hash21` 是浮点哈希，跨设备不保证。[源码] core/emitter.ts:131、182-191、438

**值得借鉴的写法**：预设构建器（`createFirePreset({position})` 返回完整 options，可再覆写）+ 「先挑最近的预设再调参，实在不行才从零写」的规则；`triggerBurst` 用「临时抬高 spawnRate 一段时间」实现爆发，比单独的 burst 列表简单。

**坑与限制**：dt 硬夹 1/20（低帧率时特效变慢）；软粒子要宿主自己做深度 pass；`stats.alive` 是估算；每个 `ParticleEffect` 一套缓冲和内核，没有跨效果合批或对象池。

**矩阵坐标**：见上面预设表——G4（muzzle / impact）、G1（magic）、S6（jet / plasma）、S8（smoke / ash / mist）、N6 天气、N4（poison 中毒、healing aura）。注意 `burst-flash` 类预设与红线「禁止全屏闪白、每秒闪光 ≤3 次」冲突风险最高，接入时要限频限尺寸。

---

### 1.8 sparcoon-editor（jango-git__sparcoon-editor）

**来源与协议**：<https://github.com/jango-git/sparcoon-editor>，HEAD `6a57ee7`，`sparcoon-editor@0.9.0`（pre-release），MIT；运行时是另一个仓 `sparcoon@^0.27`（本次未下载）。可引用。

**技术栈**：浏览器节点编辑器，TypeScript + rollup；依赖 `three@^0.157`（**WebGLRenderer**）；**README 明说不面向 WebGPU、不面向其他引擎；定位是「移动广告 / 可玩广告 + 老设备」**。每张图编译两档 GLSL：Standard（WebGL2）与 Baseline（WebGL1），导出都带。界面英 / 俄 / 乌三语。

**架构（CodeGraph）**：`exportTypeScript(store)` → `emitProjectModule(source)` → 每个发射器 `emitEffectModule(renderGraph, behaviorGraph)`：渲染图按两档 GLSL 编译器各编一份，行为图编译成 spawn / update 内核，输出一个只 import `sparcoon` 类型和 helper 的 **ESM TypeScript 模块**（运行时不需要编译器）。[源码] src/ui/projectExportPanel.ts:141-154、src/engine/emit/emitEffectModule.ts:36-86
- 还有一套 `src/agent/` 程序化编辑 API（`project.get / load / presets / loadPreset / setName / exportTypeScript / exportZip`，以及 graph / scene / timeline / keyframe 编辑），可以让脚本或 AI 代理直接改工程、导出模块。[源码] src/agent/project.ts:16-93

**能力清单**：发射器（behavior 图 + render 图 + 可选 trail / ribbon 图）、VFX mesh（冲击波、护盾）；时间线（Burst、Play 按秒或按位移、对象变换 / 图参数关键帧、Loop）；Reaction（A 发射器的粒子出生 / 死亡触发 B 发射器，下一帧生效，源发射器走 CPU，禁环）；Inherited Attribute（子粒子继承颜色 / 尺寸 / 随机种子）；行为节点：形状 / 网格表面 / 场景网格（含蒙皮当前姿势与表面速度）随机点、重力 / drag / 点力 / vortex / 湍流、平面 / 盒 / 球 / 锥 / SDF 碰撞、Depth Sample（屏幕深度碰撞，只在 GPU 模拟）；渲染节点：贴图、flipbook、UV 变换、渐变、调色、fresnel、dissolve、Depth Fade（软粒子，只在 blending 模式）、Lambert / Half-Lit / ambient 光照、法线贴图；共享：数学、曲线、噪声（value / fractal / curl / Voronoi）、随机数、Quality 节点；每节点显示近似运算次数，图与视口显示总成本；SDF 烘焙（导出切片 PNG）；overdraw 视图；预览可用 HDRI 与上传场景。

**质量档（本组最可直接复用的降档规则）**[文档] README「Quality levels」：

| 档 | 粒子出生比例 | 排序 | 阴影 | 对象 |
|---|---|---|---|---|
| High | 100% | 每帧 | 有 | 全部 |
| Medium | 60% | 更稀 | 有 | 标「High only」的不创建 |
| Low | 30% | 更稀 | 无 | 标「Medium+」「High only」的不创建 |

补充规则：画 ribbon 的发射器不降出生数（否则缎带断）；Reaction 每个源粒子照设定数出生（源已经少了）；「Quality 节点三个值都会被计算」；**降档省的主要是填充（每像素叠的层数，镜头贴近时暴涨）；低档用 Quality 节点降尺寸或不透明度，不要放大粒子去补面积**。

**overdraw 计量**（eval 技能可原样借用）：

```ts
// sparcoon/src/render/overdrawPass.ts:136-150（MIT）
  public measure(camera: Camera, count: OverdrawCount): OverdrawStats {
    const target = this.countLayers(camera, count);
    const { width, height } = target;
    if (this.frame.length !== width * height * 4) {
      this.frame = new Uint8Array(width * height * 4);
    }
    this.renderer.readRenderTargetPixels(target, 0, 0, width, height, this.frame);
    let fragments = 0;
    let covered = 0;
    let max = 0;
    for (let index = 0; index < this.frame.length; index += 4) {
      const layers = this.frame[index] ?? 0;
      fragments += layers;
      covered += layers > 0 ? 1 : 0;
      max = Math.max(max, layers);
    }
```

两种计数：`rasterized`（在 `main` 开头写层并 return，算光栅化的全部片元 = 填充成本）与 `surviving`（在 `main` 末尾写，只算通过 discard / alpha 裁剪后的片元）。每层写 `1/255`，8 位通道最多 255 层。[源码] src/render/overdrawShader.ts:8-41

**性能数据**：无帧时间数字；节点运算数「只用于比较图，不用于估帧时间」。

**确定性**：有 random 节点和「Inherited Attribute 继承随机种子」，编辑器内帧步进（←/→ 一帧）；运行时的种子机制在 `sparcoon` 运行时仓里，本次未核。

**值得借鉴的写法**：「导出纯数据 + 预编译着色器的 TS 模块，运行时零编译器」（对 playable ads 的包体与首帧都友好）；质量档规则；overdraw 双计数；节点成本标注；`Exclude from export` 的时间线通道交给游戏代码赋值（= 运行时参数化）。

**坑与限制**：three 0.157 + WebGL，**与主线 WebGPU + TSL 不兼容，不进主线**，只作「低端机 / 可玩广告」分支参考；Draco / KTX2 不支持；格式 pre-release 会变，运行时升级要重新导出。

**矩阵坐标**：9 个预设：empty、sparks（N1，GPU 模拟 + 深度碰撞 + 阴影）、campfire（N6，flipbook + Half-Lit + SDF 碰撞）、lightning-crack（N7/N1，网格粒子 + 软粒子）、portal（N6 传送门，vortex）、shield（N11/N4 护盾，球碰撞 + 死亡反应 + 拖尾）、fireworks（N8/N7，链式反应 + 颜色继承）、fireflies（N6，网格表面出生 + curl + SDF 回避）、destruction（N9/N1，网格碎块 + 光照 + 碰撞）。

---

## 2 粒子系统选型表 + 横向对比

### 2.1 选型总表

| 库 | 模拟位置 | 与 r187 WebGPURenderer | WebGL2 回退 | 确定性 | 编辑器 / 工作流 | 池化与上限 | 自带性能数字 | 协议 | 结论 |
|---|---|---|---|---|---|---|---|---|---|
| three.quarks 0.18 | CPU（JS 逐粒子） | ✅ `three.quarks/webgpu`（TSL 节点材质批渲染） | ✅ 同一套 TSL 跑 WebGPURenderer 的 WebGL2 后端；另有独立 WebGL 版 | ❌ ~80 处 `Math.random`，只能临时替换全局 | quarks.art 在线编辑器 → JSON → `QuarksLoader`；Unity 导出（外部转换） | 无上限（数组 / 批缓冲翻倍）；无内置实例池；相同设置自动合批 | 基准场景定义 + 上传字节数 + 建批耗时 | MIT | **主线**（已定）：功能最全、渲染模式最全、Unity 语义 |
| three-nebula 13.3 | CPU（对象 + 行为） | ✅ `three-nebula/webgpu` GPURenderer（只有四边形） | 用核心 GLSL 渲染器 | ✅✅ 三级种子派生 + 固定步 `tick` | JSON（fromJSONAsync），无官方编辑器 | Pool 复用粒子对象；GPURenderer 默认 10000 槽 | 无 | MIT | 只借**种子设计**和 determinism 测试形状 |
| wawa-vfx | GPU 解析式（顶点着色器按时间求值） | ❌ ShaderMaterial | — | ❌ 但可改造（运动是时间纯函数） | Leva 面板（R3F） | 每系统固定容量环形，满覆盖 | 无 | MIT | 借**解析式运动 + 命名池**思路，TSL 重写 |
| Three-VFX | GPU compute（TSL） | ✅ 原生 | CPU 模拟回退 | ◐ 单一 `spawnSeed` 入口，GPU sin 哈希 | debug 面板 + 复制代码 | 每系统 `maxParticles`（默认 10000）环形；派发全容量 | 无 | MIT | 大群体 / 湍流 / 吸引子 / 排序的**写法参考** |
| plume 0.1 | GPU compute（TSL） | ✅ 原生（必须 WebGPU） | ❓ 未声明（见第 5 节） | ✅ seed + 固定步长 | Svelte 节点编辑器 → JSON / TS 代码 | `Manager` 实例池（每预设 8、全局 128），环形容量，按在场高水位派发 | 无（结构：每帧 1 次 compute 提交） | MIT | **`VFXDirector` 的 API 蓝本**；事件 / 子发射器 / 深度与 SDF 碰撞 / 插槽拖尾参考 |
| nixie-fx | CPU 解析式（默认）+ 可选 GPU（`independent-v1`） | ✅ `nixie-fx/three/webgpu` 节点适配 | ✅（只渲染，不能 compute） | ✅ seed + seek 固定步重放；声明不跨设备 | 商业编辑器 + CLI 导出包 | CPU 4096 / GPU 262144；超容量替换最旧 | **有**：GPU 状态内存 0.375 / 6 / 24 MiB | MIT | 借**确定性口径、能力检测与显式回退、导出包校验**；2D（Pixi）分支 |
| webgpu-vfx 0.1 | GPU compute（TSL） | ✅ 原生 | ❌ | ◐ 种子 = 累计出生数（同设备可复现） | 预设构建器（21 个） | 每效果固定容量；无池 | 无（stats 估算） | MIT | 借**预设分类与「游戏类型→预设」表**、零成本在场数估算 |
| sparcoon-editor 0.9 | GPU 或 CPU（按设备） | ❌（three 0.157，WebGL） | 自带 WebGL1 / WebGL2 两档 | ❓ 运行时未核 | **最完整的节点编辑器**，导出 TS 模块，带 AI 代理 API | 质量档 100% / 60% / 30% | 节点运算数（只作比较） | MIT | 借**降档规则、overdraw 计量、导出模块形态**；可玩广告分支 |

### 2.2 怎么选（brief 技能可直接用的决策树）

1. 目标渲染器是 WebGPURenderer（本项目主线）且同屏粒子 ≤ 约 1–2 万、需要多种渲染模式（拉伸、网格、拖尾）或要吃 Unity / quarks 编辑器资产 → **three.quarks/webgpu**。
2. 同屏需要几万到几十万的独立粒子（暴雨、星海、万剑、尘暴），粒子之间无交互 → **自写 TSL compute**（照 plume 的「按高水位派发 + 每帧一次提交」、nixie 的整数哈希）；如果还要事件链（死亡溅射）和屏幕深度碰撞 → 参考 plume 的事件缓冲与 DepthCollision。
3. 玩法需要回放 / 观战 / 帧同步截图对比（G3 MOBA、G7 弹幕、G5 卡牌的回放）→ 视觉粒子也要可复现：quarks 用「替换 Math.random」包一层；自写部分照 nebula 种子派生 + 固定步。
4. 可玩广告 / 低端机 / 必须 WebGL1 → 不走主线，参考 sparcoon（工作流）或 quarks 的 WebGL `BatchedRenderer`。
5. 2D 像素 / UI 屏幕空间特效 → nixie 的 Pixi 路线或 G 组（像素特效）的方案，不用 3D 粒子库。

### 2.3 API 设计横向对比（给 `VFXDirector.spawn(id, params)` 用）

| 关注点 | 借鉴来源 | 做法 |
|---|---|---|
| 预设注册 | plume `register(id, def\|factory)`；quarks 加载 JSON 一次再 `clone()` | 注册**工厂函数**而不是实例：每个池化实例需要自己的渲染器 / 模块对象（plume 注释明说多实例渲染需要） |
| 实例池 | plume（每预设 `maxPoolPer`、全局 `maxActive`、超限返回 null）；wawa / Three-VFX（命名共享池） | 两级：高频同质（火花、受击碎屑、弹壳烟）走**共享池**；组合特效（大招、法阵）走**实例池** |
| 每次 spawn 参数 | plume `SpawnOptions {position, quaternion, scale, intensity, parent, follow, lod}`；Three-VFX `overrides`（临时改 uniform） | `params` 只放变换、强度、颜色 tint、方向、跟随目标、种子；其余在预设里定死 |
| 生命周期 | plume `play / stopSpawning / hardStop / isAlive` + 自动回池；quarks `endEmit / autoDestroy / emitEnd 事件`；nebula `emit({onStart,onUpdate,onEnd})` Promise | 返回句柄：`stop({fade})`（停发、让在场粒子自然死）、`kill()`（立刻清）、`onEnd` 回调；死亡后 Director 自动回池 |
| 跟随插槽 | plume `follow.getPosition(out)`、space world / local | 刀光、拖尾、枪口焰都用 follow；不要把特效 `parent` 到骨骼上（骨骼缩放会带歪尺寸） |
| 档位降级 | quarks `setProfile`（重建批不丢状态）；sparcoon 三档；plume `globalIntensity` | `setTier('high'|'medium'|'low')`：发射率乘子 1 / 0.6 / 0.3 + 关软粒子 / 帧混合（mobile 档）+ 不创建低优先对象 + `pixelRatio` 上限 |
| 释放 GPU 资源 | quarks `WebGPUBatchedRenderer.dispose()`（批 + 材质）；plume `Manager.dispose()`（池 + 活跃）；nixie「Stop 销毁 GPU 缓冲、restart 重建」 | 关卡卸载时 `director.dispose()`：先停全部、清池、`batchRenderer.dispose()`、释放贴图；不要逐帧 dispose |
| 首帧卡顿 | plume `warmup()` / `preload()` | 载入期对每个预设建一次、渲一帧 |

### 2.4 发射器层面的预算控制手段

| 手段 | 谁有 | 备注 |
|---|---|---|
| 固定容量 / 最大粒子数 | Three-VFX `maxParticles`、plume `capacity`、webgpu-vfx `capacity`、wawa `nbParticles`、nebula GPURenderer `maxParticles`、nixie 4096 / 262144 | **quarks 没有**（`maxParticle` 是死参数），要在 Director 里按「发射率 × 最长寿命 + burst」算出预期上限并限发 |
| 溢出策略 | 覆盖最旧（wawa / Three-VFX / plume / nixie）；无保护（nebula WebGPU）；无限增长（quarks） | 推荐覆盖最旧，同时在 eval 里报「溢出次数」 |
| 并发实例上限 | plume `maxActive=128` | Director 必备；超限时按优先级丢弃（低优先级环境特效先让位） |
| 距离 LOD | plume `farFadeStart / maxDistance`（强度线性衰减、到点不再出生） | quarks 无，Director 做：对实例乘 `emissionOverTime` 系数或直接 `pause` |
| 视锥剔除 | plume 包围球；nixie 作者手填 bounds（只剔绘制，模拟照跑，为了再进入时连贯） | quarks 批不剔除，Director 用包围球判 `emitter.visible` |
| 质量档 | sparcoon 100 / 60 / 30；quarks desktop / mobile 档 | 见 2.3 |
| 派发规模 | plume 按在场高水位与出生数；Three-VFX / webgpu-vfx 全容量 | 自写 compute 时照 plume |
| 排序频率 | Three-VFX `sortFrameInterval`；sparcoon 低档少排 | 排序是 GPU 大头之一，非必要关；加法混合不需要 |
| 时间步保护 | quarks dt≤0.1、webgpu-vfx dt≤1/20、plume `maxAccumulatedTime=0.25`、nebula `maxSubSteps=6` | Director 统一夹 dt，切后台回来不爆发 |

---

## 3 写进四个技能的落点

### 3.1 brief（选型提问）

在 brief 的问卷里加这几问（每问后面是由答案推出的决定）：

1. 目标设备最低档？（桌面独显 / 集显笔记本 / 中端手机 / 低端机或可玩广告）→ 决定 quarks 的 `target`（desktop / mobile / auto）、`pixelRatio` 上限、是否开软粒子，是否放弃主线走 WebGL1 分支（sparcoon 参考）。
2. 同屏峰值粒子量级？（≤2k / 2k–20k / 20k+）→ ≤2 万用 three.quarks；更多的那部分用 TSL compute 自写（plume / Three-VFX 写法）。
3. 需要回放、观战、帧同步、截图回归吗？→ 是：`rng_vfx` 必须接入（quarks 包一层替换 `Math.random`、自写 compute 用整数哈希 + 种子派生），并用固定步长。
4. 有没有现成特效资产？（Unity Shuriken / quarks.art JSON / 无）→ 有 Unity：评估外部导出到 quarks JSON；有 quarks JSON：`QuarksLoader`；无：从预设库起步（webgpu-vfx 的「类型→预设」表可作为第一版目录）。
5. 透明烟雾多不多？→ 多：quarks 批内不排序，烟雾用加法 / 预乘或拆 renderOrder；真要正确排序的大片烟走 GPU 排序（plume / Three-VFX 写法）。
6. 是否需要粒子打到场景上反弹 / 溅射？→ quarks 只有外部 `PhysicsResolver`；要屏幕深度碰撞或 SDF 碰撞 → 自写（plume DepthCollision / SdfCollision）。
7. 风格？→ S1 像素、2D UI 相邻（N8）不用 3D 粒子库，转像素特效组或 nixie Pixi 路线。

### 3.2 add（three.quarks 主线接入配方 + VFXDirector 设计，WebGPU + TSL 写法）

**接入配方（r187 + three.quarks 0.18）**：

```js
// 示意代码（本组整理，非仓内原文）
import {WebGPURenderer} from 'three/webgpu';
import {BatchedRenderer, QuarksLoader, QuarksUtil, getRecommendedRendererSettings} from 'three.quarks/webgpu';

const batch = new BatchedRenderer({target: 'auto'});            // desktop | mobile | auto
const rec = getRecommendedRendererSettings(batch.profile);
const renderer = new WebGPURenderer(rec.parameters);
renderer.setPixelRatio(rec.pixelRatio);
await renderer.init();                                             // r187 必须先 init（ADR-001 §2.1）
scene.add(batch);
renderer.setAnimationLoop(() => {
  director.tick(clampDt(clock.getDelta()));                       // 内部调 batch.update(dt)
  renderer.render(scene, camera);
});
```

**VFXDirector 设计要点**：
1. `register(id, {factory, pool: 'shared'|'instance', maxPool, priority, tierMask, lod:{bounds, farFadeStart, maxDistance}, budget:{maxParticles}})`；factory 返回 quarks 的 `Object3D`（JSON 加载后的模板 `clone(true)`）。
2. `preload(id, n)` / `warmup()`：建实例 → `QuarksUtil.addToBatchRenderer` → 挂场景、`visible=true` → `renderer.compileAsync(scene, camera)` → `render` 一帧 → `QuarksUtil.stop` + `visible=false` 回池。（照 plume `warmup`。）
3. **池化必须避开 quarks 的「离开 Scene 就自毁」**：休眠实例留在场景里，`QuarksUtil.stop(obj)`（= restart + pause，清空粒子）+ `obj.visible=false`；取出时设变换、`visible=true`、`QuarksUtil.restart(obj)`。千万不要 `scene.remove` 休眠实例。若必须移出场景，先 `batch.deleteSystem(ps)`，取出时 `addSystem`。
4. `spawn(id, params)` 返回句柄 `{stop(fade=true), kill(), setTransform(), onEnd(cb)}`；`stop(fade)` = `QuarksUtil.endEmit`，等 `emitEnd` 后在场粒子清空再回池；`kill` = `stop` + 回池。
5. `tick(dt)`：夹 dt（≤1/20 或与游戏一致）→ 更新 follow 目标 → 距离 LOD 与包围球视锥（不可见且无需连贯的 → `pause()`；需要连贯的 → 只 `visible=false`）→ 包一层 `rng_vfx` 后调 `batch.update(dt)` → 回收已结束实例。
6. `rng_vfx` 包装（quarks 唯一可行方案）：

```js
// 示意代码（本组整理）：只在 quarks 执行期间把 Math.random 指向 rng_vfx
function withVfxRng(rng, fn) {
  const saved = Math.random;
  Math.random = rng.next;          // rng_vfx：mulberry32，按实例 hashSeed(seed, presetId, spawnIndex) 派生
  try { return fn(); } finally { Math.random = saved; }
}
// 加载 / clone / batch.update 都要包：TurbulenceField、Noise 在构造时就抽随机数
```

   注意：quarks 内部调用顺序固定，所以「同 seed + 同 dt 序列 + 同 spawn 顺序」可复现；但多个实例共用一次 `batch.update`，流是交织的——要「每实例独立可寻址」就得逐实例 `ps.update`（绕过 `batch.update`，但它是 private，需要 `(ps as any).update(dt)`，再逐批 `batch.update()`；[推断]，第 5 节待核）。
7. 合批纪律：同一档特效**共用贴图图集**（合批键比较 `map` 对象同一性），统一 `renderOrder` 与 `layers`；每多一种「贴图 × 混合 × 渲染模式」组合就多一个 draw call。
8. 自定义 TSL 粒子着色（溶解、扭曲、色相渐变）：继承 `WebGPUBatchedRenderer` 覆写 `createBatch`，或继承 `WebGPUSpriteBatch` 在 `rebuildMaterial` 后改 `colorNode`；用户 `ShaderMaterial` 不会被带过去。
9. 软粒子：WebGPU 下默认读帧缓冲深度，开 `softParticles:true` 并**同时**设 `softNearFade`、`softFarFade`（如 0 / 0.5 世界单位）；mobile 档默认关。拖尾不支持软粒子。
10. 大群体分支：不用 quarks，自写 TSL compute——SoA `instancedArray`、spawn 内核 `count = 本帧出生数`、update 内核 `count = 在场高水位`、所有系统每帧合并一次 `renderer.computeAsync([...])`、整数哈希随机、`uSeedBase = rng_vfx.u32()`。

### 3.3 budget（实测性能数据与上限建议、降档手段）

**可引用的数字**（注明来源与可信度）：

| 数字 | 来源 | 可信度 |
|---|---|---|
| sprite 粒子每帧上传 48–64 B；拖尾每点 48 B | quarks README / CHANGELOG | 文档 |
| 50 个不同批建批 97–111 ms（旧 329–373 ms） | quarks CHANGELOG:17 | 文档 |
| float16 打包省 25–38% 上传，但桌面 Chrome 更慢 | quarks README | 文档 |
| 移动 `pixelRatio ≤1.5`、桌面 `≤2`；3x 屏按 1.5x 渲染少着色 4 倍片元 | quarks PerformanceProfile.ts:106-124 | 源码注释 |
| 初始容量 sprite 1000 / 256，trail 10000 / 4096（翻倍） | quarks PerformanceProfile.ts:72-93 | 源码 |
| GPU 粒子状态 96 B/粒子：4096=0.375 MiB、65536=6 MiB、262144=24 MiB | nixie docs/gpu-simulation.md | 文档 |
| 质量档出生比例 100% / 60% / 30% | sparcoon README | 文档 |
| 默认容量：Three-VFX 10000、nebula GPU 10000、wawa / webgpu-vfx / quarks 批 1000 | 各仓源码 | 源码 |
| 并发上限参考：plume `maxActive=128`、`maxPoolPer=8` | plume manager.ts:134-135 | 源码 |
| quarks 基准负载档：1 万 / 5 万 billboard、2 万 stretched、5000 光照 mesh、400×30 拖尾、3000 软粒子 | quarks benchmark.js:420-437 | 源码（负载定义，非结果） |

**上限建议（首版起步值，待 P2 实机校准）**：
- CPU 模拟（quarks）同屏在场粒子：桌面 ≤ 1.5 万、中端手机 ≤ 3000；拖尾总点数桌面 ≤ 1 万、手机 ≤ 4000（取 quarks 初始容量量级）。超过的群体效果走 GPU compute。
- 粒子 draw call（= quarks 批数）：桌面 ≤ 20、手机 ≤ 8；靠图集合批压。
- 单特效实例粒子上限：命中 / 受击 ≤ 60、投射物拖尾 ≤ 150、AOE / 法阵 ≤ 400、大招 ≤ 1500（手机减半）。
- overdraw：特效像素平均叠层 ≤ 4、单像素最大 ≤ 16（`max`）；高亮特效屏占比 ≤ 10%（沿用红线，用 3.4 的计量）。
- 闪光：每秒全屏级亮闪 ≤ 3 次、禁止全屏闪白——`burst-flash`、muzzle flash 类预设接入时限尺寸、限频。

**降档手段（按省得多到少排）**：
1. 不创建低优先级对象（sparcoon「对象按档出现」）
2. 降 `pixelRatio`（quarks：填充率是粒子的第一瓶颈）
3. 发射率乘子 1 / 0.6 / 0.3，**同时降尺寸或不透明度，不放大补面积**
4. 关软粒子（tile GPU 省深度解析）、关帧混合（省一半贴图带宽）、`fastColorDecode`
5. 距离 LOD：`farFadeStart` 起强度线性衰减，`maxDistance` 停发
6. 排序降频或关闭，烟雾改加法
7. 屏外实例 `pause()`（quarks 的 `visible=false` 不省模拟）

### 3.4 eval（运行时可读的指标）

| 指标 | 怎么读 | 来源 |
|---|---|---|
| 在场粒子数 | quarks：遍历 `batch.systemToBatchIndex.keys()` 求 `ps.particleNum` 之和（[源码] ParticleSystem 公有字段）；GPU 系统：按 webgpu-vfx 的「到期队列」估算，或 plume 的 `_aliveHighWater` 上界 | quarks / wgvfx / plume |
| 发射器 / 系统数 | `batch.systemToBatchIndex.size`；Director 活跃实例数 | quarks |
| 粒子 draw call | `batch.batches.length`（每批 1 次绘制；不可见批不画）；总 draw call 用 `renderer.info.render.drawCalls`（r187 WebGPURenderer 的 info 字段名待核） | quarks |
| 批缓冲容量 | 各批 `maxParticles`（protected，需 `as any`）；增长次数 = 每次翻倍事件 | quarks |
| 溢出 / 被拒 spawn 次数 | Director 自计：池满返回 null、容量覆盖 | plume 思路 |
| 模拟耗时 / 提交耗时 / GPU 耗时 | 照 quarks benchmark 的四段（sim / fill / submit / gpu，GPU 用 timestamp query） | quarks benchmark.js:1-11 |
| 屏占比、平均叠层、最大叠层 | sparcoon overdraw 法：特效单独渲到离屏目标，片元输出常量 1/255、加法混合，回读求 `covered/(w*h)`、`fragments/covered`、`max`；分 `rasterized`（填充成本）与 `surviving`（可见）两种 | sparcoon |
| 闪光频率 | 每帧取特效层平均亮度，统计 1 秒窗内超过阈值的上升沿次数 ≤3 | 本组建议（红线） |
| 确定性回归 | 同 seed 两次运行（或并排两个实例锁步）比对每帧状态摘要（位置和、在场数），改 seed 必须分叉 | nebula determinism demo |
| 首帧编译卡顿 | warmup 前后首次 spawn 的帧时间差 | plume |

---

## 4 矩阵覆盖

> 单元格写「仓简称:预设或示例名」。空白 = 本组 8 个仓的自带预设 / 示例都没覆盖，需要其他组或自建。提议新增编码：**G10 可玩广告 / H5 小游戏（低端机、WebGL1、包体敏感）**——sparcoon 整个定位在这里，现有 G1–G9 装不下。

### 4.1 S × N

| S \ N | N1 命中 | N2 投射物 | N3 AOE/法阵 | N4 状态 | N5 刀光拖尾 | N6 环境循环 | N7 大招 | N8 拾取/UI | N9 死亡/溶解 | N10 位移残影 | N11 格挡/护盾 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| S1 像素 | | | | | | | | nixie:pixi-ui-2d 档 | | | |
| S2 卡通 | wawa:StretchedBillboard；tvfx:Boom | wawa:Wizard 法术 | | | | quarks:r3f Fire | | quarks:r3f Fountain | | | |
| S3 日式赛璐璐 | | | | | | | | | | | |
| S4 写实/PBR | wgvfx:impact sparks / impact dust；sparcoon:sparks；quarks:explosion | quarks:muzzleFlash；wgvfx:muzzle flash | | | plume:rising-fang | quarks:softParticle；wgvfx:fire/smoke/rain/snow；sparcoon:campfire；plume:Cinematic fire / Monsoon / Dream snowfield | quarks:explosion；wgvfx:explosion cloud；plume:Hero smoke bloom | plume:Prismatic confetti | sparcoon:destruction；plume:Crystal shatter；nebula:MeshRendererCollision | | |
| S5 水墨/仙侠 | | | nebula:EightDiagrams | | | | | | | | |
| S6 科幻霓虹 | wgvfx:spark streaks / burst flash（注意闪光红线） | plume:Nova lances；wgvfx:magic beam | plume:Arcane starburst；nebula:arcane-vortex | | nebula:ribbon-trails | nebula:cosmic-nebula；sparcoon:portal | plume:Black-hole galaxy / Storm strike；sparcoon:lightning-crack | | | wgvfx:jet flame | sparcoon:shield |
| S7 低多边形 | | | | | | | | | sparcoon:destruction（网格碎块） | | |
| S8 暗黑/哥特 | | | | wgvfx:poison cloud | | wgvfx:ground mist / ash plume / steam；nebula:cauldron-smoke | | | | | |
| 风格中性/可换贴图 | | nebula:meteor-strike | nebula:rune-circle / summoning-vortex | wgvfx:healing aura / magic wisp；nebula:spirit-wisps | nebula:blade-arc；quarks:trail；tvfx:trail 配置 | sparcoon:fireflies；plume:Living ember lights | nebula:summoning-vortex；plume:Finale fireworks | sparcoon:fireworks；nebula:fireworks | quarks:subEmitter（死亡子发射） | quarks:followObject；nebula:ribbon-spiral | |

覆盖缺口：S1 像素、S3 赛璐璐几乎为零（3D 粒子库天然偏写实 / 霓虹）；N10 位移残影、N11 格挡弹反只有零星；N4 状态只有中毒、治疗光环，**燃烧 / 冰冻 / 石化**没有现成预设。

### 4.2 G × N

| G \ N | N1 | N2 | N3 | N4 | N5 | N6 | N7 | N8 | N9 | N10 | N11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| G1 动作/ARPG | wawa:Wizard；tvfx:Boom | wawa:Wizard；tvfx:Witch-test | plume:Arcane starburst | wgvfx:magic wisp | plume:rising-fang；nebula:blade-arc | | plume:Storm strike | | plume:Crystal shatter | | sparcoon:shield |
| G2 魂类/斜俯视 | sparcoon:sparks（深度碰撞） | | | | plume:follow 插槽拖尾 | sparcoon:campfire（篝火存档点） | | | | | |
| G3 MOBA/俯视多人 | | | nebula:rune-circle | wgvfx:healing aura / poison cloud | | | | | | | |
| G4 射击 FPS/TPS | wgvfx:impact sparks / impact dust | quarks:muzzleFlash；wgvfx:muzzle flash | | | | | wgvfx:explosion cloud | | | wgvfx:jet flame | |
| G5 回合/卡牌 | | | | | | | | nixie:pixi-ui-2d | | | |
| G6 休闲/超休闲 | | | | | | | | plume:Prismatic confetti；sparcoon:fireworks | | | |
| G7 弹幕/STG | | plume:Nova lances（GPU 大量弹） | | | | | | | | | |
| G8 塔防/RTS | | nebula:meteor-strike | | | | wgvfx:fire（火把） | quarks:explosion | | sparcoon:destruction | | |
| G9 平台/横版 | | | | | | wgvfx:rain / snow / dust | | | | | |
| G10（提议）可玩广告 | sparcoon:sparks | | | | | sparcoon:portal / fireflies | | sparcoon:fireworks | sparcoon:destruction | | sparcoon:shield |

覆盖缺口：G5 / G6 / G9 的 2D 相邻需求、G7 弹幕的大量弹体与擦弹特效、G3 的技能指示器类 AOE 圈（N3）几乎都要自建。webgpu-vfx 的 README 只覆盖了 G4、G1（奇幻）、科幻、恐怖、生存五类。

---

## 5 疑点与待核

1. **quarks `maxParticle` 是死参数**：在 `three.quarks/src` 与 `quarks.core/src` 全文 grep 不到 `maxParticle`（只有批的 `maxParticles`），但 README 与 10 个示例都在传。需在 P2 实测：传 `maxParticle: 10` 后高发射率是否仍无上限。（源码判断几乎确定。）
2. **quarks burst 的 `cycle` / `interval`**：v0.18 的 `ParticleSystem.emit()` 只按 `time` 与 `probability` 处理 burst，`cycle` / `interval` 只出现在 toJSON / fromJSON（默认 interval 0.1、cycle 1）。Unity 导出的多次循环 burst 可能只放一次。待实测。
3. **quarks 贴图协议**：`quarks.examples/public/textures/cfxr *.png` 疑似来自 Cartoon FX Remaster（商业资源），不要 vendoring 进实验室。
4. **「逐实例独立随机流」在 quarks 下的可行性**：`ParticleSystem.update` 是 private，`batch.update` 一次跑所有系统。若要每实例单独 `withVfxRng`，需要 `(ps as any).update(dt)` 逐个调用后再逐批 `batch.update()`；是否有副作用（`neededToUpdateRender` 等）待核。
5. **nebula WebGPU `GPURenderer` 超槽**：`freeSlots.pop()` 在空时返回 `undefined`，`highWater = Math.max(highWater, NaN)` 会变 NaN、`instanceCount` 设成 NaN，[推断] 会整批不画或报错。超过 `maxParticles`（默认 10000）的场景待实测。
6. **plume `SpawnFromEvents` 空耗容量**：每帧固定请求 `maxEventsPerFrame × perEvent` 个出生槽，环形头照推进，没有事件时这些槽是否被写成死粒子、是否把同发射器的真实粒子挤掉，待读 spawn 内核或实测。
7. **WebGPURenderer 的 WebGL2 回退能否跑 TSL compute**：nixie 文档明确写「A WebGPU renderer using its WebGL fallback cannot run compute」，而 three r187 的 WebGLBackend 对 compute 有基于 transform feedback 的实现（本组未核 r187 源码）。这决定 plume / Three-VFX / webgpu-vfx 写法在回退时能不能用、Three-VFX 为何要自带 CPU 回退。**建议 G1/G2 组或 P2 用 r187 源码核实**。
8. **r187 WebGPURenderer 的 draw call 统计字段**：eval 需要 `renderer.info.render.drawCalls`（或 `calls`），字段名待按 r187 源码确认。
9. **`computeAsync` 是否等待 GPU 完成**：Three-VFX 每次 spawn / update 都 `await renderer.computeAsync(...)`，plume 用 `void` 不等。若 `computeAsync` 会等 GPU，Three-VFX 的写法有 CPU 停顿。待按 r187 源码核实。
10. **sparcoon 运行时的确定性与质量档实现**：100% / 60% / 30% 与种子机制在 `sparcoon` 运行时仓里，本次未下载，只有编辑器 README 的描述。
11. **nixie GPU 档的复现范围**：文档声明「同 seed + 同后端 + 同定义 + 同时间步」可复现、不跨设备；整数哈希本身跨设备一致，不一致来自浮点积分与噪声，待实测量化差异。
12. **所有库都没有提交实测帧时间**：本笔记第 3.3 节的「上限建议」是按各库默认容量和基准负载档推出来的起步值，需要 P2 在目标机（桌面集显、中端安卓、iPhone）上用 quarks 的 `benchmark.html` 四段计时校准。
