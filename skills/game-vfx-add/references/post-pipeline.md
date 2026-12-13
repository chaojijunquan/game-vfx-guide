# 后处理管线与三种接法

实现：[../examples/threejs/post.js](../examples/threejs/post.js)（`buildPipeline`、`BLOOM_DEFAULTS`、`canvasScenePass`、`markCanvasRender`），扰动 [../examples/threejs/distortion.js](../examples/threejs/distortion.js)，屏幕冲击波 [../examples/threejs/recipes/P04-screen-wave.js](../examples/threejs/recipes/P04-screen-wave.js)。
主线用 three r187 自带的 `RenderPipeline` 与 `three/addons/tsl/display/` 节点（`PostProcessing` 自 r183 起改名为 `RenderPipeline`）。出处（纯文本）：仓库 `source-notes/p2-notes.md` §2、§6，`source-notes/research/digests/G4-shader-post-trail.md` §2.2、§5.1。

## 1 三种接法

| 接法 | 游戏怎么渲染 | 特效材质挂 MRT 吗 | 有什么 | 没有什么 |
|---|---|---|---|---|
| a | 直接 `renderer.render(scene, camera)` | 不挂（Director 默认） | 特效完整可见 | 选择性 bloom、扭曲；压暗要自己读 `fx.dimValue()` |
| b | 游戏自己的 `RenderPipeline` 链 | 不挂 | 游戏自己的全屏 bloom | 同 a；想要选择性 bloom 就把 `vfxMrtNode` 的 `emissive` 附件加进自己的 pass，再 `usePipeline({ mrt: true })` |
| c | 本引擎 `buildPipeline` | `fx.usePipeline(pipe)` 后挂 | 选择性 bloom、vfxMask 读数、扭曲、色差、屏幕冲击波、暗角、只压暗非特效像素 | — |

每帧顺序三种接法一样：`fx.tick(dt)` → `fx.beforeRender()` → 渲染（`renderer.render` 或 `pipe.render()`）。`warmup` 要传同一个渲染函数：`await fx.warmup(render)`，再 `fx.reset(seed)`。
接法 c 的 `usePipeline` 必须在 `warmup` 之前；重建管线（换档、改分辨率）后再调一次。同一帧再把场景渲到小地图、反射这类别的目标也可以：特效材质按渲染上下文取 MRT，没有 MRT 的目标只写颜色。
为什么默认不挂：挂了 `mrtNode` 的材质画到没有 MRT 的目标上，WebGPU 报 WGSL「struct OutputType has no members」，WebGL2 报 `GL_INVALID_OPERATION`，特效整个不见。

## 2 `buildPipeline(renderer, scene, camera, options)`

| 选项 | 编号 | 状态 | 说明 |
|---|---|---|---|
| `bloom: {}` 或 `{ strength, radius, threshold, resolutionScale, preClamp }` | P01S | 已实现 | 缺省 `BLOOM_DEFAULTS` 0.35 / 0.25 / 0.8、`preClamp` 9（进 bloom 前把 emissive 夹到 9）；`threshold < 0.6` 直接抛错 |
| `vfxMask` | — | 已实现，缺省开 | 特效像素写 1，读数只数特效像素 |
| `distortion`（别名 `shockwave`） | P04 / M05 | 已实现 | 第四路 MRT，扰动网格经 `addDistortion` 写偏移；夹到 720p 30 px；low 档 0、减动 × 0.35 |
| `screenWave` | P04 | 已实现 | pmndrs ShockWave 算法自写成 TSL，并进输出 shader，不加全屏 pass，三档都能开；最多 2 道 |
| `ca` | P02 | 已实现 | 强度由 `director.requestChroma` 给，≤ 0.6、≤ 0.15 s；不加全屏 pass |
| `vignette: 0.4` | P12 | 已实现 | 常驻暗角，强度 (0, 1] |
| `pixel`、`retro`、`outline`、`afterImage` | P06 / P13 / P05 / P09 | **未实现**，打开即抛错 | 像素管线用 `recipes/X01-pixel-pipeline.js` 的 `buildPixelPipeline`；描边用 `recipes/M06-outline.js` 的 `PostOutline`；`pixel` 与 `retro` 互斥 |

返回 `{ pipeline, scenePass, bloomNode, colorNode, maskNode, passCount, mrt, options, render, dispose }`。`passCount` 按项计：扰动 1、bloom 1；色差、屏幕冲击波、暗角并在输出 shader 里不计（预算导出时色差另加 1）。

摘自 `examples/threejs/post.js`（入口的开关检查）：

```js
export function buildPipeline( renderer, scene, camera, options = {} ) {
	const opts = Object.assign( { bloom: false, vfxMask: true, distortion: false, shockwave: false, ca: false, vignette: false, pixel: false, retro: false, outline: false, afterImage: false }, options );
	if ( ! opts.screenWave ) delete opts.screenWave; // 不开时 options 与原来逐项相同
	if ( opts.shockwave ) opts.distortion = true; // P04 屏幕冲击波 = 扰动通道（distortion.js）
	for ( const key of Object.keys( TODO_P2C ) ) {
		if ( opts[ key ] ) throw new Error( `post.js: ${key}（${TODO_P2C[ key ]}）还没实现，P2c 实现` );
	}
	if ( opts.pixel && opts.retro ) throw new Error( 'post.js: pixel 与 retro 互斥' );
```

（删去空行。）

## 3 链路

场景 pass 用 MRT 输出 `output`、`emissive`（只有特效材质写入）、`vfxMask`、`distortion`。合成顺序：按 `distortion` 偏移采样场景色 → 屏幕冲击波推开 UV → 色差 → 场景压暗（按 `vfxMask` 只压非特效像素）→ 加上 `bloom(emissive)` → 暗角 → 输出。

## 4 后处理对照（主线节点、建议值、风险）

| 编号 | 效果 | 主线节点 | 建议值 | 光污染风险 |
|---|---|---|---|---|
| P01 | 全屏 bloom | `bloom()` 默认 threshold 0 | 不用（反例 AP05） | 高 |
| P01S | 选择性 bloom | MRT `emissive` + `bloom` | strength 0.35–0.8、threshold ≥ 0.6 | 中：限 emissive 面积 |
| P02 | 色差 | 本仓 `ca` | 受击脉冲 0.3–0.6、≤ 150 ms；常驻 ≤ 0.15 | 低，会晕 |
| P04 | 屏幕冲击波 | 本仓 `screenWave` / `distortion` | amplitude 0.03–0.06 | 低；> 0.1 会晕 |
| P05 | 选中描边 | `outline()`（OutlineNode） | edgeGlow 0，脉冲 ≤ 1 Hz | 低 |
| P06 | 像素化 | `pixelationPass` | pixelSize 3–6 | 低，反而更省 |
| P09 | 余像 | `afterImage()` 默认 damp 0.96 | 0.80–0.88，只对角色层 | 中（反例 AP08） |
| P10 | 动态模糊 | `motionBlur()` | 8–16 采样，只 high | 低 |
| P11 | 径向模糊 | `radialBlur()` exposure 5 | exposure ≤ 2 | 中到高 |
| P12 | 暗角 | 本仓 `vignette` | 0.3–0.5，不闪烁 | 低 |
| P14 | 故障 | 无官方节点 | ≤ 150 ms、1 s ≤ 1 次 | 高 |
| P17 | 转场 | `transition()` | 过程中不全白 | 中 |

RTT 计数：`chromaticAberration`、`rgbShift`、`afterImage`、`sobel`、`radialBlur` 等 display 节点，输入不是 `pass().getTextureNode()` 时各多一次渲染到贴图；数 pass 时看这些调用的第一个参数。

## 5 r187 的坑

- `SoftParticles.js` 只按透视相机换算深度，正交相机下整片不可见（冒烟 S5）；要打补丁或分支。
- `MotionBlur.js` 采样分布偏向速度正方向；`GodraysNode.js` 在平行光阴影下体积光位置不对。
- `storage(value, type, count)`：省略 count 的写法 r187 与新版都能用。
- 两种后端 `readRenderTargetPixelsAsync` 行序相反（WebGPU 第 0 行在顶部，WebGL2 在底部），比较前先对齐。
- WebGL2 步进时有一条已知共享警告 `beginQuery: a query is already active`，来源是 bloom 的嵌套渲染与时间戳查询。
- 软粒子：所有软粒子批共用一张深度贴图，只在主相机那次渲染、每帧最多拷 1 次（med / low 0 次）。主视图不是第一次主相机渲染时调 `fx.setMainTarget(rt)`；直绘画布的入口用 `canvasScenePass` 或 `markCanvasRender` 包一层。升级 three 时复查兜底读的内部字段。

## 6 全屏闪类的合规改写

- 全屏闪白、整帧反色（反例 AP01–AP04）：改成命中点局部星芒 + 闪光圈 + 瞬时光源，走 `requestFlash`。
- 要整屏提亮：`requestPulse(Δ)`，Δ < 0.10 的硬线之下 Director 再夹到 0.08，每秒 ≤ 3 次，减闪模式返回 0。推荐提亮 ≥ 50 ms、每秒最多 1 次。
- 要突出特效：`requestDim(0.3, { attack: 0.4, hold, release })` 压暗场景，不提亮特效。接法 c 只压暗非特效像素。
