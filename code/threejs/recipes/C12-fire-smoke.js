// C12 —— 火转烟：寿命到 60% 时自发光淡出、吸收淡入（ultra-elements PLAN.md §3 Fire，G2 R11；MIT 思路，自写）
//
// 一个 quarks 系统完成：预乘 alpha 混合（One, OneMinusSrcAlpha）+ 预乘贴图。
// 颜色曲线前段 alpha≈0、rgb 亮 → 等于加法火焰；60% 寿命后 rgb 掉到暗灰、alpha 升起 → 变成遮挡背景的烟。
// 烟段 rgb 不取纯黑而是被火光照亮的暗灰褐（≈0.04–0.05），暗场背景下也读得出烟团的轮廓；拖尾烟 alpha ≤ 0.32、爆炸烟 ≤ 0.44（正午亮背景下要读得出暗烟，暗场下又不糊屏）。
// 注意：预乘混合下多团烟重叠时 rgb 是累加的（One 因子），烟段 rgb 要压得比单团目测值低，否则一团团叠成发白的棉花。
// 次级运动：湍流让烟团飘散、慢自转打破贴图重复；尺寸随寿命膨胀。
import { puffTexture } from '../textures.js';
import { premultMaterial, gradient, curve, rateSystem, burstSystem } from './K01-quarks.js';

/** 火焰 → 烟的颜色曲线（sRGB 显示值；t 是寿命比例）：白黄 → 橙 → 暗红 → 被照亮的暗灰烟 → 消失。 */
export const FIRE_TO_SMOKE = Object.freeze( [
	[ 0.00, 1.00, 0.90, 0.62, 0.00 ],
	[ 0.18, 1.00, 0.58, 0.20, 0.00 ],
	[ 0.40, 0.70, 0.22, 0.05, 0.04 ],
	[ 0.58, 0.16, 0.07, 0.035, 0.24 ],
	[ 0.78, 0.045, 0.041, 0.038, 0.32 ],
	[ 1.00, 0.00, 0.00, 0.00, 0.00 ]
] );

/** 爆炸火团：前 12% 白热，30% 前是火，之后迅速转成浓一些的烟（爆炸烟比拖尾烟重）。 */
export const FIRE_BILLOW = Object.freeze( [
	[ 0.00, 1.00, 0.96, 0.82, 0.00 ],
	[ 0.12, 1.00, 0.72, 0.30, 0.00 ],
	[ 0.32, 0.92, 0.32, 0.07, 0.05 ],
	[ 0.52, 0.20, 0.08, 0.035, 0.38 ],
	[ 0.78, 0.05, 0.046, 0.043, 0.44 ],
	[ 1.00, 0.00, 0.00, 0.00, 0.00 ]
] );

/**
 * 「火焰拖尾 → 烟」的持续发射系统。
 * @param {{ life?:[number,number], startSize?:[number,number], intensity?:number, seed?:number, soft?:boolean,
 *           rise?:number, emissive?:number, turbulence?:object|false, stops?:Array }} o
 */
export function fireSmokeSystem( { life = [ 0.42, 0.62 ], startSize = [ 0.5, 0.72 ], intensity = 0.55, seed = 3, soft = true, rise = 1.4, emissive = 0.55,
	turbulence = { scale: 0.9, strength: 2.2, timeScale: 0.8, seed: 7 }, stops = FIRE_TO_SMOKE } = {} ) {

	const map = puffTexture( { seed, size: 64 } );
	return rateSystem( {
		material: premultMaterial( map, { emissive } ),
		life,
		speed: [ 0.15, 0.6 ],
		startSize,
		radius: 0.12,
		tint: [ intensity, intensity, intensity, 1 ],
		color: gradient( stops ),
		size: curve( 0.42, 0.75, 1.0, 1.25 ),
		force: [ 0, 1, 0, rise ],
		turbulence: turbulence || undefined,
		spin: [ - 1.2, 1.2 ],
		soft,
		softFar: 0.6
	} );

}

/**
 * 爆炸火团（一次爆发）：向外冲出、阻尼刹住、膨胀上升，火 → 烟。颗数由 Director 按 baseBurst × 档位写入。
 */
export function fireBillowBurst( { life = [ 0.55, 0.85 ], startSize = [ 0.45, 0.75 ], speed = [ 1.6, 3.4 ], intensity = 0.62, seed = 5, soft = true, emissive = 0.6,
	radius = 0.2, rise = 1.2 } = {} ) {

	return burstSystem( {
		material: premultMaterial( puffTexture( { seed, size: 64 } ), { emissive } ),
		life,
		speed,
		startSize,
		radius,
		tint: [ intensity, intensity, intensity, 1 ],
		color: gradient( FIRE_BILLOW ),
		size: curve( 0.55, 1.05, 1.4, 1.65 ),
		force: [ 0, 1, 0, rise ],
		drag: 0.12,
		turbulence: { scale: 0.7, strength: 2.6, timeScale: 1.0, seed: seed + 11 },
		spin: [ - 1.6, 1.6 ],
		soft,
		softFar: 0.3,
		renderOrder: 2
	} );

}
