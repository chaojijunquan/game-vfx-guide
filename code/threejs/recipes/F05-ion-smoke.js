// F05-ion-smoke.js —— D12 电离烟配方（ART-D12 · FLUID-DESIGN §14.4：1.6 × 2.4 m、yaw、状态 k = 2、channels: 'ion'）。
// A 通道电离度发紫蓝微光，经反应钩子 ionReaction 按速率转进 B（烟）通道、随流走、慢慢变成灰烟散去；
// 顶边出口侵蚀带（exit band），烟顶不许平切；回收后不留灰雾。low 档关流体（tiers.low = false → tier-off 不显示）。
// 显示材质只设 colorNode / opacityNode（读 sim.displayNodes()），普通混合、顶边与底边自然淡出；
// ?layers= 只改 visible；onTier 只调 sim.setTier 并按返回值切显示；运行中换材质只走 slab.swapMaterial。
import { MeshBasicNodeMaterial, NormalBlending, DoubleSide, Vector3 } from 'three/webgpu';
import { Fn, float, vec3, vec4, uv, uniform, clamp, mix, smoothstep, max } from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { hashSeed } from '../rng.js';
import { createFluidSim } from '../fluid/fluid-sim.js';
import { FluidSlab } from '../fluid/fluid-billboard.js';
import { sampleState, smokeShade, smokeLitNormal, edgeFade, groundSoft, fluidDebugMaterial, flowJitterUV } from '../fluid/fluid-material.js';
import { ionReactionCpu, layerVisible } from './bolt-core.js';

/** 电离度按速率转进 B（烟）通道：TSL 半边，与 bolt-core.js ionReactionCpu 同一套数学（params(0) 为 0 时不转、总量守恒）。 */
export function ionReactionTsl( ctx ) {

	const s = ctx.state;
	const p = ctx.params( 0 );
	const k = clamp( p, 0, 1 ).mul( clamp( float( 1.6 ).mul( ctx.dt ), 0, 1 ) );
	const moved = s.x.mul( k );
	return vec4( s.x.sub( moved ), s.y, s.z.add( moved ), s.w );

}

export const ionReaction = Object.freeze( { tsl: ionReactionTsl, cpu: ionReactionCpu } );

/** 环境光（与 F01 同口径的轻量版，避免耦合冻结文件）。 */
function ambientOf( amb ) {

	const lum = amb && Number.isFinite( amb.lum ) ? amb.lum : 0.13;
	const cool = amb && Number.isFinite( amb.cool ) ? amb.cool : 0.65;
	const t = Math.min( Math.max( ( lum - 0.18 ) / 0.32, 0 ), 1 );
	const noon = t * t * ( 3 - 2 * t );
	const scale = Math.max( 0.28, lum * 1.65 );
	return { lum, noon, color: [ ( 1.0 - 0.2 * cool ) * scale, ( 0.93 - 0.05 * cool ) * scale, ( 0.82 + 0.18 * cool ) * scale ] };

}

/** 电离烟显示材质：A 通道紫蓝电离微光（HDR ≤ 2）+ B 通道灰烟（smokeShade），普通混合；顶/侧边与贴地自然淡出。 */
function ionSmokeMaterial( sim, u ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'd12-ion-smoke';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const rgba = Fn( () => {

		const q = flowJitterUV( n, uv(), 2.4 );
		const s = sampleState( n, q );
		const ion = max( s.x, 0 );
		const soot = max( s.z, 0 );
		const fade = edgeFade( q ).mul( groundSoft( u.groundY ) );
		// 电离微光：紫蓝（0.56, 0.42, 1.0）随电离度衰减；HDR 封顶 2.0
		const ionGlow = vec3( 0.56, 0.42, 1.0 ).mul( ion.mul( 1.7 ) );
		const ionA = clamp( ion.mul( 1.15 ), 0, 0.85 );
		const sh = smokeShade( {
			density: soot.mul( 0.9 ),
			up: smokeLitNormal( n, q, 2, true ),
			fireLight: clamp( ion.mul( 0.6 ), 0, 1 ),
			ambientColor: u.ambientColor,
			noon: u.noon
		} );
		const a = clamp( ionA.add( sh.w.mul( float( 1 ).sub( ionA ) ) ), 0, 1 ).mul( fade ).mul( u.opacity );
		const rgb = mix( ionGlow, sh.xyz.add( ionGlow.mul( 0.35 ) ), clamp( sh.w.mul( 2.2 ), 0, 1 ) );
		return vec4( rgb, a );

	} )();
	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

export class IonSmokeInstance extends VFXInstance {

	constructor( director, def, { backend = 'auto' } = {} ) {

		super( director, def );
		this.pos = new Vector3();
		this.simCamera = director.camera;
		this.layerSet = null;
		this.debugView = false;
		this.groundY = 0;
		this.sourceScale = 0;
		this.heatScale = 0;
		this.progress = 0;
		this._simAllowed = true;
		this._baseSources = [
			{ shape: 'ellipse', at: [ 0, 0.18 ], r: [ 0.28, 0.10 ], heat: 0.9, soot: 0.45, fuel: 0, velocity: [ 0, 2.0 ], noise: 0.65, expand: 0 },
			{ shape: 'ellipse', at: [ 0.24, 0.3 ], r: [ 0.13, 0.09 ], heat: 0.65, soot: 0.3, fuel: 0, velocity: [ -0.08, 2.3 ], noise: 0.8, expand: 0 }
		];
		this._sources = this._baseSources.map( ( s ) => Object.assign( {}, s ) );
		const tierSpec = {
			high: { cellsPerM: 24, k: 2, jacobi: 12, hz: 60 },
			med: { cellsPerM: 18, k: 2, jacobi: 8, hz: 60 },
			low: { cellsPerM: 12, k: 2, jacobi: 4, hz: 30 }
		};
		this.sim = createFluidSim( director.renderer, {
			size: [ 1.6, 2.4 ],
			anchor: 'bottom',
			mode: 'yaw',
			boundary: { left: 'open', right: 'open', top: 'open', bottom: 'wall' },
			channels: 'ion',
			reaction: ionReaction,
			decay: { cool: 1.2, radiate: 0, soot: 0.42, fuel: 0.6, velocity: 0.18 },
			forces: { buoyancy: 2.1, sootWeight: 0.1, vorticity: 0.45 },
			frame: { gain: 1, carry: 0.5, relMax: 9 },
			exit: { band: 0.18, rate: 'auto', noise: 0.85, top: { noise: 0.9 } },
			tiers: { high: true, med: true, low: false }, // 电离烟 low 关
			regrant: 'restart',
			tier: director.tier,
			director,
			backend,
			...tierSpec
		} );
		this.slab = new FluidSlab( this.sim, { mode: 'yaw', anchor: 'bottom', renderer: director.renderer } );
		this.ambientInfo = ambientOf( director.ambientLight( 0.5 ) );
		this.uniforms = {
			ambientColor: uniform( new Vector3( ...this.ambientInfo.color ) ),
			noon: uniform( this.ambientInfo.noon ),
			groundY: uniform( 0 ),
			opacity: uniform( 1 )
		};
		this.mats = { ion: ionSmokeMaterial( this.sim, this.uniforms ) };
		this.debugMat = fluidDebugMaterial( this.sim );
		this.slab.setMaterials( { smoke: this.mats.ion } );
		this.ionMesh = this.addMesh( this.slab.smokeMesh, 0 );

	}

	setDrive( { scale = 0, heatScale = 0, progress = 0, opacity = 1 } = {} ) {

		this.sourceScale = Math.max( 0, scale );
		this.heatScale = Math.max( 0, heatScale );
		this.progress = Math.min( 1, Math.max( 0, progress ) );
		this.uniforms.opacity.value = Math.min( 1, Math.max( 0, opacity ) );

	}

	setLayerSet( set ) {

		this.layerSet = set || null;
		this._applyVisibility();

	}

	setDebugView( on ) {

		const next = !! on;
		if ( next === this.debugView ) return;
		this.debugView = next;
		this.slab.swapMaterial( this.ionMesh, next ? this.debugMat : this.mats.ion );
		this._applyVisibility();

	}

	onWarm() {

		if ( this.sim ) this.sim.warm();

	}

	start( params = {} ) {

		if ( params.position ) this.pos.copy( params.position );
		else if ( params.anchor ) this.pos.copy( params.anchor );
		this.simCamera = params.simCamera || this.director.camera;
		this.groundY = params.groundY ?? 0;
		this.layerSet = params.layerSet || ( Array.isArray( params.layers ) ? new Set( params.layers ) : null );
		this.sourceScale = 0;
		this.heatScale = 0;
		this.progress = 0;
		this.uniforms.opacity.value = 1;
		const simSeed = hashSeed( this.director.seed, this.def.id );
		const acq = this.sim.acquire();
		this.sim.reset( simSeed );
		this._simAllowed = !! ( acq && acq.ok && this.sim.active() );
		this.slab.place( this.pos, this.simCamera );
		this.uniforms.groundY.value = this.groundY;
		if ( params.debugView !== undefined ) this.setDebugView( params.debugView );
		this._applyVisibility();

	}

	onTier( tier ) {

		const res = this.sim.setTier( tier );
		this._simAllowed = !! ( res && res.ok );
		this._applyVisibility();
		return res;

	}

	_applyVisibility() {

		const active = this._simAllowed && this.sim.active();
		this.ionMesh.visible = active && ( this.debugView || ( this.uniforms.opacity.value > 1e-3 && layerVisible( this.layerSet, 'ion' ) ) );

	}

	update( ldt ) {

		const dt = typeof ldt === 'number' ? ldt : ( ldt && ldt.h ) || ( 1 / 60 );
		const a = ambientOf( this.director.ambientLight( 0.5 ) );
		this.uniforms.ambientColor.value.set( a.color[ 0 ], a.color[ 1 ], a.color[ 2 ] );
		this.uniforms.noon.value = a.noon;
		for ( let i = 0; i < this._sources.length; i ++ ) {

			this._sources[ i ].heat = this._baseSources[ i ].heat * this.heatScale;
			this._sources[ i ].soot = this._baseSources[ i ].soot * this.sourceScale;

		}
		this.sim.setSources( this.sourceScale > 1e-4 ? this._sources : [] );
		this.sim.setReactionParams( [ this.progress, 0, 0, 0 ] );
		this.slab.setPosition( this.pos );
		this.slab.orient( this.simCamera, dt );
		if ( this.sim.active() ) this.sim.step( dt );
		this._applyVisibility();
		return true;

	}

	onHide() {

		if ( this.sim ) this.sim.release();

	}

	dispose() {

		if ( this.slab ) this.slab.dispose();
		if ( this.sim ) this.sim.dispose();
		if ( this.mats ) this.mats.ion.dispose();
		if ( this.debugMat ) this.debugMat.dispose();
		super.dispose();

	}

}

export function ionSmokeDef( { id = 'ion', backend = 'auto', maxPool = 1 } = {} ) {

	return {
		id,
		priority: PRIORITY.ambient,
		maxPool,
		preload: 1,
		tierMask: ALL_TIERS,
		flashes: [],
		layerList: [
			{ id: 'ionSmoke', role: 'smoke', start: 0.9, life: 2.5, blend: 'normal', hdr: 2.0, parts: 'ionMesh' }
		],
		factory: ( director, def ) => new IonSmokeInstance( director, def, { backend } )
	};

}
