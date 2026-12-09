<div align="center">

# 游戏特效指南（施工中）

**Game VFX Guide** · three.js 3D 游戏特效 · 图文指南 + 交互实验室 + 4 个 Agent Skill

[![License: MIT](https://img.shields.io/badge/License-MIT-7ef29d?style=flat-square)](LICENSE)
[![Agent Skills](https://img.shields.io/badge/Agent%20Skills-4-f3c969?style=flat-square)](skills)

[实验室源码（占位）](demo/vfx-lab.html) · [图文指南（骨架）](游戏特效指南.md) · [技术基线 ADR](source-notes/adr-001-threejs-baseline.md)

</div>

---

> [!WARNING]
> 本仓库处于 **P0 立项骨架**阶段：技能正文、实验室、参考实现和图文都还没写。下面只列出目录和计划，正文在 P4 阶段补齐。

## 这是什么

一份给独立游戏开发者与 AI 编程助手的 three.js 3D 游戏特效工程手册，首版只覆盖 three.js：主线用 `WebGPURenderer` + TSL，浏览器不支持 WebGPU 时自动退回 WebGL2；2D 像素特效放第二版。

## 四个 Agent Skill（施工中）

| 技能 | 职责 |
|---|---|
| [`game-vfx-brief`](skills/game-vfx-brief/SKILL.md) | 把「特效太花 / 不够炫 / 糊屏 / 卡」翻译成施工任务卡 |
| [`game-vfx-add`](skills/game-vfx-add/SKILL.md) | 用 `VFXDirector.spawn(id, params)` 统一入口分 5 步接入特效 |
| [`game-vfx-budget`](skills/game-vfx-budget/SKILL.md) | 低 / 中 / 高三档预算、静态审计、运行时自动降档 |
| [`game-vfx-eval`](skills/game-vfx-eval/SKILL.md) | 先取证再按 V1–V8 打分，输出 P0 / P1 / P2 清单 |

## 目录

| 路径 | 内容 | 阶段 |
|---|---|---|
| `demo/vfx-lab.html` | 交互实验室（目前是占位页） | P2 |
| `code/threejs/` | `VFXDirector` 参考实现，与 `skills/game-vfx-add/examples/threejs/` 逐字节一致 | P2 |
| `skills/` | 4 个自包含 Agent Skill | P1–P3 |
| `images/` | GIF 与浅 / 深双套示意图 | P4 |
| `scripts/` | 一键安装脚本（PowerShell / Bash） | P0 |
| `source-notes/` | 门禁脚本、ADR、第三方选型与协议账 | P0 起 |

## 安装（发布后可用）

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/chaojijunquan/game-vfx-guide/main/scripts/install_skills.sh | bash
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/chaojijunquan/game-vfx-guide/main/scripts/install_skills.ps1 | iex
```

## 协议

本仓库代码与文字采用 [MIT](LICENSE)。第三方库的选型与协议见 [第三方选型与协议账](source-notes/research/third-party-ledger.md)。
