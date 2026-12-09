// envelope.js —— 分层时间曲线与色标渐变（纯函数，不依赖 three，可在 Node 里测）
//
// 一个配方由多层组成（核心 / 辉光 / 火花 / 烟 / 扭曲 / 光源 / 贴花），每层有自己的起止时刻和时间曲线，
// 层与层错峰：核心最先最短，辉光稍长，烟最晚最长（G2 §2.3 分层规律）。envelope() 用一组声明式参数描述一层：
//   delay   该层相对特效开始的延迟（秒）
//   attack  起势时长；0 = 一到 delay 就是峰值
//   hold    峰值保持时长
//   release 衰减时长；Infinity = 常亮层（由配方自己关）
//   peak    峰值（HDR 层可以 > 1）
//   attackEase / releaseEase  缓动名（见 EASE）或函数 x → y（0..1）
// ramp() / rampColor() 是 JS 侧的色标渐变，给每帧要更新的 uniform 用；着色器里的渐变见 fx-nodes.js 的 colorRamp。

export const EASE = Object.freeze( {
	linear: ( x ) => x,
	inQuad: ( x ) => x * x,
	outQuad: ( x ) => 1 - ( 1 - x ) * ( 1 - x ),
	inCubic: ( x ) => x * x * x,
	outCubic: ( x ) => 1 - Math.pow( 1 - x, 3 ),
	outExpo: ( x ) => ( x >= 1 ? 1 : 1 - Math.pow( 2, - 10 * x ) ),
	inExpo: ( x ) => ( x <= 0 ? 0 : Math.pow( 2, 10 * x - 10 ) ),
	smooth: ( x ) => x * x * ( 3 - 2 * x )
} );

function easeFn( e ) {

	if ( e === undefined || e === null ) return EASE.linear;
	if ( typeof e === 'function' ) return e;
	const f = EASE[ e ];
	if ( ! f ) throw new Error( `未知缓动：${e}` );
	return f;

}

const clamp01 = ( x ) => ( x < 0 ? 0 : x > 1 ? 1 : x );

/** 一层在时刻 t（秒，相对特效开始）的强度。 */
export function envelope( t, { delay = 0, attack = 0, hold = 0, release = 0, peak = 1, attackEase, releaseEase } = {} ) {

	const fa = easeFn( attackEase );
	const fr = easeFn( releaseEase );
	const x = t - delay;
	if ( x < 0 ) return 0;
	if ( x < attack ) return peak * fa( clamp01( x / attack ) );
	const y = x - attack;
	if ( y <= hold ) return peak;
	if ( release === Infinity ) return peak;
	const z = y - hold;
	if ( z >= release ) return 0;
	return peak * ( 1 - fr( clamp01( z / release ) ) );

}

/** 层的起止时刻：{ start, end, active(t) }。release = Infinity 时 end = Infinity。 */
export function layerSpan( { delay = 0, attack = 0, hold = 0, release = 0 } = {} ) {

	const start = delay;
	const end = delay + attack + hold + release;
	return { start, end, active: ( t ) => t >= start && t < end };

}

function lerpValue( a, b, k ) {

	if ( Array.isArray( a ) ) return a.map( ( v, i ) => v + ( b[ i ] - v ) * k );
	return a + ( b - a ) * k;

}

/** 分段线性：stops = [[x, value], ...]，x 递增；value 可以是数或等长数组。端点外夹住。 */
export function ramp( stops, x ) {

	for ( let i = 1; i < stops.length; i ++ ) {

		if ( stops[ i ][ 0 ] < stops[ i - 1 ][ 0 ] ) throw new Error( 'ramp 色标的 x 必须递增' );

	}

	if ( x <= stops[ 0 ][ 0 ] ) return lerpValue( stops[ 0 ][ 1 ], stops[ 0 ][ 1 ], 0 );
	const last = stops[ stops.length - 1 ];
	if ( x >= last[ 0 ] ) return lerpValue( last[ 1 ], last[ 1 ], 0 );
	for ( let i = 1; i < stops.length; i ++ ) {

		const [ x1, v1 ] = stops[ i ];
		if ( x <= x1 ) {

			const [ x0, v0 ] = stops[ i - 1 ];
			const k = x1 > x0 ? ( x - x0 ) / ( x1 - x0 ) : 1;
			return lerpValue( v0, v1, k );

		}

	}

	return lerpValue( last[ 1 ], last[ 1 ], 0 );

}

const srgbToLinear = ( c ) => ( c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ) );
const linearCache = new Map();

function hexToLinear( hex ) {

	let v = linearCache.get( hex );
	if ( ! v ) {

		v = [ ( hex >> 16 ) & 255, ( hex >> 8 ) & 255, hex & 255 ].map( ( c ) => srgbToLinear( c / 255 ) );
		linearCache.set( hex, v );

	}

	return v;

}

const linearStops = new WeakMap();

/** 色标渐变：stops = [[x, 0xRRGGBB(sRGB)], ...]，在线性空间插值，结果写进 out = [r, g, b] 并返回。 */
export function rampColor( stops, x, out = [ 0, 0, 0 ] ) {

	let lin = linearStops.get( stops );
	if ( ! lin ) {

		lin = stops.map( ( [ sx, hex ] ) => [ sx, hexToLinear( hex ) ] );
		linearStops.set( stops, lin );

	}

	const c = ramp( lin, x );
	out[ 0 ] = c[ 0 ];
	out[ 1 ] = c[ 1 ];
	out[ 2 ] = c[ 2 ];
	return out;

}
