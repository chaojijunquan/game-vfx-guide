# 第三方选型与协议账

- 来源：项目根目录 `threejs-vfx-projects.md`（2026-12-08 调研，GitHub API + 各仓 LICENSE 人工核对），本仓提炼。
- 本仓 P0 复核：three.js、three.quarks、postprocessing、THREE.MeshLine 四项在 2026-12-08 用 `npm view` 与 `gh api repos/<owner>/<repo>/license` 复核过，详见 [ADR-001](../adr-001-threejs-baseline.md)。其余条目沿用调研结论，未逐个复核，引用前须再核一次 LICENSE 原文。
- 规则：实验室与参考实现**只引用 MIT / Zlib 协议**的代码，并在 `demo/vendor/<库名>/` 保留原 LICENSE；无协议的仓库默认保留所有权利，**只参考思路，不复制代码**。

## 一、运行时依赖（进 `demo/vendor/`，P2 下载；主线为 WebGPURenderer + TSL）

| 项目 | 协议 | 版本（ADR-001 钉死） | 用途 |
|---|---|---|---|
| [mrdoob/three.js](https://github.com/mrdoob/three.js) | MIT | `three@0.187.0` | 渲染核心（`WebGPURenderer` + TSL，自动退回 WebGL2）；自带 `RenderPipeline`、`tsl/display` 后处理节点、`Line2NodeMaterial` |
| [Alchemist0823/three.quarks](https://github.com/Alchemist0823/three.quarks) | MIT | `three.quarks@0.18.0` + `quarks.core@0.18.0` | 粒子系统、拖尾渲染模式（用 `three.quarks/webgpu` 入口） |

### WebGL 生态对照（只进 references，不进 `demo/vendor/` 与主线代码）

这两个库只支持 `WebGLRenderer`，不能被 WebGPURenderer 使用（证据见 ADR-001 第 3.2 节）。

| 项目 | 协议 | 版本 | 对照讲的内容 |
|---|---|---|---|
| [pmndrs/postprocessing](https://github.com/pmndrs/postprocessing) | Zlib | `postprocessing@6.39.6`（peer `three < 0.188.0`） | 选择性 bloom、冲击波、色差的 WebGL 写法 |
| [spite/THREE.MeshLine](https://github.com/spite/THREE.MeshLine) | MIT | `three.meshline@2.0.0` | 刀光、拖尾粗线的 WebGL 写法 |

## 二、可引用（MIT / Zlib，可在指南里引用代码或改写，需保留版权与协议文字）

| 项目 | 协议 | 可参考的内容 | 备注 |
|---|---|---|---|
| [Humpalumps/ultra-elements](https://github.com/humpalumps/ultra-elements) | MIT | 39 个元素法术、GPU 粒子池、冲击波、缎带、性能基准表 | WebGL2，可与 references 的「WebGL 生态对照」一起讲 |
| [sparklecatta-lang/XSXB-Slash](https://github.com/sparklecatta-lang/XSXB-Slash) | MIT | 刀光与格挡 10 层叠法、蓄力→咬合顿帧→震颤→弹开 | 顿帧时序归 `game-hit-feel-add` |
| [tsuyatt/rollshade](https://github.com/tsuyatt/rollshade) | MIT（GitHub 识别为 NOASSERTION，LICENSE 已人工核对；站点导出 CC0） | 招式 × 元素分类、命中事件带建议 shake / hitStop、自带 agent skill 写法 | WebGPU + TSL，与本仓主线一致；只参考思路与分类，不复制进实验室 |
| [iamtechartist/spell-vfx-pack](https://github.com/iamtechartist/spell-vfx-pack) | MIT | 闪电、流体火焰等 shader 案例 | WebGPU + TSL |
| [achrefelouafi/VFXPlaygroundGen2ThreeJS](https://github.com/achrefelouafi/VFXPlaygroundGen2ThreeJS) | MIT | 电影感法术拆解与调参 | WebGPU + TSL，three r185 |
| [888wing/pixel-vfx-codex](https://github.com/888wing/pixel-vfx-codex) | MIT（GitHub 识别为 NOASSERTION，已人工核对） | 大招六阶段结构（Pose → Charge → Shape → Motion → Impact → Aftermath） | 像素风，第二版 2D 线更相关 |
| [bgbg108555/vfx3d-arsenal](https://github.com/bgbg108555/vfx3d-arsenal) | MIT | 预设分类目录 | 品质未验证 |
| [creativelifeform/three-nebula](https://github.com/creativelifeform/three-nebula) | MIT | 粒子库选型对比 | — |
| [wass08/wawa-vfx](https://github.com/wass08/wawa-vfx) | MIT | 粒子基础教学、缓动函数 | — |
| [mustache-dev/Three-VFX](https://github.com/mustache-dev/Three-VFX) | MIT | WebGPU 粒子、软粒子、meshline 拖尾 | WebGPU |
| [travisdmathis/plume](https://github.com/travisdmathis/plume) | MIT | 子发射器、跟随骨骼的缎带拖尾 | pre-1.0，要求 WebGPU |
| [verekia/tslfx](https://github.com/verekia/tslfx) | MIT | 冲击 shader、统一归一化 time 便于慢放 | TSL，早期阶段 |
| [SahilK-027/Lightning-VFX](https://github.com/SahilK-027/Lightning-VFX) | MIT | 程序化闪电、地面裂纹 | — |
| [FarazzShaikh/THREE-CustomShaderMaterial](https://github.com/FarazzShaikh/THREE-CustomShaderMaterial) | MIT | 溶解、受击闪白等材质叠加的实现基础 | — |
| [gkjohnson/threejs-sandbox](https://github.com/gkjohnson/threejs-sandbox) | MIT（作者希望署名） | 描边、动态模糊、镜头特效 | 作者注明是实验代码 |
| [pmndrs/drei](https://github.com/pmndrs/drei) | MIT | Trail、Sparkles、Outlines 的思路 | R3F 生态 |
| [lejrimostfa/force-field-vfx-threejs](https://github.com/lejrimostfa/force-field-vfx-threejs) | MIT | 火焰、烟雾 shader | WebGPU |
| [mrdoob/three.js examples](https://github.com/mrdoob/three.js/tree/dev/examples) | MIT | `webgl_postprocessing_unreal_bloom`、`webgl_shader_lava`、`webgpu_tsl_vfx_*` | 官方基准 |
| [00vchannel/00GameDevs-VFX-Library](https://github.com/00vchannel/00GameDevs-VFX-Library) | 仓库无 LICENSE；`ASSET-LICENSE.md` 声明网站**导出的特效代码**为 MIT | 特效目录与分类 | 只能引用网站导出的代码，并保留版权与协议文字；仓库本身不可复制 |

## 三、只能参考思路（无协议，不复制任何代码）

| 项目 | 状态 | 可参考的思路 |
|---|---|---|
| [mkkellogg/TrailRendererJS](https://github.com/mkkellogg/TrailRendererJS) | 无协议文件（2026-12-08 复核：`gh api repos/mkkellogg/TrailRendererJS/license` → HTTP 404） | 给任意物体挂运动拖尾、自定义截面 |
| [cortiz2894/flow-shield-effect](https://github.com/cortiz2894/flow-shield-effect) | 无协议文件（2026-12-08 复核：`gh api .../license` → HTTP 404） | R3F + GLSL 能量护盾 |
| cortiz2894/charged-blast-vfx | 无协议文件（据调研文档） | 蓄力爆发 |
| JatinChopra/emissive-dissolve-effect | 无协议文件（据调研文档） | 自发光溶解 |

## 四、引用约定

1. 进 `demo/vendor/` 的库：整份原 LICENSE 文件放进该库目录，`verify_repo.py` 逐个检查。
2. 指南或 references 里改写自 MIT 仓的片段：在片段旁注明来源仓库与协议，并在本文件登记。
3. 无协议仓：只用自己的话描述原理，不贴代码、不贴着色器、不截其 demo 画面。
4. 新增条目前先跑 `gh api repos/<owner>/<repo>/license`，HTTP 404 或 `NOASSERTION` 时打开 LICENSE 原文人工核对。
