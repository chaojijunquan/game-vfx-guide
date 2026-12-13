# 像素管线：S1 像素 / 低分辨率 · S9 PS1 复古

实现：[../examples/threejs/recipes/X01-pixel-pipeline.js](../examples/threejs/recipes/X01-pixel-pipeline.js)（`buildPixelPipeline`）、[../examples/threejs/recipes/X03-pixel-ramp.js](../examples/threejs/recipes/X03-pixel-ramp.js)（`bayerNode`、`rampUniforms`、`rampPick`）、[../examples/threejs/recipes/pixel-core.js](../examples/threejs/recipes/pixel-core.js)（`PIXEL_STYLE`、`frameTime`、`glowRamp`、`snapOffset` 等纯函数）、[../examples/threejs/recipes/X08-dash-slash.js](../examples/threejs/recipes/X08-dash-slash.js)（`dashSlashDef`）。
出处（纯文本）：仓库 `source-notes/p2-notes.md` §16、`source-notes/research/digests/G1-pixel.md` §1、§3.1、§3.2、`source-notes/smoke-report.md` S13、`source-notes/vfx-matrix.md` §1.1。

## 1 S1 四个子档

| 子档 | 内部分辨率 | 动画 fps | 抖动 | 描边 | 色阶档数 |
|---|---|---|---|---|---|
| S1-a 横版复古 | 160×100 或 320×180 | 12 | 0（色带分层） | 1 px 墨色 | 4–5 |
| S1-b 斜俯视 | 240×150 或 320×180 | 20 | 0.9 | 无，边缘压暗 | 5–6 |
| S1-c 3D 低分辨率 | 240×150 / 320×180 | 30 | 0.55 | 无，边缘压暗 | 6–7 |
| S1-d 像素 HD | 320×180，人物 24×38 px | 30（姿势 12） | 只用于淡出 | 角色 1 px 墨线 | 6–8 |

本仓示范 D7 是 S1-c。摘自 `examples/threejs/recipes/pixel-core.js`：

```js
export const PIXEL_STYLE = Object.freeze( {
	pixelSize: 4, // X01 pixelationPass：960 × 540 → 240 × 135（场景像素 1/16）
	fps: 30, // X07 特效步进
	poseFps: 12, // 姿势步进
	dither: 0.55, // X03 抖动强度
	levels: 6, // X05 发光色阶档数
	depthEdge: 0.4, // 边缘压暗（S1-c 无描边、边缘压暗；PixelationPassNode 的深度边）
	normalEdge: 0 // 不开法线边：特效片元也写 normal 附件（加法混合），开了会在特效轮廓上描出亮边
} );
```

## 2 X01–X14 在 TSL 主线里怎么写

| ID | 做法 | 本仓 |
|---|---|---|
| X01 | `pixelationPass(scene, camera, pixelSize, normalEdge, depthEdge)` 替代场景 pass，最近邻放大；记 0 个额外 pass，场景像素降到 1/pixelSize² | `buildPixelPipeline({ pixelSize, depthEdge, normalEdge, vfxMask, snap, focus, focusDistance, origin })`，返回值和 `post.js` 的 `buildPipeline` 同形状，可直接 `fx.usePipeline` |
| X02 | 双缓冲 color + light：MRT `emissive`，透明区预乘合成 | D7 不开 bloom，发光按色阶画 |
| X03 | `lv = floor(l·n + (bayer − 0.5)·dither)`，Bayer 按当前目标的像素坐标取 | `rampPick(l, ramp, { dither, bayer })`；`lv < 0` 输出 0，不 discard |
| X04 | Bayer 抖动透明：丢弃不混合，写深度不排序 | D7 残影（嵌套阈值，旧残影点亮的像素是新残影的子集） |
| X05 | 色相偏移色阶：暗部混冷 `[46,38,84]`，亮部混暖 `[255,232,180]` / 热 `[255,252,238]`；发光色阶没有近黑档 | `glowRamp`，6 档，最暗档相对亮度 ≥ 0.05 |
| X06 | 1 px 描边：MRT ID 4 邻域比较 | 未做；S1-c 用深度边压暗代替 |
| X07 | 时间步进 `floor(t × fps) / fps` | `frameTime(t, fps)`（加 1e-6 防累加误差吃掉整格） |
| X08 | 残影：每 1/30 s 记一个，最多 7 个，寿命 0.16 s，强度 0.5 × (1 − age / life) | `dashSlashDef`；改成 X04 抖动不透明，不用加法（见 trails-and-slash.md 第 6 节） |
| X09 | 新月刀光：宽 `W·sin(π·v^2.2)^0.6`，sweep 0.06 / hold 0.06 / trail 0.24 s | `dashSlashDef` 的圆环扇形网格 |
| X10 | 地面环远半圈在后、近半圈在前 | 拆两次绘制或用 `renderOrder` |
| X11 | 烘焙精灵表 + 预乘辉光（离线备选） | 未做 |
| X12 | 绕灰轴色相旋转换色，对预乘色安全 | 未做 |
| X13 | 画在身上的状态 → 角色材质的 TSL 覆盖层 | 写法同 M10 |
| X14 | 演出时序数据 windup / recovery / hits | 写进定义的 `timeline` |

pixelfx 的 `sim.js`、`act.js`、`sword-slash.js` 引用时带 Hugo Duprez、hollow-crown 二次署名（MIT）。

## 3 三层分层

1. 地面贴花：不写深度，最先画。
2. 实体与抖动透明：写深度、不排序（X04 的好处）。
3. 发光：加法，最后画；像素风里通常按色阶画在颜色里，不靠 bloom。

## 4 像素格对齐

相机每次渲染前沿自己的右 / 上轴吸到「焦平面上一个低分辨率像素」的整数倍。格距按基准机位到焦点的距离算一次、原点钉死，不随平移与震屏变；每帧按当前距离重算会让轮廓游动。
D7 实测：对齐开 / 关的像素变化比，中景 0.347、近景 0.436（门槛 ≤ 0.5）。剩下的是焦平面外的地面视差，透视相机去不掉。
像素管线里震屏是整格跳，亮刀光跟着整屏跳会被读成闪光：D7 把建议震屏从 0.7 降到 0.4（约 ±1 美术像素）。

## 5 D7 读数（`d7.budget.json` 与仓库 `source-notes/p2-notes.md` §16.3）

粒子 0、发射器 0、后处理 pass 0；draw call 6 / 5 / 3（high / med / low）；高亮峰值中景 1.242%、近景 1.704%；闪光 1 次（467 ms，整招一次申请 3 份额度）；overdraw 3 / 3 / 2。
已知不足：`post.js` 的 `pixel` 开关仍未实现，像素管线做在配方里；X06、X11、X12 没做。

## 6 色彩空间与离线烘焙

- 色阶贴图的 sRGB 标记要实测：本仓把色阶做成每个材质自己的 `uniform(Color)`（线性），不用色阶贴图，避开这一问题。
- 什么时候离线烘焙（X11）：目标平台跑不动低分辨率 RT，或要导出到 2D 引擎。CPU 逐像素整屏实时生成不做（实测 3.7–74 ms / 帧，反例 AP15）。
- 第二版（Godot / Unity）只借契约思路：Godot 用 SubViewport + canvas_item 着色器，不用逐像素 GDScript；Unity 用 RenderTexture（Point）+ 全屏 pass。

## 7 S9 PS1 复古（只有冒烟结论，没有封装）

- 管线：`retroPass(scene, camera, { affineDistortion })`，默认 0.25 分辨率、8 位目标、最近邻，替代场景 pass；色深降级接 P18：`bayerDither(color, 32)` → `posterize(color, 32)`（每通道 32 档均匀量化，不用 X03 / X05 的色相偏移色阶）。`posterize` 从 `three/tsl` 导出，`bayerDither` 在 `three/addons/tsl/math/Bayer.js`。
- 冒烟 S13 的限制：retroPass 换材质渲染时只拷「替换材质也有的属性」，节点材质的 `vertexNode` 被冲掉、不吸附；quarks 批和 `Line2` 会被画坏。所以特效层放在 retroPass 之外单独渲染再叠加；要吸附的场景物体用经典材质。
- MRT `emissive` 附件是 8 位，HDR 发光被截到 1：S9 下 emissive 按 ≤ 1 设计，bloom 阈值仍守 ≥ 0.6。
- 大面积网格要细分，压住仿射扭曲。
- `post.js` 的 `retro` 开关未实现，打开即抛错。
