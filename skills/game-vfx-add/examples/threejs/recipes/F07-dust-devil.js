// F07-dust-devil.js —— D13 GPU 尘卷、圆柱螺旋尘带、尘裙与 Rankine 碎屑（ART-D13）。
import {
	Mesh, PlaneGeometry, MeshBasicNodeMaterial,
	NormalBlending, DoubleSide, FrontSide, Vector3, Object3D
} from 'three/webgpu';
import { Fn, uv, vec3, vec4, float, uniform, mix, smoothstep, sin, cos, asin, atan, clamp, max, pow, floor } from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { RENDER_ORDER } from '../shade-core.js';
import { hashSeed } from '../rng.js';
import { createFluidSim } from '../fluid/fluid-sim.js';
import { FluidSlab } from '../fluid/fluid-billboard.js';
import { fluidDustMaterial, fluidDebugMaterial, sampleState, edgeFade } from '../fluid/fluid-material.js';
import { D13_TIERS, devilSources, devilDebrisEnvelope, funnelProfile, rankineVelocity, layerVisible } from './wind-core.js';

function devilMaterial( sim, u, bands, hard ) {

	const m = fluidDustMaterial( sim, { bands, edge: 'hard', outline: true, lowpass: 1.5, color: [ 0.36, 0.62, 0.48 ], dark: [ 0.035, 0.12, 0.10 ], kappa: 1.8 } );
	m.name = `d13-cel-dust-${bands}`;
	m.side = FrontSide;
	const baseA = m.opacityNode, n = sim.displayNodes();
	const rgba = Fn( () => {
		const q = uv(), x = q.x.sub( 0.5 ).mul( 2.4 ), h = clamp( q.y, 0, 1 ), y = h.mul( 3.8 );
		const radius = float( 0.28 ).add( float( 0.74 ).mul( pow( h, 0.62 ) ) ).mul( max( u.gain, 0.001 ) );
		const theta = asin( clamp( x.sub( u.sway ).div( max( radius, 0.001 ) ), - 1, 1 ) );
		const phase = theta.mul( 3 ).sub( y.mul( 2.25 ) ).add( u.time.mul( 5.2 ) );
		const cloud = sin( q.x.mul( 17 ).add( q.y.mul( 11 ) ).add( theta.mul( 2 ) ).add( u.time ) ).mul( sin( q.y.mul( 23 ).sub( theta.mul( 3 ) ).sub( u.time.mul( 0.7 ) ) ) );
		const spiral = cos( phase ), near = cos( theta ).mul( 0.5 ).add( 0.5 );
		const gate = float( 1 ).sub( smoothstep( radius.mul( 0.76 ), radius, x.sub( u.sway ).abs() ) );
		const density = max( sampleState( n, q ).x, 0 );
		const densityWeight = bands === 2 ? 0.25 : 0.15, spiralWeight = bands === 2 ? 0.38 : 0.65;
		const detail = bands === 2 ? float( 0.75 ).add( cloud.mul( 0.25 ) ) : float( 0.55 ).add( cloud.mul( 0.45 ) );
		const quant = floor( clamp( density.mul( densityWeight ).add( spiral.mul( detail ).mul( spiralWeight ) ).add( near.mul( 0.20 ) ), 0, 0.999 ).mul( bands ) ).div( max( bands - 1, 1 ) );
		const rgb = mix( vec3( 0.035, 0.12, 0.10 ), vec3( 0.22, 0.55, 0.43 ), smoothstep( 0.12, 0.16, quant ) ).toVar();
		rgb.assign( mix( rgb, vec3( 0.65, 0.95, 0.78 ), smoothstep( 0.58, 0.62, quant ) ) );
		const top = float( 1 ).sub( smoothstep( float( 0.80 ).add( cloud.mul( 0.12 ) ), 1, q.y ) );
		const bottom = smoothstep( 0, 0.045, q.y );
		const sheet = smoothstep( - 0.10, 0.80, spiral ).mul( near.mul( 0.55 ).add( 0.45 ) ).mul( detail );
		const densityAlpha = baseA.mul( gate ).mul( float( 0.72 ).add( sheet.mul( 0.28 ) ) );
		const hardAlpha = hard ? smoothstep( 0.10, 0.13, densityAlpha ).mul( 0.82 ) : densityAlpha;
		const a = hardAlpha.mul( top ).mul( bottom ).mul( edgeFade( q ) ).mul( u.opacity );
		return vec4( rgb, a );
	} )();
	m.colorNode = vec4( rgba.xyz, 1 ); m.opacityNode = rgba.w;
	return m;

}

function skirtMaterial( u ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd13-wide-dust-skirt'; m.transparent = true; m.depthWrite = false; m.blending = NormalBlending; m.side = FrontSide;
	const q = uv().mul( 2 ).sub( 1 ), r = q.length();
	const theta = atan( q.y, q.x );
	const curl = sin( theta.mul( 3 ).sub( r.mul( 14 ) ).add( u.time.mul( 2.1 ) ) );
	const rag = sin( theta.mul( 7 ).add( r.mul( 9 ) ) ).mul( 0.055 );
	const outer = float( 1 ).sub( smoothstep( 0.38, float( 0.98 ).add( rag ), r ) );
	const cloud = sin( theta.mul( 5 ).sub( r.mul( 9 ) ).add( u.time.mul( 1.7 ) ) ).mul( sin( r.mul( 13 ).add( theta.mul( 2 ) ) ) );
	const body = outer.mul( float( 0.72 ).add( cloud.mul( 0.28 ) ) );
	const bands = floor( clamp( body.add( curl.mul( 0.12 ) ), 0, 0.999 ).mul( 3 ) ).div( 2 );
	m.colorNode = mix( vec3( 0.035, 0.12, 0.09 ), vec3( 0.30, 0.62, 0.44 ), smoothstep( 0.18, 0.42, bands ) );
	m.opacityNode = body.mul( u.skirt ).mul( 0.48 ).mul( smoothstep( 0.05, 0.35, outer ) );
	return m;

}

export class DustDevilInstance extends VFXInstance {

	constructor( director, def, { backend = 'gpu' } = {} ) {

		super( director, def );
		this.pos = new Vector3(); this.layerSet = null; this.debugView = false; this.bornAt = 0; this.t = 0; this._simAllowed = true;
		this.uniforms = { time: uniform( 0 ), gain: uniform( 0 ), sway: uniform( 0 ), opacity: uniform( 1 ), skirt: uniform( 0 ), debris: uniform( 0 ) };
		const tierSpec = Object.fromEntries( Object.entries( D13_TIERS ).map( ( [ tier, s ] ) => [ tier, {
			cellsPerM: s.devilCellsPerM, k: s.devilK, jacobi: s.devilJacobi, hz: s.hz
		} ] ) );
		this.sim = createFluidSim( director.renderer, {
			size: [ 2.4, 3.8 ], anchor: 'bottom', mode: 'yaw', backend, channels: 'dust',
			boundary: { left: 'open', right: 'open', top: 'open', bottom: 'wall' },
			decay: { cool: 0.16, radiate: 0, soot: 0.16, fuel: 0.4, velocity: 0.08 }, forces: { buoyancy: 1.1, sootWeight: 0, vorticity: 0.58 },
			exit: { band: 0.16, rate: 'auto', noise: 0.75, top: { noise: 0.75 } }, tiers: { high: true, med: true, low: true }, regrant: 'restart',
			tier: director.tier, director, ...tierSpec
		} );
		this.slab = new FluidSlab( this.sim, { mode: 'yaw', anchor: 'bottom', renderer: director.renderer, cap: true, tiltMax: 18, motionTiltMax: 6 } );
		this.mats = {};
		for ( const tier of [ 'high', 'med', 'low' ] ) this.mats[ tier ] = devilMaterial( this.sim, this.uniforms, D13_TIERS[ tier ].bands, tier !== 'med' );
		this.debugMat = fluidDebugMaterial( this.sim ); this.slab.setMaterials( { smoke: this.mats[ director.tier ] } );
		this.devilMesh = this.addMesh( this.slab.smokeMesh, 0 ); this.devilMesh.name = 'd13-gpu-funnel';
		this.spiralMesh = this.devilMesh;
		this.skirtMat = skirtMaterial( this.uniforms );
		this.skirtMesh = this.addMesh( new Mesh( new PlaneGeometry( 4.0, 4.0 ), this.skirtMat ), 0 ); this.skirtMesh.rotation.x = - Math.PI / 2; this.skirtMesh.renderOrder = RENDER_ORDER.smoke;
		this.debrisMat = new MeshBasicNodeMaterial(); this.debrisMat.colorNode = vec3( 0.08, 0.24, 0.13 ); this.debrisMat.opacityNode = this.uniforms.debris;
		this.debrisMat.transparent = true; this.debrisMat.depthWrite = false; this.debrisMat.side = DoubleSide;
		this.debrisMesh = this.addInstanced( new PlaneGeometry( 0.16, 0.065 ), this.debrisMat, D13_TIERS.high.leaves, 0 ); this.debrisMesh.name = 'd13-rankine-debris';
		this._dummy = new Object3D();
		this._debris = Array.from( { length: D13_TIERS.high.leaves }, () => ( { radius: 0, angle: 0, y: 0, vy: 0, angular: 0 } ) );
		this.angularSignRatio = 1;

	}

	setLayerSet( set ) { this.layerSet = set || null; this._applyVisibility(); }
	setDebugView( on ) {
		const next = !! on; if ( next === this.debugView ) return; this.debugView = next;
		this.slab.swapMaterial( this.devilMesh, next ? this.debugMat : this.mats[ this.director.tier ] ); this._applyVisibility();
	}
	onWarm() { this.sim.warm(); }

	start( params = {} ) {

		if ( params.position ) this.pos.copy( params.position );
		this.layerSet = params.layerSet || null; this.bornAt = params.bornAt ?? 0; this.t = 0;
		this.uniforms.time.value = 0; this.uniforms.gain.value = 0; this.uniforms.sway.value = 0; this.uniforms.opacity.value = 1;
		this.uniforms.skirt.value = 0; this.uniforms.debris.value = 0; this.debrisMesh.count = 0;
		const acq = this.sim.acquire(); this.sim.reset( hashSeed( this.director.seed, this.def.id ) );
		this._simAllowed = !! ( acq && acq.ok && this.sim.active() ); this.slab.place( this.pos, this.director.camera );
		for ( let i = 0; i < this._debris.length; i ++ ) {
			const r = this.rng.next, p = this._debris[ i ];
			p.radius = 0.28 + r() * 1.12; p.angle = r() * Math.PI * 2; p.y = 0.06 + r() * 2.1; p.vy = 0.5 + r() * 1.3; p.angular = 0;
		}
		if ( params.debugView !== undefined ) this.setDebugView( params.debugView );
		this._applyVisibility();

	}

	onTier( tier ) {
		const res = this.sim.setTier( tier ); this._simAllowed = !! ( res && res.ok );
		this.slab.swapMaterial( this.devilMesh, this.debugView ? this.debugMat : this.mats[ tier ] ); this._applyVisibility(); return res;
	}

	update( ldt ) {

		const dt = typeof ldt === 'number' ? ldt : ( ldt && ldt.h ) || ( 1 / 60 );
		const t = this.director.time + dt - this.bornAt; this.t = t;
		const p = funnelProfile( 0, t ), env = devilDebrisEnvelope( t );
		this.uniforms.time.value = Math.max( 0, t ); this.uniforms.gain.value = p.gain; this.uniforms.sway.value = p.centerX;
		this.uniforms.opacity.value = t < 6.6 ? 1 : 0;
		this.uniforms.skirt.value = p.gain * ( 1 - 0.65 * env.fall ); this.uniforms.debris.value = env.alpha;
		this.sim.setSources( devilSources( t ) ); this.slab.setPosition( this.pos ); this.slab.orient( this.director.camera, dt );
		if ( this.sim.active() ) this.sim.step( dt );
		this.skirtMesh.position.set( this.pos.x, this.pos.y + 0.022, this.pos.z );

		const count = D13_TIERS[ this.director.tier ].leaves;
		let same = 0;
		for ( let i = 0; i < count; i ++ ) {
			const d = this._debris[ i ];
			if ( env.active ) {
				const x = Math.cos( d.angle ) * d.radius, z = Math.sin( d.angle ) * d.radius;
				const v = rankineVelocity( x, z, { core: 0.35, circulation: 4.4 } );
				d.angular = v.angular; d.angle += d.angular * dt * ( 1 - env.fall * 0.65 ); if ( d.angular > 0 ) same ++;
				d.radius += ( t < 5.8 ? 0.08 : 0.24 ) * dt;
				if ( t >= 5.8 ) d.vy -= 14.0 * dt;
				d.y += ( d.vy + ( t < 5.8 ? Math.sin( t * 3 + i ) * 0.22 : 0 ) ) * dt;
				if ( d.y <= 0.035 ) { d.y = 0.035; d.vy = 0; }
			}
			const o = this._dummy;
			o.position.set( this.pos.x + Math.cos( d.angle ) * d.radius, this.pos.y + d.y, this.pos.z + Math.sin( d.angle ) * d.radius );
			o.rotation.set( Math.PI / 2 + 0.35 * Math.sin( t * 4 + i ), d.angle + Math.PI / 2, t * 2 + i );
			o.scale.setScalar( ( 0.7 + ( i % 4 ) * 0.16 ) * ( 0.3 + 0.7 * env.alpha ) ); o.updateMatrix(); this.debrisMesh.setMatrixAt( i, o.matrix );
		}
		this.angularSignRatio = count ? same / count : 0;
		this.debrisMesh.count = env.active ? count : 0; this.debrisMesh.instanceMatrix.needsUpdate = true;
		this._applyVisibility(); return t < 7.0 - 1e-6;

	}

	_applyVisibility() {
		const active = this._simAllowed && this.sim.active();
		this.devilMesh.visible = active && this.uniforms.gain.value > 0 && ( layerVisible( this.layerSet, 'devil' ) || layerVisible( this.layerSet, 'spiral' ) );
		this.skirtMesh.visible = this.uniforms.skirt.value > 0 && layerVisible( this.layerSet, 'skirt' );
		this.debrisMesh.visible = this.debrisMesh.count > 0 && this.uniforms.debris.value > 0 && layerVisible( this.layerSet, 'debris' );
	}

	onHide() { this.sim.release(); }
	dispose() {
		this.slab.dispose(); this.sim.dispose(); this.debugMat.dispose();
		for ( const m of Object.values( this.mats ) ) m.dispose();
		super.dispose();
	}

}

export function dustDevilDef( { id = 'devil', backend = 'gpu', maxPool = 28 } = {} ) {
	return {
		id, priority: PRIORITY.ambient, maxPool, preload: 1, tierMask: ALL_TIERS, flashes: [],
		layerList: [
			{ id: 'devilDust', role: 'smoke', start: 3, life: 3.6, blend: 'normal', hdr: 0, parts: 'devilMesh' },
			{ id: 'devilCore', role: 'core', start: 3.04, life: 3.56, blend: 'normal', hdr: 0.2, parts: 'devilMesh' },
			{ id: 'spirals', role: 'body', start: 3.08, life: 3.52, blend: 'normal', hdr: 0.4, parts: 'devilMesh' },
			{ id: 'skirt', role: 'ground', start: 3.02, life: 3.58, blend: 'normal', hdr: 0, parts: 'skirtMesh' },
			{ id: 'debris', role: 'sparks', start: 3.18, life: 3.77, blend: 'normal', hdr: 0, parts: 'debrisMesh' }
		],
		factory: ( director, def ) => new DustDevilInstance( director, def, { backend } )
	};
}
