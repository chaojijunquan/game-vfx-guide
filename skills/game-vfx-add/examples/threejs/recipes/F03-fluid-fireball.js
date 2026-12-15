// F03-fluid-fireball.js —— F03 流体火球头配方（蓄力旋吸 → 沿速度飞行拖尾 → 尾端世界系接力烟团 → 命中交接爆燃 / 退路）。
//
// 依据 FLUID-DESIGN v1.6 §4.8 / §7.2 / §9.1 / §10 / §14.3 与 ART-D11。
// 约束：
//   - setMaterials 在 addMesh 之前调；运行中换材质只走 slab.swapMaterial(mesh, next)；
//   - onTier 只调 sim.setTier(tier) 并显式消费 { ok, reason, restarted }；
//   - 尾端世界系烟团只由 slab.plume.exits() 出生，颜色走核心 smokeShade（SMOKE_LOOK）；
//   - ?layers= 与 ?handoff=0 只改可见性与光强，不改模拟/发射/随机流；
//   - 全部相对导入只上一级（../fluid/...），供 sync_examples.py 镜像自包含。
import {
	Mesh, PlaneGeometry, MeshBasicMaterial, MeshBasicNodeMaterial, NormalBlending, DoubleSide, Vector3, Matrix4
} from 'three/webgpu';
import {
	Fn, attribute, float, vec2, vec3, vec4, uv, uniform, length, atan, sin, cos, clamp, mix, smoothstep, pow, max, min, select
} from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { RENDER_ORDER } from '../shade-core.js';
import { fbm01 } from '../fx-nodes.js';
import { hashSeed, withNativeRandom } from '../rng.js';
import { rateSystem, additiveMaterial, gradient, curveKeys, SphereEmitter } from './K01-quarks.js';
import { FLUID_TIERS, FIRE_GLOW, frameVelocities } from '../fluid/fluid-core.js';
import { createFluidSim } from '../fluid/fluid-sim.js';
import { FluidSlab } from '../fluid/fluid-billboard.js';
import {
	fluidFireMaterials, fluidDebugMaterial, smokeShade, fireRamp, rampUNode, sampleState,
	smokeLitNormal, edgeFade, obstacleFade, groundSoft
} from '../fluid/fluid-material.js';
import {
	D11_BEATS, D11_HEAD, D11_DIM, D11_LIGHT,
	velocityBasis, launchRamp, fireballFlashGate, FireballRelayThrottle, d11LayerVisible
} from './fireball-core.js';

const _MAT = new Matrix4();
const _POS = new Vector3();
const _CAM = new Vector3();
const _V = new Vector3();

function sstep( a, b, x ) {

	const t = Math.min( Math.max( ( x - a ) / ( b - a ), 0 ), 1 );
	return t * t * ( 3 - 2 * t );

}

function resolveAmbient( amb ) {

	const lum = amb && Number.isFinite( amb.lum ) ? amb.lum : 0.13;
	const cool = amb && Number.isFinite( amb.cool ) ? amb.cool : 0.65;
	const noon = sstep( 0.18, 0.50, lum );
	const scale = Math.max( 0.28, lum * 1.65 );
	const r = ( 1.0 + ( 0.80 - 1.0 ) * cool ) * scale;
	const g = ( 0.93 + ( 0.88 - 0.93 ) * cool ) * scale;
	const b = ( 0.82 + ( 1.0 - 0.82 ) * cool ) * scale;
	return { lum, cool, noon, color: [ r, g, b ] };

}

/** K01 尾端世界系接力烟团材质：普通混合、0 自发光、同源 smokeShade（SMOKE_LOOK）。 */
function relaySmokeMaterial() {

	const m = new MeshBasicMaterial( { map: null, transparent: true, depthWrite: false, blending: NormalBlending } );
	m.userData.vfxEmissive = 0;
	return m;

}

function relaySmokeNode( { age, seed, uv: quv } ) {

	const raw = attribute( 'color', 'vec4' ); // [density, lum, cool, fadeInFrac]
	const p = quv.mul( 2 ).sub( 1 );
	// 严守：所有边缘在 r = 0.92 内完全归零，杜绝任何旋转矩形边界；内部横向拉伸成自然卷曲烟絮
	const rCircle = length( p );
	const qWisp = vec2( p.x.mul( 0.96 ), p.y.mul( 1.38 ) );
	const rEll = length( qWisp );
	const n1 = fbm01( vec3( quv.mul( 3.8 ), seed.mul( 31.0 ).add( age.mul( 0.85 ) ) ), 3 );
	const n2 = fbm01( vec3( quv.mul( 7.6 ).add( 4.1 ), seed.mul( 17.0 ).sub( age.mul( 1.15 ) ) ), 2 );
	const fbm = n1.mul( 0.62 ).add( n2.mul( 0.38 ) );
	const wisp = smoothstep( 0.24, 0.82, fbm );
	const radial = float( 1 ).sub( smoothstep( 0.28, 0.94, rEll.add( n1.sub( 0.5 ).mul( 0.34 ) ) ) );
	const quadSoft = float( 1 ).sub( smoothstep( 0.68, 0.96, rCircle ) );
	const fadeIn = smoothstep( 0.0, clamp( raw.w, float( 0.02 ), float( 0.16 ) ), age );
	const fadeOut = float( 1 ).sub( smoothstep( 0.46, 1.0, age ) );
	const lum = raw.y;
	const cool = raw.z;
	const noon = smoothstep( 0.18, 0.50, lum );
	// 正午背景压轻烟团光学厚度，呈现柔和淡青灰薄烟带而非脏灰斑
	const noonSoft = mix( float( 1.0 ), float( 0.42 ), noon );
	const density = raw.x.mul( radial ).mul( quadSoft ).mul( mix( float( 0.52 ), float( 1.0 ), wisp ) ).mul( fadeIn ).mul( fadeOut ).mul( 2.38 ).mul( noonSoft );
	const scale = max( float( 0.28 ), lum.mul( 1.65 ) );
	const ambColor = mix( vec3( 1.0, 0.93, 0.82 ), vec3( 0.80, 0.88, 1.0 ), cool ).mul( scale );
	const up = vec3( p.x.mul( 0.45 ), clamp( p.y.mul( 0.75 ).add( 0.25 ), - 1, 1 ), 0.5 );
	const fireGlow = float( 0.34 ).mul( float( 1 ).sub( smoothstep( 0, 0.36, age ) ) );
	const sh = smokeShade( { density, up, fireLight: fireGlow, ambientColor: ambColor, noon } );
	return { rgb: sh.xyz, a: sh.w };

}

/** 接力烟团世界漂移 + 缓升阻尼（100% 确定性，零随机数）。 */
class FireballRelayDriftBehavior {

	constructor() {

		this.type = 'VfxD11RelayDrift';

	}

	initialize() {}
	frameUpdate() {}

	update( particle, delta ) {

		if ( ! ( delta > 0 ) ) return;
		const k = 1 - Math.exp( - 4.2 * delta );
		particle.velocity.x += ( 0 - particle.velocity.x ) * k;
		particle.velocity.y += ( 0.24 - particle.velocity.y ) * k;
		particle.velocity.z += ( 0 - particle.velocity.z ) * k;

	}

	reset() {}
	clone() { return new FireballRelayDriftBehavior(); }
	toJSON() { return { type: this.type }; }

}

/**
 * 实心奶白金黄热核 + 蓄力向心旋吸层（单张 TSL 公告板，用 FIRE_RAMP_S4，保证中景实心热核与蓄力预兆）。
 * chargeW = 1 时显向心旋转纹路；飞行时收敛成紧致炽热球核（HDR 严格按 hdrMax 封顶）。
 */
function coreOrbMaterial( u ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd11-fireball-core';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const rgba = Fn( () => {

		const p = uv().mul( 2 ).sub( 1 );
		const r = length( p );
		const ang = atan( p.y, p.x );
		// 蓄力时向心旋吸螺旋纹
		const spiral = sin( ang.mul( 3 ).add( r.mul( 7.5 ) ).sub( u.time.mul( 11.0 ) ) ).mul( 0.5 ).add( 0.5 );
		const n1 = fbm01( vec3( p.mul( 2.8 ), u.time.mul( 3.2 ).add( u.seed ) ), 2 );
		const swirlMask = smoothstep( 0.20, 0.92, r ).mul( float( 1 ).sub( smoothstep( 0.55, 0.98, r ) ) )
			.mul( spiral.mul( 0.65 ).add( n1.mul( 0.35 ) ) ).mul( u.chargeW );
		const coreDist = r.add( n1.sub( 0.5 ).mul( 0.16 ) );
		const coreBall = float( 1 ).sub( smoothstep( 0.14, 0.62, coreDist ) );
		const T = clamp( coreBall.mul( 2.55 ).add( swirlMask.mul( 1.25 ) ).mul( u.intensity ), 0, 3.0 );
		const front = smoothstep( FIRE_GLOW, FIRE_GLOW + 0.16, T );
		const thermal = fireRamp( rampUNode( T ) ).mul( pow( max( T, 0 ), 1.45 ) ).mul( u.gain );
		const peak = max( max( thermal.x, thermal.y ), thermal.z );
		const capped = thermal.mul( min( float( 1 ), u.hdrMax.div( max( peak, 1e-6 ) ) ) );
		const edge = float( 1 ).sub( smoothstep( 0.72, 1.0, r ) );
		return vec4( capped, front.mul( edge ).mul( u.opacity ) );

	} )();
	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

/** low 档单张合并火烟材质（1 层替 2 层，保 low overdraw ≤ 2，支持独立 uFireOn / uSmokeOn 开关）。 */
function lowCombinedHeadMaterial( sim, baseU, uSmokeOn, uFireOn ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'd11-head-low-combined';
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
		const fade = edgeFade( uvn ).mul( obstacleFade( n, uvn ) ).mul( groundSoft( baseU.groundY ) );
		const front = smoothstep( FIRE_GLOW, float( FIRE_GLOW ).add( baseU.front ), T );
		const thermal = fireRamp( rampUNode( T ) ).mul( pow( max( T, 0 ), 1.5 ) );
		const sky = baseU.ambientColor.mul( vec3( 0.24, 0.085, 0.026 ) ).mul( clamp( baseU.noon, 0, 1 ) );
		const ambientEdge = sky.mul( float( 1 ).sub( smoothstep( FIRE_GLOW, 1.2, T ) ) );
		const emit = thermal.add( ambientEdge ).mul( baseU.gain );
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

export class FluidFireballInstance extends VFXInstance {

	constructor( director, def, { backend = 'auto', residualProbe = false, blastId = 'd11-blast', fallbackId = 'd11-fallback-impact', scorchId = 'd11-scorch' } = {} ) {

		super( director, def );
		this.blastId = blastId;
		this.fallbackId = fallbackId;
		this.scorchId = scorchId;
		this.from = new Vector3();
		this.to = new Vector3();
		this.dir = new Vector3( 1, 0, 0 );
		this.pos = new Vector3();
		this.velWorld = [ 0, 0, 0 ];
		this.phase = 'charge';
		this.t = 0;
		this.postHitT = 0;
		this.chargeTime = D11_BEATS.chargeTime;
		this.speed = D11_BEATS.speed;
		this.flightTime = 0.42;
		this.floorY = 0;
		this.power = 1;
		this.shotIndex = 0;
		this.layerSet = null;
		this.handoffVisible = true;
		this.debugView = false;
		this._simAllowed = true;
		this._usingLowCombined = false;
		this.flashGrant = 1;
		this.dimMode = false;
		this.lightHandle = null;
		this.lastLightIntensity = 0;
		this.onFallback = null;
		this.onHitCallback = null;
		this.lastBasis = null;
		this.exitTotal = 0;
		this.recentExits = [];
		this.relayWorldSamples = [];
		this.ambientInfo = resolveAmbient( director.ambientLight( 0.5 ) );
		this.relayThrottle = new FireballRelayThrottle( director.tier );

		const tierSpec = {
			high: Object.assign( {}, D11_HEAD.tiers.high ),
			med: Object.assign( {}, D11_HEAD.tiers.med ),
			low: Object.assign( {}, D11_HEAD.tiers.low )
		};
		this.sim = createFluidSim( director.renderer, {
			size: [ ...D11_HEAD.size ],
			anchor: [ ...D11_HEAD.anchor ],
			mode: 'velocity',
			boundary: Object.assign( {}, D11_HEAD.boundary ),
			channels: 'fire',
			combustion: Object.assign( {}, D11_HEAD.combustion ),
			decay: Object.assign( {}, D11_HEAD.decay ),
			forces: Object.assign( {}, D11_HEAD.forces ),
			frame: Object.assign( {}, D11_HEAD.frame ),
			exit: Object.assign( {}, D11_HEAD.exit ),
			regrant: D11_HEAD.regrant,
			priority: 2,
			tier: director.tier,
			director,
			backend,
			residualProbe,
			...tierSpec
		} );
		this.slab = new FluidSlab( this.sim, {
			mode: 'velocity',
			anchor: [ ...D11_HEAD.anchor ],
			anchorShift: null,
			plume: { preset: 'torch', mix: 0.85, rise: 0.18, life: 1.6 },
			cap: false,
			renderer: director.renderer
		} );
		this.mats = fluidFireMaterials( this.sim, {
			hdrMax: D11_HEAD.hdrMax,
			gain: D11_HEAD.gain,
			tier: director.tier,
			ambient: { color: this.ambientInfo.color, noon: this.ambientInfo.noon },
			groundY: - 10
		} );
		this.debugMat = fluidDebugMaterial( this.sim );
		this.uLowSmokeOn = uniform( 1 );
		this.uLowFireOn = uniform( 1 );
		this.lowCombinedMat = lowCombinedHeadMaterial( this.sim, this.mats.uniforms, this.uLowSmokeOn, this.uLowFireOn );
		this.slab.setMaterials( this.mats );
		this.smokeMesh = this.addMesh( this.slab.smokeMesh, 0 );
		this.fireMesh = this.addMesh( this.slab.fireMesh, 1 );

		// 实心热核 + 蓄力旋吸公告板
		this.coreU = {
			time: uniform( 0 ),
			seed: uniform( 1 ),
			chargeW: uniform( 1 ),
			intensity: uniform( 1 ),
			gain: uniform( 0.72 ),
			hdrMax: uniform( D11_HEAD.hdrMax ),
			opacity: uniform( 1 )
		};
		const coreM = new Mesh( new PlaneGeometry( 0.50, 0.50 ), coreOrbMaterial( this.coreU ) );
		coreM.name = 'd11-fireball-core';
		coreM.renderOrder = RENDER_ORDER.body + 1;
		coreM.matrixAutoUpdate = false;
		coreM.frustumCulled = false;
		this.coreMesh = this.addMesh( coreM, 1 );

		// 尾端世界系接力烟团（严格仅由 slab.plume.exits() 发射，每出口 1 团克制成长比首尾衔接且严守 overdraw 4/3/2）
		const relayPs = rateSystem( {
			material: relaySmokeMaterial(),
			shade: { node: relaySmokeNode },
			life: 0.68,
			speed: 0,
			startSize: 0.42,
			size: curveKeys( [ [ 0, 0.85 ], [ 0.50, 1.02 ], [ 1, 1.15 ] ] ),
			shape: new SphereEmitter( { radius: 0.02, thickness: 0 } ),
			behaviors: [ new FireballRelayDriftBehavior() ],
			spin: [ - 0.18, 0.18 ],
			worldSpace: true,
			renderOrder: RENDER_ORDER.smoke
		} );
		this.relay = this.addSystem( relayPs, { layer: 'ambient', baseRate: 0 } );

		// 掉落火星余烬（high / med 开，low 关以守 overdraw ≤ 2）
		const emberPs = rateSystem( {
			material: additiveMaterial( null, { emissive: 1 } ),
			shade: {
				shape: 'softDot',
				ramp: [ [ 0, 0xfff0b8 ], [ 0.45, 0xff8a20 ], [ 1, 0x551204 ] ],
				hdr: [ [ 0, 2.6 ], [ 0.55, 1.7 ], [ 1, 0 ] ]
			},
			life: [ 0.28, 0.62 ],
			speed: [ 0.6, 2.2 ],
			startSize: [ 0.022, 0.044 ],
			size: curveKeys( [ [ 0, 0.7 ], [ 0.2, 1.0 ], [ 0.75, 0.7 ], [ 1, 0.1 ] ] ),
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 0.7, 1, 0.85, 0.6, 0.9 ], [ 1, 0.8, 0.3, 0.1, 0 ] ] ),
			shape: new SphereEmitter( { radius: 0.18, thickness: 1 } ),
			force: [ 0, - 3.6, 0, 1 ],
			turbulence: { scale: 1.2, octaves: 2, strength: [ 1.4, 0.9, 1.4 ], timeScale: 1.1, seed: 19 },
			damp: 1.6,
			worldSpace: true,
			renderOrder: RENDER_ORDER.sparks
		} );
		this.embers = this.addSystem( emberPs, { layer: 'sparks', baseRate: D11_HEAD.tiers.high.embersRate } );

		// 预分配源列表（运行期零新建）
		this._sources = [
			{ at: [ 0, 0 ], r: [ 0.17, 0.16 ], fuel: 4.0, heat: 2.0, soot: 0.22, velocity: [ 0, 0 ], noise: 0.38, expand: 0 },
			{ at: [ 0, 0 ], r: [ 0.11, 0.11 ], fuel: 2.2, heat: 1.4, soot: 0.10, velocity: [ 0, 0 ], noise: 0.35, expand: 0 },
			{ at: [ 0, 0 ], r: [ 0.11, 0.11 ], fuel: 2.2, heat: 1.4, soot: 0.10, velocity: [ 0, 0 ], noise: 0.35, expand: 0 },
			{ at: [ 0, 0 ], r: [ 0.11, 0.11 ], fuel: 2.2, heat: 1.4, soot: 0.10, velocity: [ 0, 0 ], noise: 0.35, expand: 0 },
			{ at: [ 0, 0 ], r: [ 0.11, 0.11 ], fuel: 2.2, heat: 1.4, soot: 0.10, velocity: [ 0, 0 ], noise: 0.35, expand: 0 }
		];

	}

	onWarm() {

		if ( this.sim ) this.sim.warm();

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

	setHandoffVisible( on ) {

		this.handoffVisible = !! on;
		this._applyVisibility();
		this._refreshBatches();

	}

	setDebugView( on ) {

		const next = !! on;
		if ( next === this.debugView ) return;
		this.debugView = next;
		const normalMat = this._usingLowCombined ? this.lowCombinedMat : this.mats.fire;
		this.slab.swapMaterial( this.fireMesh, next ? this.debugMat : normalMat );
		this._applyVisibility();
		this._refreshBatches();

	}

	_syncFireMaterial() {

		if ( this.debugView ) return;
		const wantLow = this.director.tier === 'low';
		if ( wantLow !== this._usingLowCombined ) {

			this._usingLowCombined = wantLow;
			this.slab.swapMaterial( this.fireMesh, wantLow ? this.lowCombinedMat : this.mats.fire );

		}

	}

	onTier( tier ) {

		const res = this.sim.setTier( tier );
		this._simAllowed = !! ( res && res.ok );
		this.mats.uniforms.front.value = FLUID_TIERS[ tier ].frontWidth;
		this.relayThrottle.setTier( tier );
		this._syncFireMaterial();
		this._applyVisibility();
		return res;

	}

	_syncAmbient() {

		const a = resolveAmbient( this.director.ambientLight( 0.5 ) );
		this.ambientInfo = a;
		this.mats.uniforms.ambientColor.value.set( a.color[ 0 ], a.color[ 1 ], a.color[ 2 ] );
		this.mats.uniforms.noon.value = a.noon;
		const rf = this.director && this.director.reducedFlash;
		const dimScale = this.dimMode ? D11_DIM.fire : 1;
		const baseGain = D11_HEAD.gain * ( 1 + 0.16 * a.noon ) * dimScale;
		this.mats.uniforms.gain.value = baseGain;
		const hdrCap = rf ? 1.55 : ( this.dimMode ? 1.45 : D11_HEAD.hdrMax );
		this.mats.uniforms.hdrMax.value = hdrCap;
		this.coreU.hdrMax.value = rf ? 1.45 : ( this.dimMode ? 1.35 : D11_HEAD.hdrMax );
		this.coreU.gain.value = ( 0.72 + 0.12 * a.noon ) * ( this.dimMode ? D11_DIM.core : 1 );
		return a;

	}

	/** 沿速度坐标系写入 slab 与 sim（§7.2），同时推进 PlumeTracker 获取真实出口事件。 */
	_orientVelocity( camera, dt ) {

		const sim = this.sim;
		if ( sim.epoch !== this.slab._epoch ) {

			this.slab.drift.clear();
			this.slab._epoch = sim.epoch;

		}

		if ( camera ) camera.getWorldPosition( _CAM );
		else _CAM.set( this.pos.x, this.pos.y + 1, this.pos.z + 8 );

		const basis = velocityBasis( this.velWorld, _CAM, this.pos, this.dir );
		this.lastBasis = basis;
		this.slab.position.copy( this.pos );
		this.slab.T.set( basis.T[ 0 ], basis.T[ 1 ], basis.T[ 2 ] );
		this.slab.B.set( basis.B[ 0 ], basis.B[ 1 ], basis.B[ 2 ] );
		this.slab.N.set( basis.N[ 0 ], basis.N[ 1 ], basis.N[ 2 ] );

		const [ W, H ] = sim.size;
		const ax = W * this.slab.anchorUV[ 0 ];
		const ay = H * this.slab.anchorUV[ 1 ];
		this.slab.origin.copy( this.pos )
			.addScaledVector( this.slab.T, - ax )
			.addScaledVector( this.slab.B, - ay );

		sim.setFrame( { origin: this.slab.origin, T: this.slab.T, B: this.slab.B, N: this.slab.N, up: [ 0, 1, 0 ] } );
		sim.setYawCos( 1 );

		_MAT.makeBasis( this.slab.T, this.slab.B, this.slab.N );
		_POS.copy( this.slab.origin ).addScaledVector( this.slab.T, W * 0.5 ).addScaledVector( this.slab.B, H * 0.5 );
		_MAT.setPosition( _POS );
		this.slab.smokeMesh.matrix.copy( _MAT );
		this.slab.smokeMesh.matrixWorldNeedsUpdate = true;
		this.slab.fireMesh.matrix.copy( _MAT );
		this.slab.fireMesh.matrixWorldNeedsUpdate = true;

		// 同步实心热核球面片（朝向相机、位于火团中心）
		const coreScale = this.phase === 'charge'
			? ( 0.30 + 0.72 * sstep( 0, this.chargeTime, this.t ) )
			: ( 0.86 + 0.14 * basis.motionScale );
		_V.copy( this.slab.T ).multiplyScalar( coreScale );
		_MAT.makeBasis( _V, _POS.copy( this.slab.B ).multiplyScalar( coreScale ), this.slab.N );
		_MAT.setPosition( this.pos );
		this.coreMesh.matrix.copy( _MAT );
		this.coreMesh.matrixWorldNeedsUpdate = true;

		if ( this.slab.plumeOn && dt > 0 && this.phase !== 'post' ) {

			const T = basis.T, B = basis.B;
			const fv = frameVelocities( sim.W, sim.ve, T, B, sim.frameOpts, 0 );
			const g = sim._gridNominal || sim.gridFor();
			const edges = sim.edges( g );
			const anchorWorld = [ this.pos.x, this.pos.y, this.pos.z ];
			this.slab.drift.step( dt, {
				A: fv.A,
				Fe: fv.Fe,
				carry: sim.frameOpts.carry,
				carryTau: sim.frameOpts.carryTau,
				sources: sim.sources,
				size: g.size,
				edges,
				exitFrame: { anchorWorld, T, B, W: sim.W, sootDecay: sim.decay.soot }
			} );

		}

		return basis;

	}

	_applyVisibility() {

		const L = this.layerSet;
		const dbg = this.debugView;
		const liveBody = this.phase !== 'post' && this._simAllowed && this.sim.active();
		const useLowComb = this._usingLowCombined && ! dbg;
		const showFire = d11LayerVisible( L, 'fire' );
		const showSmoke = d11LayerVisible( L, 'smoke' );
		this.uLowFireOn.value = showFire ? 1 : 0;
		this.uLowSmokeOn.value = showSmoke ? 1 : 0;
		this.fireMesh.visible = liveBody && ( dbg || ( useLowComb ? ( showFire || showSmoke ) : showFire ) );
		this.smokeMesh.visible = liveBody && ! dbg && ! useLowComb && showSmoke;
		this.coreMesh.visible = this.phase !== 'post' && ! dbg && d11LayerVisible( L, 'core' );
		this.embers.ps.emitter.visible = ! dbg && this.director.tier !== 'low' && d11LayerVisible( L, 'embers' );
		this.relay.ps.emitter.visible = ! dbg && this.handoffVisible && d11LayerVisible( L, 'relay' );
		if ( this.lightHandle && ! d11LayerVisible( L, 'light' ) ) {

			this.lightHandle.peak = 0;
			if ( this.lightHandle.light ) this.lightHandle.light.intensity = 0;

		}

	}

	start( p = {} ) {

		this.group.position.set( 0, 0, 0 );
		this.group.quaternion.identity();
		const from = p.from || p.position;
		if ( ! from || ! p.to ) throw new Error( `${this.def.id}：需要 from 与 to（Vector3）` );
		this.from.copy( from );
		this.to.copy( p.to );
		this.dir.subVectors( this.to, this.from );
		this.distance = Math.max( this.dir.length(), 1e-4 );
		this.dir.divideScalar( this.distance );
		this.chargeTime = p.chargeTime ?? D11_BEATS.chargeTime;
		this.speed = ( p.speed ?? D11_BEATS.speed ) * this.director.o.worldScale;
		this.flightTime = this.distance / Math.max( this.speed, 1e-4 );
		this.floorY = p.floorY ?? 0;
		this.power = p.power ?? 1;
		this.shotIndex = p.shotIndex ?? 0;
		this.layerSet = p.layerSet || ( Array.isArray( p.layers ) ? new Set( p.layers ) : null );
		this.handoffVisible = p.handoffVisible !== false;
		this.onFallback = p.onFallback || null;
		this.onHitCallback = p.onHit || null;

		this.pos.copy( this.from );
		this.velWorld[ 0 ] = 0; this.velWorld[ 1 ] = 0; this.velWorld[ 2 ] = 0;
		this.phase = 'charge';
		this.t = 0;
		this.postHitT = 0;
		this.exitTotal = 0;
		this.recentExits = [];
		this.relayWorldSamples = [];
		this.lastLightIntensity = 0;

		// 闪光闸（1 + 1 段：蓄力亮起 + 命中爆燃）+ Director.requestFlash
		const gate = fireballFlashGate( this.director );
		const nowT = this.director.time;
		const hitOffset = this.chargeTime + this.flightTime;
		let granted = 0;
		if ( gate.admits( nowT, hitOffset ) ) {

			const g1 = this.director.requestFlash( 1 );
			const g2 = g1 > 0 ? this.director.requestFlash( 1 ) : 0;
			granted = Math.min( g1, g2 );
			if ( granted > 0 ) gate.grant( nowT, hitOffset );

		}

		this.flashGrant = granted;
		this.dimMode = granted <= 0;

		// 申请流体名额并清零
		const simSeed = hashSeed( this.director.seed, `${this.def.id}:${this.shotIndex}` );
		const acq = this.sim.acquire();
		this._simAllowed = !! ( acq && acq.ok && this.sim.active() );
		if ( this._simAllowed ) this.sim.reset( simSeed );
		this.slab.drift.clear();
		this.relayThrottle.setTier( this.director.tier );
		this.relayThrottle.reset();
		this.coreU.seed.value = ( simSeed % 997 ) + 1;
		this.coreU.time.value = 0;
		this.coreU.chargeW.value = 1;
		this.coreU.intensity.value = 0.45;
		this.coreU.opacity.value = 1;

		this.mats.uniforms.front.value = FLUID_TIERS[ this.director.tier ].frontWidth;
		this.mats.uniforms.groundY.value = - 10;
		this._syncAmbient();
		this._syncFireMaterial();
		if ( p.debugView !== undefined ) this.setDebugView( p.debugView );

		if ( this.lightHandle ) this.director.releaseLight( this.lightHandle );
		this.lightHandle = this.director.light( {
			position: this.pos,
			color: 0xff8a30,
			intensity: 0,
			rise: 0.001,
			decay: Infinity,
			distance: D11_LIGHT.distance
		} );
		this.embers.ps.emitter.position.copy( this.pos );
		this.embers.phase = 0;

		this._orientVelocity( this.director.camera, 0 );
		this._applyVisibility();

	}

	_emitRelayFromExits( exits, dt, a ) {

		this.relayThrottle.stepTime( dt );
		const nowT = this.director ? this.director.time : this.age;
		// 仅保留当前步附近（≤ 0.05 s）真实出口事件，避免 18 m/s 高速飞行时把 4 m 后的陈旧点混入当前面片接力测量
		while ( this.recentExits.length && nowT - this.recentExits[ 0 ].t > 0.05 ) this.recentExits.shift();
		if ( ! exits.length ) return;

		const ps = this.relay.ps;
		const slabT = this.slab.T, slabB = this.slab.B;
		const [ W, H ] = this.sim.size;
		for ( let i = 0; i < exits.length; i ++ ) {

			const ev = exits[ i ];
			this.exitTotal ++;
			const isSide = ev.edge === 'left' || ev.edge === 'right';
			const axisLen = isSide ? W : H;
			const bandM = D11_HEAD.exit.band * axisLen;
			const outward = ev.edge === 'left'
				? [ - slabT.x, - slabT.y, - slabT.z ]
				: ev.edge === 'right'
					? [ slabT.x, slabT.y, slabT.z ]
					: [ slabB.x, slabB.y, slabB.z ];
			const ox = ev.world[ 0 ] - this.slab.origin.x;
			const oy = ev.world[ 1 ] - this.slab.origin.y;
			const oz = ev.world[ 2 ] - this.slab.origin.z;
			const localY = ox * slabB.x + oy * slabB.y + oz * slabB.z;
			const localX = ox * slabT.x + oy * slabT.y + oz * slabT.z;
			this.recentExits.push( {
				t: +nowT.toFixed( 4 ),
				edge: ev.edge,
				localX: +localX.toFixed( 4 ),
				localY: +localY.toFixed( 4 ),
				world: [ +ev.world[ 0 ].toFixed( 4 ), +ev.world[ 1 ].toFixed( 4 ), +ev.world[ 2 ].toFixed( 4 ) ],
				outward: [ +outward[ 0 ].toFixed( 4 ), +outward[ 1 ].toFixed( 4 ), +outward[ 2 ].toFixed( 4 ) ],
				bandM: +bandM.toFixed( 4 ),
				soot: +( ev.soot || 0 ).toFixed( 4 )
			} );
			if ( this.recentExits.length > 32 ) this.recentExits.shift();

			const relOutSpeed = ( ev.velocity[ 0 ] - this.velWorld[ 0 ] ) * outward[ 0 ]
				+ ( ev.velocity[ 1 ] - this.velWorld[ 1 ] ) * outward[ 1 ]
				+ ( ev.velocity[ 2 ] - this.velWorld[ 2 ] ) * outward[ 2 ];
			const puff = this.relayThrottle.consume( ev, bandM, outward, relOutSpeed );
			if ( ! puff ) continue;
			// 每条放行的真实 exits() 事件产 1 团轻烟（置于出口带中段顺势跨过带缘，零叠层膨胀、稳守 overdraw 4/3/2）
			const shift = bandM * 0.46;
			const px = puff.pos[ 0 ] + outward[ 0 ] * shift;
			const py = puff.pos[ 1 ] + outward[ 1 ] * shift;
			const pz = puff.pos[ 2 ] + outward[ 2 ] * shift;
			ps.startLife.value = puff.life;
			ps.startSize.value = puff.size;
			ps.startColor.color.set( puff.density, a.lum, a.cool, Math.min( ( puff.fadeInS * 0.22 ) / puff.life, 0.24 ) );
			_MAT.makeTranslation( px, py, pz );
			ps.normalMatrix.identity();
			ps.spawn( 1, ps.emissionState, _MAT );
			const pt = ps.particles[ ps.particleNum - 1 ];
			if ( pt ) {

				pt.position.set( px, py, pz );
				pt.velocity.set( puff.vel[ 0 ], puff.vel[ 1 ], puff.vel[ 2 ] );

			}

			this.relayWorldSamples.push( {
				t: +nowT.toFixed( 4 ),
				pos: [ +px.toFixed( 4 ), +py.toFixed( 4 ), +pz.toFixed( 4 ) ]
			} );
			if ( this.relayWorldSamples.length > 24 ) this.relayWorldSamples.shift();

		}

	}

	_triggerImpact() {

		this.phase = 'post';
		this.postHitT = 0;
		this.pos.copy( this.to );
		this.velWorld[ 0 ] = 0; this.velWorld[ 1 ] = 0; this.velWorld[ 2 ] = 0;
		this.embers.phase = 0;

		const handoffLight = this.lastLightIntensity;
		if ( this.lightHandle ) {

			this.director.releaseLight( this.lightHandle );
			this.lightHandle = null;

		}

		const shake = D11_BEATS.shake * ( this.dimMode ? D11_DIM.shake : 1 );
		this.director.emitHit( this, {
			point: this.to,
			dir: this.dir,
			power: this.power,
			index: this.shotIndex,
			role: 'fireball',
			shake,
			hitStop: D11_BEATS.hitStop
		} );

		// 严格顺序：命中同一步先 release() 头，再检查爆燃池与 pass 预算，满足则 acquire() 爆燃，否则走 D1 图集冲击退路
		const headSimRef = this._simAllowed ? this.sim : null;
		this.sim.release();
		this._simAllowed = false;

		let activeBlasts = 0;
		if ( this.director && Array.isArray( this.director._all ) ) {

			for ( let i = 0; i < this.director._all.length; i ++ ) {

				const inst = this.director._all[ i ];
				if ( inst.def.id === this.blastId && inst.slot && inst.slot.active ) activeBlasts ++;

			}

		}

		const outcome = { granted: false, reason: 'pool' };
		let blastH = null;
		if ( activeBlasts < 1 ) {

			blastH = this.director.spawn( this.blastId, {
				position: this.to,
				dir: this.dir,
				floorY: this.floorY,
				power: this.power,
				shotIndex: this.shotIndex,
				headSim: headSimRef,
				handoffLight,
				handoffPos: this.pos,
				flash: this.flashGrant,
				dim: this.dimMode,
				layerSet: this.layerSet,
				debugView: this.debugView,
				scorchId: this.scorchId,
				outcome
			} );

		}

		let usedFallback = false;
		if ( ! blastH || blastH.rejected || ! outcome.granted ) {

			usedFallback = true;
			if ( blastH && ! blastH.rejected && typeof blastH.kill === 'function' ) blastH.kill();
			if ( this.fallbackId && this.director.defs && this.director.defs.has( this.fallbackId ) ) {

				this.director.spawn( this.fallbackId, {
					position: this.to,
					dir: this.dir,
					power: this.power * ( this.dimMode ? 0.30 : 0.42 ),
					scale: this.dimMode ? 0.46 : 0.54,
					floorY: this.floorY,
					scorch: this.scorchId
				} );

			}

			if ( this.onFallback ) this.onFallback( activeBlasts >= 1 || ! blastH || blastH.rejected ? 'pool' : ( outcome.reason || 'budget' ) );

		}

		if ( this.onHitCallback ) {

			this.onHitCallback( {
				t: this.director.time,
				spawnIndex: this.shotIndex,
				usedFallback,
				flash: this.flashGrant,
				dim: this.dimMode,
				blastHandle: usedFallback ? null : blastH
			} );

		}

		this._applyVisibility();

	}

	update( ldt ) {

		const dt = typeof ldt === 'number' ? ldt : ( ldt && ldt.core ) || ( 1 / 60 );
		const a = this._syncAmbient();

		if ( this.phase === 'post' ) {

			this.postHitT += dt;
			this._applyVisibility();
			// 让世界系接力烟团与余烬在头离开后继续飘散 ~1.05 s，然后彻底回收
			return this.postHitT < 1.15 && ( this.liveParticles() > 0 || this.postHitT < 0.05 );

		}

		this.t += dt;
		this.coreU.time.value = this.t;

		if ( this.phase === 'charge' ) {

			const u = sstep( 0, this.chargeTime, this.t );
			this.pos.copy( this.from );
			this.velWorld[ 0 ] = 0; this.velWorld[ 1 ] = 0; this.velWorld[ 2 ] = 0;
			this.coreU.chargeW.value = 1 - 0.35 * u;
			this.coreU.intensity.value = 0.40 + 0.85 * u;

			if ( this._simAllowed && this.sim.active() ) {

				this.sim.setAmbient( [ 0, 0, 0 ] );
				this.sim.setFrameMotion( this.velWorld );
				const s0 = this._sources[ 0 ];
				s0.at[ 0 ] = 0; s0.at[ 1 ] = 0;
				s0.r[ 0 ] = 0.12 + 0.07 * u; s0.r[ 1 ] = 0.12 + 0.07 * u;
				s0.fuel = 1.1 + 1.0 * u;
				s0.heat = 2.2 + 1.5 * u;
				s0.soot = 0.02 + 0.02 * u;
				s0.velocity[ 0 ] = 0; s0.velocity[ 1 ] = 0;
				s0.noise = 0.38;
				s0.expand = - 1.5 * ( 0.4 + 0.6 * u ); // 向心吸聚！
				// 4 个环绕旋吸微源：紧凑切线旋入 + 向心收缩，聚成连贯旋涡火核（避免分离四点）
				const orbitR = 0.22 - 0.12 * u;
				const spin = this.t * 9.5;
				for ( let i = 0; i < 4; i ++ ) {

					const ang = spin + i * ( Math.PI * 0.5 );
					const cs = Math.cos( ang ), sn = Math.sin( ang );
					const si = this._sources[ i + 1 ];
					si.at[ 0 ] = cs * orbitR;
					si.at[ 1 ] = sn * orbitR;
					si.r[ 0 ] = 0.115; si.r[ 1 ] = 0.115;
					si.fuel = ( 0.48 + 0.48 * u ) * ( 0.45 + 0.55 * u );
					si.heat = 1.5 + 1.1 * u;
					si.soot = 0.01;
					si.velocity[ 0 ] = ( - sn * 3.6 - cs * 1.9 ) * ( 0.5 + 0.5 * u );
					si.velocity[ 1 ] = ( cs * 3.6 - sn * 1.9 ) * ( 0.5 + 0.5 * u );
					si.noise = 0.35;
					si.expand = 0;

				}

				this.sim.setSources( this._sources );
				this._orientVelocity( this.director.camera, dt );
				this.sim.step( dt );
				this._emitRelayFromExits( this.slab.plume.exits(), dt, a );

			} else {

				this._orientVelocity( this.director.camera, dt );

			}

			// 蓄力灯光渐亮
			const ambScale = 1 - a.noon * ( 1 - D11_LIGHT.noonScale );
			const dimK = this.dimMode ? D11_DIM.light : Math.max( this.flashGrant, 0.25 );
			const curI = D11_LIGHT.headPeak * ( 0.20 + 0.65 * u * u ) * ambScale * dimK;
			this.lastLightIntensity = curI;
			if ( this.lightHandle && this.lightHandle.light ) {

				this.lightHandle.light.position.copy( this.pos );
				this.lightHandle.peak = curI;

			}

			this.embers.ps.emitter.position.copy( this.pos );
			this.embers.phase = 0.25 * u;

			if ( this.t >= this.chargeTime ) {

				this.phase = 'flight';

			}

			this._applyVisibility();
			return true;

		}

		// 飞行段（t >= chargeTime）
		const tFlight = this.t - this.chargeTime;
		if ( tFlight >= this.flightTime - 1e-6 ) {

			this._triggerImpact();
			return true;

		}

		const u = Math.min( tFlight / this.flightTime, 1 );
		this.pos.lerpVectors( this.from, this.to, u );
		const ramp = launchRamp( tFlight );
		// 先用满速算坐标系与迎面缩放，再写入实际 frameMotion
		this.velWorld[ 0 ] = this.dir.x * this.speed;
		this.velWorld[ 1 ] = this.dir.y * this.speed;
		this.velWorld[ 2 ] = this.dir.z * this.speed;
		const basisPreview = velocityBasis( this.velWorld, this.director.camera ? this.director.camera.getWorldPosition( _CAM ) : _CAM.set( 0, 2, 8 ), this.pos, this.dir );
		const fScale = ramp * basisPreview.motionScale;
		this.velWorld[ 0 ] = this.dir.x * this.speed * fScale;
		this.velWorld[ 1 ] = this.dir.y * this.speed * fScale;
		this.velWorld[ 2 ] = this.dir.z * this.speed * fScale;

		this.coreU.chargeW.value = Math.max( 0, 1 - tFlight / 0.12 );
		this.coreU.intensity.value = 1.15;

		if ( this._simAllowed && this.sim.active() ) {

			this.sim.setAmbient( [ 0, 0, 0 ] );
			this.sim.setFrameMotion( this.velWorld );
			const s0 = this._sources[ 0 ];
			s0.at[ 0 ] = 0; s0.at[ 1 ] = 0;
			s0.r[ 0 ] = D11_HEAD.source.r[ 0 ]; s0.r[ 1 ] = D11_HEAD.source.r[ 1 ];
			s0.fuel = D11_HEAD.source.fuel;
			s0.heat = D11_HEAD.source.heat;
			s0.soot = D11_HEAD.source.soot;
			s0.velocity[ 0 ] = D11_HEAD.flightJetX * fScale;
			s0.velocity[ 1 ] = 0;
			s0.noise = D11_HEAD.source.noise;
			s0.expand = 0.22;

			// 尾部剪切涡核激发源：激发卷涡并快速转烟，不把未燃燃料送进左侧海绵层
			const wobble = Math.sin( tFlight * 38 + this.shotIndex * 1.7 );
			const s1 = this._sources[ 1 ];
			s1.at[ 0 ] = - 0.14 * basisPreview.motionScale;
			s1.at[ 1 ] = 0.14 * wobble;
			s1.r[ 0 ] = 0.10; s1.r[ 1 ] = 0.10;
			s1.fuel = 0.65 * fScale;
			s1.heat = 0.45 * fScale;
			s1.soot = 0.36 * fScale;
			s1.velocity[ 0 ] = ( D11_HEAD.flightJetX * 1.15 ) * fScale;
			s1.velocity[ 1 ] = 3.8 * wobble * fScale;
			s1.noise = 0.85;
			s1.expand = 0;

			this.sim.setSources( [ s0, s1 ] );
			this._orientVelocity( this.director.camera, dt );
			this.sim.step( dt );
			this._emitRelayFromExits( this.slab.plume.exits(), dt, a );

		} else {

			this._orientVelocity( this.director.camera, dt );

		}

		// 跟随点光（越近目标略增，供命中平滑交接给爆燃）
		const ambScale = 1 - a.noon * ( 1 - D11_LIGHT.noonScale );
		const dimK = this.dimMode ? D11_DIM.light : Math.max( this.flashGrant, 0.25 );
		const curI = D11_LIGHT.headPeak * ( 0.85 + 0.20 * u ) * ambScale * dimK;
		this.lastLightIntensity = curI;
		if ( this.lightHandle && this.lightHandle.light ) {

			this.lightHandle.light.position.copy( this.pos );
			this.lightHandle.peak = curI;

		}

		this.embers.ps.emitter.position.copy( this.pos );
		this.embers.phase = this.dimMode ? 0.35 : 1.0;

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
		if ( this.coreMesh ) {

			this.coreMesh.geometry.dispose();
			this.coreMesh.material.dispose();

		}

		super.dispose();

	}

}

export function fluidFireballDef( {
	id = 'd11-fireball',
	blastId = 'd11-blast',
	fallbackId = 'd11-fallback-impact',
	scorchId = 'd11-scorch',
	backend = 'auto',
	residualProbe = false,
	maxPool = D11_HEAD.maxPool,
	preload = D11_HEAD.preload
} = {} ) {

	return {
		id,
		priority: PRIORITY.hit,
		maxPool,
		preload,
		tierMask: ALL_TIERS,
		flashes: [ 0.55 ],
		children: { blast: blastId, fallback: fallbackId, scorch: scorchId },
		layerList: [
			{ id: 'fluidSmoke', role: 'smoke', start: 0.08, life: 1.4, blend: 'normal', hdr: 0, parts: 'smokeMesh' },
			{ id: 'fluidFire', role: 'body', start: 0, life: 1.2, blend: 'normal', hdr: D11_HEAD.hdrMax, parts: 'fireMesh' },
			{ id: 'fireCore', role: 'core', start: 0, life: 1.2, blend: 'normal', hdr: D11_HEAD.hdrMax, parts: 'coreMesh' },
			{ id: 'relaySmoke', role: 'smoke', start: 0.25, life: 2.1, blend: 'normal', hdr: 0, parts: 'relay' },
			{ id: 'embers', role: 'sparks', start: 0.1, life: 1.2, blend: 'additive', hdr: 2.6, parts: 'embers' },
			{ id: 'headLight', role: 'light', start: 0, life: 1.2, blend: 'none', hdr: 0 }
		],
		factory: ( director, def ) => new FluidFireballInstance( director, def, { backend, residualProbe, blastId, fallbackId, scorchId } )
	};

}
