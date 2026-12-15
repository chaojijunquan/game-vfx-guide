#!/usr/bin/env python3
"""register.py —— 生成 / 核对素材来源登记 source-notes/asset-sources.md（每个贴图文件一行：文件、尺寸、sha1、来源）。

用法（在仓库根）：
  python source-notes/art-tex/register.py            按仓里现有文件重写登记
  python source-notes/art-tex/register.py --check    只核对：登记和仓里文件对得上才退出 0（verify_repo.py 也查同一件事）

登记的范围：demo/assets/vfx-tex/*.png（运行时贴图）和 source-notes/art-tex/gen/*.png（AI 生成图后处理后的母版）。
来源文字写在本脚本的 RUNTIME 表里（哪张图由哪些输入、哪几步得到）；提示词取自 gen/prompts.json。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
TEX = ROOT / "demo" / "assets" / "vfx-tex"
GEN = HERE / "gen"
OUT = ROOT / "source-notes" / "asset-sources.md"

BAKE = "本仓烘焙器生成（`source-notes/art-tex/baker.js` 流体模拟 + 体渲染，预设 `{preset}`，64 帧、每格 128 px，线性预乘空间整数倍盒式缩小）；命令见下文「重新生成」；`pack.py` 原样拷贝"
CODE = "代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slash.py` `{fn}`（{what}；{ss} 倍超采样后线性空间盒式平均，随机数是整数哈希），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`"
CODE_D3 = "代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/dissolve.py` `{fn}`（{what}；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`"
CODE_D4 = "代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/shield.py` `{fn}`（{what}；随机数是整数哈希，重跑逐字节一致），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`"
CODE_D5 = "代码生成，不是 AI 生图、不用外部素材：`source-notes/art-tex/slam.py` `{fn}`（{what}；随机数是整数哈希，重跑逐字节一致；后处理：无，直接量化到 8 位），`pack.py` 写出；重新生成：`python source-notes/art-tex/pack.py --baked demo/assets/vfx-tex`"
AI = "AI 生成：Google Gemini API `gemini-nano-banana-3`，2026-12-09，含 SynthID 隐形水印，经后处理"
# 运行时贴图 → 来源。inputs 是 gen/prompts.json 里的生成名。
RUNTIME = {
    "fire_loop_8x8_512.png": BAKE.format(preset="fire_loop"),
    "fire_loop_8x8_256.png": BAKE.format(preset="fire_loop"),
    "explosion_8x8_512.png": BAKE.format(preset="explosion"),
    "fire_burst_256.png": (["c3_fire_00"], "`pack.py`：线性预乘空间 2 × 2 盒式缩到 256，确定性抖动量化"),
    "fire_ball_256.png": (["c3_fire_07"], "`pack.py`：线性预乘空间 2 × 2 盒式缩到 256，确定性抖动量化"),
    "smoke_puff_256.png": (["c2t_smoke_00"], "`pack.py` `grey_premul`：取自阴影明暗（亮度 ÷ alpha）、按 98 分位归一，转成中性灰预乘（颜色留给运行时乘），缩到 256"),
    "dust_burst_256.png": (["c6t_dust_02"], "`pack.py` `grey_premul`：同上，缩到 256"),
    "ember_2x2_128.png": (["c4_ember_01", "c4_ember_05"], "`pack.py` `ember_sheet`：每张按连通域取最亮的两颗火星，裁成方格、4 倍超采样后盒式平均到 64 px、收紧光晕、格边收到 0，拼 2 × 2"),
    "ember_2x2_64.png": (["c4_ember_01", "c4_ember_05"], "`pack.py` `ember_sheet`：同上，每格 32 px"),
    "decal_256.png": (["c5_scorch_01", "c5_scorch_02"], "`pack.py` `decal`：合包成数据贴图（R 焦痕明暗开平方 · G 焦痕不透明度 · B 放射裂纹遮罩），缩到 256"),
    "decal_128.png": (["c5_scorch_01", "c5_scorch_02"], "`pack.py` `decal`：同上，缩到 128"),
    "tiles_256.png": (["c1_tile_00", "c1_tile_02"], "`pack.py` `tiles`：各按 2%–98% 分位归一，合包成数据贴图（R 细密卷曲湍流 · G 柔和分形团块 · B R 的 64 px 低频版），缩到 256"),
    "tiles_128.png": (["c1_tile_00", "c1_tile_02"], "`pack.py` `tiles`：同上，缩到 128"),
    "slash_body_1024.png": CODE.format(fn="body(1024, 256)", what="D2 刀光带刀身：近白 / 本色 / 深色三档硬边色阶 + 细亮丝 + 深蓝描边，轮廓是每行各自的熄灭年龄（u = 年龄、v = 刀根到刀尖）", ss=4),
    "slash_body_512.png": CODE.format(fn="body(512, 128)", what="同上，med / low 档用的小图", ss=4),
    "slash_edge_512.png": CODE.format(fn="edge(512, 64)", what="D2 刀尖亮线：一条主线 + 两根细丝，由粗收尖", ss=4),
    "slash_edge_256.png": CODE.format(fn="edge(256, 32)", what="同上，med 档用的小图", ss=4),
    "slash_glow_128.png": CODE.format(fn="glow(128, 32)", what="D2 内层柔光（high / med 档）：刀头亮、往两侧淡出的软带，每一行跟着刀身那一行的熄灭年龄提前收到 0", ss=4),
    "dissolve_noise_256.png": CODE_D3.format(fn="noise_png(256)", what="D3 溶解噪声（数据贴图，四方连续）：R 轻度域扭曲的 3 层分形噪声（溶解前沿，低频为主、前沿起伏成大块而不碎）· G 周期 Worley F2 − F1 裂纹 · B 高频细颗粒；各通道按 1%–99% 分位归一"),
    "dissolve_noise_128.png": CODE_D3.format(fn="noise_png(128)", what="同上，low 档用的小图（256 的 2 × 2 盒式平均）"),
    "ash_flakes_4x4_256.png": CODE_D3.format(fn="flakes_png(256)", what="D3 灰烬碎片图集 4 × 4：每片 5–8 个顶点的不规则多边形 + 撕裂毛刺，部分被咬掉一口或带洞，长宽比与朝向各不相同；R 烧边 · G 颗粒 · B 折痕受光 · A 覆盖度（4 倍超采样盒式平均）"),
    "ash_flakes_4x4_128.png": CODE_D3.format(fn="flakes_png(128)", what="同上，low 档用的小图（同一组参数按 32 px 一格重新生成）"),
    "ink_puff_2x2_256.png": CODE_D4.format(fn="puffs_png(256)", what="D4 格挡精防档的墨烟图集 2 × 2：每格一团域扭曲分形噪声 × 不规则径向衰减（几瓣起伏 + 2–4 缕卷须，长宽比与朝向各不相同）；R 浓淡 · G 低频高度场的方向导数受光 · B 侵蚀键（边缘低、团心高）· A 软边覆盖度，格边留 8% 透明"),
    "ink_puff_2x2_128.png": CODE_D4.format(fn="puffs_png(128)", what="同上，low 档用的小图（同一组参数按 64 px 一格重新生成）"),
    "toon_dust_2x2_256.png": CODE_D5.format(fn="puffs_png(256)", what="D5 落地冲击波的卡通尘团图集 2 × 2：每格 5–8 个大小不一的球冠鼓包挤成一团（团心一个大鼓包、底下两个把底边撑平，轮廓按低频噪声微微起伏）；R 厚度 · G 球冠法线受光（左上前方）· B 侵蚀键（团心高、混低频噪声）· A 硬边覆盖度（1.5 纹素过渡），格边留 6% 透明"),
    "toon_dust_2x2_128.png": CODE_D5.format(fn="puffs_png(128)", what="同上，low 档的小图（同一组参数按 64 px 一格重新生成；D5 low 档不出扬尘，清单照三档列出）"),
}
# 后处理函数的一句话说明（gen/proc_stage1.py）
STEP_NOTE = {
    "black_to_premul": "黑底转预乘：alpha = max(r, g, b)，减掉 6/255 的噪声底，按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放",
    "transparent": "透明底输出：按 alpha 包围盒裁成正方形并留 6% 边，Lanczos 缩放（desat = 去色）",
    "white_to_decal": "白底转贴花：alpha 取自亮度，从白底反混出颜色，按包围盒裁方留 3% 边，Lanczos 缩放",
    "convert": "转灰度后与自身平移半张的副本交叉混合成四方连续（seamless），Lanczos 缩放",
}


def png_size(p: Path) -> tuple[int, int]:
    b = p.read_bytes()[:24]
    if b[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{p} 不是 PNG")
    return struct.unpack(">II", b[16:24])


def sha1(p: Path) -> str:
    return hashlib.sha1(p.read_bytes()).hexdigest()


def rows() -> tuple[list[tuple[str, str, str, str]], list[tuple[str, str, str, str]], dict]:
    prompts = json.loads((GEN / "prompts.json").read_text(encoding="utf-8"))
    items = {i["name"]: i for i in prompts["items"]}
    runtime = []
    for p in sorted(TEX.glob("*.png")):
        src = RUNTIME.get(p.name)
        if src is None:
            raise SystemExit(f"[ERROR] {p.name} 没有来源说明：在 register.py 的 RUNTIME 表里补上")
        if isinstance(src, tuple):
            names, step = src
            masters = "、".join(f"`{items[n]['master']}`" for n in names)
            src = f"{AI}。母版 {masters}（提示词与母版的后处理见下文）；再经 {step}"
        w, h = png_size(p)
        runtime.append((f"`demo/assets/vfx-tex/{p.name}`", f"{w} × {h}", f"`{sha1(p)}`", src))
    for name in RUNTIME:
        if not (TEX / name).is_file():
            raise SystemExit(f"[ERROR] RUNTIME 表里的 {name} 不在 demo/assets/vfx-tex/ 里")
    masters = []
    by_master = {i["master"]: i for i in prompts["items"]}
    for p in sorted(GEN.glob("*.png")):
        it = by_master.get(p.name)
        if it is None:
            raise SystemExit(f"[ERROR] {p.name} 不在 gen/prompts.json 里")
        w, h = png_size(p)
        note = STEP_NOTE[it["postprocess"].split("(")[0]]
        masters.append((f"`source-notes/art-tex/gen/{p.name}`", f"{w} × {h}", f"`{sha1(p)}`",
                        f"{AI}。生成名 `{it['name']}`（{it['size']}、{it['aspect']}，{'透明底输出' if it['background'] == 'transparent' else '纯色底'}）；"
                        f"后处理 `{it['postprocess']}`：{note}"))
    return runtime, masters, prompts


def table(rs: list[tuple[str, str, str, str]]) -> str:
    out = ["| 文件 | 尺寸 | sha1 | 来源 |", "| --- | --- | --- | --- |"]
    out += [f"| {a} | {b} | {c} | {d} |" for a, b, c, d in rs]
    return "\n".join(out)


def render() -> str:
    runtime, masters, prompts = rows()
    lines = [
        "# 素材来源登记",
        "",
        "> 本文件由 `source-notes/art-tex/register.py` 生成，不要手改；贴图变了就重跑它。`source-notes/verify_repo.py` 会核对：",
        "> `demo/assets/vfx-tex/` 和 `source-notes/art-tex/gen/` 下每个 PNG 都在这里有一行，尺寸和 sha1 与文件一致。",
        "",
        "这里登记的是特效用到的贴图。贴图有两种来源：",
        "",
        "- **本仓烘焙器生成**：`source-notes/art-tex/` 里的流体烘焙器（WebGL2 模拟 + 体渲染）跑出来的序列帧图集。是本仓代码的产物，同参数重烘逐字节一致。",
        f"- **AI 生成**：{prompts['generator']} `{prompts['model']}`，{prompts['date']} 生成的单帧图，含 SynthID 隐形水印，经后处理（裁剪、缩放、去底、通道重组）后使用。",
        "",
        "## 许可说明",
        "",
        "- 仓库的 MIT 许可（根目录 `LICENSE`）覆盖本仓的代码与脚本，也覆盖烘焙器生成的贴图。",
        "- AI 生成的图像在部分法域可能不受版权保护。MIT 许可对下表里标了「AI 生成」的贴图的效力以本登记的说明为准："
        "它只在作者对这些图像依法享有权利的范围内适用，不保证这些图像在各法域受版权保护；后处理脚本、合包方式和清单是本仓的代码与数据，照常按 MIT。"
        "使用这些贴图前请按所在法域的规定和生成服务的使用条款自行判断。本说明不是法律意见。",
        "- 这些图带有生成服务加入的 SynthID 隐形水印。后处理（缩放、裁剪、通道重组）之后水印是否还能检出，没有验证。",
        "",
        "## 运行时贴图（`demo/assets/vfx-tex/`）",
        "",
        "清单是同目录的 `manifest.json`（哪一档用哪个文件、颜色口径、图集格数）。这些贴图不随技能包分发（`code/` 才镜像进 `skills/game-vfx-add/examples/`）。",
        "",
        table(runtime),
        "",
        "## AI 生成图的母版（`source-notes/art-tex/gen/`）",
        "",
        "`pack.py` 的输入。原始输出（1024 px 的 jpg / png）没有进仓，这里是后处理之后的版本；后处理脚本 `gen/proc_stage1.py` 原样留档作步骤说明。",
        "",
        table(masters),
        "",
        "## 提示词",
        "",
        "生成时用的提示词原文（取自 `source-notes/art-tex/gen/prompts.json`）：",
        "",
    ]
    for it in prompts["items"]:
        lines += [f"- `{it['name']}`（{it['category']}）：{it['prompt']}"]
    lines += [
        "",
        "## 重新生成",
        "",
        "在仓库根执行（要装 Python 的 numpy、Pillow、playwright，本机要有 Chrome；烘焙产物写到仓库外的目录）：",
        "",
        "```",
        "python source-notes/art-tex/finalize.py <仓库外的目录>          # 烘四套图集，每套各起两次全新的浏览器比对逐字节",
        "python source-notes/art-tex/pack.py --baked <那个目录> --check  # 核对：重新生成的运行时贴图和仓里的逐字节一致",
        "python source-notes/art-tex/pack.py --baked <那个目录>          # 或者重写 demo/assets/vfx-tex/",
        "python source-notes/art-tex/register.py                         # 贴图变了之后重写本登记",
        "```",
        "",
        "同参数重烘逐字节一致的前提是同一台机器、同一版 Chrome 与显卡驱动（模拟在 GPU 上跑，换硬件浮点结果可能差最后一位）；`pack.py` 的单帧部分只依赖 numpy 与 Pillow。",
        "",
    ]
    lines += FLUID_SECTIONS
    return "\n".join(lines)


# 流体 v1.1 的两个锚点（FLUID-DESIGN §15.4：「流体参考（协议核实）」与「D9」两节由生成器带出，--check 才能过；
# 第 4 次返修主会话裁定写进生成器模板，不再手加到生成结果里）。D9 落地时改这里的 D9 节再重跑本脚本。
FLUID_SECTIONS = [
    "## 流体参考（协议核实）",
    "",
    "- PavelDoGreat/WebGL-Fluid-Simulation：2026-12-13 读 GitHub `LICENSE` 原文，MIT License，「Copyright (c) 2017 Pavel Dobryakov」。"
    "本仓流体代码只借结构思路（受力 → 投影 → 平流的 pass 次序、ping-pong），没有拷贝代码。",
    "- `_ref_/fx/humpalumps__ultra-elements`：`LICENSE` 为 MIT（Copyright (c) 2026 Humpalumps）。`FluidVolume.glsl.js` 本轮没有借用代码。",
    "- 公开文献：Stam 1999「Stable Fluids」、GPU Gems 1 第 38 章、Fedkiw 2001「Visual Simulation of Smoke」，只用算法。",
    "",
    "## D9",
    "",
    "- 本示范（D9「流体篝火盆 + 火把（环穿火）」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 保持零变更（`_meta.sprite_kb = 0 KB`）。",
    "- 全部视觉元素均由程序化 TSL 节点与 2D Stable Fluids 模拟渲染目标驱动：",
    "  - 火与烟：核心 `fluid-material.js`（`FIRE_RAMP_S4`、`SMOKE_LOOK` / `smokeShade`、`flowJitterUV`、`smokeLitNormal`）；",
    "  - K01 火星余烬：`K01-quarks.js` 程序化 `softDot`（`additiveMaterial(null)`，0 贴图）；",
    "  - K01 世界系接力烟团：`F01-fluid-fire.js` `relaySmokeNode`（`fbm01` 程序化卷烟 + 核心 `smokeShade`，普通混合，0 贴图）；",
    "  - 火盆接触阴影与 `low` 档火把软火苗：`F01-fluid-fire.js` 程序化 TSL 材质（`FIRE_RAMP_S4` + `smokeShade`，不复用 M08，0 贴图）；",
    "  - `high` 档热浪扰动：引擎 `distortion.js` `heatHazeMaterial`（0 贴图）；",
    "  - 道具炭床自发光：程序化 `fbm01` 暗红灼炭节点材质（0 贴图）。",
    "- 美术参照（仅作只读视觉对标与并排对照页，未拷贝代码或素材）：",
    "  - 原作抽帧 `f1/sheet.png`（火把横扫与急停甩过头）、`f2/sheet.png`（火盆与圆环穿火）；",
    "  - `_ref_/fx/_bench/jango-git__sparcoon-editor/campfire-sheet.png`（成品篝火锚点，MIT）。",
    "",
    "## D10",
    "",
    "- 本示范（D10「溪流冲刷石块（程序化河槽 + 水面）」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更（`_meta.sprite_kb = 0 KB`）。",
    "- 河床卵石、岸坡、河石、水面法线、泡沫蕾丝、河床焦散、岸边湿痕与溅水珠全部由程序化 TSL 节点、CPU 纯函数（`water-core.js`）与 2D Stable Fluids 模拟渲染目标驱动：",
    "  - 水面材质：`F02-water-stream.js` `waterSurfaceMaterial`（深度吸收色、双相位流图法线读 `worldVelocity`、Schlick 菲涅尔 `F0 = 0.02`、蕾丝泡沫封顶 sRGB ≤ 190、克制太阳闪点）；",
    "  - 独立折射网格：`waterRefractionMaterial`（`markDistortionMaterial`，仅写 distortion MRT，颜色恒 0，`high / med` 开）；",
    "  - 河床焦散贴花：`waterCausticsMaterial`（程序化 `fbm01` 双层干涉亮丝沿 `worldVelocity` 漂移，`high / med` 开）；",
    "  - 解析环波与湿痕：`ringWave` / `wetMarkMaterial`（Cauchy–Poisson 环波梯度 + 噪声侵蚀变干，普通混合 0 自发光）；",
    "  - K01 溅水珠：`K01-quarks.js` 程序化软圆水珠（普通混合，0 贴图）。",
    "- 美术参照（仅作只读焦散观感对照，未复制进仓，未作量法锚点）：`_ref_/fx/_bench/verekia__tslfx/tslfx_water_sheet.jpg`（MIT）；环波思路参考 `_ref_/fx/humpalumps__ultra-elements/src/spells/water.js:1-25, 314-330`（MIT）。",
    "",
    "## D11",
    "",
    "- 本示范（D11「流体火球 + 爆燃（与 D1 图集火球对照）」）**未新增任何运行时贴图文件**；`d11-scorch` 复用仓内既有 `atlas:decal_256.png` 与 `atlas:tiles_256.png`（`high / med` 合计 `684 KB`，`low` 档 `172 KB`）。",
    "- 火球头、爆燃、接力烟团、尘环与火星全部由程序化 TSL 节点与 2D Stable Fluids 渲染目标驱动：",
    "  - 实心热核与蓄力旋吸：`F03-fluid-fireball.js` `coreOrbMaterial` / `blastCoreMaterial`（核心 `FIRE_RAMP_S4` 黑体色带 + `fbm01` 扰动）；",
    "  - 火球头与爆燃流体：`F03-fluid-fireball.js` / `F04-fluid-blast.js`（`fluidFireMaterials` + 命中同一步世界系 `copyFrom(head, { map: 'world' })` 交接、`combinedBlastMaterial` 单张合并火烟）；",
    "  - 尾端世界系接力烟团：`relaySmokeNode`（`fbm01` 程序化卷烟 + 核心 `smokeShade`，普通混合，0 贴图）；",
    "  - 贴地尘环与余烬：`groundDustRingMaterial`（程序化 `fbm01` 环带）与 `K01-quarks.js` 程序化 `softDot` 余烬。",
    "- 美术参照（仅作只读观感对标与并排对照页，未复制进仓）：`_ref_/fx/_bench/francosae__maneki-vfx/deck-explosion-detail-sheet.png`（跳过 f6）；命中节拍对照本仓 D1 图集火球。",
    "",
    "## D12",
    "",
    "- 本示范（D12「天雷：分形分叉闪电 + 余辉 + 电离烟」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更。",
    "- 全部闪电、星芒、焦痕与电离烟尘均为本仓程序化生成：",
    "  - 分形闪电：`C08-lightning.js` / `bolt-core.js` 深度 6 中点位移主干与父子连通树分叉，单份 ribbon 高斯片元剖面（蓝白核 `#f6f4ff`、电紫蓝 `#8f7bff`、深紫 `#3a2bd8`）；",
    "  - 落点冲击与焦痕：`C09` 程序化柔和爆闪核、噪声破碎外扩波、不对称电击芒刺与 `NormalBlending` 暗炭底 + 暖色裂芯焦痕；",
    "  - 电离烟：`F05-ion-smoke.js` `ionReaction = { tsl, cpu }` 将 A 通道电离度转入 B 通道灰烟，顶边噪声侵蚀。",
    "- 美术参照（仅作只读对标）：`_ref_/fx/_bench/francosae__maneki-vfx/fx-lightning-sheet.png` 与 `_ref_/fx/_bench/jango-git__sparcoon-editor/lightning-crack-sheet.png`。",
    "",
    "## D13",
    "",
    "- 本示范（D13「风刃 + 尘卷（狂风）」）**未新增任何运行时贴图文件**，`demo/assets/vfx-tex/` 与 `manifest.json` 零变更。",
    "- 全部新月风刃、螺旋尘带、叶片、碎屑、速度线、尘裙与刮痕均为本仓程序化生成：",
    "  - CPU 风刃尾流：`F06-wind-wake.js` / `wind-core.js` 显式网格 `grid` 与 `dustLiftReaction = { tsl, cpu }`，实例化单面两三角形叶片/碎屑与合并速度线网格；",
    "  - GPU 尘卷：`F07-dust-devil.js` 核心 `fluidDustMaterial({ bands, edge: 'hard', outline: true, lowpass: 1.5 })` 圆柱映射螺旋尘带 + 二维螺旋云噪声；",
    "  - 地面接触：径向螺旋噪声尘裙与摆线刮痕贴地淡出，独立折射边网格仅 `high / med`。",
    "- 美术参照（仅作只读剪影/运动对标，不复制软纱质感或素材）：`_ref_/fx/_bench/francosae__maneki-vfx/deck-whirlwind-sheet.png` 与 `_ref_/fx/_bench/mrdoob__three.js/three_webgpu_tsl_vfx_tornado.html_sheet.jpg`。",
    "",
]


def main() -> int:
    ap = argparse.ArgumentParser(description="Write or check source-notes/asset-sources.md.")
    ap.add_argument("--check", action="store_true", help="只核对，不写文件")
    a = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    text = render()
    if a.check:
        cur = OUT.read_text(encoding="utf-8") if OUT.is_file() else ""
        if cur != text:
            print(f"[FAIL] {OUT.relative_to(ROOT).as_posix()} 和仓里的贴图对不上：重跑 python source-notes/art-tex/register.py")
            return 1
        print(f"[PASS] {OUT.relative_to(ROOT).as_posix()} 与贴图文件一致")
        return 0
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(f"写了 {OUT.relative_to(ROOT).as_posix()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
