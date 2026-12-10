// C02 —— 投射物三段：蓄力 → 飞行 → 命中（交给 C01 冲击叠层）
// 结构出自 rollshade src/runtime/ctx.ts:577-596（charge / impact）与 ultra-elements PLAN.md §3 Fire（MIT），自写，不依赖它们。
// 层的取值按 G6 美术标尺 §3.2 N2（投射物）与 §8.1 D1 行。默认：蓄力 0.7 s、平均 18 m/s（G2 §1.2 ultra Fireball）。
//
// 蓄力（0 – chargeTime）：
//   弹体      火焰本体（预乘：流动的火焰纹理、被撕开的迎风缘、破碎的暗红边）+ 偏前的白热小芯（泪滴形、轮廓被噪声啃碎）+ 光晕，
//             先胀后收（N2：×(1 + swell·sin πk²)，出手前收回原大）
//   收拢轨迹  拉伸面片沿旋入的轨迹飞向掌心（SpiralIn：向心 + 切向，越近越快），不是一团散点
//   预兆形状  两道往掌心收的火环（公告板）：宽窄、半径都被绕着转的噪声推得不匀，断成几段；第二道更亮，出手那一刻正好收到弹体上
//   火舌      蓄力时朝上舔（和飞行是同一个网格，出手后甩到身后）
// 出手：小星芒 ≤ 80 ms（N2；和预兆环是同一个公告板，两者不同时出现）。
// 飞行：
//   位置      0.12·outCubic(u / 0.18) + 0.88·inCubic(u)（N2：先一冲，再越飞越快）；命中时刻仍是 chargeTime + 距离 / speed
//   火舌      旋转面（泪滴）网格：噪声沿尾向后滚，圆周 3 个瓣把尾部啃成 3 条后弯的火舌，热 → 冷色标；尾长随速度
//   光团尾    12 个递减光团（N2：尺寸 0.42 − 0.025s、α 0.95 − 0.065s；low 档 6 个），和光晕画在一个网格里，CPU 公告板
//   烟丝      按距离发射的拉伸面片（C12 smokeWispSystem，0.26–0.55 s）：被尾流带着往前拉成细条、相互搭接，再被湍流吹散 ——
//             不是等距排开的一串圆团
//   掉落火星  持续发射，真阻尼 + 重力往下掉
//   光源      跟随弹体
// 命中：派发 hit 事件（建议 trauma 0.5、顿帧 50 ms，ultra Fireball），并 spawn 冲击预设（默认 'impact'）。
import {
	Mesh, SphereGeometry, BufferGeometry, BufferAttribute, Sprite, MeshBasicNodeMaterial, SpriteNodeMaterial, AdditiveBlending,
	CustomBlending, OneFactor, OneMinusSrcAlphaFactor, Vector3, Quaternion
} from 'three/webgpu';
import { uniform, vec2, vec3, uv, positionLocal, float, color, texture, attribute, smoothstep, mix, cos, sin, abs, step } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { radialTexture, starTexture } from '../textures.js';
import { EASE } from '../envelope.js';
import { colorRamp, fbm01, erode, erodeEdge, facing, holdHue } from '../fx-nodes.js';
import { PALETTE } from '../palette.js';
import { additiveMaterial, gradient, curveKeys, rateSystem, RenderMode, SphereEmitter } from './K01-quarks.js';
import { smokeWispSystem } from './C12-fire-smoke.js';

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const FIRE = PALETTE.fire;
const UP = new Vector3( 0, 1, 0 );
const AXIS_Z = new Vector3( 0, 0, 1 );

/** 火球温度色标（热度 0 冷 → 1 热）：fire 七槽 accent → deep → main → hi → core。 */
export const FIRE_CORE_RAMP = Object.freeze( [ [ 0, FIRE.accent ], [ 0.3, FIRE.deep ], [ 0.55, FIRE.main ], [ 0.8, FIRE.hi ], [ 1, FIRE.core ] ] );

/** 核心亮度倍率（暂定）：P2b 是 1.9，叠上火舌、光团、光晕和 bloom 之后头部是一团白，收到 1.2。 */
export const PROJECTILE_CORE_GAIN = 1.2;

/** 弹体半径（米，× √power × scale）：火焰本体按它的 PROJECTILE_BODY.size 倍、火舌按 1.35 倍。沿用 P2b 的 0.28（暂定）。 */
export const PROJECTILE_RADIUS = 0.28;
/**
 * 白热芯相对弹体半径的大小与往前偏多少（暂定）。G6 N2 的「白热球 0.22」对应 0.8；第 6 版评审：近景头部是一大块平涂的亮橙白，
 * 亮芯要缩小 —— 收到 0.6（0.17 m），并往头部偏 lead × 半径：热点在前、火往后烧，不是同心的圆团。
 * 第 7 版评审：白芯偏正圆 —— 改成泪滴：沿运动方向拉长（long 倍）、横向收一点（wide），轮廓被向后滚的噪声啃碎（ragged，
 * fireCoreMaterial），每帧的形状都不一样。
 */
export const PROJECTILE_CORE_SIZE = 0.6;
export const PROJECTILE_CORE_LEAD = 0.22;
export const PROJECTILE_CORE_SHAPE = Object.freeze( { long: 1.4, wide: 0.86, ragged: 1 } );

/**
 * 火焰本体（第 6 版评审：本体内部没有火焰纹理，边缘没有由亮到暗的过渡，近景像圆团）。都是暂定：
 *   size / long   相对弹体半径的大小、沿运动方向再拉长的倍数；bulge 顶点被推出去的幅度（轮廓不是正圆），taper 尾部收细多少
 *   detail        噪声频率；stretch 噪声沿运动方向的拉伸（< 1 = 拉长成一缕一缕）；flow 向尾部滚动的速度
 *   lick          轮廓被低频噪声啃进去多深（[头, 再加到尾]，占屏幕上半径的比例）：尾部啃成几条火舌
 *   tear          迎风缘（第 7 版评审：头部是一道光滑的圆弧）：再叠一层更碎（tearFreq）、滚得更快的噪声，把轮廓再啃进去 0–tear ——
 *                 头部被撕成几片往后翻的火，缺口随时间往尾部跑；head 是头部顶点的碎浪幅度（横向和前后都推）
 *   occl          预乘遮挡：盖住后面的火舌头、光团和光晕，内部纹理才留得住（原来几层加法叠成一片亮橙白）；冷的边缘降到 occlEdge
 *   hdr           最热处的亮度倍率
 * 啃得深了，看得见的火体比网格小一圈（头部平均到网格半径的七成）：size 1.5 → 1.8 补回来。
 * 色标 accent（暗红）→ deep → main → hi：最热只到 hi，白热留给小芯。冷的边缘遮挡很低（occlEdge）：是一圈透着光的暗红火边，
 * 不是一道黑描边（试过 0.4–0.5：暗场里像一个带黑边的橙球）。
 */
export const PROJECTILE_BODY = Object.freeze( { size: 1.8, long: 1.3, bulge: 0.3, taper: 0.5, detail: 2.2, stretch: 0.4, flow: 2.8, lick: [ 0.3, 0.42 ],
	tear: 0.3, tearFreq: 6.0, head: 0.2, occl: 0.84, occlEdge: 0.14, hdr: 1.8 } );
export const FIRE_BODY_RAMP = Object.freeze( [ [ 0, FIRE.accent ], [ 0.3, FIRE.deep ], [ 0.58, FIRE.main ], [ 1, FIRE.hi ] ] );

/**
 * 蓄力（G6 N2 / §8.1 D1）：
 *   swell         弹体先胀后收的幅度（N2 给 0.55；按 0.28 m 的弹体收到 0.35，绝对尺寸和 N2 相当，暂定）
 *   gather        收拢轨迹：出生半径 r（米）、向心速度 pull、切向速度 swirl（m/s）、到 kill 米以内消失、出手前 stopBefore 秒停发；
 *                 rate 是 rollshade charge 的 90 × (0.4 + k) 颗/s，其余暂定
 *   rings         预兆环：两道，各占蓄力时长的 span，第 j 道从 start + gap·j 开始；半径 r0 → r1（米）。第 7 版评审（太细，像界面上的圈）：
 *                 width 环带的半宽（占公告板半边长的比例，再按噪声乘 0.35–2.4 倍）、wobble 半径被噪声推进推出的比例（±）、
 *                 breakAt 噪声低于它的弧段断开、swirl 噪声绕着转的角速度（rad/s，两道反向）。这四项暂定
 */
export const PROJECTILE_CHARGE = Object.freeze( {
	swell: 0.35,
	gather: { rate: 90, r: 1.15, pull: 1.75, swirl: 2.2, kill: 0.12, life: [ 0.36, 0.5 ], width: [ 0.022, 0.04 ], stretch: 0.045, stopBefore: 0.1 },
	rings: { count: 2, start: 0.06, gap: 0.42, span: 0.52, r0: 1.2, r1: 0.26, size: 2.6, width: 0.055, wobble: 0.1, breakAt: 0.16, swirl: 2.4 }
} );

/**
 * 飞行（G6 N2）：
 *   lunge / lungeEnd  位置 = lunge·outCubic(u / lungeEnd) + (1 − lunge)·inCubic(u)
 *   muzzle            出膛小星芒的时长（≤ 80 ms）与尺寸（米）
 *   peakFrames        命中前这几帧最大最亮（N2：1–2 帧），peakScale / peakGain 是放大与提亮的倍数（暂定：只放大不提亮 ——
 *                     这两帧速度最高、火舌最长，再提亮整个弹体就是一团白，ART-D1 第 3 版看到的）
 */
export const PROJECTILE_FLIGHT = Object.freeze( { lunge: 0.12, lungeEnd: 0.18, muzzle: 0.08, muzzleSize: 0.95, peakFrames: 2, peakScale: 1.1, peakGain: 1.0 } );

/**
 * 火舌（§8.1 D1「火球后面的火舌」，N2「后弯火舌 3 条」）：lobes 条；尾长 = clamp(速度 × perSpeed, lenMin, lenMax) 米；
 * width 是相对弹体半径的粗细；chargeLen 是蓄力时朝上舔的长度；fullSpeed 以上尾巴完全甩到身后。hdr 是色标顶端的倍率；
 * headHeat 是火舌最前端的热度（< 1：火舌从黄橙起步，白热只留给核心 —— 第 2 版火舌头部也是白的，整个弹体糊成一团白）。都是暂定（看图定）。
 */
export const PROJECTILE_TONGUES = Object.freeze( { lobes: 3, perSpeed: 0.075, lenMin: 0.85, lenMax: 2.3, width: 1.35, chargeLen: 0.6, fullSpeed: 6, flow: 3.4, sway: 0.42, hdr: 1.5, headHeat: 0.52 } );

/**
 * 光团尾（G6 N2）：12 个，第 s 个直径 0.42 − 0.025s 米、α 0.95 − 0.065s。尾长 = clamp(速度 × perSpeed, lenMin, lenMax)（暂定）；
 * hdr：最靠前的光团的亮度倍率；lead：第一个光团离弹体中心几个间距（不叠在弹体上，免得头部过曝）。暂定。
 * lowCount：low 档只画最前面这几个。光晕（物体级发光）是同一个网格里的第 0 个方片 —— 少一次绘制。
 */
export const PROJECTILE_ORBS = Object.freeze( { count: 12, size0: 0.42, sizeStep: 0.025, alpha0: 0.95, alphaStep: 0.065, perSpeed: 0.06, lenMin: 0.45, lenMax: 1.9, hdr: 0.55, lead: 1.8, lowCount: 6 } );

/**
 * 拖尾烟丝（C12 smokeWispSystem；G6 N2 的「火转烟颗粒 0.16–0.36 s」，烟段留长到 0.55 s）：每 spacing 米一条（按距离发射）。
 * 第 7 版评审：弹道上残留一串等距的淡色圆珠 —— 圆团改成沿速度拉长的细条：
 *   width         宽度范围（米，最大 / 最小 ≥ 3）；长 = 宽 × (速度 × stretch + minLen)
 *   wake / wakeMax 初速 = 弹速 × wake[0..1]（m/s，封顶 wakeMax）：被尾流带着往前冲一小段，damp 把它刹住。飞得越快拉得越长；
 *                 各条冲出去的距离不一样（0.1–1.3 m），等距出生的痕迹被打乱。按弹速的比例而不是定值：弹体慢的那一段烟丝不会跑到弹体前面去
 *   cone          圆锥发射的半角（弧度）：带一点横向速度，烟丝不在一条线上
 * 掉落火星：N2 写 8 颗；这里持续 36 颗/s、往四周甩开再往下掉（在场 15–20 颗，暂定）—— 多了、慢了就在弹道上排成一条虚线。
 */
export const PROJECTILE_TRAIL = Object.freeze( { spacing: 0.13, life: [ 0.26, 0.55 ], width: [ 0.06, 0.2 ], wake: [ 0.03, 0.2 ], wakeMax: 7, cone: 0.3, damp: 5.5,
	stretch: 0.8, minLen: 4.2, radius: 0.2, embersRate: 36, embersLife: [ 0.3, 0.7 ], embersSpeed: [ 1.0, 3.6 ], embersGravity: 6.5, embersDamp: 2.0 } );

/**
 * 火球核心材质（TSL）：温度 = 朝向相机程度 + 滚动分形噪声，按 FIRE_CORE_RAMP 上色；加法混合；
 * 过保色相压缩（白热但不洗成死白）；强度 > 1 的高温区进选择性 bloom（MRT emissive）。
 * ragged > 0（投射物用；网格的局部 +Z 要对着头）：不是正圆的白芯 —— 噪声向尾部滚，轮廓按屏幕上的半径被它啃进去、越靠尾啃得越深，
 * 顶点也被推出凹凸、尾部收细：一颗前头钝、往后拖着两三缕的白热泪滴。ragged = 0 是原来的圆球（别的配方当普通发光球用）。
 */
export function fireCoreMaterial( { ramp = FIRE_CORE_RAMP, ragged = 0 } = {} ) {

	const uTime = uniform( 0 );
	const uIntensity = uniform( 1 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const p = positionLocal;
	const f = facing();
	if ( ragged > 0 ) {

		const back = float( 1 ).sub( smoothstep( - 1.0, 0.4, p.z ) ); // 0 头 → 1 尾
		const nf = fbm01( vec3( p.x.mul( 2.2 ), p.y.mul( 2.2 ), p.z.add( uTime.mul( 3.4 ) ) ), 3 );
		const rho = float( 1 ).sub( f.mul( f ) ).max( 0 ).sqrt(); // 屏幕上离轮廓多远：0 正对相机 → 1 轮廓
		const edge = float( 1 ).sub( nf.mul( back.mul( 0.5 ).add( 0.4 ) ).mul( ragged ) );
		const cover = float( 1 ).sub( smoothstep( edge.sub( 0.34 ), edge, rho ) );
		const heat = cover.mul( 0.66 ).add( nf.mul( 0.5 ) ).sub( back.mul( 0.15 ) ).clamp( 0, 1 );
		m.colorNode = holdHue( colorRamp( heat, ramp ).mul( heat.mul( 1.2 ).add( 0.3 ) ).mul( uIntensity ) );
		m.opacityNode = cover;
		const lump = sin( p.x.mul( 3.1 ).add( p.z.mul( 2.3 ) ).add( uTime.mul( 7.3 ) ) ).add( sin( p.y.mul( 3.7 ).sub( p.z.mul( 1.9 ) ).sub( uTime.mul( 5.9 ) ) ) ).mul( 0.5 );
		const radial = lump.mul( 0.28 * ragged ).add( 1 ).mul( float( 1 ).sub( back.mul( 0.45 ) ) );
		m.positionNode = vec3( p.x.mul( radial ), p.y.mul( radial ), p.z );

	} else {

		const n = fbm01( p.mul( 2.6 ).add( vec3( 0, uTime.mul( - 2.4 ), uTime.mul( 0.8 ) ) ), 3 );
		const heat = f.pow( 1.3 ).mul( 0.72 ).add( n.mul( 0.42 ) ).clamp( 0, 1 );
		m.colorNode = holdHue( colorRamp( heat, ramp ).mul( heat.mul( 1.2 ).add( 0.3 ) ).mul( uIntensity ) );
		m.opacityNode = f.pow( 0.6 ).clamp( 0, 1 );

	}

	m.userData.uTime = uTime;
	m.userData.uIntensity = uIntensity;
	return m;

}

/**
 * 火焰本体（预乘）：比弹体大一圈、沿运动方向拉长的球（局部 +Z = 头）。
 *   纹理   两层分形噪声，沿运动方向拉长、向尾部滚 —— 一缕一缕往后烧的火，不是平涂
 *   热度   正对相机的中心 + 头部更热，噪声把它撕开；按 FIRE_BODY_RAMP 上色：亮橙的芯 → 橙红 → 暗红的边
 *   轮廓   越靠边、越靠尾越容易被噪声啃掉（破碎的边）；头部另有一层更碎的噪声把迎风缘撕开；顶点被几道正弦推出凹凸，尾部收细
 */
export function flameBodyMaterial() {

	const B = PROJECTILE_BODY;
	const uTime = uniform( 0 );
	const uIntensity = uniform( 1 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
	m.blending = CustomBlending;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	const p = positionLocal;
	const f = facing();
	const back = float( 1 ).sub( smoothstep( - 1.0, 0.3, p.z ) ); // 0 头 → 1 尾
	const q = vec3( p.x.mul( B.detail ), p.y.mul( B.detail ), p.z.mul( B.detail * B.stretch ).add( uTime.mul( B.flow ) ) );
	const n1 = fbm01( q, 4 );
	const n2 = fbm01( q.mul( 2.4 ).add( vec3( 3.1, 7.7, uTime.mul( B.flow * 0.9 ) ) ), 2 );
	const n = n1.mul( 0.68 ).add( n2.mul( 0.32 ) );
	// 热度：噪声的一缕一缕为主，头部更热，正对相机的中心略热（太依赖朝向就是一个打了光的球）
	const heat = n.sub( 0.5 ).mul( 1.0 ).add( f.pow( 0.8 ).mul( 0.42 ) ).add( p.z.mul( 0.2 ) ).add( 0.3 ).sub( back.mul( 0.12 ) ).clamp( 0, 1 );
	// 轮廓：低频噪声决定啃进去多深，越靠尾啃得越深 → 尾部分成几条火舌，头部的边只是不齐
	const nl = fbm01( vec3( p.x.mul( 1.3 ), p.y.mul( 1.3 ), p.z.mul( 0.6 ).add( uTime.mul( B.flow * 0.6 ) ) ), 2 );
	// 按屏幕上离轮廓多远来啃（rho：0 正对相机 → 1 轮廓；朝向值在轮廓附近掉得太快，直接用它啃只啃得动最外面一圈）
	const rho = float( 1 ).sub( f.mul( f ) ).max( 0 ).sqrt();
	// 迎风缘：更碎、滚得更快的一层（对比拉开到 0..1），头尾都啃 —— 头部不再是一道光滑的圆弧，缺口随时间往尾部跑
	const nt = smoothstep( 0.28, 0.72, fbm01( vec3( p.x.mul( B.tearFreq ), p.y.mul( B.tearFreq ), p.z.mul( B.tearFreq * 0.45 ).add( uTime.mul( B.flow * 1.3 ) ) ), 3 ) );
	const edge = float( 1 ).sub( nl.mul( back.mul( B.lick[ 1 ] ).add( B.lick[ 0 ] ) ) ).sub( nt.mul( B.tear ) );
	const cover = float( 1 ).sub( smoothstep( edge.sub( 0.11 ), edge, rho.add( n.sub( 0.5 ).mul( 0.12 ) ) ) );
	const glow = holdHue( colorRamp( heat, FIRE_BODY_RAMP ).mul( heat.mul( B.hdr - 0.35 ).add( 0.35 ) ) ).mul( uIntensity );
	m.colorNode = glow.mul( cover );
	m.opacityNode = cover.mul( mix( float( B.occlEdge ), float( B.occl ), smoothstep( 0.15, 0.55, heat ) ) );
	// 顶点：几道慢的正弦把球面推出凹凸（轮廓不是正圆），尾部收细
	const lump = sin( p.x.mul( 2.3 ).add( p.z.mul( 1.7 ) ).add( uTime.mul( 6.1 ) ) ).add( sin( p.y.mul( 2.9 ).sub( p.z.mul( 2.2 ) ).sub( uTime.mul( 4.7 ) ) ) ).mul( 0.5 );
	// 头部的碎浪：横向和前后都推（front：0 身 → 1 头），迎风的那一面不是一个半球
	const front = smoothstep( - 0.1, 0.85, p.z );
	const chop = sin( p.x.mul( 6.2 ).add( uTime.mul( 8.3 ) ) ).mul( sin( p.y.mul( 6.8 ).sub( uTime.mul( 6.7 ) ) ) );
	const nose = sin( p.x.mul( 3.3 ).sub( p.y.mul( 2.7 ) ).add( uTime.mul( 5.3 ) ) ).mul( front ).mul( B.head ).add( 1 );
	const radial = float( 1 ).add( lump.mul( B.bulge ).mul( back.mul( 0.55 ).add( 0.45 ) ) ).add( chop.mul( front ).mul( B.head ) ).mul( float( 1 ).sub( back.mul( B.taper ) ) );
	m.positionNode = vec3( p.x.mul( radial ), p.y.mul( radial ), p.z.mul( nose ) );
	m.userData.uTime = uTime;
	m.userData.uIntensity = uIntensity;
	return m;

}

/** 公告板光晕（物体级发光：low 档没有 bloom 时靠它撑辉光）。投射物自己的光晕并进了光团尾的网格（orbMaterial），这个留给别的配方单独用。 */
export function haloMaterial( tint = FIRE.main ) {

	const uIntensity = uniform( 0.5 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const d = uv().sub( 0.5 ).length().mul( 2 );
	const fall = float( 1 ).sub( d ).clamp( 0, 1 ).pow( 2.2 );
	m.colorNode = color( tint ).mul( fall ).mul( uIntensity );
	m.opacityNode = fall;
	m.userData.uIntensity = uIntensity;
	return m;

}

/**
 * 火舌的几何：绕 −Z 的旋转面（泪滴）。局部坐标：横向 1 = 最粗处半径，纵向 z 从 +0.12（弹体前面一点）到 −1（尾尖）。
 * uv.x 绕一圈、uv.y 从头 0 到尾 1。配方把它缩放成（粗细, 粗细, 尾长）并把 +Z 转到尾巴的反方向。
 */
function tongueGeometry( rings = 22, sides = 24 ) {

	const pos = [], nor = [], uvs = [], idx = [];
	for ( let j = 0; j <= rings; j ++ ) {

		const v = j / rings;
		// 头部略收（包住弹体），v ≈ 0.12 最粗，往后收成尖
		const r = Math.pow( 1 - v, 0.8 ) * ( 0.78 + 0.22 * Math.sin( Math.PI * Math.min( 1, v / 0.24 ) ) );
		for ( let i = 0; i <= sides; i ++ ) {

			const a = i / sides * Math.PI * 2;
			pos.push( Math.cos( a ) * r, Math.sin( a ) * r, 0.12 - 1.12 * v );
			nor.push( Math.cos( a ), Math.sin( a ), 0 ); // 近似径向法线：只用来按朝向淡化轮廓
			uvs.push( i / sides, v );

		}

	}

	for ( let j = 0; j < rings; j ++ ) for ( let i = 0; i < sides; i ++ ) {

		const a = j * ( sides + 1 ) + i, b = a + sides + 1;
		idx.push( a, b, a + 1, a + 1, b, b + 1 );

	}

	const g = new BufferGeometry();
	g.setAttribute( 'position', new BufferAttribute( new Float32Array( pos ), 3 ) );
	g.setAttribute( 'normal', new BufferAttribute( new Float32Array( nor ), 3 ) );
	g.setAttribute( 'uv', new BufferAttribute( new Float32Array( uvs ), 2 ) );
	g.setIndex( idx );
	return g;

}

/**
 * 火舌材质：两层噪声沿尾向后滚；圆周 lobes 个瓣（随 v 扭、随时间慢转），瓣之间提前被噪声啃掉 → 尾部分成几条火舌；
 * 热度 = 离头的远近 + 噪声：头部白黄、往后橙、红。顶点沿尾摆动（越靠尾摆得越大）。加法混合。
 */
function tongueMaterial() {

	const T = PROJECTILE_TONGUES;
	const uTime = uniform( 0 );
	const uIntensity = uniform( 0 );
	const uErode = uniform( 0 ); // 整体提前侵蚀（蓄力初期火舌短、稀）
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const q = uv();
	const v = q.y;
	const ang = q.x.mul( Math.PI * 2 );
	const cx = cos( ang ), sy = sin( ang );
	const n1 = fbm01( vec3( cx.mul( 1.5 ), sy.mul( 1.5 ), v.mul( 3.0 ).sub( uTime.mul( T.flow ) ) ), 3 );
	const n2 = fbm01( vec3( cx.mul( 3.1 ).add( 5.2 ), sy.mul( 3.1 ), v.mul( 6.5 ).sub( uTime.mul( T.flow * 1.7 ) ) ), 2 );
	const n = n1.mul( 0.65 ).add( n2.mul( 0.35 ) );
	const lobe = cos( ang.mul( T.lobes ).add( v.mul( 2.6 ) ).add( uTime.mul( 2.3 ) ) ).mul( 0.5 ).add( 0.5 );
	const prog = v.pow( 0.7 ).mul( 1.12 ).sub( lobe.mul( 0.36 ) ).add( uErode ).clamp( 0, 1 );
	const mask = erode( n, prog, 0.09 );
	const edge = erodeEdge( n, prog, 0.1, 0.05 );
	const heat = float( T.headHeat ).sub( v.mul( 1.0 ) ).add( n.sub( 0.5 ).mul( 0.5 ) ).add( lobe.mul( 0.1 ) ).clamp( 0, 1 );
	const body = holdHue( colorRamp( heat, FIRE_CORE_RAMP ).mul( heat.mul( T.hdr - 0.55 ).add( 0.55 ) ) );
	m.colorNode = body.add( color( FIRE.main ).mul( edge.mul( 0.7 ) ) ).mul( uIntensity );
	m.opacityNode = mask.mul( facing().pow( 0.75 ) ).mul( smoothstep( 0.0, 0.07, v ) );
	const sway = vec3( sin( uTime.mul( 17.0 ).add( v.mul( 7.0 ) ) ), cos( uTime.mul( 13.0 ).add( v.mul( 5.5 ) ) ), 0 ).mul( v.mul( v ) ).mul( T.sway );
	m.positionNode = positionLocal.add( sway );
	Object.assign( m.userData, { uTime, uIntensity, uErode } );
	return m;

}

/**
 * 光晕 + 光团尾的几何：1 + count 个方片（每片 4 个顶点），位置每步由配方写（朝相机）。
 * orb 属性：第 0 片（光晕）= −1，光团 = s / (count − 1)（0 最靠前）。
 */
function orbGeometry( count ) {

	const g = new BufferGeometry(), total = count + 1;
	const pos = new Float32Array( total * 12 ), uvs = new Float32Array( total * 8 ), orb = new Float32Array( total * 4 ), idx = [];
	for ( let q = 0; q < total; q ++ ) {

		uvs.set( [ 0, 0, 1, 0, 1, 1, 0, 1 ], q * 8 );
		orb.fill( q === 0 ? - 1 : ( q - 1 ) / Math.max( 1, count - 1 ), q * 4, q * 4 + 4 );
		const a = q * 4;
		idx.push( a, a + 1, a + 2, a, a + 2, a + 3 );

	}

	g.setAttribute( 'position', new BufferAttribute( pos, 3 ) );
	g.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
	g.setAttribute( 'orb', new BufferAttribute( orb, 1 ) );
	g.setIndex( idx );
	return g;

}

/**
 * 光团：软圆点，越靠后越冷（hi → main → deep → accent）、越暗（α 0.95 − 0.065s 写在着色器里）。加法。
 * 光晕（orb < 0 的那一片）：一层 FIRE.main 的软光，亮度走 uHalo（物体级发光，low 档没有 bloom 时加强）。
 */
function orbMaterial() {

	const O = PROJECTILE_ORBS;
	const uIntensity = uniform( 0 );
	const uHalo = uniform( 0 );
	const m = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const raw = attribute( 'orb', 'float' );
	const halo = float( 1 ).sub( step( - 0.5, raw ) ); // 1 = 光晕那一片
	const s = raw.max( 0 ); // 0 = 最靠前，1 = 最靠后
	const d = uv().sub( 0.5 ).length().mul( 2 );
	const fall = float( 1 ).sub( d ).clamp( 0, 1 ).pow( mix( float( 2.0 ), float( 2.2 ), halo ) );
	const alpha = float( O.alpha0 ).sub( s.mul( O.alphaStep * ( O.count - 1 ) ) );
	const tint = colorRamp( s, [ [ 0, FIRE.hi ], [ 0.3, FIRE.main ], [ 0.7, FIRE.deep ], [ 1, FIRE.accent ] ] );
	m.colorNode = mix( tint.mul( alpha ).mul( uIntensity ), color( FIRE.main ).mul( uHalo ), halo ).mul( fall );
	m.opacityNode = fall;
	m.userData.uIntensity = uIntensity;
	m.userData.uHalo = uHalo;
	return m;

}

/** 预兆环色标（热度 0 → 1）：环带两侧橙红 → 中线黄白。 */
export const TELEGRAPH_RAMP = Object.freeze( [ [ 0, FIRE.deep ], [ 0.45, FIRE.main ], [ 1, FIRE.hi ] ] );

/**
 * 预兆环 + 出膛星芒：一个公告板、一次绘制（uMode 0 画环、1 画星芒；蓄力时是环，出手后的 80 ms 是星芒，两者不同时出现）。
 * 预兆环（第 7 版评审：太细、太匀，像界面上的圈）是两道往掌心收的火环，不是两条等宽的线：
 *   方位角噪声（绕着转，两道反向）把环带推得忽宽忽窄（0.35–2.4 倍）、把半径推进推出（± wobble）、噪声低的弧段断开；
 *   环带中线最热（黄白），往两侧退成橙红。半径与亮度由配方每步写。
 */
function telegraphMaterial() {

	const G = PROJECTILE_CHARGE.rings;
	const uTime = uniform( 0 );
	const uR = [ uniform( 2 ), uniform( 2 ) ];
	const uI = [ uniform( 0 ), uniform( 0 ) ];
	const uStar = uniform( 0 );
	const uMode = uniform( 0 );
	const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false, blending: AdditiveBlending } );
	const p = uv().sub( 0.5 ).mul( 2 );
	const d = p.length();
	const dir = p.div( d.max( 1e-4 ) );
	let rgb = vec3( 0, 0, 0 ), cover = float( 0 );
	for ( let j = 0; j < 2; j ++ ) {

		const rot = uTime.mul( j ? - G.swirl : G.swirl * 0.75 ), c = cos( rot ), s = sin( rot );
		const dr = vec2( dir.x.mul( c ).sub( dir.y.mul( s ) ), dir.x.mul( s ).add( dir.y.mul( c ) ) );
		const k = smoothstep( 0.25, 0.75, fbm01( vec3( dr.mul( 2.1 ), 4.1 + 5.3 * j ), 3 ) ); // 方位角噪声，对比拉开到 0..1
		const rr = uR[ j ].mul( k.sub( 0.5 ).mul( 2 * G.wobble ).add( 1 ) );
		const w = k.mul( 2.05 ).add( 0.35 ).mul( G.width );
		const ring = float( 1 ).sub( smoothstep( 0, 1, abs( d.sub( rr ) ).div( w ) ) );
		const arcs = smoothstep( G.breakAt, G.breakAt + 0.22, k );
		const band = ring.mul( arcs );
		rgb = rgb.add( colorRamp( ring.mul( k.mul( 0.5 ).add( 0.5 ) ), TELEGRAPH_RAMP ).mul( band ).mul( uI[ j ] ) );
		cover = cover.add( band );

	}

	const star = texture( starTexture( { size: 64 } ), uv() );
	m.colorNode = mix( rgb, color( FIRE.core ).mul( star.r ).mul( uStar ), uMode );
	m.opacityNode = mix( cover.clamp( 0, 1 ), star.a, uMode );
	Object.assign( m.userData, { uTime, uR, uI, uStar, uMode } );
	return m;

}

/**
 * quarks 行为：旋入。每步把速度改成「朝 center 的向心分量 + 绕 axis 的切向分量」，向心随寿命加快（越近越快）；
 * 进到 kill 以内就结束寿命。center / axis 由配方每步写（世界坐标）。无随机数（确定性）。
 */
export class SpiralIn {

	constructor( { pull, swirl, kill } ) {

		this.type = 'VfxSpiralIn';
		this.pull = pull;
		this.swirl = swirl;
		this.kill = kill;
		this.s = 1;
		this.center = new Vector3();
		this.axis = new Vector3( 0, 0, 1 );
		this.r = new Vector3();
		this.tan = new Vector3();

	}

	initialize() {}

	frameUpdate() {}

	update( particle ) {

		const r = this.r.subVectors( particle.position, this.center );
		const d = r.length();
		if ( d < this.kill * this.s ) {

			particle.age = particle.life;
			return;

		}

		r.multiplyScalar( 1 / d );
		const k = particle.life > 0 ? particle.age / particle.life : 1;
		const tan = this.tan.crossVectors( this.axis, r );
		const tl = tan.length();
		particle.velocity.copy( r ).multiplyScalar( - this.pull * this.s * ( 0.5 + 2.5 * k * k ) );
		if ( tl > 1e-4 ) particle.velocity.addScaledVector( tan, this.swirl * this.s * ( 0.6 + 0.8 * k ) / tl );

	}

	vfxScale( s ) {

		this.s = s;

	}

	reset() {}

	clone() {

		return new SpiralIn( { pull: this.pull, swirl: this.swirl, kill: this.kill } );

	}

	toJSON() {

		return { type: this.type };

	}

}

export class ProjectileInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.from = new Vector3();
		this.to = new Vector3();
		this.dir = new Vector3();
		this.pos = new Vector3();
		this.prev = new Vector3();
		this.lightPos = new Vector3();
		this.tail = new Vector3(); // 尾巴指向（单位向量）
		this.q = new Quaternion();
		this.right = new Vector3();
		this.upv = new Vector3();
		this.tmp = new Vector3();

		// 分层：白热芯（进 bloom）→ 火焰本体（预乘，盖住身后的加法层）→ 火舌 → 光晕 + 光团尾（一个网格）→ 粒子 → 跟随光源。
		// 网格 5 个（第 7 版是 7 个：光晕并进光团尾、出膛星芒并进预兆环）
		this.core = this.addMesh( new Mesh( new SphereGeometry( 1, 24, 16 ), fireCoreMaterial( { ragged: PROJECTILE_CORE_SHAPE.ragged } ) ), 1.0 );
		this.shell = this.addMesh( new Mesh( new SphereGeometry( 1, 40, 28 ), flameBodyMaterial() ), 0.5 );
		this.tongues = this.addMesh( new Mesh( tongueGeometry(), tongueMaterial() ), 0.7 );
		this.orbs = this.addMesh( new Mesh( orbGeometry( PROJECTILE_ORBS.count ), orbMaterial() ), 0.5 );
		this.telegraph = this.addMesh( new Sprite( telegraphMaterial() ), 0.8 );
		this.core.renderOrder = 7;
		this.shell.renderOrder = 6;
		this.tongues.renderOrder = 5;
		this.orbs.renderOrder = 4;
		this.telegraph.renderOrder = 9;
		this.orbCount = PROJECTILE_ORBS.count;

		// 蓄力：收拢轨迹（球壳上出生，SpiralIn 把它们旋进掌心；拉伸面片沿速度方向，画出来就是一道道弧线）
		const G = PROJECTILE_CHARGE.gather;
		this.spiral = new SpiralIn( G );
		this.gather = this.addSystem( rateSystem( {
			material: additiveMaterial( radialTexture( { size: 32, power: 1.5 } ), { emissive: 0.6 } ),
			life: G.life, speed: 0, startSize: G.width, shape: new SphereEmitter( { radius: G.r, thickness: 0.25 } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: G.stretch }, // 长 ≈ 速度 × stretch 秒（streak.js 按平均宽度换算）
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.25, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 1 ] ] ),
			shade: { ramp: [ [ 0, FIRE.deep ], [ 0.4, FIRE.main ], [ 0.8, FIRE.hi ], [ 1, FIRE.core ] ], hdr: [ [ 0, 1 ], [ 1, 2.2 ] ] },
			behaviors: [ this.spiral ], renderOrder: 8
		} ), { layer: 'core', baseRate: G.rate * 1.4 } );

		// 飞行：拖尾烟丝（C12，预乘、拉伸面片），按距离发射 —— 高速时也不留缝；初速每步按弹速写（update）。
		// spacingMode 'perStep'（旧口径：每步 ceil(位移 / 间距) 颗）+ update 里自己攒路程：保住 D1 定稿画面（ENG-2b 起 Director 缺省按路程累积，
		// 改成累积口径后高速段每米的烟丝会少约四分之一，留给美术返工时一起调）
		const TR = PROJECTILE_TRAIL;
		this.flame = this.addSystem( smokeWispSystem( { seed: 3, soft: true, life: TR.life, width: TR.width, cone: TR.cone, radius: TR.radius, damp: TR.damp,
			stretch: TR.stretch, minLen: TR.minLen } ), { layer: 'ambient', spacing: TR.spacing, spacingMode: 'perStep' } );

		// 掉落火星：真阻尼 + 重力，从弹体身上甩下来往下掉
		this.embers = this.addSystem( rateSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.2 } ), { emissive: 0.8 } ),
			life: TR.embersLife, speed: TR.embersSpeed, startSize: [ 0.02, 0.038 ], radius: 0.14, damp: TR.embersDamp,
			turbulence: { scale: 0.5, strength: 3.0, timeScale: 1.2, seed: 13 },
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 0.7, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.5, 0.8 ], [ 1, 0.25 ] ] ),
			// 从黄起步、HDR 1.5 → 0.9（原来白热起步、2.4 → 1.2）：冲击那一帧弹道上不留和星芒一样亮的点
			shade: { ramp: [ [ 0, FIRE.hi ], [ 0.25, FIRE.main ], [ 0.65, FIRE.deep ], [ 1, FIRE.accent ] ], hdr: [ [ 0, 1.5 ], [ 1, 0.9 ] ] },
			force: [ 0, - 1, 0, TR.embersGravity ], renderOrder: 8
		} ), { layer: 'sparks', baseRate: TR.embersRate } );

	}

	/**
	 * params：{ from, to, power = 1, speed = 18, chargeTime = 0.7, impact?（覆盖 def.children.impact，null = 不生成）, shake = 0.5, hitStop = 0.05, floorY?, scale?, follow? }
	 * 尺度：火球尺寸、光源距离（强度乘 scale²）随 this.scale；飞行速度只随 worldScale（单位换算），单次 scale 不改命中时刻。
	 * speed 是平均速度（命中时刻 = chargeTime + 距离 / speed）；瞬时速度按「先冲后加速」变（PROJECTILE_FLIGHT）。
	 * floorY 原样传给冲击（地面不在 y = 0 时才有地面环和焦痕）。follow：蓄力期间起点跟随（施法的手），出手后不再跟。
	 * 只给 follow 不给 from：起点取跟随目标出生时的位置（Director 已写进 position）。from、position 都没有时报错。
	 */
	start( p ) {

		const from = p.from ?? p.position;
		if ( ! from || ! from.isVector3 ) throw new Error( `${ this.def.id }：需要起点 from（Vector3），或给 follow 让起点跟随施法者` );
		if ( ! p.to || ! p.to.isVector3 ) throw new Error( `${ this.def.id }：需要终点 to（Vector3）` );
		this.from.copy( from );
		this.to.copy( p.to );
		this.power = p.power ?? 1;
		this.speed = ( p.speed ?? 18 ) * this.director.o.worldScale;
		this.floorY = p.floorY;
		this.chargeTime = p.chargeTime ?? 0.7;
		this.shake = p.shake ?? 0.5;
		this.hitStopS = p.hitStop ?? 0.05;
		this.dir.subVectors( this.to, this.from );
		this.distance = this.dir.length();
		this.dir.normalize();
		this.flightTime = this.distance / this.speed;
		this.phase = 'charge';
		this.t = 0;
		this.clock = 0; // 从出生起的总时间（材质的噪声相位）
		this.trailAcc = 0; // 火丝按距离发射攒的路程（米）
		this.vel = 0;
		this.radius = PROJECTILE_RADIUS * Math.sqrt( this.power ) * this.scale;
		this.pos.copy( this.from );
		this.prev.copy( this.from );
		this.tail.copy( UP );
		for ( const m of [ this.core, this.shell, this.tongues, this.orbs, this.telegraph ] ) m.visible = true;
		// 光团尾出手后才有：方片先全收成 0（光晕那一片 _body 每步写）
		this.orbs.geometry.attributes.position.array.fill( 0 );
		this.orbs.material.userData.uIntensity.value = 0;
		this.core.scale.setScalar( 0.001 );
		this.shell.scale.setScalar( 0.001 );
		this.tongues.scale.setScalar( 0.001 );
		// 池里复用的实例从同一噪声相位开始（确定性）
		for ( const m of [ this.core, this.shell, this.tongues, this.telegraph ] ) m.material.userData.uTime.value = 0;
		this.tongues.material.userData.uIntensity.value = 0;
		const tg = this.telegraph.material.userData;
		tg.uI[ 0 ].value = 0;
		tg.uI[ 1 ].value = 0;
		tg.uStar.value = 0;
		tg.uMode.value = 0; // 0 = 预兆环，出手那一步切到 1 = 出膛星芒
		this.gather.ps.emitter.position.copy( this.from );
		this.flame.ps.emitter.position.copy( this.from );
		this.flame.ps.emitter.quaternion.setFromUnitVectors( AXIS_Z, this.dir ); // 烟丝的圆锥朝前
		this.embers.ps.emitter.position.copy( this.from );
		this.spiral.center.copy( this.from );
		this.spiral.axis.copy( this.dir );
		this.gather.phase = 1;
		// 出膛小星芒不走闪光限流（80 ms、不到 1 m、不带光源，量不到屏占比；限流名额留给命中），减闪模式下自己压到 0.15
		this.muzzleGain = this.director.reducedFlash ? 0.15 : 1;
		this.lightPos.copy( this.from );
		this.light = this.director.light( { position: this.from, color: 0xff8a3a, intensity: 0, rise: 0.001, decay: Infinity, distance: 4.5 * this.scale, follow: this.lightPos } );
		this.onTier( this.director.tier );

	}

	onTier( tier ) {

		// low 档没有 bloom：光晕加强，改物体级发光；高档光晕收一点，交给 bloom
		this.haloGain = tier === 'low' ? 1.6 : tier === 'med' ? 0.75 : 0.6;
		// low 档光团尾只画最前面几个
		this.orbCount = tier === 'low' ? PROJECTILE_ORBS.lowCount : PROJECTILE_ORBS.count;

	}

	/** 弹体各层摆到 this.pos：r 半径、gain 亮度倍率、len 火舌长、tongue 火舌亮度、erodeBias 火舌整体提前侵蚀。 */
	_body( r, gain, len, tongue, erodeBias ) {

		const T = PROJECTILE_TONGUES, B = PROJECTILE_BODY;
		// 局部 +Z 对着尾巴的反方向（头朝前）：火焰本体和火舌共用
		this.tmp.copy( this.tail ).negate();
		this.q.setFromUnitVectors( AXIS_Z, this.tmp );
		const CS = PROJECTILE_CORE_SHAPE, cr = r * PROJECTILE_CORE_SIZE;
		this.core.position.copy( this.pos ).addScaledVector( this.tmp, r * PROJECTILE_CORE_LEAD );
		this.core.quaternion.copy( this.q );
		this.core.scale.set( cr * CS.wide, cr * CS.wide, cr * CS.long );
		this.shell.position.copy( this.pos );
		this.shell.quaternion.copy( this.q );
		this.shell.scale.set( r * B.size, r * B.size, r * B.size * B.long );
		this.core.material.userData.uIntensity.value = PROJECTILE_CORE_GAIN * gain;
		this.shell.material.userData.uIntensity.value = gain;
		// 光晕：光团尾网格的第 0 个方片，朝相机、直径 5.5 r
		const cam = this.director.camera, a = this.orbs.geometry.attributes.position, pa = a.array, hh = r * 2.75;
		this.right.setFromMatrixColumn( cam.matrixWorld, 0 );
		this.upv.setFromMatrixColumn( cam.matrixWorld, 1 );
		for ( let c = 0; c < 4; c ++ ) {

			const sx = c === 1 || c === 2 ? hh : - hh, sy = c >= 2 ? hh : - hh;
			pa[ c * 3 ] = this.pos.x + this.right.x * sx + this.upv.x * sy;
			pa[ c * 3 + 1 ] = this.pos.y + this.right.y * sx + this.upv.y * sy;
			pa[ c * 3 + 2 ] = this.pos.z + this.right.z * sx + this.upv.z * sy;

		}

		a.needsUpdate = true;
		this.orbs.material.userData.uHalo.value = 0.35 * gain * this.haloGain;
		this.tongues.position.copy( this.pos );
		this.tongues.quaternion.copy( this.q );
		this.tongues.scale.set( r * T.width, r * T.width, Math.max( 1e-3, len ) );
		const tu = this.tongues.material.userData;
		tu.uIntensity.value = tongue;
		tu.uErode.value = erodeBias;

	}

	/** 光团尾：朝相机的方片沿尾巴排开（第 1 片起；第 0 片是光晕，_body 写）；还没飞出那么远的、这一档不画的光团尺寸写 0。在 _body 之后调。 */
	_orbs( len, traveled, gain ) {

		const O = PROJECTILE_ORBS, n = O.count, S = Math.sqrt( this.power ) * this.scale;
		const attr = this.orbs.geometry.attributes.position, a = attr.array;
		const gap = len / n;
		// 侧向摆动沿尾巴传下去（越靠后摆得越大）：方向取「尾巴 × 视线」的近似 —— 相机的上方向
		for ( let s = 0; s < n; s ++ ) {

			const back = gap * ( s + O.lead );
			const half = s < this.orbCount && back <= traveled ? 0.5 * ( O.size0 - O.sizeStep * s ) * S : 0;
			const sway = Math.sin( this.clock * 15 - s * 0.85 ) * 0.012 * s * S;
			const cx = this.pos.x + this.tail.x * back + this.upv.x * sway;
			const cy = this.pos.y + this.tail.y * back + this.upv.y * sway;
			const cz = this.pos.z + this.tail.z * back + this.upv.z * sway;
			const rx = this.right.x * half, ry = this.right.y * half, rz = this.right.z * half;
			const ux = this.upv.x * half, uy = this.upv.y * half, uz = this.upv.z * half;
			const o = ( s + 1 ) * 12;
			a[ o ] = cx - rx - ux; a[ o + 1 ] = cy - ry - uy; a[ o + 2 ] = cz - rz - uz;
			a[ o + 3 ] = cx + rx - ux; a[ o + 4 ] = cy + ry - uy; a[ o + 5 ] = cz + rz - uz;
			a[ o + 6 ] = cx + rx + ux; a[ o + 7 ] = cy + ry + uy; a[ o + 8 ] = cz + rz + uz;
			a[ o + 9 ] = cx - rx + ux; a[ o + 10 ] = cy - ry + uy; a[ o + 11 ] = cz - rz + uz;

		}

		attr.needsUpdate = true;
		this.orbs.material.userData.uIntensity.value = O.hdr * gain;

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		this.clock += h;
		const S = this.scale;
		for ( const m of [ this.core, this.shell, this.tongues, this.telegraph ] ) m.material.userData.uTime.value += h;
		// 跟随光源轻微闪烁（确定性：按本实例的模拟时间）
		const flicker = ( 1 + 0.1 * Math.sin( this.clock * 37 ) + 0.06 * Math.sin( this.clock * 71 + 1.3 ) ) * S * S;
		const C = PROJECTILE_CHARGE, F = PROJECTILE_FLIGHT, T = PROJECTILE_TONGUES;

		if ( this.phase === 'charge' ) {

			const k = clamp01( this.t / this.chargeTime );
			// 先胀后收：长到原大的同时鼓出去 swell，出手前收回
			const r = this.radius * ( 0.18 + 0.82 * EASE.outCubic( k ) ) * ( 1 + C.swell * Math.sin( Math.PI * k * k ) );
			this.pos.copy( this.from );
			this.tail.copy( UP );
			this._body( r, 0.5 + 0.5 * k, T.chargeLen * S * ( 0.25 + 0.75 * k ), 0.55 + 0.45 * k, 0.35 * ( 1 - k ) );
			this.gather.ps.emitter.position.copy( this.from ); // follow 时起点会动
			this.flame.ps.emitter.position.copy( this.from );
			this.breakTrail( this.flame ); // 蓄力时手在动也不拖火丝（按距离发射只在飞行段用）
			this.embers.ps.emitter.position.copy( this.from );
			this.spiral.center.copy( this.from );
			this.spiral.axis.copy( this.dir );
			this.lightPos.copy( this.from );
			// 收拢颗粒：90 × (0.4 + k)，出手前 stopBefore 秒停发（让最后一批正好收进来）
			this.gather.phase = this.t < this.chargeTime - C.gather.stopBefore ? 0.4 + k : 0;
			// 预兆环：第 j 道在 [start + gap·j, start + gap·j + span] × 蓄力时长里从 r0 收到 r1
			const R = C.rings, tu = this.telegraph.material.userData;
			this.telegraph.position.copy( this.from );
			this.telegraph.scale.setScalar( R.size * S );
			for ( let j = 0; j < R.count; j ++ ) {

				const x = ( k - R.start - R.gap * j ) / R.span;
				const on = x > 0 && x < 1;
				tu.uR[ j ].value = on ? ( R.r0 + ( R.r1 - R.r0 ) * x * x ) / ( R.size * 0.5 ) : 2;
				tu.uI[ j ].value = on ? Math.pow( Math.sin( Math.PI * x ), 0.6 ) * ( 0.9 + 0.8 * j ) : 0;

			}

			if ( this.light ) this.light.peak = 6 * k * flicker;
			if ( this.t >= this.chargeTime ) {

				this.phase = 'flight';
				this.t = 0;
				this.gather.phase = 0;
				this.embers.phase = 1;
				// 预兆环的公告板改画出膛星芒
				tu.uI[ 0 ].value = 0;
				tu.uI[ 1 ].value = 0;
				tu.uMode.value = 1;
				this.telegraph.visible = this.muzzleGain > 0;
				this.telegraph.position.copy( this.from );
				this.breakTrail( this.flame );

			}

			return true;

		}

		if ( this.phase === 'flight' ) {

			// 位置：先一冲，再越飞越快；命中判定仍按匀速的那条线（命中时刻不变）
			const linear = this.t * this.speed;
			const u = clamp01( linear / this.distance );
			const s = this.distance * ( F.lunge * EASE.outCubic( clamp01( u / F.lungeEnd ) ) + ( 1 - F.lunge ) * EASE.inCubic( u ) );
			this.prev.copy( this.pos );
			this.pos.copy( this.from ).addScaledVector( this.dir, Math.min( this.distance, s ) );
			this.vel = h > 0 ? this.pos.distanceTo( this.prev ) / h : this.vel;
			// 尾巴：速度上来之后甩到身后；慢的时候（刚冲完那一下）火往上飘
			const sf = clamp01( this.vel / ( T.fullSpeed * this.director.o.worldScale ) );
			this.tail.copy( this.dir ).multiplyScalar( - sf ).addScaledVector( UP, ( 1 - sf ) * 0.9 ).normalize();
			const v1 = this.vel / this.director.o.worldScale; // 按 1 m 世界的速度取尾长
			const len = ( T.chargeLen + ( Math.min( T.lenMax, Math.max( T.lenMin, v1 * T.perSpeed ) ) - T.chargeLen ) * sf ) * S;
			// 命中前 1–2 帧最大最亮
			const peak = ( this.flightTime - this.t ) * 60 <= F.peakFrames;
			this._body( this.radius * ( peak ? F.peakScale : 1 ), peak ? F.peakGain : 1, len, 1, 0 );
			const O = PROJECTILE_ORBS;
			this._orbs( Math.min( O.lenMax, Math.max( O.lenMin, v1 * O.perSpeed ) ) * S, s, sf );
			// 出膛小星芒
			const km = this.t / F.muzzle;
			if ( km < 1 ) {

				this.telegraph.material.userData.uStar.value = 2.4 * this.muzzleGain * ( 1 - km );
				this.telegraph.scale.setScalar( F.muzzleSize * S * ( 0.7 + 0.5 * km ) );

			} else this.telegraph.visible = false;

			this.flame.ps.emitter.position.copy( this.pos ).addScaledVector( this.tail, this.radius * 0.8 );
			// 烟丝的初速：弹速的一小段（封顶），朝前；Director 在本步稍后按距离发射时取用
			const TR = PROJECTILE_TRAIL, fs = this.flame.ps.startSpeed, cap = TR.wakeMax * this.director.o.worldScale;
			fs.a = Math.min( cap, this.vel * TR.wake[ 0 ] );
			fs.b = Math.min( cap, this.vel * TR.wake[ 1 ] );
			// 按距离发射的档位比例：perStep 口径每步只要在动就至少补 1 颗（向上取整），弹体慢的那一段 low 档和 high 档发得一样多。
			// 这里自己攒路程：攒够一个间距（已按档位放大）才放行这一步，其余步断开拖尾（那一步不发）。换成 Director 的累积口径（spacingMode 缺省）就不用这段
			const eff = TR.spacing * S / Math.max( 1e-3, this.flame.emitScale );
			this.trailAcc += this.pos.distanceTo( this.prev );
			if ( this.trailAcc >= eff ) this.trailAcc %= eff;
			else this.breakTrail( this.flame );
			this.embers.ps.emitter.position.copy( this.pos );
			this.lightPos.copy( this.pos );
			if ( this.light ) this.light.peak = 7 * flicker;
			if ( linear >= this.distance ) this._hit();
			return true;

		}

		// 'fade'：核心已经交给冲击层，等拖尾与火星自然消散
		return this.liveParticles() > 0;

	}

	_hideBody() {

		for ( const m of [ this.core, this.shell, this.tongues, this.orbs, this.telegraph ] ) m.visible = false;

	}

	_hit() {

		this.phase = 'fade';
		this._hideBody();
		this.embers.phase = 0;
		this.breakTrail( this.flame );
		if ( this.light ) {

			this.director.releaseLight( this.light );
			this.light = null;

		}

		this.director.emitHit( this, { point: this.to, power: this.power, index: 0, role: 'final', dir: this.dir, shake: this.shake * this.power, hitStop: this.hitStopS } );
		this.child( 'impact', { position: this.to, power: this.power, dir: this.dir, floorY: this.floorY, scale: this.spawnScale } );

	}

	/** 蓄力期间起点跟随（施法的手）；出手后弹道固定。 */
	onFollow( p ) {

		if ( this.phase !== 'charge' ) return;
		this.from.copy( p );
		this.dir.subVectors( this.to, this.from );
		this.distance = this.dir.length();
		this.dir.normalize();
		this.flightTime = this.distance / this.speed;

	}

	stop() {

		super.stop();
		if ( this.phase !== 'fade' ) {

			this.phase = 'fade';
			this._hideBody();

		}

	}

	onHide() {

		if ( this.light ) {

			this.director.releaseLight( this.light );
			this.light = null;

		}

	}

}

/**
 * 层清单（E8，layer-lint.js 格式；spawn = 0，蓄力 0.7 s，默认 10 m / 18 m/s 飞行到 1.256 s 命中；冲击另算，见 C01 IMPACT_LAYER_LIST）。
 * hdr 按材质系数估算：核心 FIRE_CORE_RAMP 顶端 1 × (1.2 + 0.3) × 1.2 = 1.8；火舌 1.5；收拢轨迹 2.2；
 * 掉落火星 1.5；出膛小星芒 2.4；光团 0.55；火焰本体 1.7（预乘）；光晕 0.35。没有超过 4 的层（G6 §3.0 第 5 条）。
 * 层是按观感分的：光晕和光团尾画在一个网格里、预兆环和出膛星芒画在一个公告板里（绘制 5 个网格 + 3 批粒子 = 8 次）。
 */
export const PROJECTILE_LAYER_LIST = Object.freeze( [
	{ id: 'core', role: 'core', start: 0, life: 1.256, blend: 'additive', hdr: 1.8 },
	{ id: 'halo', role: 'core', start: 0, life: 1.256, blend: 'additive', hdr: 0.35 },
	{ id: 'shell', role: 'body', start: 0, life: 1.256, blend: 'premult', hdr: 1.7 },
	{ id: 'tongues', role: 'body', start: 0, life: 1.256, blend: 'additive', hdr: 1.5 },
	{ id: 'gather', role: 'sparks', start: 0, life: 0.7, blend: 'additive', hdr: 2.2 },
	{ id: 'telegraph', role: 'flash', start: 0.042, life: 0.66, blend: 'additive', hdr: 1.7 },
	{ id: 'muzzle', role: 'flash', start: 0.7, life: 0.08, blend: 'additive', hdr: 2.4 },
	{ id: 'orbs', role: 'body', start: 0.7, life: 0.556, blend: 'additive', hdr: 0.55 },
	{ id: 'flame', role: 'smoke', start: 0.72, life: 0.9, blend: 'premult', hdr: 1 },
	{ id: 'embers', role: 'sparks', start: 0.7, life: 1.31, blend: 'additive', hdr: 1.5 },
	{ id: 'light', role: 'light', start: 0, life: 1.256, blend: 'none', hdr: 0 }
] );

/** 预设定义：priority 2（投射物）；粒子上限按 high 档算（收拢 ≈ 60 + 烟丝 ≈ 60 + 火星 ≈ 70，留余量）。 */
export function projectileDef( { id = 'fireball', impact = 'impact', maxPool = 4, preload = 2 } = {} ) {

	return {
		id,
		priority: PRIORITY.projectile,
		maxPool,
		preload,
		budget: { maxParticles: 400 },
		timeline: { first: 0.7, last: 0.7 + 10 / 18, end: 2.6 },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		children: { impact }, // 子特效声明（E6）：spawn 参数 impact 可覆盖，null = 命中不生成冲击
		layerList: PROJECTILE_LAYER_LIST,
		factory: ( director, def ) => new ProjectileInstance( director, def )
	};

}
