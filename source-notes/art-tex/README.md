# art-tex —— 特效贴图的来源：流体烘焙器 + 单帧后处理

这里是 `demo/assets/vfx-tex/`（D1、D2 用的运行时贴图）怎么来的全部脚本与输入。贴图本身的来源、尺寸、sha1 登记在 `source-notes/asset-sources.md`。

## 文件

| 文件 | 干什么 |
| --- | --- |
| `baker.js` | 烘焙器：WebGL2 里跑三维流体模拟（温度、密度、速度场）再体渲染成序列帧。四个预设：`fire_loop`（循环火舌）、`explosion`（爆炸转烟）、`smoke`、`dust`。随机量只来自预设里写死的种子 |
| `bake.html` | 加载 `baker.js` 的空页面（`bake.py` 用无头 Chrome 打开它） |
| `bake.py` | 驱动：逐帧读回浮点帧、拼图集、量化（确定性抖动）、出接触表。单烘一个预设：`python source-notes/art-tex/bake.py fire_loop --out <目录> --twice` |
| `finalize.py` | 四套图集定稿：每套各起两次全新的浏览器进程烘，比对 PNG 逐字节与浮点帧；写 `<名>_8x8_{1024,512,256}.png`、接触表、读数 `summary.json` |
| `edge_stats.py` | 量图集每帧离格边 4 px 的 alpha 峰值与包围盒（格边要留透明，不然相邻格渗色） |
| `gen/*.png` | AI 生成图后处理后的母版（10 张，`pack.py` 的输入）；`gen/prompts.json` 是它们的生成记录（模型、日期、提示词、后处理步骤） |
| `gen/proc_stage1.py` | 生成图的后处理脚本，原样留档。它读的原始输出目录没有进仓，只作步骤说明 |
| `slash.py` | D2 刀光带的三张贴图（刀身、刀尖亮线、柔光），全是代码画的：numpy、4 倍超采样、整数哈希随机，逐字节可复现；由 `pack.py` 调用 |
| `pack.py` | 把烘焙图集和母版处理成运行时贴图，写 `demo/assets/vfx-tex/` 与 `manifest.json`；`--check` 只核对逐字节一致 |
| `register.py` | 生成 / 核对 `source-notes/asset-sources.md` |

## 重新生成

在仓库根执行。要装 numpy、Pillow、playwright，本机要有 Chrome；烘焙产物写到仓库外的目录（系统临时目录），不进仓。

```
python source-notes/art-tex/finalize.py <仓库外的目录>          # 约 6 分钟：四套图集各烘两遍
python source-notes/art-tex/pack.py --baked <那个目录> --check  # 重新生成的运行时贴图和仓里的逐字节一致才退出 0
python source-notes/art-tex/pack.py --baked <那个目录>          # 重写 demo/assets/vfx-tex/（改了预设或后处理之后）
python source-notes/art-tex/register.py                         # 重写素材来源登记
python source-notes/art-tex/pack.py --check                     # 不烘：只核对由母版生成的那 10 张
```

## 口径

- 图集：8 × 8 共 64 帧，帧 0 在左上、行优先。RGB 是 sRGB 编码的「线性、预乘 alpha」颜色，A 是线性不透明度。格边向内 4 px 的 alpha 为 0。
- 缩小一律在线性预乘空间做整数倍盒式平均；量化用确定性抖动（`bake.py` `quantize`）。
- 运行时只用两套烘焙图集：`fire_loop`（512 / 256）和 `explosion`（512）。`smoke`、`dust` 两套阶段 1 比较过，尘团和烟团最后用了单帧图（看图定的，见 `source-notes/p2-notes.md` §9），预设留着备用。
- 细节平铺图不烘进序列帧：一格只有 64–128 px，存不下比格子更细的纹理；留到运行时着色器里采样（`code/threejs/sprite-fx.js`）。
- 同参数重烘逐字节一致，前提是同一台机器、同一版 Chrome 与显卡驱动（模拟在 GPU 上跑）。换了硬件结果可能差最后一位，那时以重新烘出来的为准、重跑 `register.py`。
