# 素材来源登记

> 本文件由 `source-notes/art-tex/register.py` 生成，不要手改；贴图变了就重跑它。`source-notes/verify_repo.py` 会核对：
> `demo/assets/vfx-tex/` 和 `source-notes/art-tex/gen/` 下每个 PNG 都在这里有一行，尺寸和 sha1 与文件一致。

这里登记的是特效用到的贴图。贴图有两种来源：

- **本仓烘焙器生成**：`source-notes/art-tex/` 里的流体烘焙器（WebGL2 模拟 + 体渲染）跑出来的序列帧图集。是本仓代码的产物，同参数重烘逐字节一致。
- **AI 生成**：Google Gemini API `gemini-nano-banana-3`，2026-12-09 生成的单帧图，含 SynthID 隐形水印，经后处理（裁剪、缩放、去底、通道重组）后使用。

## 许可说明

- 仓库的 MIT 许可（根目录 `LICENSE`）覆盖本仓的代码与脚本，也覆盖烘焙器生成的贴图。
- AI 生成的图像在部分法域可能不受版权保护。MIT 许可对下表里标了「AI 生成」的贴图的效力以本登记的说明为准：它只在作者对这些图像依法享有权利的范围内适用，不保证这些图像在各法域受版权保护；后处理脚本、合包方式和清单是本仓的代码与数据，照常按 MIT。使用这些贴图前请按所在法域的规定和生成服务的使用条款自行判断。本说明不是法律意见。
- 这些图带有生成服务加入的 SynthID 隐形水印。后处理（缩放、裁剪、通道重组）之后水印是否还能检出，没有验证。

## 运行时贴图（`demo/assets/vfx-tex/`）

清单是同目录的 `manifest.json`（哪一档用哪个文件、颜色口径、图集格数）。这些贴图不随技能包分发（`code/` 才镜像进 `skills/game-vfx-add/examples/`）。

| 文件 | 尺寸 | sha1 | 来源 |
| --- | --- | --- | --- |
| `demo/assets/vfx-tex/ash_flakes_4x4_128.png` | 128 × 128 | `0119335ac78702d2ed807739aedfcda3ff0435c2` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/dissolve.py` `flakes_png(128)`（同上，low 档用的小图（同一组参数按 32 px 一格重新生成）；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/ash_flakes_4x4_256.png` | 256 × 256 | `f131659a0c1c7b33f9e3dd9a91075f94e405051c` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/dissolve.py` `flakes_png(256)`（D3 灰烬碎片图集 4 × 4：每片 5–8 个顶点的不规则多边形 + 撕裂毛刺，部分被咬掉一口或带洞，长宽比与朝向各不相同；R 烧边 · G 颗粒 · B 折痕受光 · A 覆盖度（4 倍超采样盒式平均）；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/decal_128.png` | 128 × 128 | `f2ba00169270789013becbaa9c1bab9b4600f316` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c5_scorch_01_decal_straight.png`、`c5_scorch_02_decal_straight.png`（提示词与母版的后处理见下文）；再经 `pack.py` `decal`：同上，缩到 128 |
| `demo/assets/vfx-tex/decal_256.png` | 256 × 256 | `85bdb34332b82aec7486d2e9cbfec07158c69226` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c5_scorch_01_decal_straight.png`、`c5_scorch_02_decal_straight.png`（提示词与母版的后处理见下文）；再经 `pack.py` `decal`：合包成数据贴图（R 焦痕明暗开平方 · G 焦痕不透明度 · B 放射裂纹遮罩），缩到 256 |
| `demo/assets/vfx-tex/dissolve_noise_128.png` | 128 × 128 | `b3252282721e99922c6613eba420eac0acb25f1b` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/dissolve.py` `noise_png(128)`（同上，low 档用的小图（256 的 2 × 2 盒式平均）；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/dissolve_noise_256.png` | 256 × 256 | `88ac41fd9e0dcf17574ac1d099f41cf5c6ec3403` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/dissolve.py` `noise_png(256)`（D3 溶解噪声（数据贴图，四方连续）：R 轻度域扭曲的 3 层分形噪声（溶解前沿，低频为主、前沿起伏成大块而不碎）· G 周期 Worley F2 − F1 裂纹 · B 高频细颗粒；各通道按 1%–99% 分位归一；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/dust_burst_256.png` | 256 × 256 | `c2b222ea2b300548a47dfffe37a859349bbb79d4` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c6t_dust_02_straight.png`（提示词与母版的后处理见下文）；再经 `pack.py` `grey_premul`：同上，缩到 256 |
| `demo/assets/vfx-tex/ember_2x2_128.png` | 128 × 128 | `241b1de45b728c2cef0171f3be3860c99743ae3f` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c4_ember_01_premul.png`、`c4_ember_05_premul.png`（提示词与母版的后处理见下文）；再经 `pack.py` `ember_sheet`：每张按连通域取最亮的两颗火星，裁成方格、4 倍超采样后盒式平均到 64 px、收紧光晕、格边收到 0，拼 2 × 2 |
| `demo/assets/vfx-tex/ember_2x2_64.png` | 64 × 64 | `889ed715f1041bfbb651c239edf4cfc74e649a2f` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c4_ember_01_premul.png`、`c4_ember_05_premul.png`（提示词与母版的后处理见下文）；再经 `pack.py` `ember_sheet`：同上，每格 32 px |
| `demo/assets/vfx-tex/explosion_8x8_512.png` | 512 × 512 | `a29d94356869aef436ace8f810f50e9688154cb7` | 本仓烘焙器生成（`source-notes/art-tex/baker.js` 流体模拟 + 体渲染，预设 `explosion`，64 帧、每格 128 px，线性预乘空间整数倍盒式缩小）；命令见下文「重新生成」；`pack.py` 原样拷贝 |
| `demo/assets/vfx-tex/fire_ball_256.png` | 256 × 256 | `1f4c67a03e5b8613c736fe5905c6283f6635d79c` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c3_fire_07_premul.png`（提示词与母版的后处理见下文）；再经 `pack.py`：线性预乘空间 2 × 2 盒式缩到 256，确定性抖动量化 |
| `demo/assets/vfx-tex/fire_burst_256.png` | 256 × 256 | `b38a9116fbf24a8d1149be6f435682738af02f23` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c3_fire_00_premul.png`（提示词与母版的后处理见下文）；再经 `pack.py`：线性预乘空间 2 × 2 盒式缩到 256，确定性抖动量化 |
| `demo/assets/vfx-tex/fire_loop_8x8_256.png` | 256 × 256 | `9f9dda763335c5cb6317bda61b39c661ed5d05e4` | 本仓烘焙器生成（`source-notes/art-tex/baker.js` 流体模拟 + 体渲染，预设 `fire_loop`，64 帧、每格 128 px，线性预乘空间整数倍盒式缩小）；命令见下文「重新生成」；`pack.py` 原样拷贝 |
| `demo/assets/vfx-tex/fire_loop_8x8_512.png` | 512 × 512 | `9720c5fa5e7ac28a47dea5cf3a612e2f4afb2db7` | 本仓烘焙器生成（`source-notes/art-tex/baker.js` 流体模拟 + 体渲染，预设 `fire_loop`，64 帧、每格 128 px，线性预乘空间整数倍盒式缩小）；命令见下文「重新生成」；`pack.py` 原样拷贝 |
| `demo/assets/vfx-tex/ink_puff_2x2_128.png` | 128 × 128 | `a9106a3189567001e568e976d1e7073326e2d026` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/shield.py` `puffs_png(128)`（同上，low 档用的小图（同一组参数按 64 px 一格重新生成）；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/ink_puff_2x2_256.png` | 256 × 256 | `93b98633eb345f4917a7eb74850125089e114a29` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/shield.py` `puffs_png(256)`（D4 格挡精防档的墨烟图集 2 × 2：每格一团域扭曲分形噪声 × 不规则径向衰减（几瓣起伏 + 2–4 缕卷须，长宽比与朝向各不相同）；R 浓淡 · G 低频高度场的方向导数受光 · B 侵蚀键（边缘低、团心高）· A 软边覆盖度，格边留 8% 透明；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/slash_body_1024.png` | 1024 × 256 | `541d7b2c8136b9c1ceb1151605a5880c52ff4ef2` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slash.py` `body(1024, 256)`（D2 刀光带刀身：近白 / 本色 / 深色三档硬边色阶 + 细亮丝 + 深蓝描边，轮廓是每行各自的熄灭年龄（u = 年龄、v = 刀根到刀尖）；4 倍超采样后线性空间盒式平均，随机数是整数哈希），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/slash_body_512.png` | 512 × 128 | `32465d92fe9fe24f5ed86930671f90238962dcb7` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slash.py` `body(512, 128)`（同上，med / low 档用的小图；4 倍超采样后线性空间盒式平均，随机数是整数哈希），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/slash_edge_256.png` | 256 × 32 | `0783941031fda576ad5bf447e8f7df4069ed356a` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slash.py` `edge(256, 32)`（同上，med 档用的小图；4 倍超采样后线性空间盒式平均，随机数是整数哈希），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/slash_edge_512.png` | 512 × 64 | `6fd2ad60735ab29cb000a41cd54a28243fbac1fb` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slash.py` `edge(512, 64)`（D2 刀尖亮线：一条主线 + 两根细丝，由粗收尖；4 倍超采样后线性空间盒式平均，随机数是整数哈希），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/slash_glow_128.png` | 128 × 32 | `3c605178e46c714675350b56e639b16017fdbba5` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slash.py` `glow(128, 32)`（D2 内层柔光（high / med 档）：刀头亮、往两侧淡出的软带，每一行跟着刀身那一行的熄灭年龄提前收到 0；4 倍超采样后线性空间盒式平均，随机数是整数哈希），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/smoke_puff_256.png` | 256 × 256 | `1bdeea4c19b56c732797ed27ab83b001d94acb16` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c2t_smoke_00_straight.png`（提示词与母版的后处理见下文）；再经 `pack.py` `grey_premul`：取自阴影明暗（亮度 ÷ alpha）、按 98 分位归一，转成中性灰预乘（颜色留给运行时乘），缩到 256 |
| `demo/assets/vfx-tex/tiles_128.png` | 128 × 128 | `b4fb96387f4913ccfedde128673975944a5bc2d9` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c1_tile_00_seamless.png`、`c1_tile_02_seamless.png`（提示词与母版的后处理见下文）；再经 `pack.py` `tiles`：同上，缩到 128 |
| `demo/assets/vfx-tex/tiles_256.png` | 256 × 256 | `236235c95c892a07a48003fccd07cfe203176e0c` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。母版 `c1_tile_00_seamless.png`、`c1_tile_02_seamless.png`（提示词与母版的后处理见下文）；再经 `pack.py` `tiles`：各按 2%–98% 分位归一，合包成数据贴图（R 细密卷曲湍流 · G 柔和分形团块 · B R 的 64 px 低频版），缩到 256 |
| `demo/assets/vfx-tex/toon_dust_2x2_128.png` | 128 × 128 | `2239601e44a3cafe08deda19766d2e6ea251dca1` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slam.py` `puffs_png(128)`（同上，low 档的小图（同一组参数按 64 px 一格重新生成；D5 low 档不出扬尘，清单照三档列出）；随机数是整数哈希，重跑逐字节一致；后处理：无，直接量化到 8 位），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |
| `demo/assets/vfx-tex/toon_dust_2x2_256.png` | 256 × 256 | `b98accacadb2ea7df0643b403113b41d4e74b136` | 代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slam.py` `puffs_png(256)`（D5 落地冲击波的卡通尘团图集 2 × 2：每格 5–8 个大小不一的球冠鼓包挤成一团（团心一个大鼓包、底下两个把底边撑平，轮廓按低频噪声微微起伏）；R 厚度 · G 球冠法线受光（左上前方）· B 侵蚀键（团心高、混低频噪声）· A 硬边覆盖度（1.5 纹素过渡），格边留 6% 透明；随机数是整数哈希，重跑逐字节一致；后处理：无，直接量化到 8 位），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex` |

## AI 生成图的母版（`source-notes/art-tex/gen/`）

`pack.py` 的输入。原始输出（1024 px 的 jpg / png）没有进仓，这里是后处理之后的版本；后处理脚本 `gen/proc_stage1.py` 原样留档作步骤说明。

| 文件 | 尺寸 | sha1 | 来源 |
| --- | --- | --- | --- |
| `source-notes/art-tex/gen/c1_tile_00_seamless.png` | 512 × 512 | `d255c1f153059d3320470117326ca598c85c8a81` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c1_tile_00`（1K、1:1，纯色底）；后处理 `convert('L') → seamless() → resize(512, LANCZOS)`：转灰度后与自身平移半张的副本交叉混合成四方连续（seamless），Lanczos 缩放 |
| `source-notes/art-tex/gen/c1_tile_02_seamless.png` | 512 × 512 | `f8ad023602da9743b29df5dad05fe49febf0f878` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c1_tile_02`（1K、1:1，纯色底）；后处理 `convert('L') → seamless() → resize(512, LANCZOS)`：转灰度后与自身平移半张的副本交叉混合成四方连续（seamless），Lanczos 缩放 |
| `source-notes/art-tex/gen/c2t_smoke_00_straight.png` | 512 × 512 | `175b3f5e6a4a2010f977a60a674562e40821830f` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c2t_smoke_00`（1K、1:1，透明底输出）；后处理 `transparent(size=512)`：透明底输出：按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放（desat = 去色） |
| `source-notes/art-tex/gen/c3_fire_00_premul.png` | 512 × 512 | `9ed00b5b374f5d4cf8e48d773e19050c1ad2d3c4` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c3_fire_00`（1K、1:1，纯色底）；后处理 `black_to_premul(size=512)`：黑底转预乘：alpha = max(r, g, b)，减掉 6/255 的噪声底，按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放 |
| `source-notes/art-tex/gen/c3_fire_07_premul.png` | 512 × 512 | `0f645b828ecd591cf25ccb9f0576b113126b36d1` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c3_fire_07`（1K、1:1，纯色底）；后处理 `black_to_premul(size=512)`：黑底转预乘：alpha = max(r, g, b)，减掉 6/255 的噪声底，按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放 |
| `source-notes/art-tex/gen/c4_ember_01_premul.png` | 256 × 256 | `92d7e833dd861ce760df3185dd85718ad8c51612` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c4_ember_01`（1K、1:1，纯色底）；后处理 `black_to_premul(size=256)`：黑底转预乘：alpha = max(r, g, b)，减掉 6/255 的噪声底，按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放 |
| `source-notes/art-tex/gen/c4_ember_05_premul.png` | 256 × 256 | `d3dde79be1639a32ea2fd651b3e03703e8068e8e` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c4_ember_05`（1K、1:1，纯色底）；后处理 `black_to_premul(size=256)`：黑底转预乘：alpha = max(r, g, b)，减掉 6/255 的噪声底，按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放 |
| `source-notes/art-tex/gen/c5_scorch_01_decal_straight.png` | 512 × 512 | `6735db709a8c8284f2c9623434a88146442c00d7` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c5_scorch_01`（1K、1:1，纯色底）；后处理 `white_to_decal(size=512)`：白底转贴花：alpha 取自亮度，从白底反混出颜色，按包围盒裁方留 3% 边，Lanczos 缩放 |
| `source-notes/art-tex/gen/c5_scorch_02_decal_straight.png` | 512 × 512 | `7643d4d564070b16fbbd32797fae3530b2d1d7ef` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c5_scorch_02`（1K、1:1，纯色底）；后处理 `white_to_decal(size=512)`：白底转贴花：alpha 取自亮度，从白底反混出颜色，按包围盒裁方留 3% 边，Lanczos 缩放 |
| `source-notes/art-tex/gen/c6t_dust_02_straight.png` | 512 × 512 | `e3c76b1533186dcf63830dc1182c6109882e899d` | AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理。生成名 `c6t_dust_02`（1K、1:1，透明底输出）；后处理 `transparent(size=512, desat=True)`：透明底输出：按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放（desat = 去色） |

## 提示词

生成时用的提示词原文（取自 `source-notes/art-tex/gen/prompts.json`）：

- `c3_fire_00`（fire）：Game VFX sprite, single element: an explosion fireball at its peak: white-hot core grading to yellow, orange, then deep red at the billowing edges, rolling turbulent lobes. Volumetric, emissive, photoreal render, rich color gradient from white-hot to dark red. Isolated on a pure solid black background (#000000), centered with generous empty black margin on all sides, nothing touching the image edges. No text, no letters, no watermark, no border, no frame, no signature.
- `c3_fire_07`（fire）：Game VFX sprite, single element: a dense cluster of small rolling fire puffs merged into a fireball, orange and yellow with red edges. Volumetric, emissive, photoreal render, rich color gradient from white-hot to dark red. Isolated on a pure solid black background (#000000), centered with generous empty black margin on all sides, nothing touching the image edges. No text, no letters, no watermark, no border, no frame, no signature.
- `c2t_smoke_00`（smoke）：Game VFX sprite, single element: a dense dark charcoal-gray billowing smoke puff, cauliflower-like rolling volumes, soft semi-transparent wispy edges. Strong volumetric shading lit from the upper left. Photoreal. Transparent background, centered with margin, nothing touching the edges. No text, no watermark.
- `c6t_dust_02`（dust）：Game VFX sprite, single element: a heavy dust burst from a large impact, rising billows with a wide flat base, neutral light gray, no tint. Strong volumetric 3D shading lit from the upper left, soft semi-transparent wispy edges, photoreal, not cartoon. Transparent background, centered with generous margin, nothing touching the image edges. No text, no watermark, no border.
- `c4_ember_01`（ember）：Game VFX particle sprite: a scattered cluster of a dozen glowing orange-yellow ember sparks of varying sizes, some slightly motion-streaked. Isolated on a pure solid black background (#000000), centered with generous empty black margin on all sides, nothing touching the image edges. No text, no letters, no watermark, no border, no frame, no signature.
- `c4_ember_05`（ember）：Game VFX particle sprite: a few drifting floating embers, small irregular orange glowing bits with faint trails curving upward. Isolated on a pure solid black background (#000000), centered with generous empty black margin on all sides, nothing touching the image edges. No text, no letters, no watermark, no border, no frame, no signature.
- `c5_scorch_01`（scorch）：Game decal texture. Top-down orthographic view of an explosion blast mark decal: dark charred center with radial soot streaks spraying outward, isolated on a pure white background, edges fading softly. Flat even lighting, no perspective, no shadows of objects. No text, no letters, no watermark, no border, no frame, no signature.
- `c5_scorch_02`（scorch）：Game decal texture. Top-down orthographic view of a radial ground crack decal: dark cracks radiating from a central impact point with smaller branching fissures, isolated on a pure white background. Flat even lighting, no perspective, no shadows of objects. No text, no letters, no watermark, no border, no frame, no signature.
- `c1_tile_00`（tile）：Seamless tileable grayscale turbulence texture for fire distortion in a game shader: tight curling flame tongues and wispy filaments, high-frequency fractal detail, evenly distributed with no focal point, values from black to white. The left edge must continue into the right edge and the top into the bottom (seamless wrap). No text, no letters, no watermark, no border, no frame, no signature.
- `c1_tile_02`（tile）：Seamless tileable grayscale billowing cloud noise texture (fractal Perlin-like cauliflower puffs) for eroding smoke edges in a shader, soft but detailed, evenly distributed, full frame. The left edge must continue into the right edge and the top into the bottom (seamless wrap). No text, no letters, no watermark, no border, no frame, no signature.

## 重新生成

在仓库根执行（要装 Python 的 numpy、Pillow、playwright，本机要有 Chrome；烘焙产物写到仓库外的目录）：

```
python source-notes/art-tex/finalize.py <仓库外的目录>          # 烘四套图集，每套各起两次全新的浏览器比对逐字节
python source-notes/art-tex/pack.py --baked <那个目录> --check  # 核对：重新生成的运行时贴图和仓里的逐字节一致
python source-notes/art-tex/pack.py --baked <那个目录>          # 或者重写 demo/assets/vfx-tex/
python source-notes/art-tex/register.py                         # 贴图变了之后重写本登记
```

同参数重烘逐字节一致的前提是同一台机器、同一版 Chrome 与显卡驱动（模拟在 GPU 上跑，换硬件浮点结果可能差最后一位）；`pack.py` 的单帧部分只依赖 numpy 与 Pillow。

## 流体参考（协议核实）

- PavelDoGreat/WebGL-Fluid-Simulation：2026-12-13 读 GitHub `LICENSE` 原文，MIT License，「Copyright (c) 2017 Pavel Dobryakov」。本仓流体代码只借结构思路（受力 → 投影 → 平流的 pass 次序、ping-pong），没有拷贝代码。
- `_ref_/fx/humpalumps__ultra-elements`：`LICENSE` 为 MIT（Copyright (c) 2026 Humpalumps）。`FluidVolume.glsl.js` 本轮没有借用代码。
- 公开文献：Stam 1999「Stable Fluids」、GPU Gems 1 第 38 章、Fedkiw 2001「Visual Simulation of Smoke」，只用算法。

## D9

- 本示范（D9「流体篝火盆 + 火把（环穿火）」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 保持零变更（`_meta.sprite_kb = 0 KB`）。
- 全部视觉元素均由程序化 TSL 节点与 2D Stable Fluids 模拟渲染目标驱动：
  - 火与烟：核心 `fluid-material.js`（`FIRE_RAMP_S4`、`SMOKE_LOOK` / `smokeShade`、`flowJitterUV`、`smokeLitNormal`）；
  - K01 火星余烬：`K01-quarks.js` 程序化 `softDot`（`additiveMaterial(null)`，0 贴图）；
  - K01 世界系接力烟团：`F01-fluid-fire.js` `relaySmokeNode`（`fbm01` 程序化卷烟 + 核心 `smokeShade`，普通混合，0 贴图）；
  - 火盆接触阴影与 `low` 档火把软火苗：`F01-fluid-fire.js` 程序化 TSL 材质（`FIRE_RAMP_S4` + `smokeShade`，不复用 M08，0 贴图）；
  - `high` 档热浪扰动：引擎 `distortion.js` `heatHazeMaterial`（0 贴图）；
  - 道具炭床自发光：程序化 `fbm01` 暗红灼炭节点材质（0 贴图）。
- 美术参照（仅作只读视觉对标与并排对照页，未拷贝代码或素材）：
  - 原作抽帧 `f1/sheet.png`（火把横扫与急停甩过头）、`f2/sheet.png`（火盆与圆环穿火）；
  - `_ref_/fx/_bench/jango-git__sparcoon-editor/campfire-sheet.png`（成品篝火锚点，MIT）。

## D10

- 本示范（D10「溪流冲刷石块（程序化河槽 + 水面）」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更（`_meta.sprite_kb = 0 KB`）。
- 河床卵石、岸坡、河石、水面法线、泡沫蕾丝、河床焦散、岸边湿痕与溅水珠全部由程序化 TSL 节点、CPU 纯函数（`water-core.js`）与 2D Stable Fluids 模拟渲染目标驱动：
  - 水面材质：`F02-water-stream.js` `waterSurfaceMaterial`（深度吸收色、双相位流图法线读 `worldVelocity`、Schlick 菲涅尔 `F0 = 0.02`、蕾丝泡沫封顶 sRGB ≤ 190、克制太阳闪点）；
  - 独立折射网格：`waterRefractionMaterial`（`markDistortionMaterial`，仅写 distortion MRT，颜色恒 0，`high / med` 开）；
  - 河床焦散贴花：`waterCausticsMaterial`（程序化 `fbm01` 双层干涉亮丝沿 `worldVelocity` 漂移，`high / med` 开）；
  - 解析环波与湿痕：`ringWave` / `wetMarkMaterial`（Cauchy–Poisson 环波梯度 + 噪声侵蚀变干，普通混合 0 自发光）；
  - K01 溅水珠：`K01-quarks.js` 程序化软圆水珠（普通混合，0 贴图）。
- 美术参照（仅作只读焦散观感对照，未复制进仓，未作量法锚点）：`_ref_/fx/_bench/verekia__tslfx/tslfx_water_sheet.jpg`（MIT）；环波思路参考 `_ref_/fx/humpalumps__ultra-elements/src/spells/water.js:1-25, 314-330`（MIT）。

## D11

- 本示范（D11「流体火球 + 爆燃（与 D1 图集火球对照）」）**未新增任何运行时贴图文件**；`d11-scorch` 复用仓内既有 `atlas:decal_256.png` 与 `atlas:tiles_256.png`（`high / med` 合计 `684 KB`，`low` 档 `172 KB`）。
- 火球头、爆燃、接力烟团、尘环与火星全部由程序化 TSL 节点与 2D Stable Fluids 渲染目标驱动：
  - 实心热核与蓄力旋吸：`F03-fluid-fireball.js` `coreOrbMaterial` / `blastCoreMaterial`（核心 `FIRE_RAMP_S4` 黑体色带 + `fbm01` 扰动）；
  - 火球头与爆燃流体：`F03-fluid-fireball.js` / `F04-fluid-blast.js`（`fluidFireMaterials` + 命中同一步世界系 `copyFrom(head, { map: 'world' })` 交接、`combinedBlastMaterial` 单张合并火烟）；
  - 尾端世界系接力烟团：`relaySmokeNode`（`fbm01` 程序化卷烟 + 核心 `smokeShade`，普通混合，0 贴图）；
  - 贴地尘环与余烬：`groundDustRingMaterial`（程序化 `fbm01` 环带）与 `K01-quarks.js` 程序化 `softDot` 余烬。
- 美术参照（仅作只读观感对标与并排对照页，未复制进仓）：`_ref_/fx/_bench/francosae__maneki-vfx/deck-explosion-detail-sheet.png`（跳过 f6）；命中节拍对照本仓 D1 图集火球。

## D12

- 本示范（D12「天雷：分形分叉闪电 + 余辉 + 电离烟」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更。
- 全部闪电、星芒、焦痕与电离烟尘均为本仓程序化生成：
  - 分形闪电：`C08-lightning.js` / `bolt-core.js` 深度 6 中点位移主干与父子连通树分叉，单份 ribbon 高斯片元剖面（蓝白核 `#f6f4ff`、电紫蓝 `#8f7bff`、深紫 `#3a2bd8`）；
  - 落点冲击与焦痕：`C09` 程序化柔和爆闪核、噪声破碎外扩波、不对称电击芒刺与 `NormalBlending` 暗炭底 + 暖色裂芯焦痕；
  - 电离烟：`F05-ion-smoke.js` `ionReaction = { tsl, cpu }` 将 A 通道电离度转入 B 通道灰烟，顶边噪声侵蚀。
- 美术参照（仅作只读对标）：`_ref_/fx/_bench/francosae__maneki-vfx/fx-lightning-sheet.png` 与 `_ref_/fx/_bench/jango-git__sparcoon-editor/lightning-crack-sheet.png`。

## D13

- 本示范（D13「风刃 + 尘卷（狂风）」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更。
- 全部新月风刃、螺旋尘带、叶片、碎屑、速度线、尘裙与刮痕均为本仓程序化生成：
  - CPU 风刃尾流：`F06-wind-wake.js` / `wind-core.js` 显式网格 `grid` 与 `dustLiftReaction = { tsl, cpu }`，实例化单面两三角形叶片/碎屑与合并速度线网格；
  - GPU 尘卷：`F07-dust-devil.js` 核心 `fluidDustMaterial({ bands, edge: 'hard', outline: true, lowpass: 1.5 })` 圆柱映射螺旋尘带 + 二维螺旋云噪声；
  - 地面接触：径向螺旋噪声尘裙与摆线刮痕贴地淡出，独立折射边网格仅 `high / med`。
- 美术参照（仅作只读剪影/运动对标，不复制软纱质感或素材）：`_ref_/fx/_bench/francosae__maneki-vfx/deck-whirlwind-sheet.png` 与 `_ref_/fx/_bench/mrdoob__three.js/three_webgpu_tsl_vfx_tornado.html_sheet.jpg`。
