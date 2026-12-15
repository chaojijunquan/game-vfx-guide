# 特效三维矩阵：风格 S × 游戏类型 G × 需要 N

- 版本：2026-12-08，VFX-SYN 合成。依据是四份拆解笔记，留档在 [`research/digests/`](research/digests/)：G1 像素线、G2 3D 法术与刀光、G3 粒子引擎、G4 shader / 后处理 / 拖尾。
- 用途：P2 实验室、P3 技能正文、P4 图文都按本表施工。格子里只写要点和配方 ID，配方的出处统一查第 6 节登记表，格式是「配方 ID → 来源笔记 § → 原仓路径」。
- 红线照旧，不重新定义：高亮屏占比 ≤10%、每秒闪光 ≤3 次、禁止全屏闪白（出处 `game-action-xianxia/scripts/xianxia_array_hitfeel_budget.py` 的 `DEFAULT_LIMITS`，本仓两个 P1 脚本的 `RED_LINES` 存同源副本）。
- 全屏弱提亮（「通天大仙」2026-12-08 拍板）：整屏 WCAG 相对亮度增量 Δ<0.10、每秒 ≤3 次、减闪模式下关闭，三条同时满足才允许；Δ≥0.10 一律按全屏闪白处理。「整屏」指 ≥80% 的屏幕块在 100 ms 内同时变亮。推荐做法（不是硬线）：提亮过程 ≥50 ms、每秒最多 1 次。白色叠层的 alpha 和 Δ 的换算取决于背景：纯黑底上 alpha≈0.35 到 Δ 0.10，sRGB 灰 40 的底上约 0.27，灰 80 上约 0.22，所以按实测 Δ 判，不按 alpha 判。
- 边界：顿帧、震屏的时序归 `game-hit-feel-*`，本表只记参考仓的数值做对照；2D 像素刀光和流派招式参数归 `game-action-*`；回合制血迹和画面层级归 `game-turnbased-vfx`；UI 动效归 `game-ui-add`；试玩总评的光敏项归 `game-playtest-eval`。

## 1 坐标系定义

### 1.1 风格 S1–S9

| 编码 | 一句话定义 | 识别特征 |
|---|---|---|
| S1 像素 / 低分辨率 | 场景先渲到低分辨率网格再整数放大，颜色量化成 4–8 档硬色阶 | 像素格数得清、没有抗锯齿、半透明用 Bayer 抖动、动画按 12–30 fps 抽帧 |
| S1-a 横版复古 | 内部 160×100 或 320×180，12 fps，不抖动，1 px 墨色描边，4–5 档 | 16-bit 侧视，地面按 55% 高度压扁 |
| S1-b 斜俯视像素 | 240×150 或 320×180，20 fps，抖动 0.9，边缘压暗不描边，5–6 档 | 等角俯角 30°、偏航 45°，长硬阴影 |
| S1-c 3D 低分辨率 | 240×150 / 320×180，30 fps，抖动 0.55，边缘压暗，6–7 档 | 透视 34° 镜头 + 量化光照 |
| S1-d 像素 HD | 320×180，标准人物 24×38 px，30 fps（姿势 12 fps），抖动只用于淡出，6–8 档 | 角色 1 px 墨线，细节密 |
| S2 卡通 / 风格化 | 饱和色、2–3 档硬边色阶、粗轮廓、形状夸张 | `step` 硬切边、描边、烟很少、火和水是几何化的块 |
| S3 日式赛璐璐 / 动漫 | 两档阴影加高光块；节奏是「长蓄力、极短释放」；有速度线和集中线 | 白环、月牙刀光、命中瞬间的定格感 |
| S4 写实 / PBR | 色温有物理依据，软粒子、体积烟、光照参与 | 黑体火色、火转黑烟、地面焦痕和湿痕、动态模糊 |
| S5 东方水墨 / 仙侠 | 墨色加留白、低饱和、金线点睛、笔触遮罩 | 墨迹或干笔溶解、花瓣、符箓法阵、用暗烟反衬亮光 |
| S6 科幻霓虹 / 赛博 | 高饱和冷色自发光、扫描线、全息、故障 | 离不开 bloom、六边形护盾、激光、RGB 偏移 |
| S7 低多边形 / 极简 | 平直着色，用几何形状代替粒子，后处理很少 | 三角碎片、硬环、纯色块，基本不用贴图 |
| S8 暗黑 / 哥特 | 整体明度低，高亮稀少、只做点睛，烟雾、血雾和暗角多 | 紫边或暗红边、魂火、灰烬、常驻暗角 |
| S9 PS1 式复古低保真 3D | 低多边形带贴图，场景降分辨率渲染（默认 0.25），顶点吸附到屏幕像素，贴图仿射映射、最近邻采样，色深降到每通道 32 档并加 Bayer 抖动 | 移动时顶点抖动、近处大三角形上的贴图游动扭曲、没有透视校正、渐变上有抖动色带；画面糊但保留贴图细节 |

S1 子档参数出自 G1 §3.1（codex `MODES` 与 pixelfx 尺度）。S9 由 G4 §4 提议，主会话 2026-12-08 裁定单列；管线依据 G4 §0 第 8 条和 §2.2 P13（`RetroPassNode`，r187 与 HEAD 一致）。三者的分界：S1 用 4–8 档色相偏移色阶、1 px 描边、按帧率抽帧（X03 X05 X06 X07）；S7 平涂、几乎不用贴图、不降色深；S9 保留贴图，独有特征是顶点抖动、仿射贴图、色深降级（每通道 32 档均匀量化，约 15 位色，不是 S1 的色相偏移色阶）和 `RetroPassNode`。

### 1.2 游戏类型 G1–G9

| 编码 | 一句话定义 | 识别特征（镜头 / 节奏 / 特效角色） |
|---|---|---|
| G1 动作 / ARPG | 实时近战加技能，单角色演出为主 | 第三人称或俯视追身，命中密集，刀光和命中特效是主角 |
| G2 魂类 / 斜俯视 | 读招、格挡、翻滚的高惩罚战斗 | 斜俯视或越肩视角，常用正交相机；特效必须克制，不能遮住敌人的出招 |
| G3 MOBA / 俯视多人 | 远景俯视，多名单位同屏放技能 | 俯视远景，技能圈和预警是核心；观战和回放要求可复现 |
| G4 射击 FPS / TPS | 枪械和弹道驱动的战斗 | 第一人称时枪口焰离镜头很近，屏占比风险高；弹着点高频出现 |
| G5 回合 / 卡牌 | 按回合结算，演出可以跳过 | 镜头固定或演出镜头；状态长时间挂在单位上；伤害数字的弹出时刻要精确 |
| G6 休闲 / 超休闲 | 短局、低门槛、低端机多 | 拾取、庆祝、转场占比大；后处理很少 |
| G7 弹幕 / STG | 大量弹体加密集命中 | 同屏上千发子弹；闪光频率风险全场最高 |
| G8 塔防 / RTS | 远景、单位多、范围技能多 | 选中描边、范围伤害扫过人群；LOD 和合批是硬要求 |
| G9 平台 / 横版 | 侧视跳跃战斗，含 3D 渲染的 2.5D 横版 | 侧视镜头，地面特效要加竖直元素；冲刺和刀光常见 |

G3 提议的 G10（可玩广告 / H5）不单列：它描述的是平台约束，不是玩法类型，按「L 档 + WebGL1 分支」写进 budget，见 `skill-content-plan.md` §0.2。

### 1.3 需要 N1–N15

| 编码 | 一句话定义 | 识别特征（时长 / 挂载 / 节拍） |
|---|---|---|
| N1 命中 | 攻击接触瞬间的反馈 | 0.15–0.9 s；挂在命中点；节拍 hit；由 `hit` 事件触发（N2、N3、N7 的命中段同样发 `hit`，收尾都落到 N1） |
| N2 投射物 | 飞行物从出手到命中的全程 | 蓄力 0.25–0.5 s，飞行 9–40 m/s，以 N1 收尾；节拍 cast + hit |
| N3 AOE / 法阵 | 有明确范围形状的区域效果 | 2–3.4 s；贴地；范围形状必须等于判定形状 |
| N4 状态 | 持续贴在角色身上的 Buff / Debuff | 循环 1.2–2.4 s，或用 progress 驱动；换角色材质，不是另挂粒子 |
| N5 刀光 / 拖尾 | 武器挥动留下的弧带 | 起手 0.08–0.4 s，挥砍 0.05–0.24 s，拖尾寿命 0.18–0.4 s；只在攻击窗口内发射 |
| N6 环境循环 | 放在世界里的持续特效 | 火把、篝火、天气、传送门；循环 2–12 s 且无接缝 |
| N7 大招 | 多阶段的高潮演出 | 3.6–6.5 s，六阶段，峰值放在总长约 50% 处 |
| N8 拾取 / 升级 / UI 相邻 | 世界里贴着 UI 的一次性反馈：拾取、金币、升级、引导线 | 1–3 s；爆星、弹跳圈、引导线；纯 UI 动效归 `game-ui-add`；选中描边和可交互高亮归 N15 |
| N9 死亡 / 溶解 | 单位消失、碎裂、烧尽 | 1.6–3.6 s；节拍 burst |
| N10 位移 / 残影 | 冲刺、闪现、翻滚的轨迹 | 1.4–2.3 s；残影每 1/30 s 记一个，最多 7 个 |
| N11 格挡 / 护盾 | 防御成功、护盾受击 | 格挡 1.0–1.1 s；分普通和精防两档；护盾用命中环形缓冲 |
| N12 预警 / 读招 | 告诉玩家「哪里、多久后、能不能挡」 | 预警到命中 0.8–1.8 s；地面圈、瞄准线、先导；G2 提议新增 |
| N13 地面反应场 | 地面被特效改写的状态 | 焦痕、湿痕、冰面、裂纹、腐化，冷却 3–6 s；G2 提议新增 |
| N14 屏幕转场 / 全屏覆盖 | 整屏范围的切换或覆盖 | 擦除、光圈、故障转场；**红线高风险区**，eval 单独检查；G1 原提议叫 N12，改编号为 N14 |
| N15 选中 / 可交互高亮 | 世界空间里物体被选中、可交互、被锁定时的描边和轮廓光 | 选中或悬停期间持续；反向外壳描边、后处理描边、像素描边、菲涅尔轮廓光；脉冲 ≤1 Hz；G3 MOBA、G8 RTS 高频使用；G4 提议，原编号 N12 与预警撞号，改为 N15 |

N15 和 N8 的分界：N8 是一次性的拾取、升级反馈（爆星、金币），N15 是持续的状态提示（谁被选中、什么能交互）。N15 和 UI 的分界（主会话 2026-12-08 裁定）：世界空间里贴在物体上的描边、轮廓光、脚下选中圈归本指南；屏幕空间的 UI 焦点框、锁定框、按钮动效归 `game-ui-add`。

## 2 S × N 表（视觉做法要点 + 推荐配方 ID）

配方 ID 前缀：C 编排 · M 材质 · P 后处理 · T 拖尾 · K 粒子 · X 像素管线 · AP 反例。

### S1 像素 / 低分辨率（3D 主线：X01 把场景降到 160–320 宽）

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | 命中点半径内 1–2 帧局部白主帧，配 9–15 颗 1–2 px 火花；4–7 档色阶硬切，不用全屏 bloom | X03 X04 M11 M02 |
| N2 | 弹体沿速度方向拉长，命中前 1–2 帧最大最亮；尾迹用 Bayer 淡出；顶点吸附像素网格 | X04 X07 T2 K08 |
| N3 | 地面扁环拆成前后半圈分开画；斜视时地面元素要加竖直光柱或上升粒子 | X10 M13 X03 |
| N4 | 身上状态改写角色色阶；冻结类每 1 s 抖一下，持续 0.22 s | X13 M10 |
| N5 | 新月刀光：sweep 0.06 / hold 0.06 / trail 0.24 s，按年龄降档，尾部抖动淡出；笔画断开消失，不淡出 | X09 T1 |
| N6 | 纯函数循环，`cycle` / `loopNoise(phase)` 保证无缝；按 12 fps 抽帧 | X07 M07 |
| N7 | 六阶段：集气时环境压暗约 30%，成形 ≤0.1 s，冲击帧只做局部 | C03 X03 C16 |
| N8 | 拾取爆星，按 12 fps 抽帧 | M14 X07 |
| N9 | 先把 uv 量化到像素网格，再算噪声溶解，边缘用 Bayer | M01 X04 |
| N10 | 加法发光残影 ≤7 个，寿命 0.16 s；本体像素清掉光缓冲，保证角色在残影前面 | X08 |
| N11 | 只闪受击物体本身，加局部星芒；精防加层不加亮 | M02 C07 |
| N12 | 硬边预警圈，脉冲 ≤2 Hz | M12 M13 |
| N13 | 焦痕、冰面贴花先量化再画 | M15 |
| N14 | 光圈或菱形擦除；禁止整帧反色和 CRT 关屏全白 | P17（反例 AP01 AP02） |
| N15 | 1 px 精确描边（MRT ID 4 邻域），和 `pixelationPass` 同尺度，描边正好 1 个美术像素 | X06 P07 |

### S2 卡通 / 风格化

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | SDF 花瓣 5–10 片加硬边白环 0.15–0.25 s；颜色饱和，烟量 ≤0.2；冲击叠层去掉球体层 | M11 M13 C01 |
| N2 | 硬边火焰弹（`step(0.01, shape)`），Line2 尾迹，三段式 | M08 T2 C02 |
| N3 | 硬边地面环加极坐标旋转法阵 | M13 M07 M12 |
| N4 | 状态外壳用硬边色阶 | M10 M09 |
| N5 | 硬边刀光，2–3 档色阶 | T1 M09 |
| N6 | 卡通瀑布：多层噪声各用不同 `step` 阈值后取 max | M07 M14 |
| N7 | 卡通大招：选择性 bloom strength ≤0.5，配屏幕冲击波 | C03 P01S P04 |
| N8 | boomerang 弹跳圈加爆星 | M13 M14 M11 |
| N9 | 硬边溶解或 poof 烟团 | M01 M11 |
| N10 | 网格残影 3–5 个 | T6 |
| N11 | 硬边菲涅尔护盾 | M03 |
| N12 | 粗描边警告圈 | M13 M06 |
| N13 | 卡通贴花 | M15 |
| N14 | 光圈或菱形转场 | P17 |
| N15 | 粗反向外壳描边，饱和色，恒定像素宽 | M06 |

### S3 日式赛璐璐 / 动漫

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | Smash 花瓣，白环只亮 2–4 帧；「伪冲击帧」限在命中点半径 ≤15% 屏宽内，只去饱和、不提亮；色差脉冲 ≤150 ms | M11 M13 P02（改写 AP01 AP04） |
| N2 | 速度线加长拖尾 | T1 T2 |
| N3 | 两档色阶冲击环；集中线只画局部，不铺满全屏 | M13 M09 |
| N4 | 两档色阶外壳 | M10 M09 |
| N5 | 月牙或碎羽刀光，只让中心细线进 emissive；居合一刀 0.05–0.09 s，刀痕延迟 0.3–0.55 s 再裂开 | T1 |
| N6 | 赛璐璐火焰和水 | M08 M07 |
| N7 | 动漫式压缩释放的六阶段；选择性 bloom 阈值 0.8，加冲击波 | C03 P01S P04 |
| N8 | 爆星加局部速度线 | M11 M14 |
| N9 | 硬边溶解 | M01 |
| N10 | 角色层余像，damp 0.80–0.88 | P09 T6 |
| N11 | 受击物体白闪 ≤4 帧，加格挡星芒 | M02 C07 |
| N12 | 预警用高光块 | M12 |
| N13 | 贴地集中线 | M15 |
| N14 | 漫画分格或半调转场（Halftone 需用 TSL 自写） | P17 |
| N15 | 墨线描边；需要漫画线时用 Sobel | M06 P05 P08 |

### S4 写实 / PBR

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | 可弹跳的金属火花、尘、弹孔贴花、瞬时光源；闪白改成发热的橙红色，强度降低 | C01 K01 M02 M04 |
| N2 | 火球三段：火焰粒子 600/s、寿命 0.5 s，寿命到 60% 转烟；余烬 200/s | C02 C12 K01 |
| N3 | 冲击壳 r ∝ x^0.4，扬尘用软粒子，地面场写 heat / char | C13 M04 M15 K05 |
| N4 | 燃烧状态加热浪扭曲和贴图火焰 | M05 M08 M10 |
| N5 | 刀光 body 层用 alpha 混合，软渐隐 | T1 |
| N6 | 雨雪用 compute，雾用软粒子，火把用贴图火焰 | K06 M04 M08 |
| N7 | Supernova 级演出；godrays 只在演出时临时打开；镜头光斑阈值 ≥0.8 | C04 C13 P11 P15 |
| N8 | 用得少；需要时用星点光晕 | M14 |
| N9 | 灰烬溶解加碎块 | M01 K07 |
| N10 | 动态模糊（只在 H 档）加网格残影 | P10 T6 |
| N11 | 能量盾；气体绕盾流动 | M03 |
| N12 | 落雷先导，地面暗圈 | M13 C08 |
| N13 | 完整地面反应场：heat / char / wet / frost + crack / acid / corruption / glow | M15 |
| N14 | 黑场淡入淡出，不用白场 | P17 |
| N15 | 低调的菲涅尔轮廓光，不用粗描边；穿墙描边只给技能类效果 | M17 P05 |

### S5 东方水墨 / 仙侠

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | 墨散溶解（墨边不发光）、Cherry Blossom 花瓣 10 片 0.7 s，用墨色暗烟反衬亮光 | M01 M11 C07 |
| N2 | 细剑气，只有中心金线发光 | T1 |
| N3 | 八卦或符箓法阵，用极坐标 UV；贴图自己画，参考仓贴图不用 | M12 M07 |
| N4 | 低饱和法盾、缚丝 | M03 M10 |
| N5 | 墨迹或干笔遮罩溶解的刀光，墨色部分不发光 | T1 |
| N6 | 墨流 UV、落花、云雾 | M07 M11 |
| N7 | 金色法相的细线进 bloom；Kuwahara 只在演出时开（H 档） | C03 P16 P01S |
| N8 | 淡金光点 | M14 |
| N9 | 墨散 | M01 |
| N10 | 淡墨残影 | T6 |
| N11 | 低饱和菲涅尔，精防档开墨烟 | M03 C07 |
| N12 | 符文逐笔显现作预警 | M12 |
| N13 | 墨渍地痕 | M15 |
| N14 | 墨晕擦除转场 | P17 |
| N15 | 淡金细描边或墨色轮廓，描边不进 bloom | M06 M17 |

2D 像素武侠、修仙招式参数归 `game-action-wuxia` / `game-action-xianxia`。

### S6 科幻霓虹 / 赛博

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | 霓虹环，RGB 偏移脉冲 0.002–0.004，火花条纹 | M13 P03 K02 |
| N2 | 激光用 Line2；等离子弹 | T2 K01 |
| N3 | 扫描环加全息法阵 | M13 M07 |
| N4 | 故障状态、数字溶解（量化噪声）；故障持续 ≤150 ms | M01 P14 |
| N5 | 光刃，只有细芯进选择性 bloom | T1 P01S |
| N6 | 全息流光、扫描线（扫描线不滚动，或滚动不闪） | M07 P12 |
| N7 | 轨道光矛：红色瞄准激光 1.5 s 后光束砸下 | C04 P01S P04 |
| N8 | 全息拾取光柱、扫描环 | M13 M14 |
| N9 | 数字溶解 | M01 |
| N10 | 跃迁进出、喷射尾焰 | P09 K01 |
| N11 | 六边形菲涅尔盾加命中环形缓冲 | M03 |
| N12 | 红色瞄准激光 | T2 |
| N13 | 地面电路发光（glow 通道） | M15 |
| N14 | 故障转场 ≤150 ms，1 s 内最多 1 次 | P17 P14 |
| N15 | 霓虹描边，edgeGlow 0、脉冲 ≤1 Hz；描边进 emissive 时计入高亮预算 | P05 M06 |

S6 最依赖 bloom，也最容易超过 10% 高亮红线：emissive 面积要单独记预算。

### S7 低多边形 / 极简

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | 几何花瓣或三角碎片加硬环 | M11 M13 |
| N2 | 几何体弹加 Line2 | T2 |
| N3 | 硬环 | M13 |
| N4 | 平直色阶 | M09 |
| N5 | 平直刀光 | T1 |
| N6 | 平直的 UV 流动 | M07 |
| N7 | 用时间轴表编排多段几何 | C05 |
| N8 | 几何爆片 | M11 |
| N9 | 网格碎块 | K07 |
| N10 | 网格残影 | T6 |
| N11 | 平直闪色 | M02 |
| N12 | 硬边圈 | M13 |
| N13 | 平涂贴花 | M15 |
| N14 | 几何擦除 | P17 |
| N15 | 反向外壳描边 | M06 |

原则是少粒子、多几何。PS1 式复古已单列为 S9。

### S8 暗黑 / 哥特

| N | 做法要点 | 配方 |
|---|---|---|
| N1 | 血雾软粒子；只让受击物体闪暗红 | M04 M02 |
| N2 | 魂火尾迹 | T3 |
| N3 | 暗环，光点被吸入 | M13 C14 |
| N4 | 诅咒：身体变暗、紫边脉动 ≤2 Hz | M10 |
| N5 | 暗色刀光 | T1 |
| N6 | 暗火把、烟、雾 | M08 M04 |
| N7 | 常驻暗角 0.3–0.5，只给魂火点睛 bloom | P12 P01S C03 |
| N8 | 用得少 | M14 |
| N9 | 灰烬溶解，灵魂上升 | M01 K07 |
| N10 | 暗烟残影 | T6 |
| N11 | 暗色护盾 | M03 |
| N12 | 预警圈用暗紫，和不可挡红区分开 | M13 |
| N13 | 地面腐化（corruption 通道） | M15 |
| N14 | 黑场转场 | P17 |
| N15 | 暗金细轮廓光，和预警的暗紫、不可挡的红都区分开 | M17 M06 |

### S9 PS1 式复古低保真 3D（主管线：P13 `retroPass` + P18 色深降级）

参考仓没有 PS1 风格的特效内容，本表不硬凑配方：每行沿用 S7 同行配方，只写差异要点。P13、P18 对整帧生效，不逐行重复。

| N | 差异要点（相对 S7） | 配方 |
|---|---|---|
| N1 | 加一层低分辨率贴图公告板（最近邻、加法）；不开 bloom，亮度靠两层加法叠出来 | 沿用 S7（M11 M13）+ M14 |
| N2 | 弹体带贴图；尾迹改成一串加法公告板 | 沿用 S7（T2）+ M14 |
| N3 | 环和地面网格要细分，压住仿射扭曲（自定：环 ≥32 段） | 沿用 S7（M13） |
| N4 | 整体乘色；色深降级后的色带要能接受 | 沿用 S7（M09） |
| N5 | 刀光贴图最近邻；边缘随顶点吸附抖动，这是风格不是 bug | 沿用 S7（T1） |
| N6 | UV 流动用低分辨率贴图 | 沿用 S7（M07） |
| N7 | 集气压暗靠雾色，不靠 bloom | 沿用 S7（C05） |
| N8 | 旋转低模道具加加法闪点 | 沿用 S7（M11）+ M14 |
| N9 | 无差异 | 沿用 S7（K07） |
| N10 | 残影 ≤3 个，半透明用抖动 | 沿用 S7（T6）+ X04 |
| N11 | 无差异 | 沿用 S7（M02） |
| N12 | 闪烁 ≤2 Hz | 沿用 S7（M13） |
| N13 | 贴花用低分辨率贴图 | 沿用 S7（M15） |
| N14 | 禁止白场 | 沿用 S7（P17） |
| N15 | 外壳没有自带 `vertexNode` 时同样被顶点吸附；轮廓光（M17）能否保留待冒烟 S13 | 沿用 S7（M06） |

`retroPass` 的实现约束（直接读 `three.js/examples/jsm/tsl/display/RetroPassNode.js`，r187 与 HEAD 一致）：
1. 默认 0.25 分辨率，渲染目标是 `UnsignedByteType` 加最近邻（`:57-61`）。8 位目标不保 HDR，emissive 超过 1 会被截断，所以 S9 不靠 bloom 出亮度。
2. 渲染每个物体时临时换成 `MeshBasicNodeMaterial` 或 `MeshPhongNodeMaterial`，只拷 `colorNode / opacityNode / positionNode / vertexNode` 和同名属性（`:84-111, 198-202`）。特效材质里 `emissiveNode` 之类的节点能否保留要实测；自带 `vertexNode` 的物体（`Line2`、quarks 公告板之类）保留自己的顶点逻辑，不会被吸附。两项都列入冒烟 S13。
3. 色深降级不在 `retroPass` 里，要在输出端接 `bayerDither(color, 32)` 再 `posterize(color, 32)`（文档示例 `:241-253`；`tsl/math/Bayer.js:63`）。每通道 32 档对应 PS1 的 15 位色。
4. 它替代场景 pass，按 budget 口径记 0 个额外 pass。

## 3 G × N 表（优先级 · 强度与读图 · 预算侧重）

图例：● 必做 · ◐ 常用 · ○ 少用 · — 不适用。强度只写特效侧；顿帧和震屏的数值只作对照，执行归 `game-hit-feel-*`。

### G1 动作 / ARPG

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ● | 轻、中、重、终结四档；冲击叠层按力量开关层；火花方向跟刀势；`hit` 事件和冲击首帧偏差 ≤1 帧 | 每次命中 ≤60 粒子；高频走共享池 |
| N2 | ◐ | 命中前 1–2 帧弹体最亮；拖尾按飞行距离发射 | 拖尾 ≤150 粒子 |
| N3 | ◐ | 看到的范围就是判定范围 | ≤400 粒子 |
| N4 | ◐ | 状态色取第 5 节色表 | 共享材质，载入时 `prewarmStatus` |
| N5 | ● | 起手 0.08–0.4、挥砍 0.05–0.24、拖尾 0.18–0.4 s；刀光只占剑身前 60–100%；单次刀光弧屏占比 ≤5% | 每刀 1 次 draw |
| N6 | ○ | 火把、篝火 | 光池固定 4 盏 |
| N7 | ◐ | 六阶段；集气压暗约 30%；冲击帧只做局部 | PC ≤1000 粒子；godrays 只在演出时开 |
| N8 | ○ | 拾取爆星；伤害数字归 `game-ui-add` | 低 |
| N9 | ◐ | 溶解约 1.6 s | 灰烬 ≤100 粒子 |
| N10 | ◐ | 残影 3–5 个；本体在残影前面 | 每个残影 1 次 draw |
| N11 | ◐ | 普通和精防两档 | 精防多开 4 层 |
| N12 | ◐ | 法术预警 ≥0.8 s（陨石的 `sight` 节拍比命中早 1.4 s）；近战读招时长归 `game-action-*` | 地面圈 1 次 draw |
| N13 | ○ | 焦痕、冰面局部留痕 | 局部更新 |
| N14 | — | 关卡转场归 UI | — |
| N15 | ◐ | 可交互物、锁定目标的轮廓光；屏幕空间锁定框归 `game-ui-add` | 后处理描边对象 ≤3 个，更多用反向外壳 |

### G2 魂类 / 斜俯视

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ● | 克制：火花少，不做全屏效果；敌人出招和受击都要读得清，特效不遮剪影 | 同 G1 |
| N2 | ○ | 敌方法术弹道要和环境色拉开对比 | 低 |
| N3 | ◐ | 地面环；正交相机下软粒子要打补丁（见 `skill-content-plan.md` 冒烟项 S5） | 中 |
| N4 | ◐ | 冻结、眩晕 | 共享材质 |
| N5 | ● | 低饱和；只让中心细线进 emissive | 每刀 1 次 draw |
| N6 | ◐ | 篝火存档点、地面雾 | 雾用软粒子；移动档关 |
| N7 | ○ | Boss 演出用 6.5 s 模板，对局中少用 | 演出时临时提档 |
| N8 | ○ | 拾取物微光 | 低 |
| N9 | ● | 灰烬溶解是魂类的死亡标志 | ≤100 粒子 |
| N10 | ● | 翻滚残影 ≤3 个 | 每个残影 1 次 draw |
| N11 | ● | 普通 / 精防两档：火花 70→105 颗，精防多开拖尾丝、暗烟、碎片、热浪 4 层；顿帧 65 / 85 ms 只作对照 | 精防档 ≤10 层 |
| N12 | ● | 读招核心：白光可弹、红光不可挡（沿用 `game-action-iso-arpg` 的色语义）；预警圈和背景对比要足 | 低 |
| N13 | ◐ | 血迹、焦痕的地面痕迹（回合制血迹归 `game-turnbased-vfx`） | 局部更新 |
| N14 | — | — | — |
| N15 | ◐ | 可交互物（篝火、门、尸体）用微弱描边或轮廓光，颜色不能和读招的白光、红光混淆 | 反向外壳，低 |

### G3 MOBA / 俯视多人

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ◐ | 小而清；远景细线至少 0.6 px，不够的宽度折成亮度 | 同屏约 10 名单位，单位预算 = 总预算 / 10 |
| N2 | ● | 弹道用 Line2，粗细恒定像素 | 低 |
| N3 | ● | 技能圈加极坐标流动；范围诚实 | 法阵一次 instanced 绘制 |
| N4 | ● | 状态缩到很小也要认得出：光环色取色表 | 共享材质 |
| N5 | ○ | 短刀光 | 低 |
| N6 | ○ | 地图环境亮度要低 | 低 |
| N7 | ◐ | 主体 ≤2 s，对局中遮挡不超过半屏 | 中 |
| N8 | ○ | 经验球、拾取 | 低 |
| N9 | ○ | — | 低 |
| N10 | ◐ | 闪现的出入点 | 低 |
| N11 | ◐ | 护盾 | 中 |
| N12 | ● | 技能指示器、敌方预警（圆形、扇形）；观战和回放要求可复现 | `rng_vfx` 必接，固定步长 |
| N13 | ○ | — | — |
| N14 | — | — | — |
| N15 | ● | 选中单位描边、悬停高亮；敌我描边分色 | 后处理描边对象 ≤3 个，更多用反向外壳 |

### G4 射击 FPS / TPS

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ● | 弹着点：火花、尘、弹孔贴花；只闪受击物体；命中标记归 `game-ui-add` | 共享池，高频 |
| N2 | ● | 枪口焰扇面 ≤0.08 s；曳光弹用 Line2；连射时枪口焰不进 bloom、降亮（反例 AP12） | 第一人称时枪口焰屏占比要单独测 |
| N3 | ◐ | 手雷爆炸加屏幕冲击波 amplitude 0.03–0.06 | 中 |
| N4 | ○ | — | — |
| N5 | — | — | — |
| N6 | ◐ | 雨雪、烟 | 雨雪用 compute，只在 H 档 |
| N7 | ○ | 火箭、空袭 | 中 |
| N8 | ◐ | 弹药、补给拾取 | 低 |
| N9 | ◐ | — | 低 |
| N10 | ○ | 喷气背包 | 低 |
| N11 | ◐ | 能量盾，命中环形缓冲 6 槽 | 低 |
| N12 | ○ | — | — |
| N13 | ○ | 弹孔、焦痕贴花 | 贴花数量设上限 |
| N14 | ○ | — | — |
| N15 | ◐ | 敌人描边、可交互物高亮；穿墙描边（hiddenEdge）只给技能类效果 | 后处理描边对象 ≤3 个 |

### G5 回合 / 卡牌

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ◐ | 演出型命中，对齐结算拍 | 低 |
| N2 | ◐ | — | 低 |
| N3 | ◐ | — | 中 |
| N4 | ● | 状态长时间挂在单位上：循环无缝、亮度低 | 共享材质 |
| N5 | ○ | — | — |
| N6 | ○ | — | — |
| N7 | ● | 大招演出用节拍表驱动，可以跳过；默认 2–3 s；群战顿帧和层级归 `game-turnbased-vfx` | 演出时临时提档 |
| N8 | ● | 升级、获得、抽卡演出 | 低 |
| N9 | ◐ | 卡牌烧毁用溶解 | 低 |
| N10 | — | — | — |
| N11 | ◐ | — | 低 |
| N12 | ◐ | 场上范围预览（意图图标属于 UI） | 低 |
| N13 | — | — | — |
| N14 | ◐ | 进出战斗的转场：红线高风险，禁止白场 | 低 |
| N15 | ● | 场上可选目标、可出牌的 3D 单位描边；手牌卡框属于 UI，归 `game-ui-add` | 低 |

伤害数字的弹出时刻取特效时间表（`timeline.first`），不靠目测。

### G6 休闲 / 超休闲

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ◐ | 卡通爆星 | 低 |
| N2 | ○ | — | — |
| N3 | ○ | — | — |
| N4 | ○ | — | — |
| N5 | ○ | — | — |
| N6 | ○ | 小生物、背景点缀 | 低 |
| N7 | ○ | — | — |
| N8 | ● | 拾取、金币、连击、庆祝彩带 | L 档为主 |
| N9 | ◐ | poof 烟团 | 低 |
| N10 | — | — | — |
| N11 | — | — | — |
| N12 | ○ | — | — |
| N13 | — | — | — |
| N14 | ◐ | 光圈、菱形擦除，禁止白场 | 0 个额外 pass |
| N15 | ○ | 可点击物轻微高亮 | 低 |

整体：低端机为主，L 档默认，只用小强度 bloom 或不用后处理，关注包体。

### G7 弹幕 / STG

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ◐ | 小火花；命中闪只闪局部，同一目标限流 | 共享池 |
| N2 | ● | 弹体和背景高对比，玩家判定点清楚；敌弹和自弹分色 | 大量弹体用 compute（K04 / T4，只在 WebGPU 后端） |
| N3 | ◐ | 清屏炸弹：用环形波加压暗，禁止全屏闪白 | 中 |
| N4 | ○ | — | — |
| N5 | — | — | — |
| N6 | ◐ | 背景卷轴 | 低 |
| N7 | ◐ | 炸弹 | 中 |
| N8 | ◐ | 擦弹、得分道具 | 低 |
| N9 | ◐ | 敌机爆炸 | 共享池 |
| N10 | ○ | — | — |
| N11 | ◐ | 擦弹护盾 | 低 |
| N12 | ○ | 激光预警线 | 低 |
| N13 | — | — | — |
| N14 | ○ | — | — |
| N15 | — | — | — |

闪光频率风险全场最高：大量命中闪必须走局部化和限流。

### G8 塔防 / RTS

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ◐ | 小、远景、批量 | 合批；一次劈下合并成一次绘制 |
| N2 | ◐ | 炮塔弹道用 Line2 | 低 |
| N3 | ● | 范围伤害随波前扫过人群；规模阶梯 10 → 10000；范围诚实，角落显示击杀计数 | LOD 强制（大于 7.5 px 画模型，更多时画精灵） |
| N4 | ◐ | 群体 Debuff | 共享材质 |
| N5 | — | — | — |
| N6 | ◐ | 天气 | compute 只在 H 档 |
| N7 | ◐ | — | 中 |
| N8 | ◐ | 资源采集、建造完成 | 低 |
| N9 | ◐ | 人群九种死亡反应 | 精灵 LOD |
| N10 | ○ | — | — |
| N11 | ○ | — | — |
| N12 | ◐ | 范围预警 | 低 |
| N13 | ○ | — | — |
| N14 | — | — | — |
| N15 | ● | 选中描边、脚下选中圈、集结线；框选矩形属于屏幕空间 UI | 描边用反向外壳，后处理描边对象 ≤3 个 |

地面层要少，降档要狠。

### G9 平台 / 横版

| N | 优先级 | 强度与读图 | 预算侧重 |
|---|---|---|---|
| N1 | ● | 命中火花、落地尘 | 低 |
| N2 | ◐ | 箭矢、飞镖 | 低 |
| N3 | ◐ | 震地、地刺；侧视下地面特效要加竖直元素 | 低 |
| N4 | ◐ | — | 共享材质 |
| N5 | ● | 刀光在 2D 平面内 | 每刀 1 次 draw |
| N6 | ● | 天气、瀑布、火把，放在视差层 | 循环特效按 12–30 fps 步进 |
| N7 | ◐ | — | 中 |
| N8 | ● | 拾取、旋转金币 | 低 |
| N9 | ◐ | — | 低 |
| N10 | ● | 冲刺残影 | 低 |
| N11 | ◐ | 弹反 | 低 |
| N12 | ○ | Boss 预警 | 低 |
| N13 | — | — | — |
| N14 | ◐ | 场景切换 | 0 个额外 pass |
| N15 | ○ | 可交互物（门、开关）微光 | 低 |

## 4 S × G 常见组合（12 个）

| 组合 | 特效基调 | 注意事项 | 核心配方 | 预算侧重 |
|---|---|---|---|---|
| S2 卡通 × G3 MOBA | 饱和硬边、读图优先，技能圈和弹道是主角 | 远景细线 ≥0.6 px；预警圈和地面色拉开；同屏 10 名单位，单个技能别铺满半屏 | M13 M12 M07 T2 M11 | 法阵 instanced 一次绘制；`rng_vfx` 必接 |
| S4 写实 × G1 ARPG | 物理色温、火转烟、地面焦痕，命中有分量 | 闪白改成暖色、强度低；顿帧和震屏只发事件；烟量默认少 | C01 C02 C12 M04 M15 T1 | 冲击叠层按力量开关；godrays 只在演出时开 |
| S4 写实 × G4 射击 | 弹着点密集、枪口焰短促、雨雪烟雾 | 第一人称枪口焰离镜头近，必须单独测屏占比；连射时枪口焰不进 bloom | K02 T2 M04 K06 M03 | 共享池；H 档才开 compute 雨雪 |
| S8 暗黑 × G2 魂类 | 低明度、读招清楚、灰烬与血雾 | 白光可弹、红光不可挡；特效不遮敌人剪影；暗角常驻 0.3–0.5 | C07 M01 T6 M13 P12 | 精防档 ≤10 层；正交相机软粒子打补丁 |
| S1-a 像素 × G9 横版 | 12 fps 抽帧、4–5 档色阶、1 px 描边 | 2D 精灵素材和流派招式参数归 `game-action-*`；本线只管 3D 渲染出的像素画面；地面特效加竖直元素 | X01 X03 X04 X06 X07 X09 | 内部分辨率 ≤320×180，整帧 resolve 只有 57 600 像素 |
| S9 PS1 复古 × G4 射击 | 低分辨率、顶点抖动、仿射贴图；枪口焰和弹着点用低分辨率贴图公告板 | 不开 bloom，亮度靠加法叠层；第一人称枪口焰照样单独测屏占比；大面积地面细分网格压仿射扭曲 | P13 M14 K02 M15 T2 | 降分辨率渲染本身省；瓶颈在 draw call 和贴花数 |
| S3 赛璐璐 × G1 动作 | 长蓄力、极短释放，月牙刀光，白环 2–4 帧 | 冲击帧只做局部、去饱和不提亮；色差脉冲 ≤150 ms | T1 M11 M13 C03 P01S P02 | 选择性 bloom 阈值 0.8 |
| S5 水墨 × G1 动作 | 墨散、金线点睛、花瓣 | 发光只留金线和细环，避免大块高亮；Kuwahara 只在演出时开 | M01 M11 T1 M12 P16 | P16 很重，只在 H 档 |
| S6 霓虹 × G7 弹幕 | 高饱和弹体、激光、扫描环 | 最容易同时撞上「高亮 ≤10%」和「闪光 ≤3 次/秒」两条红线：弹体只让细芯进 bloom，命中闪局部化 | K04 T4 T2 M13 P01S | compute 只在 WebGPU 后端，WebGL2 回退时降到 M 档上限 |
| S2 卡通 × G6 休闲 | 爆星、彩带、弹跳圈 | 庆祝特效容易铺满屏：屏占比单独测；转场禁止白场 | M11 M13 M14 P17 | L 档默认，0–1 个额外 pass |
| S7 极简 × G8 塔防 | 几何碎片、硬环、选中描边 | 少粒子多几何；描边用反向外壳 | M13 M11 M06 K07 | 合批优先；draw call 是瓶颈 |
| S3 赛璐璐 × G5 卡牌 | 演出型大招、卡牌描边、溶解烧卡 | 大招可以跳过；伤害数字按时间表弹出；群战顿帧归 `game-turnbased-vfx` | C06 C04 M06 M01 P01S | 演出时临时提档，平时 M 档 |

## 5 元素色彩语义权威色表（G2 §2.7 合成）

规范名 11 个，别名统一改写。色值 core / main / accent / smoke 出自 `tsuyatt__rollshade/src/runtime/palette.ts:13-25`（MIT）。交叉验证色来自 ultra-elements、spell-vfx-pack、vfx3d-arsenal。

| 规范名（别名） | core | main | accent | smoke | 交叉验证 | 行为语义 | 法阵几何 | 震屏频率标签（只作对照） |
|---|---|---|---|---|---|---|---|---|
| fire 火 | #fff4d6 | #ff7a1a | #b3200a | #241a16 | ultra #ff7a1a；spell-pack #ff8a3c / #ffb24a；arsenal fireInferno | 上升、卷曲、转烟；地面 0.35 s 火柱；焦痕发光 | 3+3 六芒 + 6 瓣 | 9–12 Hz |
| ice 冰（frost） | #f2fbff | #5cc8ff | #1a4fd1 | 无 | ultra #9ff0ff；spell-pack #8fd6ff | 碎片有重力会弹跳；雾；星闪；冰晶刺环 | 六边形 + 6 辐条带分叉 | 12–24 Hz |
| thunder 雷（lightning、storm） | #f6f4ff | #8f7bff | #3a2bd8 | 无 | ultra #7fb4ff；spell-pack #7fb2ff | 火花 1.5 倍；短闪电；高频 | 八芒星（8/3）+ 24 道波纹 | 22–30 Hz |
| wind 风 | #f4fff8 | #7dffc4 | #14a07a | 无 | ultra #c8f5e4 | 火花 0.5 倍；螺旋 | 3 道螺旋 | — |
| earth 土 | #fff0d0 | #d99a4e | #6b3d17 | #3a2d22 | ultra #c08a4a；spell-pack #d9a05a | 尘、石块；低频震动 | 4+4 八角 | 6–9 Hz |
| water 水 | #eafcff | #3fb8ff | #0b4fa0 | 无 | ultra #2fa8ff | 落地溅水花加圆环；火花 0.3 倍 | 12 道波纹 + 12 点 | 4–9 Hz |
| light 光 / 圣（holy） | #ffffff | #ffe17a | #d18a1f | 无 | ultra #ffe08a；arsenal holyGold | 光柱、十字、上升光点 | 12/5 星 + 24 辐条 + 12 瓣 | — |
| dark 暗（void、shadow） | #f0d8ff | #9b3dff | #2a0850 | #0d0612 | ultra #8a3dff；arsenal voidAbyss | 暗烟、吸入、紫色边缘 | 五芒星（5/2）+ 5 | — |
| poison 毒（acid） | #d6f25a | #6fae12 | #3a0b4a | #11160a | ultra #8aff3c | 落地冒泡、毒雾；火花 0.2 倍；accent 用紫色作互补 | 七芒星（7/3）+ 7 道波纹 | — |
| arcane 奥术 | #fff0ff | #ff5ce1 | #5b1fd6 | 无 | ultra #ff4fd8；spell-pack #b48cff | 光点、符文 | 6+6 | — |
| physical 物理（plain） | #f2f6ff | #a9b8cc | #4a5566 | #2c2c30 | arsenal warriorSilver | 无光晕、无球、glare 0.75；金属火花、尘、刮痕 | **不出法阵**（武技零法阵） | — |

色值使用规则：
1. core 接近白但带本色偏移，不用纯白；全局旋钮「core 往白色靠多少」默认 0.1、hot 0.2、亮度上限 1.5（rollshade `look` 默认值），叠加区域保持本色、不发白。
2. smoke 只给火、土、暗、毒、物理；冰、雷、水、光、奥术没有烟。
3. 保留色：**预警红**专用于「不可挡 / 危险」，和火的 accent #b3200a 在明度上至少拉开 30%（自定），预警圈不用 fire 的 accent 作主色；**可弹白**用 core 系冷白。语义沿用 `game-action-iso-arpg`（白光可弹、红光不可挡）。
4. 风格改写：S1 按 X05 从 main 生成 4–7 档色相偏移色阶（暗部混 COOL [46,38,84]，亮部混 WARM [255,232,180] / HOT [255,252,238]，发光色阶不要接近黑的第一档）；S4 的火改用黑体色温 2200→900 K；S5 把 main 的饱和度降到约 50%，发光只留金线；S8 把 main 压暗，core 只留作点睛。
5. 灵 / 精神（spirit）只有 spell-pack 一处 #4fe6b4，证据不足，列为候补，不进规范名。
6. 震屏频率标签只记录 ultra-elements 的实测分布，供 `game-hit-feel-*` 对照，本仓不执行。

## 6 配方登记表（追溯：配方 ID → 来源笔记 § → 原仓路径）

协议：除标注外均为 MIT；`pmndrs__postprocessing` 为 Zlib；「只借思路」表示无协议仓，不贴代码不抄参数文件。

### 6.1 C 编排 / 组合

| ID | 配方 | 来源笔记 § | 原仓路径 |
|---|---|---|---|
| C01 | 通用冲击叠层：光源 → 星芒 → 光晕 → glow → 球 → 相机向圆环 → 扭曲波 → 地面环和贴花（离地 <1.7 m）→ 尘（<0.6 m）→ 70×力量 颗粒 | G2 §1.1、§2.3 | `tsuyatt__rollshade/src/runtime/ctx.ts:515-535` |
| C02 | 投射物三段：蓄力（收拢颗粒 90×(0.4+k)/s，脚下法阵 dur+0.45 s）→ 飞行 9–40 m/s → C01 | G2 §3.2 R1 | `rollshade/src/runtime/ctx.ts:577-596`；`humpalumps__ultra-elements/PLAN.md` §3 Fire |
| C03 | 大招六阶段：Pose 0.46 → Charge 0.81 → Shape 0.40 → Motion 0.78 → Impact 0.52 → Aftermath 1.58 s | G1 §1.5 | `888wing__pixel-vfx-codex/engine/kit.js`、`docs/AUTHORING.md:194-200` |
| C04 | 演出模板：总长 6.5 s，峰值在 47–53% 处，最后约 2 s 淡出 | G2 §1.6 | `achrefelouafi__VFXPlaygroundGen2ThreeJS/src/abilities/shots/OrbitalAbility.js:57-69`、`CryoAbility.js:52-70` |
| C05 | 时间轴表 `{startAt, duration}`（0–1 归一），`clamp((T−start)/dur)` | G4 R11 | `verekia__tslfx/src/pages/composition/timing.tsx:12-33` |
| C06 | 节拍表同时驱动画面和声音，特效是时钟的纯函数 | G2 R14 | `iamtechartist__spell-vfx-pack/src/stage.js:47-54` |
| C07 | 格挡两档十层加咬合时序（蓄力 0.19 s → 顿帧 65 / 85 ms → 44 Hz 震颤 → 弹开 26 / 450 ms）+ 音频波峰对齐 | G2 R4 | `sparklecatta-lang__XSXB-Slash/assets/parry/parry_core.js:259-273`、`docs/SPEC_PARRY.md:38-71`、`examples/parry_fable/recipe.json` |
| C08 | 闪电：中点位移（深度 6，粗糙度 0.42–0.58）+ 三层（0.34 / 0.13 / 0.038）+ 合并一次绘制 | G2 R5 | `SahilK-027__Lightning-VFX/src/main.js:193-232, 1767-1771` |
| C09 | 地裂递归分叉：4–7 条，概率 0.72，深度 2，揭示 0.22 s，淡出 2.8 s | G2 R6 | `Lightning-VFX/src/main.js:313-354` |
| C10 | 人群波前命中：命中时刻 = t0 + 距离 / 波速；九种反应；LOD | G1 A14 | `pixel-vfx-codex/engine/kit.js`（`p.crowd`） |
| C11 | 场景循环 9 种，共享固定 4 盏光池 | G2 R9 | `rollshade/src/runtime/system.ts`（`loopLights`） |
| C12 | 火转烟：寿命到 60% 时自发光淡出、吸收淡入 | G2 R11 | `ultra-elements/PLAN.md` §3；`lejrimostfa__force-field-vfx-threejs/src/gas/` |
| C13 | 冲击壳：r = r0 + (r1−r0)·x^0.4，自发光 (1−x)³，扭曲 (1−x)^1.5 | G2 R12 | `ultra-elements/src/vfx/Shockwaves.js:5-13, 107` |
| C14 | 元素 = 行为表（burst / trail / swirl / extra / decal，火花倍率）；「元素 × 招式」结构在 VFXDirector 里自写，rollshade 不作运行依赖（2026-12-08 拍板） | G2 §1.1 | `rollshade/src/runtime/elements.ts:62-458` |
| C15 | 武技零法阵；法术吟唱条走满才允许命中（因果锁） | G2 §1.3 | `bgbg108555__vfx3d-arsenal/src/chant_system3d.js`、`tests/check-fx3d.mjs`（未运行） |
| C16 | 打击感时间映射：hit / burst / cast / pulse 四种节拍，只输出 `{t, gain, shake}` 建议值 | G1 A11 | `pixel-vfx-codex/engine/pxfx.js:1281-1335` |

### 6.2 M 材质 / shader（TSL 主线）

| ID | 配方 | 来源笔记 § | 原仓路径 |
|---|---|---|---|
| M01 | 溶解：噪声和 progress 比较，边缘亮线写 emissive 进 MRT | G4 R1 | 自写示意；WebGL 对照 `FarazzShaikh__THREE-CustomShaderMaterial/examples/src/Examples/Shadows/fs.glsl:1-9` |
| M02 | 受击闪色：`emissiveNode`，33–67 ms 衰减，同一物体每秒全强度 ≤3 次 | G4 R2 | 自写示意；对照 `THREE-CustomShaderMaterial/package/src/maps/patchMap.ts:6-122` |
| M03 | 菲涅尔护盾 + 命中环形缓冲 6 槽 + 0.3 s outBack 弹出 + 碎成 70 片 | G4 R3、G2 R7 | `rollshade/src/runtime/statuses.ts:406-467`；`cortiz2894__flow-shield-effect`（只借思路） |
| M04 | 软粒子（r187 只算透视相机） | G4 R4 | `mrdoob__three.js/examples/jsm/tsl/utils/SoftParticles.js:42-52` |
| M05 | 热浪扭曲：物体级采样已渲染场景，或写 MRT distortion 通道 | G4 R5 | 自写示意 |
| M06 | 描边：反向外壳 / `outline()` 节点（N15 主力） | G4 R6 | `pmndrs__drei/src/core/Outlines.tsx:8-61`；`three.js/examples/jsm/tsl/display/OutlineNode.js` |
| M07 | UV 流动、极坐标、斜切，卡通泡沫 | G4 R7 | `three.js/examples/webgpu_tsl_vfx_tornado.html:68-80`；`tslfx/src/shaders/waterfall/waterfall.ts:187-215` |
| M08 | 噪声火焰公告板（贴图版、程序版） | G4 R8 | `three.js/examples/webgpu_tsl_vfx_flames.html:108-190` |
| M09 | 卡通阈值：`step` 二值化加 2–3 档色阶 | G4 R12 | `tslfx/src/shaders/waterfall/waterfall.ts`；`webgpu_tsl_vfx_flames.html:180` |
| M10 | 状态外壳：freeze / petrify 从脚往上爬（front = amount×1.25 − 0.12），dissolve 从头往下 1.6 s | G2 R8 | `rollshade/src/runtime/statuses.ts:96, 277-292` |
| M11 | SDF 爆点 / 花瓣（impact / scatter，半径 t^0.5） | G4 R10 | `tslfx/src/shaders/impact.ts:28-87` |
| M12 | SDF 法阵按弧长揭示；细线 ≥0.6 px，不足折成亮度；元素几何 | G2 R13 | `ultra-elements/src/vfx/Sigils.js:9-10`；`rollshade/src/runtime/elements.ts:51-61` |
| M13 | 网格环 / 冲击环（半径 t^0.5，粗细 1→0，easeOutCubic） | G4 R9a | `tslfx/src/shaders/shape.ts:8-34, 82-110` |
| M14 | 公告板火苗（只绕 y 轴朝向）/ 星点光晕 `0.05/d − 0.1` | G4 R14 | `webgpu_tsl_vfx_flames.html:189-190`；`drei/src/core/Sparkles.tsx:7-49` |
| M15 | 地面反应场：A 通道 heat / char / wet / frost，B 通道 crack / acid / corruption / glow，局部更新 | G2 §1.2 | `ultra-elements/src/vfx/GroundField.js:5-22` |
| M16 | 能量球顶点扰动 | G4 §1.9 | `drei/src/core/MeshDistortMaterial.tsx:20-43` |
| M17 | 菲涅尔轮廓光：`pow(1 − abs(dot(normalView, positionViewDirection)), p)`，p 2–4，写 `emissiveNode`；选中时常亮或 ≤1 Hz 呼吸 | G4 R3（取菲涅尔项） | 自写示意 |

### 6.3 P 后处理（编号沿用 G4 §2.2）

| ID | 配方 | 来源笔记 § | 原仓路径 |
|---|---|---|---|
| P01 | 全屏 bloom（默认 threshold 0，作为反例讲） | G4 P1 | `three.js/examples/jsm/tsl/display/BloomNode.js:66-70` |
| P01S | 选择性 bloom：MRT emissive，strength 0.4–0.8，threshold 0.6–0.9 | G4 P1s | `BloomNode.js:33-45` |
| P02 | 色差：受击脉冲 0.3–0.6，≤150 ms；常驻 ≤0.15 | G4 P2 | `tsl/display/ChromaticAberrationNode.js:80-118, 149-154` |
| P03 | RGB 偏移：受击 0.002–0.004 | G4 P3 | `tsl/display/RGBShiftNode.js:23-26` |
| P04 | 屏幕冲击波（TSL 自写，算法移植 pmndrs）：amplitude 0.03–0.06，speed 3–4 | G4 R9b | `pmndrs__postprocessing/src/effects/glsl/shock-wave.frag:14-28`（Zlib）、`ShockWaveEffect.js:32-37, 258-301` |
| P05 | 选中描边：edgeGlow 0，脉冲 ≤1 Hz | G4 P5 | `tsl/display/OutlineNode.js:69-72` |
| P06 | 像素化 + 明暗描边（`pixelationPass`） | G4 P6 | `tsl/display/PixelationPassNode.js:27-33, 84-90, 157-199` |
| P07 | 像素级精确描边（4 邻域 ID 比较，自写） | G4 P7 | `gkjohnson__threejs-sandbox/pixel-outline-pass/src/PixelOutlinePass.js:36-76, 160-163` |
| P08 | Sobel / 漫画线 | G4 P8 | `tsl/display/SobelOperatorNode.js:168` |
| P09 | 余像：冲刺残影 damp 0.80–0.88，只作用于角色层 | G4 P9 | `tsl/display/AfterImageNode.js:29, 199-208` |
| P10 | 动态模糊 8–16 次采样（只在 H 档；采样分布用 HEAD 版） | G4 P10 | `three.js/examples/jsm/tsl/display/MotionBlur.js:19-28` |
| P11 | godrays / 径向模糊（exposure ≤2） | G4 P11 | `tsl/display/GodraysNode.js:83-114`；`radialBlur.js:13-19` |
| P12 | 暗角、CRT、胶片 | G4 P12 | `three.js/examples/jsm/tsl/display/CRT.js:10-140` |
| P13 | PS1 复古（`retroPass`）：S9 主管线，替代场景 pass，记 0 个额外 pass；换材质渲染，8 位目标 | G4 P13；本次核源 | `tsl/display/RetroPassNode.js:1-61, 84-111, 198-202` |
| P18 | 色深降级：`bayerDither(color, 32)` → `posterize(color, 32)`，每通道 32 档（约 15 位色），S9 专用 | 本次核源（G4 未拆） | `tsl/display/RetroPassNode.js:241-253`（文档示例）；`tsl/math/Bayer.js:63` |
| P14 | 故障 / 撕裂（自写）：持续 ≤150 ms，1 s 内 ≤1 次 | G4 P14 | `pmndrs__postprocessing/src/effects/GlitchEffect.js:50-59, 147`（Zlib，对照） |
| P15 | 镜头光斑（threshold ≥0.8） | G4 P15 | `tsl/display/LensflareNode.js:32-37` |
| P16 | Kuwahara 水墨 / 油画（自写，很重） | G4 P16 | `pmndrs__react-postprocessing/src/effects/Kuwahara.tsx:83-100` |
| P17 | 转场（`transition()`），过程中不全白 | G4 P17 | `three.js` TransitionNode（r187 未 diff，引用前补核） |

### 6.4 T 拖尾 / 刀光

| ID | 配方 | 来源笔记 § | 原仓路径 |
|---|---|---|---|
| T1 | 双点刀光带：剑柄加剑尖写入环形顶点缓冲；UV0 = (年龄, v)；只在攻击窗口内发射；三层（body alpha / inner 叠加 / gold 叠加 HDR 2.6）；收尾三件套（延尾 0.08 s、头切 0.22 m、年龄 0.4 起溶解） | G4 T1、G2 R3 | `XSXB-Slash/docs/SPEC.md:52-70`、`examples/fable/recipe.json`；布局参考 `spite__THREE.MeshLine/src/THREE.MeshLine.js:141-152`；`mkkellogg__TrailRendererJS`（只借思路） |
| T1+ | T1 加 Catmull-Rom 子步插值（每帧补 2–4 个采样），采样 ≥60 fps | G4 T1+、G2 §1.7 | `XSXB-Slash/docs/SPEC.md` §2 |
| T2 | `Line2` + `Line2NodeMaterial` 粗线 | G4 T2 | `three.js/examples/jsm/lines/webgpu/Line2.js`（ADR §3.3） |
| T3 | three.quarks/webgpu trail 渲染模式（不支持软粒子） | G4 T3、G3 §1.1 | `Alchemist0823__three.quarks/packages/three.quarks/src/webgpu/WebGPUBatches.ts:227-228` |
| T4 | compute 把四边形顶点写进 `StorageBufferAttribute`（只在 WebGPU 后端） | G4 T4 | `three.js/examples/webgpu_tsl_vfx_linkedparticles.html:179-214, 273-312` |
| T5 | `afterImage` 全屏余像（只用于角色层） | G4 T5 | `tsl/display/AfterImageNode.js:199-208` |
| T6 | 网格残影 3–5 个，菲涅尔加透明度随寿命衰减 | G4 T6 | 通用做法 |

### 6.5 K 粒子

| ID | 配方 | 来源笔记 § | 原仓路径 |
|---|---|---|---|
| K01 | three.quarks/webgpu 批渲染：合批键、性能档、`setProfile` 重建批不丢状态 | G3 §1.1 | `three.quarks/packages/three.quarks/src/webgpu/WebGPUBatchedRenderer.ts:41-89`、`PerformanceProfile.ts:67-124`、`BaseBatchedRenderer.ts:104-160` |
| K02 | 命名共享池：高频同质特效写同一块环形缓冲，满了覆盖最旧，draw call 恒为 1 | G3 §1.3、§1.4 | `wass08__wawa-vfx/packages/vanilla/src/core/VFXParticlesCore.ts:444-570`；`mustache-dev__Three-VFX/packages/core-vfx/src/particle-system.ts:580-619` |
| K03 | 解析式运动：出生参数加年龄的纯函数，顿帧只改 `uTime` | G3 §1.3、§1.6 | `wawa-vfx/.../VFXParticlesCore.ts:216-234`；`azakhary__nixie-fx/src/engine/particles.ts:4239-4349` |
| K04 | TSL compute 大群体：按在场高水位派发，每帧一次 `computeAsync`，整数哈希 | G3 §3.2 第 10 条 | `travisdmathis__plume/packages/plume/src/emitter.ts:318-416`、`manager.ts:338-405`；`nixie-fx/src/runtime/three/gpu/emitter.ts:75-81` |
| K05 | compute 冲击击飞 | G4 §1.2 | `three.js/examples/webgpu_compute_particles.html:176-190` |
| K06 | 雨雪：俯视正交相机生成高度图做碰撞，落地生成涟漪 | G4 §1.2 | `three.js/examples/webgpu_compute_particles_rain.html:79-88, 143-160` |
| K07 | 事件链子发射（死亡溅射、烟花、碎块） | G3 §1.5、§1.1 | `plume`（`SpawnFromEvents`）；`three.quarks/packages/quarks.core/src/behaviors/EmitSubParticleSystem.ts:7-61` |
| K08 | 实例错相：`instanceIndex / instanceCount × 0.3` 偏移相位 | G4 §1.1 | `tslfx/src/shaders/impact.ts:44-61` |

### 6.6 X 像素管线

| ID | 配方 | 来源笔记 § | 原仓路径 |
|---|---|---|---|
| X01 | 低分辨率渲染加整数放大（`pixelationPass`，pixelSize 3–6） | G1 A1、G4 P6 | `three.js/.../PixelationPassNode.js:27-33`；`pixel-vfx-codex/engine/prompt.js:76-118` |
| X02 | 双缓冲 color + light（MRT emissive），透明区预乘合成 | G1 A2 | `patch-gg__pixelfx/src/core/fx.js:100-125` |
| X03 | 亮度 → 色阶 + Bayer：`lv = floor(l·n + (bayer − 0.5)·dither)` | G1 A3 | `pixel-vfx-codex/engine/pxfx.js:468-479` |
| X04 | Bayer 抖动透明：丢弃不混合，写深度不排序；阈值按低分辨率像素坐标取 | G1 A4 | `patch-gg__pixelfx/src/core/painter.js:9-10, 46-53` |
| X05 | 色相偏移色阶（暗部偏冷、亮部偏暖，发光色阶无近黑档） | G1 A5 | `pixel-vfx-codex/engine/pxfx.js:70-86`；`patch-gg__pixelfx/src/core/color.js` |
| X06 | 1 px 描边（MRT ID 4 邻域） | G1 A6、G4 P7 | `gkjohnson__threejs-sandbox/pixel-outline-pass/src/PixelOutlinePass.js:36-76` |
| X07 | 时间步进 `floor(t×fps)/fps`（12 / 20 / 30） | G1 A7 | `pixel-vfx-codex/engine/pxfx.js:1271`；`norvancc__pixelfx-godot/addons/pixelfx/pixel_fx_player_2d.gd:158-173` |
| X08 | 加法发光残影：每 1/30 s 记一个，最多 7 个，寿命 0.16 s，强度 0.5×(1−age/life) | G1 A8 | `patch-gg__pixelfx/src/core/act.js:166, 332-345` |
| X09 | 刀光新月：宽度 `W·sin(π·v^2.2)^0.6`，sweep 0.06 / hold 0.06 / trail 0.24 s | G1 A9 | `patch-gg__pixelfx/src/fx/melee/sword-slash.js:102`（文件头注明改编自 Hugo Duprez 的 slash，MIT，引用带署名） |
| X10 | 地面环远半圈在后、近半圈在前 | G1 A10 | `patch-gg__pixelfx`（`band(..., sy 0.16, keep)`） |
| X11 | 烘焙精灵表 + 预乘辉光（备选，离线） | G1 A16 | `BaronCyrus__PixelEffects/Tools~/bake.mjs:77-90`；`Runtime/Shaders/PixelFxSprite.shader:42-72` |
| X12 | 绕灰轴色相旋转换色（对预乘色安全） | G1 A17 | `PixelFxSprite.shader:57-72` |
| X13 | 画在身上的状态 → TSL 覆盖层 | G1 A18 | `patch-gg__pixelfx`（37 个 `onBody` 特效） |
| X14 | 演出时序数据 windup / recovery / hits | G1 A12 | `patch-gg__pixelfx/src/core/act.js:454-466`（改编自 hollow-crown，MIT，带署名） |

### 6.7 AP 反例（技能里当反例讲，配合规改写）

| ID | 反例 | 来源笔记 § | 原仓路径 | 合规改写 |
|---|---|---|---|---|
| AP01 | 全屏墨纸 2 帧 + 反色 2 帧 | G1 §1.1 | `patch-gg__pixelfx/src/fx/impacts/impact-frame.js:16, 67-74` | 局部径向墨线，半径 ≤15% 屏宽，亮度不提升或只去饱和 |
| AP02 | 整帧切成墨与纸；整帧抖动闪向某色 | G1 §1.5 | `pixel-vfx-codex/engine/kit.js:142-156`、`engine/pxfx.js:1161-1167` | 同 AP01；`flash` 改成发光增益（gain），不碰整帧颜色 |
| AP03 | DOM 全屏蓝色叠层 alpha 0.6 | G2 §1.8 | `Lightning-VFX/src/main.js:1856-1859` | 删掉叠层，改成地面闪 + 瞬时光源 |
| AP04 | 全屏 flash（合成上限 alpha 0.35）+ impactFrames 反相 40 ms + 黑白 60 ms | G2 §1.1 | `rollshade/src/runtime/ctx.ts:427`、`post.ts:172-173, 261-268` | 关闭全屏 flash 和 impactFrames；命中点局部星芒；减闪模式封顶 0.15（ultra）；确实要整屏提亮，降到全屏弱提亮口径以内（Δ<0.10、≤3 次/秒、减闪关闭） |
| AP05 | bloom 默认 threshold 0；官方示例阈值 0.1 | G4 §1.2 | `BloomNode.js:66-70`；`webgpu_tsl_vfx_tornado.html:300` | 选择性 bloom（P01S），threshold ≥0.6 |
| AP06 | 震屏每帧乘 0.88，随机一次偏移后单调回落 | G2 §1.8 | `Lightning-VFX/src/main.js:1080-1085, 1247-1251` | 按秒衰减，trauma² 加平滑噪声（执行归 `game-hit-feel-*`） |
| AP07 | 故障 CONSTANT_WILD；SPORADIC 持续 0.6–1.0 s | G4 §1.5 | `pmndrs__postprocessing/src/effects/GlitchEffect.js:50-59`（Zlib） | 持续 ≤150 ms，1 s ≤1 次 |
| AP08 | 余像 damp 0.96 加高亮物体，约 73 帧光带 | G4 §3.4 | `AfterImageNode.js:29, 199-208` | damp ≤0.88，只作用于角色层 |
| AP09 | 单次命中闪白 2–3 次，连击超频 | G1 §1.1 | `patch-gg__pixelfx/src/fx/impacts/hit-flash.js:30` | 同一目标 0.33 s 内只闪一次；超过 3 次 / 秒降到 0.4 强度或同色调 |
| AP10 | O(N²) 最近邻（8192 粒子约 6700 万次 / 帧），WebGPU 不可用时直接 `throw` | G4 §1.2 | `webgpu_tsl_vfx_linkedparticles.html:60, 87-93` | 只当写法参考；任何配方都要有回退 |
| AP11 | 以为 `maxParticle` 能封顶（静默失效的参数） | G3 §1.1 | `three.quarks/.../ParticleSystem.ts:712-779`、`BaseSpriteBatch.ts:103-127` | VFXDirector 限发射率、限 burst、限并发 |
| AP12 | 能量闪、枪口焰预设不限频、不限尺寸 | G3 §1.7 | `tigerabrodi__webgpu-vfx` README:262-320（burst flash / muzzle flash） | 限尺寸、限频，不进 bloom |
| AP13 | radialBlur exposure 5；地面 emissive ×3 + bloom 0.1；粒子脉冲 ×11 | G4 §3.4 | `radialBlur.js:13-19`；`webgpu_tsl_vfx_tornado.html:185-240`；`linkedparticles.html:152-158` | exposure ≤2；HDR emissive ≤2.0 |
| AP14 | 单颗粒 `maxScreenSize 0.5`（最多占半屏） | G2 §1.1 | `rollshade` README Options | 由 Director 按屏占比预算另行约束 |
| AP15 | CPU 逐像素整屏实时生成（3.7–74 ms / 帧） | G1 A19 | `pixelfx-godot` PERFORMANCE.md | 改走 GPU（X01–X04）或离线烘焙（X11） |
| AP16 | 拖尾不按攻击窗口发射（起手、收招也留痕）；30 fps 采样 | G2 §1.7 | `XSXB-Slash/docs/SPEC.md` §2 第 2、4 条 | `emitting` 由动画事件驱动；采样 ≥60 fps 加 T1+ |
| AP17 | 无重量霓虹爆炸：亮底硬糊高饱和加法发光 + 平扁单环与火云同帧糊成扁饼，缺前景漆黑碎屑或暗烟剪影 | 设计法则借自桥本敬史监修卡通爆炸对比（2026-12-13） | 仅借物理时序与明暗思路，无外部素材入库 | 环境/天空降曝光以暗衬亮（减法），双层冲击波先扩、热对流蘑菇云后升，前景补高密度漆黑碎屑与翻滚暗烟剪影，白色只留最热芯 |

### 6.8 F 流体（面片二维欧拉流体，`code/threejs/fluid/`）

| ID | 一句话 | 来源笔记 § | 原仓路径 |
|---|---|---|---|
| F01 | 流体火把 / 火盆：面片上的二维欧拉火，烟暗层 + 火加法层 + 出口世界系接力烟团（D9 已收口） | p2-notes §18–§19 | 自写 `F01-fluid-fire.js` + `fire-fluid-core.js`（思路参考 Stam 1999、PavelDoGreat/WebGL-Fluid-Simulation，MIT） |
| F02 | 水流：流图法线、泡沫反应钩子、解析环波、独立折射与焦散（D10 已收口） | p2-notes §20 | 自写 `F02-water-stream.js` + `water-core.js` |
| F03 | 流体火球：沿速度参照系火团、迎面缩短、尾端世界系接力烟团（D11 已收口） | p2-notes §21 | 自写 `F03-fluid-fireball.js` + `fireball-core.js` |
| F04 | 流体爆燃：命中世界系 `copyFrom` 交接、膨胀冲量 + 贴地对称射流 + 中央浮升蘑菇柱（D11 已收口） | p2-notes §21 | 自写 `F04-fluid-blast.js` |
| F05 | 电离烟：电离转灰烟的反应钩子（D12 已收口） | p2-notes §22 | 自写 `F05-ion-smoke.js` |
| F06 | 风刃尾流：显式 `grid` CPU 场驱动扬尘与叶片（D13 已收口） | p2-notes §23 | 自写 `F06-wind-wake.js` + `wind-core.js` |
| F07 | 尘卷：底窄上宽漏斗 + 圆柱映射螺旋硬色阶尘带 + 扬尘与柱顶发散（D13 已收口） | p2-notes §23 | 自写 `F07-dust-devil.js` |

## 7 矩阵覆盖缺口（P2 / P3 要自建的部分）

1. **S1 × 3D 主线**：参考仓的像素实现全是 CPU 软光栅或烘焙，GPU 上的像素管线（X01–X04 组合）没有现成仓可抄，P2 用 `PixelationPassNode` 自建一个示范（D7）。
2. **S3、S5 实装少**：只有遮罩、贴图层面的素材（XSXB 墨迹 / 干笔遮罩、tslfx Cherry Blossom、arsenal 八卦法阵概念）。Halftone、Kuwahara 要自写 TSL。
3. **N4 燃烧 / 冰冻 / 石化**：粒子库没有现成预设，用 M10（rollshade 状态外壳）补。
4. **N10、N11**：粒子库覆盖零星，靠 C07（XSXB）和 X08 / T6 补。
5. **G5、G6、G9 的 2D 相邻需求，G7 的大量弹体，G3 的技能指示器**：都要自建（K04 / T4 / M12 / M13）。
6. **N13、N14**：只有 ultra-elements 的地面场和 pixelfx 的转场两处主要素材；N14 在本仓以「红线检查」为主，不做炫技示范。
7. **S9 PS1 复古**：管线只有 `RetroPassNode`（P13）加色深降级（P18），参考仓里没有 PS1 风格的特效内容，S9 表按「沿用 S7 + 差异要点」写。P2 用 URL 开关 `retro=1` 把任意示范切到 S9 对照，前提是冒烟项 S13 通过。
8. **N15**：素材充足（M06 P05 P07 X06 M17），P2 在 D8 里放一个可交互物描边示范。
9. 参考仓总数：`_ref_/fx/README.md` 索引表共 33 行，四组笔记分别覆盖 5 / 10 / 8 / 10 个仓，全部有登记。
