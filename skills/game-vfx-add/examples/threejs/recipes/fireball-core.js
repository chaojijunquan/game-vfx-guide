// fireball-core.js —— D11 流体火球 + 爆燃的纯函数、常数、沿速度坐标系、闪光闸与接力限流（零 import three，Node 直接单测）。
//
// 依据 FLUID-DESIGN v1.6 §4.8 / §7.2 / §7.3 / §9.1 / §10 / §14.3 与 ART-D11。
// 相对导入只上一级（../fluid/...），不跨两级目录，供 sync_examples.py 镜像自包含。

export const D11_BEATS = Object.freeze( {
	chargeTime: 0.7,
	speed: 18,
	cycle: 3.6,
	expandS: 0.12,
	rollEndS: 1.0,
	blastLife: 2.3,
	compareOffsetZ: 2.7,
	shake: 0.5,
	hitStop: 0.05
} );

export const D11_LAYER_NAMES = Object.freeze( [ 'smoke', 'fire', 'core', 'relay', 'embers', 'ring', 'scorch', 'light' ] );
export const D11_FLUID_LAYERS = Object.freeze( [ 'smoke', 'fire' ] );

export const D11_HEAD = Object.freeze( {
	size: Object.freeze( [ 3.2, 1.1 ] ),
	anchor: Object.freeze( [ 0.75, 0.5 ] ),
	boundary: Object.freeze( { left: 'open', right: 'open', top: 'open', bottom: 'open' } ),
	exit: Object.freeze( { band: 0.24, rate: 68, noise: 0.98 } ),
	frame: Object.freeze( { gain: 0.45, carry: 0.5, relMax: 9, carryTau: 0.12 } ),
	combustion: Object.freeze( { ignite: 0.28, burnRate: 12.0, heatPerFuel: 1.45, sootPerFuel: 0.44, expand: 0.40 } ),
	decay: Object.freeze( { cool: 10.5, radiate: 2.20, soot: 1.28, fuel: 4.2, velocity: 0.35 } ),
	forces: Object.freeze( { buoyancy: 2.0, sootWeight: 0.32, vorticity: 0.60 } ),
	source: Object.freeze( { at: Object.freeze( [ 0, 0 ] ), r: Object.freeze( [ 0.13, 0.12 ] ), fuel: 2.5, heat: 2.1, soot: 0.20, velocity: Object.freeze( [ 0, 0 ] ), noise: 0.48 } ),
	flightJetX: - 3.0,
	rampS: 0.10,
	hdrMax: 3.1,
	gain: 0.54,
	maxPool: 2,
	preload: 1,
	regrant: 'never',
	tiers: Object.freeze( {
		high: Object.freeze( { cellsPerM: 44, k: 3, jacobi: 20, hz: 60, vorticity: 0.62, embersRate: 30, relayRate: 18 } ),
		med: Object.freeze( { cellsPerM: 32, k: 3, jacobi: 12, hz: 60, vorticity: 0.50, embersRate: 18, relayRate: 12 } ),
		low: Object.freeze( { cellsPerM: 24, k: 3, jacobi: 4, hz: 60, vorticity: 0.34, embersRate: 0, relayRate: 6 } )
	} )
} );

export const D11_BLAST = Object.freeze( {
	size: Object.freeze( [ 3.6, 3.6 ] ),
	anchor: Object.freeze( [ 0.5, 0 ] ),
	boundary: Object.freeze( { left: 'open', right: 'open', top: 'open', bottom: 'wall' } ),
	exit: Object.freeze( { band: 0.16, rate: 42, noise: 0.78 } ),
	combustion: Object.freeze( { ignite: 0.28, burnRate: 7.4, heatPerFuel: 1.50, sootPerFuel: 0.68, expand: 0.44 } ),
	decay: Object.freeze( { cool: 1.92, radiate: 1.00, soot: 0.50, fuel: 1.12, velocity: 0.42 } ),
	forces: Object.freeze( { buoyancy: 4.5, sootWeight: 0.40, vorticity: 0.50 } ),
	impulse: Object.freeze( { expand: 6, fuel: 5, heat: 3, radius: 0.5, duration: 0.12 } ),
	yawUnlockDeg: 35,
	hdrMax: 2.5,
	gain: 0.23,
	maxPool: 1,
	preload: 1,
	regrant: 'never',
	fadeOutStart: 1.72,
	fadeOutEnd: 2.24,
	tiers: Object.freeze( {
		high: Object.freeze( { cellsPerM: 32, k: 2, jacobi: 20, hz: 60, vorticity: 0.50, embersBurst: 28 } ),
		med: Object.freeze( { cellsPerM: 24, k: 2, jacobi: 12, hz: 60, vorticity: 0.40, embersBurst: 16 } ),
		low: Object.freeze( { cellsPerM: 16, k: 2, jacobi: 6, hz: 30, vorticity: 0.26, embersBurst: 0 } )
	} )
} );

/** 被闪光闸拒掉的一发暗画系数（不哑场、仍有清晰火形，压低高亮与光源/震屏）。 */
export const D11_DIM = Object.freeze( {
	fire: 0.44,
	core: 0.42,
	light: 0.18,
	ring: 0.48,
	shake: 0.25
} );

export const D11_LIGHT = Object.freeze( {
	headPeak: 5.2,
	blastPeak: 7.2,
	distance: 10.5,
	noonScale: 0.38,
	releaseS: 1.05
} );

export const D11_FLASH_SEPARATION = 1.1;
export const D11_FLASH_CAP = 2;

function clamp( x, a, b ) {

	return x < a ? a : x > b ? b : x;

}

function len3( v ) {

	return Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] );

}

function dot3( a, b ) {

	return a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];

}

function cross3( a, b ) {

	return [
		a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ],
		a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ],
		a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ]
	];

}

function norm3( v, fallback = [ 0, 1, 0 ] ) {

	const l = len3( v );
	return l > 1e-8 ? [ v[ 0 ] / l, v[ 1 ] / l, v[ 2 ] / l ] : fallback.slice();

}

/** 与 D1 同式计算命中时刻：chargeTime + dist(from, to) / speed。 */
export function computeHitTime( from, to, speed = D11_BEATS.speed, chargeTime = D11_BEATS.chargeTime ) {

	const ax = from.x ?? from[ 0 ], ay = from.y ?? from[ 1 ], az = from.z ?? from[ 2 ];
	const bx = to.x ?? to[ 0 ], by = to.y ?? to[ 1 ], bz = to.z ?? to[ 2 ];
	const dist = Math.hypot( bx - ax, by - ay, bz - az );
	return chargeTime + dist / Math.max( speed, 1e-4 );

}

/** 爆燃阶段划分：0–0.12 expand、0.12–1.0 roll、1.0–2.3 rise、>=2.3 done。 */
export function blastPhase( t ) {

	if ( t < D11_BEATS.expandS ) return 'expand';
	if ( t < D11_BEATS.rollEndS ) return 'roll';
	if ( t < D11_BEATS.blastLife ) return 'rise';
	return 'done';

}

/** 出手 0.1 s 起步斜坡（0 → 1）。 */
export function launchRamp( tFlight, rampS = D11_HEAD.rampS ) {

	if ( ! ( tFlight > 0 ) ) return 0;
	return clamp( tFlight / Math.max( rampS, 1e-4 ), 0, 1 );

}

/**
 * 沿速度面片正交右手坐标系（FLUID-DESIGN §7.2）：
 *   V = normalize(camPos - pos)（面片法线 N 朝相机）；
 *   v⊥ = vel - (vel·V)V，perpRatio = |v⊥| / |vel|；
 *   正常侧飞（perpRatio >= 0.25）：长轴 T = L = normalize(v⊥)，短轴 B = S = normalize(V × L)，N = T × B，motionScale = 1；
 *   迎面退化（|vel| > 0 且 perpRatio < 0.25）：L 回落到世界上在屏幕的投影，motionScale = perpRatio；
 *   静止蓄力（|vel| == 0）：若提供 fallbackDir 且不迎面则用之对齐（出手零跳变），否则直立面片，motionScale = 0。
 */
export function velocityBasis( velWorld, camPos, pos, fallbackDir = null, worldUp = [ 0, 1, 0 ] ) {

	const vx = velWorld.x ?? velWorld[ 0 ] ?? 0;
	const vy = velWorld.y ?? velWorld[ 1 ] ?? 0;
	const vz = velWorld.z ?? velWorld[ 2 ] ?? 0;
	const cx = camPos.x ?? camPos[ 0 ] ?? 0;
	const cy = camPos.y ?? camPos[ 1 ] ?? 0;
	const cz = camPos.z ?? camPos[ 2 ] ?? 1;
	const px = pos.x ?? pos[ 0 ] ?? 0;
	const py = pos.y ?? pos[ 1 ] ?? 0;
	const pz = pos.z ?? pos[ 2 ] ?? 0;

	const V = norm3( [ cx - px, cy - py, cz - pz ], [ 0, 0, 1 ] );
	const upProjRaw = [
		worldUp[ 0 ] - dot3( worldUp, V ) * V[ 0 ],
		worldUp[ 1 ] - dot3( worldUp, V ) * V[ 1 ],
		worldUp[ 2 ] - dot3( worldUp, V ) * V[ 2 ]
	];
	const upScreen = len3( upProjRaw ) > 1e-5 ? norm3( upProjRaw ) : norm3( cross3( [ 1, 0, 0 ], V ), [ 0, 1, 0 ] );

	const speed = Math.hypot( vx, vy, vz );
	if ( speed <= 1e-6 ) {

		// 静止蓄力：尽量与即将出手的飞行方向在屏幕内对齐（不迎面时出手零转向跳变）
		if ( fallbackDir ) {

			const fx = fallbackDir.x ?? fallbackDir[ 0 ] ?? 0;
			const fy = fallbackDir.y ?? fallbackDir[ 1 ] ?? 0;
			const fz = fallbackDir.z ?? fallbackDir[ 2 ] ?? 0;
			const fl = Math.hypot( fx, fy, fz );
			if ( fl > 1e-6 ) {

				const fd = dot3( [ fx, fy, fz ], V );
				const fp = [ fx - fd * V[ 0 ], fy - fd * V[ 1 ], fz - fd * V[ 2 ] ];
				const fpl = len3( fp );
				if ( fpl / fl >= 0.25 ) {

					const T = norm3( fp );
					const B = norm3( cross3( V, T ), upScreen );
					const N = norm3( cross3( T, B ), V );
					return { T, B, N, perpRatio: fpl / fl, motionScale: 0, headOn: false };

				}

			}

		}

		const T = norm3( cross3( upScreen, V ), [ 1, 0, 0 ] );
		const B = norm3( cross3( V, T ), upScreen );
		const N = norm3( cross3( T, B ), V );
		return { T, B, N, perpRatio: 0, motionScale: 0, headOn: false };

	}

	const vn = dot3( [ vx, vy, vz ], V );
	const vp = [ vx - vn * V[ 0 ], vy - vn * V[ 1 ], vz - vn * V[ 2 ] ];
	const perpLen = len3( vp );
	const perpRatio = clamp( perpLen / speed, 0, 1 );

	if ( perpRatio < 0.25 ) {

		// §7.2 迎面退化：L 回落到世界上在屏幕的投影，F 按 |v⊥|/|v| 缩小
		const T = upScreen;
		const B = norm3( cross3( V, T ), [ 1, 0, 0 ] );
		const N = norm3( cross3( T, B ), V );
		return { T, B, N, perpRatio, motionScale: perpRatio, headOn: true };

	}

	const T = norm3( vp );
	const B = norm3( cross3( V, T ), upScreen );
	const N = norm3( cross3( T, B ), V );
	return { T, B, N, perpRatio, motionScale: 1, headOn: false };

}

/** 0.12 s 膨胀冲量曲线（命中瞬时 t = 0 满额 expand 6 / fuel 5 / heat 3 / r 0.5，0.12 s 归零）。 */
export function blastImpulseAt( t, cfg = D11_BLAST.impulse ) {

	if ( t < 0 || t > cfg.duration + 1e-6 ) return null;
	const u = clamp( t / cfg.duration, 0, 1 );
	const k = 1 - u * u * ( 3 - 2 * u );
	const w = 0.35 + 0.65 * k;
	return {
		expand: +( cfg.expand * ( t <= 1e-6 ? 1 : w ) ).toFixed( 4 ),
		fuel: +( cfg.fuel * ( t <= 1e-6 ? 1 : w ) ).toFixed( 4 ),
		heat: +( cfg.heat * ( t <= 1e-6 ? 1 : w ) ).toFixed( 4 ),
		radius: cfg.radius
	};

}

/** 0–0.12 s 贴地对称外扩射流：沿 bottom = wall 底部左右均匀外推，保证贴地火环宽于上部且与爆心平滑衔接不分离。 */
export function blastGroundJetsAt( t, dimK = 1 ) {

	if ( t < 0 || t > D11_BLAST.impulse.duration + 1e-6 ) return [];
	const u = clamp( t / D11_BLAST.impulse.duration, 0, 1 );
	const env = ( 1 - 0.50 * u ) * clamp( dimK, 0.25, 1 );
	const speedX = +( 4.8 * ( 0.78 + 0.22 * ( 1 - u ) ) ).toFixed( 4 );
	const base = ( sgn ) => ( {
		at: [ +( sgn * ( 0.20 + 0.18 * u ) ).toFixed( 4 ), 0.30 ],
		radius: 0.36,
		velocity: [ +( sgn * speedX ).toFixed( 4 ), - 0.22 ],
		expand: +( 0.36 * env ).toFixed( 4 ),
		fuel: +( 0.19 * env ).toFixed( 4 ),
		heat: +( 0.22 * env ).toFixed( 4 ),
		soot: 0.14
	} );
	return [ base( - 1 ), base( 1 ) ];

}

/** 0.12–0.65 s 爆燃中央偏上紧凑浮升热核源（维系亮黄橙沸腾内核、守住近景高亮 ≤ 6% 并推升 2.20 s 完整蘑菇烟柱）。 */
export function blastCoreSourceAt( t, dimK = 1 ) {

	if ( t < 0.10 || t > 0.66 ) return null;
	const fadeIn = clamp( ( t - 0.10 ) / 0.08, 0, 1 );
	const fadeOut = 1 - clamp( ( t - 0.42 ) / 0.24, 0, 1 );
	const w = fadeIn * fadeOut * clamp( dimK, 0.25, 1 );
	if ( w <= 1e-4 ) return null;
	const lift = clamp( ( t - 0.10 ) / 0.56, 0, 1 );
	return {
		at: [ 0, +( 0.80 + 0.28 * lift ).toFixed( 4 ) ],
		r: [ 0.19, 0.18 ],
		fuel: +( 0.88 * w ).toFixed( 4 ),
		heat: +( 0.78 * w ).toFixed( 4 ),
		soot: +( 0.34 * w ).toFixed( 4 ),
		velocity: [ 0, +( 1.80 + 0.70 * lift ).toFixed( 4 ) ],
		noise: 0.68,
		expand: +( 0.07 * w ).toFixed( 4 )
	};

}

/**
 * ?d11=compare 双车道与对照机位几何：
 * D11 走后上车道（z = -2.7 m）、D1 走前下车道（z = +2.7 m），两者沿 +X 同距同步命中，
 * 搭配 38° 等距俯视对照机位，使 960×540 画面内飞行、命中、爆燃与蘑菇柱全程上下零重叠且投影尺度接近。
 */
export function compareLaneConfig( from, to ) {

	const fx = from.x ?? from[ 0 ], fy = from.y ?? from[ 1 ], fz = from.z ?? from[ 2 ];
	const tx = to.x ?? to[ 0 ], ty = to.y ?? to[ 1 ], tz = to.z ?? to[ 2 ];
	const dz = tz - fz;
	const halfSep = D11_BEATS.compareOffsetZ;
	return {
		d11From: [ fx, fy, - halfSep ],
		d11To: [ tx, ty, - halfSep + dz ],
		d1From: [ fx, fy, halfSep ],
		d1To: [ tx, ty, halfSep + dz ],
		camPos: [ 0, 10.8, 14.0 ],
		camTarget: [ 0, 0.85, 0 ]
	};

}

/** 命中光源交接强度：放行时至少继承头光强度（不掉暗），正午按 noonScale 收敛。 */
export function handoffLightIntensity( headLight, blastPeak = D11_LIGHT.blastPeak, flashGrant = 1, noon = 0 ) {

	const amb = 1 - clamp( noon, 0, 1 ) * ( 1 - D11_LIGHT.noonScale );
	const grantedPeak = blastPeak * amb * clamp( flashGrant, 0, 1 );
	if ( flashGrant <= 0 ) return blastPeak * amb * D11_DIM.light;
	return Math.max( headLight || 0, grantedPeak );

}

/** 一发火球的两段闪光区间（相对施放时刻 t0）：蓄力亮起 + 命中爆燃。 */
export function fireballFlashSpans( t0 = 0, hitOffset = 1.125 ) {

	return [
		[ t0 + 0.45, t0 + D11_BEATS.chargeTime + 0.05 ],
		[ t0 + hitOffset - 0.08, t0 + hitOffset + 0.55 ]
	];

}

function spansCrowded( mine, others, cap, sep ) {

	const all = mine.map( ( s ) => [ s, true ] ).concat( others.map( ( s ) => [ s, false ] ) );
	const k = cap + 1, pick = [];
	const walk = ( from ) => {

		if ( pick.length === k ) {

			if ( ! pick.some( ( x ) => x[ 1 ] ) ) return false;
			let a = - Infinity, b = Infinity;
			for ( const [ s ] of pick ) {

				if ( s[ 0 ] > a ) a = s[ 0 ];
				if ( s[ 1 ] < b ) b = s[ 1 ];

			}

			return a - b <= sep + 1e-9;

		}

		for ( let i = from; i < all.length; i ++ ) {

			pick.push( all[ i ] );
			const hit = walk( i + 1 );
			pick.pop();
			if ( hit ) return true;

		}

		return false;

	};

	return walk( 0 );

}

/** D11 闪光闸（照 D6 MeteorFlashGate：任意 1.1 s 窗最多 2 段，按 director 共享，时间倒退清空）。 */
export class FireballFlashGate {

	constructor( { separation = D11_FLASH_SEPARATION, cap = D11_FLASH_CAP } = {} ) {

		this.separation = separation;
		this.cap = cap;
		this.granted = [];

	}

	_rewind( t ) {

		const last = this.granted[ this.granted.length - 1 ];
		if ( last && t < last.t - 1e-6 ) this.granted.length = 0;

	}

	admits( t, hitOffset = 1.125 ) {

		this._rewind( t );
		const others = [];
		for ( const g of this.granted ) others.push( ...g.spans );
		return ! spansCrowded( fireballFlashSpans( t, hitOffset ), others, this.cap, this.separation );

	}

	grant( t, hitOffset = 1.125 ) {

		this._rewind( t );
		this.granted.push( { t, spans: fireballFlashSpans( t, hitOffset ) } );
		while ( this.granted.length && Math.max( ...this.granted[ 0 ].spans.map( ( s ) => s[ 1 ] ) ) < t - this.separation - 1e-9 ) {

			this.granted.shift();

		}

	}

	reset() {

		this.granted.length = 0;

	}

}

const FLASH_GATES = new WeakMap();

export function fireballFlashGate( owner ) {

	if ( ! owner ) return new FireballFlashGate();
	let g = FLASH_GATES.get( owner );
	if ( ! g ) FLASH_GATES.set( owner, g = new FireballFlashGate() );
	return g;

}

/**
 * 尾端世界系接力烟团确定性限流（§4.8 第 4 条）：
 * 仅由 slab.plume.exits() 驱动，不消耗任何随机数；按档位上限（8/5/3 颗/秒）放行，
 * 出生即在带内沿以 α = 0 起步、在过带时间 clamp(bandM / speed, 0.1, 0.4) 内淡入。
 */
export class FireballRelayThrottle {

	constructor( tier = 'high' ) {

		this.setTier( tier );
		this.reset();

	}

	setTier( tier ) {

		this.tier = tier;
		this.maxPerSec = ( D11_HEAD.tiers[ tier ] || D11_HEAD.tiers.high ).relayRate;
		this.minGapS = 1 / Math.max( this.maxPerSec, 1 );

	}

	reset() {

		this.clock = 0;
		this.lastEmit = - 99;
		this.sootAcc = 0;
		this.emitted = 0;

	}

	stepTime( dt ) {

		this.clock += Math.max( 0, dt );

	}

	consume( ev, bandM = 0.48, outward = [ - 1, 0, 0 ], relOutSpeed = 4.0 ) {

		if ( ! ev ) return null;
		const soot = Math.max( 0.08, Number( ev.soot ) || 0.25 );
		this.sootAcc += soot;
		if ( this.clock - this.lastEmit < this.minGapS - 1e-6 ) return null;
		if ( this.sootAcc < 0.01 ) return null;
		const useSoot = Math.min( this.sootAcc, 1.20 );
		this.sootAcc = 0;
		this.lastEmit = this.clock;
		this.emitted ++;

		const effSpeed = Math.max( Math.abs( relOutSpeed ) || 0, 3.8 );
		const fadeInS = clamp( bandM / effSpeed, 0.10, 0.15 );
		const life = this.tier === 'low' ? 0.56 : 0.68;
		// 紧凑尺寸 + 轻度尺寸起伏：每出口 1 团、按 16/11/6 颗/s 均匀首尾相接，兼顾连续轻烟带与 overdraw 4/3/2
		const jitter = 0.92 + 0.16 * ( ( this.emitted % 3 ) * 0.5 );
		const size = clamp( ( 1.42 + Math.min( useSoot, 1.0 ) * 0.22 ) * jitter, 1.30, 1.72 );
		const density = clamp( 0.74 + useSoot * 0.20, 0.66, 0.94 );
		// 烟团保留部分尾流夹带初速，随后被空气阻力迅速减速留在世界空间形成连续烟带
		const vx = ( ev.velocity ? ev.velocity[ 0 ] : 0 ) * 0.42;
		const vy = Math.max( 0.12, ( ev.velocity ? ev.velocity[ 1 ] : 0 ) * 0.14 + 0.14 );
		const vz = ( ev.velocity ? ev.velocity[ 2 ] : 0 ) * 0.42;
		return {
			pos: [ ev.world[ 0 ], ev.world[ 1 ], ev.world[ 2 ] ],
			vel: [ vx, vy, vz ],
			outward: [ outward[ 0 ], outward[ 1 ], outward[ 2 ] ],
			bandM: +bandM.toFixed( 4 ),
			density: +density.toFixed( 4 ),
			size: +size.toFixed( 4 ),
			life,
			fadeInS: +fadeInS.toFixed( 4 )
		};

	}

}

/** 解析 URL ?layers=（为空返回 null = 全部显示）。 */
export function parseD11Layers( str ) {

	if ( ! str || typeof str !== 'string' ) return null;
	const list = str.split( ',' ).map( ( s ) => s.trim() ).filter( Boolean );
	return list.length ? list : null;

}

/** 层可见性判定（纯显示开关，严禁影响模拟/发射/随机流）。 */
export function d11LayerVisible( layerSet, name ) {

	if ( ! layerSet ) return true;
	return layerSet.has( name );

}

export function clampD11Gap( raw ) {

	const v = Number( raw );
	if ( ! Number.isFinite( v ) || v <= 0 ) return 0;
	return clamp( v, 0.2, 6.0 );

}
