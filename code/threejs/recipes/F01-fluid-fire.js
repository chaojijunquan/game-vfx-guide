// F01-fluid-fire.js —— F01 流体火配方（火盆 / 火把，FLUID-DESIGN v1.6 §14.1，ART-D9）。
//
// 封装 FluidSim + FluidSlab + fluidFireMaterials + FluidLight + K01 世界系接力烟团 + K01 火星余烬 + 接触影 + high 热浪 + low 软火苗。
// 约束：
//   - setMaterials 在 addMesh 之前调；运行中换材质（调试视图）只走 slab.swapMaterial(mesh, next)；
//   - onTier 只调 sim.setTier(tier) 并按返回值切显示（火把 low 关流体、升档重启时软火苗保留 0.25 s 再 0.15 s 淡出）；
//   - ?layers= 与 ?handoff=0 只改可见性与光强，不改发射数、不改模拟状态、不改随机流；
//   - 全部相对导入只上一级（../fluid/...），无任何上跳两级路径，供 sync_examples.py 镜像自包含。
import {
	Mesh, PlaneGeometry, MeshBasicMaterial, MeshBasicNodeMaterial, NormalBlending, DoubleSide, Vector3, Matrix4
} from 'three/webgpu';
import {
	Fn, attribute, float, vec2, vec3, vec4, uv, uniform, length, clamp, mix, smoothstep, pow, max, min, sin, select
} from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { RENDER_ORDER } from '../shade-core.js';
import { heatHazeMaterial } from '../distortion.js';
import { fbm01 } from '../fx-nodes.js';
import { hashSeed, withNativeRandom } from '../rng.js';
import { rateSystem, additiveMaterial, gradient, curveKeys, SphereEmitter, ConeEmitter } from './K01-quarks.js';
import { FLUID_TIERS, FIRE_GLOW } from '../fluid/fluid-core.js';
import { createFluidSim } from '../fluid/fluid-sim.js';
import { FluidSlab } from '../fluid/fluid-billboard.js';
import { fluidFireMaterials, fluidDebugMaterial, smokeShade, fireRamp, rampUNode, sampleState, smokeLitNormal, flowJitterUV, edgeFade, obstacleFade, groundSoft } from '../fluid/fluid-material.js';
import { FluidLight, fluidLightModel } from '../fluid/fluid-light.js';
import {
	D9_TIERS, D9_BRAZIER, D9_TORCH, D9_SOFT_FLAME, D9_LIGHT_POOL,
	RelayThrottle, SoftFlameSpring, layerVisible
} from './fire-fluid-core.js';

const _MAT = new Matrix4();
const _POS = new Vector3();

function sstep( a, b, x ) {

	const t = Math.min( Math.max( ( x - a ) / ( b - a ), 0 ), 1 );
	return t * t * ( 3 - 2 * t );

}

/** Director.ambientLight(0.5) → 流体与接力烟团共用的 { lum, cool, noon, color: [r, g, b] }。 */
export function resolveAmbient( amb ) {

	const lum = amb && Number.isFinite( amb.lum ) ? amb.lum : 0.13;
	const cool = amb && Number.isFinite( amb.cool ) ? amb.cool : 0.65;
	const noon = sstep( 0.18, 0.50, lum );
	const scale = Math.max( 0.28, lum * 1.65 );
	const r = ( 1.0 + ( 0.80 - 1.0 ) * cool ) * scale;
	const g = ( 0.93 + ( 0.88 - 0.93 ) * cool ) * scale;
	const b = ( 0.82 + ( 1.0 - 0.82 ) * cool ) * scale;
	return { lum, cool, noon, color: [ r, g, b ] };

}

/** K01 接力烟团：普通混合、0 自发光，与流体烟共用 smokeShade（SMOKE_LOOK 常数）。 */
function relaySmokeMaterial() {

	const m = new MeshBasicMaterial( { map: null, transparent: true, depthWrite: false, blending: NormalBlending } );
	m.userData.vfxEmissive = 0;
	return m;

}

function relaySmokeNode( { age, seed, uv: quv } ) {

	const raw = attribute( 'color', 'vec4' ); // [density, lum, cool, fadeInFrac]
	const p = quv.mul( 2 ).sub( 1 );
	const r = length( p );
	const n1 = fbm01( vec3( quv.mul( 3.2 ), seed.mul( 37.0 ).add( age.mul( 0.55 ) ) ), 3 );
	const n2 = fbm01( vec3( quv.mul( 6.4 ).add( 5.3 ), seed.mul( 19.0 ).sub( age.mul( 0.8 ) ) ), 2 );
	const wisp = mix( float( 0.55 ), float( 1.0 ), smoothstep( 0.12, 0.82, n1.mul( 0.65 ).add( n2.mul( 0.35 ) ) ) );
	const radial = float( 1 ).sub( smoothstep( 0.35, 0.96, r.add( n1.sub( 0.5 ).mul( 0.22 ) ) ) );
	const fadeIn = smoothstep( 0.27, clamp( raw.w, float( 0.44 ), float( 0.62 ) ), age );
	const fadeOut = float( 1 ).sub( smoothstep( 0.72, 1.0, age ) );
	const density = raw.x.mul( radial ).mul( wisp ).mul( fadeIn ).mul( fadeOut ).mul( 0.78 );
	const lum = raw.y;
	const cool = raw.z;
	const noon = smoothstep( 0.18, 0.50, lum );
	const scale = max( float( 0.28 ), lum.mul( 1.65 ) );
	const ambColor = mix( vec3( 1.0, 0.93, 0.82 ), vec3( 0.80, 0.88, 1.0 ), cool ).mul( scale );
	const up = vec3( p.x.mul( 0.45 ), clamp( p.y.mul( 0.75 ).add( 0.25 ), - 1, 1 ), 0.5 );
	const fireGlow = float( 0.04 ).mul( float( 1 ).sub( smoothstep( 0, 0.25, age ) ) );
	const sh = smokeShade( { density, up, fireLight: fireGlow, ambientColor: ambColor, noon } );
	return { rgb: sh.xyz, a: sh.w };

}

/** 接力烟团随风漂移 + 缓升行为（确定性，不取随机数）。 */
class RelayWindBehavior {

	constructor( windRef ) {

		this.type = 'VfxRelayWind';
		this.windRef = windRef;

	}

	initialize() {}

	frameUpdate() {}

	update( particle, delta ) {

		if ( ! ( delta > 0 ) ) return;
		const w = this.windRef;
		const k = 1 - Math.exp( - 1.8 * delta );
		particle.velocity.x += ( w[ 0 ] - particle.velocity.x ) * k;
		particle.velocity.y += ( w[ 1 ] + 0.28 - particle.velocity.y ) * k;
		particle.velocity.z += ( w[ 2 ] - particle.velocity.z ) * k;

	}

	reset() {}

	clone() {

		return new RelayWindBehavior( this.windRef );

	}

	toJSON() {

		return { type: this.type };

	}

}

/** 火盆接触影贴片（地面软阴影，不自发光）。 */
function contactShadowMaterial( uAlpha ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-contact-shadow';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const r = length( uv().mul( 2 ).sub( 1 ) );
	const mask = float( 1 ).sub( smoothstep( 0.35, 1.0, r ) );
	m.colorNode = vec4( 0.015, 0.015, 0.02, 1 );
	m.opacityNode = mask.mul( mask ).mul( uAlpha );
	return m;

}

/**
 * low 档火把软火苗（不复用 M08，自画程序化火苗 + 顶部灰烟，共用 FIRE_RAMP_S4 与 SMOKE_LOOK）。
 * 弹簧倾角 angleRad 弯折火舌上部，火根固定在火把碗口；升档重启时由 opacity 做 0.25 s 保持 + 0.15 s 淡出。
 */
function softFlameMaterial( u ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-torch-soft';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const rgba = Fn( () => {

		const q = uv();
		const sway = sin( q.y.mul( 7.2 ).sub( u.time.mul( 8.6 ) ) ).mul( 0.095 ).mul( pow( q.y, 1.1 ) )
			.add( sin( q.y.mul( 13.5 ).sub( u.time.mul( 12.4 ) ).add( u.seed ) ).mul( 0.04 ).mul( pow( q.y, 1.35 ) ) );
		// P1-3 + B1 A9: 宽润卷曲的写实火把剪影（与 high/med 同火高、同暖金黄→炽橙色温），横扫时可见火掩膜反向倾 ≥ 15°
		const bend = sin( u.angle ).mul( pow( q.y, 1.12 ) ).mul( 1.05 );
		const x = q.x.sub( 0.5 ).sub( bend ).sub( sway ).mul( 2 );
		const y = q.y.div( max( u.stretch, 0.5 ) );
		const n1 = fbm01( vec3( x.mul( 2.4 ), y.mul( 3.8 ).sub( u.time.mul( 4.6 ) ), u.seed ), 2 );
		const n2 = fbm01( vec3( x.mul( 4.6 ).add( 9.1 ), y.mul( 6.8 ).sub( u.time.mul( 6.4 ) ), u.seed.add( 3.1 ) ), 2 );
		const notch = n2.sub( 0.5 ).mul( 0.30 ).mul( smoothstep( 0.16, 0.72, y ) );
		const width = mix( float( 0.44 ), float( 0.06 ), smoothstep( 0.04, 0.76, y ) ).mul( float( 0.72 ).add( n1.mul( 0.56 ) ) );
		const body = float( 1 ).sub( smoothstep( width.mul( 0.28 ), width, x.abs().add( notch ) ) );
		const vert = smoothstep( 0.02, 0.14, y ).mul( float( 1 ).sub( smoothstep( 0.42, 0.80, y.add( n2.sub( 0.5 ).mul( 0.28 ) ) ) ) );
		// 与 high/med 火把同源色温层次：底根小奶白芯 → 宽亮金黄中段 → 炽橙红卷尖（消除直挺亮黄三角）
		const T = body.mul( vert ).mul( float( 2.85 ).sub( y.mul( 2.15 ) ) ).mul( float( 0.74 ).add( n2.mul( 0.46 ) ) );
		const front = smoothstep( FIRE_GLOW, FIRE_GLOW + 0.16, T );
		const thermal = fireRamp( rampUNode( T ) ).mul( pow( max( T, 0 ), 1.5 ) ).mul( 0.96 );
		const peak = max( max( thermal.x, thermal.y ), thermal.z );
		const fireRgb = thermal.mul( min( float( 1 ), float( D9_SOFT_FLAME.hdrMax ).div( max( peak, 1e-6 ) ) ) );
		// 顶部轻缕灰烟：同一张面片画完，零额外 overdraw
		const smokeW = mix( float( 0.22 ), float( 0.40 ), smoothstep( 0.44, 0.96, y ) );
		const smokeMask = float( 1 ).sub( smoothstep( smokeW.mul( 0.30 ), smokeW, x.abs() ) )
			.mul( smoothstep( 0.44, 0.66, y ) ).mul( float( 1 ).sub( smoothstep( 0.78, 0.98, y ) ) ).mul( n1 );
		const sm = smokeShade( { density: smokeMask.mul( 0.72 ), up: vec3( x.mul( 0.3 ), 0.85, 0.4 ), fireLight: float( 0.22 ), ambientColor: u.ambientColor, noon: u.noon } );
		const a = clamp( front.add( sm.w.mul( float( 1 ).sub( front ) ) ), 0, 1 ).mul( u.opacity );
		const rgb = mix( sm.xyz, fireRgb, front );
		return vec4( rgb, a );

	} )();
	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

/**
 * low 档火盆单张合并网格退路（FLUID-DESIGN §14.1 层数账第 ② 级）：
 * 单张面片同时渲染烟与火（1 层替代 2 层），使 low 档 overdraw ≤ 2；low 档无 bloom。
 */
function lowCombinedFireSmokeMaterial( sim, baseU, uSmokeOn, uFireOn ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-fire-low-combined';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const rgba = Fn( () => {

		const uvn = uv();
		const s = sampleState( n, uvn );
		const T = s.x;
		const fade = edgeFade( uv() ).mul( obstacleFade( n, uv() ) ).mul( groundSoft( baseU.groundY ) );
		const front = smoothstep( FIRE_GLOW, float( FIRE_GLOW ).add( baseU.front ), T );
		const thermal = fireRamp( rampUNode( T.mul( 0.88 ) ) ).mul( pow( max( T, 0 ), 1.5 ) );
		const sky = baseU.ambientColor.mul( vec3( 0.24, 0.085, 0.026 ) ).mul( clamp( baseU.noon, 0, 1 ) );
		const ambientEdge = sky.mul( float( 1 ).sub( smoothstep( FIRE_GLOW, 1.2, T ) ) );
		const emit = thermal.add( ambientEdge ).mul( baseU.gain ).mul( float( 1 ).add( clamp( baseU.noon, 0, 1 ).mul( 0.04 ) ) );
		const peak = max( max( emit.x, emit.y ), emit.z );
		const fireRgb = emit.mul( min( float( 1 ), baseU.hdrMax.div( max( peak, 1e-6 ) ) ) );
		const fa = front.mul( fade ).mul( uFireOn );
		const sh = smokeShade( {
			density: s.z,
			up: smokeLitNormal( n, uvn, 2, true ),
			fireLight: clamp( T.div( 1.2 ), 0, 1 ).mul( uFireOn ),
			ambientColor: baseU.ambientColor,
			noon: baseU.noon
		} );
		const sa = sh.w.mul( float( 1 ).sub( front.mul( uFireOn ) ) ).mul( fade ).mul( uSmokeOn );
		const a = clamp( fa.add( sa.mul( float( 1 ).sub( fa ) ) ), 0, 1 );
		const mixW = clamp( fa.div( max( a, 1e-4 ) ), 0, 1 );
		const rgb = mix( sh.xyz, fireRgb, select( uSmokeOn.greaterThan( 0.5 ), mixW, select( uFireOn.greaterThan( 0.5 ), float( 1 ), float( 0 ) ) ) );
		return vec4( rgb, a );

	} )();
	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

export class FluidFireInstance extends VFXInstance {

	constructor( director, def, { kind = 'brazier', backend = 'auto', residualProbe = false } = {} ) {

		super( director, def );
		this.kind = kind;
		this.cfg = kind === 'torch' ? D9_TORCH : D9_BRAZIER;
		this.pos = new Vector3();
		this.windWorld = [ 0, 0, 0 ];
		this.velWorld = [ 0, 0, 0 ];
		this.sourceScale = 1;
		this.colliders = [];
		this.layerSet = null;
		this.debugView = false;
		this.groundY = 0;
		this.ambientInfo = resolveAmbient( director.ambientLight( 0.5 ) );
		this.relayThrottle = new RelayThrottle( director.tier );
		this.softSpring = new SoftFlameSpring();
		this.regrantTimer = - 1;
		this.usingSoftFlame = false;
		this._simAllowed = true;
		this.lightHandle = null;
		this.exitTotal = 0;
		this.lastExits = [];
		this.recentExits = [];
		this._igniteFlashRequested = false;
		this._flashGrant = 0;
		this._baseSources = [ this.cfg.source ];
		if ( this.cfg.coreSource ) this._baseSources.push( this.cfg.coreSource );
		if ( Array.isArray( this.cfg.extraSources ) ) {

			for ( const es of this.cfg.extraSources ) this._baseSources.push( es );

		}

		this.sourceList = this._baseSources.map( ( s ) => Object.assign( {}, s ) );

		const useVort = kind === 'brazier';
		const tierSpec = {
			high: Object.assign( { cellsPerM: D9_TIERS.high.cellsPerM, k: D9_TIERS.high.k, jacobi: D9_TIERS.high.jacobi, hz: D9_TIERS.high.hz }, { vorticity: useVort ? D9_TIERS.high.vorticity : 0.34 } ),
			med: Object.assign( { cellsPerM: D9_TIERS.med.cellsPerM, k: D9_TIERS.med.k, jacobi: D9_TIERS.med.jacobi, hz: D9_TIERS.med.hz }, { vorticity: useVort ? D9_TIERS.med.vorticity : 0.34 } ),
			low: Object.assign( { cellsPerM: D9_TIERS.low.cellsPerM, k: D9_TIERS.low.k, jacobi: D9_TIERS.low.jacobi, hz: D9_TIERS.low.hz }, useVort ? { vorticity: D9_TIERS.low.vorticity } : {} )
		};
		const simOpts = {
			size: [ ...this.cfg.size ],
			anchor: 'bottom',
			mode: 'yaw',
			boundary: Object.assign( {}, this.cfg.boundary ),
			channels: 'fire',
			combustion: Object.assign( {}, this.cfg.combustion ),
			decay: Object.assign( {}, this.cfg.decay ),
			forces: Object.assign( {}, this.cfg.forces ),
			frame: Object.assign( {}, this.cfg.frame ),
			regrant: this.cfg.regrant,
			exit: Object.assign( {}, this.cfg.exit ),
			statics: kind === 'brazier' ? [ Object.assign( {}, D9_BRAZIER.cup ) ] : [],
			tier: director.tier,
			director,
			backend,
			residualProbe,
			...tierSpec
		};
		if ( this.cfg.tiers ) simOpts.tiers = Object.assign( {}, this.cfg.tiers );
		this.sim = createFluidSim( director.renderer, simOpts );
		this.slab = new FluidSlab( this.sim, {
			mode: 'yaw',
			anchor: 'bottom',
			anchorShift: Object.assign( {}, this.cfg.anchorShift ),
			plume: Object.assign( { preset: kind === 'torch' ? 'torch' : 'brazier', life: 2.0 }, this.cfg.plume || {} ),
			cap: kind === 'brazier',
			renderer: director.renderer
		} );
		this.mats = fluidFireMaterials( this.sim, {
			hdrMax: this.cfg.hdrMax,
			gain: this.cfg.gain,
			tier: director.tier,
			ambient: { color: this.ambientInfo.color, noon: this.ambientInfo.noon },
			groundY: this.groundY
		} );
		this.debugMat = fluidDebugMaterial( this.sim );
		this.uLowSmokeOn = uniform( 1 );
		this.uLowFireOn = uniform( 1 );
		this.lowSmokeOn = this.uLowSmokeOn;
		this.lowCombinedMat = kind === 'brazier' ? lowCombinedFireSmokeMaterial( this.sim, this.mats.uniforms, this.uLowSmokeOn, this.uLowFireOn ) : null;
		this._usingLowCombined = false;
		// 必须在 addMesh 之前设材质（§4.3）：addMesh 登记时挂 MRT
		this.slab.setMaterials( this.mats );
		this.smokeMesh = this.addMesh( this.slab.smokeMesh, 0 );
		this.fireMesh = this.addMesh( this.slab.fireMesh, 1 );
		this.capMesh = this.slab.cap ? this.addMesh( this.slab.cap, 1 ) : null;
		this.fluidLight = new FluidLight( this.slab, { tier: director.tier, ambientScale: 1 } );

		// K01 火星余烬（0 贴图程序化软点，Director 自动按档乘 1 / 0.6 / 0.3）
		const emberPs = rateSystem( {
			material: additiveMaterial( null, { emissive: 1 } ),
			shade: {
				shape: 'softDot',
				ramp: [ [ 0, 0xfff0b8 ], [ 0.45, 0xff8c24 ], [ 1, 0x551204 ] ],
				hdr: [ [ 0, 2.5 ], [ 0.55, 1.8 ], [ 1, 0 ] ]
			},
			life: kind === 'brazier' ? [ 0.55, 1.25 ] : [ 0.35, 0.75 ],
			speed: kind === 'brazier' ? [ 0.65, 1.55 ] : [ 0.45, 1.05 ],
			startSize: kind === 'brazier' ? [ 0.022, 0.044 ] : [ 0.016, 0.032 ],
			size: curveKeys( [ [ 0, 0.6 ], [ 0.15, 1.0 ], [ 0.75, 0.75 ], [ 1, 0.1 ] ] ),
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 0.75, 1, 0.85, 0.6, 0.9 ], [ 1, 0.8, 0.3, 0.1, 0 ] ] ),
			shape: new ConeEmitter( { radius: kind === 'brazier' ? 0.22 : 0.06, angle: 0.42, thickness: 1 } ),
			force: [ 0, 1.9, 0, 1 ],
			turbulence: { scale: 1.5, octaves: 2, strength: [ 1.1, 0.6, 1.1 ], timeScale: 0.9, seed: kind === 'brazier' ? 11 : 23 },
			damp: 1.1,
			worldSpace: true,
			renderOrder: RENDER_ORDER.sparks
		} );
		emberPs.emitter.rotation.x = - Math.PI / 2;
		this.embers = this.addSystem( emberPs, {
			layer: 'sparks',
			baseRate: kind === 'brazier' ? D9_TIERS.high.embersRate : 18
		} );

		// K01 世界系接力烟团（普通混合，0 自发光，0 贴图，由 slab.plume.exits() 驱动）
		const relayPs = rateSystem( {
			material: relaySmokeMaterial(),
			shade: { node: relaySmokeNode },
			life: 0.9,
			speed: 0,
			startSize: 0.44,
			size: curveKeys( [ [ 0, 0.85 ], [ 0.5, 1.05 ], [ 1, 1.20 ] ] ),
			shape: new SphereEmitter( { radius: 0.02, thickness: 0 } ),
			behaviors: [ new RelayWindBehavior( this.windWorld ) ],
			spin: [ - 0.35, 0.35 ],
			worldSpace: true,
			renderOrder: RENDER_ORDER.smoke
		} );
		this.relay = this.addSystem( relayPs, { layer: 'ambient', baseRate: 0 } );

		// 火盆专属：接触影 + high 热浪扰动（只盖火区至火顶 + 0.3 m，不进顶部出口侵蚀带）
		this.shadowAlpha = null;
		this.shadowMesh = null;
		this.hazeFx = null;
		this.hazeMesh = null;
		if ( kind === 'brazier' ) {

			this.shadowAlpha = uniform( D9_LIGHT_POOL.shadowAlphaDark );
			const sg = new PlaneGeometry( D9_LIGHT_POOL.shadowRadius * 2, D9_LIGHT_POOL.shadowRadius * 2 );
			sg.rotateX( - Math.PI / 2 );
			const sm = new Mesh( sg, contactShadowMaterial( this.shadowAlpha ) );
			sm.name = 'fluid-contact-shadow';
			sm.renderOrder = RENDER_ORDER.ground;
			this.shadowMesh = this.addMesh( sm, 0 );

			this.hazeFx = heatHazeMaterial( { scale: 5.5, speed: 1.0 } );
			const hm = new Mesh( new PlaneGeometry( 0.92, 1.12 ), this.hazeFx.material );
			hm.name = 'fluid-heat-haze';
			hm.matrixAutoUpdate = false;
			this.hazeMesh = this.addDistortion( hm );

		}

		// 火把专属：low 档程序化软火苗（不复用 M08）
		this.softUniforms = null;
		this.softMesh = null;
		if ( kind === 'torch' ) {

			this.softUniforms = {
				time: uniform( 0 ),
				angle: uniform( 0 ),
				stretch: uniform( 1 ),
				opacity: uniform( 0 ),
				seed: uniform( 1 ),
				ambientColor: uniform( new Vector3( ...this.ambientInfo.color ) ),
				noon: uniform( this.ambientInfo.noon )
			};
			const fg = new PlaneGeometry( D9_SOFT_FLAME.w, D9_SOFT_FLAME.h );
			const fm = new Mesh( fg, softFlameMaterial( this.softUniforms ) );
			fm.name = 'fluid-torch-soft';
			fm.renderOrder = RENDER_ORDER.body;
			fm.matrixAutoUpdate = false;
			fm.visible = false;
			this.softMesh = this.addMesh( fm, 1 );

		}

	}

	setTransform( position ) {

		if ( position ) this.pos.copy( position );
		this.group.position.set( 0, 0, 0 );
		this.group.quaternion.identity();

	}

	setCarry( v ) {

		this.sim.frameOpts.carry = v;

	}

	setWind( wx, wy, wz ) {

		this.windWorld[ 0 ] = wx;
		this.windWorld[ 1 ] = wy;
		this.windWorld[ 2 ] = wz;

	}

	setMotion( vx, vy, vz ) {

		this.velWorld[ 0 ] = vx;
		this.velWorld[ 1 ] = vy;
		this.velWorld[ 2 ] = vz;

	}

	setSourceScale( scale ) {

		this.sourceScale = Math.max( 0, scale );

	}

	setColliders( list ) {

		this.colliders = list || [];

	}

	_refreshBatches() {

		if ( this.director && this.director.batch && this.director.batch.batches ) {

			withNativeRandom( () => {

				const bs = this.director.batch.batches;
				for ( let i = 0; i < bs.length; i ++ ) bs[ i ].update();

			} );

		}

	}

	setLayerSet( set ) {

		this.layerSet = set || null;
		this._applyVisibility();
		this._refreshBatches();

	}

	setDebugView( on ) {

		const next = !! on;
		if ( next === this.debugView ) return;
		this.debugView = next;
		const normalMat = this._usingLowCombined && this.lowCombinedMat ? this.lowCombinedMat : this.mats.fire;
		this.slab.swapMaterial( this.fireMesh, next ? this.debugMat : normalMat );
		this._applyVisibility();
		this._refreshBatches();

	}

	onWarm() {

		if ( this.sim ) this.sim.warm();

	}

	start( params = {} ) {

		this.group.position.set( 0, 0, 0 );
		this.group.quaternion.identity();
		if ( params.anchor ) this.pos.copy( params.anchor );
		else if ( params.position ) this.pos.copy( params.position );
		this.groundY = params.groundY ?? 0;
		this.windWorld[ 0 ] = 0; this.windWorld[ 1 ] = 0; this.windWorld[ 2 ] = 0;
		this.velWorld[ 0 ] = 0; this.velWorld[ 1 ] = 0; this.velWorld[ 2 ] = 0;
		this.sourceScale = params.sourceScale ?? 1;
		this.colliders = [];
		this.layerSet = params.layerSet || ( Array.isArray( params.layers ) ? new Set( params.layers ) : null );
		if ( params.carry !== undefined ) this.sim.frameOpts.carry = params.carry;
		else this.sim.frameOpts.carry = this.cfg.frame.carry;

		const simSeed = hashSeed( this.director.seed, this.def.id );
		const acq = this.sim.acquire();
		this.sim.reset( simSeed );
		this._simAllowed = !! ( acq && acq.ok && this.sim.active() );
		this.usingSoftFlame = this.kind === 'torch' && ! this._simAllowed;
		this.slab.place( this.pos, this.director.camera );
		this.fluidLight.reset();
		this.relayThrottle.setTier( this.director.tier );
		this.relayThrottle.reset();
		this.softSpring.reset();
		this.regrantTimer = - 1;
		this.exitTotal = 0;
		this.lastExits = [];
		this.recentExits = [];
		this._igniteFlashRequested = false;
		this._flashGrant = 0;

		this._syncAmbient();
		this.mats.uniforms.front.value = FLUID_TIERS[ this.director.tier ].frontWidth;
		this.mats.uniforms.groundY.value = this.groundY;
		if ( this.softUniforms ) this.softUniforms.seed.value = ( simSeed % 997 ) + 1;
		this._syncSoftMatrix();
		if ( this.shadowMesh ) this.shadowMesh.position.set( this.pos.x, this.groundY + 0.012, this.pos.z );
		this.embers.ps.emitter.position.set( this.pos.x, this.pos.y + this.cfg.source.at[ 1 ] + 0.06, this.pos.z );
		if ( this.hazeFx ) {

			this.hazeFx.uniforms.time.value = 0;
			this.hazeFx.uniforms.amp.value = 0.0052;

		}

		// 从 Director 光池借一盏常驻点光
		if ( this.lightHandle ) this.director.releaseLight( this.lightHandle );
		this.lightHandle = this.director.light( {
			position: this.pos,
			color: 0xff8a30,
			intensity: 0,
			rise: 0.001,
			decay: Infinity,
			distance: this.kind === 'torch' ? D9_LIGHT_POOL.torchDistance : D9_LIGHT_POOL.brazierDistance
		} );

		if ( params.debugView !== undefined ) this.setDebugView( params.debugView );
		this._syncFireMaterial();
		this._applyVisibility();

	}

	_syncAmbient() {

		const a = resolveAmbient( this.director.ambientLight( 0.5 ) );
		this.ambientInfo = a;
		this.mats.uniforms.ambientColor.value.set( a.color[ 0 ], a.color[ 1 ], a.color[ 2 ] );
		this.mats.uniforms.noon.value = a.noon;
		if ( this.kind === 'brazier' ) {

			const t = this.director.tier;
			const baseG = t === 'med' ? 0.37 : ( t === 'low' ? 0.355 : 0.395 );
			this.mats.uniforms.gain.value = baseG * ( 1 + ( t === 'high' ? 0.125 : ( t === 'med' ? 0.20 : 0.23 ) ) * a.noon );

		}
		if ( this.shadowAlpha ) {

			this.shadowAlpha.value = D9_LIGHT_POOL.shadowAlphaDark + ( D9_LIGHT_POOL.shadowAlphaNoon - D9_LIGHT_POOL.shadowAlphaDark ) * a.noon;

		}

		if ( this.softUniforms ) {

			this.softUniforms.ambientColor.value.set( a.color[ 0 ], a.color[ 1 ], a.color[ 2 ] );
			this.softUniforms.noon.value = a.noon;

		}

		return a;

	}

	get emitCounts() {

		return { relay: this.relayThrottle.emitted, embers: this.embers.ps.particleNum };

	}

	get softFadeT() {

		if ( this.regrantTimer < 0 ) return 0;
		return Math.max( 0, D9_SOFT_FLAME.regrantKeepS + D9_SOFT_FLAME.regrantFadeS - this.regrantTimer );

	}

	onTier( tier ) {

		const res = this.sim.setTier( tier );
		this._simAllowed = !! ( res && res.ok );
		this.mats.uniforms.front.value = FLUID_TIERS[ tier ].frontWidth;
		this.relayThrottle.setTier( tier );
		if ( this.kind === 'torch' ) {

			if ( ! this._simAllowed ) {

				this.usingSoftFlame = true;
				this.regrantTimer = - 1;

			} else {

				this.usingSoftFlame = false;
				if ( res.restarted ) this.regrantTimer = 0;

			}

		}

		this._syncAmbient();
		this._syncFireMaterial();
		this._applyVisibility();
		return res;

	}

	_syncFireMaterial() {

		if ( this.debugView ) return;
		const wantLow = this.kind === 'brazier' && this.director.tier === 'low' && !! this.lowCombinedMat;
		if ( wantLow !== this._usingLowCombined ) {

			this._usingLowCombined = wantLow;
			this.slab.swapMaterial( this.fireMesh, wantLow ? this.lowCombinedMat : this.mats.fire );

		}

	}

	_syncSoftMatrix() {

		if ( ! this.softMesh ) return;
		_MAT.makeBasis( this.slab.T, this.slab.B, this.slab.N );
		_POS.copy( this.pos ).addScaledVector( this.slab.B, D9_SOFT_FLAME.h * 0.5 + 0.02 );
		_MAT.setPosition( _POS );
		this.softMesh.matrix.copy( _MAT );
		this.softMesh.matrixWorld.copy( _MAT );
		this.softMesh.matrixWorldNeedsUpdate = false;

	}

	_softOpacity() {

		if ( this.kind !== 'torch' ) return 0;
		const ign = Math.min( 1, Math.max( 0, this.sourceScale ) );
		if ( ign <= 1e-4 ) return 0;
		if ( this.usingSoftFlame ) return ign;
		if ( this.regrantTimer < 0 ) return 0;
		if ( this.regrantTimer <= D9_SOFT_FLAME.regrantKeepS ) return ign;
		const fade = ( this.regrantTimer - D9_SOFT_FLAME.regrantKeepS ) / D9_SOFT_FLAME.regrantFadeS;
		return Math.max( 0, 1 - fade ) * ign;

	}

	_applyVisibility() {

		const active = this._simAllowed && this.sim.active();
		const L = this.layerSet;
		const dbg = this.debugView;
		const w = this.slab.visibilityWeights();

		const useLowComb = this._usingLowCombined && ! dbg;
		const showFire = layerVisible( L, 'fire' );
		const showSmoke = layerVisible( L, 'smoke' );
		if ( this.uLowSmokeOn ) this.uLowSmokeOn.value = showSmoke ? 1 : 0;
		if ( this.uLowFireOn ) this.uLowFireOn.value = showFire ? 1 : 0;
		this.fireMesh.visible = active && ( dbg || ( ( useLowComb ? ( showFire || showSmoke ) : showFire ) && w.slab > 0.01 ) );
		this.smokeMesh.visible = active && ! dbg && ! useLowComb && showSmoke && w.slab > 0.01;
		if ( this.capMesh ) {

			this.capMesh.visible = active && ! dbg && layerVisible( L, 'cap' ) && w.cap > 0.01;

		}

		if ( this.shadowMesh ) {

			this.shadowMesh.visible = ! dbg && this.director.tier === 'high' && layerVisible( L, 'shadow' );

		}

		if ( this.hazeMesh ) {

			const wantHaze = active && ! dbg && this.director.tier === 'high' && layerVisible( L, 'haze' ) && w.slab > 0.01;
			this.showDistortion( this.hazeMesh, wantHaze );

		}

		if ( this.softMesh ) {

			const op = this._softOpacity();
			this.softUniforms.opacity.value = op;
			this.softMesh.visible = ! dbg && op > 1e-3 && layerVisible( L, 'torchSoft' );

		}

		this.embers.ps.emitter.visible = ! dbg && this.director.tier !== 'low' && layerVisible( L, 'embers' );
		this.relay.ps.emitter.visible = ! dbg && layerVisible( L, 'relay' );

	}

	update( ldt ) {

		const dt = typeof ldt === 'number' ? ldt : ( ldt && ldt.h ) || ( 1 / 60 );
		const a = this._syncAmbient();
		const active = this.sim.active();
		this.slab.setPosition( this.pos );
		this.sim.setAmbient( this.windWorld );
		this.sim.setFrameMotion( this.velWorld );

		for ( let i = 0; i < this.sourceList.length; i ++ ) {

			const baseSrc = this._baseSources[ i ];
			if ( baseSrc ) {

				this.sourceList[ i ].fuel = baseSrc.fuel * this.sourceScale;
				this.sourceList[ i ].heat = baseSrc.heat * this.sourceScale;

			}

		}

		this.sim.setSources( this.sourceList );
		this.sim.setColliders( this.colliders );

		this.slab.orient( this.director.camera, dt );
		if ( active ) this.sim.step( dt );

		// 火星发射器定位到火根上方
		this.embers.ps.emitter.position.set( this.pos.x, this.pos.y + this.cfg.source.at[ 1 ] + 0.06, this.pos.z );
		this.embers.phase = this.sourceScale;

		// P1-7: §10 高亮层经 requestFlash 申请（接收并落实返回许可系数；被拒返回 0 时禁止瞬时加亮，常驻火焰照常燃烧）
		if ( ! this._igniteFlashRequested && this.sourceScale > 0.4 ) {

			this._igniteFlashRequested = true;
			if ( this.director && typeof this.director.requestFlash === 'function' ) {

				const g = Number( this.director.requestFlash( 0.05, 0.06 ) );
				this._flashGrant = Number.isFinite( g ) && g > 0 ? Math.min( g, 1 ) : 0;

			} else {

				this._flashGrant = 0;

			}

		}

		const rf = this.director && this.director.reducedFlash;
		const igniteBoost = ( ! rf && this._flashGrant > 0 && this.age < 0.85 )
			? 0.06 * this._flashGrant * Math.max( 0, 1 - this.age / 0.85 )
			: 0;
		const baseHdr = this.cfg.hdrMax + igniteBoost;
		this.mats.uniforms.hdrMax.value = rf ? Math.min( this.cfg.hdrMax, 1.08 ) : baseHdr;

		// 消费出口事件 → 放 K01 世界系接力烟团（不受 ?handoff=0 / ?layers= 影响，保随机流一致）
		this.relayThrottle.stepTime( dt );
		const exits = active ? this.slab.plume.exits() : [];
		this.lastExits = exits;
		// 保留最近 0.5 s 真实出口事件供 inspect().exits 投影（P1-4）
		const nowT = this.director ? this.director.time : this.age;
		while ( this.recentExits.length && nowT - this.recentExits[ 0 ].t > 0.12 ) this.recentExits.shift();
		if ( exits.length ) {

			const lowOuterSpawn = this.director.tier === 'low';
			const ps = this.relay.ps;
			const slabT = this.slab.T, slabB = this.slab.B;
			for ( let i = 0; i < exits.length; i ++ ) {

				const ev = exits[ i ];
				this.exitTotal ++;
				const isSide = ev.edge === 'left' || ev.edge === 'right';
				const axisLen = isSide ? this.cfg.size[ 0 ] : this.cfg.size[ 1 ];
				const bandM = this.cfg.exit.band * axisLen;
				const spongeM = 0.06 * axisLen;
				const outward = ev.edge === 'right'
					? [ slabT.x, slabT.y, slabT.z ]
					: ev.edge === 'left'
						? [ - slabT.x, - slabT.y, - slabT.z ]
						: [ slabB.x, slabB.y, slabB.z ];
				this.recentExits.push( {
					t: +nowT.toFixed( 4 ),
					edge: ev.edge,
					world: [ +ev.world[ 0 ].toFixed( 4 ), +ev.world[ 1 ].toFixed( 4 ), +ev.world[ 2 ].toFixed( 4 ) ],
					outward: [ +outward[ 0 ].toFixed( 4 ), +outward[ 1 ].toFixed( 4 ), +outward[ 2 ].toFixed( 4 ) ],
					bandM: +bandM.toFixed( 4 ),
					soot: +( ev.soot || 0 ).toFixed( 4 ),
					velocity: [ +ev.velocity[ 0 ].toFixed( 4 ), +ev.velocity[ 1 ].toFixed( 4 ), +ev.velocity[ 2 ].toFixed( 4 ) ]
				} );
				if ( this.recentExits.length > 48 ) this.recentExits.shift();
				// P1-4: 按相对外法向速度算剩余过带时间
				const relOutSpeed = ( ev.velocity[ 0 ] - this.velWorld[ 0 ] ) * outward[ 0 ]
					+ ( ev.velocity[ 1 ] - this.velWorld[ 1 ] ) * outward[ 1 ]
					+ ( ev.velocity[ 2 ] - this.velWorld[ 2 ] ) * outward[ 2 ];
				const puff = this.relayThrottle.consume( ev, 0, bandM, {
					lowOuterSpawn,
					spongeM,
					outward,
					relOutSpeed
				} );
				if ( ! puff ) continue;
				ps.startLife.value = puff.life;
				ps.startSize.value = puff.size;
				ps.startColor.color.set( puff.density, a.lum, a.cool, Math.min( puff.fadeInS / puff.life, 0.45 ) );
				_MAT.makeTranslation( puff.pos[ 0 ], puff.pos[ 1 ], puff.pos[ 2 ] );
				ps.normalMatrix.identity();
				ps.spawn( 1, ps.emissionState, _MAT );
				const pt = ps.particles[ ps.particleNum - 1 ];
				if ( pt ) {

					pt.position.set( puff.pos[ 0 ], puff.pos[ 1 ], puff.pos[ 2 ] );
					pt.velocity.set( puff.vel[ 0 ], puff.vel[ 1 ], puff.vel[ 2 ] );

				}

			}

		}

		// 火盆热浪网格同步位置与朝向（只盖火区，不进顶部出口侵蚀带）
		if ( this.hazeMesh ) {

			this.hazeFx.uniforms.time.value = this.age;
			_MAT.makeBasis( this.slab.T, this.slab.B, this.slab.N );
			_POS.copy( this.pos )
				.addScaledVector( this.slab.B, 0.94 )
				.addScaledVector( this.slab.N, 0.05 );
			_MAT.setPosition( _POS );
			this.hazeMesh.matrix.copy( _MAT );
			this.hazeMesh.matrixWorldNeedsUpdate = true;

		}

		// 火把 low 档软火苗弹簧 + 升档淡出计时
		if ( this.softMesh ) {

			const vT = this.velWorld[ 0 ] * this.slab.T.x + this.velWorld[ 1 ] * this.slab.T.y + this.velWorld[ 2 ] * this.slab.T.z;
			this.softSpring.step( vT, dt );
			if ( this.regrantTimer >= 0 ) {

				this.regrantTimer += dt;
				if ( this.regrantTimer >= D9_SOFT_FLAME.regrantKeepS + D9_SOFT_FLAME.regrantFadeS ) this.regrantTimer = - 1;

			}

			this.softUniforms.time.value = this.age;
			this.softUniforms.angle.value = this.softSpring.angleDeg * Math.PI / 180;
			this.softUniforms.stretch.value = this.softSpring.lengthScale;
			this._syncSoftMatrix();

		}

		// FluidLight 更新 Director 光池（受 ?layers=light 开关控制）
		const baseGain = this.kind === 'torch' ? D9_LIGHT_POOL.torchGain : D9_LIGHT_POOL.brazierGain;
		const lightScale = baseGain * ( 1 - a.noon * ( 1 - D9_LIGHT_POOL.noonScale ) );
		this.fluidLight.ambientScale = lightScale;
		if ( active ) {

			this.fluidLight.update( dt, this.lightHandle );
			if ( this.lightHandle && this.lightHandle.light ) {

				// 暖琥珀火光着色（避免多源均温越过 FIRE_TMAX 后点光变惨白，打爆盆沿/圆环与地面光斑）
				this.lightHandle.light.color.multiplyRGB ? this.lightHandle.light.color.multiplyRGB( 1.0, 0.58, 0.22 )
					: this.lightHandle.light.color.setRGB(
						this.lightHandle.light.color.r * 1.0,
						this.lightHandle.light.color.g * 0.58,
						this.lightHandle.light.color.b * 0.22
					);

			}

		} else if ( this.lightHandle && this.lightHandle.light ) {

			const r = fluidLightModel( this.fluidLight.st, this.sourceList, {
				dt, seed: this.sim.seed, step: Math.round( this.age * 60 ), tier: this.director.tier, ambientScale: lightScale
			} );
			this.lightHandle.light.position.set( this.pos.x, this.pos.y + 0.45, this.pos.z );
			this.lightHandle.light.color.setRGB( r.color[ 0 ], r.color[ 1 ] * 0.58, r.color[ 2 ] * 0.22 );
			this.lightHandle.peak = r.intensity;

		}

		if ( this.lightHandle && ! layerVisible( this.layerSet, 'light' ) ) {

			this.lightHandle.peak = 0;
			if ( this.lightHandle.light ) this.lightHandle.light.intensity = 0;

		}

		this._applyVisibility();
		return true;

	}

	onHide() {

		if ( this.lightHandle ) {

			this.director.releaseLight( this.lightHandle );
			this.lightHandle = null;

		}

		if ( this.sim ) this.sim.release();

	}

	dispose() {

		if ( this.lightHandle ) {

			this.director.releaseLight( this.lightHandle );
			this.lightHandle = null;

		}

		if ( this.slab ) this.slab.dispose();
		if ( this.sim ) this.sim.dispose();
		if ( this.mats ) {

			this.mats.fire.dispose();
			this.mats.smoke.dispose();

		}

		if ( this.debugMat ) this.debugMat.dispose();
		if ( this.lowCombinedMat ) this.lowCombinedMat.dispose();
		if ( this.shadowMesh ) {

			this.shadowMesh.geometry.dispose();
			this.shadowMesh.material.dispose();

		}

		if ( this.hazeMesh ) {

			this.hazeMesh.geometry.dispose();
			this.hazeMesh.material.dispose();

		}

		if ( this.softMesh ) {

			this.softMesh.geometry.dispose();
			this.softMesh.material.dispose();

		}

		super.dispose();

	}

}

export function fluidFireDef( { id = 'fluidFire', kind = 'brazier', backend = 'auto', residualProbe = false, priority = PRIORITY.ambient } = {} ) {

	const isBrazier = kind !== 'torch';
	const layerList = isBrazier ? [
		{ id: 'contactShadow', role: 'ground', start: 0, life: 8, blend: 'normal', hdr: 0, parts: 'shadowMesh' },
		{ id: 'fluidFire', role: 'body', start: 0, life: 8, blend: 'normal', hdr: D9_BRAZIER.hdrMax, parts: [ 'fireMesh', 'capMesh' ] },
		{ id: 'fireLight', role: 'light', start: 0, life: 8, blend: 'none', hdr: 0 },
		{ id: 'fluidSmoke', role: 'smoke', start: 0.08, life: 8, blend: 'normal', hdr: 0, parts: 'smokeMesh' },
		{ id: 'embers', role: 'sparks', start: 0.12, life: 1.25, blend: 'additive', hdr: 2.5, parts: 'embers' },
		{ id: 'heatHaze', role: 'distortion', start: 0.16, life: 8, blend: 'none', hdr: 0, parts: 'hazeMesh' },
		{ id: 'relaySmoke', role: 'smoke', start: 0.25, life: 2.1, blend: 'normal', hdr: 0, parts: 'relay' }
	] : [
		{ id: 'fluidFire', role: 'body', start: 0, life: 8, blend: 'normal', hdr: D9_TORCH.hdrMax, parts: 'fireMesh' },
		{ id: 'softFlame', role: 'core', start: 0, life: 8, blend: 'normal', hdr: D9_SOFT_FLAME.hdrMax, parts: 'softMesh' },
		{ id: 'fireLight', role: 'light', start: 0, life: 8, blend: 'none', hdr: 0 },
		{ id: 'fluidSmoke', role: 'smoke', start: 0.08, life: 8, blend: 'normal', hdr: 0, parts: 'smokeMesh' },
		{ id: 'embers', role: 'sparks', start: 0.12, life: 0.75, blend: 'additive', hdr: 2.5, parts: 'embers' },
		{ id: 'relaySmoke', role: 'smoke', start: 0.25, life: 1.7, blend: 'normal', hdr: 0, parts: 'relay' }
	];
	return {
		id,
		priority,
		maxPool: 1,
		preload: 1,
		tierMask: ALL_TIERS,
		flashes: [],
		layerList,
		factory: ( director, def ) => new FluidFireInstance( director, def, { kind, backend, residualProbe } )
	};

}
