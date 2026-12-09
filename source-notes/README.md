# source-notes

本目录放仓库门禁、技术决策与调研账本。

| 文件 | 内容 |
|---|---|
| `verify_repo.py` | 仓库门禁：编码、技能规格、代码同步、死链、视觉资产、第三方协议 |
| [`adr-001-threejs-baseline.md`](adr-001-threejs-baseline.md) | three.js 版本、渲染后端、候选库协议、实验室加载方式 |
| [`research/third-party-ledger.md`](research/third-party-ledger.md) | 第三方项目选型与协议账 |

```bash
python source-notes/verify_repo.py --allow-missing-assets   # P0–P3 骨架阶段
python source-notes/verify_repo.py                          # P4 图文完成后（强制模式）
```

`render_diagrams.py` 与 `record_gifs.py` 在 P4 阶段加入。
