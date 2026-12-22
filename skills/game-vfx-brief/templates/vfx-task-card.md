# 特效任务卡：<特效组名>

> 用法：复制本模板，尖括号全部换成实值。卡里不留形容词；没测过的数写「待实测」。
> 顿帧、震屏只写 `hit` 事件建议值，执行归 game-hit-feel-add。

## 卡头

| 项 | 值 |
|---|---|
| 风格 S | <S1–S9；S1 写子档 a–d> |
| 类型 G | <G1–G9> |
| 需要 N | <N 列表，每项标 必做 / 常用 / 少用> |
| 平台 / 目标档 | <pc / mobile>；<H / M / L>；`pixelRatio` 上限 <2 / 1.5 / 1> |
| 粒子路线 | <three.quarks / 自写 compute / 像素管线 / WebGL1 分支> |
| 回放与确定性 | <要：`rng_vfx` + 固定步长 / 不要> |
| 来源策略 | <复用 / 改造 / 自写>；候选：<库名或「由 add 第 1 步找」> |
| 原始诉求 | <用户原话>；翻译结果见各 N 节 |

## 每个 N 一节（复制本节）

### <N 编号 名称>

- 六段时长（s）：预兆 <> · 起手 <> · 主体 <> · 冲击 <> · 余韵 <> · 消散 <>；总长 <>（对照 need-presets 第 2 节范围：<>）
- 缓动：<起手 easeInBack / 冲击 easeOutExpo / 消散 easeInCubic …>

| 层 | 寿命 | 混合 | 进 bloom | 数量或尺寸 | 档位开关 |
|---|---|---|---|---|---|
| 核心 | ≤0.16 s | 加法 | 是 | <> | H M L |
| 辉光 / 光源 | 0.3–0.45 s | 加法 | 是 | <> | H M |
| 火花 | <> | 加法 | 否 | 70 × 力量 | H M L（×1 / 0.6 / 0.3） |
| 烟 / 暗层 | <> | 预乘 | 否 | 少（0.2 倍） | H M |
| 扭曲 | <> | 只偏移 UV | — | <> | H |
| 地面层 | <> | <> | 否 | <> | H M L |

- 元素：<规范名>；core <> / main <> / accent <> / smoke <>（照 effect-anatomy 第 3 节色表）
- 配方候选：<配方 ID>
- 粒子子上限：<数>（PC），<数>（移动）
- `hit` 建议值（只作对照）：role <> · power <> · hitStop <ms> · shake <>
- 红线自检：

| 项 | 目标 | 预估 |
|---|---|---|
| 高亮屏占比峰值 | ≤10%（推荐 <8%） | <> |
| 闪光次数 / 秒 | ≤3 | <> |
| 全屏闪白 | 无；整屏提亮 Δ<0.10、≤3 次/秒、减闪关闭 | <无 / 弱提亮 Δ 预估> |
| 单次刀光弧屏占（N5） | ≤5% | <> |
| 预警到命中（N12） | 0.8–1.8 s | <> |
| 64 px 缩略图 / 正午 | 可认 | <怎么保证：暗衬、描边> |

## 验收

V1–V8 目标分（五分制；AI 代评封顶 4.5、单样本封顶 3.5，任一红线 P0 一票封顶）：

| 项 | 目标分 | 主要证据 |
|---|---|---|
| V1 读图 | <> | 联系表、正午截图 |
| V2 时间结构 | <> | 逐帧时间轴 |
| V3 分层与质感 | <> | 层清单与逐层截图 |
| V4 命中同步 | <> | `hit` 事件与冲击首帧偏差 |
| V5 光敏安全 | <> | 高亮、闪光、全屏读数 |
| V6 风格一致与克制 | <> | 白热占比、烟量 |
| V7 性能预算 | <> | budget 审计结果 |
| V8 工程健壮 | <> | 双跑一致、生命周期、三档切换 |

## budget JSON 草稿

字段与 game-vfx-budget 的输入格式一致。没实测的数一律写 null，预算检查会判 `INCOMPLETE`、退出码 1，提醒去测；写 0 等于声明「实测为零」，会被当成通过。
常驻、循环特效没有时长，删掉 `duration_ms` 这一行；留着 null 会一直判未测。

```json
{
  "platform": "<pc|mobile>",
  "tier": "<high|med|low>",
  "effects": [
    {
      "id": "<特效名>",
      "particles": null,
      "emitters": null,
      "draw_calls": null,
      "overdraw_layers": null,
      "post_passes": null,
      "texture_kb": null,
      "duration_ms": null,
      "flash_times_ms": null,
      "bright_coverage_pct": null,
      "fullscreen_flash": null,
      "has_low_tier_fallback": true
    }
  ],
  "scene": { "peak_concurrent_effects": null, "global_particles": null, "frame_draw_calls": null, "gpu_frame_ms": null },
  "accessibility": { "reduced_flash": true, "reduced_motion": true }
}
```

## 示例行（实验室 D2 三连刀光，实测值）

S3 · G1 · N5 必做 + N1 必做；PC / H；一刀 = body 0.8 m + inner 0.5 m + gold 0.22 m；起手 0.12 s、挥砍 0.18 s、拖尾 0.216 / 0.240 / 0.252 s；
`hit` 建议 hitStop 40 / 12 / 85 ms；单刀屏占 1.98 / 2.46 / 4.07%；高亮峰值 2.211%；闪光时刻 167 / 433 / 850 ms；low 档只画 body。
