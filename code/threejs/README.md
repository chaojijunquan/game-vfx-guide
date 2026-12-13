# code/threejs —— VFXDirector 参考实现

three.js r187 版 `VFXDirector` 与配方，是实验室（`demo/vfx-lab.html`）和技能包共用的单一真源：

- 统一入口 `VFXDirector.spawn(id, params)`，命中事件 `hit {point, power, index, role, dir, shake, hitStop}`
- 对象池与优先级淘汰、三档发射乘子 1 / 0.6 / 0.3、按实例派生的特效随机数 `rng_vfx`（`rng.js`）、固定步 1/60 可确定性重放
- 安全闸：减闪封顶、闪光 1 秒滑窗限流、整屏提亮守卫；运行时调速器 `governor.js`
- 后处理管线 `post.js`（选择性 bloom、扭曲、屏幕冲击波、色差、压暗）；读数 `meters.js`、overdraw 诊断 `overdraw.js`
- 配方在 `recipes/`，按配方 ID 命名（如 `M03-shield.js`、`T1-blade-slash.js`、`X01-pixel-pipeline.js`）
- 渲染主线：`WebGPURenderer` + TSL（不支持 WebGPU 时自动退回 WebGL2 后端）；只依赖 three.js 与 three.quarks（均为 MIT，选型见 `source-notes/adr-001-threejs-baseline.md`）

接口、配方作者速查与最小接入示例见 `source-notes/p2-notes.md` §4、§6、§7；技能里的说明见 `skills/game-vfx-add/references/director-design.md`。
未实现的项（距离 LOD、共享池、spawn 的 `seed` / `element` / `tint` / `quaternion`、`post.js` 的 `pixel` / `retro` / `outline` / `afterImage` 开关等）列在指南第 9 章。

## 同步约定

本目录下除本 `README.md` 外的每个文件，都必须与 `skills/game-vfx-add/examples/threejs/` 下的同名文件**逐字节一致**。
修改时只改 `code/threejs/`，再跑 `python source-notes/sync_examples.py` 同步、`--check` 校验；`source-notes/verify_repo.py` 的代码同步检查兜底。

## 贴图

贴图配方（`recipes/C01b-impact-atlas.js`、`recipes/C02b-projectile-atlas.js`、`recipes/T1-blade-slash.js` 等）用到的贴图不在本目录，也不镜像进技能包（26 张 PNG + `manifest.json`，共 1,558,920 字节，约 1.5 MB）：
真源是 `demo/assets/vfx-tex/`（清单 `manifest.json`），由 `atlas.js` 的 `loadAtlasSet(目录, { tier })` 在注册预设之前加载。
每张贴图的来源、尺寸、sha1 登记在 `source-notes/asset-sources.md`；怎么重新生成见 `source-notes/art-tex/README.md`。
