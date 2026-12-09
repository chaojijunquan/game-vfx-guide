---
name: game-vfx-add
description: >-
  给 three.js 3D 游戏接入特效：统一入口 VFXDirector.spawn(id, params)，含对象池、档位降级、独立随机数 rng_vfx 与预算调速器，
  按收益分 5 步接入粒子池、拖尾刀光、shader 材质、后处理、贴花与瞬时光源。
  写代码用本技能；定方案归 game-vfx-brief，定预算归 game-vfx-budget，取证打分归 game-vfx-eval；
  顿帧震屏闪白时序归 game-hit-feel-add，回合制血迹层级归 game-turnbased-vfx，UI 动效归 game-ui-add。
---

# 3D 游戏特效接入（施工中占位）

> 本文件是 P0 骨架占位，正文在 P3 阶段写入；参考实现在 P2 阶段放进 `examples/threejs/`。

## 职责

用唯一入口 `VFXDirector.spawn(id, params)` 管理所有特效的生成、池化、降级与回收。

## 计划中的五步接入（P3）

1. 粒子池
2. 拖尾和刀光
3. shader 材质：溶解、受击闪白、菲涅尔护盾、软粒子
4. 后处理：选择性 bloom、冲击波、色差
5. 贴花和瞬时光源

护栏：池上限、释放 GPU 资源（dispose）、减闪 / 减动开关。

## 边界

- 方案与任务卡 → `game-vfx-brief`
- 预算数值与静态审计 → `game-vfx-budget`
- 录屏取证与打分 → `game-vfx-eval`
- 顿帧、震屏、命中闪白的时序 → `game-hit-feel-add`
- 2D 像素刀光与流派招式参数 → `game-action-*`
- 回合制血迹与画面层级 → `game-turnbased-vfx`
- UI 动效 → `game-ui-add`
