// water-core.js —— F02 溪流冲刷石块（D10）的纯函数、布局常数与泡沫反应 CPU 半边（不 import three，Node 直接单测）。
//
// 设计书 FLUID-DESIGN v1.6 §14.2（ART-D10）：
//   - 水平面片 mode: 'ground'，8.0 × 3.2 m，anchor: [0.5, 0.5]（中心）；面片局部坐标 x ∈ [-4, +4]（世界 +X 下游），y ∈ [-1.6, +1.6]（世界 -Z）。
//   - 河槽整体高出舞台地面 y = 0：河床最低 +0.04 m，水面 +0.26 m，岸顶 +0.315 m，外裙缓坡接地并软边淡出，不改 stage.js。
//   - 3 块静态石头与不规则岸线烘焙为静态 SDF（返回米，核心 _bake 除 dx 得格距）；势流初值（均匀来流 + 圆柱偶极子）；
//   - 泡沫反应钩子 CPU 半边 foamReactionCpu（与 F02-water-stream.js TSL 半边逐运算同式，fluid_check.py --hook 对拍）；
//   - 解析环波 ringWave（Cauchy–Poisson 内密外疏、环心随来流 A 平移、静态障碍内 1 格内淡到 0，思路借 ultra-elements water.js:314-330 MIT）；
//   - 岸边湿痕曲线（N13，3–6 s 变干）、折射幅度限幅（支持 scale ≠ 1）、三档配置与路径节拍。
import { DISTORTION_MAX } from '../distortion.js';

export const D10_CYCLE = 8.0;
export const D10_STREAM_SIZE = Object.freeze( [ 8.0, 3.2 ] );
export const D10_STREAM_SPEED = 1.2; // 环境来流速度（m/s，沿世界 +X）
export const D10_WATER_Y = 0.26; // 水面高于舞台地面的高度（m）
export const D10_BED_MIN_Y = 0.04; // 河床最深处高度（m，> 0 避免与 y = 0 舞台地面冲突）
export const D10_BANK_TOP_Y = 0.315; // 自然缓坡岸顶高度（仅高出水面 5.5 cm，消除方槽感）
export const D10_MAX_DEPTH = D10_WATER_Y - D10_BED_MIN_Y; // 0.22 m
export const D10_WET_DRY_S = 4.5; // N13 岸边湿痕干透时长（3–6 s）

export const D10_LAYER_NAMES = Object.freeze( [ 'water', 'refraction', 'caustics', 'splash', 'wetMark' ] );
export const D10_FLUID_LAYERS = Object.freeze( [ 'water' ] );

export const D10_BEATS = Object.freeze( {
	stickStart: 1.5,
	stickDown: 1.72,
	stickLift: 3.72,
	stickEnd: 4.0,
	pebbleStart: 4.86,
	pebbleHit: 5.2,
	wetDryEnd: 5.2 + D10_WET_DRY_S
} );

// 三档配置（§14.2：30 / 20 / 12.5 格/m，k = 2；low 关折射、焦散与涡量；水珠 40 / 24 / 12；foamGain 收口于常数表）
export const D10_TIERS = Object.freeze( {
	high: Object.freeze( { cellsPerM: 30, k: 2, vorticity: 0.42, refraction: true, caustics: true, glint: true, droplets: 40, foamGain: 1.0 } ),
	med: Object.freeze( { cellsPerM: 20, k: 2, vorticity: 0.30, refraction: true, caustics: true, glint: true, droplets: 24, foamGain: 1.05 } ),
	low: Object.freeze( { cellsPerM: 12.5, k: 2, vorticity: 0, refraction: false, caustics: false, glint: false, droplets: 12, foamGain: 1.65 } )
} );

// 3 块静态石头（面片平面坐标，米）：错落分布在不同纵向通道，避免尾流互相遮挡
export const D10_ROCKS = Object.freeze( [
	Object.freeze( { x: - 1.35, y: 0.44, r: 0.30, h: 0.25 } ), // 主石（上游上侧通道）
	Object.freeze( { x: 0.95, y: - 0.44, r: 0.28, h: 0.21 } ), // 中游下侧通道
	Object.freeze( { x: 2.25, y: 0.32, r: 0.25, h: 0.19 } ) // 下游上侧通道
] );

// 涉水木棍参数（1.5–4.0 s 在下侧开阔通道涉水，2.8 s 时在 (-0.45, -0.32) 拖出清晰 V 形尾流）
export const D10_STICK = Object.freeze( {
	r: 0.068,
	halfLen: 0.48,
	submergedY: D10_WATER_Y - 0.04,
	airY: D10_WATER_Y + 0.72
} );

// 落石与岸边湿痕参数（5.2 s 落入前景下侧开阔水域，溅湿前景岸边留 N13 湿痕）
export const D10_PEBBLE = Object.freeze( {
	drop: Object.freeze( [ - 0.25, - 0.40 ] ),
	hitTime: D10_BEATS.pebbleHit,
	startY: 1.95,
	r: 0.085,
	wetCenter: Object.freeze( [ - 0.16, - 1.14 ] ),
	wetRadius: 0.68
} );

// 解析环波常数（Cauchy–Poisson 浅水色散前沿 √(g·h) ≈ 1.40 m/s，内密外疏）
export const D10_RING_PARAMS = Object.freeze( {
	r0: 0.07,
	speed: 1.40,
	peakFrac: 0.86,
	k0: 24.0,
	chirp: 14.0,
	tau: 1.45,
	maxAge: 2.6,
	amp0: 1.0
} );

// 泡沫反应钩子常数（CPU 与 TSL 共享：紧缩迎流面至 ≤ 1.75 格、高旋度门槛 ≥ 10.0，保留 ≥ 70% 清澈溪水露河床与焦散）
export const D10_FOAM = Object.freeze( {
	impRate: 4.60,
	impDotMin: 0.10,
	sdfInner: 0.40,
	sdfOuterLo: 1.15,
	sdfOuterHi: 1.75,
	bankYLo: 0.72,
	bankYHi: 0.88,
	curlX0: - 2.35,
	curlX1: - 1.80,
	curlThr: 10.0,
	curlRate: 0.16,
	curlMax: 0.90,
	inflowX0: - 3.45,
	inflowX1: - 3.05,
	inflowHashThr: 0.994,
	inflowRate: 0.14,
	siltDuThr: 0.42,
	siltRate: 0.16,
	energyVelGain: 0.52,
	energyCurlGain: 0.065,
	energyLpRate: 3.5,
	foamMax: 2.2,
	siltMax: 1.2,
	energyMax: 2.0,
	ageMax: 8.0
} );

function clamp( x, lo, hi ) {

	return x < lo ? lo : x > hi ? hi : x;

}

function sstep( a, b, x ) {

	const t = clamp( ( x - a ) / ( b - a ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

// ---------------------------------------------------------------------------
// 河道几何：蜿蜒中心线、不规则岸线 SDF、石头 SDF、河床深度与高度
// ---------------------------------------------------------------------------
/** 溪流在纵向位置 x（米）处的河心 y 坐标（米）。 */
export function channelCenterY( x ) {

	return 0.11 * Math.sin( 0.52 * x + 0.35 ) + 0.05 * Math.cos( 1.08 * x - 0.25 );

}

/** 河心切线斜率 dy_c/dx。 */
export function channelCenterSlope( x ) {

	return 0.11 * 0.52 * Math.cos( 0.52 * x + 0.35 ) - 0.05 * 1.08 * Math.sin( 1.08 * x - 0.25 );

}

/** 溪流在 x 处的半宽（米，严格落在 [0.90, 1.28] m 以内，保留两岸岸坡在 3.2 m 宽面片内）。 */
export function bankHalfWidth( x ) {

	return 1.08 + 0.12 * Math.sin( 0.82 * x + 0.85 ) + 0.06 * Math.cos( 1.55 * x - 0.45 );

}

/** 半宽斜率 d(hw)/dx。 */
export function bankHalfWidthSlope( x ) {

	return 0.12 * 0.82 * Math.cos( 0.82 * x + 0.85 ) - 0.06 * 1.55 * Math.sin( 1.55 * x - 0.45 );

}

/**
 * 岸线有符号距离（米）：水内 > 0，岸上 < 0。按边界斜率归一使 |∇sdf| ≈ 1。
 */
export function bankSdf( x, y ) {

	const yc = channelCenterY( x );
	const hw = bankHalfWidth( x );
	const dy = y - yc;
	const sgn = dy >= 0 ? 1 : - 1;
	const slope = channelCenterSlope( x ) + sgn * bankHalfWidthSlope( x );
	const invNorm = 1 / Math.sqrt( 1 + slope * slope );
	return ( hw - Math.abs( dy ) ) * invNorm;

}

/** 3 块静态石头的合并有符号距离（米）：石外 > 0，石内 < 0。 */
export function rockSdf( x, y ) {

	let d = 1e6;
	for ( let i = 0; i < D10_ROCKS.length; i ++ ) {

		const rk = D10_ROCKS[ i ];
		const dr = Math.hypot( x - rk.x, y - rk.y ) - rk.r;
		if ( dr < d ) d = dr;

	}

	return d;

}

/** 烘焙静态障碍总 SDF（米）：岸线与 3 块石头取 min，供 statics: [{ bake: staticSdf }] 使用。 */
export function staticSdf( x, y ) {

	return Math.min( bankSdf( x, y ), rockSdf( x, y ) );

}

/**
 * 解析河床水深（米）：干岸与石内为 0，近岸浅、向河心单调加深至 D10_MAX_DEPTH（0.22 m）。
 */
export function waterDepth( x, y ) {

	const bs = bankSdf( x, y );
	if ( bs <= 0 ) return 0;
	const bankProfile = sstep( 0, 0.55, bs );
	const rs = rockSdf( x, y );
	// 石头周边形成微浅滩，石根水深缓降但不破坏河心方向单调性
	const rockShelf = 0.45 + 0.55 * sstep( - 0.04, 0.34, rs );
	const d = D10_MAX_DEPTH * ( 0.14 + 0.86 * bankProfile ) * rockShelf;
	return clamp( d, 0, D10_MAX_DEPTH );

}

/**
 * 河槽地形高度（米，相对舞台地面 floorY = 0）：
 * 河内 = WATER_Y - waterDepth（最低 0.04 m）；岸上抬升至 BANK_TOP_Y（0.315 m）；外裙（|y| > 1.55 或 |x| > 3.95）缓坡落回 0.004 m。
 */
export function bedHeight( x, y ) {

	const yc = channelCenterY( x );
	const hw = bankHalfWidth( x );
	const bs = bankSdf( x, y );
	let h;
	if ( bs >= 0 ) {

		h = D10_WATER_Y - waterDepth( x, y );

	} else {

		const rise = sstep( 0, 0.55, - bs );
		const micro = 0.014 * Math.sin( x * 1.7 + y * 2.1 ) * Math.cos( x * 0.85 - y * 1.5 );
		h = D10_WATER_Y + ( D10_BANK_TOP_Y - D10_WATER_Y ) * rise + micro * rise;

	}

	// 沿蜿蜒河道外扩的自然缓坡裙边（非矩形硬框，外缘柔顺落回 y = 0.004 m）
	const distOut = Math.abs( y - yc ) - hw;
	const apronY = sstep( 0.42, 1.58, distOut );
	const apronX = sstep( 3.72, 5.15, Math.abs( x ) );
	const apron = clamp( Math.max( apronY, apronX ), 0, 1 );
	return h * ( 1 - apron ) + 0.004 * apron;

}

/**
 * 水深 → 水体吸收基底线性色（浅水清透黄绿青 → 深水青蓝，亮度随深度单调变深）。
 */
export function waterColorForDepth( depth, noon = 0 ) {

	const t = clamp( depth / D10_MAX_DEPTH, 0, 1 );
	const n = clamp( noon, 0, 1 );
	// 暗场：浅水 (0.14, 0.32, 0.30) → 深水 (0.025, 0.11, 0.16)
	const dShallow = [ 0.14, 0.32, 0.30 ];
	const dDeep = [ 0.025, 0.11, 0.16 ];
	// 正午：浅水 (0.24, 0.44, 0.40) → 深水 (0.045, 0.19, 0.27)
	const nShallow = [ 0.24, 0.44, 0.40 ];
	const nDeep = [ 0.045, 0.19, 0.27 ];
	const out = [ 0, 0, 0 ];
	for ( let c = 0; c < 3; c ++ ) {

		const sh = dShallow[ c ] + ( nShallow[ c ] - dShallow[ c ] ) * n;
		const dp = dDeep[ c ] + ( nDeep[ c ] - dDeep[ c ] ) * n;
		out[ c ] = sh + ( dp - sh ) * t;

	}

	return out;

}

// ---------------------------------------------------------------------------
// 势流初值（均匀来流 + 3 块圆柱偶极子；石内与岸上严格为 0）
// ---------------------------------------------------------------------------
export function potentialFlowVelocity( x, y, U = D10_STREAM_SPEED ) {

	if ( staticSdf( x, y ) <= 0 ) return [ 0, 0 ];
	let u = U, v = 0;
	for ( let i = 0; i < D10_ROCKS.length; i ++ ) {

		const rk = D10_ROCKS[ i ];
		const dx = x - rk.x, dy = y - rk.y;
		const r2 = dx * dx + dy * dy;
		const R2 = rk.r * rk.r;
		if ( r2 <= R2 ) return [ 0, 0 ];
		const k = U * R2 / ( r2 * r2 );
		u -= k * ( dx * dx - dy * dy );
		v -= k * ( 2 * dx * dy );

	}

	return [ u, v ];

}

/**
 * 稳态溪流初始状态（供 sim.init({ velocity, state }) 与势流初值一并上传，消除 t = 0 → 1 s 白沫骤变生硬感）：
 * 石内/岸内严格为 0；上游与开阔水道为 0（清澈露底）；仅在 3 块河石迎流面与下游双侧尾迹带写入稀疏初始泡沫。
 */
export function initialWaterState( x, y ) {

	const sdf = staticSdf( x, y );
	if ( sdf <= 0.012 ) return [ 0, 0, 0, 0 ];
	let foam = 0;
	let energy = 0;
	for ( let i = 0; i < D10_ROCKS.length; i ++ ) {

		const rk = D10_ROCKS[ i ];
		const dx = x - rk.x, dy = y - rk.y;
		const dist = Math.hypot( dx, dy );
		const out = dist - rk.r;
		// 1) 迎流面紧贴堆沫（dx < 0.06 m，径向外 0..0.16 m）
		if ( dx < 0.06 && out > 0 && out < 0.16 ) {

			const face = clamp( - dx / Math.max( dist, 1e-4 ), 0, 1 );
			const bow = ( 1 - sstep( 0.02, 0.15, out ) ) * Math.pow( face, 1.35 ) * 0.62;
			foam = Math.max( foam, bow );
			energy = Math.max( energy, bow * 0.65 );

		}

		// 2) 下游双侧涡尾带（dx ∈ [0.02, 1.45] m，沿两侧剪力线微摆消散，保留河心清澈通道）
		if ( dx > 0.02 && dx < 1.45 ) {

			const ady = Math.abs( dy );
			const armCenter = rk.r * ( 0.62 + 0.16 * dx );
			const armW = 0.15 + 0.09 * dx;
			const arm = Math.exp( - ( ( ady - armCenter ) * ( ady - armCenter ) ) / ( armW * armW ) );
			const decay = Math.exp( - dx / 0.72 ) * sstep( 0.02, 0.18, dx ) * ( 1 - sstep( 1.05, 1.45, dx ) );
			const mod = 0.72 + 0.28 * Math.sin( dx * 7.5 + ( dy >= 0 ? 0.6 : 3.2 ) + i * 1.9 );
			const wake = arm * decay * mod * 0.58;
			foam += wake;
			energy = Math.max( energy, wake * 0.75 );

		}

	}

	const bankKeep = sstep( 0.03, 0.16, bankSdf( x, y ) );
	foam = clamp( foam * bankKeep, 0, 1.15 );
	return [ foam, clamp( foam * 0.12, 0, 0.35 ), clamp( energy * bankKeep, 0, 0.9 ), 0 ];

}

// ---------------------------------------------------------------------------
// 泡沫反应钩子 CPU 半边（与 F02-water-stream.js foamReactionTsl 逐运算同式）
// ---------------------------------------------------------------------------
export function foamReactionCpu( ctx ) {

	const s = ctx.state;
	const dt = ctx.dt;
	const p0 = ctx.params && ctx.params.length ? ctx.params[ 0 ] : 1;
	const gain = 0.5 + 0.5 * clamp( p0, 0, 2 );
	const vx = ctx.velocity[ 0 ], vy = ctx.velocity[ 1 ];
	const ax = ctx.ambient[ 0 ], ay = ctx.ambient[ 1 ];
	const gx = ctx.sdfGrad[ 0 ], gy = ctx.sdfGrad[ 1 ];
	const sdf = ctx.sdf;
	const curl = ctx.curl;
	const px = ctx.pos[ 0 ], py = ctx.pos[ 1 ];
	const h0 = ctx.hash( 0 ), h1 = ctx.hash( 1 ), h2 = ctx.hash( 2 );
	const F = D10_FOAM;

	// 排除两岸壁面剪切区（只保留河道内 3 块石头与木棍处的冲刷泡沫）
	const inChannel = 1 - sstep( F.bankYLo, F.bankYHi, Math.abs( py ) );

	// 1) 迎流面泡沫：sdf < 2.75 格且 velocity · sdfGrad < 0（来流冲刷障碍迎流面，背流面不注入）
	const gLen = Math.sqrt( gx * gx + gy * gy + 1e-8 );
	const vDotN = ( vx * gx + vy * gy ) / gLen;
	const impHit = Math.max( - vDotN - F.impDotMin, 0 );
	const nearObs = sstep( 0, F.sdfInner, sdf ) * ( 1 - sstep( F.sdfOuterLo, F.sdfOuterHi, sdf ) );
	const impFoam = impHit * nearObs * inChannel * F.impRate * gain * dt * ( 0.75 + 0.25 * h0 );

	// 2) 高 |curl| 涡街与 V 形尾流泡沫（避开左端海绵入口剪切区与两岸壁面剪切区）
	const openWater = sstep( 1.4, 2.0, sdf );
	const pastInlet = sstep( F.curlX0, F.curlX1, px );
	const absCurl = Math.abs( curl );
	const curlExcess = Math.max( absCurl - F.curlThr, 0 );
	const curlFoam = Math.min( curlExcess * F.curlRate, F.curlMax ) * openWater * inChannel * pastInlet * gain * dt * ( 0.65 + 0.35 * h1 );

	// 3) 上游来流稀疏白沫噪声
	const inUp = ( 1 - sstep( F.inflowX0, F.inflowX1, px ) ) * sstep( 2.4, 3.4, sdf ) * inChannel;
	const sparse = Math.max( ( h2 - F.inflowHashThr ) / ( 1 - F.inflowHashThr ), 0 );
	const inflowFoam = inUp * sparse * F.inflowRate * gain * dt;

	const addFoam = impFoam + curlFoam + inflowFoam;
	const newFoam = clamp( s[ 0 ] + addFoam, 0, F.foamMax );

	// 4) G 通道：扰动扬沙
	const dux = vx - ax, duy = vy - ay;
	const du = Math.sqrt( dux * dux + duy * duy );
	const addSilt = Math.max( du - F.siltDuThr, 0 ) * openWater * F.siltRate * gain * dt;
	const newSilt = clamp( s[ 1 ] + addSilt, 0, F.siltMax );

	// 5) B 通道：|u'| 与 |curl| 的低通
	const targetB = clamp( du * F.energyVelGain + absCurl * F.energyCurlGain, 0, F.energyMax );
	const lp = clamp( dt * F.energyLpRate, 0, 1 );
	const newEnergy = clamp( s[ 2 ] + ( targetB - s[ 2 ] ) * lp, 0, F.energyMax );

	// 6) A 通道：年龄
	const fresh = clamp( addFoam * 6.0, 0, 1 );
	const newAge = clamp( s[ 3 ] * ( 1 - fresh ) + dt * ( 1 - fresh ), 0, F.ageMax );

	return [ newFoam, newSilt, newEnergy, newAge ];

}

// ---------------------------------------------------------------------------
// 解析环波（Cauchy–Poisson 径向波，环心随来流 A 平移，静态障碍内为 0）
// ---------------------------------------------------------------------------
/** 环心随环境来流 A 平移：center(t) = p0 + A · dt。 */
export function ringCenter( p0, ambient, dt ) {

	const t = Math.max( dt, 0 );
	return [ p0[ 0 ] + ambient[ 0 ] * t, p0[ 1 ] + ambient[ 1 ] * t ];

}

/**
 * 纯函数解析环波：给定距环心距离 r（米）与落水后时长 dt（秒），返回 { height, slope, radius, amp }。
 * 前沿半径 R_front = r0 + speed · dt，主峰半径 radius = r0 + speed · peakFrac · dt，内密外疏（相位含二次项）。
 */
export function ringWave( r, dt, params = D10_RING_PARAMS ) {

	if ( ! ( dt > 0 ) || dt > params.maxAge ) return { height: 0, slope: 0, radius: 0, amp: 0 };
	const radius = params.r0 + params.speed * params.peakFrac * dt;
	const amp = params.amp0 * Math.exp( - dt / params.tau ) * sstep( 0, 0.035, dt ) * ( 1 - sstep( params.maxAge - 0.35, params.maxAge, dt ) );
	const dr = radius - r; // > 0 在主峰内侧（密），< 0 在主峰外侧（前沿）
	const wLead = 0.080 + 0.042 * dt;
	const wTrail = 0.165 + 0.210 * dt;
	const w = dr >= 0 ? wTrail : wLead;
	const centerFade = sstep( 0.015, 0.10, r );
	const env = Math.exp( - ( dr * dr ) / ( w * w ) ) * centerFade;
	const drPos = Math.max( dr, 0 );
	const trailDamp = 1 / ( 1 + 2.6 * drPos );
	const phi = dr * params.k0 + drPos * drPos * params.chirp;
	const dPhiDr = - ( params.k0 + 2 * params.chirp * drPos );
	const dEnvDr = env * ( 2 * dr / ( w * w ) );
	const c = Math.cos( phi ), s = Math.sin( phi );
	const height = amp * env * c * trailDamp;
	const slope = amp * ( dEnvDr * c - env * s * dPhiDr ) * trailDamp;
	return { height, slope, radius, amp };

}

/** 含静态障碍 SDF 遮罩（1 格内淡到 0，石内与岸内严格 0）的完整环波采样。 */
export function ringWaveAt( x, y, p0, ambient, dt, dx = 1 / 30, params = D10_RING_PARAMS ) {

	const sdf = staticSdf( x, y );
	const mask = sstep( 0, Math.max( dx, 1e-4 ), sdf );
	const ctr = ringCenter( p0, ambient, dt );
	if ( mask <= 0 || ! ( dt > 0 ) ) return { height: 0, slope: 0, radius: dt > 0 ? params.r0 + params.speed * params.peakFrac * dt : 0, amp: 0, center: ctr, mask: 0 };
	const r = Math.hypot( x - ctr[ 0 ], y - ctr[ 1 ] );
	const w = ringWave( r, dt, params );
	return {
		height: w.height * mask,
		slope: w.slope * mask,
		radius: w.radius,
		amp: w.amp * mask,
		center: ctr,
		mask
	};

}

// ---------------------------------------------------------------------------
// 湿痕曲线（N13，3–6 s 变干）与折射限幅（scale ≠ 1 不折叠）
// ---------------------------------------------------------------------------
export function wetMarkCurve( dt, dryS = D10_WET_DRY_S ) {

	if ( ! ( dt > 0 ) || dt >= dryS ) return 0;
	const rise = sstep( 0, 0.14, dt );
	const dry = 1 - sstep( 0.65, dryS, dt );
	return rise * Math.pow( dry, 1.35 );

}

/** 屏幕折射偏移上限：确保任意 scale 下偏移长度不超过 DISTORTION_MAX（30 px @ 720p）。 */
export function refractionAmp( baseAmp = 0.012, scale = 1 ) {

	const sc = Math.max( Math.abs( scale ), 0.1 );
	return Math.min( Math.abs( baseAmp ) * Math.sqrt( sc ), DISTORTION_MAX );

}

// ---------------------------------------------------------------------------
// 动态交互节拍：涉水木棍、落石、?drag=1 固定输入带、?layers= 解析
// ---------------------------------------------------------------------------
/** 1.5–4.0 s 涉水木棍位置与速度（面片局部坐标 x, y 与世界高度 yWorld）。 */
export function stickPose( t, cycle = D10_CYCLE ) {

	const tc = ( ( t % cycle ) + cycle ) % cycle;
	if ( tc < D10_BEATS.stickStart || tc > D10_BEATS.stickEnd ) {

		return { active: false, submerged: false, x: - 0.12, y: - 0.34, yWorld: D10_STICK.airY, vx: 0, vy: 0 };

	}

	const enter = sstep( D10_BEATS.stickStart, D10_BEATS.stickDown, tc );
	const leave = 1 - sstep( D10_BEATS.stickLift, D10_BEATS.stickEnd, tc );
	const dip = enter * leave;
	const u = clamp( ( tc - D10_BEATS.stickDown ) / ( D10_BEATS.stickLift - D10_BEATS.stickDown ), 0, 1 );
	// 在干净的下侧中游通道从 (-0.08, -0.34) 逆流横掠至 (-0.78, -0.34)，2.8 s 时在 (-0.46, -0.31) 拖出左右对称的教科书级 V 形尾流
	const x0 = - 0.08, x1 = - 0.78;
	const x = x0 + ( x1 - x0 ) * u;
	const y = - 0.34 + 0.03 * Math.sin( u * Math.PI );
	const span = D10_BEATS.stickLift - D10_BEATS.stickDown;
	const activeMove = tc >= D10_BEATS.stickDown && tc <= D10_BEATS.stickLift ? 1 : 0;
	const vx = activeMove * ( x1 - x0 ) / span;
	const vy = activeMove * 0.03 * ( Math.PI / span ) * Math.cos( u * Math.PI );
	const yWorld = D10_STICK.airY + ( D10_STICK.submergedY - D10_STICK.airY ) * dip;
	return { active: true, submerged: dip > 0.35, dip, x, y, yWorld, vx, vy };

}

/** ?drag=1 固定输入带（确定性模拟拖动木棍涉水）。 */
export function stickDragTape( t, cycle = D10_CYCLE ) {

	const tc = ( ( t % cycle ) + cycle ) % cycle;
	const ang = ( tc / cycle ) * Math.PI * 2;
	const x = - 0.35 + 0.52 * Math.sin( ang );
	const y = - 0.28 + 0.24 * Math.sin( ang * 2 );
	const vx = 0.52 * ( Math.PI * 2 / cycle ) * Math.cos( ang );
	const vy = 0.24 * ( Math.PI * 4 / cycle ) * Math.cos( ang * 2 );
	return { active: true, submerged: true, dip: 1, x, y, yWorld: D10_STICK.submergedY, vx, vy };

}

/** 落石轨迹与状态（4.86 s 出现下落，5.20 s 撞击水面产生环波、冲量、水珠与湿痕，之后沉底）。 */
export function pebblePose( t, cycle = D10_CYCLE, gap = null ) {

	const period = gap && gap > 0 ? gap : cycle;
	const hitOffset = gap && gap > 0 ? Math.min( 0.45, period * 0.35 ) : D10_BEATS.pebbleHit;
	const fallDur = 0.34;
	const tc = ( ( t % period ) + period ) % period;
	const cycleIndex = Math.floor( t / period );
	const dropX = D10_PEBBLE.drop[ 0 ];
	const dropY = D10_PEBBLE.drop[ 1 ];
	const bedY = D10_WATER_Y - waterDepth( dropX, dropY ) + D10_PEBBLE.r * 0.65;
	if ( tc < hitOffset - fallDur ) {

		return { visible: false, submerged: false, impactAge: - 1, hitId: cycleIndex, x: dropX, y: dropY, yWorld: D10_PEBBLE.startY, vyWorld: 0 };

	}

	if ( tc < hitOffset ) {

		const f = ( tc - ( hitOffset - fallDur ) ) / fallDur;
		const yWorld = D10_PEBBLE.startY + ( D10_WATER_Y - D10_PEBBLE.startY ) * ( f * f );
		const vyWorld = 2 * ( D10_WATER_Y - D10_PEBBLE.startY ) * f / fallDur;
		return { visible: true, submerged: false, impactAge: tc - hitOffset, hitId: cycleIndex, x: dropX, y: dropY, yWorld, vyWorld };

	}

	const age = tc - hitOffset;
	const sink = sstep( 0, 0.22, age );
	const yWorld = D10_WATER_Y + ( bedY - D10_WATER_Y ) * sink;
	return { visible: age < period - 0.45, submerged: true, impactAge: age, hitId: cycleIndex, x: dropX, y: dropY, yWorld, vyWorld: 0 };

}

/** ?gap= 连续落石间隔清洗。 */
export function clampGap( raw ) {

	if ( raw === null || raw === undefined || raw === '' ) return null;
	const n = Number( raw );
	if ( ! Number.isFinite( n ) || n <= 0 ) return null;
	return clamp( n, 0.6, 8.0 );

}

/** 解析 ?layers= 与 ?d10=nowater（只控可见性，不改模拟与随机流）。 */
export function parseLayers( rawLayers, nowater = false ) {

	let set = null;
	if ( rawLayers !== null && rawLayers !== undefined && String( rawLayers ).trim() !== '' ) {

		const parts = String( rawLayers ).split( ',' ).map( ( s ) => s.trim() ).filter( ( s ) => D10_LAYER_NAMES.includes( s ) );
		set = new Set( parts );

	}

	if ( nowater ) {

		if ( ! set ) set = new Set( D10_LAYER_NAMES );
		set.delete( 'water' );
		set.delete( 'refraction' );
		set.delete( 'caustics' );

	}

	return set;

}

export function layerVisible( mask, name ) {

	return ! mask || mask.has( name );

}
