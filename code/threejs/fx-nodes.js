// fx-nodes.js —— 特效材质常用的 TSL 片段：色标渐变、噪声侵蚀式消散、菲涅尔、分形噪声
//
// 这些片段让配方不必退回「单层圆点 + 线性淡出」：
//   colorRamp(x, stops)        多色标渐变（白热 → 黄 → 橙 → 暗红 → 烟），x 通常是温度 / 寿命比例
//   erode(n, progress, soft)   噪声侵蚀：progress 0 → 1 时按噪声从低到高逐块消失（溶解、火焰舌、焦痕褪去）
//   erodeEdge(n, progress, w)  侵蚀前沿的一条亮边（烧穿边缘、火焰边缘的高温带）
//   fbm01(p, octaves)          0..1 分形噪声（mx_fractal_noise_float 的重映射）
//   facing() / fresnel(power)  朝向相机程度 / 边缘程度（球形能量体的体积感）
//   holdHue(c, k)              保色相的高光压缩 c / (max(c)·k + 1)（可选；HDR 核心不被色调映射洗成白，G6 §4.3）
// 用 uniform 驱动的时间一律是模拟时间（配方自己累加），不要用 TSL 的 time 节点（墙钟，破坏确定性）。
import { float, color, mix, clamp, smoothstep, normalView, mx_fractal_noise_float, max } from 'three/tsl';
import { HOLD_HUE_K } from './palette.js';

/**
 * 多色标渐变。stops = [[x, 0xRRGGBB], ...]（x 递增，颜色按 sRGB 写，three 的 color() 转线性）。
 * 逐段 mix：x 落在第 i 段时，前面各段的权重都是 1、后面都是 0，结果就是分段线性。
 */
export function colorRamp( x, stops ) {

	let out = color( stops[ 0 ][ 1 ] );
	for ( let i = 1; i < stops.length; i ++ ) {

		const x0 = stops[ i - 1 ][ 0 ], x1 = stops[ i ][ 0 ];
		const k = clamp( x.sub( x0 ).div( Math.max( 1e-6, x1 - x0 ) ), 0, 1 );
		out = mix( out, color( stops[ i ][ 1 ] ), k );

	}

	return out;

}

/** 0..1 分形噪声。p 是 vec3 节点。 */
export function fbm01( p, octaves = 3 ) {

	return mx_fractal_noise_float( p, octaves, 2.0, 0.5, 1.0 ).mul( 0.5 ).add( 0.5 ).clamp( 0, 1 );

}

/**
 * 噪声侵蚀遮罩：progress = 0 时全显、1 时全消；soft 是过渡带宽（0..1 噪声单位）。
 * 阈值先放宽 soft，使 progress 两端确实到 0 / 1。
 */
export function erode( n, progress, soft = 0.08 ) {

	const th = float( progress ).mul( 1 + 2 * soft ).sub( soft );
	return smoothstep( th.sub( soft ), th.add( soft ), n );

}

/** 侵蚀前沿的亮边：只在「刚好高于阈值」的窄带里为 1，用来给消散边缘加高温色。 */
export function erodeEdge( n, progress, width = 0.08, soft = 0.04 ) {

	const th = float( progress ).mul( 1 + 2 * soft ).sub( soft );
	const inside = smoothstep( th.sub( soft ), th.add( soft ), n );
	return inside.mul( float( 1 ).sub( smoothstep( th.add( soft ), th.add( soft + width ), n ) ) );

}

/** 朝向相机程度（球心 1、轮廓 0）。 */
export function facing() {

	return normalView.z.abs();

}

/** 边缘程度（轮廓 1、球心 0），power 越大边越窄。 */
export function fresnel( power = 2 ) {

	return float( 1 ).sub( normalView.z.abs() ).pow( power );

}

/**
 * 保色相的高光压缩（可选，E4）：c / (max(c.r, c.g, c.b) · k + 1)。三通道同除一个数，色相比例不变，越亮压得越多，
 * HDR 核心经 ACES 后不再洗成纯白。k 默认 0.22（G6 §4.3）。CPU 对照：palette.js holdHueValue。
 */
export function holdHue( c, k = HOLD_HUE_K ) {

	return c.div( max( c.r, max( c.g, c.b ) ).mul( k ).add( 1 ) );

}
