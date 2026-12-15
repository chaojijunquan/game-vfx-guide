// F04-fluid-blast.js —— F04 流体爆燃配方（世界系 copyFrom 交接 → 0.12 s 膨胀冲量 → 贴地 wall 翻卷火环 → 浮升蘑菇云 → 干净回收）。
//
// 依据 FLUID-DESIGN v1.6 §7.3 / §8 / §9.1 / §10 / §14.3 与 ART-D11。
// 约束：
//   - setMaterials 在 addMesh 之前调；运行中换材质只走 slab.swapMaterial(mesh, next)；
//   - onTier 只调 sim.setTier(tier) 并显式消费 { ok, reason, restarted }；
//   - 地面贴花与贴地尘环用 FrontSide + 世界高度淡出，无水平硬切线，严格守住 overdraw 4 / 3 / 2；
//   - 全部相对导入只上一级（../fluid/...），供 sync_examples.py 镜像自包含。
import {
	Mesh, PlaneGeometry, MeshBasicNodeMaterial, NormalBlending, FrontSide, DoubleSide, Vector3, Matrix4
} from 'three/webgpu';
import {
	Fn, float, vec3, vec4, uv, uniform, length, clamp, mix, smoothstep, pow, max, min, select
} from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { RENDER_ORDER } from '../shade-core.js';
import { fbm01 } from '../fx-nodes.js';
import { hashSeed, withNativeRandom } from '../rng.js';
import { burstSystem, additiveMaterial, gradient, curveKeys, ConeEmitter } from './K01-quarks.js';
import { FLUID_TIERS, FIRE_GLOW, wrapPi } from '../fluid/fluid-core.js';
import { createFluidSim } from '../fluid/fluid-sim.js';
import { FluidSlab } from '../fluid/fluid-billboard.js';
import {
	fluidFireMaterials, fluidDebugMaterial, smokeShade, fireRamp, rampUNode, sampleState,
	smokeLitNormal, edgeFade, obstacleFade, groundSoft
} from '../fluid/fluid-material.js';
import {
	D11_BEATS, D11_BLAST, D11_DIM, D11_LIGHT,
	blastImpulseAt, blastGroundJetsAt, blastCoreSourceAt, handoffLightIntensity, d11LayerVisible
} from './fireball-core.js';

const _CAM = new Vector3();
const _MAT = new Matrix4();
const _T = new Vector3();
const _B = new Vector3();
const _POS = new Vector3();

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

/** 命中瞬时起爆热核（0–0.18 s 无缝承接头热核并向外膨胀淡出，确保命中帧亮度与高亮不掉谷）。 */
function blastCoreMaterial( u ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd11-blast-core';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const rgba = Fn( () => {

		const p = uv().mul( 2 ).sub( 1 );
		const r = length( p );
		const n1 = fbm01( vec3( p.mul( 3.2 ), u.time.mul( 5.5 ).add( u.seed ) ), 2 );
		const d = r.add( n1.sub( 0.5 ).mul( 0.22 ) );
		const ball = float( 1 ).sub( smoothstep( 0.10, 0.72, d ) );
		const T = clamp( ball.mul( 2.65 ).mul( u.intensity ), 0, 3.0 );
		const front = smoothstep( FIRE_GLOW, FIRE_GLOW + 0.16, T );
		const thermal = fireRamp( rampUNode( T ) ).mul( pow( max( T, 0 ), 1.45 ) ).mul( u.gain );
		const peak = max( max( thermal.x, thermal.y ), thermal.z );
		const capped = thermal.mul( min( float( 1 ), u.hdrMax.div( max( peak, 1e-6 ) ) ) );
		const edge = float( 1 ).sub( smoothstep( 0.68, 1.0, r ) );
		return vec4( capped, front.mul( edge ).mul( u.opacity ) );

	} )();
	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

/** 贴地冲击尘环 / 火环足迹材质（FrontSide 单层程序化，无贴图，热前沿迅速冷却成尘土环）。 */
function groundDustRingMaterial( u ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd11-blast-ground-ring';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = FrontSide;
	m.toneMapped = true;
	m.fog = false;
	const rgba = Fn( () => {

		const p = uv().mul( 2 ).sub( 1 );
		const r = length( p );
		const n1 = fbm01( vec3( p.mul( 3.5 ), u.time.mul( 1.2 ).add( u.seed ) ), 2 );
		const n2 = fbm01( vec3( p.mul( 7.0 ).add( 5.3 ), u.time.mul( 1.8 ).add( u.seed ) ), 2 );
		const radius = u.radius;
		const width = u.width;
		const rn = r.add( n1.sub( 0.5 ).mul( 0.10 ) );
		const band = smoothstep( radius.sub( width ), radius.sub( width.mul( 0.25 ) ), rn )
			.mul( float( 1 ).sub( smoothstep( radius.sub( width.mul( 0.1 ) ), radius.add( width.mul( 0.35 ) ), rn ) ) );
		const outerCut = float( 1 ).sub( smoothstep( 0.84, 1.0, r ) );
		const wisp = mix( float( 0.55 ), float( 1.0 ), smoothstep( 0.15, 0.85, n1.mul( 0.6 ).add( n2.mul( 0.4 ) ) ) );
		const dustCol = mix( vec3( 0.18, 0.15, 0.13 ), vec3( 0.48, 0.42, 0.35 ), u.noon );
		const hotCol = vec3( 1.9, 0.85, 0.22 ).mul( u.warm );
		const rgb = mix( dustCol, hotCol, clamp( u.warm.mul( 0.85 ), 0, 1 ) );
		const a = band.mul( outerCut ).mul( wisp ).mul( u.alpha );
		return vec4( rgb, clamp( a, 0, 0.85 ) );

	} )();
	m.colorNode = vec4( rgba.xyz, 1 );
	m.opacityNode = rgba.w;
	return m;

}

/**
 * 爆燃三档共用单张合并火烟材质（严格复用核心 fireRamp + smokeShade，支持独立 uFireOn / uSmokeOn 开关）：
 * 1 层替代火+烟 2 层，使爆燃与贴地尘环、M15 焦痕、K01 接力烟团叠加时在 high/med/low 三档均稳守 overdraw 4/3/2。
 */
function combinedBlastMaterial( sim, baseU, uSmokeOn, uFireOn, uFade ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'd11-blast-combined';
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
		const fade = edgeFade( uvn ).mul( obstacleFade( n, uvn ) ).mul( groundSoft( baseU.groundY ) ).mul( uFade );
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

export class FluidBlastInstance extends VFXInstance {

	constructor( director, def, { backend = 'auto', residualProbe = false } = {} ) {

		super( director, def );
		this.hitPos = new Vector3();
		this.basePos = new Vector3();
		this.slabPos = new Vector3();
		this.lightPos = new Vector3();
		this.floorY = 0;
		this.hitLift = 1.25;
		this.t = 0;
		this.flashGrant = 1;
		this.dimMode = false;
		this.layerSet = null;
		this.debugView = false;
		this._simAllowed = false;
		this._spawnYaw = 0;
		this._embersFired = false;
		this.lightHandle = null;
		this.ambientInfo = resolveAmbient( director.ambientLight( 0.5 ) );

		const tierSpec = {
			high: Object.assign( {}, D11_BLAST.tiers.high ),
			med: Object.assign( {}, D11_BLAST.tiers.med ),
			low: Object.assign( {}, D11_BLAST.tiers.low )
		};
		this.sim = createFluidSim( director.renderer, {
			size: [ ...D11_BLAST.size ],
			anchor: 'bottom',
			mode: 'fixed',
			boundary: Object.assign( {}, D11_BLAST.boundary ),
			channels: 'fire',
			combustion: Object.assign( {}, D11_BLAST.combustion ),
			decay: Object.assign( {}, D11_BLAST.decay ),
			forces: Object.assign( {}, D11_BLAST.forces ),
			exit: Object.assign( {}, D11_BLAST.exit ),
			regrant: D11_BLAST.regrant,
			priority: 3,
			tier: director.tier,
			director,
			backend,
			residualProbe,
			...tierSpec
		} );
		this.slab = new FluidSlab( this.sim, {
			mode: 'fixed',
			anchor: 'bottom',
			anchorShift: null,
			plume: null,
			cap: false,
			renderer: director.renderer
		} );
		this.mats = fluidFireMaterials( this.sim, {
			hdrMax: D11_BLAST.hdrMax,
			gain: D11_BLAST.gain,
			tier: director.tier,
			ambient: { color: this.ambientInfo.color, noon: this.ambientInfo.noon },
			groundY: 0
		} );
		this.uFade = uniform( 1 );
		this.debugMat = fluidDebugMaterial( this.sim );
		this.uSmokeOn = uniform( 1 );
		this.uFireOn = uniform( 1 );
		this.combinedMat = combinedBlastMaterial( this.sim, this.mats.uniforms, this.uSmokeOn, this.uFireOn, this.uFade );
		this.slab.setMaterials( { smoke: this.mats.smoke, fire: this.combinedMat } );
		this.smokeMesh = this.addMesh( this.slab.smokeMesh, 0 );
		this.fireMesh = this.addMesh( this.slab.fireMesh, 1 );

		// 贴地冲击尘环 / 火环足迹（FrontSide，单层，无额外贴图）
		this.ringU = {
			time: uniform( 0 ),
			seed: uniform( 1 ),
			radius: uniform( 0.12 ),
			width: uniform( 0.22 ),
			warm: uniform( 1 ),
			alpha: uniform( 0.72 ),
			noon: uniform( this.ambientInfo.noon )
		};
		const rg = new PlaneGeometry( 3.2, 3.2 );
		rg.rotateX( - Math.PI / 2 );
		const rm = new Mesh( rg, groundDustRingMaterial( this.ringU ) );
		rm.name = 'd11-blast-ground-ring';
		rm.renderOrder = RENDER_ORDER.ground + 0.12;
		this.ringMesh = this.addMesh( rm, 0.5 );

		// 命中起爆瞬时热核（0–0.09 s 承接头核并外扩淡出，med 与地环错峰、low 关地环保 overdraw 4/3/2）
		this.coreU = {
			time: uniform( 0 ),
			seed: uniform( 1 ),
			intensity: uniform( 1.38 ),
			gain: uniform( 1.08 ),
			hdrMax: uniform( D11_BLAST.hdrMax ),
			opacity: uniform( 1 )
		};
		const cm = new Mesh( new PlaneGeometry( 0.84, 0.84 ), blastCoreMaterial( this.coreU ) );
		cm.name = 'd11-blast-core';
		cm.renderOrder = RENDER_ORDER.body + 1;
		cm.matrixAutoUpdate = false;
		cm.frustumCulled = false;
		this.coreMesh = this.addMesh( cm, 1 );

		// K01 爆燃火星余烬（high / med 开，low 关）
		const emberPs = burstSystem( {
			material: additiveMaterial( null, { emissive: 1 } ),
			shade: {
				shape: 'softDot',
				ramp: [ [ 0, 0xfff2c2 ], [ 0.4, 0xff8a20 ], [ 1, 0x551204 ] ],
				hdr: [ [ 0, 2.8 ], [ 0.5, 1.8 ], [ 1, 0 ] ]
			},
			life: [ 0.45, 1.05 ],
			speed: [ 2.2, 6.4 ],
			startSize: [ 0.026, 0.056 ],
			size: curveKeys( [ [ 0, 0.8 ], [ 0.15, 1.0 ], [ 0.75, 0.7 ], [ 1, 0.1 ] ] ),
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 0.7, 1, 0.85, 0.55, 0.9 ], [ 1, 0.8, 0.3, 0.1, 0 ] ] ),
			shape: new ConeEmitter( { radius: 0.32, angle: 1.05, thickness: 1 } ),
			force: [ 0, - 5.2, 0, 1 ],
			turbulence: { scale: 1.1, octaves: 2, strength: [ 1.6, 1.0, 1.6 ], timeScale: 1.2, seed: 37 },
			damp: 1.7,
			worldSpace: true,
			renderOrder: RENDER_ORDER.sparks
		} );
		emberPs.emitter.rotation.x = - Math.PI / 2;
		this.embers = this.addSystem( emberPs, { layer: 'sparks', baseBurst: D11_BLAST.tiers.high.embersBurst } );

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

	setDebugView( on ) {

		const next = !! on;
		if ( next === this.debugView ) return;
		this.debugView = next;
		this.slab.swapMaterial( this.fireMesh, next ? this.debugMat : this.combinedMat );
		this._applyVisibility();
		this._refreshBatches();

	}

	onTier( tier ) {

		const res = this.sim.setTier( tier );
		this._simAllowed = !! ( res && res.ok );
		this.mats.uniforms.front.value = FLUID_TIERS[ tier ].frontWidth;
		this._applyVisibility();
		return res;

	}

	_syncAmbient() {

		const a = resolveAmbient( this.director.ambientLight( 0.5 ) );
		this.ambientInfo = a;
		this.mats.uniforms.ambientColor.value.set( a.color[ 0 ], a.color[ 1 ], a.color[ 2 ] );
		this.mats.uniforms.noon.value = a.noon;
		this.ringU.noon.value = a.noon;
		const rf = this.director && this.director.reducedFlash;
		const dimScale = this.dimMode ? D11_DIM.fire : 1;
		// 起爆首帧平滑承接（0–0.05 s）、峰面积段压住近景高亮 ≤ 6%（0.06–0.28 s）、翻卷沸腾核保持亮金橙层次（≥ 0.32 s）
		const peakDip = 0.18 * sstep( 0.04, 0.14, this.t ) * ( 1 - sstep( 0.26, 0.44, this.t ) );
		const peakBoost = 1 + 0.72 * Math.exp( - this.t / 0.022 ) - peakDip + 0.12 * sstep( 0.32, 0.52, this.t );
		this.mats.uniforms.gain.value = D11_BLAST.gain * peakBoost * ( 1 + 0.14 * a.noon ) * dimScale;
		this.mats.uniforms.hdrMax.value = rf ? 1.50 : ( this.dimMode ? 1.40 : D11_BLAST.hdrMax );
		this.coreU.hdrMax.value = rf ? 1.48 : ( this.dimMode ? 1.38 : D11_BLAST.hdrMax );
		const lowHitBoost = ( this.director.tier === 'low' && this.t < 0.04 ) ? 1.50 : 1.0;
		this.coreU.gain.value = ( 1.08 + 0.16 * a.noon ) * lowHitBoost * ( this.dimMode ? D11_DIM.core : 1 );
		return a;

	}

	_applyVisibility() {

		const L = this.layerSet;
		const dbg = this.debugView;
		const active = this._simAllowed && this.sim.active();
		const showFire = d11LayerVisible( L, 'fire' );
		const showSmoke = d11LayerVisible( L, 'smoke' );
		this.uFireOn.value = showFire ? 1 : 0;
		this.uSmokeOn.value = showSmoke ? 1 : 0;
		this.fireMesh.visible = active && ( dbg || showFire || showSmoke );
		this.smokeMesh.visible = false;
		const coreAlive = active && this.t < 0.09 && this.coreU.opacity.value > 0.01;
		this.coreMesh.visible = coreAlive && ! dbg && d11LayerVisible( L, 'core' );
		const ringOnTier = this.director.tier !== 'low';
		const ringDelay = 0.09;
		const ringAlive = ringOnTier && active && this.t >= ringDelay && this.t < 1.15 && this.ringU.alpha.value > 0.005;
		this.ringMesh.visible = ringAlive && ! dbg && d11LayerVisible( L, 'ring' );
		this.embers.ps.emitter.visible = active && ! dbg && this.director.tier !== 'low' && d11LayerVisible( L, 'embers' );
		if ( this.lightHandle && ! d11LayerVisible( L, 'light' ) ) {

			this.lightHandle.peak = 0;
			if ( this.lightHandle.light ) this.lightHandle.light.intensity = 0;

		}

	}

	_syncCoreMatrix() {

		const lowScale = ( this.director.tier === 'low' && this.t < 0.04 ) ? 1.42 : 1.0;
		const s = ( 0.96 + 0.36 * sstep( 0, 0.09, this.t ) ) * lowScale;
		_T.copy( this.slab.T ).multiplyScalar( s );
		_B.copy( this.slab.B ).multiplyScalar( s );
		_MAT.makeBasis( _T, _B, this.slab.N );
		_POS.set( this.slabPos.x, this.floorY + this.hitLift, this.slabPos.z );
		_MAT.setPosition( _POS );
		this.coreMesh.matrix.copy( _MAT );
		this.coreMesh.matrixWorldNeedsUpdate = true;

	}

	_computeSlabPos() {

		// 沿水平朝向相机方向按距相机比例前移（中景 0.56 m / 近景 0.44 m），全高度清出靶柱与草靶且避免近景透视放大占屏
		this.slabPos.copy( this.basePos );
		if ( this.director && this.director.camera ) {

			this.director.camera.getWorldPosition( _CAM );
			const dx = _CAM.x - this.basePos.x;
			const dz = _CAM.z - this.basePos.z;
			const dl = Math.hypot( dx, dz );
			if ( dl > 1e-4 ) {

				const push = Math.min( 0.58, Math.max( 0.44, dl * 0.068 ) );
				this.slabPos.x += ( dx / dl ) * push;
				this.slabPos.z += ( dz / dl ) * push;

			}

		}

	}

	_applyExpandImpulse( t ) {

		const imp = blastImpulseAt( t );
		if ( ! imp ) return;
		const dimK = this.dimMode ? D11_DIM.fire : 1;
		const isFirst = t <= 1e-6;
		const stepFrac = isFirst ? 0.50 : 0.14;
		const rStep = isFirst ? imp.radius * 0.84 : imp.radius * ( 0.96 + 0.42 * ( t / D11_BLAST.impulse.duration ) );
		// 主膨胀爆心：命中首步与火球头同高（保持交接主轴夹角 << 20°），随后 0.017–0.12 s 平滑下沉与贴地射流贯通
		const u = Math.min( Math.max( t / D11_BLAST.impulse.duration, 0 ), 1 );
		const centerY = isFirst ? this.hitLift : Math.max( 0.68, this.hitLift - 0.30 * u );
		this.sim.impulse( {
			at: [ 0, centerY ],
			radius: rStep,
			velocity: [ 0.20, isFirst ? - 0.25 : - 0.90 ],
			expand: imp.expand * stepFrac,
			fuel: imp.fuel * stepFrac * 0.72 * dimK,
			heat: imp.heat * stepFrac * 0.86 * dimK,
			soot: 0.24 * stepFrac * 2.8
		} );
		// 对称贴地外扩射流：首步轻启防拉偏交接主轴，0.017–0.12 s 全力沿 bottom = wall 向两侧铺开火环
		const jets = blastGroundJetsAt( t, dimK * ( isFirst ? 0.25 : 1.0 ) );
		for ( let i = 0; i < jets.length; i ++ ) this.sim.impulse( jets[ i ] );

	}

	start( p = {} ) {

		this.group.position.set( 0, 0, 0 );
		this.group.quaternion.identity();
		if ( ! p.position ) throw new Error( `${this.def.id}：需要命中位置 position（Vector3）` );
		this.hitPos.copy( p.position );
		this.floorY = p.floorY ?? 0;
		this.basePos.set( this.hitPos.x, this.floorY, this.hitPos.z );
		this.hitLift = Math.min( Math.max( this.hitPos.y - this.floorY, 0.42 ), 1.48 );
		this.t = 0;
		this.flashGrant = p.flash ?? 1;
		this.dimMode = !! p.dim || this.flashGrant <= 0;
		this.layerSet = p.layerSet || ( Array.isArray( p.layers ) ? new Set( p.layers ) : null );
		this._embersFired = false;

		const acq = this.sim.acquire();
		this._simAllowed = !! ( acq && acq.ok && this.sim.active() );
		if ( p.outcome ) {

			p.outcome.granted = this._simAllowed;
			p.outcome.reason = acq ? acq.reason : 'budget';

		}

		if ( ! this._simAllowed ) {

			this._applyVisibility();
			return;

		}

		this.shotIndex = p.shotIndex ?? 0;
		const simSeed = hashSeed( this.director.seed, `${this.def.id}:${this.shotIndex}` );
		this.sim.reset( simSeed );
		this._computeSlabPos();
		this.slab.mode = 'fixed';
		this.slab.place( this.slabPos, this.director.camera );
		// 首启即同步当前相机仰角（dt=0 不推漂移），确保首次与任意次 seek 重放的 copyFrom 平面姿态逐位一致
		this.slab.orient( this.director.camera, 0 );
		this._spawnYaw = this.slab.yaw.yaw;

		// 世界系仿射重采样（含面内旋转与速度换基），无缝承接火球头形状与动量
		if ( p.headSim ) {

			this.sim.copyFrom( p.headSim, { map: 'world' } );

		}

		this.uFade.value = 1;
		this.mats.uniforms.front.value = FLUID_TIERS[ this.director.tier ].frontWidth;
		this.mats.uniforms.groundY.value = this.floorY;
		this._syncAmbient();
		if ( p.debugView !== undefined ) this.setDebugView( p.debugView );

		// 命中同一步注入首步膨胀冲量并推进 1 步，确保命中帧立即有火、零空帧、不掉暗
		this.sim.setAmbient( [ 0, 0, 0 ] );
		this.sim.setFrameMotion( [ 0, 0, 0 ] );
		this.sim.setSources( [] );
		this._applyExpandImpulse( 0 );
		this.sim.step( 1 / 60 );
		// 贴地火环低矮尘环：避免高亮过爆，贴合爆心底部展开
		this.ringMesh.position.set( this.basePos.x, this.floorY + 0.018, this.basePos.z );
		this.ringU.seed.value = ( simSeed % 997 ) + 1;
		this.ringU.time.value = 0;
		this.ringU.radius.value = 0.10;
		this.ringU.width.value = 0.16;
		this.ringU.warm.value = this.dimMode ? D11_DIM.ring : 0.72;
		this.ringU.alpha.value = this.dimMode ? 0.32 : 0.50;
		this.coreU.seed.value = ( simSeed % 997 ) + 1;
		this.coreU.time.value = 0;
		this.coreU.intensity.value = 1.38;
		this.coreU.opacity.value = 1.0;
		this._syncCoreMatrix();

		// 余烬发射器定位到爆心偏下
		this.embers.ps.emitter.position.set( this.hitPos.x, this.floorY + Math.max( 0.45, this.hitLift * 0.65 ), this.hitPos.z );

		// 光源无缝交接（继承头光强度起步，不掉暗）
		if ( this.lightHandle ) this.director.releaseLight( this.lightHandle );
		const handPos = p.handoffPos || this.hitPos;
		this.lightPos.set( handPos.x, Math.max( this.floorY + 0.4, handPos.y ), handPos.z );
		const lightI = handoffLightIntensity( p.handoffLight || 0, D11_LIGHT.blastPeak, this.flashGrant, this.ambientInfo.noon );
		this.lightHandle = this.director.light( {
			position: this.lightPos,
			color: 0xff943e,
			intensity: lightI,
			distance: D11_LIGHT.distance,
			follow: this.lightPos,
			env: { attack: 0, hold: 0.08, release: D11_LIGHT.releaseS, releaseEase: 'outQuad' }
		} );

		// 地面焦痕子特效（M15，复用 D1 scorchDecalDef）
		if ( p.scorchId && this.director.defs && this.director.defs.has( p.scorchId ) ) {

			this.director.spawn( p.scorchId, {
				position: this.basePos,
				floorY: this.floorY,
				power: this.power
			} );

		}

		this._applyVisibility();

	}

	update( ldt ) {

		if ( ! this._simAllowed ) return false;
		const dt = typeof ldt === 'number' ? ldt : ( ldt && ldt.core ) || ( 1 / 60 );
		const dtSparks = typeof ldt === 'number' ? ldt : ( ldt && ldt.sparks !== undefined ? ldt.sparks : dt );
		this.t += dt;
		if ( this.t >= D11_BEATS.blastLife ) return false;

		this._syncAmbient();

		// §7.3 fixed → 相机转过 > 35° 后切 yaw 慢转
		if ( this.director.camera && this.slab.mode === 'fixed' ) {

			this.director.camera.getWorldPosition( _CAM );
			const curAz = Math.atan2( _CAM.x - this.basePos.x, _CAM.z - this.basePos.z );
			if ( Math.abs( wrapPi( curAz - this._spawnYaw ) ) > D11_BLAST.yawUnlockDeg * Math.PI / 180 ) {

				this.slab.mode = 'yaw';

			}

		}

		this._computeSlabPos();
		this.slab.setPosition( this.slabPos );
		this.slab.orient( this.director.camera, dt );

		// 0–0.12 s 膨胀冲量 + 对称贴地射流；0.10–0.66 s 中央偏上温和浮升热核源（防中轴劈空、收束完整蘑菇柱）
		const dimK = this.dimMode ? D11_DIM.fire : 1;
		const coreSrc = blastCoreSourceAt( this.t, dimK );
		this.sim.setSources( coreSrc ? [ coreSrc ] : [] );
		this._applyExpandImpulse( this.t );
		this.sim.step( dt );

		// 尾段平滑淡出（1.72–2.24 s），回收前清零确保无残雾
		this.uFade.value = 1 - sstep( D11_BLAST.fadeOutStart, D11_BLAST.fadeOutEnd, this.t );
		this.coreU.time.value = this.t;
		this.coreU.opacity.value = 1 - sstep( 0.015, 0.088, this.t );
		this.coreU.intensity.value = 1.38 * ( 1 - 0.42 * sstep( 0, 0.088, this.t ) );
		this._syncCoreMatrix();

		// 贴地尘环扩张：r ∝ x^0.48，热前沿 0.25 s 内冷却为暖灰尘环
		const ru = Math.min( this.t / 1.05, 1 );
		this.ringU.time.value = this.t;
		this.ringU.radius.value = 0.14 + 0.72 * Math.pow( ru, 0.48 );
		this.ringU.width.value = 0.20 - 0.10 * ru;
		this.ringU.warm.value = Math.exp( - this.t / 0.15 ) * ( this.dimMode ? D11_DIM.ring : 0.60 );
		this.ringU.alpha.value = ( 1 - sstep( 0.40, 1.0, ru ) ) * ( this.dimMode ? 0.30 : 0.48 ) * ( 1 - 0.30 * this.ambientInfo.noon );

		// 余烬在顿帧放开后一次性爆发
		if ( ! this._embersFired && dtSparks > 0 && this.director.tier !== 'low' ) {

			this._embersFired = true;
			if ( ! this.dimMode ) this.fire( this.embers );

		}

		// 点光随蘑菇火云缓慢抬升
		if ( this.lightHandle ) {

			const rise = sstep( 0, 0.85, this.t );
			this.lightPos.set( this.basePos.x, this.floorY + this.hitLift + 0.75 * rise, this.basePos.z );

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
		if ( this.combinedMat ) this.combinedMat.dispose();
		if ( this.ringMesh ) {

			this.ringMesh.geometry.dispose();
			this.ringMesh.material.dispose();

		}

		if ( this.coreMesh ) {

			this.coreMesh.geometry.dispose();
			this.coreMesh.material.dispose();

		}

		super.dispose();

	}

}

export function fluidBlastDef( {
	id = 'd11-blast',
	backend = 'auto',
	residualProbe = false,
	maxPool = D11_BLAST.maxPool,
	preload = D11_BLAST.preload
} = {} ) {

	return {
		id,
		priority: PRIORITY.hit,
		maxPool,
		preload,
		tierMask: ALL_TIERS,
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		layerList: [
			{ id: 'blastSmoke', role: 'smoke', start: 0.04, life: D11_BEATS.blastLife, blend: 'normal', hdr: 0, parts: 'smokeMesh' },
			{ id: 'blastFire', role: 'body', start: 0, life: D11_BEATS.blastLife, blend: 'normal', hdr: D11_BLAST.hdrMax, parts: 'fireMesh' },
			{ id: 'groundRing', role: 'ground', start: 0, life: 1.15, blend: 'normal', hdr: 1.6, parts: 'ringMesh' },
			{ id: 'blastEmbers', role: 'sparks', start: 0.02, life: 1.1, blend: 'additive', hdr: 2.8, parts: 'embers' },
			{ id: 'blastLight', role: 'light', start: 0, life: 1.15, blend: 'none', hdr: 0 }
		],
		factory: ( director, def ) => new FluidBlastInstance( director, def, { backend, residualProbe } )
	};

}
