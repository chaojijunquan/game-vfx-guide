# source-notes

本目录放仓库门禁、技术决策、设计书、实测记录和出图脚本。

| 文件 | 内容 |
|---|---|
| `verify_repo.py` | 仓库门禁：编码、技能规格、代码同步、死链、视觉资产、第三方协议、贴图登记、脚本自测、引擎单测；`--browser` 另跑实验室浏览器验收 |
| `sync_examples.py` | 把 `code/` 逐字节镜像到 `skills/game-vfx-add/examples/`；`--check` 只校验 |
| `record_gifs.py` | 从实验室逐帧 seek 录 `images/gif*.gif` 与 `images/lab-screenshot.png`（gif12 HUD 读数特写例外：实时播放边播边截） |
| `render_diagrams.py` + `diagrams.html` | 渲染 `images/diagrams/{light,dark}/fig*.png` 两套示意图（图源在 `diagrams.html`） |
| [`adr-001-threejs-baseline.md`](adr-001-threejs-baseline.md) | three.js 版本、渲染后端、候选库协议、实验室加载方式 |
| [`skill-content-plan.md`](skill-content-plan.md) | 技能内容施工设计书（P2 实验室 · P3 技能正文 · P4 图文） |
| [`p2-notes.md`](p2-notes.md) | 引擎与八个示范特效的实测记录、偏差、已知不足 |
| [`vfx-matrix.md`](vfx-matrix.md) | S × G × N 三维矩阵、元素色表、配方登记 |
| [`smoke-report.md`](smoke-report.md) | P2 冒烟测试结果（页面在 `smoke/`） |
| [`asset-sources.md`](asset-sources.md) | 实验室贴图的来源、尺寸、sha1 登记（生成脚本在 `art-tex/`） |
| [`research/third-party-ledger.md`](research/third-party-ledger.md) | 第三方项目选型与协议账；`research/digests/` 是参考仓拆解笔记 |

```bash
python source-notes/verify_repo.py             # 强制模式（视觉资产缺失即 FAIL）
python source-notes/verify_repo.py --browser   # 另跑 tests/browser/lab_check.py
python source-notes/record_gifs.py             # 重录 GIF 与实验室截图
python source-notes/render_diagrams.py         # 重渲示意图
```
