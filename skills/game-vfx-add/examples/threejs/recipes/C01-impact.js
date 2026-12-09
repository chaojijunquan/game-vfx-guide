// C01 —— 通用冲击叠层（爆炸档）。结构出自 rollshade src/runtime/ctx.ts:515-535 的 impact 叠层（MIT；分层规律见 G2 §2.3），
// 层的取值按 G6 美术标尺 §3.1 层库（L02 / L05 / L06 / L07 / L09 / L11 / L14）与 §8.1 D1 行，自写。
//
// 层（各自独立的混合模式与时间曲线，错峰起止；时间相对命中时刻，秒）：
//   光源      加法照明   起势 20 ms、保持 30 ms、0.28 s 衰减；放在命中点朝施法者一侧 1.0 m、强度 12，免得把贴脸的目标照成白板
//   星芒      加法       0–0.135 s，最先最短最亮，过闪光限流（减闪封顶 0.15）；芒尖橙、芒身黄，只有正中白热（L02）
//   热核      加法 TSL   0–0.18 s：半径 ≤ 0.42 m 的白热小核（不是盖住目标的大球），偏在来向一侧；轮廓从第一帧起就被噪声啃碎
//   光晕      加法       0.03 s 起势、0.38 s 内退，只铺一层暖光（low 档没有 bloom 时加强）
//   火球团    预乘       一次爆发 12 颗（G6 L05）：朝「来向 + 上方」的半球冲出 → 头 12% 寿命刹住 → 膨胀上浮；
//                        每颗按「年龄 + 离团心远近」查七色标：团心白热 → 黄 → 橙 → 红 → 煤烟壳（C12 fireBillowBurst）
//   次级小爆  预乘       同一个系统的不等距爆点表：晚 0.06–0.34 s 的 5 次小爆，各 2 颗，落在主爆周围（位置取实例随机流）
//   放射火花线 加法 TSL  冲击那一下的 8 道暖色尖刺（一个网格；med 6 道、low 5 道）：两头收尖、长短粗细不一、0.1–0.22 s，尖端不超出火团；顿帧期间停住
//   火星针    加法拉伸   一次爆发 14 颗（L07）：初速 4–15 m/s、真阻尼 4 /s、重力 9，橙黄起步、出生时透明；顿帧期间冻结（sparks 层）
//   碎块      预乘       一次爆发 16 块（L09）：抛物线，落地即灭并扑一小团尘（onFloor → 尘烟系统）
//   尘环      预乘       晚 0.03 s 的 18 团尘（L11 色）：贴着地面从命中点正下方向四周推开、刹住、越滚越大；按场景环境光上色，头四成寿命被火照成暖褐
//   地面环    加法 TSL   3 道（L06；med 2 道、low 1 道），画在一个网格里，逐道晚 70 ms，半径 outExpo；一出来就是断开的几段弧：
//                        外沿被噪声推得不齐、宽窄起伏、噪声侵蚀 0.46 → 1 把它啃完，尘团盖在上面；只在离地 < 1.7 m 时出
//   扭曲波    扰动       0–0.4 s 的圆环冲击波（L14）；只在接法 c 且管线开了 distortion 时画，low 档关
//   焦痕 / 余烬  另 spawn（M15 / EmbersInstance）
// 粒子合计（high，力量 1）：12 + 10 + 14 + 16 + 18 + 落地扑尘 ≤ 4 = 74。超过 N1「每次命中 ≤ 60」是因为这是爆炸档（G6 §8.1 D1 = S4），
// 不是普通命中；普通命中要守 60 的另写轻档。
import {
	Mesh, PlaneGeometry, SphereGeometry, BufferGeometry, BufferAttribute, Sprite, MeshBasicNodeMaterial, SpriteNodeMaterial, AdditiveBlending, DoubleSide,
	Vector3, Quaternion
} from 'three/webgpu';
import { uniform, uv, float, color, texture, attribute, smoothstep, positionLocal, vec3, mix } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { radialTexture, puffTexture, starTexture } from '../textures.js';
import { envelope, EASE } from '../envelope.js';
import { colorRamp, fbm01, erode, erodeEdge, facing, holdHue } from '../fx-nodes.js';
import { PALETTE } from '../palette.js';
import { shockwaveMaterial } from '../distortion.js';
import { additiveMaterial, premultMaterial, gradient, curveKeys, burstSystem, rateSystem, RenderMode, HemisphereEmitter, ConeEmitter } from './K01-quarks.js';
import { fireBillowBurst } from './C12-fire-smoke.js';

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const FIRE = PALETTE.fire;
const UP = new Vector3( 0, 1, 0 );
const AXIS_Z = new Vector3( 0, 0, 1 );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );

/** 各层时间曲线（envelope.js）。改节奏只改这里。星芒 / 光晕 / 尘烟的时长取 G6 §3.2 N1 时间表（星芒 135–220 ms、光晕 300–450、尘烟晚 60–80）。 */
export const IMPACT_LAYERS = Object.freeze( {
	light: { attack: 0.02, hold: 0.03, release: 0.28, releaseEase: 'outQuad' },
	star: { attack: 0, hold: 0.02, release: 0.115, releaseEase: 'outQuad' },
	glow: { attack: 0.03, hold: 0.05, release: 0.3 },
	blast: { attack: 0, hold: 0.05, release: 0.13 },
	smokeDelay: 0.03
} );

/** 星芒（暂定）：size 米；tilt 把四芒转成斜十字 —— 正十字的横芒埋在火团里，只剩一道竖线露在外面（ART-D1 第 3 版看到的）。 */
export const IMPACT_STAR = Object.freeze( { size: 1.1, tilt: 0.62, hdr: 2.4 } );
/** 星芒色标（G6 L02：中心 core → 边缘 main）：按贴图亮度取色，芒尖橙、芒身黄、只有正中是白热 —— 冲击帧带暖色，不是一朵纯白（第 6 版评审）。 */
export const STAR_RAMP = Object.freeze( [ [ 0, FIRE.deep ], [ 0.22, FIRE.main ], [ 0.6, FIRE.hi ], [ 1, FIRE.core ] ] );

/**
 * 热核（暂定，ART-D1 看图定）：半径 r0 → r0 + grow（outExpo，growTime 秒内）再慢涨 drift；back / lift 是相对命中点往来向、往上的偏移（米）。
 * hdr 取 G6 L05 色标顶端的 3.4；heatMax 是热度上限（< 1：最热处是暖黄白）。
 */
export const IMPACT_BLAST = Object.freeze( { r0: 0.14, grow: 0.2, growTime: 0.08, drift: 0.08, back: 0.3, lift: 0.04, hdr: 3.4, gain: 0.65, heatMax: 0.88, erodeStart: 0.05 } );

/** 瞬时光源（暂定）：P2b 是强度 22、离命中点 0.7 m，贴脸的目标被照成一块白板；收到 12、挪到 1.0 m。 */
export const IMPACT_LIGHT = Object.freeze( { intensity: 12, back: 1.0, distance: 6 } );

/**
 * 火球团（G6 L05：12 颗）。aimBack / aimUp：冲出方向 = −来向 × aimBack + 上 × aimUp；back：发射中心从命中点往来向退多少米
 * （火团爆在目标前面，不把目标整个盖住）；tierGain：med / low 档补颗数（火团太少不成团）。都是暂定。
 */
export const IMPACT_BILLOWS = Object.freeze( { count: 12, aimBack: 0.85, aimUp: 0.6, back: 0.4, tierGain: { high: 1, med: 1.25, low: 2 } } );

/**
 * 次级小爆（G6 §8.1 D1：5 次，晚 50–350 ms）：[时刻, 颗数]。size 是相对主爆的尺寸倍数，
 * near / far 是离主爆中心的距离范围（米），都是暂定。
 */
export const IMPACT_SECONDARY = Object.freeze( { table: [ [ 0.06, 2 ], [ 0.12, 2 ], [ 0.18, 2 ], [ 0.26, 2 ], [ 0.34, 2 ] ], size: 0.62, near: 0.5, far: 1.0 } );

/**
 * 火星针（G6 L07 的常规档）：从火团里甩出来、急停、往下掉的细针。第 6 版评审：原来 30 根从白热起步、等宽等长，冲击后头几帧是一把
 * 纯白的放射线，伸出火团一倍半 —— 放射的那一下改交给下面的「放射火花线」，这里只留 14 根小的：初速 4–15 m/s（max / min ≥ 3，
 * §3.0 第 8 条）、阻尼 4、重力 9、寿命 0.3–0.75 s、长 = 速度 × 0.025 s（L07 下限）、宽 12–30 mm；出生时透明（前 fadeIn 寿命淡入），
 * 顿帧那几帧不留一团冻住的刺。颗数、宽度、fadeIn 是暂定。
 */
export const IMPACT_SPARKS = Object.freeze( { count: 14, speed: [ 4, 15 ], damp: 4, gravity: 9, life: [ 0.3, 0.75 ], width: [ 0.012, 0.03 ], stretch: 0.025, fadeIn: 0.12 } );
/** 火星针的色标与 HDR：L07 是 core → hi@30% → main@65% → accent、HDR 3 → 1.5；按评审不从白热起步：hi → main@35% → deep@70% → accent，HDR 2.2 → 1.2。 */
export const SPARK_RAMP = Object.freeze( [ [ 0, FIRE.hi ], [ 0.35, FIRE.main ], [ 0.7, FIRE.deep ], [ 1, FIRE.accent ] ] );
export const SPARK_HDR = Object.freeze( [ [ 0, 2.2 ], [ 1, 1.2 ] ] );

/**
 * 放射火花线（第 6 版评审；都是暂定）：冲击那一下从热核往外刺的几道暖色尖刺。一个网格里 count 个方片，每步由配方摆位（沿各自的方向，侧边朝相机）。
 *   count        6–10 条（取 8），方向在 aim 半球里按方位角分格取，不扎堆；cone 是和 aim 的夹角范围（弧度）
 *   reach        尖端最远离爆心多少米：不超过火团半径（冲击后 0.1–0.2 s 约 0.6–0.9 m）的 1 倍
 *   len / width  最长时的长度、最粗处的宽度（米）；max / min 都 ≥ 2.5，长短粗细不一
 *   life / delay 每条的寿命（L07 快档 0.08–0.25 s）与晚出来多少秒（错开）
 *   r0           尾端离爆心的起始距离；hold：顿帧那几帧停在寿命的这个比例上（冲击帧里是几根短刺，放开后才刺出去）
 *   minSin       方向和视线夹角的正弦小于它的（正对着相机刺过来）不画
 *   hdr / heat   中线最热处的倍率与热度上限（< 1：色标到不了纯 core，中线是黄白不是死白）；两头收尖、往两侧和两头退到橙红
 *                （STREAK_RAMP：accent → deep → main → hi → core）
 *   tierCount    各档画几条（low 档真少画：方片少、填充少；方向和长短仍按 count 条取随机数，各档的随机流对得上）
 */
export const IMPACT_STREAKS = Object.freeze( { count: 8, cone: [ 0.5, 1.45 ], reach: [ 0.4, 0.85 ], len: [ 0.2, 0.55 ], width: [ 0.05, 0.14 ], life: [ 0.1, 0.22 ], delay: [ 0, 0.03 ], r0: 0.08, hold: 0.18, hdr: 2.1, heat: 0.8, minSin: 0.2, tierCount: { high: 8, med: 6, low: 5 } } );
export const STREAK_RAMP = Object.freeze( [ [ 0, FIRE.accent ], [ 0.25, FIRE.deep ], [ 0.5, FIRE.main ], [ 0.8, FIRE.hi ], [ 1, FIRE.core ] ] );

/**
 * 碎块（G6 L09）：16 块、0.07–0.13 m、#c8663a → #6e5a4a@15% → #5e4c40。lit：冷下来之后的受光倍率（碎块不发光；
 * 不压的话在暗场里是一把白点、压到 0.3 还是火团前面的一把灰球，ART-D1 第 2、3 版看到的；压到 0.14 是火光前的深色剪影）。速度、阻尼、lit、落地扑尘的概率与上限是暂定。
 */
export const IMPACT_DEBRIS = Object.freeze( { count: 16, size: [ 0.07, 0.13 ], speed: [ 2.6, 6.5 ], gravity: 14, damp: 0.9, life: [ 1.0, 1.6 ], lit: 0.14, puffChance: 0.5, puffCap: 4 } );

/**
 * 尘环（G6 L11）：#8a7c70 → #4a443e，侵蚀 0.25 → 0.85，0.8–1.2 s，12–34 颗、阻尼 3.2、尘团越滚越大（L11：0.4–0.5 → 1.5–1.6 m）。
 * 出生在半径 r 的圆上，贴着地面向外推（和竖直方向夹 angle 弧度），damp 把它刹住，之后慢慢往上翻（lift）。
 * 第 6 版评审：尘环偏弱、暗场里像灰盘、low 档不成形 ——
 *   受光    不发光的尘按场景的环境光上色（sceneAmbientCached：扫场景里的环境光 / 半球光 / 平行光，折成亮度和冷暖两个数，
 *           随粒子颜色的 r、b 通道带进着色器）：暗场里是一圈暗影，亮场里是浅尘，不再是一个固定的灰。ambGain 是尘的多次散射补偿，
 *           ambRange 把亮度夹在这个范围里，fallback 是场景里一盏灯都没有时的亮度，sun 是平行光算进来的比例
 *   火光    头 fireFade 寿命被火团照成暖褐（粒子颜色的 g 通道，随寿命退掉）；fire 是倍率，fireColor 是火光的颜色
 *   体积感  面片基本不转（rotation / spin 很小），顶上受光、底下压暗（top：[底, 顶] 的受光倍率），噪声给明暗起伏
 * 第 7 版评审：冲击后 0.1 s 那一帧尘团几乎看不见（晚 70 ms 才出、初态又暗又小）—— 提前到 30 ms（L11 写的 60–70 ms 是相对一个
 * 0.3 s 以上的大爆；D1 的火团 0.1 s 就到最亮，尘要赶在它前面贴地推开），初始尺寸加大（0.25–0.42 → 0.42–0.7 m），火光只照头四成寿命（火团 0.3 s 后就暗了；
 * 试过把火光倍率加到 1.9–2.6：一大团奶白的雾，比火还亮），团块之间的明暗拉开（top 的底、dustNode 的噪声）。
 * 颗数、alpha、size、grow、速度、落地小尘团的尺寸倍数 puffSize 与受光倍率 puffLit、tierGain（med / low 档补颗数）是暂定。
 * 第 2 版试过 L11 的「开口短圆柱尘墙」：D1 的机位俯角小，近墙和远墙叠成一块灰盘子，改成一圈尘团。
 */
export const IMPACT_DUST = Object.freeze( { count: 18, from: 0x8a7c70, to: 0x4a443e, erode: [ 0.25, 0.85 ], life: [ 0.8, 1.2 ], alpha: 0.7,
	size: [ 0.6, 1.0 ], grow: [ [ 0, 0.7 ], [ 0.2, 1.0 ], [ 1, 1.5 ] ], r: 0.45, angle: 1.42, speed: [ 3.2, 5.6 ], damp: 3.2, lift: 0.45,
	ambGain: 1.6, ambRange: [ 0.04, 1 ], fallback: 0.45, sun: 0.5, fire: 1.35, fireColor: 0xff9a50, fireFade: 0.42, top: [ 0.4, 1.15 ],
	puffSize: 0.42, puffLit: 0.75, tierGain: { high: 1, med: 1.25, low: 2.4 } } );

/**
 * 多道地面环（G6 L06）：3 道，逐道晚 70 ms，每道 0.45 + 0.07·i s，半径 outExpo，HDR 1.6 起（L06 给 3：暗地面上三道加法的环比火团还抢，收了）。
 * 半径 r0 → r1 + r1Step·i（米；G6 给的 0.3–0.4 → 3.2–3.4 按 D1 的爆点高度收了一点，暂定）；hdrStep：后一道比前一道暗多少；
 * width：环带宽度占半径的比例（起 → 止，越扩越细）；fade：亮度按 (1 − k)^fade 衰减。
 * 第 7 版评审：外沿太硬、一出来就是一个完整的椭圆，像界面上的选中圈 —— 打断圆周：
 *   erode    侵蚀从 0.46 起步（L06 写 0.15）：出来的那一帧就缺着几段，之后越啃越碎，到寿命末啃完
 *   wobble   外沿的半径被低频噪声推进推出（占半径的比例，±）：几段窜得远、几段落在后面，不是一条正圆线
 *   jag      外沿再叠一层细碎的径向条纹（±）；条纹同时给亮度起伏 —— 火贴着地往外窜的一缕一缕
 *   宽度     跟着同一路低频噪声起伏（0.5–1.5 倍）：窜得远的那几段也厚
 *   glow     前沿亮边身后那层余光的亮度（相对亮边）
 *   pad      网格半边长 = 最外一道的半径 × pad（给外沿的起伏和软边留出位置）
 *   tierCount 各档画几道（一个网格、一次绘制；少画的那几道亮度写 0）
 * 后几项与 hdr、width、fade 暂定（看图定）。
 */
export const IMPACT_RINGS = Object.freeze( { count: 3, delay: 0.02, stagger: 0.07, life: 0.45, lifeStep: 0.07, r0: 0.35, r1: 2.1, r1Step: 0.4,
	erode: [ 0.46, 1 ], hdr: 1.6, hdrStep: 0.45, width: [ 0.26, 0.12 ], fade: 3.2, wobble: 0.12, jag: 0.045, glow: 0.07, pad: 1.3,
	tierCount: { high: 3, med: 2, low: 1 } } );
/** 地面环色标（热度 0 → 1，随寿命往冷走）：只有刚出来的两三帧是黄的，很快退到橙、红、暗红。 */
export const RING_RAMP = Object.freeze( [ [ 0, FIRE.hi ], [ 0.12, FIRE.main ], [ 0.5, FIRE.deep ], [ 1, FIRE.accent ] ] );

/** 扭曲波（G6 L14）：尺寸 1 → 7 m（outExpo），强度 0.055 屏高 → 0，0.4 s；偏移上限由 distortion.js 夹到 30 px@720p。 */
export const IMPACT_WAVE = Object.freeze( { size0: 1, size1: 7, amp: 0.055, life: 0.4 } );

/**
 * 层清单（E8，layer-lint.js 格式；冲击帧 = 0）。life 取包络长度或粒子最长寿命；hdr 是色标顶端 × 倍率的估算：
 * 热核 3.4 × IMPACT_BLAST.gain 0.65 ≈ 2.2、火球团 3.4 × FIREBALL_SHADE.hdrGain 0.8 ≈ 2.7（3.4 是 G6 L05 顶端）、放射火花线 2.1、火星针 2.2、
 * 地面环 1.6 / 1.15 / 0.7、星芒 2.4。没有超过 4 的层（§3.0 第 5 条）。
 */
export const IMPACT_LAYER_LIST = Object.freeze( [
	{ id: 'star', role: 'flash', start: 0, life: 0.135, blend: 'additive', hdr: 2.4 },
	{ id: 'glow', role: 'flash', start: 0, life: 0.38, blend: 'additive', hdr: 0.3 },
	{ id: 'blast', role: 'core', start: 0, life: 0.18, blend: 'additive', hdr: 2.2 },
	{ id: 'billows', role: 'body', start: 0, life: 1.55, blend: 'premult', hdr: 2.7 },
	{ id: 'secondary', role: 'body', start: 0.06, life: 1.83, blend: 'premult', hdr: 2.7 },
	{ id: 'streaks', role: 'sparks', start: 0, life: 0.22, blend: 'additive', hdr: 2.1 },
	{ id: 'sparks', role: 'sparks', start: 0, life: 0.75, blend: 'additive', hdr: 2.2 },
	{ id: 'debris', role: 'sparks', start: 0, life: 1.6, blend: 'premult', hdr: 1 },
	{ id: 'ring1', role: 'ground', start: 0.02, life: 0.45, blend: 'additive', hdr: 1.6 },
	{ id: 'ring2', role: 'ground', start: 0.09, life: 0.52, blend: 'additive', hdr: 1.15 },
	{ id: 'ring3', role: 'ground', start: 0.16, life: 0.59, blend: 'additive', hdr: 0.7 },
	{ id: 'smoke', role: 'smoke', start: 0.03, life: 1.2, blend: 'premult', hdr: 0.5 },
	{ id: 'wave', role: 'distortion', start: 0, life: 0.4, blend: 'none', hdr: 0 },
	{ id: 'light', role: 'light', start: 0, life: 0.33, blend: 'none', hdr: 0 }
] );

/** 热核温度色标（热度 0 冷 → 1 热）：fire 七槽 accent → deep → main → hi → core。 */
export const BLAST_RAMP = Object.freeze( [ [ 0, FIRE.accent ], [ 0.3, FIRE.deep ], [ 0.55, FIRE.main ], [ 0.8, FIRE.hi ], [ 1, FIRE.core ] ] );

function starMaterial() {

	const uIntensity = uniform( 0 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const s = texture( starTexture( { size: 64 } ), uv() );
	m.colorNode = holdHue( colorRamp( s.r, STAR_RAMP ).mul( s.r ).mul( uIntensity ) );
	m.opacityNode = s.a;
	m.userData.uIntensity = uIntensity;
	return m;

}

function glowMaterial( tint ) {

	const uIntensity = uniform( 0 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const d = uv().sub( 0.5 ).length().mul( 2 );
	const fall = float( 1 ).sub( d ).clamp( 0, 1 ).pow( 2.5 );
	m.colorNode = color( tint ).mul( fall ).mul( uIntensity );
	m.opacityNode = fall;
	m.userData.uIntensity = uIntensity;
	return m;

}

/**
 * 热核：温度 = 朝向 + 噪声 − 年龄（越老越冷）；侵蚀进度随年龄推进，前沿一条橙色亮边。
 * 过保色相压缩（holdHue）：芯部是白热但不洗成一片死白，往外退成黄、橙。
 */
function blastMaterial() {

	const uTime = uniform( 0 );
	const uIntensity = uniform( 0 );
	const uAge = uniform( 0 );
	const uErode = uniform( 0 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const f = facing();
	const n = fbm01( positionLocal.mul( 2.6 ).add( vec3( 0, uTime.mul( - 1.6 ), 0 ) ), 4 );
	// 热度封顶 heatMax：色标到不了纯 core —— 冲击帧里的热核是暖黄白，不是一团奶白（第 6 版评审：冲击首帧不要纯白）
	const heat = f.pow( 1.4 ).mul( 0.72 ).add( n.mul( 0.46 ) ).sub( uAge.mul( 0.6 ) ).clamp( 0, IMPACT_BLAST.heatMax );
	// 轮廓处侵蚀进度提前 0.5：参差的火团轮廓，而不是光滑的球；头四分之一寿命里渐进 —— 冲击帧是一颗实心的小热核，
	// 一出来就啃的话，那一帧是几粒散开的浅色小团
	const prog = uErode.add( float( 1 ).sub( f ).mul( 0.5 ).mul( smoothstep( 0.0, 0.25, uAge ) ) ).clamp( 0, 1 );
	const mask = erode( n, prog, 0.07 );
	const edge = erodeEdge( n, prog, 0.07, 0.035 );
	const hot = holdHue( colorRamp( heat, BLAST_RAMP ).mul( heat.mul( IMPACT_BLAST.hdr - 0.4 ).add( 0.4 ) ) );
	m.colorNode = hot.add( color( FIRE.main ).mul( edge.mul( 1.2 ) ) ).mul( uIntensity );
	m.opacityNode = mask.mul( f.pow( 0.6 ) );
	Object.assign( m.userData, { uTime, uIntensity, uAge, uErode } );
	return m;

}

/**
 * 地面冲击环：count 道画在一个面片里（一次绘制）。每道是一圈被打断的火边，不是一条圆线：
 *   方向噪声 lobes（只随方位角变，每道各一份）：把外沿的半径推进推出、让环带宽窄起伏，也决定哪几段先断开
 *   径向条纹 rays（几道共用）：外沿的细碎起伏 + 亮度的一缕一缕
 *   侵蚀     lobes 与 rays 混起来过 erode：uE 从 0.46 起步 —— 出来那一帧就缺着几段，随寿命啃完
 *   颜色     前沿是一条细的亮边（RING_RAMP 按 uH 取：黄 → 橙 → 红），身后拖一层暗红的余光（glow 倍）；外沿是软的
 *            （试过整条环带一样亮：地上是几块奶白的色斑，比火团还抢）
 * 每道的 uniform：r（半径 ÷ 面片半边长）、i（亮度）、e（侵蚀进度）、w（环带宽度占半径的比例）、h（热度，随寿命）。
 */
function ringMaterial( count ) {

	const R = IMPACT_RINGS;
	const U = { r: [], i: [], e: [], w: [], h: [] };
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const p = uv().sub( 0.5 ).mul( 2 );
	const d = p.length();
	const dir = p.div( d.max( 1e-4 ) );
	const rays = fbm01( vec3( dir.mul( 6.5 ), 3.3 ), 2 );
	let rgb = vec3( 0, 0, 0 ), cover = float( 0 );
	for ( let k = 0; k < count; k ++ ) {

		const uR = uniform( 0.5 ), uI = uniform( 0 ), uE = uniform( 0 ), uW = uniform( 0.3 ), uH = uniform( 0 );
		const lobes = fbm01( vec3( dir.mul( 1.9 ), 7.1 + 3.7 * k ), 2 );
		const rr = uR.mul( lobes.sub( 0.5 ).mul( 2 * R.wobble ).add( rays.sub( 0.5 ).mul( 2 * R.jag ) ).add( 1 ) );
		const w = uW.mul( lobes.mul( 2 ).clamp( 0.5, 1.5 ) );
		const front = float( 1 ).sub( smoothstep( rr, rr.mul( 1.05 ), d ) );
		const tail = smoothstep( rr.mul( float( 1 ).sub( w ) ), rr, d ); // 0 环带内侧 → 1 前沿
		const keep = erode( lobes.mul( 0.6 ).add( rays.mul( 0.4 ) ), uE, 0.09 );
		const line = tail.pow( 6 ).mul( front ); // 前沿：一条细的亮边
		const glow = tail.pow( 1.4 ).mul( front ).mul( R.glow ); // 身后拖的一层暗红余光
		const lit = colorRamp( uH, RING_RAMP ).mul( line ).add( color( FIRE.accent ).mul( glow ) );
		rgb = rgb.add( lit.mul( keep ).mul( rays.mul( 1.1 ).add( 0.3 ) ).mul( uI ) );
		cover = cover.add( line.add( glow ).mul( keep ) );
		U.r.push( uR ); U.i.push( uI ); U.e.push( uE ); U.w.push( uW ); U.h.push( uH );

	}

	// 加法混合出来的是 colorNode × opacityNode：形状已经在 rgb 里，opacity 只在环带的边上收到 0（不再把亮度平方一次）
	m.colorNode = rgb;
	m.opacityNode = cover.mul( 6 ).clamp( 0, 1 );
	Object.assign( m.userData, U );
	return m;

}

/** 放射火花线的几何：count 个方片（每片 4 个顶点），位置和 streak 属性（亮度, 热度）每步由配方写。uv.x 横向、uv.y 从尾 0 到尖 1。 */
function streakGeometry( count ) {

	const g = new BufferGeometry();
	const uvs = new Float32Array( count * 8 ), idx = [];
	for ( let i = 0; i < count; i ++ ) {

		uvs.set( [ 0, 0, 1, 0, 1, 1, 0, 1 ], i * 8 );
		const a = i * 4;
		idx.push( a, a + 1, a + 2, a, a + 2, a + 3 );

	}

	g.setAttribute( 'position', new BufferAttribute( new Float32Array( count * 12 ), 3 ) );
	g.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
	g.setAttribute( 'streak', new BufferAttribute( new Float32Array( count * 8 ), 2 ) );
	g.setIndex( idx );
	return g;

}

/**
 * 放射火花线的材质（加法）：形状是两头收尖的梭形（最粗处略靠尖端），横截面是软边；
 * 颜色按「离中线多近 × 这条的热度」查 STREAK_RAMP：中线一小条白热 → 黄 → 橙，两侧和两头退到橙红；越老越冷。
 */
function streakMaterial() {

	const K = IMPACT_STREAKS;
	const uGain = uniform( 1 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide } );
	const q = uv();
	const st = attribute( 'streak', 'vec2' ); // x = 亮度，y = 热度
	const d = q.x.sub( 0.5 ).abs().mul( 2 ); // 0 中线 → 1 边
	const pv = q.y.pow( 1.25 );
	const half = pv.mul( float( 1 ).sub( pv ) ).mul( 4 ).pow( 0.7 ); // 这一截的半宽（0 尾、0 尖）
	const shape = float( 1 ).sub( smoothstep( 0, 1, d.div( half.max( 0.03 ) ) ) ).mul( smoothstep( 0.0, 0.1, half ) ); // 软边的梭形
	const heat = shape.pow( 1.6 ).mul( st.y ).mul( K.heat ); // 最热只在中线一小条
	const col = holdHue( colorRamp( heat, STREAK_RAMP ).mul( heat.mul( K.hdr - 0.5 ).add( 0.5 ) ) );
	m.colorNode = col.mul( st.x ).mul( uGain );
	m.opacityNode = shape;
	m.userData.uGain = uGain;
	return m;

}

/**
 * 场景的环境受光估计（给不发光的尘、烟用）：把场景里看得见的环境光、半球光、平行光（乘 sun）按线性加起来，折成
 * lum（亮度，已除 π：朗伯面在这种光下的出射亮度 ÷ 反照率）和 cool（冷暖：0 暖 → 1 冷）。点光、聚光是局部的，不算。
 * Director 目前没有环境光接口，配方自己扫场景（冲击用下面带缓存的 sceneAmbientCached）。一盏灯都没有（全是不受光材质的场景）时 lum = null，调用方回退。
 */
export function sceneAmbient( scene, sun = 0.5, out = { lum: null, cool: 0.5 } ) {

	let r = 0, g = 0, b = 0, n = 0;
	if ( scene ) scene.traverseVisible( ( o ) => {

		if ( ! o.isLight ) return;
		const c = o.color, i = o.intensity;
		if ( o.isAmbientLight ) {

			r += c.r * i; g += c.g * i; b += c.b * i; n ++;

		} else if ( o.isHemisphereLight ) {

			const k = o.groundColor;
			r += ( c.r + k.r ) * 0.5 * i; g += ( c.g + k.g ) * 0.5 * i; b += ( c.b + k.b ) * 0.5 * i; n ++;

		} else if ( o.isDirectionalLight ) {

			r += c.r * i * sun; g += c.g * i * sun; b += c.b * i * sun; n ++;

		}

	} );
	out.lum = n ? ( 0.2126 * r + 0.7152 * g + 0.0722 * b ) / Math.PI : null;
	out.cool = n ? clamp01( 0.5 + ( b - r ) / ( 2 * Math.max( r, b, 1e-4 ) ) ) : 0.5;
	return out;

}

/** sceneAmbientCached 的有效期（Director 的步数）：15 步 = 0.25 s。 */
export const AMBIENT_TTL_STEPS = 15;
const _ambCache = new WeakMap();

/**
 * 带缓存的 sceneAmbient（第 7 版评审：每次命中都把整个场景遍历一遍，密集命中时是 O(命中数 × 场景节点数)）：
 * 每个场景存一份结果，AMBIENT_TTL_STEPS 步内的命中共用，过期或 Director 复位（步数倒退）才重扫。
 * 按 Director 的模拟步数算而不是墙钟：同一条时间线重播，哪一步重扫是一样的。灯在有效期内变了，尘的受光最多晚 0.25 s 跟上。
 * 返回的对象是缓存本身，只读。
 */
export function sceneAmbientCached( director, sun = 0.5 ) {

	const scene = director.scene, step = director.steps;
	if ( ! scene || typeof step !== 'number' ) return sceneAmbient( scene, sun );
	let c = _ambCache.get( scene );
	if ( ! c ) _ambCache.set( scene, c = { lum: null, cool: 0.5, step: - Infinity, sun: NaN } );
	if ( step < c.step || step - c.step >= AMBIENT_TTL_STEPS || c.sun !== sun ) {

		sceneAmbient( scene, sun, c );
		c.step = step;
		c.sun = sun;

	}

	return c;

}

/** 尘的环境光色调（线性）：暖光下偏米黄、冷光下偏灰蓝，按 sceneAmbient 的 cool 插值。 */
const DUST_WARM = [ 1.0, 0.88, 0.74 ], DUST_COOL = [ 0.72, 0.86, 1.0 ];

/**
 * 尘团的粒子着色（K01 shade.node）：L11 两色随寿命过渡，噪声侵蚀 0.25 → 0.85。粒子颜色当参数用（同一批里各次命中各带各的）：
 * r = 环境受光亮度、b = 冷暖、g = 火光（随寿命退掉）、alpha = 淡入淡出。顶上受光、底下压暗 —— 一团有体积的尘，不是一片灰。
 */
function dustNode( { age, seed, uv: quv, tex, color: pc } ) {

	const D = IMPACT_DUST;
	const n = fbm01( vec3( quv.mul( 2.8 ), seed.mul( 37.0 ) ), 3 );
	const prog = mix( float( D.erode[ 0 ] ), float( D.erode[ 1 ] ), age );
	const a = smoothstep( 0.02, 0.5, tex.a ).mul( erode( n.mul( 0.7 ).add( tex.a.mul( 0.3 ) ), prog, 0.12 ) ).mul( pc.a ).mul( D.alpha );
	const top = mix( float( D.top[ 0 ] ), float( D.top[ 1 ] ), smoothstep( 0.2, 0.85, quv.y ) ).mul( n.mul( 1.0 ).add( 0.5 ) );
	const amb = mix( vec3( ...DUST_WARM ), vec3( ...DUST_COOL ), pc.b ).mul( pc.r );
	const light = amb.add( color( D.fireColor ).mul( pc.g ).mul( D.fire ) ).mul( top );
	return { rgb: mix( color( D.from ), color( D.to ), age ).mul( light ).mul( a ), a };

}

export class ImpactInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pos = new Vector3();
		this.lightPos = new Vector3();
		this.lightBase = new Vector3();
		this.aim = new Vector3();
		this.center = new Vector3(); // 火球团的发射中心（命中点往来向挪一点）
		this.q = new Quaternion();
		this.tmp = new Vector3();
		this.secondary = IMPACT_SECONDARY.table.map( () => new Vector3() );

		this.star = this.addMesh( new Sprite( starMaterial() ), 1.0 );
		this.star.material.rotation = IMPACT_STAR.tilt;
		this.glow = this.addMesh( new Sprite( glowMaterial( FIRE.main ) ), 0.0 );
		this.blast = this.addMesh( new Mesh( new SphereGeometry( 1, 32, 20 ), blastMaterial() ), 0.8 );
		this.star.renderOrder = 9;
		this.glow.renderOrder = 6;
		this.blast.renderOrder = 7;

		// 放射火花线：一个网格、8 个方片（med / low 档少画几个，onTier），方向与长短在 start 里取
		this.streaks = this.addMesh( new Mesh( streakGeometry( IMPACT_STREAKS.count ), streakMaterial() ), 0.8 );
		this.streaks.renderOrder = 8;
		this.streakData = Array.from( { length: IMPACT_STREAKS.count }, () => ( { dir: new Vector3(), reach: 0, len: 0, width: 0, life: 1, delay: 0 } ) );

		// 地面环：几道画在一个面片里（一次绘制）；接入方与测试按 ring 这个名字读
		const ringGeo = new PlaneGeometry( 1, 1 );
		ringGeo.rotateX( - Math.PI / 2 );
		this.ring = this.addMesh( new Mesh( ringGeo, ringMaterial( IMPACT_RINGS.count ) ), 0.5 );
		this.ring.renderOrder = - 1;
		this.ringR = new Array( IMPACT_RINGS.count ).fill( 0 );
		this.ringCount = IMPACT_RINGS.count;
		this.streakCount = IMPACT_STREAKS.count;

		this.wave = shockwaveMaterial( { thickness: 0.2 } );
		this.waveMesh = this.addDistortion( new Mesh( new PlaneGeometry( 1, 1 ), this.wave.material ) );

		// 火球团 + 次级小爆（同一个系统：主爆走 baseBurst，小爆走爆点表，update 里在每次小爆前把发射器挪到那一处）
		this.billows = this.addSystem( fireBillowBurst( { seed: 5 } ), { layer: 'core', baseBurst: IMPACT_BILLOWS.count, bursts: IMPACT_SECONDARY.table } );

		const SP = IMPACT_SPARKS;
		this.sparks = this.addSystem( burstSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.0 } ), { emissive: 0.8 } ),
			life: SP.life, speed: SP.speed, startSize: SP.width, shape: new HemisphereEmitter( { radius: 0.15, thickness: 1 } ),
			// 拉伸面片的长度 = 速度 × speedFactor × 宽度（quarks）；要「长 = 速度 × stretch 秒」，speedFactor = stretch / 平均宽度
			renderMode: RenderMode.StretchedBillBoard, speedFactor: SP.stretch / ( ( SP.width[ 0 ] + SP.width[ 1 ] ) / 2 ),
			// 出生时透明：顿帧那几帧（寿命不走）看不到一团冻住的刺，放开后才淡入
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ SP.fadeIn, 1, 1, 1, 1 ], [ 0.75, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.6, 0.85 ], [ 1, 0.3 ] ] ),
			shade: { ramp: SPARK_RAMP, hdr: SPARK_HDR },
			force: [ 0, - 1, 0, SP.gravity ], damp: SP.damp, renderOrder: 8
		} ), { layer: 'sparks', baseBurst: SP.count } );

		// 尘环：晚一拍的一圈尘团，贴地向外推、越滚越大；碎块落地时在落点再扑一小团（同一个系统，update 里把发射器缩小）
		const DU = IMPACT_DUST;
		this.smoke = this.addSystem( burstSystem( {
			material: premultMaterial( puffTexture( { seed: 11, size: 64, power: 0.9 } ), { emissive: 0 } ),
			life: DU.life, speed: DU.speed, startSize: DU.size, shape: new ConeEmitter( { radius: DU.r, thickness: 0.3, angle: DU.angle } ),
			// 粒子颜色当参数用（dustNode）：r = 环境受光（随寿命略降）、g = 火光（fireFade 寿命内退掉）、b = 冷暖；起始值在 start 里按场景写
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.08, 1, 0.95, 1, 1 ], [ DU.fireFade * 0.5, 0.95, 0.6, 1, 1 ], [ DU.fireFade, 0.9, 0, 1, 1 ], [ 1, 0.85, 0, 1, 0.5 ] ] ),
			size: curveKeys( DU.grow ), force: [ 0, 1, 0, DU.lift ], damp: DU.damp,
			turbulence: { scale: 1.1, strength: 1.0, timeScale: 0.5, seed: 21 }, rotation: [ - 0.3, 0.3 ], spin: [ - 0.2, 0.2 ],
			shade: { node: dustNode }, soft: true, softFar: 0.3, renderOrder: 1
		} ), { layer: 'ambient', baseBurst: DU.count } );

		const DB = IMPACT_DEBRIS;
		this.debris = this.addSystem( burstSystem( {
			material: premultMaterial( radialTexture( { size: 16, power: 0.4, premultiplied: true } ), { emissive: 0 } ),
			life: DB.life, speed: DB.speed, startSize: DB.size, shape: new HemisphereEmitter( { radius: 0.2, thickness: 1 } ),
			// 刚崩出来带余温的橙褐，到 32% 寿命才冷成石灰褐（L09 写 15%：那时它们还叠在火团前面，冷色的半透明圆点压在火上是一把灰点，
			// 第 8 版放大看到的）；出生时透明（顿帧那几帧不留一把冻住的浅色点）。
			// 预乘材质没有 shade 时 rgb 不会跟着 alpha 淡：淡入淡出要把 rgb 一起写到 0，只写 alpha = 0 画出来是加法的亮团
			color: gradient( [ [ 0, 0, 0, 0, 0 ], [ 0.05, 0.8, 0.36, 0.14, 1 ], [ 0.18, 0.55, 0.2, 0.07, 1 ], [ 0.32, 0.43 * DB.lit, 0.35 * DB.lit, 0.29 * DB.lit, 1 ], [ 0.85, 0.37 * DB.lit, 0.3 * DB.lit, 0.25 * DB.lit, 1 ], [ 1, 0.37 * DB.lit, 0.3 * DB.lit, 0.25 * DB.lit, 0 ] ] ),
			force: [ 0, - 1, 0, DB.gravity ], damp: DB.damp, renderOrder: 6
		} ), { layer: 'sparks', baseBurst: DB.count, onFloor: { puff: this.smoke, puffCount: 1, chance: DB.puffChance, cap: DB.puffCap, kill: true } } );

	}

	/**
	 * params：{ position, power = 1, dir?, floorY = 0, scorch = 'scorch', embers = 'embers', scale?, follow? }
	 * dir（来向，单位向量）给了：火球团、火花、碎块朝「来向反方向 + 上方」的半球喷，热核偏在来向一侧 —— 目标不被盖住。
	 * 尺度：所有空间常数乘 this.scale（Director 已处理粒子系统）；光源强度乘 scale²（距离放大后照度不变）。
	 */
	start( p ) {

		const S = this.scale;
		this.pos.copy( p.position );
		this.power = p.power ?? 1;
		this.floorY = p.floorY ?? 0;
		this.t = 0;
		this.smokePending = true;
		this.secIdx = 0;
		this.ts = 0; // 放射火花线的时钟（sparks 层：顿帧期间不走）
		const sp = Math.sqrt( this.power );
		const nearGround = this.pos.y - this.floorY < 1.7 * S;
		this.nearGround = nearGround;
		// 局部闪光：星芒 + 热核 + 光源算一次，过 Director 限流（减闪封顶 0.15）；减闪时火球团的 HDR 也压一档
		this.flash = this.director.requestFlash( 1 );
		const heatGain = 0.55 + 0.45 * this.flash;
		const dir = p.dir ? p.dir : null;
		const B = IMPACT_BILLOWS;
		if ( dir ) this.aim.copy( dir ).multiplyScalar( - B.aimBack ).addScaledVector( UP, B.aimUp ).normalize();
		else this.aim.copy( UP );
		this.q.setFromUnitVectors( AXIS_Z, this.aim );
		this.center.copy( this.pos );
		if ( dir ) this.center.addScaledVector( dir, - B.back * S );

		// 星芒、光晕、热核同心：给了来向时一起往来向退一点（没有来向 = 原地爆，就在命中点）。
		// 星芒留在命中点的话，一半被目标挡住、另一半露在火团外面，只剩一道竖线（ART-D1 第 2 版看到的）
		for ( const m of [ this.star, this.glow, this.blast ] ) {

			m.position.copy( this.pos );
			if ( dir ) m.position.addScaledVector( dir, - IMPACT_BLAST.back * S ).y += IMPACT_BLAST.lift * S;
			m.visible = true;

		}
		const bm = this.blast.material.userData;
		bm.uTime.value = 0;
		bm.uErode.value = 0;
		this.star.material.userData.uIntensity.value = 0;

		this.ring.visible = nearGround;
		this.ring.position.set( this.pos.x, this.floorY + 0.03 * S, this.pos.z );
		this.ring.rotation.y = this.rng.range( 0, Math.PI * 2 );
		for ( const u of this.ring.material.userData.i ) u.value = 0;

		this.waveMesh.position.copy( this.pos );
		this.waveMesh.quaternion.copy( this.director.camera.quaternion );
		this.waveMesh.scale.setScalar( IMPACT_WAVE.size1 * sp * S );
		this.showDistortion( this.waveMesh, true );

		// 粒子：火球团、火花、碎块朝 aim 半球；尘环贴地时从命中点正下方的地面推开（圆锥朝上、张得很开）
		for ( const e of [ this.billows, this.sparks, this.debris ] ) {

			e.ps.emitter.position.copy( this.center );
			e.ps.emitter.quaternion.copy( this.q );

		}

		this.billows.ps.emitter.scale.setScalar( S );
		this.billows.ps.startColor.color.x = Math.pow( heatGain, 1 / 2.2 ); // r = 亮度倍率（显示值，着色时解码成线性）
		this.smoke.ps.emitter.scale.setScalar( S );
		// 尘的受光：按场景的环境光（暗场是一圈暗影，亮场是浅尘；结果按场景缓存，密集命中不重扫）；g = 1：这一圈带火光
		const DU = IMPACT_DUST, amb = sceneAmbientCached( this.director, DU.sun );
		this.dustLum = amb.lum === null ? DU.fallback : Math.min( DU.ambRange[ 1 ], Math.max( DU.ambRange[ 0 ], amb.lum * DU.ambGain ) );
		this.smoke.ps.startColor.color.set( Math.pow( this.dustLum, 1 / 2.2 ), 1, Math.pow( amb.cool, 1 / 2.2 ), 1 ); // 显示值，着色时解码成线性
		this.smoke.ps.emitter.quaternion.setFromUnitVectors( AXIS_Z, UP );
		if ( nearGround ) this.smoke.ps.emitter.position.set( this.center.x, this.floorY + 0.12 * S, this.center.z );
		else this.smoke.ps.emitter.position.copy( this.center ).y += 0.3 * S;

		// 次级小爆的位置：主爆周围、aim 半球里，取实例随机流（同 seed 重播一致）
		const SEC = IMPACT_SECONDARY;
		for ( const v of this.secondary ) {

			const a = this.rng.range( 0, Math.PI * 2 ), up = this.rng.range( 0.15, 0.85 ), r = Math.sqrt( 1 - up * up );
			v.set( Math.cos( a ) * r, Math.sin( a ) * r, up ).applyQuaternion( this.q ).multiplyScalar( this.rng.range( SEC.near, SEC.far ) * sp * S ).add( this.center );

		}

		// 放射火花线：方向在 aim 半球里按方位角分格取（不扎堆）；长的也偏粗，寿命和先后各取各的（实例随机流，同 seed 重播一致）
		const K = IMPACT_STREAKS, lerp = ( r, x ) => r[ 0 ] + ( r[ 1 ] - r[ 0 ] ) * x;
		for ( let i = 0; i < K.count; i ++ ) {

			const sd = this.streakData[ i ];
			const az = ( i + this.rng.range( 0.15, 0.85 ) ) / K.count * Math.PI * 2, pol = lerp( K.cone, this.rng.range( 0, 1 ) );
			sd.dir.set( Math.sin( pol ) * Math.cos( az ), Math.sin( pol ) * Math.sin( az ), Math.cos( pol ) ).applyQuaternion( this.q );
			const big = this.rng.range( 0, 1 );
			sd.reach = lerp( K.reach, big );
			sd.len = lerp( K.len, big );
			sd.width = lerp( K.width, 0.6 * big + 0.4 * this.rng.range( 0, 1 ) );
			sd.life = lerp( K.life, this.rng.range( 0, 1 ) );
			sd.delay = lerp( K.delay, this.rng.range( 0, 1 ) );

		}

		this.streaks.position.copy( this.blast.position );
		this.streaks.material.userData.uGain.value = 0.4 + 0.6 * this.flash;
		this.streaks.geometry.attributes.streak.array.fill( 0 );
		this.streaks.visible = true;

		this.fire( this.billows, this.power * ( B.tierGain[ this.director.tier ] ?? 1 ) );
		this.fire( this.sparks, this.power );
		this.fire( this.debris, this.power );
		if ( this.flash > 0 ) {

			// 光源挪到命中点朝来向一侧，照亮周围地面和目标正面，又不把贴脸的目标照成白板
			this.lightBase.copy( this.pos ).y += 0.25 * S;
			if ( dir ) this.lightBase.addScaledVector( dir, - IMPACT_LIGHT.back * S );
			this.lightPos.copy( this.lightBase );
			this.director.light( { position: this.lightPos, color: 0xff9a50, intensity: IMPACT_LIGHT.intensity * this.flash * this.power * S * S, distance: IMPACT_LIGHT.distance * S,
				env: IMPACT_LAYERS.light, follow: this.follow ? this.lightPos : null } );

		}

		this.onTier( this.director.tier );

		// 子特效（def.children 声明，spawn 参数 scorch / embers 可覆盖，null = 不生成）：传 spawnScale（不是 this.scale，
		// 否则 worldScale 乘两次）；焦痕和余烬留在原地，不跟随
		if ( nearGround ) this.child( 'scorch', { position: this.pos, floorY: this.floorY, power: this.power, scale: this.spawnScale } );
		this.child( 'embers', { position: this.pos, power: this.power, scale: this.spawnScale } );

		// 冲击帧：spawn 这一帧就把网格层摆到 t = 0（星芒、热核、放射火花线的短刺）。冲击是在弹体的 update 里 spawn 的，
		// 自己的第一次 update 要到下一步；不摆的话这一帧只有刚发出来、被顿帧冻住的粒子（第 6 版的冲击帧就是一团白刺）
		this.update( ZERO_DT );

	}

	onTier( tier ) {

		// low 档没有 bloom：光晕加强，改物体级发光
		this.glowGain = tier === 'low' ? 2.2 : 1;
		// 低档真少画：放射火花线的方片、地面环的道数
		this.ringCount = IMPACT_RINGS.tierCount[ tier ] ?? IMPACT_RINGS.count;
		this.streakCount = IMPACT_STREAKS.tierCount[ tier ] ?? IMPACT_STREAKS.count;
		this.streaks.geometry.setDrawRange( 0, this.streakCount * 6 );

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		const t = this.t, P = this.power, sp = Math.sqrt( P ), S = this.scale, ss = sp * S, L = IMPACT_LAYERS; // ss：尺寸用（乘尺度）
		if ( this.follow ) this.lightPos.copy( this.lightBase ).add( this.group.position );

		// 星芒：强度乘闪光放行系数；尺寸略涨
		const ks = envelope( t, L.star );
		this.star.material.userData.uIntensity.value = IMPACT_STAR.hdr * this.flash * ks;
		this.star.scale.setScalar( IMPACT_STAR.size * ss * ( 1.3 - 0.3 * ks ) );
		this.star.visible = ks > 0;

		// 光晕
		const kg = envelope( t, L.glow );
		this.glow.material.userData.uIntensity.value = 0.3 * kg * this.glowGain * ( 0.4 + 0.6 * this.flash );
		this.glow.scale.setScalar( 2.6 * ss );
		this.glow.visible = kg > 0;

		// 热核：growTime 内从 r0 涨到 r0 + grow（outExpo），之后慢涨；年龄推进温度下降，erodeStart 之后被噪声啃掉
		const BL = IMPACT_BLAST;
		const life = L.blast.hold + L.blast.release;
		const a = clamp01( t / life );
		const bm = this.blast.material.userData;
		this.blast.scale.setScalar( ( BL.r0 + BL.grow * EASE.outExpo( clamp01( t / BL.growTime ) ) + BL.drift * a ) * ss );
		bm.uTime.value += h;
		bm.uAge.value = a;
		bm.uErode.value = EASE.smooth( clamp01( ( t - BL.erodeStart ) / ( life - BL.erodeStart ) ) );
		bm.uIntensity.value = ( t < life ? IMPACT_BLAST.gain : 0 ) * ( 0.35 + 0.65 * this.flash );
		this.blast.visible = t < life;

		// 放射火花线：sparks 层的时钟（顿帧期间停住）
		this.ts += dt.sparks;
		this._streaks( ss );

		// 次级小爆：这一步要放的那次，先把发射器挪过去、缩小（爆点表在本步稍后的模拟里放）
		const SEC = IMPACT_SECONDARY;
		while ( this.secIdx < SEC.table.length && SEC.table[ this.secIdx ][ 0 ] <= t + 1e-9 ) {

			this.billows.ps.emitter.position.copy( this.secondary[ this.secIdx ] );
			this.billows.ps.emitter.scale.setScalar( S * SEC.size );
			this.secIdx ++;

		}

		// 尘环：比火团晚一拍；放完之后把发射器缩小，留给碎块落地扑尘
		if ( this.smokePending && t >= L.smokeDelay ) {

			this.smokePending = false;
			this.fire( this.smoke, sp * ( IMPACT_DUST.tierGain[ this.director.tier ] ?? 1 ) );

		} else if ( ! this.smokePending && t >= L.smokeDelay + 0.05 ) {

			this.smoke.ps.emitter.scale.setScalar( S * IMPACT_DUST.puffSize );
			// 落地扑尘：受光压一档，不带火光（火已经在灭了）
			this.smoke.ps.startColor.color.x = Math.pow( this.dustLum * IMPACT_DUST.puffLit, 1 / 2.2 );
			this.smoke.ps.startColor.color.y = 0;

		}

		// 地面环：逐道晚 stagger；面片大小跟着最外面那一道走（各道的半径按比例写进 uniform）
		if ( this.nearGround ) {

			const R = IMPACT_RINGS, u = this.ring.material.userData;
			let rmax = R.r0 * ss, live = false;
			for ( let i = 0; i < R.count; i ++ ) {

				const k = ( t - R.delay - R.stagger * i ) / ( R.life + R.lifeStep * i ), kc = clamp01( k );
				const used = i < this.ringCount, on = used && k >= 0 && k < 1;
				this.ringR[ i ] = ( R.r0 + ( R.r1 + R.r1Step * i - R.r0 ) * EASE.outExpo( kc ) ) * ss;
				if ( on ) rmax = Math.max( rmax, this.ringR[ i ] );
				if ( used && k < 1 ) live = true;
				u.i[ i ].value = on ? ( R.hdr - R.hdrStep * i ) * Math.pow( 1 - kc, R.fade ) * Math.min( 1, k / 0.04 ) : 0;
				u.e[ i ].value = R.erode[ 0 ] + ( R.erode[ 1 ] - R.erode[ 0 ] ) * kc;
				u.w[ i ].value = R.width[ 0 ] + ( R.width[ 1 ] - R.width[ 0 ] ) * EASE.outQuad( kc );
				u.h[ i ].value = kc;

			}

			const half = rmax * R.pad;
			for ( let i = 0; i < R.count; i ++ ) u.r[ i ].value = this.ringR[ i ] / half;
			this.ring.scale.setScalar( 2 * half );
			this.ring.visible = live;

		}

		// 扭曲波
		const WV = IMPACT_WAVE;
		const kv = t / WV.life;
		if ( kv < 1 ) {

			this.wave.uniforms.progress.value = 0.9 * ( WV.size0 + ( WV.size1 - WV.size0 ) * EASE.outExpo( kv ) ) / WV.size1;
			this.wave.uniforms.amp.value = WV.amp * Math.pow( 1 - kv, 1.5 );

		} else this.showDistortion( this.waveMesh, false );

		return t < 0.6 || this.smokePending || this.liveParticles() > 0;

	}

	/** 放射火花线：每条沿自己的方向刺出去、急停、缩短变细；方片的侧边取「方向 × 视线」，始终正对相机。ss = √力量 × 尺度。 */
	_streaks( ss ) {

		const K = IMPACT_STREAKS, g = this.streaks.geometry;
		const pa = g.attributes.position, sa = g.attributes.streak, a = pa.array, b = sa.array;
		// 相机在网格局部系里的位置（实例根节点只平移）
		const ce = this.director.camera.matrixWorld.elements, gp = this.group.position, mp = this.streaks.position;
		const cx = ce[ 12 ] - gp.x - mp.x, cy = ce[ 13 ] - gp.y - mp.y, cz = ce[ 14 ] - gp.z - mp.z;
		let any = false;
		for ( let i = 0; i < this.streakCount; i ++ ) {

			const sd = this.streakData[ i ], o = i * 12, o2 = i * 8, d = sd.dir;
			const x = this.ts + K.hold * sd.life - sd.delay, k = x / sd.life;
			if ( x <= 0 || k >= 1 ) {

				a.fill( 0, o, o + 12 );
				b.fill( 0, o2, o2 + 8 );
				continue;

			}

			any = true;
			const r0 = K.r0 * ss, len = sd.len * ss;
			const tip = r0 + 0.35 * len + ( sd.reach * ss - r0 - 0.35 * len ) * EASE.outCubic( k );
			const L = len * ( 0.35 + 0.65 * EASE.outCubic( Math.min( 1, k / 0.3 ) ) ) * ( 1 - 0.6 * EASE.smooth( clamp01( ( k - 0.5 ) / 0.5 ) ) );
			const tail = Math.max( r0 * 0.5, tip - L ), mid = ( tip + tail ) * 0.5;
			const w = 0.5 * sd.width * ss * ( 1 - 0.45 * k );
			const vx = cx - d.x * mid, vy = cy - d.y * mid, vz = cz - d.z * mid;
			let sx = d.y * vz - d.z * vy, sy = d.z * vx - d.x * vz, sz = d.x * vy - d.y * vx;
			// 透视缩短：方向越对着相机，屏幕上越短 —— 宽度跟着收、亮度压掉（不然是一颗颗又短又胖的浅色团，第 7 版途中看到的）
			const sn = Math.hypot( sx, sy, sz ), sin = sn / ( Math.hypot( vx, vy, vz ) || 1 );
			const sl = w * Math.max( K.minSin, sin ) / ( sn || 1 );
			sx *= sl; sy *= sl; sz *= sl;
			const tx = d.x * tail, ty = d.y * tail, tz = d.z * tail, hx = d.x * tip, hy = d.y * tip, hz = d.z * tip;
			a[ o ] = tx - sx; a[ o + 1 ] = ty - sy; a[ o + 2 ] = tz - sz;
			a[ o + 3 ] = tx + sx; a[ o + 4 ] = ty + sy; a[ o + 5 ] = tz + sz;
			a[ o + 6 ] = hx + sx; a[ o + 7 ] = hy + sy; a[ o + 8 ] = hz + sz;
			a[ o + 9 ] = hx - sx; a[ o + 10 ] = hy - sy; a[ o + 11 ] = hz - sz;
			const gain = Math.min( 1, k / 0.08 ) * Math.pow( 1 - k, 1.2 ) * EASE.smooth( clamp01( ( sin - K.minSin ) / 0.35 ) ), heat = 1 - 0.55 * k;
			for ( let j = 0; j < 8; j += 2 ) {

				b[ o2 + j ] = gain;
				b[ o2 + j + 1 ] = heat;

			}

		}

		pa.needsUpdate = true;
		sa.needsUpdate = true;
		this.streaks.visible = any;

	}

}

// ---------------------------------------------------------------------------
// 余烬（环境层，只在 med / high 出现：tierMask）：湍流让火星飘忽上升，而不是直线
// ---------------------------------------------------------------------------

export class EmbersInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.rise = this.addSystem( rateSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.3 } ), { emissive: 0.7 } ),
			life: [ 0.9, 1.6 ], speed: [ 0.3, 1.2 ], startSize: [ 0.028, 0.05 ], radius: 0.5,
			color: gradient( [ [ 0, 1.0, 0.7, 0.3, 0 ], [ 0.12, 1.0, 0.62, 0.22, 1 ], [ 0.7, 0.9, 0.3, 0.06, 0.8 ], [ 1, 0.6, 0.12, 0.03, 0 ] ] ),
			force: [ 0, 1, 0, 0.6 ], turbulence: { scale: 0.6, strength: 3.0, timeScale: 0.9, seed: 31 }, renderOrder: 3
		} ), { layer: 'ambient', baseRate: 40 } );

	}

	start( p ) {

		this.t = 0;
		this.rise.ps.emitter.position.copy( p.position );
		this.rise.phase = Math.sqrt( p.power ?? 1 );

	}

	update( dt ) {

		this.t += dt.ambient;
		if ( this.t > 0.7 ) this.rise.phase = 0;
		return this.t < 0.7 || this.liveParticles() > 0;

	}

}

/**
 * 冲击叠层：priority 3（命中，满额也不被拒）。flashes 声明局部闪光时刻（相对开始，秒）。
 * 粒子上限 140：力量 1 时 74 颗（见文件头的合计），留出力量 1.5 的余量（火球团颗数还要乘 med / low 档的补偿）。
 */
export function impactDef( { id = 'impact', maxPool = 4, preload = 2, scorch = 'scorch', embers = 'embers' } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		children: { scorch, embers }, // 子特效声明：预热时检查都注册了（E6）
		layerList: IMPACT_LAYER_LIST,
		budget: { maxParticles: 140 },
		timeline: { first: 0, last: 0.34, end: 2.0 },
		flashes: [ 0 ],
		layers: IMPACT_LAYERS,
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new ImpactInstance( director, def )
	};

}

export function embersDef( { id = 'embers', maxPool = 4, preload = 2 } = {} ) {

	return {
		id, priority: PRIORITY.ambient, maxPool, preload,
		tierMask: [ 'med', 'high' ],
		budget: { maxParticles: 80 },
		timeline: { first: 0, last: 0, end: 2.2 },
		layerList: [ { id: 'rise', role: 'sparks', start: 0, life: 1.6, blend: 'additive', hdr: 1 } ],
		layerLint: { fragment: true }, // 只作为冲击的子特效出现
		flashes: [],
		factory: ( director, def ) => new EmbersInstance( director, def )
	};

}
