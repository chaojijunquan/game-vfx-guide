// C12 —— 火转烟：寿命过半时自发光淡出、吸收淡入（ultra-elements PLAN.md §3 Fire，G2 R11；MIT 思路，自写）
//
// 一个 quarks 系统完成：预乘 alpha 混合（One, OneMinusSrcAlpha）+ 预乘贴图。rgb 是发出的光、alpha 是遮挡：
// alpha≈0、rgb 亮 → 加法火焰；rgb 掉到煤烟色、alpha 升起 → 遮住背景的烟。三个系统：
//   fireSmokeSystem   余火转烟的圆团（少而暗；慢速的火源用。高速弹体身后按距离等距排开会成一串珠子，改用下面的烟丝）
//   smokeWispSystem   飞行拖尾的烟丝：沿速度方向拉长的细条，被尾流带着往前拉开、相互搭接，再被湍流吹散
//   fireBillowBurst   爆炸火球团（G6 §3.1 L05）：每个像素按「年龄 + 离团心的远近」查七色标 —— 团心白热、外沿先冷成煤烟壳，
//                     整团随寿命降温（白 → 黄 → 橙 → 红 → 烟），噪声把轮廓啃碎；不是一个匀色的圆
// 烟段颜色取煤烟色而不是纯黑（暗场背景下也读得出烟团轮廓）；正午亮背景下烟要压暗背景（预乘混合，K5）。
// 次级运动：湍流让烟团飘散、慢自转打破贴图重复；尺寸随寿命膨胀。
import { vec2, vec3, float, smoothstep, step, mix, texture, cos, sin } from 'three/tsl';
import { puffTexture } from '../textures.js';
import { colorRamp, fbm01, erode, holdHue } from '../fx-nodes.js';
import { PALETTE } from '../palette.js';
import { premultMaterial, gradient, curve, curveKeys, rateSystem, burstSystem, HemisphereEmitter, ConeEmitter, RenderMode } from './K01-quarks.js';

const FIRE = PALETTE.fire;

/**
 * 拖尾火丝 → 烟的颜色曲线（[t, r, g, b, a]，预乘：rgb 是发出的光、a 是遮挡；t 是寿命比例）：一点暗红余火 → 煤烟 → 消失。
 * P2b 的版本前六成寿命是亮橙色、600 颗/s，叠成一串米色棉絮（ART-D1 问题 2）；发光的活现在交给火舌和光团尾，
 * 这里只留「烧过之后」的一缕暗烟 —— 亮橙色的颗粒按距离等距排开就是一条虚线（ART-D1 第 2 版看到的）。
 */
export const FIRE_TO_SMOKE = Object.freeze( [
	[ 0.00, 0.12, 0.04, 0.015, 0.00 ],
	[ 0.12, 0.10, 0.04, 0.02, 0.14 ],
	[ 0.30, 0.10, 0.05, 0.03, 0.30 ],
	[ 0.70, 0.05, 0.04, 0.036, 0.30 ],
	[ 1.00, 0.00, 0.00, 0.00, 0.00 ]
] );

/**
 * 拖尾烟丝的颜色曲线（预乘，同上）：刚离开弹体的一点暗橙余火（头一成寿命）→ 褐灰的烟 → 消失。遮挡峰值 0.26：烟丝是搭着叠的，
 * 单条不能太实；烟段的颜色压得很暗（叠实了约 0.1）—— 暗场里是一缕看得出但不抢的烟，不是弹道上一条发白的带子（第 8 版途中看到的）。
 */
export const WISP_STOPS = Object.freeze( [
	[ 0.00, 0.20, 0.07, 0.025, 0.00 ],
	[ 0.08, 0.16, 0.06, 0.03, 0.16 ],
	[ 0.25, 0.05, 0.035, 0.028, 0.26 ],
	[ 0.70, 0.03, 0.027, 0.025, 0.22 ],
	[ 1.00, 0.00, 0.00, 0.00, 0.00 ]
] );

/**
 * 火球团七色标（G6 §3.1 L05；x = 热度坐标，0 最热 → 1 冷烟）：core → hi@7% → main@20% → deep@36% → 三档煤烟。
 * 前四档取 fire 七槽；后三档是火专用的煤烟色（G6 引的 maneki 原值 #5a2618 / #3c2c26 / #302a28）。
 */
export const FIREBALL_RAMP = Object.freeze( [
	[ 0, FIRE.core ], [ 0.07, FIRE.hi ], [ 0.2, FIRE.main ], [ 0.36, FIRE.deep ], [ 0.52, 0x5a2618 ], [ 0.72, 0x3c2c26 ], [ 1, 0x302a28 ]
] );
/** 火球团 HDR 随热度坐标（G6 L05）：3.4 → 2.6@20% → 1.3@45% → 1。超过 4 的没有（§3.0 第 5 条）。 */
export const FIREBALL_HDR = Object.freeze( [ [ 0, 3.4 ], [ 0.2, 2.6 ], [ 0.45, 1.3 ], [ 1, 1 ] ] );
/**
 * 火球团着色参数（暂定，ART-D1 看图调的）：
 *   热度坐标 = 年龄^agePow × ageGain + (1 − 团心程度) × edgeCool + 每团随机 × seedJitter − bias（团心程度 = 贴图密度 + 噪声，团块状）；
 *              agePow < 1：头几帧降温快（冲击后 50–100 ms 就从白黄退到橙），后面慢
 *   hdrGain    FIREBALL_HDR 的整体倍率：L05 的 3.4 原样用，过 ACES 和 bloom 后头 100 ms 是一团白黄（ART-D1 第 4 版看到的），× 0.8 后白热只留在团心
 *   fireAlpha / smokeAlpha  火段、烟段的遮挡。火段也要高：遮挡低时十几团叠在一起，发光一路累加成一片白（ART-D1 第 2 版看到的）；
 *                           遮挡 0.82 时看到的基本是最前面那一团的颜色，白热只留在团心。烟段反而要低、边要软（smokeSoft：
 *                           烟段软边的宽度）：0.85 的硬边烟团在亮背景下是一堆黑炭球（ART-D1 第 5 版看到的）
 *   erodeFrom  寿命过了这个比例开始被噪声啃掉（G6 §3.0 第 7 条：最后 30–45% 寿命侵蚀收尾）
 *   texPower   团块贴图的径向衰减指数（越小团越实；默认的 1.6 只有中心一小块有密度，火团会缩成一个小点）；
 *   texRough   团块贴图边缘的破碎程度（默认 0.55；烟段的团块太圆，加到 0.8）
 */
export const FIREBALL_SHADE = Object.freeze( { ageGain: 1.0, agePow: 0.75, edgeCool: 0.4, seedJitter: 0.12, bias: 0.02, hdrGain: 0.8, fireAlpha: 0.82, smokeAlpha: 0.62, smokeSoft: 0.5, erodeFrom: 0.58, texPower: 0.9, texRough: 0.8 } );
/**
 * 每团各不相同（第 7 版评审：冲击后 0.6–1.1 s 的烟团是一个模子刻的 —— 同一张贴图、同样的团心红炭、差不多的大小）。都是暂定：
 *   from       这些差异从寿命的 from[0] 到 from[1] 渐渐放开：火段（评审过的那几帧）基本不动，转烟时各走各的
 *   freq       噪声频率的范围（每团取一个）：有的团是大块的，有的碎
 *   squash     贴图坐标沿每团各自的方向压扁到多少（长宽比 squash–1）：椭圆的、歪的团，不都是圆
 *   shrink     有的团越老缩得越多（贴图坐标最多放大 1 + shrink 倍）；warp：低频噪声把轮廓推歪多少（贴图坐标）
 *   hotShift   团心的红炭往每团各自的一侧偏多少：不都在正中
 *   edgeCool   外沿比团心冷多少的范围（原来固定 0.4）；heatJitter：每团整体的冷热再错开多少（热度坐标，±一半）：有的团早早整团冷成烟，有的留一块红心
 *   erodeJitter 开始被噪声啃掉的时刻每团错开多少（寿命比例，±一半）
 */
export const FIREBALL_VARIETY = Object.freeze( { from: [ 0.14, 0.45 ], freq: [ 2.7, 4.3 ], squash: 0.6, shrink: 0.45, warp: 0.2, hotShift: 0.55, edgeCool: [ 0.24, 0.56 ], heatJitter: 0.3, erodeJitter: 0.22 } );
/** 火球团尺寸随寿命（G6 L05：0.35 + 0.65·outCubic(1.6k) 的折线近似；§3.0 第 6 条：前 20% 寿命到终值的九成）。 */
export const FIREBALL_SIZE = Object.freeze( [ [ 0, 0.35 ], [ 0.1, 0.68 ], [ 0.2, 0.9 ], [ 0.4, 0.98 ], [ 1, 1.05 ] ] );
/** 火球团速度倍率随寿命（暂定）：冲出去，头 12% 寿命刹到四成，之后只剩上浮的慢漂。 */
export const FIREBALL_DRAG = Object.freeze( [ [ 0, 1 ], [ 0.12, 0.42 ], [ 0.3, 0.16 ], [ 1, 0.06 ] ] );

function keysNode( keys, x ) {

	let out = float( keys[ 0 ][ 1 ] );
	for ( let i = 1; i < keys.length; i ++ ) {

		const t0 = keys[ i - 1 ][ 0 ], t1 = keys[ i ][ 0 ];
		out = mix( out, float( keys[ i ][ 1 ] ), x.sub( t0 ).div( Math.max( 1e-6, t1 - t0 ) ).clamp( 0, 1 ) );

	}

	return out;

}

const billowNodes = new Map();

/**
 * 火球团的粒子着色回调（K01 shade.node），按贴图 seed 各一份（同一个 seed 拿到同一个函数 → 同一个着色规格，能合批）。
 * 粒子颜色的 r 通道当亮度倍率用（配方按减闪模式压一档），alpha 是随寿命的淡入淡出。输出预乘：rgb = 色标 × HDR × 覆盖（发光），a = 覆盖 × 遮挡。
 * 团块的形状自己按改过的坐标再采一次贴图（不用批材质替我们采的那一份）：每团压扁的方向、推歪的样子、缩多少都不一样（FIREBALL_VARIETY）。
 */
function billowNode( texSeed ) {

	if ( billowNodes.has( texSeed ) ) return billowNodes.get( texSeed );
	const K = FIREBALL_SHADE, V = FIREBALL_VARIETY, TAU = Math.PI * 2;
	const map = puffTexture( { seed: texSeed, size: 64, power: K.texPower, roughness: K.texRough } );
	const node = ( { age, seed, uv, color: pc } ) => {

		// 每粒子随机数拆成三路；vary：这些差异随寿命放开多少
		const s1 = seed.mul( 7.31 ).fract(), s2 = seed.mul( 13.7 ).fract(), s3 = seed.mul( 23.9 ).fract();
		const vary = smoothstep( V.from[ 0 ], V.from[ 1 ], age );
		const c = uv.sub( 0.5 );
		const n = fbm01( vec3( uv.mul( mix( float( V.freq[ 0 ] ), float( V.freq[ 1 ] ), s1 ) ), seed.mul( 37.0 ) ), 3 );
		const nw = fbm01( vec3( uv.mul( 1.6 ).add( 9.2 ), seed.mul( 53.0 ) ), 2 );
		// 贴图坐标：转到这一团自己的方向上压扁、整体放大（= 团缩小）、被低频噪声推歪
		const ca = cos( s2.mul( TAU ) ), sa = sin( s2.mul( TAU ) );
		const cr = vec2( c.x.mul( ca ).sub( c.y.mul( sa ) ), c.x.mul( sa ).add( c.y.mul( ca ) ) );
		const squash = mix( float( 1 ), mix( float( V.squash ), float( 1 ), s1 ), vary );
		const uvw = vec2( cr.x.div( squash ), cr.y ).mul( s3.mul( V.shrink ).mul( vary ).add( 1 ) )
			.add( vec2( nw.sub( 0.5 ), n.sub( 0.5 ) ).mul( vary.mul( V.warp ) ) ).add( 0.5 );
		// 面片边上收到 0：推歪之后团块不会被面片的直边切一刀
		const border = float( 1 ).sub( smoothstep( 0.4, 0.5, c.x.abs().max( c.y.abs() ) ) );
		const body = texture( map, uvw ).a.mul( border ); // 团块密度：中心 1、边缘 0，贴图自带的噪声破边
		// 团心程度：密度加一层噪声，热的地方是一块一块的，不是同心圆；每团的红心往各自的一侧偏
		const hotDir = vec2( cos( s3.mul( TAU ) ), sin( s3.mul( TAU ) ) );
		const hot = smoothstep( 0.12, 0.8, body.add( n.sub( 0.5 ).mul( 0.3 ) ).add( c.dot( hotDir ).mul( vary ).mul( V.hotShift ) ) );
		const edgeCool = mix( float( K.edgeCool ), mix( float( V.edgeCool[ 0 ] ), float( V.edgeCool[ 1 ] ), s2 ), vary );
		const x = age.pow( K.agePow ).mul( K.ageGain ).add( float( 1 ).sub( hot ).mul( edgeCool ) ).add( seed.sub( 0.5 ).mul( vary.mul( V.heatJitter ).add( K.seedJitter ) ) ).sub( K.bias ).clamp( 0, 1 );
		const smoke = smoothstep( 0.3, 0.55, x ); // 0 = 火段，1 = 烟段
		// 实心团块 + 被噪声推出凹凸的边（不是一个圆）；烟段的边放软
		const shape = smoothstep( float( 0.03 ), mix( float( 0.24 ), float( K.smokeSoft ), smoke ), body.add( n.sub( 0.5 ).mul( 0.32 ) ) );
		// 噪声侵蚀收尾：从 erodeFrom（每团错开一点）寿命处起，到寿命末把整团啃完（外沿先没）
		const from = s1.sub( 0.5 ).mul( V.erodeJitter ).add( K.erodeFrom );
		const prog = age.sub( from ).div( float( 1 ).sub( from ) ).clamp( 0, 1 ).mul( 0.95 ).add( float( 1 ).sub( body ).mul( 0.1 ) );
		const keep = erode( n.mul( 0.75 ).add( body.mul( 0.25 ) ), prog, 0.1 );
		const cover = shape.mul( keep ).mul( pc.a );
		const glow = holdHue( colorRamp( x, FIREBALL_RAMP ).mul( keysNode( FIREBALL_HDR, x ) ).mul( K.hdrGain ) ).mul( pc.r );
		const occl = mix( float( K.fireAlpha ), float( K.smokeAlpha ), smoke );
		return { rgb: glow.mul( cover ), a: cover.mul( occl ) };

	};
	billowNodes.set( texSeed, node );
	return node;

}

/**
 * 「拖尾火丝 → 烟」的系统（发射由调用方定：按距离发射 spacing，或 baseRate）。噪声侵蚀收尾，不是整体淡出。
 * @param {{ life?:[number,number], startSize?:[number,number], intensity?:number, seed?:number, soft?:boolean,
 *           rise?:number, emissive?:number, turbulence?:object|false, stops?:Array, speed?:[number,number], radius?:number }} o
 */
export function fireSmokeSystem( { life = [ 0.3, 0.52 ], startSize = [ 0.2, 0.4 ], intensity = 0.5, seed = 3, soft = true, rise = 1.1, emissive = 0.5,
	turbulence = { scale: 0.9, strength: 2.6, timeScale: 0.8, seed: 7 }, stops = FIRE_TO_SMOKE, speed = [ 0.2, 1.3 ], radius = 0.16 } = {} ) {

	const map = puffTexture( { seed, size: 64 } );
	return rateSystem( {
		material: premultMaterial( map, { emissive } ),
		life,
		speed,
		startSize,
		radius,
		tint: [ intensity, intensity, intensity, 1 ],
		color: gradient( stops ),
		size: curve( 0.5, 0.9, 1.15, 1.45 ),
		force: [ 0, 1, 0, rise ],
		turbulence: turbulence || undefined,
		spin: [ - 1.4, 1.4 ],
		shade: { erode: { from: - 0.5, to: 0.9, soft: 0.12, scale: 2.6 } },
		soft,
		softFar: 0.6
	} );

}

/**
 * 烟丝出生那一帧不画。按距离补发的粒子（addSystem 的 spacing）是 Director 在 ps.update 之后放进去的：那一帧颜色曲线、尺寸曲线、
 * shade 都还没跑过 —— 颜色还是 startColor（灰、不透明），shade 里的 age 精确为 0。不挡的话弹体后面每帧有几条灰白的碎屑
 * （第 8 版评审看到的「火球尾部偏蓝白的颗粒噪点」：#66 帧 6 颗）。下一帧起颜色曲线接管（曲线本来就从 alpha 0 起），不会跳。
 * 模块级的一个函数：K01 按函数 id 分规格，每次新建一个闭包会拆批。
 */
const wispBornNode = ( { age, rgb, a } ) => {

	const born = step( 1e-4, age );
	return { rgb: rgb.mul( born ), a: a.mul( born ) };

};

/**
 * 拖尾烟丝（第 7 版评审：按距离等距发出来的圆团在弹道上是一串数得出来的珠子）。发射由调用方定（按距离发射 spacing）。
 *   形状    拉伸面片：长 = 宽 × (速度 × stretch + minLen)。刚发出来被尾流带着往前冲（调用方每步把 startSpeed 写成弹速的一小段），
 *           拉成细长的一条、相邻几条搭在一起；damp 很快把它刹住，缩回 minLen 倍宽，再被湍流和上浮带歪、吹散
 *   间距    初速是一个范围：刹住之前各自往前走了 0.1–1.3 m，等距出生的痕迹被打乱；圆锥发射（cone 弧度）带一点横向速度
 *   粗细    width 的最大 / 最小 ≥ 3；尺寸随寿命再涨到 1.7 倍
 * 发射器的局部 +Z 是往前的方向（调用方转发射器）。噪声侵蚀收尾，侵蚀的噪声沿长度方向跟着面片拉长 —— 一丝一丝的，不是一块一块的。
 * @param {{ life?:[number,number], width?:[number,number], speed?:[number,number], cone?:number, radius?:number, damp?:number,
 *           stretch?:number, minLen?:number, intensity?:number, seed?:number, soft?:boolean, rise?:number, emissive?:number,
 *           turbulence?:object|false, stops?:Array }} o
 */
export function smokeWispSystem( { life = [ 0.26, 0.55 ], width = [ 0.06, 0.2 ], speed = [ 0.5, 4 ], cone = 0.3, radius = 0.2, damp = 5.5,
	stretch = 0.8, minLen = 4.2, intensity = 0.6, seed = 3, soft = true, rise = 1.1, emissive = 0.5,
	turbulence = { scale: 0.9, strength: 3.2, timeScale: 0.8, seed: 7 }, stops = WISP_STOPS } = {} ) {

	return rateSystem( {
		material: premultMaterial( puffTexture( { seed, size: 64 } ), { emissive } ),
		life,
		speed,
		startSize: width,
		shape: new ConeEmitter( { radius, thickness: 1, angle: cone } ),
		renderMode: RenderMode.StretchedBillBoard,
		speedFactor: stretch,
		lengthFactor: minLen,
		tint: [ intensity, intensity, intensity, 1 ],
		color: gradient( stops ),
		size: curveKeys( [ [ 0, 0.55 ], [ 0.3, 1.0 ], [ 1, 1.7 ] ] ),
		force: [ 0, 1, 0, rise ],
		damp,
		turbulence: turbulence || undefined,
		shade: { erode: { from: - 0.35, to: 0.92, soft: 0.14, scale: 2.2 }, node: wispBornNode },
		soft,
		softFar: 0.6
	} );

}

/**
 * 爆炸火球团（一次爆发，可叠不等距爆点表做次级小爆）：朝发射器 +Z 的半球冲出、阻尼刹住、膨胀上升，火 → 烟。
 * 颗数由 Director 按 baseBurst × 档位写入（G6 L05：12 颗）。尺寸曲线前 20% 寿命到终值的九成（§3.0 第 6 条）。
 * 大小（最大 / 最小 2.1）、寿命、自转各团拉开（第 7 版评审：烟团大小、旋转没有变化），形状的差异在着色里（FIREBALL_VARIETY）。
 */
export function fireBillowBurst( { life = [ 1.0, 1.6 ], startSize = [ 0.7, 1.5 ], speed = [ 2.2, 5.0 ], seed = 5, soft = true, emissive = 0.6,
	radius = 0.16, rise = 1.4 } = {} ) {

	return burstSystem( {
		material: premultMaterial( puffTexture( { seed, size: 64, power: FIREBALL_SHADE.texPower, roughness: FIREBALL_SHADE.texRough } ), { emissive } ),
		life,
		speed,
		startSize,
		shape: new HemisphereEmitter( { radius, thickness: 1 } ),
		// 颜色交给 shade：这里只管 alpha —— 头 1.2% 寿命（约 1 帧）不显、4.5% 到满：发出来的那一帧是星芒的冲击帧，火从下一帧开出来
		// （不然冲击帧里是几团半透明的浅色小球）；最后一段由噪声侵蚀收，alpha 只在末尾 15% 兜底防跳变
		color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.012, 1, 1, 1, 0 ], [ 0.045, 1, 1, 1, 1 ], [ 0.85, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
		size: curveKeys( FIREBALL_SIZE ),
		force: [ 0, 1, 0, rise ],
		drag: FIREBALL_DRAG,
		turbulence: { scale: 0.8, strength: 1.6, timeScale: 1.0, seed: seed + 11 },
		spin: [ - 1.5, 1.5 ],
		shade: { node: billowNode( seed ) },
		soft,
		softFar: 0.3,
		renderOrder: 2
	} );

}
