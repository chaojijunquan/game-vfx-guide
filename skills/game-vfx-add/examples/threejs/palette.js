// palette.js —— 元素调色板与七个色槽（纯 JS，可在 Node 里测：tests/engine/palette.test.mjs）
//
// 七个槽（G6 §3.1「先对齐色槽」）：core 近白 · hi 高光 · main 本色 · deep 深色 · accent 暗色（色带末档）· dim 暗底 · smoke 烟。
//   core / main / accent / smoke 照抄 source-notes/vfx-matrix.md §5（G6 §3.1 取值表）；
//   hi / deep / dim 是派生槽，公式照 G6 §3.1【自定】，在 sRGB 十六进制上逐通道算、四舍六入五成双（G6 表里的值就是这样算出来的）：
//     hi   = mix(core, main, 0.4)
//     deep = mix(main, accent, 0.5)
//     dim  = accent × 0.25
// 注意：矩阵的 accent 是最暗的一档（色带末档），maneki 配方里的 accent 是更亮的高光（对应这里的 hi），不要互填（G6 §3.1）。
// light 的 accent 相对 main 亮度 42%，超过 §3.0 第 4 条的 40%，色带末档改用 accent × 0.8（rampEnd('light')）。
// 颜色都是 sRGB 十六进制整数；进 TSL 用 three 的 color(hex)（转线性），进 JS 插值用 envelope.js 的 rampColor / colorKeys。

/** 矩阵 §5 的四个基础槽（sRGB）。smoke 为 null 的元素没有烟（冰、雷、风、水、光、奥术）。 */
export const ELEMENT_BASE = Object.freeze( {
	fire: Object.freeze( { core: 0xfff4d6, main: 0xff7a1a, accent: 0xb3200a, smoke: 0x241a16 } ),
	ice: Object.freeze( { core: 0xf2fbff, main: 0x5cc8ff, accent: 0x1a4fd1, smoke: null } ),
	thunder: Object.freeze( { core: 0xf6f4ff, main: 0x8f7bff, accent: 0x3a2bd8, smoke: null } ),
	wind: Object.freeze( { core: 0xf4fff8, main: 0x7dffc4, accent: 0x14a07a, smoke: null } ),
	earth: Object.freeze( { core: 0xfff0d0, main: 0xd99a4e, accent: 0x6b3d17, smoke: 0x3a2d22 } ),
	water: Object.freeze( { core: 0xeafcff, main: 0x3fb8ff, accent: 0x0b4fa0, smoke: null } ),
	light: Object.freeze( { core: 0xffffff, main: 0xffe17a, accent: 0xd18a1f, smoke: null } ),
	dark: Object.freeze( { core: 0xf0d8ff, main: 0x9b3dff, accent: 0x2a0850, smoke: 0x0d0612 } ),
	poison: Object.freeze( { core: 0xd6f25a, main: 0x6fae12, accent: 0x3a0b4a, smoke: 0x11160a } ),
	arcane: Object.freeze( { core: 0xfff0ff, main: 0xff5ce1, accent: 0x5b1fd6, smoke: null } ),
	physical: Object.freeze( { core: 0xf2f6ff, main: 0xa9b8cc, accent: 0x4a5566, smoke: 0x2c2c30 } )
} );

/** 派生槽系数（G6 §3.1，自定）。 */
export const SLOT_FORMULA = Object.freeze( { hiMix: 0.4, deepMix: 0.5, dimScale: 0.25, lightRampEnd: 0.8 } );

/** 四舍六入五成双（Python round 的口径；G6 §3.1 的表按它算）。 */
function roundHalfEven( x ) {

	const f = Math.floor( x );
	const d = x - f;
	if ( Math.abs( d - 0.5 ) < 1e-9 ) return f % 2 === 0 ? f : f + 1;
	return Math.round( x );

}

const ch = ( c, s ) => ( c >> s ) & 255;
const pack = ( r, g, b ) => ( r << 16 ) | ( g << 8 ) | b;
const clamp8 = ( v ) => Math.min( 255, Math.max( 0, v ) );

/** 逐通道 a + (b − a)·k（sRGB 整数通道上算，结果舍入）。 */
export function mixHex( a, b, k ) {

	const m = ( s ) => clamp8( roundHalfEven( ch( a, s ) + ( ch( b, s ) - ch( a, s ) ) * k ) );
	return pack( m( 16 ), m( 8 ), m( 0 ) );

}

/** 逐通道 × k。 */
export function scaleHex( a, k ) {

	const m = ( s ) => clamp8( roundHalfEven( ch( a, s ) * k ) );
	return pack( m( 16 ), m( 8 ), m( 0 ) );

}

/** 0xRRGGBB → '#rrggbb'。 */
export function hex( c ) {

	return '#' + c.toString( 16 ).padStart( 6, '0' );

}

/** 由 { core, main, accent } 算出 { hi, deep, dim }。 */
export function deriveSlots( { core, main, accent } ) {

	return {
		hi: mixHex( core, main, SLOT_FORMULA.hiMix ),
		deep: mixHex( main, accent, SLOT_FORMULA.deepMix ),
		dim: scaleHex( accent, SLOT_FORMULA.dimScale )
	};

}

/** 十一个元素的七个槽（冻结）。 */
export const PALETTE = Object.freeze( Object.fromEntries( Object.entries( ELEMENT_BASE ).map( ( [ el, b ] ) => {

	const d = deriveSlots( b );
	return [ el, Object.freeze( { core: b.core, hi: d.hi, main: b.main, deep: d.deep, accent: b.accent, dim: d.dim, smoke: b.smoke } ) ];

} ) ) );

/** 色带末档：一般就是 accent；light 用 accent × 0.8（亮度压到本色 40% 以内）。 */
export function rampEnd( element ) {

	const p = PALETTE[ element ];
	if ( ! p ) throw new Error( '未知元素：' + element );
	return element === 'light' ? scaleHex( p.accent, SLOT_FORMULA.lightRampEnd ) : p.accent;

}

/**
 * 元素色带（给 fx-nodes.js 的 colorRamp / particle-shade 的 ramp 用）：core@0 → hi@0.15 → main@0.4 → deep@0.65 → 末档@0.85
 * （停靠点位置照 G6 §4.2 TK22【自定】）。返回 [[x, 0xRRGGBB], …]。
 */
export function elementRamp( element ) {

	const p = PALETTE[ element ];
	if ( ! p ) throw new Error( '未知元素：' + element );
	return [ [ 0, p.core ], [ 0.15, p.hi ], [ 0.4, p.main ], [ 0.65, p.deep ], [ 0.85, rampEnd( element ) ] ];

}

/** 保色相高光压缩的系数（G6 §4.3）。 */
export const HOLD_HUE_K = 0.22;

/** holdHue 的 CPU 版（单测与离线计算）：rgb / (max(rgb) · k + 1)。 */
export function holdHueValue( rgb, k = HOLD_HUE_K ) {

	const d = Math.max( rgb[ 0 ], rgb[ 1 ], rgb[ 2 ] ) * k + 1;
	return [ rgb[ 0 ] / d, rgb[ 1 ] / d, rgb[ 2 ] / d ];

}
