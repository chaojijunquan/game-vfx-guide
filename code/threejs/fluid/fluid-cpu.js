// fluid-cpu.js —— CpuFluid：与着色器同一套数学、同一 pass 顺序的 CPU 解算（Float32Array；quantize 'half' / 'half-rtz' 时每个 pass 的输出按半精度存（就近偶舍入 / 向零截断），
// 预测 GPU 的半浮点行为——GPU 写半浮点目标用哪种舍入由 detectHalfFloat 的 rounding 读数定）。
//
// 设计书 FLUID-DESIGN v1.6 §4.2（pass 顺序）、§4.4（A + u' − F 参照系）、§4.8（出口侵蚀、海绵层）、§12.1（单测）。不 import three，Node 与浏览器都能跑：
//   Node 单测（tests/engine/fluid-cpu.test.mjs）、浏览器逐 pass 对拍（tests/browser/fluid.html）、CPU 后端（fluid-cpu-sim.js）都用这一份。
// 每个 pass 是「读输入数组 → 写输出数组」的纯函数（pass* 导出），CpuFluid 只负责 ping-pong 与顺序；GPU 的 fluid-passes.js 逐条复刻同一公式。
// 另导出示范复核工具（§12.1 #27）：visibleAgeCpu（可见火龄与静止火高的唯一定义）、plumeEnvelopeError、plumeFit；标定分辨率 PLUME_CAL 与标定常数 PLUME_FIT。
import {
	FLUID_TIERS, HALF_EPS, VEL_CLAMP, TEMP_CLAMP, SCALAR_CLAMP, FIRE_GLOW, SOLID_CLEAR_CELLS, SOURCE_PULL, CARRY_RATE, WARM_START, EXIT_NOISE_CELL, SOURCE_SUBSTEPS,
	CARRY_TAU, carryLowPass, sourceMotion,
	halfQuantizer, pcgHashU, valueNoise2, catmullRom, colliderSdf, exitWeight, exitErosion, fireReact, burnAmount, PlumeTracker, exitRateFor,
	gridFor, D9_SCRIPTS, sourceHalfWidth, packCollider, FluidSimBase, TIER_NAMES, affineMap
} from './fluid-core.js';

export const VORT_SCALE = 60; // 涡量约束 f = ε·VORT_SCALE·dx·(N̂ × ω)（1/s，让 ε 0.3 在 dx ≈ 0.02 m 时有可见的卷涡）
export const NOISE_CURL_K = 3; // low 档噪声旋度：f = noiseCurl·K·(∂ψ/∂y, −∂ψ/∂x)·0.25 m
export const NOISE_CURL_CELL = 0.25; // 噪声旋度势函数的格点间距（米）
export const SOLID_FAR = 1000; // 没有障碍时写的距离（格；半精度能存）

const fin = ( v ) => ( v === v && v !== Infinity && v !== - Infinity ) ? v : 0;
const clampI = ( v, a, b ) => v < a ? a : v > b ? b : v;

// ---------------------------------------------------------------------------
// 取样（与着色器同一写法：textureLoad 手写插值、越界夹边）
// ---------------------------------------------------------------------------
/** 速度（2 通道，nx × ny，格心在 (i + 0.5)·dx）在面片米 (x, y) 处的双线性。out = [u, v]。 */
export function sampleVel( vel, nx, ny, dx, x, y, out ) {

	let qx = x / dx - 0.5, qy = y / dx - 0.5;
	qx = qx < 0 ? 0 : qx > nx - 1 ? nx - 1 : qx;
	qy = qy < 0 ? 0 : qy > ny - 1 ? ny - 1 : qy;
	const i0 = Math.min( Math.floor( qx ), Math.max( nx - 2, 0 ) ), j0 = Math.min( Math.floor( qy ), Math.max( ny - 2, 0 ) );
	const tx = qx - i0, ty = qy - j0;
	const i1 = Math.min( i0 + 1, nx - 1 ), j1 = Math.min( j0 + 1, ny - 1 );
	const a = ( j0 * nx + i0 ) * 2, b = ( j0 * nx + i1 ) * 2, c = ( j1 * nx + i0 ) * 2, d = ( j1 * nx + i1 ) * 2;
	for ( let k = 0; k < 2; k ++ ) {

		const top = vel[ a + k ] + ( vel[ b + k ] - vel[ a + k ] ) * tx;
		const bot = vel[ c + k ] + ( vel[ d + k ] - vel[ c + k ] ) * tx;
		out[ k ] = top + ( bot - top ) * ty;

	}

	return out;

}

/** 单通道（stride 个通道里取 ch）双线性，格心约定同上。 */
export function sampleScalar( arr, stride, ch, nx, ny, dx, x, y ) {

	let qx = x / dx - 0.5, qy = y / dx - 0.5;
	qx = qx < 0 ? 0 : qx > nx - 1 ? nx - 1 : qx;
	qy = qy < 0 ? 0 : qy > ny - 1 ? ny - 1 : qy;
	const i0 = Math.min( Math.floor( qx ), Math.max( nx - 2, 0 ) ), j0 = Math.min( Math.floor( qy ), Math.max( ny - 2, 0 ) );
	const tx = qx - i0, ty = qy - j0;
	const i1 = Math.min( i0 + 1, nx - 1 ), j1 = Math.min( j0 + 1, ny - 1 );
	const a = arr[ ( j0 * nx + i0 ) * stride + ch ], b = arr[ ( j0 * nx + i1 ) * stride + ch ];
	const c = arr[ ( j1 * nx + i0 ) * stride + ch ], d = arr[ ( j1 * nx + i1 ) * stride + ch ];
	const top = a + ( b - a ) * tx, bot = c + ( d - c ) * tx;
	return top + ( bot - top ) * ty;

}

/**
 * 状态（4 通道，sx × sy，像素心在 (I + 0.5)·ds）在面片米 (x, y) 处的单调三次：16 次取样的 Catmull-Rom（可分离），
 * 结果夹到回溯点 4 近邻的 [min, max]（不过冲、不为负）。out = [r, g, b, a]。
 */
export function sampleStateCubic( st, sx, sy, ds, x, y, out ) {

	const px = x / ds - 0.5, py = y / ds - 0.5;
	const i0 = Math.floor( px ), j0 = Math.floor( py );
	const tx = px - i0, ty = py - j0;
	const ix = [ clampI( i0 - 1, 0, sx - 1 ), clampI( i0, 0, sx - 1 ), clampI( i0 + 1, 0, sx - 1 ), clampI( i0 + 2, 0, sx - 1 ) ];
	const jy = [ clampI( j0 - 1, 0, sy - 1 ), clampI( j0, 0, sy - 1 ), clampI( j0 + 1, 0, sy - 1 ), clampI( j0 + 2, 0, sy - 1 ) ];
	for ( let c = 0; c < 4; c ++ ) {

		const row = [ 0, 0, 0, 0 ];
		for ( let r = 0; r < 4; r ++ ) {

			const o = jy[ r ] * sx;
			row[ r ] = catmullRom( st[ ( o + ix[ 0 ] ) * 4 + c ], st[ ( o + ix[ 1 ] ) * 4 + c ], st[ ( o + ix[ 2 ] ) * 4 + c ], st[ ( o + ix[ 3 ] ) * 4 + c ], tx );

		}

		const v = catmullRom( row[ 0 ], row[ 1 ], row[ 2 ], row[ 3 ], ty );
		const a = st[ ( jy[ 1 ] * sx + ix[ 1 ] ) * 4 + c ], b = st[ ( jy[ 1 ] * sx + ix[ 2 ] ) * 4 + c ];
		const d = st[ ( jy[ 2 ] * sx + ix[ 1 ] ) * 4 + c ], e = st[ ( jy[ 2 ] * sx + ix[ 2 ] ) * 4 + c ];
		const lo = Math.min( a, b, d, e ), hi = Math.max( a, b, d, e );
		out[ c ] = v < lo ? lo : v > hi ? hi : v;

	}

	return out;

}

/** 状态双线性（S-F9 对照用的线性平流与显示取样）。 */
export function sampleStateLinear( st, sx, sy, ds, x, y, out ) {

	for ( let c = 0; c < 4; c ++ ) out[ c ] = sampleScalar( st, 4, c, sx, sy, ds, x, y );
	return out;

}

// ---------------------------------------------------------------------------
// 边界几何
// ---------------------------------------------------------------------------
/** 离各开边的海绵权重（1 在边上、0 在海绵层内沿以里），取最大。 */
export function spongeWeight( pk, x, y ) {

	const W = pk.nx * pk.dx, H = pk.ny * pk.dx, e = pk.edges;
	let w = 0;
	if ( e.left.open && e.left.spongeM > 0 ) w = Math.max( w, 1 - x / e.left.spongeM );
	if ( e.right.open && e.right.spongeM > 0 ) w = Math.max( w, 1 - ( W - x ) / e.right.spongeM );
	if ( e.bottom.open && e.bottom.spongeM > 0 ) w = Math.max( w, 1 - y / e.bottom.spongeM );
	if ( e.top.open && e.top.spongeM > 0 ) w = Math.max( w, 1 - ( H - y ) / e.top.spongeM );
	return w < 0 ? 0 : w > 1 ? 1 : w;

}

/**
 * forces 里速度用的海绵权重 [侧边与底边, 顶边]（第 4 次返修，「通天大仙」授权修顶部边界）：顶边海绵只压入流（u′_B ≤ 0）与切向（u′_T），
 * 不压出流的上升速度——原先顶部 0.06 × 面片高的海绵带把上升速度压下去，y 2.05–2.15 m 处横向速度暴涨到 1.4–2.9 m/s，烟像碰到天花板往两边摊（平顶 + 矩形轮廓）。
 * 侧边、底边照旧（法向、切向都压）；状态的海绵层（spongeWeight）不变。
 */
export function spongeWeightsVel( pk, x, y ) {

	const W = pk.nx * pk.dx, H = pk.ny * pk.dx, e = pk.edges;
	let ws = 0, wt = 0;
	if ( e.left.open && e.left.spongeM > 0 ) ws = Math.max( ws, 1 - x / e.left.spongeM );
	if ( e.right.open && e.right.spongeM > 0 ) ws = Math.max( ws, 1 - ( W - x ) / e.right.spongeM );
	if ( e.bottom.open && e.bottom.spongeM > 0 ) ws = Math.max( ws, 1 - y / e.bottom.spongeM );
	if ( e.top.open && e.top.spongeM > 0 ) wt = 1 - ( H - y ) / e.top.spongeM;
	return [ ws < 0 ? 0 : ws > 1 ? 1 : ws, wt < 0 ? 0 : wt > 1 ? 1 : wt ];

}

/** 格 (i, j) 的旋度（与 passCurl 同式、越界夹边），low 档 forces 里现算涡量约束用（不存贴图、不量化）。 */
export function curlAt( vel, nx, ny, dx, i, j ) {

	const r = ( j * nx + Math.min( i + 1, nx - 1 ) ) * 2, l = ( j * nx + Math.max( i - 1, 0 ) ) * 2;
	const t = ( Math.min( j + 1, ny - 1 ) * nx + i ) * 2, b = ( Math.max( j - 1, 0 ) * nx + i ) * 2;
	return ( ( vel[ r + 1 ] - vel[ l + 1 ] ) - ( vel[ t ] - vel[ b ] ) ) / ( 2 * dx );

}

export function ellipseWeight( s, x, y ) {

	const ax = ( x - s.cx ) / Math.max( s.rx, 1e-6 ), ay = ( y - s.cy ) / Math.max( s.ry, 1e-6 );
	const w = 1 - ax * ax - ay * ay;
	return w < 0 ? 0 : w > 1 ? 1 : w;

}

export function discWeight( c, x, y ) {

	const dx = x - c.cx, dy = y - c.cy;
	const w = 1 - ( dx * dx + dy * dy ) / Math.max( c.r * c.r, 1e-12 );
	return w < 0 ? 0 : w;

}

// ---------------------------------------------------------------------------
// pass（§4.2）。pk 是 FluidSimBase.pack(h) 的 uniform 包。
// ---------------------------------------------------------------------------
/** 1 obstacle：烘焙静态（格）、解析静态与动态碰撞体（按世界坐标求值，米 → 格）取 min；GB = 固体速度投影到 T / B 后减 A。 */
export function passObstacle( pk, out ) {

	const { nx, ny, dx, origin: O, T, B, A } = pk;
	const pw = [ 0, 0, 0 ];
	const all = pk.statics.concat( pk.colliders );
	for ( let j = 0; j < ny; j ++ ) for ( let i = 0; i < nx; i ++ ) {

		const x = ( i + 0.5 ) * dx, y = ( j + 0.5 ) * dx;
		pw[ 0 ] = O[ 0 ] + x * T[ 0 ] + y * B[ 0 ]; pw[ 1 ] = O[ 1 ] + x * T[ 1 ] + y * B[ 1 ]; pw[ 2 ] = O[ 2 ] + x * T[ 2 ] + y * B[ 2 ];
		let sd = SOLID_FAR, vx = 0, vy = 0, vz = 0;
		if ( pk.bakedStatic ) sd = Math.min( sd, pk.bakedStatic[ j * nx + i ] );
		for ( let c = 0; c < all.length; c ++ ) {

			const p = all[ c ];
			const d = colliderSdf( p, pw ) / dx;
			if ( d < sd ) {

				sd = d;
				const rx = pw[ 0 ] - p.center[ 0 ], ry = pw[ 1 ] - p.center[ 1 ], rz = pw[ 2 ] - p.center[ 2 ];
				vx = p.vel[ 0 ] + p.ang[ 1 ] * rz - p.ang[ 2 ] * ry;
				vy = p.vel[ 1 ] + p.ang[ 2 ] * rx - p.ang[ 0 ] * rz;
				vz = p.vel[ 2 ] + p.ang[ 0 ] * ry - p.ang[ 1 ] * rx;

			}

		}

		const o = ( j * nx + i ) * 4;
		out[ o ] = Math.min( sd, SOLID_FAR );
		out[ o + 1 ] = vx * T[ 0 ] + vy * T[ 1 ] + vz * T[ 2 ] - A[ 0 ];
		out[ o + 2 ] = vx * B[ 0 ] + vy * B[ 1 ] + vz * B[ 2 ] - A[ 1 ];
		out[ o + 3 ] = 0;

	}

}

/** 2 curl：ω = (∂v/∂x − ∂u/∂y)，中心差分、越界夹边。 */
export function passCurl( pk, vel, out ) {

	const { nx, ny, dx } = pk;
	for ( let j = 0; j < ny; j ++ ) for ( let i = 0; i < nx; i ++ ) {

		const r = ( j * nx + Math.min( i + 1, nx - 1 ) ) * 2, l = ( j * nx + Math.max( i - 1, 0 ) ) * 2;
		const t = ( Math.min( j + 1, ny - 1 ) * nx + i ) * 2, b = ( Math.max( j - 1, 0 ) * nx + i ) * 2;
		out[ j * nx + i ] = ( ( vel[ r + 1 ] - vel[ l + 1 ] ) - ( vel[ t ] - vel[ b ] ) ) / ( 2 * dx );

	}

}

/** low 档噪声旋度的势函数（值噪声，随 noiseOffset 流走，每 6 步换一层）。 */
export function noisePsi( pk, x, y ) {

	return valueNoise2( ( x + pk.noiseOffset[ 0 ] ) / NOISE_CURL_CELL, ( y + pk.noiseOffset[ 1 ] ) / NOISE_CURL_CELL, Math.floor( pk.step / 6 ), pk.seed );

}

/** 燃烧放热率（每秒，不乘 dt）在单个状态像素上。 */
export const burnRateAt = ( T, fuel, cmb ) => cmb.burnRate * fuel * Math.min( Math.max( ( T - cmb.ignite ) / 0.1, 0 ), 1 );

/**
 * 3 forces：转向重投影、浮力（k × k 盒平均）、涡量约束（有旋度 pass 时读贴图；low 没有旋度 pass，由速度现算，第 4 次返修）、low 噪声旋度、
 * 源区拉向 carry·(F_e − A) + jet（carry 目标是低通值；沿运动方向只补不减，§4.4 方案 A）、冲量、固体、海绵层（顶边只压入流与切向）、夹紧与 NaN 清零。
 */
export function passForces( pk, vel, curl, state, obs, out ) {

	const { nx, ny, dx, k, sx, h } = pk;
	const fo = pk.forces, buoy = pk.fire ? fo.buoyancy : ( fo.buoyancy ?? 0 ), sw = pk.fire ? fo.sootWeight : ( fo.sootWeight ?? 0 );
	const eps = pk.vorticity, useCurl = pk.curl && eps > 0 && curl, inlineCurl = ! pk.curl && eps > 0;
	const target = pk.carryTarget;
	const pull = pk.pull || [ 0, 0, 0 ], px = pull[ 0 ], py = pull[ 1 ], keep = pull[ 2 ];
	const kk = k * k;
	for ( let j = 0; j < ny; j ++ ) for ( let i = 0; i < nx; i ++ ) {

		const o = ( j * nx + i ) * 2;
		const x = ( i + 0.5 ) * dx, y = ( j + 0.5 ) * dx;
		let u = vel[ o ] * pk.yawCos, v = vel[ o + 1 ];
		// 浮力：温度与烟取 k × k 状态块平均
		let Ts = 0, Ss = 0;
		for ( let b = 0; b < k; b ++ ) {

			const row = ( j * k + b ) * sx + i * k;
			for ( let a = 0; a < k; a ++ ) {

				Ts += state[ ( row + a ) * 4 ];
				Ss += state[ ( row + a ) * 4 + 2 ];

			}

		}

		const fb = buoy * ( Ts / kk ) - sw * ( Ss / kk );
		u += h * fb * pk.upTB[ 0 ];
		v += h * fb * pk.upTB[ 1 ];
		if ( useCurl || inlineCurl ) {

			const c = useCurl ? ( ii, jj ) => Math.abs( curl[ clampI( jj, 0, ny - 1 ) * nx + clampI( ii, 0, nx - 1 ) ] )
				: ( ii, jj ) => Math.abs( curlAt( vel, nx, ny, dx, clampI( ii, 0, nx - 1 ), clampI( jj, 0, ny - 1 ) ) );
			const gx = ( c( i + 1, j ) - c( i - 1, j ) ) / ( 2 * dx ), gy = ( c( i, j + 1 ) - c( i, j - 1 ) ) / ( 2 * dx );
			const l = Math.sqrt( gx * gx + gy * gy ) + 1e-5;
			const w0 = useCurl ? curl[ j * nx + i ] : curlAt( vel, nx, ny, dx, i, j );
			const s = eps * VORT_SCALE * dx;
			u += h * s * ( gy / l ) * w0;
			v -= h * s * ( gx / l ) * w0;

		}

		if ( pk.noiseCurl > 0 ) {

			const dpy = ( noisePsi( pk, x, y + dx ) - noisePsi( pk, x, y - dx ) ) / ( 2 * dx );
			const dpx = ( noisePsi( pk, x + dx, y ) - noisePsi( pk, x - dx, y ) ) / ( 2 * dx );
			u += h * pk.noiseCurl * NOISE_CURL_K * dpy * NOISE_CURL_CELL;
			v -= h * pk.noiseCurl * NOISE_CURL_K * dpx * NOISE_CURL_CELL;

		}

		for ( let s = 0; s < pk.sources.length; s ++ ) {

			const src = pk.sources[ s ];
			const w = ellipseWeight( src, x, y );
			if ( w > 0 ) {

				const a = Math.min( 1, SOURCE_PULL * h * w );
				// 法向照常弛豫。沿运动方向只向较慢气体传递动量，按椭球局部厚度 √w 混合。
				// 权重在 [0,1] 内，匀速、减速同式，不能把源目标放大。
				const du = target[ 0 ] + src.jx - u, dv = target[ 1 ] + src.jy - v;
				const along = du * px + dv * py;
				const coupling = 1 - Math.exp( - CARRY_RATE * h * Math.sqrt( w ) );
				const transfer = keep * ( Math.max( along, 0 ) * coupling - a * along );
				u += du * a + transfer * px;
				v += dv * a + transfer * py;

			}

		}

		for ( let s = 0; s < pk.impulses.length; s ++ ) {

			const im = pk.impulses[ s ];
			const w = discWeight( im, x, y );
			u += im.vx * w;
			v += im.vy * w;

		}

		const ob = ( j * nx + i ) * 4;
		if ( obs[ ob ] < 0 ) {

			u = obs[ ob + 1 ];
			v = obs[ ob + 2 ];

		}

		const spw = spongeWeightsVel( pk, x, y );
		u *= 1 - Math.max( spw[ 0 ], spw[ 1 ] );
		v *= 1 - Math.max( spw[ 0 ], v > 0 ? 0 : spw[ 1 ] );
		u = fin( u ); v = fin( v );
		const mag = Math.sqrt( u * u + v * v );
		if ( mag > VEL_CLAMP ) {

			u *= VEL_CLAMP / mag;
			v *= VEL_CLAMP / mag;

		}

		out[ o ] = u;
		out[ o + 1 ] = v;

	}

}

/** 速度邻居（divergence / gradient 共用规则）：越界 → 墙边法向 0（切向取本格）/ 开边取本格；固体邻居 → 固体速度。返回 [u, v]。 */
function velNeighbor( pk, vel, obs, i, j, di, dj, out ) {

	const { nx, ny } = pk;
	const ii = i + di, jj = j + dj;
	if ( ii < 0 || ii >= nx || jj < 0 || jj >= ny ) {

		const side = ii < 0 ? 'left' : ii >= nx ? 'right' : jj < 0 ? 'bottom' : 'top';
		const o = ( j * nx + i ) * 2;
		if ( pk.edges[ side ].open ) {

			out[ 0 ] = vel[ o ]; out[ 1 ] = vel[ o + 1 ];

		} else {

			out[ 0 ] = di !== 0 ? 0 : vel[ o ];
			out[ 1 ] = dj !== 0 ? 0 : vel[ o + 1 ];

		}

		return out;

	}

	const ob = ( jj * nx + ii ) * 4;
	if ( obs[ ob ] < 0 ) {

		out[ 0 ] = obs[ ob + 1 ]; out[ 1 ] = obs[ ob + 2 ];

	} else {

		const o = ( jj * nx + ii ) * 2;
		out[ 0 ] = vel[ o ]; out[ 1 ] = vel[ o + 1 ];

	}

	return out;

}

/** 膨胀源（1/s）在速度格 (i, j)：燃烧膨胀（k × k 盒平均）+ 源的位置型 expand + 冲量 expand。 */
export function expansionAt( pk, state, i, j ) {

	const { k, sx, dx } = pk;
	let e = 0;
	if ( pk.fire && pk.combustion.expand ) {

		let s = 0;
		for ( let b = 0; b < k; b ++ ) for ( let a = 0; a < k; a ++ ) {

			const o = ( ( j * k + b ) * sx + i * k + a ) * 4;
			s += burnRateAt( state[ o ], state[ o + 1 ], pk.combustion );

		}

		e += pk.combustion.expand * s / ( k * k );

	}

	const x = ( i + 0.5 ) * dx, y = ( j + 0.5 ) * dx;
	for ( const src of pk.sources ) if ( src.expand ) e += src.expand * ellipseWeight( src, x, y );
	for ( const im of pk.impulses ) if ( im.expand ) e += im.expand * discWeight( im, x, y );
	return e;

}

/** 4 divergence：中心差分（邻居规则见 velNeighbor）减膨胀源；固体格 0。 */
export function passDivergence( pk, vel, obs, state, out ) {

	const { nx, ny, dx } = pk;
	const L = [ 0, 0 ], R = [ 0, 0 ], Bt = [ 0, 0 ], Tp = [ 0, 0 ];
	for ( let j = 0; j < ny; j ++ ) for ( let i = 0; i < nx; i ++ ) {

		const c = j * nx + i;
		if ( obs[ c * 4 ] < 0 ) {

			out[ c ] = 0;
			continue;

		}

		velNeighbor( pk, vel, obs, i, j, - 1, 0, L ); velNeighbor( pk, vel, obs, i, j, 1, 0, R );
		velNeighbor( pk, vel, obs, i, j, 0, - 1, Bt ); velNeighbor( pk, vel, obs, i, j, 0, 1, Tp );
		const div = ( R[ 0 ] - L[ 0 ] + Tp[ 1 ] - Bt[ 1 ] ) / ( 2 * dx );
		out[ c ] = fin( div - expansionAt( pk, state, i, j ) );

	}

}

/** 压力邻居：越界开边 0（Dirichlet）、墙边取本格（Neumann）；固体邻居取本格。 */
function pNeighbor( pk, p, obs, i, j, di, dj, pc, scale ) {

	const { nx, ny } = pk;
	const ii = i + di, jj = j + dj;
	if ( ii < 0 || ii >= nx || jj < 0 || jj >= ny ) {

		const side = ii < 0 ? 'left' : ii >= nx ? 'right' : jj < 0 ? 'bottom' : 'top';
		return pk.edges[ side ].open ? 0 : pc;

	}

	if ( obs[ ( jj * nx + ii ) * 4 ] < 0 ) return pc;
	return p[ jj * nx + ii ] * scale;

}

const JAC_DIRS = [ [ 1, 0 ], [ - 1, 0 ], [ 0, 1 ], [ 0, - 1 ] ];

/**
 * 5 Jacobi（一次），解 L p = div，L = D∘G 是 divergence 与 gradient 两个 pass 用同一套邻居规则组成的算子（第 3 次返修，审查 P1 选 C）。
 * 原写法解 5 点紧致拉普拉斯 (pL + pR + pB + pT − 4p) / dx²，与中心差分（2dx）的散度 / 梯度不一致：格尺度的散度分量投影不掉，
 * 投影后中心差分散度停在投影前的 ~0.5（Jacobi 加到 200 次仍 0.49），并在烟里留下间距约两格的暗坑。
 * 一致写法在内部格就是间隔 2 的 5 点模板：p = (p(i±2) + p(j±2)) / 4 − dx²·div；边界逐方向按规则展开：
 *   邻格 n = c + d 是界内流体：贡献 P(c + 2d)（越界开边 0、墙边或固体取 p(n)），对角计 1；
 *   n 是固体或墙边越界：不贡献（divergence 用的是固体速度 / 法向 0，与 p 无关）；
 *   n 越界且是开边：divergence 取本格自己的速度，贡献 −P(c − d)（越界开边 0；墙边或固体时就是 p(c) 自己，对角计 1）。
 * 于是 p(c) = (Σ 已知 − 4dx²·div) / m（m = 对角计数；m = 0 的孤立格保持原值）。warm = true 时读入的压力 × 0.8（暖启动）。
 * 单测 #1b ①（逐格与现组 D∘G 一致）、②（收敛后中心差分残差 → 0）锁住；GPU jacobiPass 逐条复刻。
 */
export function passJacobi( pk, p, div, obs, out, warm ) {

	const { nx, ny, dx } = pk;
	const s = warm ? WARM_START : 1;
	const e = pk.edges;
	const sideOpen = ( a, b ) => ( a < 0 ? e.left : a >= nx ? e.right : b < 0 ? e.bottom : e.top ).open;
	const inb = ( a, b ) => a >= 0 && a < nx && b >= 0 && b < ny;
	const solid = ( a, b ) => obs[ ( b * nx + a ) * 4 ] < 0;
	const dd = 4 * dx * dx;
	for ( let j = 0; j < ny; j ++ ) for ( let i = 0; i < nx; i ++ ) {

		const c = j * nx + i;
		if ( solid( i, j ) ) {

			out[ c ] = fin( p[ c ] * s );
			continue;

		}

		let num = 0, m = 0;
		for ( let d = 0; d < 4; d ++ ) {

			const di = JAC_DIRS[ d ][ 0 ], dj = JAC_DIRS[ d ][ 1 ];
			const ni = i + di, nj = j + dj;
			if ( inb( ni, nj ) ) {

				if ( solid( ni, nj ) ) continue;
				const qi = i + 2 * di, qj = j + 2 * dj;
				if ( inb( qi, qj ) ) num += ( solid( qi, qj ) ? p[ nj * nx + ni ] : p[ qj * nx + qi ] ) * s;
				else if ( ! sideOpen( qi, qj ) ) num += p[ nj * nx + ni ] * s;
				m ++;

			} else if ( sideOpen( ni, nj ) ) {

				const qi = i - di, qj = j - dj;
				if ( inb( qi, qj ) ) {

					if ( solid( qi, qj ) ) m ++;
					else num -= p[ qj * nx + qi ] * s;

				} else if ( ! sideOpen( qi, qj ) ) m ++;

			}

		}

		out[ c ] = fin( m > 0 ? ( num - dd * div[ c ] ) / m : p[ c ] * s );

	}

}

/** 5+N gradient subtract：u' −= ∇p（邻居规则同 Jacobi）；固体格写固体速度。 */
export function passGradient( pk, vel, p, obs, out ) {

	const { nx, ny, dx } = pk;
	for ( let j = 0; j < ny; j ++ ) for ( let i = 0; i < nx; i ++ ) {

		const c = j * nx + i, o = c * 2;
		if ( obs[ c * 4 ] < 0 ) {

			out[ o ] = obs[ c * 4 + 1 ];
			out[ o + 1 ] = obs[ c * 4 + 2 ];
			continue;

		}

		const pc = p[ c ];
		const gx = ( pNeighbor( pk, p, obs, i, j, 1, 0, pc, 1 ) - pNeighbor( pk, p, obs, i, j, - 1, 0, pc, 1 ) ) / ( 2 * dx );
		const gy = ( pNeighbor( pk, p, obs, i, j, 0, 1, pc, 1 ) - pNeighbor( pk, p, obs, i, j, 0, - 1, pc, 1 ) ) / ( 2 * dx );
		out[ o ] = fin( vel[ o ] - gx );
		out[ o + 1 ] = fin( vel[ o + 1 ] - gy );

	}

}

/** 反应钩子的 ctx（§3 约定字段表）。CPU 与 TSL 同一张表。 */
export function reactionCtx( pk, vel2, obs, I, J, x, y, state, uvel ) {

	const { nx, ny, dx, sx } = pk;
	const i = clampI( Math.floor( x / dx ), 0, nx - 1 ), j = clampI( Math.floor( y / dx ), 0, ny - 1 );
	const vr = ( clampI( j, 0, ny - 1 ) * nx + clampI( i + 1, 0, nx - 1 ) ) * 2, vl = ( j * nx + clampI( i - 1, 0, nx - 1 ) ) * 2;
	const vt = ( clampI( j + 1, 0, ny - 1 ) * nx + i ) * 2, vb = ( clampI( j - 1, 0, ny - 1 ) * nx + i ) * 2;
	const curl = ( ( vel2[ vr + 1 ] - vel2[ vl + 1 ] ) - ( vel2[ vt ] - vel2[ vb ] ) ) / ( 2 * dx );
	const sdf = sampleScalar( obs, 4, 0, nx, ny, dx, x, y );
	const gsx = ( sampleScalar( obs, 4, 0, nx, ny, dx, x + dx, y ) - sampleScalar( obs, 4, 0, nx, ny, dx, x - dx, y ) ) / 2;
	const gsy = ( sampleScalar( obs, 4, 0, nx, ny, dx, x, y + dx ) - sampleScalar( obs, 4, 0, nx, ny, dx, x, y - dx ) ) / 2;
	const cell = ( J * sx + I ) >>> 0;
	return {
		state, velocity: [ pk.A[ 0 ] + uvel[ 0 ], pk.A[ 1 ] + uvel[ 1 ] ], ambient: [ pk.A[ 0 ], pk.A[ 1 ] ], frame: [ pk.F[ 0 ], pk.F[ 1 ] ],
		curl, sdf, sdfGrad: [ gsx, gsy ], pos: [ x - pk.anchor[ 0 ], y - pk.anchor[ 1 ] ],
		world: [ 0, 1, 2 ].map( ( c ) => pk.origin[ c ] + x * pk.T[ c ] + y * pk.B[ c ] ),
		dt: pk.h, step: pk.step, seed: pk.seed, hash: ( n ) => pcgHashU( ( Math.imul( cell, 8 ) + ( n & 7 ) ) >>> 0, pk.step, pk.seed ),
		params: pk.reactionParams
	};

}

/** 源注入（max 式）：在 (qx, qy) 处按各源椭圆权重与源噪声 nz 注入温度、燃料、烟，火龄按注入量清。原地改 v。 */
function injectSources( sources, qx, qy, nz, v ) {

	for ( let s = 0; s < sources.length; s ++ ) {

		const src = sources[ s ];
		const w = ellipseWeight( src, qx, qy );
		if ( w > 0 ) {

			const amt = w * ( 1 - src.noise + src.noise * nz );
			v[ 0 ] = Math.max( v[ 0 ], src.heat * amt );
			v[ 1 ] = Math.max( v[ 1 ], src.fuel * amt );
			v[ 2 ] = Math.max( v[ 2 ], src.soot * amt );
			v[ 3 ] *= 1 - amt;

		}

	}

}

/** 本像素的子步数：回溯线段 (x − bx, y − by) → (x, y) 的外包盒与某个源椭圆的外包盒相交时 SOURCE_SUBSTEPS，否则 1（与 GPU sourceSubstepsNode 同式）。 */
export function sourceSubsteps( sources, x, y, bx, by ) {

	const x0 = Math.min( x, x - bx ), x1 = Math.max( x, x - bx ), y0 = Math.min( y, y - by ), y1 = Math.max( y, y - by );
	for ( let s = 0; s < sources.length; s ++ ) {

		const src = sources[ s ];
		if ( x1 >= src.cx - src.rx && x0 <= src.cx + src.rx && y1 >= src.cy - src.ry && y0 <= src.cy + src.ry ) return SOURCE_SUBSTEPS;

	}

	return 1;

}

/**
 * 6+N 状态平流 + 内置反应 + 反应钩子 + 注入 + 固体清零 + 出口侵蚀 + 海绵层 + ε 耗散 + 夹紧。
 * 回溯速度 A + u'' − F（读投影后的 vel2，手写双线性到状态像素中心，中点法 RK2），单调三次取样（advect = 'linear' 时双线性，S-F9 对照）。
 */
export function passAdvectState( pk, st, vel2, obs, out, advect = 'cubic' ) {

	const { nx, ny, dx, k, sx, sy, h, A, F } = pk;
	const ds = dx / k, W = nx * dx, H = ny * dx;
	const uv = [ 0, 0 ], um = [ 0, 0 ], v = [ 0, 0, 0, 0 ];
	const sample = advect === 'linear' ? sampleStateLinear : sampleStateCubic;
	const cmb = pk.combustion, dec = pk.decay, ed = pk.edges;
	const hook = pk.reaction && pk.reaction.cpu;
	const noiseAmt = pk.exitNoise;
	for ( let J = 0; J < sy; J ++ ) for ( let I = 0; I < sx; I ++ ) {

		const x = ( I + 0.5 ) * ds, y = ( J + 0.5 ) * ds;
		// 回溯用中点法（RK2）：欧拉一步回溯在旋转场里每步按 1 + (ωh)² 缩放面积、整团丢质量（ω 2 rad/s 时 120 步 −12%），中点法降到 (ωh)⁴ 量级
		sampleVel( vel2, nx, ny, dx, x, y, uv );
		const mx = x - ( A[ 0 ] + uv[ 0 ] - F[ 0 ] ) * h * 0.5, my = y - ( A[ 1 ] + uv[ 1 ] - F[ 1 ] ) * h * 0.5;
		sampleVel( vel2, nx, ny, dx, mx, my, um );
		const bx = ( A[ 0 ] + um[ 0 ] - F[ 0 ] ) * h, by = ( A[ 1 ] + um[ 1 ] - F[ 1 ] ) * h;
		sample( st, sx, sy, ds, x - bx, y - by, v );
		// 内置反应与源注入沿本步回溯路径分 M 段交替（第 4 次返修，SOURCE_SUBSTEPS）：回溯线段 (x − b → x) 的外包盒碰到某个源的外包盒时 M = SOURCE_SUBSTEPS，
		// 否则 M = 1（就是原式）。前 M − 1 段：反应 h/M，再在该段终点 x − b·(1 − (m+1)/M) 按 max 注入；最后一段：反应 h/M、火龄 + h、钩子、在本像素注入（与原式同序）。
		const cell = ( J * sx + I ) >>> 0;
		const M = sourceSubsteps( pk.sources, x, y, bx, by ), hs = h / M;
		const nz = pcgHashU( cell, pk.step, pk.seed );
		for ( let m = 0; m < M; m ++ ) {

			if ( pk.fire ) fireReact( v, cmb, dec, hs );
			else {

				v[ 0 ] *= Math.exp( - dec.cool * hs );
				v[ 1 ] *= Math.exp( - dec.fuel * hs );
				v[ 2 ] *= Math.exp( - dec.soot * hs );

			}

			const last = m === M - 1;
			if ( last ) {

				if ( pk.fire ) v[ 3 ] += h;
				if ( hook ) {

					const r = hook( reactionCtx( pk, vel2, obs, I, J, x, y, [ v[ 0 ], v[ 1 ], v[ 2 ], v[ 3 ] ], uv ) );
					v[ 0 ] = r[ 0 ]; v[ 1 ] = r[ 1 ]; v[ 2 ] = r[ 2 ]; v[ 3 ] = r[ 3 ];

				}

			}

			const f = last ? 0 : 1 - ( m + 1 ) / M;
			injectSources( pk.sources, last ? x : x - bx * f, last ? y : y - by * f, nz, v );

		}

		for ( let s = 0; s < pk.impulses.length; s ++ ) {

			const im = pk.impulses[ s ];
			const w = discWeight( im, x, y );
			v[ 0 ] += im.heat * w; v[ 1 ] += im.fuel * w; v[ 2 ] += im.soot * w;

		}

		if ( sampleScalar( obs, 4, 0, nx, ny, dx, x, y ) < SOLID_CLEAR_CELLS ) {

			v[ 0 ] = 0; v[ 1 ] = 0; v[ 2 ] = 0; v[ 3 ] = 0;

		}

		// 出口侵蚀带（§4.8 第 3 条）：减法侵蚀，噪声跟着环境流走
		let wl = 0, rl = 0;
		if ( ed.left.open ) {

			const w = exitWeight( x, ed.left.bandM, ed.left.spongeM );
			if ( w > wl ) {

				wl = w; rl = ed.left.rate;

			}

		}

		if ( ed.right.open ) {

			const w = exitWeight( W - x, ed.right.bandM, ed.right.spongeM );
			if ( w > wl ) {

				wl = w; rl = ed.right.rate;

			}

		}

		if ( ed.top.open && H - y < ed.top.bandM ) {

			// 内沿不向场内移动。局部段缩短时按比例提高侵蚀率，保留过带的累计侵蚀。
			const { bandM, spongeM, rate } = ed.top;
			const shift = pk.topNoise && bandM > spongeM
				? pk.topNoise * valueNoise2( ( x + pk.noiseOffset[ 0 ] ) / EXIT_NOISE_CELL, pk.time, 0, pk.seed ) : 0;
			const w = exitWeight( H - y, bandM - shift * ( bandM - spongeM ), spongeM );
			if ( w > wl ) {

				wl = w; rl = rate / ( 1 - shift );

			}

		}

		if ( ed.bottom.open ) {

			const w = exitWeight( y, ed.bottom.bandM, ed.bottom.spongeM );
			if ( w > wl ) {

				wl = w; rl = ed.bottom.rate;

			}

		}

		if ( wl > 0 ) {

			const n = valueNoise2( ( x + pk.noiseOffset[ 0 ] ) / EXIT_NOISE_CELL, ( y + pk.noiseOffset[ 1 ] ) / EXIT_NOISE_CELL, 0, pk.seed );
			for ( let c = 0; c < 3; c ++ ) v[ c ] = exitErosion( v[ c ], wl, rl, noiseAmt, n, h );

		}

		const sp = 1 - spongeWeight( pk, x, y );
		const o = cell * 4;
		for ( let c = 0; c < 3; c ++ ) {

			let q = fin( v[ c ] ) * sp;
			q = q - HALF_EPS;
			out[ o + c ] = q < 0 ? 0 : q > ( c === 0 ? TEMP_CLAMP : SCALAR_CLAMP ) ? ( c === 0 ? TEMP_CLAMP : SCALAR_CLAMP ) : q;

		}

		const ag = fin( v[ 3 ] );
		out[ o + 3 ] = ag < 0 ? 0 : ag > SCALAR_CLAMP ? SCALAR_CLAMP : ag;

	}

}

/** 7+N 速度平流：回溯 A + u'' − F（中点法），手写双线性；速度耗散 e^{−decay.velocity·h}；夹紧。 */
export function passAdvectVelocity( pk, vel2, out ) {

	const { nx, ny, dx, h, A, F } = pk;
	const d = Math.exp( - pk.decay.velocity * h );
	const s = [ 0, 0 ], m = [ 0, 0 ];
	for ( let j = 0; j < ny; j ++ ) for ( let i = 0; i < nx; i ++ ) {

		const o = ( j * nx + i ) * 2;
		const x = ( i + 0.5 ) * dx, y = ( j + 0.5 ) * dx;
		const mx = x - ( A[ 0 ] + vel2[ o ] - F[ 0 ] ) * h * 0.5, my = y - ( A[ 1 ] + vel2[ o + 1 ] - F[ 1 ] ) * h * 0.5;
		sampleVel( vel2, nx, ny, dx, mx, my, m );
		const bx = ( A[ 0 ] + m[ 0 ] - F[ 0 ] ) * h, by = ( A[ 1 ] + m[ 1 ] - F[ 1 ] ) * h;
		sampleVel( vel2, nx, ny, dx, x - bx, y - by, s );
		let u = fin( s[ 0 ] * d ), v = fin( s[ 1 ] * d );
		const mag = Math.sqrt( u * u + v * v );
		if ( mag > VEL_CLAMP ) {

			u *= VEL_CLAMP / mag;
			v *= VEL_CLAMP / mag;

		}

		out[ o ] = u;
		out[ o + 1 ] = v;

	}

}

/** 残差探针（测试专用）：对 vel 重算散度（同 divergence 模板、同样处理固体邻居与膨胀源）。 */
export function residualMean( pk, vel, obs, state, scratch ) {

	passDivergence( pk, vel, obs, state, scratch );
	let s = 0, n = 0;
	for ( let c = 0; c < pk.nx * pk.ny; c ++ ) if ( obs[ c * 4 ] >= 0 ) {

		s += Math.abs( scratch[ c ] );
		n ++;

	}

	return n ? s / n : 0;

}

/**
 * 解析初值的 CPU 投影（只给 init 用：初值在 CPU 上算好、投影后再上传，两后端同一份）：
 * 用与 divergence / gradient pass 同一套模板组成的线性算子 L(p) = div(−∇p)（BiCGSTAB），解 L(p) = −div(u0)，再 u = u0 − ∇p。
 * 与 Jacobi 的 5 点模板不同，它和量散度的中心差分完全一致，所以初值的离散散度能压到 ~0。
 */
export function projectInit( pk, vel, obs, { iters = 600, tol = 1e-7 } = {} ) {

	const { nx, ny } = pk;
	const n = nx * ny;
	const q = Object.assign( {}, pk, { sources: [], impulses: [], fire: false } );
	const obs0 = Float32Array.from( obs.subarray( 0, n * 4 ) );
	for ( let c = 0; c < n; c ++ ) {

		obs0[ c * 4 + 1 ] = 0;
		obs0[ c * 4 + 2 ] = 0;

	}

	const zeroV = new Float32Array( n * 2 ), gv = new Float32Array( n * 2 ), dv = new Float32Array( n ), pf = new Float32Array( n );
	const st = new Float32Array( q.sx * q.sy * 4 );
	const L = ( p, out ) => {

		for ( let c = 0; c < n; c ++ ) pf[ c ] = p[ c ];
		passGradient( q, zeroV, pf, obs0, gv );
		passDivergence( q, gv, obs0, st, dv );
		for ( let c = 0; c < n; c ++ ) out[ c ] = obs[ c * 4 ] < 0 ? 0 : dv[ c ];

	};

	passDivergence( q, vel, obs, st, dv );
	const b = new Float64Array( n );
	for ( let c = 0; c < n; c ++ ) b[ c ] = obs[ c * 4 ] < 0 ? 0 : - dv[ c ];
	const x = new Float64Array( n ), r = Float64Array.from( b ), r0 = Float64Array.from( b );
	const p = new Float64Array( n ), v = new Float64Array( n ), s = new Float64Array( n ), t = new Float64Array( n );
	const dot = ( a, c ) => {

		let z = 0;
		for ( let i = 0; i < n; i ++ ) z += a[ i ] * c[ i ];
		return z;

	};

	let rho = 1, alpha = 1, omega = 1;
	const bn = Math.sqrt( dot( b, b ) ) || 1;
	for ( let it = 0; it < iters; it ++ ) {

		const rho1 = dot( r0, r );
		if ( Math.abs( rho1 ) < 1e-300 ) break;
		const beta = ( rho1 / rho ) * ( alpha / omega );
		for ( let i = 0; i < n; i ++ ) p[ i ] = r[ i ] + beta * ( p[ i ] - omega * v[ i ] );
		L( p, v );
		alpha = rho1 / dot( r0, v );
		for ( let i = 0; i < n; i ++ ) s[ i ] = r[ i ] - alpha * v[ i ];
		L( s, t );
		const tt = dot( t, t );
		omega = tt > 0 ? dot( t, s ) / tt : 0;
		for ( let i = 0; i < n; i ++ ) {

			x[ i ] += alpha * p[ i ] + omega * s[ i ];
			r[ i ] = s[ i ] - omega * t[ i ];

		}

		rho = rho1;
		if ( Math.sqrt( dot( r, r ) ) / bn < tol || omega === 0 ) break;

	}

	for ( let c = 0; c < n; c ++ ) pf[ c ] = x[ c ];
	passGradient( pk, vel, pf, obs, gv );
	vel.set( gv );
	return vel;

}

function quantizeArr( a, n, q ) {

	for ( let i = 0; i < n; i ++ ) a[ i ] = q( a[ i ] );

}

// ---------------------------------------------------------------------------
// CpuFluid：按档位容量预分配（运行中换档不另分配缓冲），ping-pong 与 pass 顺序
// ---------------------------------------------------------------------------
export class CpuFluid {

	/** cap = { cells, pixels }：最大格数与状态像素数（各档最大值）。quantize：'none' | 'half'（就近偶舍入）| 'half-rtz'（向零截断，第 3 次返修）。 */
	constructor( cap, { quantize = 'none', advect = 'cubic' } = {} ) {

		this.quantize = quantize;
		this.advect = advect;
		this.vel = [ new Float32Array( cap.cells * 2 ), new Float32Array( cap.cells * 2 ) ];
		this.p = [ new Float32Array( cap.cells ), new Float32Array( cap.cells ) ];
		this.div = new Float32Array( cap.cells );
		this.curl = new Float32Array( cap.cells );
		this.obs = new Float32Array( cap.cells * 4 );
		this.state = [ new Float32Array( cap.pixels * 4 ), new Float32Array( cap.pixels * 4 ) ];
		this.vi = 0; // 当前速度
		this.pi = 0; // 当前压力
		this.si = 0; // 当前状态
		this.g = null;
		this.lastResidual = null;
		this.arrays = 9; // Float32Array 个数（换档不新增，单测锁住）

	}

	setGrid( g ) {

		this.g = g;

	}

	clear() {

		for ( const a of [ ...this.vel, ...this.p, this.div, this.curl, this.obs, ...this.state ] ) a.fill( 0 );
		this.obs.fill( 0 );
		const n = this.g ? this.g.nx * this.g.ny : 0;
		for ( let c = 0; c < n; c ++ ) this.obs[ c * 4 ] = SOLID_FAR;
		this.vi = 0; this.pi = 0; this.si = 0;

	}

	get velocity() {

		return this.vel[ this.vi ];

	}

	get stateCur() {

		return this.state[ this.si ];

	}

	get statePrev() {

		return this.state[ 1 - this.si ];

	}

	/** 跑一步（pk = FluidSimBase.pack(h)）。opts.residual = true 时顺带算投影前后残差（mean|div|），写进 lastResidual。 */
	step( pk, opts = {} ) {

		const q = halfQuantizer( this.quantize ), half = !! q;
		const nc = pk.nx * pk.ny, np = pk.sx * pk.sy;
		pk.anchor = pk.anchor || [ 0, 0 ];
		passObstacle( pk, this.obs );
		if ( half ) quantizeArr( this.obs, nc * 4, q );
		if ( pk.curl ) {

			passCurl( pk, this.vel[ this.vi ], this.curl );
			if ( half ) quantizeArr( this.curl, nc, q );

		}

		const va = this.vel[ this.vi ], vb = this.vel[ 1 - this.vi ];
		passForces( pk, va, pk.curl ? this.curl : null, this.state[ this.si ], this.obs, vb );
		if ( half ) quantizeArr( vb, nc * 2, q );
		passDivergence( pk, vb, this.obs, this.state[ this.si ], this.div );
		if ( half ) quantizeArr( this.div, nc, q );
		const pre = opts.residual ? this._meanAbs( this.div, nc ) : 0;
		for ( let n = 0; n < pk.jacobi; n ++ ) {

			passJacobi( pk, this.p[ this.pi ], this.div, this.obs, this.p[ 1 - this.pi ], n === 0 );
			this.pi = 1 - this.pi;
			if ( half ) quantizeArr( this.p[ this.pi ], nc, q );

		}

		passGradient( pk, vb, this.p[ this.pi ], this.obs, va );
		if ( half ) quantizeArr( va, nc * 2, q );
		if ( opts.residual ) this.lastResidual = { pre, post: residualMean( pk, va, this.obs, this.state[ this.si ], this.div ) };
		passAdvectState( pk, this.state[ this.si ], va, this.obs, this.state[ 1 - this.si ], this.advect );
		this.si = 1 - this.si;
		if ( half ) quantizeArr( this.state[ this.si ], np * 4, q );
		passAdvectVelocity( pk, va, vb );
		if ( half ) quantizeArr( vb, nc * 2, q );
		this.vi = 1 - this.vi;

	}

	_meanAbs( a, n ) {

		let s = 0, c = 0;
		for ( let i = 0; i < n; i ++ ) if ( this.obs[ i * 4 ] >= 0 ) {

			s += Math.abs( a[ i ] );
			c ++;

		}

		return c ? s / c : 0;

	}

	/** 运行中换档 / copyFrom(self)：按同一面片矩形双线性重采样到新网格 g2（不另分配）；压力清零；状态两份都留重采样结果。 */
	resample( g2 ) {

		const g1 = this.g;
		// 速度：当前那份 → 另一份（新尺寸），另一份成为当前
		const vs = this.vel[ this.vi ], vd = this.vel[ 1 - this.vi ];
		const tmp = [ 0, 0 ];
		for ( let j = 0; j < g2.ny; j ++ ) for ( let i = 0; i < g2.nx; i ++ ) {

			sampleVel( vs, g1.nx, g1.ny, g1.dx, ( i + 0.5 ) * g2.dx, ( j + 0.5 ) * g2.dx, tmp );
			vd[ ( j * g2.nx + i ) * 2 ] = tmp[ 0 ];
			vd[ ( j * g2.nx + i ) * 2 + 1 ] = tmp[ 1 ];

		}

		this.vi = 1 - this.vi;
		// 状态：当前 → 另一份，再原样拷回当前（两份相同，low 两步插值第一帧不混进空目标）
		const ss = this.state[ this.si ], sd = this.state[ 1 - this.si ];
		const ds1 = g1.dx / g1.k, ds2 = g2.dx / g2.k;
		const v = [ 0, 0, 0, 0 ];
		for ( let J = 0; J < g2.sy; J ++ ) for ( let I = 0; I < g2.sx; I ++ ) {

			sampleStateLinear( ss, g1.sx, g1.sy, ds1, ( I + 0.5 ) * ds2, ( J + 0.5 ) * ds2, v );
			const o = ( J * g2.sx + I ) * 4;
			sd[ o ] = v[ 0 ]; sd[ o + 1 ] = v[ 1 ]; sd[ o + 2 ] = v[ 2 ]; sd[ o + 3 ] = v[ 3 ];

		}

		ss.set( sd.subarray( 0, g2.sx * g2.sy * 4 ) );
		this.p[ 0 ].fill( 0 ); this.p[ 1 ].fill( 0 );
		for ( let c = 0; c < g2.nx * g2.ny; c ++ ) {

			this.obs[ c * 4 ] = SOLID_FAR;
			this.obs[ c * 4 + 1 ] = 0; this.obs[ c * 4 + 2 ] = 0; this.obs[ c * 4 + 3 ] = 0;

		}

		this.g = g2;

	}

}

/** 一个 sim 在三档下的最大容量（cells、pixels），按面片尺寸与覆盖算。 */
export function capacityFor( size, tierOver = {} ) {

	let cells = 1, pixels = 1;
	for ( const t of Object.keys( FLUID_TIERS ) ) {

		const o = tierOver[ t ] ? Object.assign( {}, tierOver, tierOver[ t ] ) : tierOver;
		const g = gridFor( size, t, { cellsPerM: o.cellsPerM, k: o.k } );
		cells = Math.max( cells, g.nx * g.ny );
		pixels = Math.max( pixels, g.sx * g.sy );

	}

	return { cells, pixels };

}

// ---------------------------------------------------------------------------
// 核心自带的测试反应钩子（§12.1 #23；fluid_check 不带 --hook 时全量对拍用）：
//   A 通道按 0.5/s 转进 B；把 |velocity − ambient|（= |u'|）× 0.1 写进 G；|curl| > 2 处 G 再加 0.05；
//   用到 frame / sdf / pos / world / hash / params 各一点点，让对拍覆盖整张 ctx 字段表。
// ---------------------------------------------------------------------------
export function testReactionCpu( ctx ) {

	const s = ctx.state;
	const tr = s[ 3 ] * 0.5 * ctx.dt;
	const du = Math.hypot( ctx.velocity[ 0 ] - ctx.ambient[ 0 ], ctx.velocity[ 1 ] - ctx.ambient[ 1 ] );
	const g = du * 0.1 + ( Math.abs( ctx.curl ) > 2 ? 0.05 : 0 );
	const r = s[ 0 ] + 0.001 * ctx.params[ 0 ] * ctx.hash( 1 ) + 0.0005 * Math.tanh( ctx.frame[ 0 ] ) * ( ctx.sdf > 3 ? 1 : 0 )
		+ 0.0002 * ( ctx.pos[ 1 ] > 0 ? 1 : 0 ) + 0.0001 * Math.tanh( ctx.world[ 1 ] ) + 0.0001 * ctx.sdfGrad[ 0 ];
	return [ r, g, s[ 2 ] + tr, s[ 3 ] - tr ];

}

// ---------------------------------------------------------------------------
// 气团标定与复核工具（§12.1 #27，v1.6）
// ---------------------------------------------------------------------------
/** 标定分辨率（写死，D9 的 med）：每米 36 格、k 4、不量化。 */
export const PLUME_CAL = Object.freeze( { cellsPerM: 36, k: 4, quantize: 'none' } );

/** D9 两种发射体的标定场景（面片尺寸、源、边界与杯形；§14.1 起步值）。 */
export const PLUME_SCENES = Object.freeze( {
	torch: Object.freeze( {
		// 底边 wall（复审 P2：四边全开时源 y 0.11–0.21 m 整个落在底边侵蚀带 0.195 m 里，新注入的热被侵蚀吃掉；设计书没写火把底边类型，
		// 标定按 wall——火把头下方是火把杆与手，不从下方进来新鲜空气流出烟火；D9 若改底边要用 plume-fit.mjs 重标定）
		size: [ 1.4, 1.3 ], anchor: [ 0.5, 0 ], boundary: { left: 'open', right: 'open', top: 'open', bottom: 'wall' },
		source: { shape: 'ellipse', at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.0 ], noise: 0.45 },
		forces: { buoyancy: 3.2, sootWeight: 0.6 }, statics: []
	} ),
	brazier: Object.freeze( {
		size: [ 2.0, 2.3 ], anchor: [ 0.5, 0 ], boundary: { left: 'open', right: 'open', top: 'open', bottom: 'wall' },
		// 静止火高先定再标定（复审 P1）：source-notes/smoke/fluid/brazier-height.mjs 扫 jet {0.6 … 2.5} × 浮力 {3.2, 4, 5, 6, 8}、火龄二分到 0.30 s，
		// jet 0.6 / 浮力 3.2 只有 0.27 m；按 §14.1 升级顺序 jet 先到上限 1.6、浮力 6 时 0.637 m 仍差一点，浮力放到 8（设计允许的条件上限）得 0.692 m（目标 0.65–0.90），火龄不动
		source: { shape: 'ellipse', at: [ 0, 0.42 ], r: [ 0.24, 0.07 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.6 ], noise: 0.45 },
		forces: { buoyancy: 8, sootWeight: 0.6 }, statics: [ { kind: 'cup', at: [ 0, 0, 0 ], R: 0.36, height: 0.5, wall: 0.04 } ]
	} )
} );

/**
 * 标定后的常数（实测定，source-notes/smoke/fluid/plume-fit.mjs 搜参写入；默认单测只在这些常数上复核）。
 * cells：每格的火龄目标 age、carry、二分得到的 decay.cool 与热包络误差 p90（米）。byKind：一组过不了时按种类各一组（未用时为 null）。
 * spread：PlumeTracker 侧向扩散（m/√s，第 4 次返修方案 B）。
 */
export const PLUME_FIT = Object.freeze( {
	// 实测定（2026-12-13，node source-notes/smoke/fluid/plume-fit.mjs --write；最差 p90 0.0717 m）
	date: '2026-12-13', mix: 5.5, rise: 0.77, spread: 0.05, byKind: null,
	cells: Object.freeze( [
		{ kind: 'torch', age: 0.22, carry: 0.4, script: 'sweep', cool: 20.778807, p90: 0.04966 },
		{ kind: 'torch', age: 0.22, carry: 0.4, script: 'swing', cool: 20.778807, p90: 0.0554 },
		{ kind: 'torch', age: 0.22, carry: 0.5, script: 'sweep', cool: 20.778807, p90: 0.06325 },
		{ kind: 'torch', age: 0.22, carry: 0.5, script: 'swing', cool: 20.778807, p90: 0.05593 },
		{ kind: 'torch', age: 0.22, carry: 0.6, script: 'sweep', cool: 20.778807, p90: 0.06294 },
		{ kind: 'torch', age: 0.22, carry: 0.6, script: 'swing', cool: 20.778807, p90: 0.06914 },
		{ kind: 'torch', age: 0.25, carry: 0.4, script: 'sweep', cool: 17.731353, p90: 0.05463 },
		{ kind: 'torch', age: 0.25, carry: 0.4, script: 'swing', cool: 17.731353, p90: 0.07133 },
		{ kind: 'torch', age: 0.25, carry: 0.5, script: 'sweep', cool: 17.731353, p90: 0.05364 },
		{ kind: 'torch', age: 0.25, carry: 0.5, script: 'swing', cool: 17.731353, p90: 0.05836 },
		{ kind: 'torch', age: 0.25, carry: 0.6, script: 'sweep', cool: 17.731353, p90: 0.0675 },
		{ kind: 'torch', age: 0.25, carry: 0.6, script: 'swing', cool: 17.731353, p90: 0.06889 },
		{ kind: 'torch', age: 0.27, carry: 0.4, script: 'sweep', cool: 17.042064, p90: 0.06179 },
		{ kind: 'torch', age: 0.27, carry: 0.4, script: 'swing', cool: 17.042064, p90: 0.07166 },
		{ kind: 'torch', age: 0.27, carry: 0.5, script: 'sweep', cool: 17.042064, p90: 0.05697 },
		{ kind: 'torch', age: 0.27, carry: 0.5, script: 'swing', cool: 17.042064, p90: 0.07095 },
		{ kind: 'torch', age: 0.27, carry: 0.6, script: 'sweep', cool: 17.042064, p90: 0.06525 },
		{ kind: 'torch', age: 0.27, carry: 0.6, script: 'swing', cool: 17.042064, p90: 0.06968 },
		{ kind: 'brazier', age: 0.27, carry: 0.5, script: 'gust', cool: 16.37957, p90: 0.03799 },
		{ kind: 'brazier', age: 0.3, carry: 0.5, script: 'gust', cool: 15.130843, p90: 0.04707 },
		{ kind: 'brazier', age: 0.33, carry: 0.5, script: 'gust', cool: 12.911728, p90: 0.06609 }
	] )
} );

/**
 * 取标定值（FluidSlab 的 plume: { mix: 'auto', rise: 'auto', preset } 用它）：preset 'torch' / 'brazier' 且 PLUME_FIT.byKind 有该组时取该组，否则取全网格那组。
 * 纯函数、不改任何模块级对象（v1.6 复审 P2：原先在载入时改写 fluid-core 的 PLUME_DEFAULTS，结果取决于导入顺序）。
 */
export function plumePreset( preset = 'torch', fit = PLUME_FIT ) {

	const k = fit.byKind && fit.byKind[ preset ];
	return { mix: k ? k.mix : fit.mix, rise: k ? k.rise : fit.rise, spread: ( k ? k.spread : fit.spread ) ?? 0, calibrated: fit.date !== 'pending' };

}

/**
 * 建一个标定 / 复核用的 CpuFluid 场景，返回 { g, fluid, pk(h, io, lp), advance(h, io), lp, … }。opts 覆盖 cool / radiate / jet / buoyancy / carry / carryTau 等。
 * advance 与 FluidSimBase.step 同一套源回拉（§4.4 方案 A）：carry 目标按 carryTau 低通、沿运动方向只补不减。
 */
export function makeScene( kind, opts = {} ) {

	const sc = PLUME_SCENES[ kind ];
	const cal = Object.assign( {}, PLUME_CAL, opts.cal || {} );
	const g = gridFor( sc.size, 'med', { cellsPerM: cal.cellsPerM, k: cal.k } );
	const fluid = new CpuFluid( { cells: g.nx * g.ny, pixels: g.sx * g.sy }, { quantize: cal.quantize } );
	fluid.setGrid( g );
	fluid.clear();
	const src = Object.assign( {}, sc.source, opts.source || {} );
	if ( opts.jet !== undefined ) src.velocity = [ 0, opts.jet ];
	const decay = Object.assign( { cool: 1.2, radiate: 0.8, soot: 0.25, fuel: 0.5, velocity: 0.2 }, opts.decay || {} );
	if ( opts.cool !== undefined ) decay.cool = opts.cool;
	const forces = Object.assign( {}, sc.forces, opts.forces || {} );
	if ( opts.buoyancy !== undefined ) forces.buoyancy = opts.buoyancy;
	const carry = opts.carry ?? 0.5, carryTau = opts.carryTau ?? CARRY_TAU;
	const lp = { on: false, ct: [ 0, 0 ], fe: [ 0, 0 ] };
	const [ W, H ] = g.size;
	const edges = {};
	for ( const [ side, L ] of [ [ 'left', W ], [ 'right', W ], [ 'top', H ], [ 'bottom', H ] ] ) {

		const open = sc.boundary[ side ] === 'open';
		const bandM = open ? 0.15 * L : 0, spongeM = open ? 0.06 * L : 0;
		edges[ side ] = { open, bandM, spongeM, rate: open ? exitRateFor( bandM - spongeM ) : 0 }; // 与 FluidSimBase.edges 同一个 exitRateFor（复审 P2）

	}

	const anchor = [ W * sc.anchor[ 0 ], H * sc.anchor[ 1 ] ];
	const state = { step: 0, noise: [ 0, 0 ], seed: opts.seed ?? 7 };
	const staticsBase = sc.statics;
	const pk = ( h, { A = [ 0, 0 ], Fe = [ 0, 0 ] } = {}, l = null ) => {

		const F = Fe; // 标定不开漂移：网格随发射体平移
		const raw = [ carry * ( Fe[ 0 ] - A[ 0 ] ), carry * ( Fe[ 1 ] - A[ 1 ] ) ];
		const aw = [ anchor[ 0 ], anchor[ 1 ], 0 ];
		return {
			nx: g.nx, ny: g.ny, k: g.k, sx: g.sx, sy: g.sy, dx: g.dx, h, jacobi: opts.jacobi ?? 12, curl: true, vorticity: opts.vorticity ?? 0.22, noiseCurl: 0,
			A, F, Fe, ...sourceMotion( l, Fe, raw ), yawCos: 1, upTB: [ 0, 1 ], origin: [ 0, 0, 0 ], T: [ 1, 0, 0 ], B: [ 0, 1, 0 ], anchor,
			edges, open: [ edges.left.open, edges.right.open, edges.bottom.open, edges.top.open ], exitNoise: 0.4,
			combustion: { ignite: 0.35, burnRate: 6, heatPerFuel: 1.4, sootPerFuel: 0.35, expand: 0.6 }, decay, forces, fire: true,
			sources: [ { cx: anchor[ 0 ] + src.at[ 0 ], cy: anchor[ 1 ] + src.at[ 1 ], rx: src.r[ 0 ], ry: src.r[ 1 ], fuel: src.fuel, heat: src.heat, soot: 0, jx: src.velocity[ 0 ], jy: src.velocity[ 1 ], noise: src.noise, expand: 0 } ],
			impulses: [], statics: staticsBase.map( ( s ) => scenePack( s, aw ) ), colliders: [], reactionParams: new Float32Array( 8 ), reaction: null,
			step: state.step, seed: state.seed, noiseOffset: state.noise.slice(), time: state.step * h, bakedStatic: null, quantize: cal.quantize
		};

	};

	const advance = ( h, io = {} ) => {

		const A = io.A || [ 0, 0 ], Fe = io.Fe || [ 0, 0 ];
		carryLowPass( lp, [ carry * ( Fe[ 0 ] - A[ 0 ] ), carry * ( Fe[ 1 ] - A[ 1 ] ) ], Fe, h, carryTau );
		const p = pk( h, io, lp );
		fluid.step( p );
		state.noise[ 0 ] += ( p.F[ 0 ] - p.A[ 0 ] ) * h;
		state.noise[ 1 ] += ( p.F[ 1 ] - p.A[ 1 ] ) * h;
		state.step ++;
		return p;

	};

	return { g, fluid, pk, advance, lp, edges, anchor, source: src, carry, rSrc: sourceHalfWidth( [ src ] ) };

}

function scenePack( s, aw ) {

	return packCollider( Object.assign( {}, s, { at: [ aw[ 0 ] + s.at[ 0 ], aw[ 1 ] + s.at[ 1 ], aw[ 2 ] + s.at[ 2 ] ] } ) );

}

/**
 * 可见火龄与静止火高（唯一定义，§12.1 #27）：静止无风，先稳燃 warm 秒，之后 n 步每步从源中心放一个示踪点，
 * 与平流同一速度场（A + u'' − F，这里 A = F = 0）推进；示踪点处温度（状态双线性）降到 FIRE_GLOW 以下那一刻记年龄与离源高度。返回两者的中位数。
 */
export function visibleAgeCpu( kind, opts = {}, { warm = 0.8, seeds = 40, maxAge = 1.2 } = {} ) {

	const sc = makeScene( kind, opts );
	const h = 1 / 60;
	for ( let s = 0; s < Math.round( warm * 60 ); s ++ ) sc.advance( h );
	const src = sc.source, a = sc.anchor;
	const tr = [];
	const ages = [], heights = [];
	const uv = [ 0, 0 ];
	const g = sc.g, ds = g.dx / g.k;
	const steps = seeds + Math.ceil( maxAge * 60 ) + 2;
	for ( let s = 0; s < steps; s ++ ) {

		if ( s < seeds ) tr.push( { x: a[ 0 ] + src.at[ 0 ], y: a[ 1 ] + src.at[ 1 ], age: 0, hot: false, done: false } );
		sc.advance( h );
		const vel = sc.fluid.vel[ 1 - sc.fluid.vi ]; // 本步的 velocity''（平流用的那份）
		const st = sc.fluid.stateCur;
		for ( const p of tr ) {

			if ( p.done ) continue;
			sampleVel( vel, g.nx, g.ny, g.dx, p.x, p.y, uv );
			p.x += uv[ 0 ] * h; p.y += uv[ 1 ] * h; p.age += h;
			const T = sampleScalar( st, 4, 0, g.sx, g.sy, ds, p.x, p.y );
			if ( T >= FIRE_GLOW ) p.hot = true;
			else if ( p.hot || p.age > 0.1 ) {

				p.done = true;
				ages.push( p.age );
				heights.push( p.y - ( a[ 1 ] + src.at[ 1 ] ) );

			}

			if ( ! p.done && p.age > maxAge ) {

				p.done = true;
				ages.push( p.age );
				heights.push( p.y - ( a[ 1 ] + src.at[ 1 ] ) );

			}

		}

	}

	const med = ( arr ) => {

		const s = arr.slice().sort( ( x, y ) => x - y );
		return s.length ? s[ s.length >> 1 ] : 0;

	};

	return { age: med( ages ), height: med( heights ), n: ages.length };

}

/** 二分 decay.cool 使可见火龄 = target（± tol）。 */
export function fitCool( kind, target, opts = {}, { lo = 0.5, hi = 80, tol = 0.004, iters = 16 } = {} ) {

	let best = null;
	for ( let i = 0; i < iters; i ++ ) {

		const mid = Math.sqrt( lo * hi );
		const r = visibleAgeCpu( kind, Object.assign( {}, opts, { cool: mid } ) );
		best = { cool: mid, age: r.age, height: r.height };
		if ( Math.abs( r.age - target ) <= tol ) break;
		if ( r.age > target ) lo = mid; else hi = mid;

	}

	return best;

}

/** 三段标定脚本：{ kind, t0, t1, window: [a, b]（量误差的时段）, io(t) → { A, Fe } }。 */
export const PLUME_SCRIPTS = Object.freeze( {
	sweep: Object.freeze( { kind: 'torch', t0: 0.4, t1: 2.0, window: [ 1.0, 1.95 ], io: ( t ) => ( { A: [ 0, 0 ], Fe: [ D9_SCRIPTS.torchSweep( t ), 0 ] } ) } ),
	swing: Object.freeze( { kind: 'torch', t0: 6.1, t1: 7.8, window: [ 6.7, 7.75 ], io: ( t ) => ( { A: [ 0, 0 ], Fe: [ D9_SCRIPTS.torchS( t ), 0 ] } ) } ),
	gust: Object.freeze( { kind: 'brazier', t0: 3.8, t1: 6.4, window: [ 4.4, 6.4 ], io: ( t ) => ( { A: [ D9_SCRIPTS.gust( t )[ 0 ], 0 ], Fe: [ 0, 0 ] } ) } )
} );

/**
 * 一段脚本下 CpuFluid 的热区记录（贵的那一半，与 PlumeTracker 参数无关；第 4 次返修拆出来，标定时每格只模拟一次）：
 * 逐步记 io（A、F_e）与低通后的 carry 目标（气团初速用它，与源注入同一个值），采样步与急停后 0.4 s 内记热区沿 T 的两端 lo / hi 与热区顶 top（相对发射体锚点）。
 */
export function plumeTrace( opts, scriptName, { stationary = false } = {} ) {

	const scr = PLUME_SCRIPTS[ scriptName ];
	const sc = makeScene( scr.kind, opts );
	const h = 1 / 60;
	const g = sc.g, ds = g.dx / g.k;
	const a = sc.anchor;
	const src = sc.source;
	const stop = scriptName === 'sweep' ? 1.5 : scriptName === 'swing' ? 7.3 : null;
	const steps = [];
	const n = Math.round( ( scr.t1 - scr.t0 ) * 60 );
	for ( let s = 0; s < n; s ++ ) {

		const t = scr.t0 + s * h;
		const io = scr.io( t );
		if ( stationary ) io.Fe = [ 0, 0 ]; // 保留原脚本的时窗、风、种子和场景，只取消发射体运动
		sc.advance( h, io );
		const tt = t + h;
		const inWin = tt >= scr.window[ 0 ] - 1e-9 && tt <= scr.window[ 1 ] + 1e-9;
		const sample = inWin && Math.abs( Math.round( ( tt - scr.window[ 0 ] ) / 0.05 ) * 0.05 - ( tt - scr.window[ 0 ] ) ) < h / 2;
		const afterStop = stop !== null && tt > stop && tt <= stop + 0.4 + 1e-9;
		const rec = { A: io.A.slice(), Fe: io.Fe.slice(), ct: sc.lp.ct.slice(), sample, afterStop, lo: 0, hi: 0, top: 0 };
		steps.push( rec );
		if ( ! sample && ! afterStop ) continue;
		const st = sc.fluid.stateCur;
		let lo = Infinity, hi = - Infinity, top = - Infinity;
		for ( let J = 0; J < g.sy; J ++ ) for ( let I = 0; I < g.sx; I ++ ) if ( st[ ( J * g.sx + I ) * 4 ] > FIRE_GLOW ) {

			const x = ( I + 0.5 ) * ds - a[ 0 ];
			if ( x < lo ) lo = x;
			if ( x > hi ) hi = x;
			const y = ( J + 0.5 ) * ds - a[ 1 ];
			if ( y > top ) top = y;

		}

		const rs = sc.rSrc;
		if ( lo === Infinity ) {

			lo = src.at[ 0 ] - rs; hi = src.at[ 0 ] + rs;

		}

		rec.lo = Math.min( lo, src.at[ 0 ] - rs ); rec.hi = Math.max( hi, src.at[ 0 ] + rs ); rec.top = top;

	}

	const e = sc.edges;
	return { script: scriptName, kind: scr.kind, carry: opts.carry ?? 0.5, size: g.size.slice(), anchor: a.slice(), src: { at: src.at.slice(), r: src.r.slice(), velocity: src.velocity.slice() },
		band: { left: e.left.open ? e.left.bandM : 0, right: e.right.open ? e.right.bandM : 0, top: e.top.open ? e.top.bandM : 0 },
		rSrc: sc.rSrc, dir: scriptName === 'sweep' ? - 1 : 1, steps };

}

/**
 * 用一份 plumeTrace 的记录回放 PlumeTracker（便宜的那一半）：每步从源中心放一个气团（初速 = 低通 carry 目标 + jet，出生半宽 = 源半宽），
 * 侵蚀带与场景一致（与 AnchorDrift 同样传 band，进带的气团不再算热），
 * 采样步比热区两端与热包络两端（年龄 ≤ hot，并上源），报两端误差 p90、竖直诊断 p90Top、急停后 0.4 s 内两者的最大前伸。
 */
export function trackerError( trace, plume ) {

	const h = 1 / 60;
	const tracker = new PlumeTracker( { mix: plume.mix, rise: plume.rise, life: 2.0, hot: plume.hot, spread: plume.spread ?? 0 } );
	const [ W, H ] = trace.size, a = trace.anchor, src = trace.src, rs = trace.rSrc, dir = trace.dir;
	const bounds = { x0: - a[ 0 ], x1: W - a[ 0 ], y0: - a[ 1 ], y1: H - a[ 1 ] };
	const errLo = [], errHi = [], errTop = [];
	let reachCpu = 0, reachTr = 0, halfCpu = 0, halfTracker = 0;
	for ( const r of trace.steps ) {

		tracker.emit( [ src.at[ 0 ], src.at[ 1 ] ], [ r.ct[ 0 ] + src.velocity[ 0 ], r.ct[ 1 ] + src.velocity[ 1 ] ], 1, 0, src.r[ 0 ] );
		tracker.step( h, r.A, r.Fe, bounds, trace.band, null, trace.carry );
		if ( ! r.sample && ! r.afterStop ) continue;
		const env = tracker.envelope( rs, plume.hot, src.at[ 0 ] ).env;
		if ( r.sample ) {

			errLo.push( Math.abs( r.lo - env[ 0 ] ) );
			errHi.push( Math.abs( r.hi - env[ 1 ] ) );
			// 竖直量法只作诊断（复审 P1：沿 T 的两端读数与 rise 无关，rise 只改竖直位置）：热区顶 vs 热气团顶（年龄 ≤ hot 的气团最高点，并上源顶）
			const srcTop = src.at[ 1 ] + src.r[ 1 ];
			errTop.push( Math.abs( Math.max( r.top, srcTop ) - Math.max( srcTop, tracker.topHot( plume.hot ) ) ) );

		}

		if ( r.afterStop ) {

			halfCpu = Math.max( halfCpu, ( r.hi - r.lo ) / 2 );
			halfTracker = Math.max( halfTracker, ( env[ 1 ] - env[ 0 ] ) / 2 );
			reachCpu = Math.max( reachCpu, dir > 0 ? r.hi : - r.lo );
			reachTr = Math.max( reachTr, dir > 0 ? env[ 1 ] : - env[ 0 ] );

		}

	}

	const p90 = ( arr ) => {

		const s = arr.slice().sort( ( x, y ) => x - y );
		return s.length ? s[ Math.min( s.length - 1, Math.floor( s.length * 0.9 ) ) ] : 0;

	};

	return { p90: p90( errLo.concat( errHi ) ), p90Lo: p90( errLo ), p90Hi: p90( errHi ), p90Top: p90( errTop ), reachCpu, reachTracker: reachTr, halfCpu, halfTracker, samples: errLo.length };

}

/**
 * 一段脚本下 CpuFluid 热区（温度 > FIRE_GLOW 的状态像素沿 T 的范围，相对发射体锚点）与 PlumeTracker 热包络（年龄 ≤ hot 并上源）的两端误差 p90。
 * 另报急停后 0.4 s 内两者的最大前伸（发射体运动方向上热区前端相对发射体的最大位移）。= trackerError( plumeTrace( opts, scriptName ), plume )。
 */
export function plumeEnvelopeError( opts, scriptName, plume ) {

	return trackerError( plumeTrace( opts, scriptName ), plume );

}

/**
 * 在已有每格 trace 上搜 PlumeTracker 参数（便宜，只回放气团）：cells = [{ kind, age, carry, script, cool, height, trace }]，
 * 在 mixes × spreads × rises 上取全部格最差 p90 最小的一组；同最差 p90（差 < 1e-9）时取最差 p90Top 小的（rise 只影响竖直诊断）。
 */
export function plumeSearch( cells, { mixes = [ 0.5, 1, 1.5, 2, 3, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 10, 14, 20 ], spreads = [ 0, 0.025, 0.05, 0.075, 0.1, 0.125, 0.15, 0.175, 0.2, 0.25, 0.3 ], rises = [ 0.6, 0.65, 0.7, 0.75, 0.77, 0.8, 0.85, 0.9, 0.95, 1.0, 1.4 ], log = null } = {} ) {

	let best = null;
	for ( const mix of mixes ) for ( const spread of spreads ) for ( const rise of rises ) {

		let worst = 0, worstTop = 0;
		const per = [];
		for ( const c of cells ) {

			const e = trackerError( c.trace, { mix, rise, spread, hot: c.age } );
			per.push( { p90: e.p90, p90Top: e.p90Top } );
			worst = Math.max( worst, e.p90 ); worstTop = Math.max( worstTop, e.p90Top );
			if ( best && worst > best.p90 + 1e-9 ) break;

		}

		if ( ! best || worst < best.p90 - 1e-9 || ( Math.abs( worst - best.p90 ) <= 1e-9 && worstTop < best.p90Top ) ) best = { mix, rise, spread, p90: worst, p90Top: worstTop, per };

	}

	if ( log ) log( `搜参 ${cells.map( ( c ) => c.kind ).filter( ( k, i, a ) => a.indexOf( k ) === i ).join( '+' )}：mix ${best.mix} spread ${best.spread} rise ${best.rise} → 最差 p90 ${best.p90.toFixed( 4 )}` );
	return { mix: best.mix, rise: best.rise, spread: best.spread, p90: best.p90, p90Top: best.p90Top,
		cells: cells.map( ( c, i ) => ( { kind: c.kind, age: c.age, carry: c.carry, script: c.script, cool: c.cool, height: c.height, p90: best.per[ i ].p90, p90Top: best.per[ i ].p90Top } ) ) };

}

/**
 * 搜参（串行版；plume-fit.mjs 用 worker 并行做贵的两步后直接调 plumeSearch）：grid = [{ kind, age, carry, script }]，
 * 每个 (种类, 火龄) 先二分 cool 得到火龄（静止无风，carry 不影响，三个 carry 共用一次二分），每格模拟一次 trace，再 plumeSearch。
 */
export function plumeFit( grid, opts = {} ) {

	const fits = new Map();
	const cells = grid.map( ( c ) => {

		const key = `${c.kind}|${c.age}`;
		if ( ! fits.has( key ) ) fits.set( key, fitCool( c.kind, c.age, Object.assign( {}, c.opts || {}, { carry: c.carry } ) ) );
		const f = fits.get( key );
		return Object.assign( {}, c, { cool: f.cool, ageMeasured: f.age, height: f.height, trace: plumeTrace( Object.assign( {}, c.opts || {}, { cool: f.cool, carry: c.carry } ), c.script ) } );

	} );
	return plumeSearch( cells, opts );

}

/**
 * #27 的参数网格：火把可见火龄 {0.22, 0.25, 0.27} × carry {0.4, 0.5, 0.6}，每格横扫与 S 形挥两段脚本都跑（第 3 次返修 P2：原先每格只跑一种，
 * carry 0.5 只跑 S 形挥、0.4 / 0.6 只跑横扫）；火盆 {0.27, 0.30, 0.33}（carry 0.5，阵风）。
 */
export const PLUME_GRID = Object.freeze( [
	...[ 0.22, 0.25, 0.27 ].flatMap( ( age ) => [ 0.4, 0.5, 0.6 ].flatMap( ( carry ) => [ 'sweep', 'swing' ].map( ( script ) => ( { kind: 'torch', age, carry, script } ) ) ) ),
	...[ 0.27, 0.30, 0.33 ].map( ( age ) => ( { kind: 'brazier', age, carry: 0.5, script: 'gust' } ) )
] );

// ---------------------------------------------------------------------------
// CpuSimCore：FluidSimBase + CpuFluid（不 import three）。CPU 后端的全部逻辑在这里，Node 单测直接用；
// fluid-cpu-sim.js 的 CpuFluidSim 只在它上面加数据贴图与显示节点。
// ---------------------------------------------------------------------------
export class CpuSimCore extends FluidSimBase {

	constructor( o = {} ) {

		super( o );
		this.backend = 'cpu';
		const cap = capacityFor( this.size, this.tierOver );
		this.fluid = new CpuFluid( cap, { quantize: this.quantize, advect: o.advect || 'cubic' } );
		this._baked = {};
		for ( const t of TIER_NAMES ) this._baked[ t ] = this._bake( this.gridFor( t ) );
		this._targetsOn = false;
		this._gridNominal = this.gridFor();
		this._bakedStatic = null;
		if ( this.tierOn( this.tier ) ) this._resizeTargets( this.gridFor(), 'grow' );

	}

	_bake( g ) {

		if ( ! this.bakers.length ) return null;
		const a = new Float32Array( g.nx * g.ny );
		const anc = [ g.size[ 0 ] * this.anchorUV[ 0 ], g.size[ 1 ] * this.anchorUV[ 1 ] ];
		for ( let j = 0; j < g.ny; j ++ ) for ( let i = 0; i < g.nx; i ++ ) {

			let d = SOLID_FAR;
			for ( const f of this.bakers ) d = Math.min( d, f( ( i + 0.5 ) * g.dx - anc[ 0 ], ( j + 0.5 ) * g.dx - anc[ 1 ] ) / g.dx );
			a[ j * g.nx + i ] = d;

		}

		return a;

	}

	_resizeTargets( g, mode ) {

		const f = this.fluid;
		if ( mode === 'shrink' ) {

			this._targetsOn = false;
			this._gridNominal = this.gridFor();
			this._bakedStatic = null;
			this._onTargets();
			return;

		}

		if ( mode === 'resample' && f.g ) {

			f.resample( g );
			this.tierSwitchPasses += 3; // 速度重采样、状态重采样、状态拷回（压力清零不计）

		} else {

			f.setGrid( g );
			f.clear();

		}

		this._targetsOn = true;
		this._gridNominal = g;
		this._bakedStatic = this._baked[ this.tier ];
		this._onTargets();

	}

	_onTargets() {}

	_clearTargets() {

		if ( ! this._targetsOn ) return;
		this.fluid.clear();
		this._onTargets();

	}

	_applyInit( args ) {

		const f = this.fluid, g = f.g;
		if ( ! g ) return;
		const anc = this.anchorGrid();
		const A = this.pack( 0 ).A;
		const vel = f.velocity;
		if ( args.velocity ) for ( let j = 0; j < g.ny; j ++ ) for ( let i = 0; i < g.nx; i ++ ) {

			const v = args.velocity( ( i + 0.5 ) * g.dx - anc[ 0 ], ( j + 0.5 ) * g.dx - anc[ 1 ] );
			vel[ ( j * g.nx + i ) * 2 ] = v[ 0 ] - A[ 0 ];
			vel[ ( j * g.nx + i ) * 2 + 1 ] = v[ 1 ] - A[ 1 ];

		}

		if ( args.velocity && args.project !== false ) {

			const pk = this.pack( 1 / 60 );
			passObstacle( pk, f.obs );
			projectInit( pk, vel, f.obs );

		}

		if ( args.state ) {

			const ds = g.dx / g.k;
			for ( const st of f.state ) for ( let J = 0; J < g.sy; J ++ ) for ( let I = 0; I < g.sx; I ++ ) {

				const v = args.state( ( I + 0.5 ) * ds - anc[ 0 ], ( J + 0.5 ) * ds - anc[ 1 ] );
				if ( v ) st.set( v, ( J * g.sx + I ) * 4 );

			}

		}

		this._onTargets();

	}

	_advance( pk ) {

		this.fluid.step( pk, { residual: !! this.wantResidual } );
		this._onTargets();

	}

	/** 相对发射体锚点的面片平面米 → 世界切向速度 [vT, vB] = A + u'（与着色器同一双线性）；不推进模拟。 */
	sampleVelocity( x, y ) {

		const g = this.fluid.g;
		if ( ! this._targetsOn || ! g ) return [ 0, 0 ];
		const anc = this.anchorGrid(), A = this.pack( 0 ).A;
		const out = sampleVel( this.fluid.velocity, g.nx, g.ny, g.dx, x + anc[ 0 ], y + anc[ 1 ], [ 0, 0 ] );
		return [ A[ 0 ] + out[ 0 ], A[ 1 ] + out[ 1 ] ];

	}

	sampleState( x, y ) {

		const g = this.fluid.g;
		if ( ! this._targetsOn || ! g ) return [ 0, 0, 0, 0 ];
		const anc = this.anchorGrid();
		return sampleStateLinear( this.fluid.stateCur, g.sx, g.sy, g.dx / g.k, x + anc[ 0 ], y + anc[ 1 ], [ 0, 0, 0, 0 ] );

	}

	/** 测试探针：'state' | 'velocity' | 'residual' | 'nan'；rect = [x0, y0, w, h]。 */
	async probe( kind, { rect = null } = {} ) {

		return this.probeSync( kind, { rect } );

	}

	probeSync( kind, { rect = null } = {} ) {

		const f = this.fluid, g = f.g;
		if ( ! this._targetsOn || ! g ) return kind === 'nan' ? 0 : new Float32Array( 0 );
		if ( kind === 'nan' ) {

			let n = 0;
			const a = f.stateCur, v = f.velocity;
			for ( let i = 0; i < g.sx * g.sy * 4; i ++ ) if ( ! Number.isFinite( a[ i ] ) ) n ++;
			for ( let i = 0; i < g.nx * g.ny * 2; i ++ ) if ( ! Number.isFinite( v[ i ] ) ) n ++;
			return n;

		}

		if ( kind === 'residual' ) return f.lastResidual ? f.lastResidual.post / Math.max( f.lastResidual.pre, 1e-9 ) : 0;
		const isState = kind === 'state';
		const W = isState ? g.sx : g.nx, H = isState ? g.sy : g.ny, ch = isState ? 4 : 2, src = isState ? f.stateCur : f.velocity;
		const [ x0, y0, w, h ] = rect || [ 0, 0, W, H ];
		const out = new Float32Array( w * h * ch );
		for ( let j = 0; j < h; j ++ ) for ( let i = 0; i < w; i ++ ) for ( let c = 0; c < ch; c ++ ) out[ ( j * w + i ) * ch + c ] = src[ ( ( y0 + j ) * W + x0 + i ) * ch + c ];
		return out;

	}

	/** 按两张面片的世界坐标系仿射重采样（含面内旋转，速度换基）；'self' 是换档用的同面片重采样（setTier 已做，这里空操作）。 */
	copyFrom( other, { map = 'world' } = {} ) {

		if ( map === 'self' ) return;
		const src = other.fluid, g2 = this.fluid.g, g1 = src.g;
		if ( ! g1 || ! g2 ) return;
		const M = affineMap( other.frame, this.frame );
		const ds1 = g1.dx / g1.k, ds2 = g2.dx / g2.k, v = [ 0, 0, 0, 0 ], u = [ 0, 0 ];
		const st = this.fluid.stateCur;
		for ( let J = 0; J < g2.sy; J ++ ) for ( let I = 0; I < g2.sx; I ++ ) {

			const [ xs, ys ] = M.map( ( I + 0.5 ) * ds2, ( J + 0.5 ) * ds2 );
			const inside = xs >= 0 && ys >= 0 && xs <= g1.sx * ds1 && ys <= g1.sy * ds1;
			if ( inside ) sampleStateLinear( src.stateCur, g1.sx, g1.sy, ds1, xs, ys, v );
			else v.fill( 0 );
			st.set( v, ( J * g2.sx + I ) * 4 );

		}

		this.fluid.statePrev.set( st.subarray( 0, g2.sx * g2.sy * 4 ) );
		const vel = this.fluid.velocity;
		for ( let j = 0; j < g2.ny; j ++ ) for ( let i = 0; i < g2.nx; i ++ ) {

			const [ xs, ys ] = M.map( ( i + 0.5 ) * g2.dx, ( j + 0.5 ) * g2.dx );
			sampleVel( src.velocity, g1.nx, g1.ny, g1.dx, xs, ys, u );
			const w = M.vel( u[ 0 ], u[ 1 ] );
			vel[ ( j * g2.nx + i ) * 2 ] = w[ 0 ];
			vel[ ( j * g2.nx + i ) * 2 + 1 ] = w[ 1 ];

		}

		this._onTargets();

	}

	warm() {}

	/** 当前活动网格尺寸（关闭时 [1, 1]）。 */
	activeRes() {

		if ( ! this._targetsOn ) return { res: [ 1, 1 ], stateRes: [ 1, 1 ] };
		const g = this.fluid.g;
		return { res: [ g.nx, g.ny ], stateRes: [ g.sx, g.sy ] };

	}

	/** CPU 后端的已分配显存 = 当前那套数据贴图（Float32 RGBA：状态两份、速度、障碍、旋度）。 */
	_allocatedKB() {

		const a = this.activeRes();
		const cells = a.res[ 0 ] * a.res[ 1 ], px = a.stateRes[ 0 ] * a.stateRes[ 1 ];
		const curl = this._targetsOn && FLUID_TIERS[ this.tier ].curl ? cells : 1;
		return ( px * 2 + cells * 2 + curl ) * 16 / 1024;

	}

	info() {

		const i = super.info();
		const a = this.activeRes();
		i.activeRes = a.res;
		i.activeStateRes = a.stateRes;
		return i;

	}

	dispose() {

		if ( this.present ) this.release();

	}

}
