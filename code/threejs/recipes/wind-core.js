// wind-core.js —— D13 风刃 + 尘卷的确定性纯函数与公共档位（ART-D13 · FLUID-DESIGN §14.5）。

export const D13_CYCLE = 7.0;
export const D13_BEATS = Object.freeze( {
	bladeRelease: 0.25, bladeHit: 0.85, wakeEnd: 2.6,
	devilStart: 3.0, devilFull: 3.8, devilBreak: 5.8, devilEnd: 6.6, scarEnd: 7.0, rollHz: 0.6
} );
export const WIND_COLORS = Object.freeze( [ '#f4fff8', '#7dffc4', '#14a07a' ] );
export const D13_LAYER_NAMES = Object.freeze( [ 'wake', 'blade', 'speed', 'distortion', 'devil', 'spiral', 'debris', 'skirt', 'scar', 'hit' ] );
export const D13_FLUID_LAYERS = Object.freeze( [ 'wake', 'devil' ] );
export const D13_TIERS = Object.freeze( {
	high: Object.freeze( { wakeGrid: [ 96, 24 ], wakeK: 1, wakeJacobi: 6, devilCellsPerM: 32, devilK: 2, devilJacobi: 12, hz: 60, leaves: 40, speedLines: 10, bands: 3, distortion: true, overdraw: 4, spiralOmega: 5.2 } ),
	med: Object.freeze( { wakeGrid: [ 64, 16 ], wakeK: 1, wakeJacobi: 4, devilCellsPerM: 24, devilK: 2, devilJacobi: 8, hz: 60, leaves: 24, speedLines: 8, bands: 3, distortion: true, overdraw: 3, spiralOmega: 5.2 } ),
	low: Object.freeze( { wakeGrid: [ 48, 12 ], wakeK: 1, wakeJacobi: 3, devilCellsPerM: 16, devilK: 2, devilJacobi: 4, hz: 30, leaves: 12, speedLines: 6, bands: 2, distortion: false, overdraw: 2, spiralOmega: 5.2 } )
} );

export const clamp = ( x, a = 0, b = 1 ) => Math.min( b, Math.max( a, x ) );
export const smoothstep = ( a, b, x ) => { const u = clamp( ( x - a ) / ( b - a || 1e-9 ) ); return u * u * ( 3 - 2 * u ); };

export function bladeState( t, { speed = 14, release = D13_BEATS.bladeRelease, hit = D13_BEATS.bladeHit } = {} ) {

	const distanceAt = ( time ) => Math.max( 0, speed * ( time - release ) );
	const hitDistance = distanceAt( hit );
	let phase = 'windup';
	if ( t >= release && t < hit ) phase = 'flight';
	else if ( t >= hit && t < hit + 1 / 60 ) phase = 'hit';
	else if ( t >= hit && t < D13_BEATS.wakeEnd ) phase = 'wake';
	else if ( t >= D13_BEATS.wakeEnd ) phase = 'done';
	return { phase, distance: Math.min( hitDistance, distanceAt( t ) ), height: 0.5, speed, visible: t < D13_BEATS.wakeEnd, hitDistance };

}

export function crescentPath( segments = 32, width = 1.6, radius = 0.8 ) {

	const pts = [];
	for ( let i = 0; i <= segments; i ++ ) {

		const u = i / segments, a = ( u - 0.5 ) * Math.PI * 0.92;
		const w = width * Math.pow( Math.max( 0, Math.sin( Math.PI * u ) ), 0.72 );
		const x = radius * ( Math.cos( a ) - 1 );
		const y = radius * Math.sin( a );
		pts.push( { u, width: w, leading: [ x, y + w * 0.5 ], trailing: [ x - w * 0.58, y - w * 0.5 ] } );

	}
	return pts;

}

export function dustLiftCpu( ctx ) {

	const s = ctx.state;
	const v = ctx.velocity || [ 0, 0 ];
	const speed = Math.hypot( v[ 0 ], v[ 1 ] );
	const gain = ctx.params && ctx.params.length ? Number( ctx.params[ 0 ] ) : 1;
	const lift = Math.max( 0, speed - 1.5 ) * 0.11 * Math.max( 0, ctx.dt || 0 ) * gain;
	return [ s[ 0 ] + lift, s[ 1 ], s[ 2 ], s[ 3 ] ];

}

export function collapseCurve( t ) {

	return 1 - smoothstep( D13_BEATS.devilBreak, D13_BEATS.devilEnd, t );

}

export function funnelProfile( y, t ) {

	const gain = smoothstep( D13_BEATS.devilStart, D13_BEATS.devilFull, t ) * collapseCurve( t );
	const h = clamp( y / 3.8, 0, 1 );
	const neckRadius = 0.28, topRadius = 1.02;
	const radius = neckRadius + ( topRadius - neckRadius ) * Math.pow( h, 0.62 );
	const end = clamp( ( t - D13_BEATS.devilBreak ) / ( D13_BEATS.devilEnd - D13_BEATS.devilBreak ) );
	const sway = Math.abs( Math.sin( end * Math.PI * 3.2 ) ) * end * 0.24;
	return {
		gain, radius, width: 2 * radius * gain, neckWidth: 2 * neckRadius * gain, topWidth: 2 * topRadius * gain,
		skirtWidth: 2.8 * gain, centerX: Math.sin( end * Math.PI * 3.2 ) * end * 0.24,
		sway, broken: t >= D13_BEATS.devilBreak, density: gain * ( 1 - 0.42 * h )
	};

}

export function spiralTheta( x, radius ) {

	return Math.asin( clamp( x / Math.max( 1e-6, Math.abs( radius ) ), - 1, 1 ) );

}

export function spiralPhase( x, y, radius, t, { arms = 3, rise = 2.25, omega = 5.2 } = {} ) {

	return arms * spiralTheta( x, radius ) - rise * y + omega * t;

}

export function cylindricalSpiral( x, y, radius, t, opts = {} ) {

	const theta = spiralTheta( x, radius ), phase = spiralPhase( x, y, radius, t, opts );
	return { theta, phase, band: Math.cos( phase ), near: 0.5 + 0.5 * Math.cos( theta ) };

}

export function sameSignRatio( values ) {

	let same = 0, total = 0;
	for ( const v of values ) if ( Math.abs( v ) > 1e-9 ) { total ++; if ( v > 0 ) same ++; }
	return total ? Math.max( same, total - same ) / total : 0;

}

export function rankineVelocity( x, z, { core = 0.35, circulation = 3.2 } = {} ) {

	const r = Math.hypot( x, z );
	if ( r < 1e-9 ) return { velocity: [ 0, 0 ], speed: 0, angular: circulation / ( 2 * Math.PI * core * core ) };
	const angular = r <= core ? circulation / ( 2 * Math.PI * core * core ) : circulation / ( 2 * Math.PI * r * r );
	const speed = angular * r;
	return { velocity: [ - z * angular, x * angular ], speed, angular };

}

export function injectionPhase( t, hz = D13_BEATS.rollHz ) {

	const a = 2 * Math.PI * hz * t;
	return { phase: a, side: Math.cos( a ), left: Math.max( 0, Math.cos( a ) ), right: Math.max( 0, - Math.cos( a ) ) };

}

export function devilSources( t ) {

	if ( t < D13_BEATS.devilStart || t >= D13_BEATS.devilEnd ) return [];
	const p = funnelProfile( 0, t ), roll = injectionPhase( t );
	if ( p.gain <= 0 ) return [];
	const side = 0.10 + 0.08 * roll.side;
	return [
		{ shape: 'ellipse', at: [ - side, 0.18 ], r: [ 0.30, 0.16 ], heat: 1.75 * p.gain, fuel: 0, soot: 0, velocity: [ 0.22, 4.4 ], noise: 0.30, expand: - 0.9 },
		{ shape: 'ellipse', at: [ side, 0.24 ], r: [ 0.28, 0.16 ], heat: 1.65 * p.gain, fuel: 0, soot: 0, velocity: [ - 0.22, 4.6 ], noise: 0.35, expand: - 0.8 },
		{ shape: 'ellipse', at: [ 0.16 * roll.side, 1.20 ], r: [ 0.30, 0.24 ], heat: 1.10 * p.gain, fuel: 0, soot: 0, velocity: [ - 0.32 * roll.side, 3.8 ], noise: 0.42, expand: 0.15 },
		{ shape: 'ellipse', at: [ - 0.20 * roll.side, 2.25 ], r: [ 0.38, 0.28 ], heat: 0.95 * p.gain, fuel: 0, soot: 0, velocity: [ 0.36 * roll.side, 3.35 ], noise: 0.45, expand: 0.45 },
		{ shape: 'ellipse', at: [ 0.04 * roll.side, 3.20 ], r: [ 0.62, 0.30 ], heat: 0.85 * p.gain, fuel: 0, soot: 0, velocity: [ 0.08 * roll.side, 2.5 ], noise: 0.5, expand: 1.35 }
	];

}

export function devilDebrisEnvelope( t ) {

	const fall = smoothstep( D13_BEATS.devilBreak, D13_BEATS.devilEnd, t );
	const alpha = 1 - smoothstep( D13_BEATS.devilBreak, D13_BEATS.devilEnd, t );
	return { fall, alpha, active: t >= D13_BEATS.devilStart && t < 6.95 - 1e-6 };

}

export function leafFieldVelocity( sim, x, z ) {

	return sim.sampleVelocity( x, z );

}

export function integrateFieldLeaf( leaf, dt, sim ) {

	const v = leafFieldVelocity( sim, leaf.x, leaf.z );
	const vx = v[ 0 ], vz = v[ 1 ], vy = leaf.vy - 9.8 * dt;
	const out = { ...leaf, vx, vy, vz, x: leaf.x + vx * dt, y: Math.max( 0, leaf.y + vy * dt ), z: leaf.z + vz * dt };
	const check = leafFieldVelocity( sim, leaf.x, leaf.z );
	out.fieldError = Math.hypot( check[ 0 ] - vx, check[ 1 ] - vz );
	return out;

}

export function wakeAlpha( t ) {

	return smoothstep( D13_BEATS.bladeRelease, 0.36, t ) * ( 1 - smoothstep( 1.8, D13_BEATS.wakeEnd, t ) );

}

export function scarAlpha( t ) {

	if ( t < D13_BEATS.bladeHit || t >= D13_BEATS.scarEnd ) return 0;
	return smoothstep( D13_BEATS.bladeHit, 1.0, t ) * Math.pow( 1 - smoothstep( 3.0, D13_BEATS.scarEnd, t ), 1.35 );

}

export function limitDistortionPx( amplitudePx, viewportHeight = 720, scale = 1 ) {

	const cap = 30 * Math.max( 0, viewportHeight ) / 720 * Math.abs( scale );
	return clamp( amplitudePx, - cap, cap );

}

export function quantizeBand( value, bands = 3 ) {

	return clamp( Math.floor( clamp( value ) * bands + 0.5 ) / bands );

}

export function parseD13Layers( raw, handoff = null ) {

	void handoff;
	if ( raw === null || raw === undefined || raw === '' ) return null;
	const list = String( raw ).split( ',' ).map( ( s ) => s.trim() ).filter( ( s ) => D13_LAYER_NAMES.includes( s ) );
	return [ ...new Set( list ) ];

}

export function layerVisible( set, name ) {

	return ! set || set.has( name );

}

export function clampGap( raw ) {

	if ( raw === null || raw === undefined || raw === '' ) return 0;
	const n = Number( raw );
	return Number.isFinite( n ) ? clamp( n, 0, 12 ) : 0;

}

export function spiralScreenShift( t0, t1, tier = 'high' ) {

	const omega = D13_TIERS[ tier ].spiralOmega;
	return omega * ( t1 - t0 );

}
