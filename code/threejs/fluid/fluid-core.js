// fluid-core.js —— 面片流体（2D Stable Fluids on quads）的纯函数、常数与登记表（不 import three，Node 直接单测）。
//
// 设计书 FLUID-DESIGN v1.6（§3 API、§4 pass、§5 确定性、§6 三档、§4.8 出口、§9.1 色带与烟色、§12.1 单测）。
// 这里放：三档表 FLUID_TIERS、网格 / 显存 / pass 计划、半浮点 toHalf、整数哈希 pcgHash（uint 域组合，输出 (h >>> 8) / 2^24）、
//   flicker、单调三次核、ACES 复刻 acesFilmicSRGB、色带 FIRE_RAMP_S4（2200 K 端点写死）、烟色 SMOKE_LOOK / smokeShadeCpu、
//   三维 SDF（球 / 胶囊 / 圆环 / 盒 / 圆柱 / 杯 / 新月）与碰撞体打包、切向投影与参照系、朝向（yawStep / pitchPolicy / motionTilt）、
//   锚点漂移（anchorTarget / anchorShiftStep）、气团运动学 PlumeTracker、出口侵蚀（exitErosion / exitRateFor）、k × k 盒平均、
//   燃烧与冷却精确步、仿射映射 affineMap、登记表 fluidRegistry（按每步 pass 预算发名额、运行中换档整体重排）、
//   以及 GPU / CPU 两个后端共用的 sim 逻辑基类 FluidSimBase（输入、档位、在场 / 名额、epoch、info）。
// 参考：Stam 1999「Stable Fluids」、GPU Gems 1 第 38 章、Fedkiw 2001（涡量约束乘 dx）只借算法；
//   燃烧 / 冷却 / 浮力的结构借 humpalumps/ultra-elements（MIT）src/vfx/FluidVolume.glsl.js:159-219，三维改二维、自写，没有拷贝代码。
// 约定：坐标是面片平面内的米；速度网格 nx × ny、格距 dx（正方形格子），状态网格是它的整数倍 k；网格原点在面片左下角。
import { withNativeRandom } from '../rng.js';

// ---------------------------------------------------------------------------
// 三档参数（§6）。spike 结论写在 source-notes/smoke-report.md「流体 spike S-F1–S-F12」，本表照结论定稿。
// ---------------------------------------------------------------------------
export const FLUID_TIERS = Object.freeze( {
	high: Object.freeze( { cellsPerM: 64, k: 3, jacobi: 20, jacobiMin: 8, jacobiMax: 24, vorticity: 0.30, noiseCurl: 0, hz: 60, curl: true,
		stepPassBudget: 64, frontWidth: 0.08, cpuMsFrame: 3, vramCapKB: 3480, fxCapKB: 4096, advect: 'cubic', detail: 'jitter+lit+haze' } ),
	med: Object.freeze( { cellsPerM: 42, k: 4, jacobi: 12, jacobiMin: 6, jacobiMax: 16, vorticity: 0.22, noiseCurl: 0, hz: 60, curl: true,
		stepPassBudget: 44, frontWidth: 0.10, cpuMsFrame: 2, vramCapKB: 2600, fxCapKB: 3072, advect: 'cubic', detail: 'jitter+lit' } ),
	// low：没有旋度 pass（curl false），涡量约束在 forces 里由速度现算（第 4 次返修：vorticity 0 时 low 的烟柱是一根两壁笔直的管子，见 passForces）
	low: Object.freeze( { cellsPerM: 28, k: 4, jacobi: 6, jacobiMin: 4, jacobiMax: 8, vorticity: 0.15, noiseCurl: 0.15, hz: 30, curl: false,
		stepPassBudget: 24, frontWidth: 0.12, cpuMsFrame: 1, vramCapKB: 1740, fxCapKB: 2048, advect: 'cubic', detail: 'single' } )
} );
export const TIER_NAMES = Object.freeze( [ 'high', 'med', 'low' ] );
/**
 * 投影后残差上限：典型火场 30–60 步 mean|div(velocity'')| / mean|div(velocity')| 的最大值 × 1.1（回归护栏，不是收敛证明）。
 * CPU 实测定（2026-12-13 第 3 次返修，fluid-cpu.test.mjs #2；场景 = 1.0 × 1.2 火场 + D9 火盆浮力 3.2 / 8 + D9 火把，按 D9 每米格数）：
 *   high 0.272 / 0.474 / 0.488 / 0.300 → 最大 0.488；med 0.408 / 0.474 / 0.491 / 0.372 → 0.491；low 0.309 / 0.546 / 0.642（火把 low 关流体）→ 0.642。
 * Jacobi 解一致的 D∘G 后（passJacobi 注释）比值只取决于档位 Jacobi 次数没收敛完的部分（迭代到收敛 → 1.5e-5，#1b ②）；
 * 原 5 点紧致写法有 ~0.5 的固有下限（200 次仍 0.49），旧值 0.66 / 0.67 / 0.79 在 D9 火盆就超线（0.796），作废。GPU 对拍复用。
 */
export const FLUID_RESIDUAL_MAX = Object.freeze( { high: 0.54, med: 0.54, low: 0.71 } );
/** 封闭环腔 + 膨胀源 60 步后 |p| 的上界：CPU 实测 0.136（2026-12-13 第 3 次返修，Jacobi 改解 D∘G 后重测；600 步内最大 0.152，有界）× 2。旧值 0.08 是 5 点紧致写法的 0.040 × 2。 */
export const CLOSED_CAVITY_P_MAX = 0.28;
export const HALF_EPS = 2 ** - 14; // §4.5 ε 减法耗散
export const VEL_CLAMP = 40; // m/s
export const TEMP_CLAMP = 8;
export const SCALAR_CLAMP = 16;
export const FIRE_GLOW = 0.3; // 发光阈值（温度）：可见火龄 / 静止火高 / 热包络都用它
export const FIRE_TMAX = 2.4; // 色带坐标 u = clamp((T − FIRE_GLOW) / (FIRE_TMAX − FIRE_GLOW))
export const SOLID_CLEAR_CELLS = 1.5; // 固体内与贴边 1.5 格标量清零
export const CARRY_RATE = 180; // 沿随动方向的动量耦合率（1/s），局部速率按源厚度 √w 缩放
export const SOURCE_PULL = 30; // 源区把 u' 拉向目标速度的速率（1/s）
/**
 * 源回拉沿发射体运动方向「只补不减」（§4.4，第 4 次返修，「通天大仙」2026-12-13 拍板方案 A）：
 * 回拉量 Δ = 目标 − u′ 分成沿运动方向 d̂（低通后的 F_e 方向）与法向两份：法向照常拉；沿 d̂ 只在气体比目标慢（Δ·d̂ > 0）时拉，
 * 比目标快的那部分（急停后气体带着的随动动量）不拉回。强度 keep = clamp(carry 目标(低通)·d̂ / PULL_KEEP_REF, 0, 1)：受保护的就是 carry 带出来的那份随动动量——
 * 发射体静止（F_e = 0）、carry 0、或 carry 目标与运动方向相反（逆风慢走）时 keep = 0，与原式逐位相同；急停后随低通衰减到 PULL_KEEP_REF 以下线性收回。
 */
export const PULL_KEEP_REF = 0.4; // m/s
// 快起慢落低通，平流仍用当步 F。停后源与气团一起衰减，不补偿压力投影（§4.4）。
export const CARRY_TAU = 0.16;
/**
 * 状态平流里「内置反应 + 源注入」的子步数（第 4 次返修，low 档人字纹根因）：原先每步先燃烧再按 max 注入一次，气团在源里待几步就被
 * 「补满燃料 → 燃烧放热」泵几次——30 Hz 时一团气只在源里待 2–3 步，热量按整数步数跳，出来一层一层（波长 = 上升速度 × 步长 ≈ 0.08 m），
 * 层被烟柱的竖直速度剖面剪成人字纹。改成沿本步回溯路径分 SOURCE_SUBSTEPS 段：每段先反应 h/M、再在该段终点按 max 注入（终点就是本像素，
 * 与原式在源外完全一致）；钩子仍在最后一段的反应之后、最后一次注入之前（§3 约定）。
 */
export const SOURCE_SUBSTEPS = 4;
export const MAX_SOURCES = 8;
export const MAX_COLLIDERS = 4;
export const MAX_STATICS = 4;
export const MAX_IMPULSES = 4;
export const MAX_REACTION_PARAMS = 8;
export const WARM_START = 0.8; // 压力暖启动
export const EXIT_NOISE_CELL = 0.08; // 出口侵蚀噪声的格点间距（米）
export const PROBE_TILE = 64; // 探针分块边长；每 sim 一张 64 × 64 RGBA8 = 16 KB
export const PROBE_KB = PROBE_TILE * PROBE_TILE * 4 / 1024;
export const CHANNELS = Object.freeze( [ 'fire', 'water', 'dust', 'ion', 'custom' ] );

/** 每个通道的默认耗散（1/s），只有 fire 有内置反应（燃烧、冷却）。 */
export const CHANNEL_DECAY = Object.freeze( {
	fire: Object.freeze( { cool: 1.2, radiate: 0.8, soot: 0.25, fuel: 0.5, velocity: 0.2, aux: 0 } ),
	water: Object.freeze( { cool: 0.4, radiate: 0, soot: 0.3, fuel: 0.3, velocity: 0.05, aux: 0 } ),
	dust: Object.freeze( { cool: 0.6, radiate: 0, soot: 0.4, fuel: 0.4, velocity: 0.3, aux: 0 } ),
	ion: Object.freeze( { cool: 2.0, radiate: 0, soot: 0.3, fuel: 0.6, velocity: 0.25, aux: 0 } ),
	custom: Object.freeze( { cool: 0, radiate: 0, soot: 0, fuel: 0, velocity: 0, aux: 0 } )
} );
export const COMBUSTION_DEFAULTS = Object.freeze( { ignite: 0.35, burnRate: 6, heatPerFuel: 1.4, sootPerFuel: 0.35, expand: 0.6 } );
export const FORCES_DEFAULTS = Object.freeze( { buoyancy: 3.2, sootWeight: 0.6, vorticity: null } );
export const FRAME_DEFAULTS = Object.freeze( { gain: 1, carry: 0.5, relMax: 9, carryTau: CARRY_TAU } );
export const EXIT_DEFAULTS = Object.freeze( { band: 0.15, rate: 'auto', noise: 0.4 } );
export const ANCHOR_DEFAULTS = Object.freeze( { max: 0.3, omega: 10, maxRate: 3, hot: 0.25, tau: 0.25 } );

// ---------------------------------------------------------------------------
// 网格、pass 计划、显存（§4.1、§4.2、§6）
// ---------------------------------------------------------------------------
export function tierParams( tier, over = {} ) {

	const base = FLUID_TIERS[ tier ];
	if ( ! base ) throw new Error( `未知档位 ${tier}` );
	const o = over && over[ tier ] ? Object.assign( {}, over, over[ tier ] ) : over || {};
	const p = Object.assign( {}, base );
	for ( const k of [ 'cellsPerM', 'k', 'jacobi', 'hz', 'vorticity' ] ) if ( typeof o[ k ] === 'number' ) p[ k ] = o[ k ];
	if ( Array.isArray( o.grid ) && o.grid.length === 2 && o.grid.every( ( v ) => Number.isInteger( v ) && v > 0 ) ) p.grid = [ ...o.grid ];
	return p;

}

/**
 * 速度网格尺寸：按每米格数取整（短边 24–128、长边 ≤ 256），格距 dx = 宽 / nx（正方形格子；高向格数独立四舍五入，覆盖高 = ny·dx）。
 * 返回 { nx, ny, k, sx, sy, dx, size: [W, ny·dx] }。
 */
export function gridFor( sizeM, tier, { cellsPerM, k, grid } = {} ) {

	const tp = FLUID_TIERS[ tier ] || FLUID_TIERS.high;
	let cpm = cellsPerM || tp.cellsPerM;
	const kk = k || tp.k;
	const [ W, H ] = sizeM;
	if ( Array.isArray( grid ) && grid.length === 2 && grid.every( ( v ) => Number.isInteger( v ) && v > 0 ) ) {
		const [ nx, ny ] = grid, dx = W / nx;
		return { nx, ny, k: kk, sx: nx * kk, sy: ny * kk, dx, size: [ W, ny * dx ], cellsPerM: nx / W };
	}
	const shortM = Math.min( W, H ), longM = Math.max( W, H );
	if ( shortM * cpm < 24 ) cpm = 24 / shortM;
	if ( shortM * cpm > 128 ) cpm = 128 / shortM;
	if ( longM * cpm > 256 ) cpm = 256 / longM;
	const nx = Math.max( 1, Math.round( W * cpm ) ), ny = Math.max( 1, Math.round( H * cpm ) );
	const dx = W / nx;
	return { nx, ny, k: kk, sx: nx * kk, sy: ny * kk, dx, size: [ W, ny * dx ], cellsPerM: cpm };

}

/** 每步 pass 数：obstacle + [curl] + forces + divergence + Jacobi × n + gradient + advect state + advect velocity。 */
export function passCount( jacobi, curl ) {

	return 6 + ( curl ? 1 : 0 ) + jacobi;

}

/** pass 顺序表（§4.2，单测锁住）。 */
export function passPlan( tier, { jacobi = null, curl = null } = {} ) {

	const tp = FLUID_TIERS[ tier ];
	const n = jacobi === null ? tp.jacobi : jacobi;
	const c = curl === null ? tp.curl : curl;
	const list = [ 'obstacle' ];
	if ( c ) list.push( 'curl' );
	list.push( 'forces', 'divergence' );
	for ( let i = 0; i < n; i ++ ) list.push( 'jacobi' );
	list.push( 'gradient', 'advectState', 'advectVelocity' );
	return list;

}

/**
 * 已分配显存（KB）：网格每格 velocity 2×RG16F（8）+ pressure 2×R16F（4）+ divergence（2）+ curl（2，low 时 1 × 1）+ obstacle RGBA16F（8）
 * + obstacleStatic（2，没有烘焙时 1 × 1；§4.1 表按 26 B 保守算，baked 缺省 true）；状态每像素 2×RGBA16F = 16；探针每 sim 16 KB。
 */
export function vramKB( g, { curl = true, baked = true, probe = true, off = false } = {} ) {

	if ( off ) return 0;
	const cells = g.nx * g.ny;
	const gridB = cells * ( 8 + 4 + 2 + 8 + ( curl ? 2 : 0 ) + ( baked ? 2 : 0 ) );
	const stateB = g.sx * g.sy * 16;
	return ( gridB + stateB ) / 1024 + ( probe ? PROBE_KB : 0 );

}

// ---------------------------------------------------------------------------
// 半浮点（§4.5）
// ---------------------------------------------------------------------------
const _f32 = new Float32Array( 1 );
const _u32 = new Uint32Array( _f32.buffer );

/** float → IEEE 半精度（先舍入到 float32，再就近舍入、偶数优先）→ float，模拟 RGBA16F 存储。 */
export function toHalf( x ) {

	if ( x !== x ) return NaN;
	_f32[ 0 ] = x;
	const b = _u32[ 0 ];
	const sg = b >>> 31 ? - 1 : 1;
	const e = ( b >>> 23 ) & 0xff;
	let m = b & 0x7fffff;
	if ( e === 255 ) return x;
	let he = e - 127 + 15;
	if ( he >= 31 ) return sg * Infinity;
	if ( he <= 0 ) { // 次正规（或下溢到 0）

		if ( he < - 10 ) return sg * 0;
		m |= 0x800000;
		const sh = 14 - he;
		let hm = m >>> sh;
		const rem = m & ( ( 1 << sh ) - 1 ), half = 1 << ( sh - 1 );
		if ( rem > half || ( rem === half && ( hm & 1 ) ) ) hm ++;
		return sg * hm * 5.960464477539063e-8;

	}

	let hm = m >>> 13;
	const rem = m & 0x1fff;
	if ( rem > 0x1000 || ( rem === 0x1000 && ( hm & 1 ) ) ) {

		hm ++;
		if ( hm === 0x400 ) {

			hm = 0;
			he ++;
			if ( he >= 31 ) return sg * Infinity;

		}

	}

	return sg * ( 1 + hm / 1024 ) * 2 ** ( he - 15 );

}

/**
 * float → 半精度（先舍入到 float32，再向零截断）→ float。第 3 次返修实测：本机两后端（WebGPU / WebGL2-ANGLE-D3D11）往半浮点渲染目标写 float32 时
 * 是向零截断，不是就近偶舍入（detectHalfFloat 的 rounding 读数；CPU 端用就近舍入时端到端光滑组 30 步最大差 0.027，换成截断后与 GPU 对得上）。
 * 上溢截到 ±65504（截断语义，不出 Inf）。CpuFluid 的 quantize 'half-rtz' 用它。
 */
export function toHalfRtz( x ) {

	if ( x !== x ) return NaN;
	_f32[ 0 ] = x;
	const b = _u32[ 0 ];
	const sg = b >>> 31 ? - 1 : 1;
	const e = ( b >>> 23 ) & 0xff;
	let m = b & 0x7fffff;
	if ( e === 255 ) return x === Infinity || x === - Infinity ? sg * 65504 : x;
	const he = e - 127 + 15;
	if ( he >= 31 ) return sg * 65504;
	if ( he <= 0 ) {

		if ( he < - 10 ) return sg * 0;
		m |= 0x800000;
		return sg * ( m >>> ( 14 - he ) ) * 5.960464477539063e-8;

	}

	return sg * ( 1 + ( m >>> 13 ) / 1024 ) * 2 ** ( he - 15 );

}

/** 量化模式 → 函数：'half' 就近偶舍入、'half-rtz' 向零截断、其他（'none'）null。 */
export function halfQuantizer( mode ) {

	return mode === 'half' ? toHalf : mode === 'half-rtz' ? toHalfRtz : null;

}

// ---------------------------------------------------------------------------
// 整数哈希（§4.3）：与 TSL hash 同一组常数与移位（three.tsl.js:14361-14371），输入在 uint 域组合，输出 (h >>> 8) / 2^24 ∈ [0, 1)。
// ---------------------------------------------------------------------------
export function pcg( v ) {

	const state = ( Math.imul( v >>> 0, 747796405 ) + 2891336453 ) >>> 0;
	const word = Math.imul( ( state >>> ( ( state >>> 28 ) + 4 ) ) ^ state, 277803737 ) >>> 0;
	return ( ( word >>> 22 ) ^ word ) >>> 0;

}

/** pcg(pcg(pcg(cell) ^ (step & 4095)) ^ seed)，全在 uint 域。 */
export function pcgHash( cell, step, seed ) {

	return pcg( pcg( pcg( cell >>> 0 ) ^ ( ( step >>> 0 ) & 4095 ) ) ^ ( seed >>> 0 ) );

}

export function pcgHashU( cell, step, seed ) {

	return ( pcgHash( cell, step, seed ) >>> 8 ) / 16777216;

}

/** 平滑闪动 ∈ [−1, 1]：每 15 步（0.25 s，≤ 4 Hz）一个哈希格点，余弦插值（§9.2）。 */
export function flicker( seed, step ) {

	const k = Math.floor( step / 15 ), t = ( step - k * 15 ) / 15;
	const a = pcgHashU( k, 0, seed ) * 2 - 1, b = pcgHashU( k + 1, 0, seed ) * 2 - 1;
	const w = ( 1 - Math.cos( Math.PI * t ) ) / 2;
	return a + ( b - a ) * w;

}

/** 二维值噪声（格点 pcgHashU，smoothstep 插值），坐标以格为单位；出口侵蚀与 low 档噪声旋度共用。CPU / GPU 同一算法。 */
export function valueNoise2( x, y, step, seed ) {

	const ix = Math.floor( x ), iy = Math.floor( y );
	const fx = x - ix, fy = y - iy;
	const sx = fx * fx * ( 3 - 2 * fx ), sy = fy * fy * ( 3 - 2 * fy );
	const c = ( i, j ) => pcgHashU( ( ( ( i + 32768 ) & 0xffff ) | ( ( ( j + 32768 ) & 0xffff ) << 16 ) ) >>> 0, step, seed );
	const a = c( ix, iy ), b = c( ix + 1, iy ), d = c( ix, iy + 1 ), e = c( ix + 1, iy + 1 );
	return ( a + ( b - a ) * sx ) + ( ( d + ( e - d ) * sx ) - ( a + ( b - a ) * sx ) ) * sy;

}

// ---------------------------------------------------------------------------
// 插值核（§4.3）：单调（夹紧）三次 —— Catmull-Rom 4 点，结果夹到中间两点（二维时夹到回溯点 4 近邻）的 min / max
// ---------------------------------------------------------------------------
export function catmullRom( p0, p1, p2, p3, t ) {

	const t2 = t * t, t3 = t2 * t;
	return 0.5 * ( 2 * p1 + ( - p0 + p2 ) * t + ( 2 * p0 - 5 * p1 + 4 * p2 - p3 ) * t2 + ( - p0 + 3 * p1 - 3 * p2 + p3 ) * t3 );

}

export function monotoneCubic1( p0, p1, p2, p3, t ) {

	const v = catmullRom( p0, p1, p2, p3, t );
	return Math.min( Math.max( v, Math.min( p1, p2 ) ), Math.max( p1, p2 ) );

}

// ---------------------------------------------------------------------------
// ACES（three ACESFilmicToneMapping 的复刻，three.tsl.js:32525-32575）+ sRGB OETF，给色带单测（§12.1 #25）
// ---------------------------------------------------------------------------
const ACES_IN = [ 0.59719, 0.35458, 0.04823, 0.07600, 0.90834, 0.01566, 0.02840, 0.13383, 0.83777 ];
const ACES_OUT = [ 1.60475, - 0.53108, - 0.07367, - 0.10208, 1.10813, - 0.00605, - 0.00327, - 0.07276, 1.07602 ];
const rrt = ( c ) => ( c * ( c + 0.0245786 ) - 0.000090537 ) / ( c * ( 0.983729 * c + 0.4329510 ) + 0.238081 );
export function srgbOETF( x ) {

	return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow( x, 1 / 2.4 ) - 0.055;

}

export function srgbEOTF( x ) {

	return x <= 0.04045 ? x / 12.92 : Math.pow( ( x + 0.055 ) / 1.055, 2.4 );

}

/** 线性 HDR RGB → ACES（曝光 exposure）→ sRGB 0–255（浮点，不取整）。 */
export function acesFilmicSRGB( rgb, exposure = 1 ) {

	const c = rgb.map( ( v ) => v * exposure / 0.6 );
	const m = [ 0, 1, 2 ].map( ( r ) => rrt( ACES_IN[ r * 3 ] * c[ 0 ] + ACES_IN[ r * 3 + 1 ] * c[ 1 ] + ACES_IN[ r * 3 + 2 ] * c[ 2 ] ) );
	return [ 0, 1, 2 ].map( ( r ) => {

		const v = Math.min( Math.max( ACES_OUT[ r * 3 ] * m[ 0 ] + ACES_OUT[ r * 3 + 1 ] * m[ 1 ] + ACES_OUT[ r * 3 + 2 ] * m[ 2 ], 0 ), 1 );
		return srgbOETF( v ) * 255;

	} );

}

/** HSV 饱和度（0–255 输入）。 */
export function saturation( rgb ) {

	const mx = Math.max( ...rgb ), mn = Math.min( ...rgb );
	return mx <= 0 ? 0 : ( mx - mn ) / mx;

}

/** 白芯判据（§9.1）：max ≥ 225 且饱和度 ≤ 0.25。 */
export function isWhiteCore( rgb ) {

	return Math.max( ...rgb ) >= 225 && saturation( rgb ) <= 0.25;

}

// ---------------------------------------------------------------------------
// 色带 FIRE_RAMP_S4（§9.1）：u < 0.90 黑体 900 → 2200 K（线性色，按 Helland 近似的 sRGB 转线性、端点写死），u ∈ [0.90, 1] smoothstep 混到奶白
// ---------------------------------------------------------------------------
export const FIRE_RAMP_2200K = Object.freeze( [ 1, 0.29, 0.025 ] ); // 写死（§9.1 v1.5），不按任何黑体近似现算
export const FIRE_RAMP_CREAM = Object.freeze( [ 1, 0.58, 0.30 ] );
export const FIRE_RAMP_CREAM_U = 0.90;
export const FIRE_RAMP_S4 = Object.freeze( {
	// [u, r, g, b]（线性）：900 / 1100 / 1300 / 1500 / 1700 / 1900 / 2200 K
	stops: Object.freeze( [
		[ 0.00, 1, 0.042, 0.0 ], [ 0.15, 1, 0.075, 0.0 ], [ 0.30, 1, 0.112, 0.0 ], [ 0.45, 1, 0.152, 0.002 ],
		[ 0.60, 1, 0.190, 0.006 ], [ 0.75, 1, 0.230, 0.012 ], [ 0.90, 1, 0.29, 0.025 ]
	] ),
	cream: FIRE_RAMP_CREAM,
	creamU: FIRE_RAMP_CREAM_U
} );

export function smoothstep( a, b, x ) {

	const t = Math.min( Math.max( ( x - a ) / ( b - a ), 0 ), 1 );
	return t * t * ( 3 - 2 * t );

}

/** 色带取色（线性）：u ∈ [0, 1]。 */
export function fireRampCpu( u ) {

	const s = FIRE_RAMP_S4.stops;
	const uu = Math.min( Math.max( u, 0 ), 1 );
	let body;
	if ( uu >= s[ s.length - 1 ][ 0 ] ) body = s[ s.length - 1 ].slice( 1 );
	else {

		let i = 0;
		while ( uu > s[ i + 1 ][ 0 ] ) i ++;
		const t = ( uu - s[ i ][ 0 ] ) / ( s[ i + 1 ][ 0 ] - s[ i ][ 0 ] );
		body = [ 1, 2, 3 ].map( ( c ) => s[ i ][ c ] + ( s[ i + 1 ][ c ] - s[ i ][ c ] ) * t );

	}

	const w = smoothstep( FIRE_RAMP_CREAM_U, 1, uu );
	return body.map( ( v, c ) => v + ( FIRE_RAMP_CREAM[ c ] - v ) * w );

}

/** 温度 → 色带坐标 u。 */
export function rampU( T ) {

	return Math.min( Math.max( ( T - FIRE_GLOW ) / ( FIRE_TMAX - FIRE_GLOW ), 0 ), 1 );

}

/**
 * 烟 α（CPU 版，与 `fluidFireMaterials` 的烟材质同式）：α_s = 1 − exp(−κ·soot)，在火锋内按火锋权重让位：× (1 − hotMask · smoothstep(glow, glow + front, T))。
 * 第 5 次返修：热区烟缺省让位，火按覆盖率合成。显式 hotMask 0 保留未遮罩的冷烟公式。
 */
export function smokeAlphaCpu( { soot, T = 0, front = 0.1, hotMask = 1 } ) {

	const as = 1 - Math.exp( - SMOKE_LOOK.kappa * Math.max( soot, 0 ) );
	return as * ( 1 - hotMask * smoothstep( FIRE_GLOW, FIRE_GLOW + front, T ) );

}

/** 显示 α（§9.1 显示公式的 CPU 版）：烟 α_s 见 `smokeAlphaCpu`，火 α_f = smoothstep(glow, glow + front, T)，合成 1 − (1 − α_s)(1 − α_f)。 */
export function displayAlphaCpu( T, soot, front = 0.1, hotMask = 1 ) {

	const as = smokeAlphaCpu( { soot, T, front, hotMask } );
	const af = smoothstep( FIRE_GLOW, FIRE_GLOW + front, T );
	return 1 - ( 1 - as ) * ( 1 - af );

}

// ---------------------------------------------------------------------------
// 烟色同源（§9.1 v1.4）：流体烟材质与配方的 K01 接力烟团共用这一套常数与公式
// ---------------------------------------------------------------------------
export const SMOKE_LOOK = Object.freeze( {
	kappa: 0.65, // α = 1 − exp(−κ·density)
	albedoDark: 0.33, albedoNoon: 0.13, // 烟反照率：暗场 / 正午
	skyMin: 0.45, skyGain: 0.55, // 天光：底面 skyMin、顶面 skyMin + skyGain
	fireGain: 0.9, // 下方火光的权重
	fireColor: Object.freeze( [ 1.0, 0.42, 0.12 ] ), // 火光色（线性）
	underFire: 0.7 // 底面受火光、顶面少受：火光 × (1 − underFire·top)
} );

/**
 * 烟着色（CPU 参考）：density ≥ 0；up = 伪法线 [nx, ny]（面片内，ny 朝上；烟团取 [0, 1]）；fireLight 0–1；
 * ambient = { color: [r, g, b] 线性, noon: 0–1 }。返回 [r, g, b, a]（线性、非预乘）。
 */
export function smokeShadeCpu( { density, up = [ 0, 1 ], fireLight = 0, ambient = { color: [ 0.3, 0.32, 0.36 ], noon: 0 } } ) {

	const L = SMOKE_LOOK;
	const a = 1 - Math.exp( - L.kappa * Math.max( density, 0 ) );
	const n = Math.hypot( up[ 0 ], up[ 1 ] ) || 1;
	const top = Math.min( Math.max( up[ 1 ] / n * 0.5 + 0.5, 0 ), 1 );
	const albedo = L.albedoDark + ( L.albedoNoon - L.albedoDark ) * Math.min( Math.max( ambient.noon, 0 ), 1 );
	const sky = L.skyMin + L.skyGain * top;
	const fire = L.fireGain * Math.min( Math.max( fireLight, 0 ), 1 ) * ( 1 - L.underFire * top );
	const rgb = [ 0, 1, 2 ].map( ( c ) => ambient.color[ c ] * albedo * sky + L.fireColor[ c ] * fire * albedo );
	return [ rgb[ 0 ], rgb[ 1 ], rgb[ 2 ], a ];

}

// ---------------------------------------------------------------------------
// 三维 SDF（米；局部坐标，轴向 y）与碰撞体打包（静态解析 / 动态共用一套求值）
// ---------------------------------------------------------------------------
export const SDF_KINDS = Object.freeze( { sphere: 1, capsule: 2, torus: 3, box: 4, cylinder: 5, cup: 6, crescent: 7 } );

const len2 = ( x, y ) => Math.sqrt( x * x + y * y );
const len3 = ( x, y, z ) => Math.sqrt( x * x + y * y + z * z );

/** 局部坐标下的 SDF。p = [x, y, z]；s = { kind, R, r, height, wall, half: [hx, hy, hz], len, R2, off, thick }。 */
export function sdfLocal( kind, p, s ) {

	const [ x, y, z ] = p;
	switch ( kind ) {

		case 1: return len3( x, y, z ) - s.R;
		case 2: { // 胶囊：沿 y，半长 len
			const yy = y - Math.min( Math.max( y, - s.len ), s.len );
			return len3( x, yy, z ) - s.r;
		}

		case 3: return len2( len2( x, z ) - s.R, y ) - s.r; // 圆环：轴 y
		case 4: { // 盒：半边长 half
			const qx = Math.abs( x ) - s.half[ 0 ], qy = Math.abs( y ) - s.half[ 1 ], qz = Math.abs( z ) - s.half[ 2 ];
			return len3( Math.max( qx, 0 ), Math.max( qy, 0 ), Math.max( qz, 0 ) ) + Math.min( Math.max( qx, qy, qz ), 0 );
		}

		case 5: { // 圆柱：半径 R、半高 len，中心在原点
			const dx = len2( x, z ) - s.R, dy = Math.abs( y ) - s.len;
			return Math.min( Math.max( dx, dy ), 0 ) + len2( Math.max( dx, 0 ), Math.max( dy, 0 ) );
		}

		case 6: { // 杯：底在 y = 0，外半径 R、高 height、壁厚 wall（底厚同 wall），口朝上
			const h2 = s.height / 2;
			const ox = len2( x, z ) - s.R, oy = Math.abs( y - h2 ) - h2;
			const outer = Math.min( Math.max( ox, oy ), 0 ) + len2( Math.max( ox, 0 ), Math.max( oy, 0 ) );
			const ih = ( s.height + 1 - s.wall ) / 2, ic = s.wall + ih;
			const ix = len2( x, z ) - ( s.R - s.wall ), iy = Math.abs( y - ic ) - ih;
			const inner = Math.min( Math.max( ix, iy ), 0 ) + len2( Math.max( ix, 0 ), Math.max( iy, 0 ) );
			return Math.max( outer, - inner );
		}

		case 7: { // 新月：xz 平面里半径 R 的圆减去中心偏 off（沿 +x）、半径 R2 的圆，沿 y 厚 2·thick
			const c = Math.max( len2( x, z ) - s.R, - ( len2( x - s.off, z ) - s.R2 ) );
			const dy = Math.abs( y ) - s.thick;
			return Math.min( Math.max( c, dy ), 0 ) + len2( Math.max( c, 0 ), Math.max( dy, 0 ) );
		}

		default: return 1e6;

	}

}

/** 3×4 刚体逆变换：m 是列主序 4×4（three Matrix4.elements），返回 world→local 的 [r00..r22, t0..t2]（行主序 3×3 + 平移）。不支持缩放。 */
export function rigidInverse( m ) {

	// R 的列 = m[0..2], m[4..6], m[8..10]；逆 = R^T
	const r = [ m[ 0 ], m[ 1 ], m[ 2 ], m[ 4 ], m[ 5 ], m[ 6 ], m[ 8 ], m[ 9 ], m[ 10 ] ];
	const tx = m[ 12 ], ty = m[ 13 ], tz = m[ 14 ];
	return [ r[ 0 ], r[ 1 ], r[ 2 ], r[ 3 ], r[ 4 ], r[ 5 ], r[ 6 ], r[ 7 ], r[ 8 ],
		- ( r[ 0 ] * tx + r[ 1 ] * ty + r[ 2 ] * tz ), - ( r[ 3 ] * tx + r[ 4 ] * ty + r[ 5 ] * tz ), - ( r[ 6 ] * tx + r[ 7 ] * ty + r[ 8 ] * tz ) ];

}

export function applyInv( inv, p ) {

	return [ inv[ 0 ] * p[ 0 ] + inv[ 1 ] * p[ 1 ] + inv[ 2 ] * p[ 2 ] + inv[ 9 ],
		inv[ 3 ] * p[ 0 ] + inv[ 4 ] * p[ 1 ] + inv[ 5 ] * p[ 2 ] + inv[ 10 ],
		inv[ 6 ] * p[ 0 ] + inv[ 7 ] * p[ 1 ] + inv[ 8 ] * p[ 2 ] + inv[ 11 ] ];

}

/** 平移矩阵（列主序 4×4），给静态解析障碍用（直立、不旋转）。 */
export function translationMatrix( x, y, z ) {

	return [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1 ];

}

/**
 * 把一个碰撞体描述打包成求值记录：{ code, inv, shape, center, vel, ang }。
 * c = { kind, matrixWorld（列主序数组或带 .elements）| at（世界中心）, R, r, height, wall, half, len, R2, off, thick, velocity, angular }。
 */
export function packCollider( c ) {

	const code = SDF_KINDS[ c.kind ];
	if ( ! code ) throw new Error( `未知碰撞体 ${c.kind}` );
	const m = c.matrixWorld ? ( c.matrixWorld.elements || c.matrixWorld ) : translationMatrix( ...( c.at || [ 0, 0, 0 ] ) );
	const shape = { R: c.R || 0, r: c.r || 0, height: c.height || 0, wall: c.wall || 0, half: c.half || [ 0, 0, 0 ], len: c.len || 0, R2: c.R2 || 0, off: c.off || 0, thick: c.thick || 0 };
	return { code, inv: rigidInverse( m ), shape, center: [ m[ 12 ], m[ 13 ], m[ 14 ] ], vel: c.velocity ? [ ...c.velocity ] : [ 0, 0, 0 ], ang: c.angular ? [ ...c.angular ] : [ 0, 0, 0 ] };

}

/** 世界点到碰撞体表面的有符号距离（米）。 */
export function colliderSdf( pk, pw ) {

	return sdfLocal( pk.code, applyInv( pk.inv, pw ), pk.shape );

}

// ---------------------------------------------------------------------------
// 切向投影、参照系（§4.4）
// ---------------------------------------------------------------------------
export const dot3 = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];
export function projectToFrame( v, T, B ) {

	return [ dot3( v, T ), dot3( v, B ) ];

}

/**
 * 参照系速度：A = proj(W)；F_e = gain·proj(v_e)；封顶 |A − F_e| ≤ relMax（按比例缩 F_e）；F = F_e + Ṡ·(1, 0)。
 * 源注入目标 u'_src = carry·(F_e − A) + jet（只用 F_e，不含漂移）。
 */
export function frameVelocities( Wworld, ve, T, B, { gain = 1, carry = 0.5, relMax = 9 } = {}, Sdot = 0 ) {

	const A = projectToFrame( Wworld, T, B );
	let Fe = projectToFrame( ve, T, B ).map( ( x ) => x * gain );
	const rx = Fe[ 0 ] - A[ 0 ], ry = Fe[ 1 ] - A[ 1 ], rl = Math.hypot( rx, ry );
	if ( rl > relMax ) Fe = [ A[ 0 ] + rx * relMax / rl, A[ 1 ] + ry * relMax / rl ];
	return { A, Fe, F: [ Fe[ 0 ] + Sdot, Fe[ 1 ] ], carryTarget: [ carry * ( Fe[ 0 ] - A[ 0 ] ), carry * ( Fe[ 1 ] - A[ 1 ] ) ] };

}

/**
 * carry 目标低通（§4.4，第 4 次返修方案 A）：lp = { on, ct: [x, y], fe: [x, y] }（ct = carry·(F_e − A)，fe = F_e，给「只补不减」定方向）。
 * 快起慢落（attack / release）：目标沿当前方向变大（目标·当前 ≥ |当前|²，含从 0 起步）时直接取目标——动起来时源照旧一步带上随动速度；
 * 其余（变小、转向、反向）按 x ← x + (目标 − x)·(1 − e^{−h/τ}) 慢慢跟——急停后喷出的气体还带着按 τ 衰减的随动速度。
 * 第一次（on = false，reset 之后）直接取当前值；τ ≤ 0 不低通。ct 与 fe 各自判快慢。原地改并返回 lp。
 * 只低通「源注入的目标」与方向，网格系速度 F（平流回溯）照用当步的值。FluidSimBase、AnchorDrift、标定场景 makeScene 三处都用它。
 */
export function carryLowPass( lp, carryTarget, Fe, h, tau ) {

	if ( ! lp.on || ! ( tau > 0 ) ) {

		lp.ct[ 0 ] = carryTarget[ 0 ]; lp.ct[ 1 ] = carryTarget[ 1 ];
		lp.fe[ 0 ] = Fe[ 0 ]; lp.fe[ 1 ] = Fe[ 1 ];
		lp.on = true;
		return lp;

	}

	const a = 1 - Math.exp( - h / tau );
	const follow = ( v, t ) => {

		const grow = t[ 0 ] * v[ 0 ] + t[ 1 ] * v[ 1 ] >= v[ 0 ] * v[ 0 ] + v[ 1 ] * v[ 1 ];
		const k = grow ? 1 : a;
		v[ 0 ] += ( t[ 0 ] - v[ 0 ] ) * k; v[ 1 ] += ( t[ 1 ] - v[ 1 ] ) * k;

	};

	follow( lp.ct, carryTarget );
	follow( lp.fe, Fe );
	return lp;

}

/**
 * 「只补不减」的方向与强度 [d̂x, d̂y, keep]（fe、ct 都取低通值）：d̂ = F_e / |F_e|，keep = clamp(ct·d̂ / PULL_KEEP_REF, 0, 1)；
 * |F_e| ≈ 0 时 [0, 0, 0]（与原式相同）。
 */
export function sourcePullAxis( fe, ct ) {

	const l = Math.hypot( fe[ 0 ], fe[ 1 ] );
	if ( ! ( l > 1e-6 ) ) return [ 0, 0, 0 ];
	const dx = fe[ 0 ] / l, dy = fe[ 1 ] / l, p = ( ct[ 0 ] * dx + ct[ 1 ] * dy ) / PULL_KEEP_REF;
	return [ dx, dy, p <= 0 ? 0 : p >= 1 ? 1 : p ];

}

// 模拟与标定共用的源运动参数。投影前不放大随动分量。
export function sourceMotion( lp, Fe, raw ) {

	const carryTarget = lp?.on ? lp.ct.slice() : raw;
	return { carryTarget, pull: sourcePullAxis( lp?.on ? lp.fe : Fe, carryTarget ) };

}

// ---------------------------------------------------------------------------
// 朝向（§7）
// ---------------------------------------------------------------------------
export const wrapPi = ( a ) => a - 2 * Math.PI * Math.floor( ( a + Math.PI ) / ( 2 * Math.PI ) );

/** 偏航临界阻尼弹簧：st = { yaw, rate }；ω 6 rad/s、|rate| ≤ 120°/s；走最短弧。返回新 st（原地改）。 */
export function yawStep( st, target, dt, { omega = 6, maxRate = 120 * Math.PI / 180 } = {} ) {

	const err = wrapPi( target - st.yaw );
	const acc = omega * omega * err - 2 * omega * st.rate;
	st.rate = Math.min( Math.max( st.rate + acc * dt, - maxRate ), maxRate );
	st.yaw = wrapPi( st.yaw + st.rate * dt );
	return st;

}

/** 俯角（度）→ { slab, cap } 权重：55° → 72° 之间 smoothstep 交叉（§7.1 v1.3），和为 1。 */
export function pitchPolicy( pitchDeg, { from = 55, to = 72 } = {} ) {

	const cap = smoothstep( from, to, pitchDeg );
	return { slab: 1 - cap, cap };

}

/** 运动倾斜：st = { tilt, rate }（度）；目标 = 法向相对速度 × 6°/(m/s)，夹到 ±max，ω 8 临界阻尼。 */
export function motionTilt( st, normalRel, dt, { max = 20, omega = 8, degPerMs = 6 } = {} ) {

	const target = Math.min( Math.max( normalRel * degPerMs, - max ), max );
	const acc = omega * omega * ( target - st.tilt ) - 2 * omega * st.rate;
	st.rate += acc * dt;
	st.tilt = Math.min( Math.max( st.tilt + st.rate * dt, - max ), max );
	return st;

}

// ---------------------------------------------------------------------------
// 锚点漂移（§4.8 第 0、2 条）
// ---------------------------------------------------------------------------
/** S_maxEff = min(max, W/2 − bandM − r_src)，不小于 0。 */
export function anchorMaxEff( max, W, bandM, rSrc ) {

	return Math.max( 0, Math.min( max, W / 2 - bandM - rSrc ) );

}

/** 源的切向半宽：各源 |at_T| + r_T 的最大值。 */
export function sourceHalfWidth( sources ) {

	let r = 0;
	for ( const s of sources || [] ) r = Math.max( r, Math.abs( ( s.at || [ 0, 0 ] )[ 0 ] ) + ( Array.isArray( s.r ) ? s.r[ 0 ] : ( s.r || 0 ) ) );
	return r;

}

/**
 * 漂移目标：env = [a, b]（热包络，已并上源本身）、centroid（全部气团按 e^{−age/tau} 加权的质心）、c = 干净半宽、maxEff。
 * b − a ≤ 2c 时目标 = 可行区 [b − c, a + c] 里最靠近质心的点，否则 (a + b) / 2；最后夹到 ±maxEff。
 */
export function anchorTarget( env, centroid, c, maxEff ) {

	const [ a, b ] = env;
	let t;
	if ( b - a <= 2 * c ) t = Math.min( Math.max( centroid, b - c ), a + c );
	else t = ( a + b ) / 2;
	return Math.min( Math.max( t, - maxEff ), maxEff );

}

/** 临界阻尼弹簧追目标：st = { S, Sdot }；|Ṡ| ≤ maxRate；|S| ≤ maxEff（碰到上限时向外的速度清零，不过冲）。 */
export function anchorShiftStep( st, target, dt, { omega = 10, maxRate = 3, maxEff = Infinity } = {} ) {

	const acc = omega * omega * ( target - st.S ) - 2 * omega * st.Sdot;
	st.Sdot = Math.min( Math.max( st.Sdot + acc * dt, - maxRate ), maxRate );
	st.S += st.Sdot * dt;
	if ( st.S > maxEff ) {

		st.S = maxEff;
		if ( st.Sdot > 0 ) st.Sdot = 0;

	} else if ( st.S < - maxEff ) {

		st.S = - maxEff;
		if ( st.Sdot < 0 ) st.Sdot = 0;

	}

	return st;

}

// ---------------------------------------------------------------------------
// 气团运动学 PlumeTracker（§4.8 第 1、4 条）：与平流同一参照系的 CPU 气团，给漂移目标与出口事件。
// mix / rise 由 §12.1 #27 对 CpuFluid 标定，标定值是 fluid-cpu.js 的常数 PLUME_FIT（plumePreset 取用）；FluidSlab 的 'auto' 显式读它。
// 这里的缺省只是没传参时的占位，冻结、不随导入顺序改写（§3「没有模块级共享状态」，D6 教训）。
// ---------------------------------------------------------------------------
export const PLUME_DEFAULTS = Object.freeze( { mix: 2.0, rise: 1.2, life: 2.0, spread: 0 } );

const PF = 9; // 每个气团的 float 数：x, y, uT, uB, age, weight, soot, flags, halfWidth（出生时的源半宽，第 4 次返修方案 B）
export class PlumeTracker {

	/**
	 * o = { mix, rise, life, hot, tau, cap, spread }；cap 缺省 life × 60 + 2。
	 * spread（m/√s，第 4 次返修方案 B「侧向扩散项」）：热包络里每个气团按 halfWidth + spread·√age 向两侧外扩——气团是从整个源宽喷出、
	 * 之后被卷吸与燃烧膨胀摊宽的一层气，不是一个点（原先静止时包络就是源本身，火盆真实热区半宽 0.27–0.32 m 而源 0.24 m，阵风侧向误差主要在这一截）。
	 */
	constructor( o = {} ) {

		this.mix = o.mix ?? PLUME_DEFAULTS.mix;
		this.rise = o.rise ?? PLUME_DEFAULTS.rise;
		this.life = o.life ?? PLUME_DEFAULTS.life;
		this.spread = o.spread ?? PLUME_DEFAULTS.spread;
		this.hot = o.hot ?? ANCHOR_DEFAULTS.hot;
		this.tau = o.tau ?? ANCHOR_DEFAULTS.tau;
		this.cap = o.cap || Math.ceil( this.life * 60 ) + 2;
		this.buf = new Float32Array( this.cap * PF );
		this.n = 0;
		this.serial = 0;
		this._exits = [];
		this._exitPool = Array.from( { length: this.cap }, () => ( { world: [ 0, 0, 0 ], velocity: [ 0, 0, 0 ], age: 0, edge: '', soot: 0, serial: 0 } ) );

	}

	clear() {

		this.n = 0;
		this.serial = 0;
		this._exits.length = 0;

	}

	/** 放一个气团：pos（相对发射体锚点的面片平面米）、u（初始扰动速度 = 低通后的 carry·(F_e − A) + jet）、weight、soot、halfWidth（出生时源沿 T 的半宽，米）。 */
	emit( pos, u, weight = 1, soot = 0, halfWidth = 0 ) {

		if ( this.n >= this.cap ) this._drop( 0 );
		const o = this.n * PF, b = this.buf;
		b[ o ] = pos[ 0 ]; b[ o + 1 ] = pos[ 1 ]; b[ o + 2 ] = u[ 0 ]; b[ o + 3 ] = u[ 1 ];
		b[ o + 4 ] = 0; b[ o + 5 ] = weight; b[ o + 6 ] = soot; b[ o + 7 ] = 0; b[ o + 8 ] = halfWidth;
		this.n ++;
		this.serial ++;

	}

	_drop( i ) {

		const b = this.buf;
		b.copyWithin( i * PF, ( i + 1 ) * PF, this.n * PF );
		this.n --;

	}

	/**
	 * 推进一步：横向扰动速度向 carry·F_e,T 松弛，竖直扰动向零松弛（剩余比例 e^{−mix·dt}）。p ← p + (A + u − F_e + (0, rise))·dt。年龄 > life 或离开 bounds 就丢。
	 * bounds = { x0, x1, y0, y1 }（相对发射体锚点的面片矩形）；band = { left, right, top }（各开边侵蚀带宽，米；0 = 不是开边）；
	 * frame = { anchorWorld, T, B, W, sootDecay? }（世界）：给出口事件。
	 */
	step( dt, A, Fe, bounds, band = null, frame = null, carry = 0 ) {

		this._exits.length = 0;
		const b = this.buf, k = Math.exp( - this.mix * dt );
		let i = 0;
		while ( i < this.n ) {

			const o = i * PF;
			// 移动源卷吸附近空气。横向的混合参照随源移动，急停后立即归零，已离源的气团自由衰减。
			b[ o + 2 ] = b[ o + 2 ] * k + carry * Fe[ 0 ] * ( 1 - k );
			b[ o + 3 ] *= k;
			b[ o ] += ( A[ 0 ] + b[ o + 2 ] - Fe[ 0 ] ) * dt;
			b[ o + 1 ] += ( A[ 1 ] + b[ o + 3 ] - Fe[ 1 ] + this.rise ) * dt;
			b[ o + 4 ] += dt;
			const x = b[ o ], y = b[ o + 1 ];
			if ( b[ o + 4 ] > this.life || x < bounds.x0 || x > bounds.x1 || y < bounds.y0 || y > bounds.y1 ) {

				this._drop( i );
				continue;

			}

			if ( band && b[ o + 7 ] === 0 ) {

				let edge = '';
				if ( band.left > 0 && x < bounds.x0 + band.left ) edge = 'left';
				else if ( band.right > 0 && x > bounds.x1 - band.right ) edge = 'right';
				else if ( band.top > 0 && y > bounds.y1 - band.top ) edge = 'top';
				if ( edge ) {

					b[ o + 7 ] = 1;
					if ( frame ) this._pushExit( o, edge, frame );

				}

			}

			i ++;

		}

	}

	_pushExit( o, edge, fr ) {

		const b = this.buf, e = this._exitPool[ this._exits.length ];
		if ( ! e ) return;
		const x = b[ o ], y = b[ o + 1 ], uT = b[ o + 2 ], uB = b[ o + 3 ] + this.rise;
		for ( let c = 0; c < 3; c ++ ) {

			e.world[ c ] = fr.anchorWorld[ c ] + x * fr.T[ c ] + y * fr.B[ c ];
			e.velocity[ c ] = fr.W[ c ] + uT * fr.T[ c ] + uB * fr.B[ c ]; // v1.5：W + u_T·T + (u_B + rise)·B

		}

		e.age = b[ o + 4 ];
		e.edge = edge;
		e.soot = b[ o + 6 ] * Math.exp( - ( fr.sootDecay ?? 0.5 ) * b[ o + 4 ] );
		e.serial = this.serial;
		this._exits.push( e );

	}

	/** 本步进入侵蚀带内沿的气团（同一气团只报一次）。返回的对象复用，读完即弃。 */
	exits() {

		return this._exits;

	}

	/**
	 * 热包络 [a, b]（年龄 ≤ hot、还没进侵蚀带的气团沿 T 的范围——每个气团外扩 halfWidth + spread·√age——并上源 [−rSrc, rSrc]）与全部气团的加权质心。
	 * 进了侵蚀带的气团（step 传了 band 时打的出口标记）不再算热：流体在带里按 EXIT_RATE_K 侵蚀热量，热区到带内沿就截住（第 4 次返修，横扫时热区尾端停在带内沿）。
	 */
	envelope( rSrc, hot = this.hot, srcCenter = 0 ) {

		let a = srcCenter - rSrc, bb = srcCenter + rSrc, sw = 0, sx = 0;
		const b = this.buf;
		for ( let i = 0; i < this.n; i ++ ) {

			const o = i * PF, x = b[ o ], age = b[ o + 4 ];
			if ( age <= hot && b[ o + 7 ] === 0 ) {

				const hw = b[ o + 8 ] + this.spread * Math.sqrt( age );
				if ( x - hw < a ) a = x - hw;
				if ( x + hw > bb ) bb = x + hw;

			}

			const w = Math.exp( - age / this.tau ) * b[ o + 5 ];
			sw += w; sx += w * x;

		}

		return { env: [ a, bb ], centroid: sw > 0 ? sx / sw : srcCenter };

	}

	/** 年龄 ≤ hot 的气团的最高点（沿 B，相对发射体锚点；没有时 −Infinity）。#27 竖直量法用。 */
	topHot( hot = this.hot ) {

		let t = - Infinity;
		const b = this.buf;
		for ( let i = 0; i < this.n; i ++ ) {

			const o = i * PF;
			if ( b[ o + 4 ] <= hot && b[ o + 1 ] > t ) t = b[ o + 1 ];

		}

		return t;

	}

	count() {

		return this.n;

	}

	/** 测试 / 复现用：全部气团的扁平副本。 */
	snapshot() {

		return Array.from( this.buf.subarray( 0, this.n * PF ) );

	}

}

// ---------------------------------------------------------------------------
// AnchorDrift：气团运动学 + 锚点漂移的每步驱动（§4.8 第 0–2 条），纯 JS。FluidSlab 持有一个；#22 ④ 直接测它。
// 坐标：气团位置相对发射体锚点（面片平面米）；面片中心相对发射体 = S（slab 网格里发射体在 W·anchorU − S）。
// ---------------------------------------------------------------------------
export class AnchorDrift {

	/** o = { anchorShift: { max, omega, maxRate, hot, tau } | null, plume: { mix, rise, life }, anchorU }。anchorShift 为 null 时只推进气团（出口事件），S 恒 0。 */
	constructor( o = {} ) {

		this.shiftOn = !! o.anchorShift;
		this.opt = Object.assign( {}, ANCHOR_DEFAULTS, o.anchorShift || {} );
		const pl = o.plume || {};
		this.tracker = new PlumeTracker( { mix: pl.mix, rise: pl.rise, life: pl.life ?? 2.0, hot: this.opt.hot, tau: this.opt.tau, spread: pl.spread } );
		this.anchorU = o.anchorU ?? 0.5;
		this.st = { S: 0, Sdot: 0 };
		this.lp = { on: false, ct: [ 0, 0 ], fe: [ 0, 0 ] }; // 与 sim 同一个 carry 目标低通（§4.4 方案 A），气团的初速 = 源注入的目标
		this.info = { S: 0, target: 0, maxEff: 0, hotEnv: [ 0, 0 ], clean: [ 0, 0 ] };

	}

	/** start() / place() / 核心升档重新起（epoch 变化）时清空：气团、S、Ṡ 归零。 */
	clear() {

		this.tracker.clear();
		this.lp.on = false;
		this.st.S = 0;
		this.st.Sdot = 0;
		this.info.S = 0; this.info.target = 0;

	}

	/**
	 * 推进一步。io = { A: [aT, aB], Fe: [fT, fB], carry, carryTau（缺省 CARRY_TAU）, sources（setSources 的原始列表：at、r、velocity、fuel、heat、soot）,
	 *   size: [W, H], edges（FluidSimBase.edges() 的结果）, exitFrame（{ anchorWorld, T, B, W } 或 null）}。
	 */
	step( dt, io ) {

		const [ W, H ] = io.size;
		const srcs = io.sources || [];
		let sw = 0, cx = 0, cy = 0, jx = 0, jy = 0, soot = 0;
		for ( const s of srcs ) {

			const at = s.at || [ 0, 0 ], r = Array.isArray( s.r ) ? s.r : [ s.r ?? 0.1, s.r ?? 0.1 ];
			const w = Math.max( ( s.fuel || 0 ) + ( s.heat || 0 ), 1e-6 ) * r[ 0 ] * r[ 1 ];
			sw += w; cx += w * at[ 0 ]; cy += w * at[ 1 ];
			const v = s.velocity || [ 0, 0 ];
			jx += w * v[ 0 ]; jy += w * v[ 1 ];
			soot += w * ( ( s.soot || 0 ) + ( s.fuel || 0 ) * COMBUSTION_DEFAULTS.sootPerFuel );

		}

		const carry = io.carry ?? 0.5, A = io.A, Fe = io.Fe;
		carryLowPass( this.lp, [ carry * ( Fe[ 0 ] - A[ 0 ] ), carry * ( Fe[ 1 ] - A[ 1 ] ) ], Fe, dt, io.carryTau ?? CARRY_TAU );
		if ( sw > 0 ) {

			cx /= sw; cy /= sw; jx /= sw; jy /= sw; soot /= sw;
			let hw = 0;
			for ( const s of srcs ) hw = Math.max( hw, Math.abs( ( s.at || [ 0, 0 ] )[ 0 ] - cx ) + ( Array.isArray( s.r ) ? s.r[ 0 ] : ( s.r ?? 0.1 ) ) );
			this.tracker.emit( [ cx, cy ], [ this.lp.ct[ 0 ] + jx, this.lp.ct[ 1 ] + jy ], 1, soot, hw );

		}

		const S = this.st.S, x0 = S - W * this.anchorU, x1 = S + W * ( 1 - this.anchorU );
		const e = io.edges;
		const band = e ? { left: e.left.open ? e.left.bandM : 0, right: e.right.open ? e.right.bandM : 0, top: e.top.open ? e.top.bandM : 0 } : null;
		this.tracker.step( dt, A, Fe, { x0, x1, y0: - 1e-6 - H, y1: H }, band, io.exitFrame || null, carry );
		const bandM = e ? Math.max( band.left, band.right ) : 0;
		const c = W / 2 - bandM;
		const rSrc = sourceHalfWidth( srcs );
		const maxEff = anchorMaxEff( this.opt.max, W, bandM, rSrc );
		const env = this.tracker.envelope( rSrc, this.opt.hot, 0 );
		let target = 0;
		if ( this.shiftOn ) {

			target = anchorTarget( env.env, env.centroid, c, maxEff );
			anchorShiftStep( this.st, target, dt, { omega: this.opt.omega, maxRate: this.opt.maxRate, maxEff } );

		}

		const i = this.info;
		i.S = this.st.S; i.target = target; i.maxEff = maxEff;
		i.hotEnv[ 0 ] = env.env[ 0 ]; i.hotEnv[ 1 ] = env.env[ 1 ];
		i.clean[ 0 ] = this.st.S - c; i.clean[ 1 ] = this.st.S + c;
		return this.st;

	}

	exits() {

		return this.tracker.exits();

	}

}

// ---------------------------------------------------------------------------
// 出口侵蚀（§4.8 第 3 条）
// ---------------------------------------------------------------------------
/**
 * 侵蚀系数 K：rate = K / erodeM（1/s），erodeM = bandM − spongeM（米）。
 * CPU 实测定（2026-12-13，#21 工况扫 K = 2…9.5）：1.8 m/s 满浓度气团在三种边（2.0 m / 1.4 m × 海绵 0.06 / 0.10）到海绵层内沿 α ≤ 0.1 的最小 K 是 6，取 1.25 × = 7.5。
 */
export const EXIT_RATE_K = 7.5;
export function exitRateFor( erodeM ) {

	return EXIT_RATE_K / Math.max( erodeM, 1e-3 );

}

/** 侵蚀权重 w(d)：d = 离边距离（米），带内沿（d = bandM）0 平滑升到海绵层内沿（d = spongeM）1。 */
export function exitWeight( d, bandM, spongeM ) {

	if ( d >= bandM ) return 0;
	const t = Math.min( Math.max( ( bandM - d ) / Math.max( bandM - spongeM, 1e-6 ), 0 ), 1 );
	return t * t * ( 3 - 2 * t );

}

/** 减法侵蚀一步：x' = max(x − r·w·(1 − noise + noise·n)·dt, 0)。 */
export function exitErosion( x, w, rate, noise, n, dt ) {

	return Math.max( x - rate * w * ( 1 - noise + noise * n ) * dt, 0 );

}

// ---------------------------------------------------------------------------
// 粗细网格耦合（§4.2、#24）：速度格 (i, j) 覆盖的 k × k 状态块的平均
// ---------------------------------------------------------------------------
export function boxAverage( state, sx, k, i, j, ch ) {

	let s = 0;
	const x0 = i * k, y0 = j * k;
	for ( let b = 0; b < k; b ++ ) for ( let a = 0; a < k; a ++ ) s += state[ ( ( y0 + b ) * sx + x0 + a ) * 4 + ch ];
	return s / ( k * k );

}

// ---------------------------------------------------------------------------
// 燃烧与冷却（§9.1；结构借 ultra-elements FluidVolume.glsl.js:200-213，MIT，自写）
// ---------------------------------------------------------------------------
/** 辐射冷却精确步：dT/dt = −c·T^4 的解 T /= (1 + 3c·dt·T³)^(1/3)。 */
export function radiateExact( T, c, dt ) {

	return T <= 0 ? T : T / Math.cbrt( 1 + 3 * c * dt * T * T * T );

}

/** 燃烧量（本步）：burnRate × fuel × clamp((T − ignite) / 0.1, 0, 1) × dt，不超过 fuel。 */
export function burnAmount( T, fuel, ignite, burnRate, dt ) {

	return Math.min( burnRate * fuel * Math.min( Math.max( ( T - ignite ) / 0.1, 0 ), 1 ) * dt, fuel );

}

/** 内置火反应（单像素）：v = [T, fuel, soot, age]，原地改。 */
export function fireReact( v, cmb, dec, dt ) {

	const burn = burnAmount( v[ 0 ], v[ 1 ], cmb.ignite, cmb.burnRate, dt );
	v[ 1 ] -= burn;
	v[ 0 ] += cmb.heatPerFuel * burn;
	v[ 2 ] += cmb.sootPerFuel * burn;
	v[ 0 ] = radiateExact( v[ 0 ] * Math.exp( - dec.cool * dt ), dec.radiate, dt );
	v[ 1 ] *= Math.exp( - dec.fuel * dt );
	v[ 2 ] *= Math.exp( - dec.soot * dt );
	return v;

}

// ---------------------------------------------------------------------------
// 面片间仿射映射（copyFrom world / self）
// ---------------------------------------------------------------------------
/**
 * frame = { origin: [x,y,z]（面片左下角世界坐标）, T, B, size: [W, H] }。
 * 返回 dst 面片平面米 (x, y) → src 面片平面米 的映射与速度换基矩阵：{ map(x, y) → [xs, ys], vel(vT, vB) → [vT', vB']（src 基 → dst 基） }。
 */
export function affineMap( src, dst ) {

	const d0 = [ dst.origin[ 0 ] - src.origin[ 0 ], dst.origin[ 1 ] - src.origin[ 1 ], dst.origin[ 2 ] - src.origin[ 2 ] ];
	const a = dot3( dst.T, src.T ), b = dot3( dst.B, src.T ), c = dot3( dst.T, src.B ), d = dot3( dst.B, src.B );
	const ox = dot3( d0, src.T ), oy = dot3( d0, src.B );
	return {
		map: ( x, y ) => [ ox + a * x + b * y, oy + c * x + d * y ],
		// 世界向量 = vT·srcT + vB·srcB；在 dst 基里读：(·dstT, ·dstB)
		vel: ( vT, vB ) => [ vT * a + vB * c, vT * b + vB * d ]
	};

}

// ---------------------------------------------------------------------------
// D9 三段脚本（§14.1；#22 / #27 用）：发射体切向速度与环境风（默认机位面片坐标，火把在左、背离火盆为负）
// ---------------------------------------------------------------------------
export const D9_SCRIPTS = Object.freeze( {
	/** 火把横扫：1.0 s 起 0.15 s 加速到 −3 m/s、保持到 1.5 s、0.05 s 急停（横移 1.35 m）。 */
	torchSweep: ( t ) => {

		if ( t < 1.0 || t >= 1.55 ) return 0;
		if ( t < 1.15 ) return - 3 * ( t - 1.0 ) / 0.15;
		if ( t < 1.5 ) return - 3;
		return - 3 * ( 1.55 - t ) / 0.05;

	},
	/** 火把 S 形挥：v = 2.6·sin(2π(t − 6.7)/0.48)，7.3 s 峰值时 0.05 s 急停。 */
	torchS: ( t ) => {

		if ( t < 6.7 || t >= 7.35 ) return 0;
		if ( t < 7.3 ) return 2.6 * Math.sin( 2 * Math.PI * ( t - 6.7 ) / 0.48 );
		return 2.6 * ( 7.35 - t ) / 0.05;

	},
	/** 火盆阵风：风速 m(t) 与风向（0° 切向 → 90° 沿视线），返回 [切向, 法向]。 */
	gust: ( t, peak = 1.8 ) => {

		const m = peak * smoothstep( 4.4, 4.8, t ) * ( 1 - smoothstep( 5.6, 6.0, t ) );
		const th = t < 5.0 ? 0 : t < 5.6 ? ( t - 5.0 ) / 0.6 * Math.PI / 2 : Math.PI / 2;
		return [ m * Math.cos( th ), m * Math.sin( th ) ];

	}
} );

// ---------------------------------------------------------------------------
// 登记表（§3 约定、§6）：以 director 为键的 WeakMap（不是模块级共享状态），按每步 pass 预算发名额；运行中换档整体重排
// ---------------------------------------------------------------------------
const REGISTRIES = new WeakMap();
const NO_DIRECTOR = {};

export class FluidRegistry {

	constructor() {

		this.tier = null; // 上次发名额时的档位
		this.entries = []; // 在场名单（acquire 过、没 release 的），含无名额的
		this.seq = 0;
		this.switches = 0; // 整体重排次数（测试读）
		this.peak = 0;

	}

	budget( tier ) {

		return FLUID_TIERS[ tier ].stepPassBudget;

	}

	/** 当前档已用的每步 pass（有名额的在场实例合计；CPU 后端实例不占 GPU pass 预算，§3 约定）。 */
	used( tier = this.tier ) {

		let u = 0;
		for ( const e of this.entries ) if ( e.granted ) u += budgetPasses( e.sim, tier, e.jacobi );
		return u;

	}

	_find( sim ) {

		return this.entries.find( ( e ) => e.sim === sim ) || null;

	}

	_grant( e, tier, usedSoFar ) {

		const sim = e.sim;
		if ( ! sim.tierOn( tier ) ) return { ok: false, jacobi: 0, reason: 'tier-off' };
		if ( sim.passBudget === false ) return { ok: true, jacobi: sim.jacobiFor( tier ), reason: null }; // CPU 后端：不占 GPU pass 预算，另记 CPU ms / 步
		const free = this.budget( tier ) - usedSoFar;
		const base = sim.passesFor( tier, 0 );
		const want = sim.jacobiFor( tier ), min = sim.jacobiMinFor( tier );
		const j = Math.min( want, free - base );
		if ( j < min ) return { ok: false, jacobi: 0, reason: 'budget' };
		return { ok: true, jacobi: j, reason: null };

	}

	acquire( sim ) {

		if ( this.tier !== sim.tier ) {

			if ( this.entries.length ) this._reshuffle( sim.tier );
			else this.tier = sim.tier;

		}

		let e = this._find( sim );
		if ( ! e ) {

			e = { sim, seq: this.seq ++, granted: false, jacobi: 0, reason: null, prevGranted: false };
			this.entries.push( e );

		}

		if ( ! e.granted ) {

			const r = this._grant( e, this.tier, this.used() );
			e.granted = r.ok; e.jacobi = r.jacobi; e.reason = r.reason;

		}

		this.peak = Math.max( this.peak, this.entries.filter( ( x ) => x.granted ).length );
		return { ok: e.granted, jacobi: e.jacobi, reason: e.reason };

	}

	release( sim ) {

		const i = this.entries.findIndex( ( e ) => e.sim === sim );
		if ( i >= 0 ) this.entries.splice( i, 1 );

	}

	_reshuffle( tier ) {

		this.tier = tier;
		this.switches ++;
		const order = this.entries.slice().sort( ( a, b ) => ( b.sim.priority - a.sim.priority ) || ( a.seq - b.seq ) );
		for ( const e of order ) {

			e.prevGranted = e.granted;
			e.granted = false;

		}

		let used = 0;
		for ( const e of order ) {

			if ( ! e.prevGranted && e.sim.regrant === 'never' ) {

				e.jacobi = 0;
				if ( ! e.sim.tierOn( tier ) ) e.reason = 'tier-off';
				continue;

			}

			const r = this._grant( e, tier, used );
			e.granted = r.ok; e.jacobi = r.jacobi; e.reason = r.reason;
			if ( r.ok ) used += budgetPasses( e.sim, tier, r.jacobi );

		}

	}

	/** sim.setTier 调：同一 director 里第一个以新档位调用的触发整体重排，之后的只读结果。返回 { ok, jacobi, reason, was }。 */
	switchTier( sim, tier ) {

		const e = this._find( sim );
		if ( ! e ) return null;
		if ( this.tier !== tier ) this._reshuffle( tier );
		return { ok: e.granted, jacobi: e.jacobi, reason: e.reason, was: e.prevGranted };

	}

	present() {

		return this.entries.map( ( e ) => e.sim );

	}

}

/** 一个在场实例计入 GPU pass 预算的每步 pass 数（CPU 后端 passBudget === false 时 0）。 */
function budgetPasses( sim, tier, jacobi ) {

	return sim.passBudget === false ? 0 : sim.passesFor( tier, jacobi );

}

/**
 * 回退阶梯（§4.7）：半浮点探测结果 → 级别。detect = detectHalfFloat 的结果 { ok, formats: { R, RG, RGBA } }（写已知值读回比对，不靠捕获异常）。
 *   0 没探测过（按第 1 级走，info().fallbackLevel 记 0 以示未探测）；1 R / RG / RGBA 半浮点都可渲染 → GPU 原生格式；
 *   2 R 或 RG 不可渲染、RGBA 可以 → GPU 全部改 RGBA16F（显存 ×2–4）；3 半浮点都不可渲染 → CPU 后端（low 网格 30 Hz），HUD「流体：CPU 回退」。
 *   第 4 级（CPU 也超预算 / 登记表放不下）由配方走自己的非流体退路。纯函数。
 */
export function fluidFallback( detect ) {

	if ( ! detect || ! detect.formats ) return { level: 0, backend: 'gpu', halfFormats: 'native', note: '' };
	const f = detect.formats;
	if ( f.R && f.RG && f.RGBA ) return { level: 1, backend: 'gpu', halfFormats: 'native', note: '' };
	if ( f.RGBA ) return { level: 2, backend: 'gpu', halfFormats: 'rgba', note: '流体：R / RG16F 不可渲染，改 RGBA16F（显存 ×2–4）' };
	return { level: 3, backend: 'cpu', halfFormats: 'native', note: '流体：CPU 回退' };

}

/** 第 3 级 CPU 回退的构造参数：三档都用该 sim 的 low 网格与 30 Hz（low 的 Jacobi），其余参数不变。 */
export function cpuFallbackOpts( opts ) {

	const low = tierParams( 'low', opts );
	const pin = { cellsPerM: low.cellsPerM, k: low.k, hz: 30, jacobi: low.jacobi };
	return Object.assign( {}, opts, { backend: 'cpu', high: Object.assign( {}, opts.high || {}, pin ), med: Object.assign( {}, opts.med || {}, pin ), low: Object.assign( {}, opts.low || {}, pin ) } );

}

export function fluidRegistry( director ) {

	const key = director || NO_DIRECTOR;
	let r = REGISTRIES.get( key );
	if ( ! r ) {

		r = new FluidRegistry();
		REGISTRIES.set( key, r );

	}

	return r;

}

// ---------------------------------------------------------------------------
// FluidSimBase：GPU / CPU 两个后端共用的 sim 逻辑（输入、档位、名额、epoch、info）。子类实现：
//   _buildTargets(g, on)、_resizeTargets(gNew, mode)（mode：'resample' | 'shrink' | 'grow' | 'pool'）、_clearTargets()、_applyInit(args)、
//   _advance(pack)（跑一轮 pass）、_allocatedKB()、_disposeTargets()。
// ---------------------------------------------------------------------------
const BOUNDARY_DEFAULTS = Object.freeze( { left: 'open', right: 'open', top: 'open', bottom: 'wall' } );
const ORIENT_MODES = Object.freeze( [ 'yaw', 'velocity', 'ground', 'fixed' ] );

export class FluidSimBase {

	constructor( o = {} ) {

		this.o = o;
		this.size = o.size || [ 1, 1 ];
		this.tier = o.tier || 'high';
		this.channels = o.channels || 'fire';
		if ( ! CHANNELS.includes( this.channels ) ) throw new Error( `未知通道 ${this.channels}` );
		this.director = o.director || null;
		this.priority = o.priority ?? 1;
		this.tiers = Object.assign( { high: true, med: true, low: true }, o.tiers || {} );
		this.regrant = o.regrant || 'restart';
		this.boundary = Object.assign( {}, BOUNDARY_DEFAULTS, o.boundary || {} );
		this.sponge = o.sponge ?? 0.06;
		this.exit = Object.assign( {}, EXIT_DEFAULTS, o.exit || {} );
		this.combustion = Object.assign( {}, COMBUSTION_DEFAULTS, o.combustion || {} );
		this.decay = Object.assign( {}, CHANNEL_DECAY[ this.channels ], o.decay || {} );
		// 只有 fire 有浮力缺省；water / dust / ion / custom 不给体力（车道按需传 forces）
		this.forces = Object.assign( {}, this.channels === 'fire' ? FORCES_DEFAULTS : { buoyancy: 0, sootWeight: 0, vorticity: null }, o.forces || {} );
		this.frameOpts = Object.assign( {}, FRAME_DEFAULTS, o.frame || {} );
		this.reaction = o.reaction || null;
		this.mode = o.mode || 'yaw';
		if ( ! ORIENT_MODES.includes( this.mode ) ) throw new Error( `未知面片模式 ${this.mode}` );
		this.tierOver = { cellsPerM: o.cellsPerM, k: o.k, jacobi: o.jacobi, hz: o.hz, vorticity: o.vorticity, high: o.high, med: o.med, low: o.low };
		this.quantize = o.quantize || 'none';
		// 静态障碍两类（§0.2）
		this.staticsAnalytic = [];
		this.bakers = [];
		for ( const s of o.statics || [] ) {

			if ( typeof s.bake === 'function' ) {

				if ( this.mode !== 'ground' && this.mode !== 'fixed' ) throw new Error( `statics.bake 只许 ground / fixed 面片（当前 ${this.mode}）：yaw / velocity 面片会倾斜漂移，构造时烘焙的切面会错（§0.2）` );
				this.bakers.push( s.bake );

			} else {

				if ( this.staticsAnalytic.length >= MAX_STATICS ) throw new Error( `解析静态障碍最多 ${MAX_STATICS} 个` );
				if ( ! SDF_KINDS[ s.kind ] ) throw new Error( `未知静态障碍 ${s.kind}` );
				this.staticsAnalytic.push( Object.assign( {}, s ) );

			}

		}

		this.registry = fluidRegistry( this.director );
		this.present = ! this.director; // 没有 director（单测 / 独立页）时不进登记表、视为在场、总有名额
		this.granted = ! this.director;
		this.jacobiGranted = this.granted ? this.jacobiFor( this.tier ) : 0;
		this.offReason = this.tierOn( this.tier ) ? null : 'tier-off';
		this.epoch = 0;
		this.seed = 0;
		this.initArgs = null;
		this.steps = 0; // 调过 step 的次数（低频实例按奇偶推进）
		this.advanced = 0; // 真推进的步数
		this.time = 0;
		this.tierSwitchPasses = 0;
		this.overflow = 0;
		this.cpuMs = [];
		this.note = '';
		this.fallbackLevel = 0; // §4.7：createFluidSim 按探测结果填（0 = 没探测过）
		this.passBudget = true; // 计入 GPU pass 预算（CPU 后端 false）
		this.backend = 'base';
		// 输入
		this.W = [ 0, 0, 0 ];
		this.ve = [ 0, 0, 0 ];
		this.sources = [];
		this.colliders = [];
		this.impulses = [];
		this.reactionParams = new Float32Array( MAX_REACTION_PARAMS );
		this.frame = { origin: [ 0, 0, 0 ], T: [ 1, 0, 0 ], B: [ 0, 1, 0 ], N: [ 0, 0, 1 ], up: [ 0, 1, 0 ] };
		this.anchorUV = o.anchor || [ 0.5, 0 ];
		this.shift = { S: 0, Sdot: 0 };
		this.yawCos = 1;
		this.noiseOffset = [ 0, 0 ];
		this.mixWeight = 1;
		this.carryLP = { on: false, ct: [ 0, 0 ], fe: [ 0, 0 ] }; // §4.4 方案 A：源注入目标的低通状态（reset 清，step 推进）
		this._grid = null;

	}

	// ---- 档位与名额 ----
	tierOn( tier ) {

		return this.tiers[ tier ] !== false;

	}

	tp( tier = this.tier ) {

		return tierParams( tier, this.tierOver );

	}

	jacobiFor( tier ) {

		const t = this.tp( tier );
		return Math.min( t.jacobi, FLUID_TIERS[ tier ].jacobiMax );

	}

	jacobiMinFor( tier ) {

		return Math.min( FLUID_TIERS[ tier ].jacobiMin, this.jacobiFor( tier ) );

	}

	curlFor( tier ) {

		return FLUID_TIERS[ tier ].curl;

	}

	/** 本实例在 tier 档、给 jacobi 次 Jacobi 时每步的 pass 数（30 Hz 实例按推进步计，登记表保守按每步都推进算）。 */
	passesFor( tier, jacobi ) {

		return passCount( jacobi, this.curlFor( tier ) );

	}

	hzFor( tier = this.tier ) {

		return this.tp( tier ).hz;

	}

	gridFor( tier = this.tier ) {

		const t = this.tp( tier );
		return gridFor( this.size, tier, { cellsPerM: t.cellsPerM, k: t.k, grid: t.grid } );

	}

	/** 当前活动网格（1 × 1 关闭时仍按档位网格报尺寸，active 标出是否在跑）。 */
	grid() {

		return this._grid;

	}

	active() {

		return this.granted && this.tierOn( this.tier );

	}

	acquire() {

		return withNativeRandom( () => {

			this.present = true;
			if ( ! this.director ) {

				this.granted = this.tierOn( this.tier );
				this.jacobiGranted = this.granted ? this.jacobiFor( this.tier ) : 0;
				this.offReason = this.granted ? null : 'tier-off';
				return { ok: this.granted, jacobi: this.jacobiGranted, reason: this.offReason };

			}

			const was = this._targetsOn;
			const r = this.registry.acquire( this );
			this.granted = r.ok;
			this.jacobiGranted = r.jacobi;
			this.offReason = r.reason;
			if ( r.ok && ! was ) this._resizeTargets( this.gridFor(), 'grow' );
			else if ( ! r.ok && was ) this._resizeTargets( null, 'shrink' );
			return r;

		} );

	}

	release() {

		withNativeRandom( () => {

			if ( this.director ) this.registry.release( this );
			this.present = ! this.director;
			this.granted = ! this.director;
			this.jacobiGranted = this.granted ? this.jacobiFor( this.tier ) : 0;
			// 进池：目标回到本档尺寸（本档被 tiers 关掉时 1 × 1），出池后与新建同档一致
			const on = this.tierOn( this.tier );
			if ( on && ! this._targetsOn ) this._resizeTargets( this.gridFor(), 'grow' );
			else if ( ! on && this._targetsOn ) this._resizeTargets( null, 'shrink' );

		} );

	}

	/** 运行中换档（§3 约定 ①–⑤）。返回 { ok, jacobi, reason, restarted }。 */
	setTier( tier ) {

		if ( ! FLUID_TIERS[ tier ] ) throw new Error( `未知档位 ${tier}` );
		return withNativeRandom( () => {

			const prev = this.tier;
			this.tier = tier;
			if ( ! this.present ) {

				// ③ 池内实例：不进登记表、不重采样，只按新档 setSize（关掉的档 1 × 1）
				const on = this.tierOn( tier );
				if ( ! this.director ) {

					this.granted = on;
					this.jacobiGranted = on ? this.jacobiFor( tier ) : 0;

				}

				this.offReason = on ? null : 'tier-off';
				if ( on ) this._resizeTargets( this.gridFor( tier ), 'pool' );
				else this._resizeTargets( null, 'shrink' );
				return { ok: on, jacobi: on ? this.jacobiFor( tier ) : 0, reason: on ? null : 'tier-off', restarted: false };

			}

			let r;
			if ( this.director ) r = this.registry.switchTier( this, tier );
			else {

				const on = this.tierOn( tier );
				r = { ok: on, jacobi: on ? this.jacobiFor( tier ) : 0, reason: on ? null : 'tier-off', was: this.granted };

			}

			const was = this._targetsOn;
			let restarted = false;
			if ( was && r.ok ) this._resizeTargets( this.gridFor( tier ), 'resample', prev );
			else if ( was && ! r.ok ) this._resizeTargets( null, 'shrink' );
			else if ( ! was && r.ok ) {

				this._resizeTargets( this.gridFor( tier ), 'grow' );
				if ( this.regrant === 'restart' ) {

					this.reset( this.seed );
					if ( this.initArgs ) this.init( this.initArgs );
					restarted = true;

				}

			}

			this.granted = r.ok;
			this.jacobiGranted = r.jacobi;
			this.offReason = r.reason;
			return { ok: r.ok, jacobi: r.jacobi, reason: r.reason, restarted };

		} );

	}

	// ---- 输入（只在 update 里按实例随机流与模拟时间算出） ----
	setAmbient( Wworld ) {

		this.W = [ Wworld[ 0 ] ?? Wworld.x ?? 0, Wworld[ 1 ] ?? Wworld.y ?? 0, Wworld[ 2 ] ?? Wworld.z ?? 0 ];

	}

	setFrameMotion( v ) {

		this.ve = [ v[ 0 ] ?? v.x ?? 0, v[ 1 ] ?? v.y ?? 0, v[ 2 ] ?? v.z ?? 0 ];

	}

	/** 面片坐标系（slab 每步写）：origin = 面片左下角世界坐标、T / B / N、up（世界上方）。 */
	setFrame( { origin, T, B, N, up = [ 0, 1, 0 ] } ) {

		const v = ( a ) => [ a[ 0 ] ?? a.x, a[ 1 ] ?? a.y, a[ 2 ] ?? a.z ];
		this.frame.origin = v( origin ); this.frame.T = v( T ); this.frame.B = v( B );
		if ( N ) this.frame.N = v( N );
		this.frame.up = v( up );

	}

	/** 锚点漂移（slab 每步写）：S 沿 T（米）与 Ṡ（m/s）。 */
	setAnchorShift( S, Sdot ) {

		this.shift.S = S;
		this.shift.Sdot = Sdot;

	}

	setYawCos( c ) {

		this.yawCos = c;

	}

	setSources( list ) {

		const L = list || [];
		if ( L.length > MAX_SOURCES ) this.overflow += L.length - MAX_SOURCES;
		this.sources = L.slice( - MAX_SOURCES );

	}

	setColliders( list ) {

		const L = list || [];
		if ( L.length > MAX_COLLIDERS ) this.overflow += L.length - MAX_COLLIDERS;
		this.colliders = L.slice( - MAX_COLLIDERS ).map( packCollider );

	}

	setReactionParams( arr ) {

		const a = arr || [];
		if ( a.length > MAX_REACTION_PARAMS ) this.overflow += a.length - MAX_REACTION_PARAMS;
		this.reactionParams.fill( 0 );
		for ( let i = 0; i < Math.min( a.length, MAX_REACTION_PARAMS ); i ++ ) this.reactionParams[ i ] = a[ i ];

	}

	impulse( im ) {

		if ( this.impulses.length >= MAX_IMPULSES ) {

			this.impulses.shift();
			this.overflow ++;

		}

		this.impulses.push( Object.assign( { at: [ 0, 0 ], radius: 0.1, velocity: [ 0, 0 ], expand: 0, fuel: 0, heat: 0, soot: 0 }, im ) );

	}

	/** 发射体锚点在网格里的位置（米，网格原点 = 面片左下角）。 */
	anchorGrid() {

		const g = this._gridNominal || this.gridFor();
		return [ g.size[ 0 ] * this.anchorUV[ 0 ] - this.shift.S, g.size[ 1 ] * this.anchorUV[ 1 ] ];

	}

	/** 发射体锚点的世界坐标（由面片原点与当前漂移反推）。 */
	anchorWorld() {

		const a = this.anchorGrid(), f = this.frame;
		return [ 0, 1, 2 ].map( ( c ) => f.origin[ c ] + a[ 0 ] * f.T[ c ] + a[ 1 ] * f.B[ c ] );

	}

	/** 每条边的侵蚀带宽与海绵层宽（米）与侵蚀率。 */
	edges( g = this._gridNominal || this.gridFor() ) {

		const [ W, H ] = g.size;
		const side = ( name, L ) => {

			const open = this.boundary[ name ] === 'open';
			// 顶边可独立指定侵蚀带与速率。pack 和 AnchorDrift 都从这里取内沿。
			const top = name === 'top' ? this.exit.top : null;
			const bandM = open ? ( top?.band ?? this.exit.band ) * L : 0, spongeM = open ? this.sponge * L : 0;
			const configured = top?.rate ?? this.exit.rate;
			const rate = ! open ? 0 : configured === 'auto' ? exitRateFor( bandM - spongeM ) : configured;
			return { open, bandM, spongeM, rate };

		};

		return { left: side( 'left', W ), right: side( 'right', W ), top: side( 'top', H ), bottom: side( 'bottom', H ) };

	}

	/** 本步的 uniform 包（GPU 写进 uniform，CPU 直接用）：两后端同一份数据。 */
	pack( h ) {

		const g = this._gridNominal;
		const t = this.tp();
		const f = this.frame;
		const fv = frameVelocities( this.W, this.ve, f.T, f.B, this.frameOpts, this.shift.Sdot );
		const lp = this.carryLP;
		const anc = this.anchorGrid();
		const aw = this.anchorWorld();
		const ed = this.edges( g );
		const upTB = [ dot3( f.up, f.T ), dot3( f.up, f.B ) ];
		const srcs = this.sources.map( ( s ) => ( {
			cx: anc[ 0 ] + ( s.at ? s.at[ 0 ] : 0 ), cy: anc[ 1 ] + ( s.at ? s.at[ 1 ] : 0 ),
			rx: Array.isArray( s.r ) ? s.r[ 0 ] : ( s.r ?? 0.1 ), ry: Array.isArray( s.r ) ? s.r[ 1 ] : ( s.r ?? 0.1 ),
			fuel: s.fuel || 0, heat: s.heat || 0, soot: s.soot || 0, jx: s.velocity ? s.velocity[ 0 ] : 0, jy: s.velocity ? s.velocity[ 1 ] : 0,
			noise: s.noise ?? 0, expand: s.expand || 0
		} ) );
		const imps = this.impulses.map( ( im ) => ( {
			cx: anc[ 0 ] + im.at[ 0 ], cy: anc[ 1 ] + im.at[ 1 ], r: im.radius, vx: im.velocity[ 0 ], vy: im.velocity[ 1 ],
			expand: im.expand || 0, fuel: im.fuel || 0, heat: im.heat || 0, soot: im.soot || 0
		} ) );
		const statics = this.staticsAnalytic.map( ( s ) => packCollider( Object.assign( {}, s, { at: [ aw[ 0 ] + ( s.at ? s.at[ 0 ] : 0 ), aw[ 1 ] + ( s.at ? s.at[ 1 ] : 0 ), aw[ 2 ] + ( s.at ? s.at[ 2 ] : 0 ) ], velocity: [ 0, 0, 0 ], angular: [ 0, 0, 0 ] } ) ) );
		return {
			nx: g.nx, ny: g.ny, k: g.k, sx: g.sx, sy: g.sy, dx: g.dx, h,
			jacobi: this.jacobiGranted, curl: this.curlFor( this.tier ),
			vorticity: this.forces.vorticity ?? t.vorticity, noiseCurl: FLUID_TIERS[ this.tier ].noiseCurl,
			A: fv.A, F: fv.F, Fe: fv.Fe, ...sourceMotion( lp, fv.Fe, fv.carryTarget ), yawCos: this.yawCos, upTB,
			origin: f.origin, T: f.T, B: f.B, anchor: anc,
			edges: ed, open: [ ed.left.open, ed.right.open, ed.bottom.open, ed.top.open ],
			exitNoise: this.exit.noise,
			// 顶部噪声只向出口方向缩短局部侵蚀段，至少保留 10%，不越过接力内沿。
			topNoise: Math.max( 0, Math.min( this.exit.top?.noise ?? 0, 0.9 ) ),
			combustion: this.combustion, decay: this.decay, forces: this.forces, fire: this.channels === 'fire',
			sources: srcs, impulses: imps, statics, colliders: this.colliders,
			reactionParams: this.reactionParams, reaction: this.reaction,
			step: this.advanced, seed: this.seed, noiseOffset: this.noiseOffset.slice(), time: this.time,
			bakedStatic: this._bakedStatic || null, quantize: this.quantize
		};

	}

	/** 推进一个固定步（dt = 0 不推进）。低频（30 Hz）实例只在偶数步推进 2·dt。 */
	step( dt ) {

		if ( ! ( dt > 0 ) ) return false;
		if ( ! this.active() ) return false;
		const hz = this.hzFor();
		const k = this.steps ++;
		if ( hz <= 30 && k % 2 === 1 ) {

			this.mixWeight = 0.75;
			return false;

		}

		const h = hz <= 30 ? 2 * dt : dt;
		const fv = frameVelocities( this.W, this.ve, this.frame.T, this.frame.B, this.frameOpts, this.shift.Sdot );
		carryLowPass( this.carryLP, fv.carryTarget, fv.Fe, h, this.frameOpts.carryTau ?? CARRY_TAU );
		const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
		withNativeRandom( () => this._advance( this.pack( h ) ) );
		const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
		this.cpuMs.push( t1 - t0 );
		if ( this.cpuMs.length > 240 ) this.cpuMs.shift();
		this.noiseOffset[ 0 ] += ( fv.F[ 0 ] - fv.A[ 0 ] ) * h;
		this.noiseOffset[ 1 ] += ( fv.F[ 1 ] - fv.A[ 1 ] ) * h;
		this.impulses.length = 0;
		this.advanced ++;
		this.time += h;
		this.mixWeight = hz <= 30 ? 0.25 : 1;
		return true;

	}

	/** 清全部目标、步号归零、输入带清空；记住 seed、epoch + 1。 */
	reset( seed = 0 ) {

		withNativeRandom( () => {

			this.seed = seed >>> 0;
			this.steps = 0;
			this.advanced = 0;
			this.time = 0;
			this.noiseOffset = [ 0, 0 ];
			this.impulses.length = 0;
			this.mixWeight = 1;
			this.carryLP.on = false;
			this.epoch ++;
			this._clearTargets();

		} );

	}

	/** CPU 解析初值（只依赖 x、y 与常数的纯函数）；核心存下这组参数，升档重新起时原样再调。 */
	init( args ) {

		this.initArgs = args;
		if ( this._targetsOn ) withNativeRandom( () => this._applyInit( args ) );

	}

	info() {

		const g = this._gridNominal || this.gridFor();
		const sorted = this.cpuMs.slice().sort( ( a, b ) => a - b );
		const pct = ( p ) => sorted.length ? sorted[ Math.min( sorted.length - 1, Math.floor( sorted.length * p ) ) ] : 0;
		return {
			backend: this.backend, tier: this.tier, res: [ g.nx, g.ny ], stateRes: [ g.sx, g.sy ], k: g.k, dx: g.dx,
			jacobi: this.jacobiFor( this.tier ), jacobiGranted: this.jacobiGranted, granted: this.granted, present: this.present,
			offReason: this.offReason, epoch: this.epoch, tierSwitchPasses: this.tierSwitchPasses,
			vorticity: this.forces.vorticity ?? this.tp().vorticity, hz: this.hzFor(),
			passesPerStep: this.active() ? this.passesFor( this.tier, this.jacobiGranted ) : 0,
			steps: this.advanced, vramKB: vramKB( g, { curl: this.curlFor( this.tier ), baked: this.bakers.length > 0 } ),
			allocatedKB: this._allocatedKB(), cpuMsStep: { p50: pct( 0.5 ), p95: pct( 0.95 ) }, overflow: this.overflow, note: this.note, fallbackLevel: this.fallbackLevel,
			anchorShift: this._anchorInfo || null, mixWeight: this.mixWeight
		};

	}

	// ---- 子类实现 ----
	_buildTargets() {}

	_resizeTargets() {}

	_clearTargets() {}

	_applyInit() {}

	_advance() {}

	_allocatedKB() {

		return 0;

	}

}
