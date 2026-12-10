// slash-core.js —— T1 三层刀光带与 M11 Smash 的画法参数和纯函数（不依赖 three，可在 Node 里测：tests/engine/d2.test.mjs）
//
// 配方本体在 T1-blade-slash.js / M11-smash.js（从这里再导出同名的量，调用方照旧从配方文件取）。

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const sstep = ( a, b, x ) => {

	const t = clamp01( ( x - a ) / ( b - a ) );
	return t * t * ( 3 - 2 * t );

};

// ---------------------------------------------------------------------------
// T1 / T1+ 三层刀光带
// ---------------------------------------------------------------------------

/**
 * 画法参数（看图定，暂定）。长度单位米；层宽、星芒、火花都乘 √power × 实例尺度，刀尖半径 radius 由调用方给（× 实例尺度）。
 *   windup / sweep / recover   起手、挥砍、收尾（秒）；ease 挥砍的缓动；windupBack 起手时先往挥砍方向探出去再拉回来的角度（度）
 *   subDeg     挥砍采样的补点间隔（度）。带宽在变的两头（起笔 0 … rise、收笔 fall … 1）用 subDegRise / subDegFall 加密，中间隔 subBlend 的进度平滑过渡到 subDeg：
 *              带子的每一格是两个三角形，贴图坐标在三角形里是线性的；带宽逐列在变（梯形）时，贴图里斜着走的边界（按年龄熄灭的那条边、深色区的边）
 *              在每一格里折一下，一列一个小齿。齿高 ≈ 相邻两列的带宽差的一半，所以带宽变得快的地方要把列加密到齿不足一个像素（第 6 版放大看到的）
 *   profile    沿弧的带宽：挥砍进度 0 → rise 从 0 长到满宽，fall → 1 再收到 0
 *   layers     三层：width 层宽；out 外沿比刀尖多出多少（负数 = 往里收，和层宽一样乘沿弧的带宽倍率）；life 每个点从画出来到熄灭（秒）；hdr 颜色倍数；bloom 写进 emissive 的倍率；
 *              inner 的外沿收在 gold 的里沿（out = −gold 的层宽）：两条加法带不叠在一起，任何一个像素上一刀最多两层（body + inner 或 body + gold）——
 *              三连时上一刀的带子还没熄，三层都从刀尖起算的话两刀交叠处是 6 层，超过 overdraw 预算（第 5 版实测）
 *              body 的 occlusion 是对背景的遮挡（预乘混合）、tail 是到寿命末的乘色
 *   tailOut    最后多少秒整体淡出
 *   glint      剑尖星芒：at 起手的多少比例处亮；life 秒；size 米（芒尖到芒尖）；tilt 斜十字的角度
 *   hitFlash   命中处的小十字闪（first / link；final 用 Smash 代替）：life 秒、size 米
 *   sparks     命中火花（high 档基数 count，按 role 的 sparks 倍率发）：沿刀的走向甩出去的细针
 *   light      命中瞬时光：intensity × 闪光放行 × 力量 × 尺度²
 *   roles      三种角色的手感建议值（hit 事件里带出去，顿帧和震屏由 game-hit-feel 一侧决定用不用）：
 *              hitStop 秒；shake × 力量；gain 亮度倍率；sparks 火花倍率；smash 出不出 Smash；chroma 色差脉冲强度（0 = 不发）
 */
export const SLASH = Object.freeze( {
	windup: 0.12, sweep: 0.18, recover: 0.1, sweepDeg: 190, ease: 'outCubic', windupBack: 14,
	subDeg: 4, subDegRise: 0.75, subDegFall: 1.5, subBlend: 0.1, // 挥砍采样的补点间隔（度）：带宽不变的中段 / 起笔段 / 收笔段；subBlend = 间隔过渡用的进度宽度（190° 一刀约 110 个点）
	profile: { rise: 0.18, fall: 0.72 },
	layers: {
		body: { width: 0.8, out: 0, life: 0.36, hdr: 1.0, bloom: 0.1, occlusion: 0.94, tail: [ 0.8, 0.86, 1.0 ] },
		inner: { width: 0.5, out: - 0.22, life: 0.26, hdr: 0.32, bloom: 0.5 },
		gold: { width: 0.22, out: 0.012, life: 0.18, hdr: 2.6, bloom: 0.7 }
	},
	tailOut: 0.08,
	glint: { at: 0.6, life: 0.09, size: 0.42, tilt: 0.5 },
	hitFlash: { life: 0.1, size: 0.8, tilt: 0.62 },
	sparks: { count: 12, life: [ 0.16, 0.38 ], speed: [ 6, 17 ], width: [ 0.02, 0.045 ], stretch: 0.03, cone: 0.6, damp: 5, gravity: 6 },
	light: { intensity: 4, distance: 4, color: 0xcfeaff, env: { attack: 0.01, hold: 0.02, release: 0.12, releaseEase: 'outQuad' } },
	roles: {
		first: { hitStop: 0.04, shake: 0.3, gain: 0.9, sparks: 0.6, smash: false, chroma: 0 },
		link: { hitStop: 0.012, shake: 0.12, gain: 1.0, sparks: 0.8, smash: false, chroma: 0 },
		final: { hitStop: 0.085, shake: 0.3, gain: 1.15, sparks: 1.6, smash: true, chroma: 0.4 }
	},
	chromaSeconds: 0.12
} );

/**
 * 带子的采样容量与细分段数：点已经按 0.75° … 4° 取在圆弧上（约 110 个），样条再把每一段分成 6（high）/ 4（med）/ 3（low）列。
 * high 档起笔段相邻两列的带宽差约 0.7%（终结击 1 m 宽的刀身上齿高约 3 mm，近景 720p 下不到一个像素）。
 */
export const SLASH_CAPACITY = 144;
export const SLASH_SUBDIVISIONS = Object.freeze( { high: 6, med: 4, low: 3 } );

/** 沿弧的带宽倍率 0..1：f 是挥砍进度（0 起刀、1 收刀）。两头是 0（尖），rise … fall 之间满宽。 */
export function slashProfile( f, { rise = SLASH.profile.rise, fall = SLASH.profile.fall } = SLASH.profile ) {

	const x = clamp01( f );
	return Math.pow( sstep( 0, rise, x ), 0.8 ) * Math.pow( 1 - sstep( fall, 1, x ), 0.9 );

}

/**
 * 挥砍进度 f 处补点的间隔（度）：起笔段（0 … rise）subDegRise、收笔段（fall … 1）subDegFall、中段 subDeg，两头各用 subBlend 的进度平滑过渡
 * （相邻两格的间隔比不超过约 1.3，样条细分不会在过渡处挤成一团）。
 */
export function slashStepDeg( f, K = SLASH ) {

	const P = K.profile, m = K.subBlend, x = Math.min( 1, Math.max( 0, f ) );
	const w0 = 1 - sstep( P.rise, P.rise + m, x ), w1 = sstep( P.fall - m, P.fall, x );
	return K.subDeg + ( K.subDegRise - K.subDeg ) * w0 + ( K.subDegFall - K.subDeg ) * w1;

}

/**
 * 这一步要补的点：刀从上一个写下的点（进度 f0）扫到 f，按 slashStepDeg 的间隔往前走，结果（挥砍进度，升序，最后一个 = f）写进 out，返回个数。
 * 离 f 不到 1.5 格时直接落在 f 上：最后一格是 0.5 … 1.5 格，带头总在刀现在的位置。spanDeg = 这一刀扫过的角度（度）。
 * out 放不下时（一步里要补的点比容量多，正常不会）把最后一个改成 f。f <= f0 时返回 0。
 */
export function slashSteps( f0, f, spanDeg, out, K = SLASH ) {

	if ( ! ( f > f0 ) || ! ( spanDeg > 0 ) ) return 0;
	let n = 0;
	for ( let fa = f0; n < out.length; ) {

		const st = slashStepDeg( fa, K ) / spanDeg;
		fa = f - fa <= 1.5 * st ? f : fa + st;
		out[ n ++ ] = fa;
		if ( fa >= f ) break;

	}

	out[ n - 1 ] = f;
	return n;

}

/**
 * 命中时刻：point（世界坐标 {x, y, z}）在挥砍平面里的方位角落在 from … to 之间时，返回刀扫到那个角度的时刻 { t, angle }（挥砍段内二分）；
 * 不在这一刀扫过的范围里返回 null（挥空，不发 hit）。swing 是 swingSampler 的返回值，timing = { windup, sweep }。
 */
export function swingHit( swing, point, { windup, sweep } ) {

	const { center: c, u: U, v: V } = swing.basis;
	const dx = point.x - c[ 0 ], dy = point.y - c[ 1 ], dz = point.z - c[ 2 ];
	const raw = Math.atan2( dx * V[ 0 ] + dy * V[ 1 ] + dz * V[ 2 ], dx * U[ 0 ] + dy * U[ 1 ] + dz * U[ 2 ] ) * 180 / Math.PI;
	const lo = Math.min( swing.from, swing.to ), hi = Math.max( swing.from, swing.to );
	let angle = null;
	for ( let k = - 2; k <= 2; k ++ ) {

		const a = raw + 360 * k;
		if ( a > lo && a < hi ) angle = a;

	}

	if ( angle === null ) return null;
	// angleAt 在挥砍段单调，二分
	let a = windup, b = windup + sweep;
	for ( let i = 0; i < 40; i ++ ) {

		const m = ( a + b ) / 2;
		if ( ( swing.angleAt( m ) - angle ) * swing.dir < 0 ) a = m;
		else b = m;

	}

	return { t: ( a + b ) / 2, angle };

}

// ---------------------------------------------------------------------------
// M11 Smash 爆点
// ---------------------------------------------------------------------------

/**
 * 画法参数（看图定，暂定）。长度单位是面片边长的一半（面片边长 = size 米 × √power × 实例尺度）。
 *   size       面片边长（米）
 *   petals     花瓣片数；life 花瓣从飞出到缩没（秒，sparks 时钟）
 *   petal      len / width 花瓣最大时的半长、半宽；from / travel 花瓣中心离爆心的起点与一路往外走的距离；jitter 方向的随机偏转（占一格的比例）
 *   ring       life 白环寿命（秒，core 时钟）；radius 环长到多大；width 刚出来时的半宽；white 寿命的头多少比例是白的（之后转本色）
 *   star       life 四角星寿命（秒，core 时钟）；size 最大时芒尖离中心多远；tilt 转成斜十字的角度（弧度）
 *   gain       亮度倍数（> 1 的部分进选择性 bloom）；occlusion 不透明度（预乘混合里对背景的遮挡）
 */
export const SMASH = Object.freeze( {
	size: 2.3, petals: 6, life: 0.5,
	petal: { len: 0.3, width: 0.055, from: 0.24, travel: 0.52, jitter: 0.38 },
	ring: { life: 0.2, radius: 0.84, width: 0.05, white: 0.3 },
	star: { life: 0.12, size: 0.66, tilt: 0.6 },
	gain: 1.3, occlusion: 0.92
} );

/** 花瓣在寿命比例 x 处的大小 0..1：很快长满（x ≈ 0.3）、之后慢慢缩没。tslfx 是 2t(1 − t)，这里把时间轴先开 0.6 次方，峰值提前。 */
export function petalSize( x ) {

	const g = Math.pow( clamp01( x ), 0.6 );
	return 4 * g * ( 1 - g );

}
