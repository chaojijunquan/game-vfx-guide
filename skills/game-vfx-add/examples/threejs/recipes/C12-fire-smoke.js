// C12 —— 火转烟：寿命过半时自发光淡出、吸收淡入（ultra-elements PLAN.md §3 Fire，G2 R11；MIT 思路，自写）
//
// 一个 quarks 系统完成：预乘 alpha 混合（One, OneMinusSrcAlpha）+ 预乘贴图。rgb 是发出的光、alpha 是遮挡：
// alpha≈0、rgb 亮 → 加法火焰；rgb 掉到煤烟色、alpha 升起 → 遮住背景的烟。两个系统：
//   fireSmokeSystem   飞行拖尾的余火转烟（少而暗：火球身后的火舌和光团尾另有专层，这里只留「烧过之后」的那一缕烟）
//   fireBillowBurst   爆炸火球团（G6 §3.1 L05）：每个像素按「年龄 + 离团心的远近」查七色标 —— 团心白热、外沿先冷成煤烟壳，
//                     整团随寿命降温（白 → 黄 → 橙 → 红 → 烟），噪声把轮廓啃碎；不是一个匀色的圆
// 烟段颜色取煤烟色而不是纯黑（暗场背景下也读得出烟团轮廓）；正午亮背景下烟要压暗背景（预乘混合，K5）。
// 次级运动：湍流让烟团飘散、慢自转打破贴图重复；尺寸随寿命膨胀。
import { vec3, float, smoothstep, mix } from 'three/tsl';
import { puffTexture } from '../textures.js';
import { colorRamp, fbm01, erode, holdHue } from '../fx-nodes.js';
import { PALETTE } from '../palette.js';
import { premultMaterial, gradient, curve, curveKeys, rateSystem, burstSystem, HemisphereEmitter } from './K01-quarks.js';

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

/**
 * 火球团的粒子着色回调（K01 shade.node）。粒子颜色的 r 通道当亮度倍率用（配方按减闪模式压一档），alpha 是随寿命的淡入淡出。
 * 输出预乘：rgb = 色标 × HDR × 覆盖（发光），a = 覆盖 × 遮挡。
 */
function fireballNode( { age, seed, uv, tex, color: pc } ) {

	const K = FIREBALL_SHADE;
	const n = fbm01( vec3( uv.mul( 3.4 ), seed.mul( 37.0 ) ), 3 );
	const body = tex.a; // 团块密度：中心 1、边缘 0，贴图自带的噪声破边
	// 团心程度：密度加一层噪声，热的地方是一块一块的，不是同心圆
	const hot = smoothstep( 0.12, 0.8, body.add( n.sub( 0.5 ).mul( 0.3 ) ) );
	const x = age.pow( K.agePow ).mul( K.ageGain ).add( float( 1 ).sub( hot ).mul( K.edgeCool ) ).add( seed.sub( 0.5 ).mul( K.seedJitter ) ).sub( K.bias ).clamp( 0, 1 );
	const smoke = smoothstep( 0.3, 0.55, x ); // 0 = 火段，1 = 烟段
	// 实心团块 + 被噪声推出凹凸的边（不是一个圆）；烟段的边放软
	const shape = smoothstep( float( 0.03 ), mix( float( 0.24 ), float( K.smokeSoft ), smoke ), body.add( n.sub( 0.5 ).mul( 0.32 ) ) );
	// 噪声侵蚀收尾：从 erodeFrom 寿命处起，到寿命末把整团啃完（外沿先没）
	const prog = age.sub( K.erodeFrom ).div( 1 - K.erodeFrom ).clamp( 0, 1 ).mul( 0.95 ).add( float( 1 ).sub( body ).mul( 0.1 ) );
	const keep = erode( n.mul( 0.75 ).add( body.mul( 0.25 ) ), prog, 0.1 );
	const cover = shape.mul( keep ).mul( pc.a );
	const glow = holdHue( colorRamp( x, FIREBALL_RAMP ).mul( keysNode( FIREBALL_HDR, x ) ).mul( K.hdrGain ) ).mul( pc.r );
	const occl = mix( float( K.fireAlpha ), float( K.smokeAlpha ), smoke );
	return { rgb: glow.mul( cover ), a: cover.mul( occl ) };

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
 * 爆炸火球团（一次爆发，可叠不等距爆点表做次级小爆）：朝发射器 +Z 的半球冲出、阻尼刹住、膨胀上升，火 → 烟。
 * 颗数由 Director 按 baseBurst × 档位写入（G6 L05：12 颗）。尺寸曲线前 20% 寿命到终值的九成（§3.0 第 6 条）。
 */
export function fireBillowBurst( { life = [ 1.15, 1.55 ], startSize = [ 0.85, 1.4 ], speed = [ 2.2, 5.0 ], seed = 5, soft = true, emissive = 0.6,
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
		spin: [ - 1.0, 1.0 ],
		shade: { node: fireballNode },
		soft,
		softFar: 0.3,
		renderOrder: 2
	} );

}
