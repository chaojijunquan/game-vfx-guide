# 反例库 AP01–AP16

每条：现象、为什么违规、在证据里怎么认、合规改写。命中时清单里写 AP 编号。
展示反例只用静态帧条（3–6 帧横排），不做成动图，不复播闪烁素材。
出处（原仓路径）登记在本仓 source-notes/vfx-matrix.md 第 6.7 节，这里只写结论。

## 光敏类（V5）

**AP01 全屏墨纸 2 帧 + 反色 2 帧**
- 违规：整帧切换就是全屏闪白，且 2 帧一切叠成高频。
- 认法：vfx_probe `FLASH_RATE_EXCEEDED`，拼图里整屏黑白交替；静态扫描找整帧反色。
- 改写：局部径向墨线，半径 ≤15% 屏宽，亮度不提升或只去饱和。

**AP02 整帧切成墨与纸；整帧抖动闪向某色**
- 违规：同 AP01，整帧颜色被直接改写。
- 认法：timeline.csv `mean_rel_lum` 整段锯齿；拼图整屏变色。
- 改写：同 AP01；`flash` 改成发光增益（gain），不碰整帧颜色。

**AP03 DOM 全屏蓝色叠层 alpha 0.6**
- 违规：暗场上把像素抬到约 (60, 90, 153)，整屏同步亮跳，Δ 远超 0.10。
- 认法：vfx_probe 抓不到（整屏亮度只到约 90，达不到高亮 ≥80% 的门槛）；看实验室警报 `FULLSCREEN_FLASH`，或 timeline.csv `mean_rel_lum` 100 ms 内陡升；静态扫描找全屏 DOM 叠层。
- 改写：删掉叠层，改成地面闪加瞬时光源。

**AP04 全屏 flash（合成上限 alpha 0.35）+ 命中反相 40 ms + 黑白 60 ms**
- 违规：白色叠层 alpha 0.35 在纯黑底约到 Δ 0.10，在灰 80 底上约 0.22 就到；反相、黑白都是整帧闪。
- 认法：同 AP03；灰底上像素从 80 跳到约 141。
- 改写：关掉全屏 flash 和反相帧；命中点局部星芒；减闪模式闪光封顶 0.15；确实要整屏提亮，降到弱提亮口径内（Δ<0.10、≤3 次/秒、减闪模式关闭）。

**AP05 bloom 默认 threshold 0；示例里阈值 0.1**
- 违规：整个场景都进辉光，亮天空、白色 UI 一起发光，高亮屏占比被顶高。
- 认法：静态扫描 `bloom(` 第 4 个参数；vfx_probe `VFX_LIGHT_POLLUTION`。
- 改写：选择性 bloom（只吃 emissive MRT），threshold ≥0.6。

**AP07 故障效果 CONSTANT_WILD；SPORADIC 持续 0.6–1.0 s**
- 违规：持续高频整屏错位与亮度跳变。
- 认法：静态扫描 `GlitchMode.CONSTANT_WILD` / `goWild`；`FLASH_RATE_EXCEEDED`。
- 改写：持续 ≤150 ms，1 秒 ≤1 次。

**AP08 余像 damp 0.96 加高亮物体**
- 违规：亮度衰减到 5% 要约 73 帧，拖出一整条长光带，高亮占比持续偏高。
- 认法：静态扫描 `afterImage` damp >0.9；拼图里光带跨十几帧不散。
- 改写：damp ≤0.88（约 23 帧），只作用于角色层。

**AP09 单次命中闪白 2–3 次，连击超频**
- 违规：连击时一秒内闪光数超过 3。
- 认法：`FLASH_RATE_EXCEEDED`；实验室 `__lab.stats().flashesDenied` 为 0 且 `flashes1s` 超 3（说明没有限流器）。
- 改写：同一目标 0.33 s 内只闪一次；超过 3 次/秒降到 0.4 强度或改同色调。

**AP12 能量闪、枪口焰不限频、不限尺寸**
- 违规：高频小闪叠成频闪；大尺寸时直接顶高高亮占比。
- 认法：`FLASH_RATE_EXCEEDED` 或 `VFX_LIGHT_POLLUTION`，峰值帧落在开火帧。
- 改写：限尺寸、限频，不进 bloom。

**AP13 radialBlur exposure 5；地面 emissive ×3 + bloom 0.1；粒子脉冲 ×11**
- 违规：HDR 值过高，色调映射后大片打满，过曝。
- 认法：`HIGH_EXPOSURE`；静态扫描 `radialBlur` exposure >2、emissive 系数 >2.0。
- 改写：exposure ≤2；HDR emissive ≤2.0。

**AP14 单颗粒 `maxScreenSize 0.5`（最多占半屏）**
- 违规：贴脸时单颗就能占半屏，屏占比失控。
- 认法：近景机位录屏 `VFX_LIGHT_POLLUTION`；中景正常、近景超线。
- 改写：由 Director 按屏占比预算另行约束；评测时中景、近景都要录。

## 手感与时序类（V2、V4）

**AP06 震屏每帧乘 0.88，随机一次偏移后单调回落**
- 违规：衰减和帧率绑定，帧率不同手感不同；只有一次偏移，像被推了一下。
- 认法：同一招 30 fps 与 60 fps 录屏的震屏时长不同。
- 改写：按秒衰减，trauma² 加平滑噪声。执行归 game-hit-feel-add，本技能只记现象、转出。

**AP16 拖尾不按攻击窗口发射；30 fps 采样**
- 违规：起手、收招也留痕，读不出攻击窗口；采样太低拖尾成折线。
- 认法：逐帧拼图里非攻击帧仍有拖尾；刀身带相邻段夹角大。
- 改写：`emitting` 由动画事件驱动；采样 ≥60 fps 加细分。

## 性能与工程类（V7、V8）

**AP10 O(N²) 最近邻（8192 粒子约 6700 万次/帧），WebGPU 不可用时直接 `throw`**
- 违规：帧耗时随粒子数平方涨；没有回退。
- 认法：探针 `frame_ms` p95 随 `particles` 陡升；`forceWebGL=1` 下页面报错。
- 改写：只当写法参考；任何配方都要有 WebGL2 回退。

**AP11 以为 `maxParticle` 能封顶**
- 违规：参数静默失效，在场粒子数超上限。
- 认法：探针 `particles` 峰值超过设定上限；`overflow` / `rejected` 一直是 0。
- 改写：VFXDirector 限发射率、限 burst、限并发。

**AP15 CPU 逐像素整屏实时生成（3.7–74 ms/帧）**
- 违规：帧耗时直接超 16.7 ms。
- 认法：探针 `frame_ms` p95 >16.7；profiler 热点在逐像素循环。
- 改写：改走 GPU 像素管线，或离线烘焙。

## 静态扫描清单

对特效与后处理代码 grep，命中即记候选，再用运行时读数确认：

| 查什么 | 阈值 | 对应 |
|---|---|---|
| `bloom(` 第 4 个参数（threshold） | <0.6 | AP05 |
| `GlitchMode.CONSTANT_WILD`、`goWild` | 出现即报 | AP07 |
| 常驻 `chromaticAberration` strength | >0.5（建议常驻 ≤0.15，受击脉冲 ≤150 ms） | 色差晕眩 |
| `afterImage` damp | >0.9 | AP08 |
| `radialBlur` exposure | >2 | AP13 |
| emissive 系数（色调映射前线性值） | >2.0 | AP13 |
| display 节点的输入不是 pass 纹理 | 出现即报 | 多一次全屏绘制 |
| 整屏 `mix(color, white, k)`、全屏 DOM 叠层 | 出现即报 | AP03、AP04 |
| 特效代码里的 `Math.random` | 出现即报 | 破坏确定性（V8） |
| `maxParticle` 当唯一上限 | 没有 Director 限流 | AP11 |

## 清单写法示例

`[P0] 命中时整屏发蓝 → 实验室警报 FULLSCREEN_FLASH，timeline.csv 第 75–78 帧 mean_rel_lum +0.14 → 删全屏叠层，改地面闪加瞬时光源 → 派给 game-vfx-add（AP03）`
