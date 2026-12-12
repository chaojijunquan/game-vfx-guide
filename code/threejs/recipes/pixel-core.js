// pixel-core.js —— D7「像素冲刺斩」的纯函数与常数（不依赖 three，可在 Node 里测：tests/engine/d7.test.mjs）
//
// 配方编号（source-notes/vfx-matrix.md 第 6 节）：
//   X03 亮度 → 色阶 + Bayer：lv = floor(l·n + (bayer − 0.5)·dither)（codex pxfx.js:468-479 的公式，自写）
//   X05 色相偏移色阶：暗部混 COOL、亮部混 WARM / HOT，发光色阶没有近黑档（codex glowRamp 的档位比例，自写）
//   X07 时间步进 floor(t·fps) / fps：特效 30 fps、姿势 12 fps
//   X08 加法发光残影：每 1/30 s 记一个、最多 7 个（low 3 个）、寿命 0.16 s、强度 0.5·(1 − age / life)（pixelfx act.js:166, 332-345 的数值）
//   X09 新月刀光：宽度 W·sin(π·v^2.2)^0.6，sweep 0.06 / hold 0.06 / trail 0.24 s（pixelfx sword-slash.js:102 的数值；那个文件头注明改编自
//       Hugo Duprez 的 slash，MIT —— 这里只用公式与时长，没有拷代码）
// 出处摘要：source-notes/research/digests/G1-pixel.md §1.1、§1.5、§3.1（S1-c 3D 低分辨率：240×150 / 30 fps / 抖动 0.55 / 无描边、边缘压暗 / 6–7 档）。

/** 4×4 Bayer 表（pixelfx painter.js / codex 同一张）。阈值 = (v + 0.5) / 16。 */
export const BAYER4 = Object.freeze( [ 0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5 ] );

/** 像素坐标 (x, y) 的 Bayer 阈值 0..1。 */
export function bayerAt( x, y ) {

	return ( BAYER4[ ( ( y & 3 ) << 2 ) | ( x & 3 ) ] + 0.5 ) / 16;

}

/** 2×2 Bayer 的解析式（着色器里用：b4 = 4·b2(x & 1, y & 1) + b2((x >> 1) & 1, (y >> 1) & 1)，与 BAYER4 逐项相同）。 */
export function bayer2( x, y ) {

	return 2 * x + 3 * y - 4 * x * y;

}

/** S1-c 3D 低分辨率的管线与风格参数（设计书 §3.2 D7 行；G1 §3.1）。 */
export const PIXEL_STYLE = Object.freeze( {
	pixelSize: 4, // X01 pixelationPass：960 × 540 → 240 × 135（场景像素 1/16）
	fps: 30, // X07 特效步进
	poseFps: 12, // 姿势步进
	dither: 0.55, // X03 抖动强度
	levels: 6, // X05 发光色阶档数
	depthEdge: 0.4, // 边缘压暗（S1-c 无描边、边缘压暗；PixelationPassNode 的深度边）
	normalEdge: 0 // 不开法线边：特效片元也写 normal 附件（加法混合），开了会在特效轮廓上描出亮边
} );

/** X07：按 fps 步进的时刻（加 1e-6 防 1/60 累加误差把整格吃掉）。 */
export function frameTime( t, fps ) {

	return Math.floor( t * fps + 1e-6 ) / fps;

}

/** X03：亮度 l（0..1）→ 色阶档位（-1 = 不画，0..n−1）。 */
export function rampLevel( l, n, bayer, dither ) {

	if ( ! ( l > 0 ) ) return - 1;
	return Math.min( n - 1, Math.floor( l * n + ( bayer - 0.5 ) * dither ) );

}

// X05：暗部偏冷、亮部偏暖（G1 §1.5 codex glowRamp 的混色比例）
export const RAMP_COOL = Object.freeze( [ 46, 38, 84 ] );
export const RAMP_WARM = Object.freeze( [ 255, 232, 180 ] );
export const RAMP_HOT = Object.freeze( [ 255, 252, 238 ] );

const rgbOf = ( hex ) => [ ( hex >> 16 ) & 255, ( hex >> 8 ) & 255, hex & 255 ];
const hexOf = ( c ) => ( Math.round( c[ 0 ] ) << 16 ) | ( Math.round( c[ 1 ] ) << 8 ) | Math.round( c[ 2 ] );
const mix3 = ( a, b, t ) => [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t, a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * t ];
const mul3 = ( a, k ) => [ Math.min( 255, a[ 0 ] * k ), Math.min( 255, a[ 1 ] * k ), Math.min( 255, a[ 2 ] * k ) ];

/** X05 发光色阶（6 档，sRGB 十六进制）：[c×0.58 混冷 18%, c×0.8 混冷 6%, c, c 混暖 40%, c 混热白 72%, 热白]。没有近黑档（淡出时不成脏光晕）。 */
export function glowRamp( hex ) {

	const c = rgbOf( hex );
	return Object.freeze( [
		hexOf( mix3( mul3( c, 0.58 ), RAMP_COOL, 0.18 ) ),
		hexOf( mix3( mul3( c, 0.8 ), RAMP_COOL, 0.06 ) ),
		hexOf( c ),
		hexOf( mix3( c, RAMP_WARM, 0.4 ) ),
		hexOf( mix3( c, RAMP_HOT, 0.72 ) ),
		hexOf( RAMP_HOT )
	] );

}

/** sRGB 十六进制 → WCAG 相对亮度。 */
export function relLum( hex ) {

	const f = ( v ) => {

		const x = v / 255;
		return x <= 0.04045 ? x / 12.92 : Math.pow( ( x + 0.055 ) / 1.055, 2.4 );

	};

	const [ r, g, b ] = rgbOf( hex );
	return 0.2126 * f( r ) + 0.7152 * f( g ) + 0.0722 * f( b );

}

/** D7 的主色：冷钢青（刀光、残影同一条色阶）。暗部混冷紫，亮部收在暖白。 */
export const D7_MAIN = 0x4aa8ff;
export const D7_RAMP = glowRamp( D7_MAIN );

// ---- X09 新月刀光 ----

/** 刀光参数。角度在刀光平面里量：0 = 冲刺方向（屏幕右），π/2 = 正上方；from → to 顺时针挥（上后 → 下前）。 */
export const SLASH = Object.freeze( {
	sweep: 0.06, hold: 0.06, trail: 0.24, // G1 §1.1 sword-slash.js:102
	radius: 0.86, // 主弧半径（米，× 实例 scale）
	width: 0.22, // 主弧最宽处（米）
	echo: Object.freeze( { lag: 0.017, radius: 0.67, width: 0.055 } ), // 细回声弧：晚 0.017 s、在里圈（G1 §1.1）
	from: 140 * Math.PI / 180,
	to: - 35 * Math.PI / 180,
	center: Object.freeze( [ 0.3, 1.08 ] ), // 弧心相对角色脚下：沿冲刺方向前移、离地高（最低点 1.08 − 0.86·sin 35° = 0.59 m，不碰地面）
	glint: Object.freeze( { from: 0.036, life: 0.22, size: 3 } ), // 刀尖高光：0.6 × sweep 起亮、持续 0.22 s，半径 3 美术像素（G1 §1.1）
	gain: 1.0
} );

/** X09 宽度剖面：v = 沿弧从尾（0）到头（1），W·sin(π·v^2.2)^0.6；两头收尖，最宽处在 v ≈ 0.73。 */
export function crescentWidth( v, W = 1 ) {

	const x = Math.min( 1, Math.max( 0, v ) );
	return W * Math.pow( Math.max( 0, Math.sin( Math.PI * Math.pow( x, 2.2 ) ) ), 0.6 );

}

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const outCubic = ( x ) => 1 - Math.pow( 1 - clamp01( x ), 3 );
const inQuad = ( x ) => clamp01( x ) * clamp01( x );

/**
 * 刀光在 t（秒，从挥刀起，已按 30 fps 步进）的状态：head / tail = 头、尾的角度（弧度），k = 亮度系数（按年龄降档），
 * cut = 尾部抖动淡出的阈值抬升（0..1，trail 段笔画断开用），phase = 'sweep' | 'hold' | 'trail' | 'done'。
 * sweep：头从 from 挥到 to（快进慢出），尾停在 from；hold：整弧满亮；trail：尾追向头（先慢后快），亮度一档档降，笔画从尾部断开消失。
 */
export function slashState( t, S = SLASH ) {

	const span = S.to - S.from;
	if ( t < 0 ) return { head: S.from, tail: S.from, k: 0, cut: 1, phase: 'idle' };
	if ( t < S.sweep ) return { head: S.from + span * outCubic( t / S.sweep ), tail: S.from, k: 1, cut: 0, phase: 'sweep' };
	if ( t < S.sweep + S.hold ) return { head: S.to, tail: S.from, k: 1, cut: 0, phase: 'hold' };
	const x = ( t - S.sweep - S.hold ) / S.trail;
	if ( x >= 1 ) return { head: S.to, tail: S.to, k: 0, cut: 1, phase: 'done' };
	return { head: S.to, tail: S.from + span * inQuad( x ) * 0.85, k: 1 - x, cut: x, phase: 'trail' };

}

/** 刀光总长（秒）。 */
export const SLASH_LIFE = SLASH.sweep + SLASH.hold + SLASH.trail;

// ---- X08 残影 ----

export const GHOST = Object.freeze( {
	every: 1 / 30, // 每 1/30 s 记一个（G1 §1.1 act.js）
	max: 7, // 最多 7 个
	maxLow: 3, // low 档 3 个（设计书 §3.2 D7 行）
	life: 0.16, // 寿命
	peak: 0.5, // 强度 0.5 × (1 − age / life)
	minGap: 0.4, // 两个残影的落点至少隔开这么远（米）：冲刺收尾那几步走得少，不让残影叠成一摞（自定）
	minGapLow: 0.75 // low 档隔得更开：残影之间不重叠，overdraw 只剩单个残影自身的叠层（实测 0.4 时 low 档第 N 高像素 3 层，顶到上限）
} );

/** 各档残影落点的最小间距（米）。 */
export function ghostGap( tier, G = GHOST ) {

	return tier === 'low' ? G.minGapLow : G.minGap;

}

/** X08 残影强度：0.5·(1 − age / life)，age < 0 或 >= life 为 0。 */
export function ghostIntensity( age, G = GHOST ) {

	if ( ! ( age >= 0 ) || age >= G.life ) return 0;
	return G.peak * ( 1 - age / G.life );

}

/** 各档残影上限。 */
export function ghostCap( tier, G = GHOST ) {

	return tier === 'low' ? G.maxLow : G.max;

}

// ---- 冲刺节拍（一次释放，从施放起的秒数）----

/**
 * windup 起手蹲身（姿势 12 fps）→ dash 冲刺 0.16 s（位置 30 fps 步进、快进慢出）→ 冲刺最后 0.06 s 挥刀（sweep），挥完那一刻命中（hit）→
 * hold → trail → 收招，0.5 s 后退步回原位（1.2 s）。连放（gap）时不蹲身（windup 0）。
 * N10 位移 1.4–2.3 s（施放 → 回到原位 1.94 s）；N5 刀光 sweep / hold / trail 0.06 / 0.06 / 0.24；N1 命中 0.3–0.9 s（火花最长 0.4 s）。
 */
export const DASH = Object.freeze( {
	windup: 0.24,
	dash: 0.16,
	distance: 2.6, // 冲刺距离（米）
	stopShort: 1.15, // 停在木桩前多远（米）
	follow: 0.5, // 收招姿势停留（从冲刺开始算）
	back: 1.2, // 退步回原位（慢走回去：亮场近景里深色身体快速平移本身就是一次亮度跳变，见 heroVisible）
	cycle: 2.0, // 每轮 2.0 s
	hit: Object.freeze( { power: 1.2, shake: 0.7, hitStop: 0.17 } ), // G1 §3.1 N10 dash-strike：顿帧 0.17 s、3 px 震屏 0.26 s（只发事件）
	sparks: Object.freeze( { high: 15, med: 12, low: 9 } ), // N1：9–15 颗 1–2 px 火花（vfx-matrix S1 N1）
	sparkLife: 0.4,
	starLife: 2 / 30, // 局部白主帧：2 帧（30 fps）
	dustLife: 0.45
} );

/** 一次释放的关键时刻（秒，从施放起）。windup 可改（连放 0）。 */
export function dashTimes( windup = DASH.windup ) {

	const d0 = windup, d1 = windup + DASH.dash;
	const slash = d1 - SLASH.sweep;
	return Object.freeze( {
		cast: 0, dash: d0, stop: d1, slash, hit: d1, trailEnd: slash + SLASH_LIFE,
		sparksEnd: d1 + DASH.sparkLife, end: Math.max( slash + SLASH_LIFE, d1 + DASH.sparkLife, d0 + DASH.dustLife ),
		backFrom: d0 + DASH.follow, home: d0 + DASH.follow + DASH.back
	} );

}

/** 冲刺进度 0..1（t 从施放起；位置按 30 fps 步进、快进慢出 outQuad）。退步段倒着走回 0。 */
export function dashProgress( t, windup = DASH.windup, fps = PIXEL_STYLE.fps ) {

	const T = dashTimes( windup );
	const s = frameTime( t, fps );
	if ( s < T.dash ) return 0;
	if ( s < T.stop ) {

		const x = ( s - T.dash ) / DASH.dash;
		return 1 - ( 1 - x ) * ( 1 - x );

	}

	if ( s < T.backFrom ) return 1;
	if ( s < T.home ) {

		const x = ( s - T.backFrom ) / DASH.back;
		return 1 - x * x * ( 3 - 2 * x );

	}

	return 0;

}

/** 姿势表（下标）：idle 站立 / windup 蹲身拉刀 / dash 前冲 / slash 挥出 / follow 收刀 / back 退步。 */
/**
 * 闪步斩：冲刺那 0.16 s 和命中那一帧（含顿帧：本体时钟停在命中时刻）本体不画，只留残影标出路径；命中后下一步本体落定。
 * 本体是深色的大块：30 fps 步进一帧挪 0.55 m，亮场近景里前沿变暗、后沿变亮同时发生，每次冲刺记 2 次闪光；
 * 本体在命中那一帧出现时，又和挥满的刀光（往亮跳）落在同一块区域，主导方向来回翻，偶尔一秒记 2 次（都是实测）。
 */
export function heroVisible( t, windup = DASH.windup, fps = PIXEL_STYLE.fps ) {

	const T = dashTimes( windup );
	const s = frameTime( t, fps );
	return ! ( s >= T.dash - 1e-9 && s <= T.hit + 1e-9 );

}

export const POSES = Object.freeze( [ 'idle', 'windup', 'dash', 'slash', 'follow', 'back' ] );

/** t 时刻的姿势（12 fps 步进）。 */
export function poseAt( t, windup = DASH.windup, fps = PIXEL_STYLE.poseFps ) {

	const T = dashTimes( windup );
	const s = frameTime( t, fps );
	if ( s < 0 ) return 0;
	if ( s < T.dash ) return windup > 0 && s >= 1 / fps ? 1 : ( windup > 0 ? 0 : 2 );
	if ( s < T.slash ) return 2;
	if ( s < T.hit + 0.12 ) return 3;
	if ( s < T.backFrom ) return 4;
	if ( s < T.home ) return 5;
	return 0;

}

/** 连放间隔（?gap=秒）：没给或不是数 → 0（不连放）；夹到 0.25–4 s。 */
export function dashGap( v ) {

	if ( v === null || v === undefined || v === '' ) return 0;
	const x = Number( v );
	if ( ! Number.isFinite( x ) || x <= 0 ) return 0;
	return Math.min( 4, Math.max( 0.25, x ) );

}

/** 闪光：整招一次申请 3 份（Director 的 1 秒窗口一共 3 个名额）→ 1 秒里最多放行 1 发（设计书 §3.2 D7 行：闪光 <= 1 次 / 秒）。 */
export const DASH_FLASH_UNITS = 3;

/** 场景受光（Director.ambientLight().lum）→ 0 暗场 .. 1 正午（与 shield-core.js sceneLit 同一条曲线）。 */
export function sceneLit( lum ) {

	if ( lum === null || lum === undefined ) return 0;
	const x = clamp01( ( lum - 0.18 ) / ( 0.5 - 0.18 ) );
	return x * x * ( 3 - 2 * x );

}

// ---- X01 像素格对齐（相机平移时不游动）----

/** 焦平面上一个低分辨率像素的世界尺寸（米）：视野高 2·d·tan(fov / 2) ÷ 低分辨率高。 */
export function pixelWorldSize( distance, fovDeg, lowHeight ) {

	return 2 * distance * Math.tan( fovDeg * Math.PI / 360 ) / Math.max( 1, lowHeight );

}

/** 把相机沿自己的右 / 上轴的坐标 a 吸到 s 的整数倍，返回要加的偏移（|偏移| <= s / 2）。 */
export function snapOffset( a, s ) {

	if ( ! ( s > 0 ) ) return 0;
	return Math.round( a / s ) * s - a;

}
