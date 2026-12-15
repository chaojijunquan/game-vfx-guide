// F06-wind-wake.js —— D13 风刃、CPU 贴地尾流与叶片耦合（ART-D13 · FLUID-DESIGN §14.5）。
import {
	Mesh, InstancedMesh, PlaneGeometry, BufferGeometry, BufferAttribute, MeshBasicNodeMaterial,
	NormalBlending, DoubleSide, FrontSide, Vector3, Object3D
} from 'three/webgpu';
import { uv, vec2, vec3, vec4, float, uniform, mix, smoothstep, sin, max, color } from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { RENDER_ORDER } from '../shade-core.js';
import { hashSeed } from '../rng.js';
import { createFluidSim } from '../fluid/fluid-sim.js';
import { FluidSlab } from '../fluid/fluid-billboard.js';
import { fluidDustMaterial, fluidDebugMaterial } from '../fluid/fluid-material.js';
import { markDistortionMaterial } from '../distortion.js';
import {
	D13_TIERS, D13_BEATS, WIND_COLORS, bladeState, crescentPath, dustLiftCpu, wakeAlpha, scarAlpha, layerVisible, smoothstep as smoothstepCpu
} from './wind-core.js';

export function dustLiftTsl( ctx ) {

	const s = ctx.state, v = ctx.velocity;
	const lift = max( v.length().sub( 1.5 ), 0 ).mul( 0.11 ).mul( max( ctx.dt, 0 ) ).mul( ctx.params( 0 ) );
	return vec4( s.x.add( lift ), s.y, s.z, s.w );

}

export const dustLiftReaction = Object.freeze( { tsl: dustLiftTsl, cpu: dustLiftCpu } );

export function createCrescentGeometry( segments = 32 ) {

	const path = crescentPath( segments, 1.6 ), pos = [], tex = [];
	for ( let i = 0; i < segments; i ++ ) {

		const a = path[ i ], b = path[ i + 1 ];
		const verts = [ [ a.trailing, a.leading, a.u, 0 ], [ a.leading, a.trailing, a.u, 1 ], [ b.leading, b.trailing, b.u, 1 ], [ a.trailing, a.leading, a.u, 0 ], [ b.leading, b.trailing, b.u, 1 ], [ b.trailing, b.leading, b.u, 0 ] ];
		for ( const [ p, other, u, v ] of verts ) {
			const cx = ( p[ 0 ] + other[ 0 ] ) * 0.5, cy = ( p[ 1 ] + other[ 1 ] ) * 0.5;
			pos.push( cx + ( p[ 0 ] - cx ) * 0.35, cy + ( p[ 1 ] - cy ) * 0.35, 0 ); tex.push( u, v );
		}

	}
	const g = new BufferGeometry();
	g.setAttribute( 'position', new BufferAttribute( new Float32Array( pos ), 3 ) );
	g.setAttribute( 'uv', new BufferAttribute( new Float32Array( tex ), 2 ) );
	return g;

}

function createStreakGeometry( segments = 10 ) {

	const pos = [], tex = [];
	for ( let i = 0; i < segments; i ++ ) {
		const point = ( j, side ) => {
			const u = j / segments, w = 0.022 * Math.pow( Math.sin( Math.PI * u ), 0.7 );
			return [ u - 0.5, 0.06 * Math.sin( Math.PI * u ) + side * w, u, side * 0.5 + 0.5 ];
		};
		const p0 = point( i, - 1 ), p1 = point( i, 1 ), p2 = point( i + 1, 1 ), p3 = point( i + 1, - 1 );
		for ( const p of [ p0, p2, p1, p0, p3, p2 ] ) { pos.push( p[ 0 ], p[ 1 ], 0 ); tex.push( p[ 2 ], p[ 3 ] ); }
	}
	const g = new BufferGeometry();
	g.setAttribute( 'position', new BufferAttribute( new Float32Array( pos ), 3 ) );
	g.setAttribute( 'uv', new BufferAttribute( new Float32Array( tex ), 2 ) );
	return g;

}

function createDynamicBladeGeometry( maxVerts = 1024 ) {

	const g = new BufferGeometry();
	const p = new BufferAttribute( new Float32Array( maxVerts * 3 ), 3 ), t = new BufferAttribute( new Float32Array( maxVerts * 2 ), 2 );
	p.setUsage( 35048 ); t.setUsage( 35048 );
	g.setAttribute( 'position', p ); g.setAttribute( 'uv', t ); g.setDrawRange( 0, 6 );
	return g;

}

function bladeMaterial( alpha ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd13-cel-wind-blade';
	m.transparent = true; m.depthWrite = false; m.blending = NormalBlending; m.side = FrontSide; m.fog = false;
	const q = uv(), body = smoothstep( 0.24, 0.26, q.y ), edge = smoothstep( 0.80, 0.82, q.y );
	const rgb = mix( color( WIND_COLORS[ 2 ] ), color( WIND_COLORS[ 1 ] ), body );
	m.colorNode = mix( rgb, color( WIND_COLORS[ 0 ] ), edge ).mul( 1.05 );
	m.opacityNode = alpha.mul( smoothstep( 0, 0.04, q.x ) ).mul( smoothstep( 0, 0.04, float( 1 ).sub( q.x ) ) ).mul( 0.94 );
	return m;

}

function flatMaterial( rgb, alpha = 1 ) {

	const m = new MeshBasicNodeMaterial();
	m.colorNode = vec3( ...rgb ); m.opacityNode = uniform( alpha );
	m.transparent = true; m.depthWrite = false; m.blending = NormalBlending; m.side = DoubleSide;
	return m;

}

function wakeMaterial( sim, tier, u ) {

	const m = fluidDustMaterial( sim, { bands: D13_TIERS[ tier ].bands, edge: 'hard', outline: true, lowpass: 1.5,
		color: [ 0.24, 0.48, 0.36 ], dark: [ 0.035, 0.10, 0.075 ], kappa: 2.2 } );
	m.side = FrontSide;
	const baseC = m.colorNode, baseA = m.opacityNode, q = uv();
	const wave = sin( q.x.mul( 55 ).add( sin( q.x.mul( 17 ) ).mul( 2.2 ) ) );
	const line = smoothstep( 0.94, 0.985, wave ).mul( smoothstep( 0.30, 0.08, q.y.sub( 0.5 ).abs() ) );
	m.colorNode = mix( baseC, vec3( 0.025, 0.10, 0.075 ), line.mul( u.scar ) );
	m.opacityNode = max( baseA.mul( u.wakeFade ), line.mul( u.scar ).mul( 0.42 ) );
	return m;

}

export class WindWakeInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pos = new Vector3(); this.origin = new Vector3(); this.layerSet = null; this.debugView = false;
		this.t = 0; this._simAllowed = true; this.cpuMs = 0; this.leafError = 0; this.wakeLag = 0; this.bladeX = 0;
		this.castIndex = 0; this._castK = - 1; this._granted = false; this._flashGrant = 0; this._lastGrantT = - 100; this._hitSent = false; this.flashClock = null;
		this.uniforms = { alpha: uniform( 0 ), scar: uniform( 0 ), distort: uniform( 0 ), hit: uniform( 0 ), wakeFade: uniform( 1 ) };
		const tierSpec = Object.fromEntries( Object.entries( D13_TIERS ).map( ( [ tier, s ] ) => [ tier, {
			grid: [ ...s.wakeGrid ], k: s.wakeK, jacobi: s.wakeJacobi, hz: s.hz
		} ] ) );
		this.sim = createFluidSim( director.renderer, {
			size: [ 10, 2.6 ], anchor: 'center', mode: 'ground', backend: 'cpu', channels: 'dust', reaction: dustLiftReaction,
			boundary: { left: 'open', right: 'open', top: 'open', bottom: 'open' },
			decay: { cool: 0.72, radiate: 0, soot: 0.72, fuel: 0.7, velocity: 0.18 }, forces: { buoyancy: 0, sootWeight: 0, vorticity: 0.42 },
			exit: { band: 0.12, rate: 'auto', noise: 0.75 }, tiers: { high: true, med: true, low: true }, regrant: 'restart',
			tier: director.tier, director, ...tierSpec
		} );
		this.slab = new FluidSlab( this.sim, { mode: 'ground', anchor: 'center', renderer: director.renderer, cap: false } );
		this.mats = {};
		for ( const tier of [ 'high', 'med', 'low' ] ) this.mats[ tier ] = wakeMaterial( this.sim, tier, this.uniforms );
		this.debugMat = fluidDebugMaterial( this.sim );
		this.slab.setMaterials( { smoke: this.mats[ director.tier ] } );
		this.wakeMesh = this.addMesh( this.slab.smokeMesh, 0 ); this.wakeMesh.name = 'd13-cpu-wake';
		this.bladeMat = bladeMaterial( this.uniforms.alpha );
		this.bladeSource = new Mesh( createCrescentGeometry(), this.bladeMat );
		this.bladeMesh = this.addMesh( new Mesh( createDynamicBladeGeometry(), this.bladeMat ), 0.35 );
		this.bladeMesh.name = 'd13-wind-crescent-and-speed'; this.bladeMesh.renderOrder = RENDER_ORDER.body;
		this.hitMat = flatMaterial( [ 0.957, 1.0, 0.973 ], 0 ); this.hitMat.opacityNode = this.uniforms.hit;
		this.hitMesh = this.addMesh( new Mesh( new PlaneGeometry( 0.065, 1.25 ), this.hitMat ), 0.3 );
		this.hitMesh.name = 'd13-gated-target-cut'; this.hitMesh.renderOrder = RENDER_ORDER.core;
		this.distortMat = markDistortionMaterial( new MeshBasicNodeMaterial(), vec2( uv().y.sub( 0.5 ), uv().x.sub( 0.5 ) ).mul( this.uniforms.distort ) );
		this.distortMat.side = FrontSide;
		this.distortMesh = new Mesh( this.bladeSource.geometry.clone(), this.distortMat ); this.distortMesh.name = 'd13-independent-refraction-edge';
		this.addDistortion( this.distortMesh );
		this.speedMat = flatMaterial( [ 0.49, 1.0, 0.768 ], 0.58 );
		this.speedMesh = new InstancedMesh( createStreakGeometry(), this.speedMat, D13_TIERS.high.speedLines );
		this.speedMesh.count = 0; this.speedMesh.visible = true;
		this.leafMat = flatMaterial( [ 0.08, 0.24, 0.12 ], 0.92 );
		this.leafMesh = this.addInstanced( new PlaneGeometry( 0.10, 0.05 ), this.leafMat, D13_TIERS.high.leaves, 0 );
		this.leafMesh.name = 'd13-cpu-field-leaves';
		this._dummy = new Object3D(); this._packV = new Vector3();
		this._leaves = Array.from( { length: D13_TIERS.high.leaves }, () => ( { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0 } ) );

	}

	setLayerSet( set ) { this.layerSet = set || null; this._applyVisibility(); }

	setDebugView( on ) {
		const next = !! on;
		if ( next === this.debugView ) return;
		this.debugView = next;
		this.slab.swapMaterial( this.wakeMesh, next ? this.debugMat : this.mats[ this.director.tier ] );
		this._applyVisibility();
	}

	onWarm() { this.sim.warm(); }

	start( params = {} ) {

		if ( params.position ) this.pos.copy( params.position );
		this.origin.copy( params.origin || this.pos );
		this.bornAt = params.bornAt ?? 0; this.castIndex = params.castIndex ?? 0; this._castK = this.castIndex; this.flashClock = params.flashClock || null;
		this._granted = false; this._flashGrant = 0; this._lastGrantT = - 100; this._hitSent = false;
		this.uniforms.hit.value = 0; this.uniforms.alpha.value = 0; this.uniforms.scar.value = 0;
		this.uniforms.distort.value = 0; this.uniforms.wakeFade.value = 1;
		this.speedMesh.count = 0; this.leafMesh.count = 0; this.layerSet = params.layerSet || null;
		this.t = 0; this.cpuMs = 0; this.leafError = 0; this.wakeLag = 0;
		const acq = this.sim.acquire();
		this.sim.reset( hashSeed( this.director.seed, this.def.id ) );
		this._simAllowed = !! ( acq && acq.ok && this.sim.active() );
		this.slab.place( this.pos, this.director.camera );
		for ( let i = 0; i < this._leaves.length; i ++ ) {
			const r = this.rng.next, p = this._leaves[ i ];
			p.x = this.pos.x - 4.4 + r() * 8.4; p.z = this.pos.z + ( r() - 0.5 ) * 2.0; p.y = 0.03 + r() * 0.12;
			p.vx = p.vy = p.vz = 0; p.spin = r() * Math.PI * 2;
		}
		if ( params.debugView !== undefined ) this.setDebugView( params.debugView );
		this._applyVisibility();

	}

	onTier( tier ) {
		const res = this.sim.setTier( tier );
		this._simAllowed = !! ( res && res.ok );
		this.slab.swapMaterial( this.wakeMesh, this.debugView ? this.debugMat : this.mats[ tier ] );
		this._applyVisibility();
		return res;
	}

	_updateBladeGeometry( lineCount ) {

		this.bladeSource.updateMatrix();
		const g = this.bladeMesh.geometry, pos = g.getAttribute( 'position' ), tex = g.getAttribute( 'uv' );
		let v = 0;
		const append = ( geometry, matrix ) => {
			const p = geometry.getAttribute( 'position' ), t = geometry.getAttribute( 'uv' );
			for ( let i = 0; i < p.count && v < 1024; i ++, v ++ ) {
				this._packV.set( p.getX( i ), p.getY( i ), p.getZ( i ) ).applyMatrix4( matrix );
				pos.setXYZ( v, this._packV.x, this._packV.y, this._packV.z ); tex.setXY( v, t.getX( i ), t.getY( i ) );
			}
		};
		append( this.bladeSource.geometry, this.bladeSource.matrix );
		for ( let i = 0; i < lineCount; i ++ ) { this.speedMesh.getMatrixAt( i, this._dummy.matrix ); append( this.speedMesh.geometry, this._dummy.matrix ); }
		g.setDrawRange( 0, v ); pos.needsUpdate = true; tex.needsUpdate = true;

	}

	_dustCentroidX() {
		if ( ! this.sim.active() ) return this.bladeX;
		const f = this.sim.fluid, g = f.g;
		let sum = 0, weight = 0;
		for ( let j = 0; j < g.sy; j ++ ) for ( let i = 0; i < g.sx; i ++ ) {
			const w = Math.max( 0, f.stateCur[ ( j * g.sx + i ) * 4 ] - 0.03 );
			if ( w > 0 ) { sum += ( ( i + 0.5 ) * g.dx / g.k - 5 + this.pos.x ) * w; weight += w; }
		}
		return weight > 1e-5 ? sum / weight : this.bladeX - 1.2;
	}

	update( ldt ) {

		const dt = typeof ldt === 'number' ? ldt : ( ldt && ldt.h ) || ( 1 / 60 );
		this.t += dt;
		const t = this.t, state = bladeState( t ), alpha = wakeAlpha( t );
		this.bladeX = this.origin.x + state.distance;
		this.bladeSource.position.set( this.bladeX, this.pos.y + 0.5, this.origin.z );
		this.bladeSource.rotation.set( 0, - Math.PI / 2, - 0.12 * Math.sin( t * 8 ) );
		this.hitMesh.position.set( this.origin.x + state.hitDistance, this.pos.y + 0.85, this.origin.z + 0.08 );
		this.hitMesh.rotation.set( 0, 0, - 0.58 );
		if ( ! this._hitSent && t >= D13_BEATS.bladeHit - 1e-6 ) {
			this._hitSent = true;
			const now = this.director.time, clockOpen = ! this.flashClock || now + 1e-6 >= this.flashClock.nextT;
			this._flashGrant = ! this.director.reducedFlash && clockOpen ? this.director.requestFlash( 0.30 ) : 0;
			if ( this._flashGrant > 0 && this.flashClock ) this.flashClock.nextT = now + 1.01;
			this._granted = this._flashGrant > 0; this._lastGrantT = this.director.time;
			this.director.emitHit( this, { point: this.hitMesh.position, power: 0.35, role: 'wind', shake: 0.10, hitStop: this.director.reducedMotion ? 0.00625 : 0.025 } );
			this.sim.impulse( { at: [ this.hitMesh.position.x - this.pos.x, 0 ], radius: 0.62, heat: 1.4, velocity: [ 2.2, 1.0 ] } );
			for ( let i = 0; i < Math.min( 12, this._leaves.length ); i ++ ) this._leaves[ i ].vy = 2.0 + ( i % 4 ) * 0.45;
		}
		const hitAge = t - D13_BEATS.bladeHit, gateGain = this._hitSent ? 0.45 + 0.55 * this._flashGrant : 1;
		const releaseAlpha = 0.45 + 0.55 * smoothstepCpu( D13_BEATS.bladeRelease, 0.45, t );
		const safetyGain = this.director.reducedFlash ? 0.55 : 0.85;
		this.uniforms.hit.value = hitAge >= 0 && hitAge < 0.13 ? this._flashGrant * ( 1 - hitAge / 0.13 ) : 0;
		this.uniforms.alpha.value = ( state.phase === 'windup' ? Math.min( 1, t / 0.25 ) * 0.45 : t < 1.08 ? releaseAlpha : Math.max( 0, 1 - ( t - 1.08 ) / 0.35 ) ) * gateGain * safetyGain;
		this.uniforms.scar.value = scarAlpha( t );
		this.uniforms.distort.value = 0.012 * this.uniforms.alpha.value;
		this.uniforms.wakeFade.value = ( 1 - smoothstepCpu( 2.50, 2.60, t ) ) * ( this.director.reducedFlash ? 0.30 : 0.40 );
		this.distortMesh.position.copy( this.bladeSource.position ); this.distortMesh.rotation.copy( this.bladeSource.rotation );
		const src = state.phase === 'flight' || state.phase === 'hit' ? [ {
			shape: 'ellipse', at: [ this.bladeX - this.pos.x, 0 ], r: [ 0.46, 0.32 ], heat: 0.16 * alpha, fuel: 0, soot: 0,
			velocity: [ 5.0, 1.6 * Math.sin( t * 15 ) ], noise: 0.35, expand: 0.25
		} ] : [];
		this.sim.setSources( src ); this.sim.setReactionParams( [ alpha, 0, 0, 0 ] );
		this.sim.setColliders( src.length ? [ { kind: 'crescent', at: [ this.bladeX, this.pos.y + 0.02, this.origin.z ], R: 0.8, R2: 0.64, off: 0.2, thick: 0.08, velocity: [ 14, 0, 0 ] } ] : [] );
		this.slab.setPosition( this.pos ); this.slab.orient( this.director.camera, dt );
		const begin = performance.now();
		if ( this.sim.active() && t < 2.60 ) this.sim.step( dt );
		this.cpuMs = this.cpuMs * 0.9 + ( performance.now() - begin ) * 0.1;

		const lineCount = D13_TIERS[ this.director.tier ].speedLines;
		for ( let i = 0; i < lineCount; i ++ ) {
			const u = i / Math.max( 1, lineCount - 1 ), d = this._dummy;
			d.position.set( this.bladeX - 0.4 - u * 2.4, this.pos.y + 0.72 + ( i % 5 ) * 0.11, this.origin.z + Math.sin( i * 2.4 ) * 0.42 );
			d.rotation.set( 0, 0, ( i % 3 - 1 ) * 0.10 ); d.scale.set( 0.45 + ( 1 - u ) * 0.75, 0.8 + ( i % 3 ) * 0.15, 1 ); d.updateMatrix();
			this.speedMesh.setMatrixAt( i, d.matrix );
		}
		this.speedMesh.count = t >= 0.25 && t < 1.25 ? lineCount : 0; this.speedMesh.instanceMatrix.needsUpdate = true;
		this._updateBladeGeometry( this.speedMesh.count );

		const count = D13_TIERS[ this.director.tier ].leaves;
		this.leafError = 0;
		for ( let i = 0; i < count; i ++ ) {
			const p = this._leaves[ i ], v = this.sim.sampleVelocity( p.x - this.pos.x, this.pos.z - p.z );
			p.sampleX = p.x; p.sampleZ = p.z; p.sampleVX = v[ 0 ]; p.sampleVZ = - v[ 1 ];
			p.vx = v[ 0 ]; p.vz = - v[ 1 ]; p.vy -= 6.8 * dt;
			p.x += p.vx * dt; p.z += p.vz * dt; p.y = Math.max( 0.025, p.y + p.vy * dt );
			if ( p.y <= 0.025 ) p.vy = Math.abs( p.vy ) * 0.18;
			this.leafError = Math.max( this.leafError, Math.hypot( v[ 0 ] - p.sampleVX, - v[ 1 ] - p.sampleVZ ) );
			const d = this._dummy;
			d.position.set( p.x, this.pos.y + p.y, p.z ); d.rotation.set( p.spin + t * 3, t * 5 + i, t * 2 ); d.scale.setScalar( 0.7 + ( i % 4 ) * 0.16 ); d.updateMatrix();
			this.leafMesh.setMatrixAt( i, d.matrix );
		}
		this.leafMesh.count = t > 0.3 && t < 2.6 ? count : 0; this.leafMesh.instanceMatrix.needsUpdate = true;
		this.wakeLag = Math.max( 0, this.bladeX - this._dustCentroidX() );
		this._applyVisibility();
		return t < 7.0 - 1e-6;

	}

	_applyVisibility() {
		const active = this._simAllowed && this.sim.active();
		this.wakeMesh.visible = active && this.t < 7.0 && layerVisible( this.layerSet, 'wake' );
		this.bladeMesh.visible = this.bladeMesh.geometry.drawRange.count > 0 && this.t < 1.45 && layerVisible( this.layerSet, 'blade' );
		this.hitMesh.visible = this.uniforms.hit.value > 0 && layerVisible( this.layerSet, 'hit' );
		this.speedMesh.visible = this.speedMesh.count > 0 && layerVisible( this.layerSet, 'speed' );
		this.leafMesh.visible = this.leafMesh.count > 0 && layerVisible( this.layerSet, 'debris' );
		this.showDistortion( this.distortMesh, D13_TIERS[ this.director.tier ].distortion && this.t < 1.45 && layerVisible( this.layerSet, 'distortion' ) );
	}

	onHide() { this.sim.release(); }

	dispose() {
		this.slab.dispose(); this.sim.dispose(); this.debugMat.dispose();
		this.bladeSource.geometry.dispose(); this.speedMesh.geometry.dispose(); this.speedMat.dispose(); this.speedMesh.dispose();
		for ( const m of Object.values( this.mats ) ) m.dispose();
		super.dispose();
	}

}

export function windWakeDef( { id = 'wake', maxPool = 28 } = {} ) {
	return {
		id, priority: PRIORITY.projectile, maxPool, preload: 1, tierMask: ALL_TIERS, flashes: [ D13_BEATS.bladeHit ],
		layerList: [
			{ id: 'blade', role: 'body', start: 0, life: 1.45, blend: 'normal', hdr: 1.05, parts: 'bladeMesh' },
			{ id: 'targetCut', role: 'flash', start: 0.85, life: 0.13, blend: 'normal', hdr: 0.5, parts: 'hitMesh' },
			{ id: 'wakeDust', role: 'smoke', start: 0.25, life: 2.35, blend: 'normal', hdr: 0, parts: 'wakeMesh' },
			{ id: 'speed', role: 'sparks', start: 0.25, life: 1.0, blend: 'normal', hdr: 0.4, parts: 'speedMesh' },
			{ id: 'leaves', role: 'sparks', start: 0.3, life: 2.3, blend: 'normal', hdr: 0, parts: 'leafMesh' },
			{ id: 'scar', role: 'ground', start: 0.85, life: 6.15, blend: 'normal', hdr: 0, parts: 'wakeMesh' },
			{ id: 'edge', role: 'distortion', start: 0.25, life: 1.2, blend: 'none', hdr: 0, parts: 'distortMesh' }
		],
		factory: ( director, def ) => new WindWakeInstance( director, def )
	};
}
