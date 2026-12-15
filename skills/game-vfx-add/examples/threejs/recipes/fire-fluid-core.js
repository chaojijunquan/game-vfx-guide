// fire-fluid-core.js —— F01 流体火（D9 篝火盆 + 火把）纯函数与常数（不 import three，Node 直接单测；FLUID-DESIGN v1.6 §14.1）。
//
// 节拍、源、圆环位姿 ringPose、拨火棍 pokerPose、阵风 gust、火把路径与速度 torchPath、
// 可见火龄—阵风峰值配对表、接力烟团限流 RelayThrottle、low 软火苗惯性弹簧 SoftFlameSpring、显示层开关解析。
import { smoothstep } from '../fluid/fluid-core.js';

export const D9_CYCLE = 8.0;

export const D9_BEATS = Object.freeze( {
	cycle: D9_CYCLE,
	igniteEnd: 0.8,
	ringStart: 2.0,
	ringMid: 2.6,
	ringEnd: 3.6,
	gustStart: 4.4,
	gustFull: 4.8,
	gustTurnStart: 5.0,
	gustTurnEnd: 5.6,
	gustEnd: 6.0,
	pokerStart: 5.9,
	pokerEnd: 6.6,
	sweepStart: 1.0,
	sweepAccel: 1.15,
	sweepStop: 1.5,
	sweepEnd: 1.55,
	walkStart: 2.1,
	walkEnd: 4.3,
	swingStart: 6.7,
	swingStop: 7.3,
	swingEnd: 7.35
} );

export const D9_LAYER_NAMES = Object.freeze( [
	'smoke', 'fire', 'cap', 'relay', 'embers', 'haze', 'light', 'shadow', 'torchSoft'
] );
export const D9_FLUID_LAYERS = Object.freeze( [ 'smoke', 'fire' ] );

// 默认机位（stage.js cam=mid：俯角 9°、yaw 38°）对应的面片法线方位角
const _FWD_X = 8.6 / Math.hypot( 8.6, - 0.2 );
const _FWD_Z = - 0.2 / Math.hypot( 8.6, - 0.2 );
const _RIGHT_X = - _FWD_Z;
const _RIGHT_Z = _FWD_X;
const _MID_YAW = 38 * Math.PI / 180;
const _AWAY_X = _FWD_X * Math.cos( _MID_YAW ) - _RIGHT_X * Math.sin( _MID_YAW );
const _AWAY_Z = _FWD_Z * Math.cos( _MID_YAW ) - _RIGHT_Z * Math.sin( _MID_YAW );
export const D9_DEFAULT_CAM_PITCH_DEG = 9;
export const D9_DEFAULT_CAM_AZIMUTH = Math.atan2( - _AWAY_X, - _AWAY_Z );

// 火盆可见火龄—阵风峰值配对表（FLUID-DESIGN v1.6 §14.1）：[minAge, maxAge, gustPeak]
export const D9_AGE_GUST_TABLE = Object.freeze( [
	Object.freeze( { row: 1, minAge: 0.27, maxAge: 0.36, peak: 1.8 } ),
	Object.freeze( { row: 2, minAge: 0.36, maxAge: 0.42, peak: 1.5 } ),
	Object.freeze( { row: 3, minAge: 0.42, maxAge: 0.50, peak: 1.2 } )
] );

export function gustPeakForAge( age ) {

	if ( age < 0.27 || age > 0.50 ) return null;
	for ( const r of D9_AGE_GUST_TABLE ) {

		if ( age >= r.minAge && age <= r.maxAge + 1e-9 ) return r.peak;

	}

	return null;

}

export const D9_TIERS = Object.freeze( {
	high: Object.freeze( { cellsPerM: 54, k: 3, jacobi: 20, hz: 60, vorticity: 1.06, embersRate: 32, relayRate: 8, haze: true } ),
	med: Object.freeze( { cellsPerM: 36, k: 4, jacobi: 12, hz: 60, vorticity: 0.72, embersRate: 18, relayRate: 5, haze: false } ),
	low: Object.freeze( { cellsPerM: 24, k: 4, jacobi: 6, hz: 30, vorticity: 0.62, embersRate: 0, relayRate: 3, haze: false } )
} );

// 第 0 步扫描（PLUME_CAL）选定：jet 1.6 m/s + 浮力 8.0（≤ 8.0）+ 多炭床（主源 + 奶白热芯 + 盆边双侧舌），火龄 0.30 s，静止火高 ~0.73 m ∈ [0.65, 0.90]
export const D9_BRAZIER = Object.freeze( {
	size: Object.freeze( [ 2.0, 2.3 ] ),
	anchor: 'bottom',
	boundary: Object.freeze( { left: 'open', right: 'open', top: 'open', bottom: 'wall' } ),
	cup: Object.freeze( { kind: 'cup', at: Object.freeze( [ 0, 0, 0 ] ), R: 0.36, height: 0.5, wall: 0.04 } ),
	source: Object.freeze( {
		shape: 'ellipse',
		at: Object.freeze( [ 0, 0.42 ] ),
		r: Object.freeze( [ 0.20, 0.062 ] ),
		fuel: 1.90,
		heat: 3.16,
		velocity: Object.freeze( [ 0, 1.6 ] ),
		noise: 0.45,
		expand: 0
	} ),
	coreSource: Object.freeze( {
		shape: 'ellipse',
		at: Object.freeze( [ 0, 0.43 ] ),
		r: Object.freeze( [ 0.130, 0.050 ] ),
		fuel: 1.06,
		heat: 9.8,
		velocity: Object.freeze( [ 0, 1.6 ] ),
		noise: 0.30,
		expand: 0
	} ),
	extraSources: Object.freeze( [
		Object.freeze( { shape: 'ellipse', at: Object.freeze( [ - 0.225, 0.46 ] ), r: Object.freeze( [ 0.045, 0.035 ] ), fuel: 1.38, heat: 3.25, velocity: Object.freeze( [ 0, 1.5 ] ), noise: 0.85, expand: 0 } ),
		Object.freeze( { shape: 'ellipse', at: Object.freeze( [ 0.225, 0.46 ] ), r: Object.freeze( [ 0.045, 0.035 ] ), fuel: 1.38, heat: 3.25, velocity: Object.freeze( [ 0, 1.5 ] ), noise: 0.85, expand: 0 } )
	] ),
	combustion: Object.freeze( { ignite: 0.35, burnRate: 6, heatPerFuel: 1.76, sootPerFuel: 0.34, expand: 0.6 } ),
	decay: Object.freeze( { cool: 14.92, radiate: 0.8, soot: 0.56, fuel: 0.5, velocity: 0.39 } ),
	forces: Object.freeze( { buoyancy: 8.0, sootWeight: 0.6 } ),
	frame: Object.freeze( { gain: 1, carry: 0.5, relMax: 9 } ),
	anchorShift: Object.freeze( { max: 0.30, omega: 10, maxRate: 3, hot: 0.30, tau: 0.25 } ),
	exit: Object.freeze( {
		band: 0.15, rate: 'auto', noise: 0.95,
		top: Object.freeze( { band: 0.15, rate: 'auto', noise: 0.868 } )
	} ),
	regrant: 'restart',
	visibleAge: 0.30,
	gustPeak: 1.8,
	gain: 0.395,
	hdrMax: 1.24,
	plume: null
} );

// 火把：可见火龄 0.25 s、静止火高 ~0.44 m；jet 1.55 + buoyancy 3.8（≤ 8.0，增强急停水平前甩与回正）+ velocity decay 0.44 + carry 0.58（#27 p90 ≤ 0.10 m）
export const D9_TORCH = Object.freeze( {
	size: Object.freeze( [ 1.4, 1.3 ] ),
	anchor: 'bottom',
	boundary: Object.freeze( { left: 'open', right: 'open', top: 'open', bottom: 'wall' } ),
	source: Object.freeze( {
		shape: 'ellipse',
		at: Object.freeze( [ 0, 0.15 ] ),
		r: Object.freeze( [ 0.070, 0.039 ] ),
		fuel: 4.5,
		heat: 5.35,
		velocity: Object.freeze( [ 0, 1.55 ] ),
		noise: 0.85,
		expand: 0
	} ),
	combustion: Object.freeze( { ignite: 0.35, burnRate: 6, heatPerFuel: 1.80, sootPerFuel: 0.24, expand: 0.6 } ),
	decay: Object.freeze( { cool: 21.0, radiate: 0.8, soot: 0.88, fuel: 0.5, velocity: 0.44 } ),
	forces: Object.freeze( { buoyancy: 3.8, sootWeight: 0.0 } ),
	frame: Object.freeze( { gain: 1, carry: 0.58, relMax: 9 } ),
	anchorShift: Object.freeze( { max: 0.38, omega: 18, maxRate: 5.6, hot: 0.25, tau: 0.25 } ),
	exit: Object.freeze( {
		band: 0.15, rate: 'auto', noise: 0.96,
		top: Object.freeze( { band: 0.15, rate: 'auto', noise: 0.90 } )
	} ),
	tiers: Object.freeze( { high: true, med: true, low: false } ),
	regrant: 'restart',
	visibleAge: 0.25,
	gain: 1.42,
	hdrMax: 2.15,
	plume: Object.freeze( { mix: 4.0, rise: 0.77 } )
} );

export const D9_RING = Object.freeze( {
	R: 0.32,
	r: 0.06,
	speed: 1.2,
	heightAboveRoot: 0.43,
	elevationDeg: 55
} );

export const D9_POKER = Object.freeze( {
	r: 0.03,
	halfLen: 0.45,
	y: 0.52
} );

export const D9_SOFT_FLAME = Object.freeze( {
	w: 0.52,
	h: 0.54,
	omega: 8.0,
	zeta: 0.35,
	degPerSpeed: 12.0,
	maxAngleDeg: 35.0,
	maxStretch: 0.30,
	stretchRefSpeed: 3.0,
	regrantKeepS: 0.25,
	regrantFadeS: 0.15,
	hdrMax: 1.85
} );

export const D9_LIGHT_POOL = Object.freeze( {
	brazierGain: 0.065,
	torchGain: 0.08,
	brazierDistance: 6.5,
	torchDistance: 4.5,
	noonScale: 0.30,
	shadowRadius: 0.68,
	shadowAlphaDark: 0.62,
	shadowAlphaNoon: 0.42
} );

/** 首轮 0–0.8 s 点燃爬坡；后续各轮保持 1（不重新点燃，N6 无接缝）。 */
export function igniteScale( t ) {

	if ( t <= 0 ) return 0;
	if ( t >= D9_BEATS.igniteEnd ) return 1;
	return smoothstep( 0, D9_BEATS.igniteEnd, t );

}

/** 圆环位姿（相对火盆锚点，沿默认机位屏幕横向 x 与世界高度 y）：仰角恒 55°，绕世界竖轴翻 180°。 */
export function ringPose( t, { gap = 0, camAzimuth = D9_DEFAULT_CAM_AZIMUTH } = {} ) {

	const dur = D9_BEATS.ringEnd - D9_BEATS.ringStart;
	let u = - 1;
	if ( gap > 0 ) {

		const period = Math.max( gap, 0.4 );
		const local = ( ( t % period ) + period ) % period;
		if ( local <= dur ) u = local;

	} else {

		const tc = ( ( t % D9_CYCLE ) + D9_CYCLE ) % D9_CYCLE;
		if ( tc >= D9_BEATS.ringStart && tc <= D9_BEATS.ringEnd ) u = tc - D9_BEATS.ringStart;

	}

	const el = D9_RING.elevationDeg * Math.PI / 180;
	const midFrac = ( D9_BEATS.ringMid - D9_BEATS.ringStart ) / dur; // 0.375
	// 默认机位（9° 与 17.5° 俯角）在 2.6 s 过轴心时夹角均落在 45° ± 5° 内（~40.7°–49.1°）
	const azStart = camAzimuth + 0.38 - midFrac * Math.PI;
	const y = D9_BRAZIER.source.at[ 1 ] + D9_RING.heightAboveRoot;
	if ( u < 0 ) {

		return {
			active: false, x: - 2.2, y, z: 0,
			vx: 0, vy: 0, vz: 0,
			azimuth: azStart, elevation: el,
			normal: [ Math.cos( el ) * Math.sin( azStart ), Math.sin( el ), Math.cos( el ) * Math.cos( azStart ) ],
			angularY: 0
		};

	}

	const frac = u / dur;
	const x = ( u - ( D9_BEATS.ringMid - D9_BEATS.ringStart ) ) * D9_RING.speed;
	const az = azStart + frac * Math.PI;
	const ce = Math.cos( el ), se = Math.sin( el );
	return {
		active: true,
		x, y, z: 0,
		vx: D9_RING.speed, vy: 0, vz: 0,
		azimuth: az,
		elevation: el,
		normal: [ ce * Math.sin( az ), se, ce * Math.cos( az ) ],
		angularY: Math.PI / dur
	};

}

/** 拨火棍（5.9–6.6 s 两次搅动火根）。 */
export function pokerPose( t ) {

	const tc = ( ( t % D9_CYCLE ) + D9_CYCLE ) % D9_CYCLE;
	if ( tc < D9_BEATS.pokerStart || tc > D9_BEATS.pokerEnd ) {

		return { active: false, x: 1.5, y: D9_POKER.y, z: 0, vx: 0, vy: 0, vz: 0 };

	}

	const u = ( tc - D9_BEATS.pokerStart ) / ( D9_BEATS.pokerEnd - D9_BEATS.pokerStart );
	const env = Math.sin( Math.PI * u );
	const omega = 4 * Math.PI / ( D9_BEATS.pokerEnd - D9_BEATS.pokerStart );
	const amp = 0.22;
	const x = amp * Math.sin( 4 * Math.PI * u ) * env;
	const vx = amp * omega * Math.cos( 4 * Math.PI * u ) * env;
	const z = 0.08 * Math.cos( 2 * Math.PI * u ) * env;
	const vz = - 0.08 * ( 2 * Math.PI / ( D9_BEATS.pokerEnd - D9_BEATS.pokerStart ) ) * Math.sin( 2 * Math.PI * u ) * env;
	return { active: true, x, y: D9_POKER.y, z, vx, vy: 0, vz };

}

/** 阵风（4.4–6.0 s 含 0.4 s smoothstep 渐入渐出，4.4–5.0 s 保持 0°、5.0–5.6 s 平滑转向 90°）。 */
export function gust( t, peak = D9_BRAZIER.gustPeak ) {

	const tc = ( ( t % D9_CYCLE ) + D9_CYCLE ) % D9_CYCLE;
	const speed = peak * smoothstep( D9_BEATS.gustStart, D9_BEATS.gustFull, tc ) * ( 1 - smoothstep( D9_BEATS.gustTurnEnd, D9_BEATS.gustEnd, tc ) );
	const dirRad = tc < D9_BEATS.gustTurnStart ? 0 : tc < D9_BEATS.gustTurnEnd ? ( ( tc - D9_BEATS.gustTurnStart ) / ( D9_BEATS.gustTurnEnd - D9_BEATS.gustTurnStart ) ) * ( Math.PI / 2 ) : Math.PI / 2;
	return {
		speed,
		dirRad,
		dirDeg: dirRad * 180 / Math.PI,
		tangent: speed * Math.cos( dirRad ),
		normal: speed * Math.sin( dirRad ),
		peak
	};

}

// 火把 S 形挥（6.7–7.35 s）总位移：1.25 周期 sin(2π(t-6.7)/0.48) + 0.05 s 线性急停
const _SWING_AMP_X = 2.6 * 0.48 / ( 2 * Math.PI ); // 0.19862537...
const _SWING_STOP_DX = 0.5 * 2.6 * 0.05; // 0.065
const _SWING_TOTAL_DX = _SWING_AMP_X + _SWING_STOP_DX; // 0.26362537...
export const TORCH_P0 = - 2.55;
export const TORCH_SWEEP_END = - 3.90;
export const TORCH_PMID = TORCH_P0 - _SWING_TOTAL_DX; // -2.81362537...

/**
 * 火把路径与速度（沿默认机位屏幕横向，火盆在 0，火把在左为负）：8 s 周期闭合、边界静止、全程间距 ≥ 2.4 m。
 */
export function torchPath( t ) {

	const tc = ( ( t % D9_CYCLE ) + D9_CYCLE ) % D9_CYCLE;
	if ( tc <= 1.0 ) return { x: TORCH_P0, v: 0, phase: 'idle' };
	if ( tc <= 1.15 ) {

		const dt = tc - 1.0;
		const v = - 3.0 * dt / 0.15;
		const x = TORCH_P0 - 10.0 * dt * dt;
		return { x, v, phase: 'sweep' };

	}

	if ( tc <= 1.50 ) {

		const dt = tc - 1.15;
		return { x: TORCH_P0 - 0.225 - 3.0 * dt, v: - 3.0, phase: 'sweep' };

	}

	if ( tc <= 1.55 ) {

		const rem = 1.55 - tc;
		const v = - 3.0 * rem / 0.05;
		const x = TORCH_SWEEP_END + 30.0 * rem * rem;
		return { x, v, phase: 'sweep-stop' };

	}

	if ( tc <= 2.10 ) return { x: TORCH_SWEEP_END, v: 0, phase: 'post-sweep' };
	if ( tc <= 4.30 ) {

		const dur = 4.30 - 2.10;
		const u = ( tc - 2.10 ) / dur;
		const s = u * u * ( 3 - 2 * u );
		const ds = 6 * u * ( 1 - u ) / dur;
		const dx = TORCH_PMID - TORCH_SWEEP_END;
		return { x: TORCH_SWEEP_END + dx * s, v: dx * ds, phase: 'walk' };

	}

	if ( tc <= 6.70 ) return { x: TORCH_PMID, v: 0, phase: 'idle-gust' };
	if ( tc <= 7.30 ) {

		const dt = tc - 6.70;
		const w = 2 * Math.PI / 0.48;
		const x = TORCH_PMID + _SWING_AMP_X * ( 1 - Math.cos( w * dt ) );
		const v = 2.6 * Math.sin( w * dt );
		return { x, v, phase: 'swing' };

	}

	if ( tc <= 7.35 ) {

		const rem = 7.35 - tc;
		const v = 2.6 * rem / 0.05;
		const x = TORCH_P0 - 26.0 * rem * rem;
		return { x, v, phase: 'swing-stop' };

	}

	return { x: TORCH_P0, v: 0, phase: 'post-swing' };

}

/** 接力烟团确定性限流与参数映射（§4.8 第 4 条）：只吃出口事件估算烟量，不另取随机数。 */
export class RelayThrottle {

	constructor( tier = 'high' ) {

		this.tier = tier;
		this.rateCap = ( D9_TIERS[ tier ] || D9_TIERS.high ).relayRate;
		this.acc = 0;
		this.accByEdge = { top: 0, left: 0, right: 0 };
		this.cooldown = 0;
		this.cooldownByEdge = { top: 0, left: 0, right: 0 };
		this.emitted = 0;

	}

	setTier( tier ) {

		this.tier = tier;
		this.rateCap = ( D9_TIERS[ tier ] || D9_TIERS.high ).relayRate;

	}

	reset() {

		this.acc = 0;
		this.accByEdge.top = 0; this.accByEdge.left = 0; this.accByEdge.right = 0;
		this.cooldown = 0;
		this.cooldownByEdge.top = 0; this.cooldownByEdge.left = 0; this.cooldownByEdge.right = 0;
		this.emitted = 0;

	}

	stepTime( dt ) {

		if ( this.cooldown > 0 ) this.cooldown = Math.max( 0, this.cooldown - dt );
		for ( const k of [ 'top', 'left', 'right' ] ) {

			if ( this.cooldownByEdge[ k ] > 0 ) this.cooldownByEdge[ k ] = Math.max( 0, this.cooldownByEdge[ k ] - dt );

		}

	}

	/** 消费一个出口事件（P1-4）：high/med 从真实内沿 ev.world 起步，low 按 ART-D9:18 ① 移至海绵内沿；按相对外法向速度算剩余过带淡入时间。 */
	consume( ev, dt, bandM = 0.30, { lowOuterSpawn = false, spongeM = 0.12, outward = null, relOutSpeed = 0 } = {} ) {

		this.stepTime( dt );
		const soot = Math.max( ev.soot || 0, 0 );
		if ( soot <= 1e-4 ) return null;
		const edge = ev.edge === 'left' || ev.edge === 'right' ? ev.edge : 'top';
		this.acc += soot;
		this.accByEdge[ edge ] += soot;
		const threshold = edge === 'top' ? 0.025 : 0.014;
		if ( this.cooldown > 1e-9 || this.cooldownByEdge[ edge ] > 1e-9 || this.accByEdge[ edge ] < threshold ) return null;
		const speed = Math.hypot( ev.velocity[ 0 ], ev.velocity[ 1 ], ev.velocity[ 2 ] );
		const vOut = Math.max( relOutSpeed, speed * 0.75, 0.55 );
		const isSide = edge !== 'top';
		const push = lowOuterSpawn ? Math.max( 0, bandM - spongeM ) : 0;
		const remDist = Math.max( 0.05, bandM - push );
		const fadeInS = Math.min( Math.max( ( remDist / vOut ) * 1.15, 0.18 ), 0.36 );
		const density = Math.min( Math.max( this.accByEdge[ edge ] * 0.82, 0.145 ), 0.195 );
		this.accByEdge[ edge ] = 0;
		this.acc = 0;
		// 空间间距冷却：沿同一烟脊合并相邻事件，既保证过带连续又避免多团互叠突破 4 / 3 / 2 overdraw 与 8 / 5 / 3 限流
		const spacing = lowOuterSpawn ? 0.85 : ( this.tier === 'med' ? 0.92 : 0.56 );
		const desiredRate = Math.min( this.rateCap, vOut / spacing );
		const effCap = Math.min( this.rateCap, Math.max( desiredRate, this.tier === 'high' ? 1.8 : this.tier === 'med' ? 1.1 : 0.9 ) );
		const edgeCd = 1 / Math.max( effCap, 1 );
		this.cooldown = this.tier === 'high' ? ( 1 / Math.max( this.rateCap, 1 ) ) : Math.max( edgeCd, this.tier === 'med' ? ( isSide ? 0.78 : 0.88 ) : ( isSide ? 0.60 : 0.68 ) );
		this.cooldownByEdge[ edge ] = edgeCd;
		this.emitted ++;
		const pos = ev.world.slice();
		if ( push > 1e-5 ) {

			if ( outward && outward.length === 3 ) {

				pos[ 0 ] += outward[ 0 ] * push;
				pos[ 1 ] += outward[ 1 ] * push;
				pos[ 2 ] += outward[ 2 ] * push;

			} else if ( speed > 1e-4 ) {

				pos[ 0 ] += ( ev.velocity[ 0 ] / speed ) * push;
				pos[ 1 ] += ( ev.velocity[ 1 ] / speed ) * push;
				pos[ 2 ] += ( ev.velocity[ 2 ] / speed ) * push;

			}

		}

		return {
			pos,
			vel: ev.velocity.slice(),
			density,
			fadeInS,
			life: this.tier === 'med' ? 0.60 : ( isSide ? 0.68 : 0.85 ),
			size: this.tier === 'med' ? 0.34 : ( isSide ? 0.36 : 0.42 ),
			edge,
			serial: ev.serial || this.emitted
		};

	}

}

/** low 档火把软火苗惯性弹簧（v1.5 §14.1）：ω = 8、ζ = 0.35，急停前甩 ~10° 再回正，舌长最多 +30%。 */
export class SoftFlameSpring {

	constructor() {

		this.angleDeg = 0;
		this.rate = 0;
		this.lengthScale = 1;

	}

	reset() {

		this.angleDeg = 0;
		this.rate = 0;
		this.lengthScale = 1;

	}

	step( vT, dt ) {

		if ( ! ( dt > 0 ) ) return this;
		const absV = Math.abs( vT );
		const target = - Math.sign( vT ) * Math.min( D9_SOFT_FLAME.degPerSpeed * absV, D9_SOFT_FLAME.maxAngleDeg );
		const w = D9_SOFT_FLAME.omega, z = D9_SOFT_FLAME.zeta;
		// 半隐式欧拉子步（2 段防大 dt 发散）
		const sub = 2, h = dt / sub;
		for ( let i = 0; i < sub; i ++ ) {

			const acc = w * w * ( target - this.angleDeg ) - 2 * z * w * this.rate;
			this.rate += acc * h;
			this.angleDeg += this.rate * h;

		}

		const targetLen = 1 + D9_SOFT_FLAME.maxStretch * Math.min( absV / D9_SOFT_FLAME.stretchRefSpeed, 1 );
		this.lengthScale += ( targetLen - this.lengthScale ) * ( 1 - Math.exp( - dt * 10 ) );
		return this;

	}

}

/** 解析 ?layers= 与 ?handoff=0：返回层名数组（null = 全部显示）。 */
export function parseLayers( layersParam, handoffParam ) {

	if ( layersParam && typeof layersParam === 'string' ) {

		const list = layersParam.split( ',' ).map( ( s ) => s.trim() ).filter( ( s ) => D9_LAYER_NAMES.includes( s ) );
		if ( handoffParam === '0' ) return list.filter( ( s ) => s !== 'relay' );
		return list;

	}

	if ( handoffParam === '0' ) return D9_LAYER_NAMES.filter( ( s ) => s !== 'relay' );
	return null;

}

export function layerVisible( layerSet, name ) {

	if ( ! layerSet ) return true;
	return layerSet.has( name );

}

export function clampGap( raw ) {

	if ( raw === null || raw === undefined || raw === '' ) return 0;
	const n = Number( raw );
	if ( ! Number.isFinite( n ) || n <= 0 ) return 0;
	return Math.min( Math.max( n, 0.4 ), 6.0 );

}
