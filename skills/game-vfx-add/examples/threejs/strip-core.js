// strip-core.js —— 条带（尾迹带、刀光带）的纯逻辑，不依赖 three，node 单测直接跑（tests/engine/eng3.test.mjs；P2C-ENG-3）
//
// 两种条带：
//   尾迹带（trail）—— quarks RenderMode.Trail：每颗粒子在每个固定步记一个点（位置、宽、色），K01 trailSystem() 建；
//                     这里给长度换算 trailLengthSteps 与沿带长的宽度 / 透明度曲线 TrailShape（quarks 行为）。
//   刀光带（ribbon）—— ribbon.js 的 BladeRibbon：配方每个固定步给两个采样点（刀根、刀尖），这里给环形缓冲 RibbonRing、
//                     Catmull-Rom 细分 subdivideRibbon、按年龄的宽度 / 透明度曲线 evalKeys、UV 公式 ribbonUV，
//                     以及「起手 → 挥砍 sweep 角 → 收尾」的采样点驱动 swingSampler。
// 曲线 keys 一律是 [[t, v], …]（t 从 0 递增到 1，分段线性）；数 v 是常数曲线的简写。着色器（ribbon.js keysNode）用同一个公式。

/** 固定步频率（Director 缺省 fixedStep = 1/60）：尾迹长度按秒换段数、挥砍采样的前后各多采一步都按它。 */
export const STRIP_STEP_HZ = 60;

/** 刀光带细分段数的缺省值（相邻两个采样点之间插几段）：high / med / low。暂定：190° / 0.18 s 的挥砍起手每步约 53°，high 8 段后每段约 7°。 */
export const RIBBON_SUBDIVISIONS = Object.freeze( { high: 8, med: 5, low: 3 } );

/** 数字档位简写的降档比例：subdivisions: n → { high: n, med: round(n × 0.6), low: round(n × 0.35) }（至少 1）。暂定。 */
export const RIBBON_TIER_SCALE = Object.freeze( { high: 1, med: 0.6, low: 0.35 } );

// ---------------------------------------------------------------------------
// 曲线
// ---------------------------------------------------------------------------

/** keys 校验 + 冻结：数 → [[0, v], [1, v]]；数组要从 t = 0 起、t 递增、到 t = 1 止，v 都是有限数。 */
export function normKeys( keys, name = 'keys' ) {

	if ( typeof keys === 'number' ) {

		if ( ! Number.isFinite( keys ) ) throw new Error( `${name}：要是有限数或 [[t, v], …]` );
		return Object.freeze( [ Object.freeze( [ 0, keys ] ), Object.freeze( [ 1, keys ] ) ] );

	}

	if ( ! Array.isArray( keys ) || keys.length < 2 ) throw new Error( `${name}：要 [[0, v0], …, [1, vn]]，至少两个点` );
	for ( let i = 0; i < keys.length; i ++ ) {

		const k = keys[ i ];
		if ( ! Array.isArray( k ) || k.length !== 2 || ! Number.isFinite( k[ 0 ] ) || ! Number.isFinite( k[ 1 ] ) ) throw new Error( `${name}：第 ${i} 个点要是 [t, v]` );
		if ( i > 0 && ! ( k[ 0 ] > keys[ i - 1 ][ 0 ] ) ) throw new Error( `${name}：t 必须递增` );

	}

	if ( keys[ 0 ][ 0 ] !== 0 || keys[ keys.length - 1 ][ 0 ] !== 1 ) throw new Error( `${name}：t 要从 0 起、到 1 止` );
	return Object.freeze( keys.map( ( k ) => Object.freeze( [ k[ 0 ], k[ 1 ] ] ) ) );

}

/**
 * 分段线性求值（x 夹在 0..1）：v0 + Σ (v[i+1] − v[i]) × clamp((x − t[i]) / (t[i+1] − t[i]), 0, 1)。
 * 着色器里的 keysNode 是同一个式子（每段一个夹紧的斜坡相加），两边逐值一致。
 */
export function evalKeys( keys, x ) {

	let v = keys[ 0 ][ 1 ];
	for ( let i = 0; i < keys.length - 1; i ++ ) {

		const t0 = keys[ i ][ 0 ], t1 = keys[ i + 1 ][ 0 ];
		const s = Math.min( 1, Math.max( 0, ( x - t0 ) / ( t1 - t0 ) ) );
		v += ( keys[ i + 1 ][ 1 ] - keys[ i ][ 1 ] ) * s;

	}

	return v;

}

// ---------------------------------------------------------------------------
// 刀光带：环形缓冲
// ---------------------------------------------------------------------------

const STRIDE = 7; // 刀根 xyz、刀尖 xyz、出生时刻

/**
 * 采样点环形缓冲：容量固定（不随挥砍长度分配），满了覆盖最老的。i = 0 是最老的、count − 1 是最新的。
 * 统计：head（最新一个的物理槽位）、wraps（写指针绕回 0 的次数）、dropped（被覆盖掉的采样数）—— clear() 清零。
 */
export class RibbonRing {

	constructor( capacity ) {

		if ( ! ( capacity >= 2 ) ) throw new Error( 'RibbonRing：capacity 要 >= 2' );
		this.capacity = capacity | 0;
		this.data = new Float64Array( this.capacity * STRIDE );
		this.clear();

	}

	clear() {

		this.start = 0;
		this.count = 0;
		this.head = - 1;
		this.wraps = 0;
		this.dropped = 0;
		this.pushes = 0;

	}

	/** 物理槽位：第 i 老的采样。 */
	slot( i ) {

		return ( this.start + i ) % this.capacity;

	}

	/** 写一个采样（root / tip 是 {x, y, z}）。 */
	push( root, tip, birth ) {

		const cap = this.capacity;
		const k = ( this.start + this.count ) % cap;
		if ( this.count === cap ) {

			this.start = ( this.start + 1 ) % cap; // 满了：覆盖最老的
			this.dropped ++;

		} else this.count ++;

		if ( this.pushes > 0 && k === 0 ) this.wraps ++;
		this.pushes ++;
		this.head = k;
		const d = this.data, o = k * STRIDE;
		d[ o ] = root.x; d[ o + 1 ] = root.y; d[ o + 2 ] = root.z;
		d[ o + 3 ] = tip.x; d[ o + 4 ] = tip.y; d[ o + 5 ] = tip.z;
		d[ o + 6 ] = birth;

	}

	birth( i ) {

		return this.data[ this.slot( i ) * STRIDE + 6 ];

	}

	/** 第 i 老的采样的刀根（edge = 0）或刀尖（edge = 1）写进 out（{x, y, z}）。 */
	point( i, edge, out ) {

		const o = this.slot( i ) * STRIDE + edge * 3, d = this.data;
		out.x = d[ o ]; out.y = d[ o + 1 ]; out.z = d[ o + 2 ];
		return out;

	}

	/**
	 * 去掉过了寿命的老采样：倒数第二老的也过了寿命才删最老的（留一个已过寿命的点，淡出曲线在带尾正好走到头）；
	 * 最新的也过了寿命 → 全清。返回删掉几个。
	 */
	trim( now, life ) {

		let n = 0;
		while ( this.count >= 2 && now - this.birth( 1 ) >= life ) {

			this.start = ( this.start + 1 ) % this.capacity;
			this.count --;
			n ++;

		}

		if ( this.count >= 1 && now - this.birth( this.count - 1 ) >= life ) {

			n += this.count;
			this.start = ( this.start + this.count ) % this.capacity;
			this.count = 0;

		}

		return n;

	}

}

// ---------------------------------------------------------------------------
// 刀光带：Catmull-Rom 细分
// ---------------------------------------------------------------------------

const KNOT_EPS = 1e-6;
const P = new Float64Array( 12 ); // 一条边的四个控制点（P0..P3 的 xyz）

function loadEdge( ring, i, edge ) {

	// P1 = 第 i 个、P2 = 第 i + 1 个。两端没有邻点时外推补一个：有三个点按二次外推（P0 = 3·P1 − 3·P2 + P3，
	// 挥砍这种圆弧运动外推出来的点贴着圆，首尾两段不会被拉成直弦），只有两个点时按反射（P0 = 2·P1 − P2）
	const n = ring.count, d = ring.data;
	const at = ( j, o ) => {

		const b = ring.slot( j ) * STRIDE + edge * 3;
		P[ o ] = d[ b ]; P[ o + 1 ] = d[ b + 1 ]; P[ o + 2 ] = d[ b + 2 ];

	};

	at( i, 3 );
	at( i + 1, 6 );
	const has0 = i > 0, has3 = i + 2 < n;
	if ( has0 ) at( i - 1, 0 );
	if ( has3 ) at( i + 2, 9 );
	if ( ! has0 ) for ( let a = 0; a < 3; a ++ ) P[ a ] = has3 ? 3 * P[ 3 + a ] - 3 * P[ 6 + a ] + P[ 9 + a ] : 2 * P[ 3 + a ] - P[ 6 + a ];
	if ( ! has3 ) for ( let a = 0; a < 3; a ++ ) P[ 9 + a ] = has0 ? 3 * P[ 6 + a ] - 3 * P[ 3 + a ] + P[ a ] : 2 * P[ 6 + a ] - P[ 3 + a ];

}

function dist( a, b ) {

	const x = P[ b ] - P[ a ], y = P[ b + 1 ] - P[ a + 1 ], z = P[ b + 2 ] - P[ a + 2 ];
	return Math.sqrt( x * x + y * y + z * z );

}

/**
 * 向心 Catmull-Rom（alpha = 0.5，Barry–Goldman 金字塔）在 P1..P2 段上 s ∈ [0, 1) 处的点，写进 out[o..o+2]。
 * 向心参数化不会在采样间距不均（缓动挥砍：起手快、收尾慢）时打结或冲过头；s = 0 正好是 P1。
 */
function crEval( s, out, o ) {

	const t0 = 0;
	const t1 = t0 + Math.max( KNOT_EPS, Math.sqrt( dist( 0, 3 ) ) );
	const t2 = t1 + Math.max( KNOT_EPS, Math.sqrt( dist( 3, 6 ) ) );
	const t3 = t2 + Math.max( KNOT_EPS, Math.sqrt( dist( 6, 9 ) ) );
	const u = t1 + ( t2 - t1 ) * s;
	for ( let a = 0; a < 3; a ++ ) {

		const p0 = P[ a ], p1 = P[ 3 + a ], p2 = P[ 6 + a ], p3 = P[ 9 + a ];
		const a1 = ( ( t1 - u ) * p0 + ( u - t0 ) * p1 ) / ( t1 - t0 );
		const a2 = ( ( t2 - u ) * p1 + ( u - t1 ) * p2 ) / ( t2 - t1 );
		const a3 = ( ( t3 - u ) * p2 + ( u - t2 ) * p3 ) / ( t3 - t2 );
		const b1 = ( ( t2 - u ) * a1 + ( u - t0 ) * a2 ) / ( t2 - t0 );
		const b2 = ( ( t3 - u ) * a2 + ( u - t1 ) * a3 ) / ( t3 - t1 );
		out[ o + a ] = ( ( t2 - u ) * b1 + ( u - t1 ) * b2 ) / ( t2 - t1 );

	}

}

/** 细分后的列数：n 个采样、每段 S 份 → (n − 1) · S + 1（n < 2 时 0：一个点画不出带子）。 */
export function ribbonColumns( n, S ) {

	return n >= 2 ? ( n - 1 ) * S + 1 : 0;

}

/**
 * 把环形缓冲里的采样细分成列：cols = { root: Float32Array|Float64Array(≥ 列数 × 3), tip: 同, birth: (≥ 列数) }。
 * 第 j·S 列正好是第 j 个采样；段内出生时刻线性插值。刀根、刀尖两条边各自按向心 Catmull-Rom 插。返回列数。
 */
export function subdivideRibbon( ring, S, cols ) {

	const n = ring.count;
	const m = ribbonColumns( n, S );
	if ( m === 0 ) return 0;
	let c = 0;
	for ( let i = 0; i < n - 1; i ++ ) {

		const b1 = ring.birth( i ), b2 = ring.birth( i + 1 );
		for ( let edge = 0; edge < 2; edge ++ ) {

			loadEdge( ring, i, edge );
			const out = edge === 0 ? cols.root : cols.tip;
			for ( let j = 0; j < S; j ++ ) crEval( j / S, out, ( c + j ) * 3 );

		}

		for ( let j = 0; j < S; j ++ ) cols.birth[ c + j ] = b1 + ( b2 - b1 ) * ( j / S );
		c += S;

	}

	// 最后一列 = 最新的采样
	const d = ring.data, o = ring.slot( n - 1 ) * STRIDE;
	for ( let a = 0; a < 3; a ++ ) {

		cols.root[ c * 3 + a ] = d[ o + a ];
		cols.tip[ c * 3 + a ] = d[ o + 3 + a ];

	}

	cols.birth[ c ] = d[ o + 6 ];
	return m;

}

/**
 * 折线相邻两段的夹角（度）：points 是 [x, y, z, x, y, z, …]、n 个点。长度 < eps 的段跳过（重复采样）。
 * 返回 { max, mean, count }（count = 量了几个拐点）。浏览器检查与单测量「细分后没有折角」用。
 */
export function turnAngles( points, n, eps = 1e-9 ) {

	let max = 0, sum = 0, count = 0;
	let px = 0, py = 0, pz = 0, have = false;
	for ( let k = 1; k < n; k ++ ) {

		const x = points[ k * 3 ] - points[ ( k - 1 ) * 3 ], y = points[ k * 3 + 1 ] - points[ ( k - 1 ) * 3 + 1 ], z = points[ k * 3 + 2 ] - points[ ( k - 1 ) * 3 + 2 ];
		const l = Math.sqrt( x * x + y * y + z * z );
		if ( l < eps ) continue;
		if ( have ) {

			const c = Math.min( 1, Math.max( - 1, ( x * px + y * py + z * pz ) / l ) );
			const a = Math.acos( c ) * 180 / Math.PI;
			if ( a > max ) max = a;
			sum += a;
			count ++;

		}

		px = x / l; py = y / l; pz = z / l;
		have = true;

	}

	return { max, mean: count ? sum / count : 0, count };

}

/** 细分段数：spec 是数（按 RIBBON_TIER_SCALE 降档）或 { high, med, low }（正整数）。 */
export function subdivisionsFor( spec, tier = 'high' ) {

	if ( ! ( tier in RIBBON_TIER_SCALE ) ) throw new RangeError( 'subdivisionsFor：tier 要是 high / med / low：' + tier );
	if ( typeof spec === 'number' ) {

		if ( ! ( spec >= 1 ) ) throw new Error( 'subdivisions 要 >= 1' );
		return Math.max( 1, Math.round( spec * RIBBON_TIER_SCALE[ tier ] ) );

	}

	const s = spec || RIBBON_SUBDIVISIONS;
	for ( const k of [ 'high', 'med', 'low' ] ) if ( ! Number.isInteger( s[ k ] ) || s[ k ] < 1 ) throw new Error( `subdivisions.${k} 要是正整数` );
	return s[ tier ];

}

/** 年龄比例：(now − birth) / life，夹在 0..1。着色器同式（ribbon.js）。 */
export function ribbonAge01( now, birth, life ) {

	return Math.min( 1, Math.max( 0, ( now - birth ) / life ) );

}

/** UV：u = 年龄比例 × uvRepeat + uvScroll × now（沿带长，头 0 尾 1，再按时间滚动）；v = 0 刀根 → 1 刀尖。着色器同式。 */
export function ribbonUV( age01, now, side, { uvRepeat = 1, uvScroll = 0 } = {} ) {

	return { u: age01 * uvRepeat + uvScroll * now, v: side };

}

// ---------------------------------------------------------------------------
// 挥砍采样驱动
// ---------------------------------------------------------------------------

/** 缓动（0..1 → 0..1，两端固定）。 */
export const EASES = Object.freeze( {
	linear: ( u ) => u,
	inQuad: ( u ) => u * u,
	outQuad: ( u ) => 1 - ( 1 - u ) * ( 1 - u ),
	inOutQuad: ( u ) => ( u < 0.5 ? 2 * u * u : 1 - 2 * ( 1 - u ) * ( 1 - u ) ),
	outCubic: ( u ) => 1 - ( 1 - u ) ** 3,
	inOutCubic: ( u ) => ( u < 0.5 ? 4 * u * u * u : 1 - 4 * ( 1 - u ) ** 3 ),
	outQuart: ( u ) => 1 - ( 1 - u ) ** 4,
	outExpo: ( u ) => ( u >= 1 ? 1 : 1 - 2 ** ( - 10 * u ) )
} );

function easeOf( e, name ) {

	if ( typeof e === 'function' ) return e;
	const f = EASES[ e ];
	if ( ! f ) throw new Error( `${name}：缓动只能是 ${Object.keys( EASES ).join( ' / ' )} 或函数` );
	return f;

}

function vec( v, name ) {

	const a = Array.isArray( v ) ? v : v && [ v.x, v.y, v.z ];
	if ( ! a || a.length !== 3 || ! a.every( Number.isFinite ) ) throw new Error( `swingSampler：${name} 要是 [x, y, z] 或 {x, y, z}` );
	return a;

}

function unit( a, name ) {

	const l = Math.hypot( a[ 0 ], a[ 1 ], a[ 2 ] );
	if ( ! ( l > 1e-9 ) ) throw new Error( `swingSampler：${name} 不能是零向量` );
	return [ a[ 0 ] / l, a[ 1 ] / l, a[ 2 ] / l ];

}

/**
 * 挥砍采样驱动：刀身在一个平面里绕 center 转（转轴 normal，0° 方向 zero，角度按右手定则绕 normal 增加），三段：
 *   起手 windup 秒 —— 从 from + 方向 × windupBack 拉回到 from（蓄势，和挥砍反向），inOutQuad；不采样
 *   挥砍 sweep 秒  —— from → to，按 ease（缺省 outCubic：起手快、收刀慢）；采样
 *   收尾 recover 秒 —— to → to + 方向 × overshoot（顺势带过），outQuad；overshoot > 0 且 sampleRecover 时继续采样
 * 时长为 0 的阶段跳过：windup = 0 时开挥前停在 from，recover = 0 时收住在 to（windupBack / overshoot 不起作用），不出 NaN。
 * 采样窗口前后各多一步（1 / stepHz 秒）：固定步不一定正好落在挥砍起止时刻，多采的这两步让带子从 from 附近起、到 to 收住
 * （起手末段与收尾初段速度为零，多采的点几乎就在 from / to 上）。角度一律是度。
 * 返回 { duration, phaseAt(t), angleAt(t), point(角度, 半径, out), sample(t, inner, outer, outRoot, outTip) → { phase, angle, sampling } }；
 * sample 把刀根（半径 inner）与刀尖（半径 outer）写进 out（{x, y, z}，THREE.Vector3 也行），返回的状态对象复用（要保存请拷贝）。
 * 尺寸不自动乘实例尺度：配方把 center 与半径乘 this.scale 再传。
 */
export function swingSampler( { center = [ 0, 0, 0 ], normal = [ 0, 0, 1 ], zero = [ 1, 0, 0 ], from, to, windup = 0, sweep, recover = 0,
	ease = 'outCubic', windupBack = 0, overshoot = 0, sampleRecover = true, stepHz = STRIP_STEP_HZ } = {} ) {

	if ( ! Number.isFinite( from ) || ! Number.isFinite( to ) || from === to ) throw new Error( 'swingSampler：from / to 要是不相等的角度（度）' );
	if ( ! ( sweep > 0 ) ) throw new Error( 'swingSampler：sweep（挥砍时长，秒）要 > 0' );
	if ( ! ( windup >= 0 ) || ! ( recover >= 0 ) ) throw new Error( 'swingSampler：windup / recover 要 >= 0' );
	if ( ! ( windupBack >= 0 ) || ! ( overshoot >= 0 ) ) throw new Error( 'swingSampler：windupBack / overshoot 要 >= 0（度，方向按挥砍方向自动取）' );
	const fn = easeOf( ease, 'swingSampler.ease' );
	const c = vec( center, 'center' );
	const n = unit( vec( normal, 'normal' ), 'normal' );
	const z0 = vec( zero, 'zero' );
	const dn = z0[ 0 ] * n[ 0 ] + z0[ 1 ] * n[ 1 ] + z0[ 2 ] * n[ 2 ];
	const U = unit( [ z0[ 0 ] - n[ 0 ] * dn, z0[ 1 ] - n[ 1 ] * dn, z0[ 2 ] - n[ 2 ] * dn ], 'zero 在垂直 normal 的平面上的投影' );
	const V = [ n[ 1 ] * U[ 2 ] - n[ 2 ] * U[ 1 ], n[ 2 ] * U[ 0 ] - n[ 0 ] * U[ 2 ], n[ 0 ] * U[ 1 ] - n[ 1 ] * U[ 0 ] ];
	const dir = Math.sign( to - from );
	const h = 1 / stepHz;
	const t1 = windup, t2 = windup + sweep, t3 = windup + sweep + recover;
	const state = { phase: 'windup', angle: from, sampling: false };
	// 时长为 0 的阶段直接跳过（ENG-3-FIX 第 3 条）：windup = 0 时开挥前停在 from（windupBack 不起作用）；
	// recover = 0 时收住在 to（overshoot 要有收尾时长才带得过去，否则挥完那一步会跳 overshoot 度）。任何参数组合都不出 NaN。
	const over = recover > 0 ? overshoot : 0;

	const phaseAt = ( t ) => ( t < t1 ? 'windup' : t < t2 ? 'sweep' : t < t3 ? 'recover' : 'done' );
	const angleAt = ( t ) => {

		// 零起手（t1 = 0）：开挥之前（采样窗口前多的那一步）停在 from
		if ( t < t1 ) return t1 > 0 ? from + dir * windupBack * ( 1 - EASES.inOutQuad( Math.max( 0, t ) / t1 ) ) : from;
		if ( t < t2 ) return from + ( to - from ) * fn( ( t - t1 ) / sweep );
		if ( t < t3 ) return to + dir * over * EASES.outQuad( ( t - t2 ) / recover ); // t < t3 意味着 recover > 0
		return to + dir * over;

	};

	const point = ( deg, r, out ) => {

		const a = deg * Math.PI / 180, co = Math.cos( a ) * r, si = Math.sin( a ) * r;
		out.x = c[ 0 ] + U[ 0 ] * co + V[ 0 ] * si;
		out.y = c[ 1 ] + U[ 1 ] * co + V[ 1 ] * si;
		out.z = c[ 2 ] + U[ 2 ] * co + V[ 2 ] * si;
		return out;

	};

	const sample = ( t, inner, outer, outRoot, outTip ) => {

		const ph = phaseAt( t );
		const ang = angleAt( t );
		const inWindow = t >= t1 - h - 1e-9 && t < t2 + h - 1e-9;
		state.phase = ph;
		state.angle = ang;
		state.sampling = inWindow || ( ph === 'recover' && sampleRecover && over > 0 );
		if ( outRoot ) point( ang, inner, outRoot );
		if ( outTip ) point( ang, outer, outTip );
		return state;

	};

	return { duration: t3, from, to, dir, basis: { center: c, normal: n, u: U, v: V }, phaseAt, angleAt, point, sample };

}

// ---------------------------------------------------------------------------
// 尾迹带（quarks RenderMode.Trail）
// ---------------------------------------------------------------------------

/**
 * 尾迹长度 → quarks 的段数（TrailParticle.length：每个固定步记一个点）：{ seconds }（× stepHz 取整）或 { segments }，至少 2。
 */
export function trailLengthSteps( length = { seconds: 0.25 }, stepHz = STRIP_STEP_HZ ) {

	const has = ( k ) => length && length[ k ] !== undefined;
	if ( has( 'seconds' ) === has( 'segments' ) ) throw new Error( 'trail length：seconds 与 segments 要给且只给一个' );
	const n = has( 'seconds' ) ? Math.round( length.seconds * stepHz ) : length.segments;
	if ( ! Number.isInteger( n ) || n < 2 ) throw new Error( 'trail length：至少 2 段（seconds × ' + stepHz + ' 取整后）' );
	return n;

}

/**
 * quarks 行为：尾迹带沿带长的宽度、透明度倍率（x = 离头部的点数 / 最大段数：头 ≈ 0、满长时尾 = 1）。
 * 乘在每个记录点自己记下的原值上（第一次见到时存进记录点），反复调用结果不变；quarks 的 WidthOverLength 直接把宽度写成曲线值、丢了起始宽度。
 * 行为在这一步记新点之前跑（quarks：行为 → 走位置 → 记点，满了再丢最老的一个），所以按记点之后的位置算：第 i 老的点 x = (len + 1 − i) / length，
 * 画出来时最老的点正好 x = 1（WidthOverLength 用 (len − i) / length，差一步：满长时尾巴还剩 1 / length 的宽度）。这一步新记的头部点没经过行为，取原值（x ≈ 0）。
 * 粒子死后 quarks 不再跑行为，带子从尾部一步收一个点、保持最后的宽度与透明度。
 */
export class TrailShape {

	constructor( { width = 1, alpha = 1 } = {} ) {

		this.type = 'VfxTrailShape';
		this.width = normKeys( width, 'trail width' );
		this.alpha = normKeys( alpha, 'trail alpha' );

	}

	initialize() {}

	frameUpdate() {}

	update( particle ) {

		const list = particle.previous;
		if ( ! list || ! particle.length ) return;
		const len = list.length;
		let i = 0;
		for ( const rec of list.values() ) {

			if ( rec.vfxSize0 === undefined ) {

				rec.vfxSize0 = rec.size;
				rec.vfxAlpha0 = rec.color.w;

			}

			const x = ( len + 1 - i ) / particle.length;
			rec.size = rec.vfxSize0 * evalKeys( this.width, x );
			rec.color.w = rec.vfxAlpha0 * evalKeys( this.alpha, x );
			i ++;

		}

	}

	reset() {}

	clone() {

		return new TrailShape( { width: this.width, alpha: this.alpha } );

	}

	toJSON() {

		return { type: this.type, width: this.width, alpha: this.alpha };

	}

}
