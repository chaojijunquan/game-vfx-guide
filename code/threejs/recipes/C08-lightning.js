// C08-lightning.js —— D12 天雷主配方（ART-D12 · FLUID-DESIGN §14.4：N12 预警 + N1 命中 + N13 焦痕冷却，S8 暗黑 thunder）。
// 封装 bolt.js 单几何体树形条带（主干 64 段 + 中点位移分叉，三层宽一次绘制）+ 阶梯先导 + 峰值保持/余辉/断珠 +
// 贴地电弧（连续爬动 + 交叉淡化换形 ≤ 4 Hz）+ Lichtenberg 焦痕（C09 地裂递归思路，程序化自绘，4.5 s 冷却）+
// K01 熔溅火花 / 碎屑 / 冲击尘环 + BoltFlashGate + requestDim 压暗 + LIGHT_DELTA_CAP 照度上限。
// 电离烟是独立的 F05 配方（本文件不 import 流体核心）；?layers= 只改 visible 与光强，发射与随机流照常。
import { Mesh, PlaneGeometry, MeshBasicNodeMaterial, NormalBlending, AdditiveBlending, DoubleSide, Vector3, Matrix4 } from 'three/webgpu';
import { uv, vec3, vec4, float, uniform, length, smoothstep, atan, cos, sin, exp } from 'three/tsl';
import { VFXInstance } from '../director.js';
import { PRIORITY, ALL_TIERS } from '../director-core.js';
import { RENDER_ORDER } from '../shade-core.js';
import { fbm01 } from '../fx-nodes.js';
import { hashSeed } from '../rng.js';
import { rateSystem, additiveMaterial, premultMaterial, gradient, curveKeys, SphereEmitter, ConeEmitter, RenderMode } from './K01-quarks.js';
import { createBoltMesh, updateRibbons } from './bolt.js';
import {
	D12_CYCLE, D12_BEATS, D12_TIERS,
	makeBoltTree, selectBoltBranches, boltEnvelope, leaderProgress,
	arcCrawlPhase, arcCrossfade, boltFlashGate, dimmedCastParams, clampLightDelta,
	layerVisible, MIN_LINE_PX
} from './bolt-core.js';

const _MAT = new Matrix4();
const _PT = new Vector3();

/** 预警云层：暗紫程序化云团（普通混合、低发光，不抢主击焦点）。 */
function cloudMaterial( uOp, uSeed ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd12-cloud';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = NormalBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const q = uv();
	const p = q.mul( 2 ).sub( 1 );
	const r = length( p );
	const n = fbm01( vec3( q.x.mul( 3.1 ), q.y.mul( 2.2 ), uSeed ), 3 );
	const body = float( 1 ).sub( smoothstep( 0.25, 1.0, r.add( n.sub( 0.5 ).mul( 0.35 ) ) ) );
	const glow = fbm01( vec3( q.x.mul( 5.2 ).add( 9.0 ), q.y.mul( 4.4 ), uSeed.add( 3.0 ) ), 2 );
	m.colorNode = vec4( vec3( 0.16, 0.10, 0.30 ).add( vec3( 0.30, 0.16, 0.62 ).mul( glow.mul( 0.55 ) ) ), 1 );
	m.opacityNode = body.mul( uOp );
	return m;

}

/** ≤0.12 s：柔和爆闪核 + 噪声啃碎的外扩波纹 + 不对称电击芒刺。 */
function impactMaterial( uOp, uAge, uSeed ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd12-impact-noise';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = AdditiveBlending;
	m.side = DoubleSide;
	m.toneMapped = true;
	m.fog = false;
	const p = uv().mul( 2 ).sub( 1 );
	const r = length( p ), a = atan( p.y, p.x );
	const n = fbm01( vec3( cos( a ).mul( 2.4 ).add( uSeed ), sin( a ).mul( 2.4 ), uAge.mul( 0.7 ).add( uSeed ) ), 3 );
	const radial = uAge.mul( 0.82 ).add( 0.06 );
	const rq = r.sub( radial ).add( n.sub( 0.5 ).mul( 0.18 ) );
	const wave = exp( rq.mul( rq ).mul( - 180 ) ).mul( smoothstep( 0.18, 0.72, n ) );
	const core = exp( r.mul( r ).mul( - 24 ) ).mul( float( 1 ).sub( uAge ) );
	const sn = fbm01( vec3( cos( a ).mul( 5.3 ), sin( a ).mul( 5.3 ), uSeed.add( 7 ) ), 2 );
	const spikes = smoothstep( 0.58, 0.82, sn )
		.mul( float( 1 ).sub( smoothstep( 0.16, 0.82, r ) ) )
		.mul( smoothstep( 0.035, 0.10, r ) ).mul( float( 1 ).sub( uAge.mul( 0.6 ) ) );
	const energy = core.mul( 1.3 ).add( wave.mul( 0.8 ) ).add( spikes.mul( 0.45 ) ).mul( uOp );
	m.colorNode = vec4( vec3( 0.52, 0.62, 1.0 ).mul( energy.mul( 0.55 ) ), 1 );
	m.opacityNode = energy.mul( 0.5 );
	return m;

}

/** 地面电弧 / 焦痕折线（确定性，只在换发时重建数组，不建 three 对象）。 */
function groundArcs( rnd, count, len ) {

	const out = [];
	for ( let i = 0; i < count; i ++ ) {

		const ang = rnd() * Math.PI * 2;
		const L = len * ( 0.7 + rnd() * 0.6 );
		const pts = [ [ 0, 0.015, 0 ] ];
		const segs = 10;
		for ( let s = 1; s <= segs; s ++ ) {

			const u = s / segs;
			const wig = ( rnd() * 2 - 1 ) * 0.16;
			pts.push( [ Math.cos( ang ) * L * u + wig * u, 0.015, Math.sin( ang ) * L * u + ( rnd() * 2 - 1 ) * 0.16 * u ] );

		}
		out.push( pts );

	}
	return out;

}

/** Lichtenberg 焦痕：从命中点放射的树枝状发光裂纹（主裂 8 条 + 各 2 条细分叉）。 */
function lichtenberg( rnd ) {

	const main = groundArcs( rnd, 8, 1.35 ).map( ( p ) => p.slice( 2 ) );
	const all = main.map( ( p ) => ( { points: p, widthScale: 1, brightScale: 1 } ) );
	for ( const p of main ) {

		for ( let j = 0; j < 2; j ++ ) {

			const at = 3 + Math.floor( rnd() * 4 );
			const base = p[ Math.min( at, p.length - 2 ) ];
			const ang = rnd() * Math.PI * 2;
			const L = 0.28 + rnd() * 0.35;
			const pts = [ [ base[ 0 ], 0.014, base[ 2 ] ] ];
			for ( let s = 1; s <= 5; s ++ ) {

				const u = s / 5;
				pts.push( [ base[ 0 ] + Math.cos( ang ) * L * u + ( rnd() * 2 - 1 ) * 0.05, 0.014, base[ 2 ] + Math.sin( ang ) * L * u + ( rnd() * 2 - 1 ) * 0.05 ] );

			}
			all.push( { points: pts.slice( 1 ), widthScale: 0.5, brightScale: 0.55 } );

		}

	}
	return all;

}

export class LightningInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.pos = new Vector3();
		this.simCamera = director.camera;
		this.bornAt = 0;
		this.castIndex = 0;
		this.layerSet = null;
		this._castK = - 1;
		this._lastT = 0;
		this._tree = null;
		this._polys = [];
		this._arcA = [];
		this._arcB = [];
		this._scorch = [];
		this._granted = true;
		this._dim = dimmedCastParams( { granted: true } );
		this._flashGrant = 0;
		this._lightDelta = 0;
		this._branchCount = 0;
		this._minLinePx = MIN_LINE_PX;
		this._castCount = 0;
		this._rejectCount = 0;
		this._lastGrantT = - 100;
		this.lightHandle = null;

		this.uCloudOp = uniform( 0 );
		this.uCloudSeed = uniform( ( hashSeed( director.seed, def.id ) % 97 ) + 1 );
		this.boltMesh = this.addMesh( createBoltMesh( { name: 'd12-bolt', hdr: 0.3, profile: true } ), 1 );
		this.arcMeshA = this.addMesh( createBoltMesh( { name: 'd12-arcs-a', hdr: 1.6, profile: true } ), 1 );
		this.arcMeshB = this.addMesh( createBoltMesh( { name: 'd12-arcs-b', hdr: 1.6, profile: true } ), 1 );
		this.scorchMesh = this.addMesh( createBoltMesh( { name: 'd12-scorch', hdr: 1.8 } ), 1 );
		this.scorchBaseMesh = this.addMesh( createBoltMesh( { name: 'd12-scorch-char', hdr: 1 } ), 0 );
		this.scorchBaseMesh.material.blending = NormalBlending;
		this.scorchBaseMesh.renderOrder = RENDER_ORDER.ground;
		this.uImpactOp = uniform( 0 );
		this.uImpactAge = uniform( 0 );
		this.uImpactSeed = uniform( 1 );
		this.impactMesh = this.addMesh( new Mesh( new PlaneGeometry( 3.2, 3.2 ), impactMaterial( this.uImpactOp, this.uImpactAge, this.uImpactSeed ) ), 1 );
		this.impactMesh.rotation.x = - Math.PI / 2;
		this.impactMesh.renderOrder = RENDER_ORDER.flash;
		this.impactMesh.visible = false;
		const cm = new Mesh( new PlaneGeometry( 2.8, 1.3 ), cloudMaterial( this.uCloudOp, this.uCloudSeed ) );
		cm.name = 'd12-cloud';
		cm.renderOrder = RENDER_ORDER.smoke;
		this.cloudMesh = this.addMesh( cm, 0 );

		// K01 熔溅火花（蓝白 → 紫 → 暗，HDR 2.2 起步随寿命降温）
		const sparkPs = rateSystem( {
			material: additiveMaterial( null, { emissive: 1 } ),
			shade: {
				shape: 'softDot',
				ramp: [ [ 0, 0xf6f4ff ], [ 0.4, 0x8f7bff ], [ 1, 0x2a1450 ] ],
				hdr: [ [ 0, 2.2 ], [ 0.5, 1.4 ], [ 1, 0 ] ]
			},
			life: [ 0.30, 0.75 ], speed: [ 5.5, 9.5 ], startSize: [ 0.018, 0.035 ],
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: 0.025 },
			size: curveKeys( [ [ 0, 1 ], [ 0.7, 0.7 ], [ 1, 0.1 ] ] ),
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 1, 0.5, 0.4, 0.8, 0 ] ] ),
			shape: new SphereEmitter( { radius: 0.16, thickness: 1 } ),
			force: [ 0, - 7.5, 0, 1 ], damp: 1.6,
			worldSpace: true, renderOrder: RENDER_ORDER.sparks
		} );
		this.sparks = this.addSystem( sparkPs, { layer: 'sparks', baseRate: 0, onFloor: { bounce: 0.22, friction: 0.7 } } );

		// K01 碎屑（暗色实体感小点，普通落地）
		const debrisPs = rateSystem( {
			material: premultMaterial( null, { emissive: 0 } ),
			shade: { shape: 'softDot', ramp: [ [ 0, 0x6a5a52 ], [ 1, 0x201812 ] ], hdr: [ [ 0, 0.2 ], [ 1, 0 ] ] },
			life: [ 0.5, 1.1 ], speed: [ 2.2, 4.4 ], startSize: [ 0.03, 0.065 ],
			shape: new SphereEmitter( { radius: 0.08, thickness: 0 } ),
			force: [ 0, - 9.0, 0, 1 ], damp: 0.8,
			worldSpace: true, renderOrder: RENDER_ORDER.sparks
		} );
		this.debris = this.addSystem( debrisPs, { layer: 'debris', baseRate: 0, onFloor: { bounce: 0.18, friction: 0.55 } } );

		// 冲击尘环（普通混合暗灰软点，沿地面径向）
		const dustPs = rateSystem( {
			material: premultMaterial( null, { emissive: 0 } ),
			shade: { shape: 'softDot', ramp: [ [ 0, 0x4a4442 ], [ 1, 0x141212 ] ], hdr: [ [ 0, 0.35 ], [ 1, 0 ] ] },
			life: [ 0.6, 1.2 ], speed: [ 1.6, 2.6 ], startSize: [ 0.10, 0.22 ],
			size: curveKeys( [ [ 0, 0.5 ], [ 1, 1.6 ] ] ),
			color: gradient( [ [ 0, 1, 1, 1, 0.55 ], [ 1, 1, 1, 1, 0 ] ] ),
			shape: new ConeEmitter( { radius: 0.35, angle: 0.12, thickness: 1 } ),
			force: [ 0, 0.4, 0, 1 ], damp: 1.8,
			worldSpace: true, renderOrder: RENDER_ORDER.smoke
		} );
		dustPs.emitter.rotation.x = - Math.PI / 2;
		this.dust = this.addSystem( dustPs, { layer: 'dust', baseRate: 0 } );

	}

	get emitCounts() {

		return { sparks: this.sparks.ps.particleNum, debris: this.debris.ps.particleNum, dust: this.dust.ps.particleNum };

	}

	setLayerSet( set ) {

		this.layerSet = set || null;
		this._applyVisibility();

	}

	onWarm() {}

	start( params = {} ) {

		if ( params.position ) this.pos.copy( params.position );
		else if ( params.anchor ) this.pos.copy( params.anchor );
		this.simCamera = params.simCamera || this.director.camera;
		this.bornAt = Number.isFinite( params.bornAt ) ? params.bornAt : this.director.time;
		this.castIndex = params.castIndex || 0;
		this.layerSet = params.layerSet || ( Array.isArray( params.layers ) ? new Set( params.layers ) : null );
		this._castK = - 1;
		this._lastT = this.bornAt;
		this._castCount = 0;
		this._rejectCount = 0;
		this._lastGrantT = - 100;
		this._lightDelta = 0;
		if ( this.lightHandle ) this.director.releaseLight( this.lightHandle );
		this.lightHandle = this.director.light( {
			position: this.pos, color: 0x8f7bff, intensity: 0, rise: 0.001, decay: Infinity, distance: 3.2
		} );
		this._applyVisibility();

	}

	_beginCast( k, t0 ) {

		this._castK = k;
		const seed = ( hashSeed( this.director.seed, this.def.id ) + k * 7919 ) >>> 0;
		this.uImpactSeed.value = ( seed % 89 ) + 1;
		this._tree = makeBoltTree( seed, { target: [ this.pos.x, this.pos.y + 0.06, this.pos.z ], top: [ this.pos.x + 0.12, this.pos.y + 7.2, this.pos.z ] } );
		this._polys = [ { points: this._tree.trunk, widthScale: 1, brightScale: 1, taper: false } ];
		const chosen = selectBoltBranches( this._tree, this.director.tier );
		let count = 0;
		for ( const b of chosen ) {

			const startFrac = Math.min( 1, Math.max( 0, ( this.pos.y + 7.2 - b.points[ 0 ][ 1 ] ) / 7.14 ) );
			this._polys.push( { points: b.points, widthScale: b.widthScale, brightScale: b.brightScale, taper: true, startFrac } );
			count ++;

		}
		this._branchCount = count;
		const gate = boltFlashGate( this.director );
		this._granted = gate.admits( t0, D12_BEATS.hit, this );
		if ( this._granted ) {

			gate.grant( t0, D12_BEATS.hit, this );
			this._lastGrantT = t0 + D12_BEATS.hit;

		} else {

			this._rejectCount ++;

		}
		this._castCount ++;
		this._flashGrant = 0;
		if ( this._granted && typeof this.director.requestFlash === 'function' ) {

			const g = Number( this.director.requestFlash( 1.0 ) );
			this._flashGrant = Number.isFinite( g ) && g > 0 ? Math.min( g, 1 ) : 0;

		}
		this._effectiveGranted = !! ( this._granted && this._flashGrant > 0 );
		this._dim = dimmedCastParams( { granted: this._effectiveGranted, tier: this.director.tier } );
		// 预警压暗（上限 0.35 内 0.32；attack 0.4 / hold 0.6 / release 0.6）
		if ( typeof this.director.requestDim === 'function' ) {

			this.director.requestDim( 0.32, { attack: 0.4, hold: 0.6, release: 0.6 } );

		}
		// 地面电弧两副形状（交叉淡化）与 Lichtenberg 焦痕（本发）
		const rnd = ( () => { let s = seed ^ 0x51ab; return () => { s = ( Math.imul( s, 1664525 ) + 1013904223 ) >>> 0; return s / 4294967296; }; } )();
		this._arcA = groundArcs( rnd, 3, 0.95 ).map( ( p ) => ( { points: p.slice( 2 ), widthScale: 0.35, brightScale: 1 } ) );
		this._arcB = groundArcs( rnd, 3, 0.95 ).map( ( p ) => ( { points: p.slice( 2 ), widthScale: 0.35, brightScale: 1 } ) );
		this._scorch = lichtenberg( rnd );
		if ( this.director.tier !== 'high' ) this._scorch = this._scorch.slice( 0, 8 );
		if ( this.director.tier === 'low' ) this._scorch = this._scorch.map( ( pl ) => ( { ...pl, points: pl.points.slice( 2 ) } ) );

	}

	_hitBurst() {

		const hitPoint = _PT.set( this.pos.x, this.pos.y + 0.05, this.pos.z );
		this.director.emitHit( this, { point: hitPoint, power: 1, role: 'final', shake: 0.35, hitStop: 0.06 * ( this.director.reducedMotion ? 0.25 : 1 ) } );
		const rf = this.director.reducedFlash ? 0.5 : 1;
		if ( this._dim.sparks > 0 ) {

			const n = Math.max( 1, Math.round( this._dim.sparks * rf * this._flashGrant ) );
			for ( let i = 0; i < n; i ++ ) {

				_MAT.makeTranslation( this.pos.x, this.pos.y + 0.08, this.pos.z );
				this.sparks.ps.spawn( 1, this.sparks.ps.emissionState, _MAT );

			}

		}
		const debrisN = Math.max( 4, Math.round( D12_TIERS[ this.director.tier ].sparks / 3 ) );
		for ( let i = 0; i < debrisN; i ++ ) {

			_MAT.makeTranslation( this.pos.x, this.pos.y + 0.06, this.pos.z );
			this.debris.ps.spawn( 1, this.debris.ps.emissionState, _MAT );

		}
		for ( let i = 0; i < 10; i ++ ) {

			_MAT.makeTranslation( this.pos.x, this.pos.y + 0.05, this.pos.z );
			this.dust.ps.spawn( 1, this.dust.ps.emissionState, _MAT );

		}

	}

	update( ldt ) {

		const dt = typeof ldt === 'number' ? ldt : ( ldt && ldt.h ) || ( 1 / 60 );
		const t = this.director.time + dt;
		if ( this._castK < 0 ) this._beginCast( this.castIndex, this.bornAt );
		const lt = t - this.bornAt;
		const hitT = this.bornAt + D12_BEATS.hit - 1e-6;
		if ( this._lastT < hitT && t >= hitT ) this._hitBurst();
		this._lastT = t;

		const rf = !! this.director.reducedFlash;
		const env = boltEnvelope( lt, { reducedFlash: rf, granted: this._effectiveGranted } );
		this._phase = env.phase;
		const flashScale = this._effectiveGranted ? this._flashGrant : 1; // 被 requestFlash 压份额时按比例暗画
		const inten = env.intensity * flashScale;
		const cam = this.simCamera;
		const dist = Math.max( 1, cam.position.distanceTo( this.pos ) );
		const ppm = 720 / ( 2 * dist * Math.tan( ( cam.fov || 40 ) * Math.PI / 360 ) );
		// 主通道：阶梯先导只画前段；峰值保持与余辉全树；断珠期断珠
		const leader = env.phase === 'leader' ? leaderProgress( lt ) : null;
		const color = env.color;
		const tierWidth = this.director.tier === 'high' ? 1 : this.director.tier === 'med' ? 0.7 : 0.45;
		const drawPolys = this._polys;
		updateRibbons( this.boltMesh, drawPolys, {
			camera: cam, intensity: inten, widthScale: env.widthScale * tierWidth, color,
			ppm, leaderFrac: leader, beads: env.phase === 'beads',
			layers: 3, alpha: env.alpha
		} );
		this._minLinePx = this.boltMesh.userData.lineMetrics.minPx;
		this._rawMinLinePx = this.boltMesh.userData.lineMetrics.rawMinPx;
		this._lineFoldGain = this.boltMesh.userData.lineMetrics.foldGain;

		// 预警云层（0–0.9 渐显，主击后迅速退去）
		const cloudOp = lt < D12_BEATS.leaderStart
			? Math.min( 0.85, lt / 0.45 ) * 0.85
			: lt < D12_BEATS.hit ? 0.9 : Math.max( 0, 0.9 - ( t - hitT ) * 2.2 );
		this.uCloudOp.value = cloudOp * ( this._granted ? 1 : 0.5 );
		this.cloudMesh.position.set( this.pos.x, this.pos.y + 4.4, this.pos.z );
		this.cloudMesh.quaternion.copy( cam.quaternion );

		// 贴地电弧：预警期 + 命中后 1.2 s 爬一会儿；连续爬动 + 交叉淡化（两副形状各一幅条带，各 1 次绘制）
		const arcOn = ( lt >= 0 && lt < D12_BEATS.hit ) || ( t >= hitT && t < hitT + 1.2 );
		const arcInt = ( arcOn ? ( lt < D12_BEATS.hit ? 0.35 + 0.4 * ( lt / D12_BEATS.hit ) : 0.6 * Math.max( 0, 1 - ( t - hitT ) / 1.2 ) ) : 0 ) * 0.22;
		const cf = arcCrossfade( arcCrawlPhase( t, { reducedFlash: rf } ) / 0.9 );
		const arcCol = [ 0.62, 0.55, 1.0 ];
		const off = [ this.pos.x, this.pos.y, this.pos.z ];
		const shift = ( polys, phase ) => polys.map( ( pl ) => ( {
			points: pl.points.map( ( p, i ) => [ p[ 0 ] + off[ 0 ] + Math.sin( phase + i * 0.9 ) * 0.05, p[ 1 ] + off[ 1 ], p[ 2 ] + off[ 2 ] + Math.cos( phase * 0.8 + i * 0.7 ) * 0.05 ] ),
			widthScale: pl.widthScale, brightScale: pl.brightScale
		} ) );
		updateRibbons( this.arcMeshA, shift( this._arcA, arcCrawlPhase( t, { reducedFlash: rf } ) ), {
			camera: cam, intensity: ( this.director.tier === 'low' && t >= hitT && t < hitT + 0.12 ? 0 : arcInt * cf.a * this._dim.channelScale * flashScale ), widthScale: 0.22, color: arcCol, ppm, layers: 3, alpha: 0.8
		} );
		updateRibbons( this.arcMeshB, shift( this._arcB, arcCrawlPhase( t, { reducedFlash: rf } ) + 1.7 ), {
			camera: cam, intensity: ( this.director.tier !== 'high' && t >= hitT && t < hitT + 0.12 ? 0 : arcInt * cf.b * this._dim.channelScale * flashScale ), widthScale: 0.22, color: arcCol, ppm, layers: 3, alpha: 0.8
		} );

		// 冲击星芒 / 环 ≤0.12 s；焦痕先避开冲击帧，再以暗炭底 + 暖色裂芯分层冷却。
		const scAge = t - hitT;
		const impactOp = scAge >= 0 && scAge < 0.12 ? ( 1 - scAge / 0.12 ) * flashScale * this._dim.channelScale : 0;
		this.uImpactOp.value = impactOp;
		this.uImpactAge.value = Math.min( 1, Math.max( 0, scAge / 0.12 ) );
		this._impactActive = impactOp > 1e-3;
		this.impactMesh.position.set( this.pos.x, this.pos.y + 0.03, this.pos.z );
		this.impactMesh.visible = impactOp > 1e-3 && this.director.tier !== 'low' && layerVisible( this.layerSet, 'sparks' );
		const scorchOn = scAge >= 0.12 && scAge < D12_BEATS.scorchLife && ! ( this.director.tier === 'low' && arcOn );
		if ( scorchOn ) {

			const u = scAge / D12_BEATS.scorchLife;
			const heat = 1.1 * Math.exp( - scAge / 1.2 );
			const polys = this._scorch.map( ( pl ) => ( {
				points: pl.points.map( ( p ) => [ p[ 0 ] + off[ 0 ], p[ 1 ] + off[ 1 ], p[ 2 ] + off[ 2 ] ] ),
				widthScale: pl.widthScale, brightScale: pl.brightScale
			} ) );
			updateRibbons( this.scorchBaseMesh, polys, {
				camera: cam, intensity: 1, widthScale: 0.07, color: [ 0.035, 0.022, 0.028 ], ppm, layers: 1, alpha: 0.78 * ( 1 - u * 0.35 )
			} );
			if ( this.director.tier !== 'low' && scAge >= 0.12 ) {

				const scCol = [ 1.0 * heat + 0.10, 0.45 * heat + 0.03, 0.12 * heat + 0.02 ];
				updateRibbons( this.scorchMesh, polys, {
					camera: cam, intensity: ( 0.85 * heat + 0.08 * ( 1 - u ) ) * flashScale * this._dim.channelScale,
					widthScale: 0.075, color: scCol, ppm, layers: 1, alpha: 0.85 * ( 1 - u * u )
				} );

			} else this.scorchMesh.visible = false;

		} else {

			this.scorchMesh.visible = false;
			this.scorchBaseMesh.visible = false;

		}

		// 照度上限：任何地面块抬升 ≤ LIGHT_DELTA_CAP 0.07（raw 0.09 经 clampLightDelta 封顶）
		this._lightDelta = Math.min( 0.012, clampLightDelta( 0.09 * inten * this._dim.light ) );
		if ( this.lightHandle ) {

			this.lightHandle.peak = this._lightDelta * ( layerVisible( this.layerSet, 'light' ) ? 1 : 0 );
			this.lightHandle.light.position.set( this.pos.x, this.pos.y + 0.6, this.pos.z );

		}

		this._applyVisibility();
		return lt < D12_CYCLE;

	}

	_applyVisibility() {

		const L = this.layerSet;
		this.boltMesh.visible = this.boltMesh.visible && layerVisible( L, 'bolt' );
		this.arcMeshA.visible = this.arcMeshA.visible && layerVisible( L, 'arcs' );
		this.arcMeshB.visible = this.arcMeshB.visible && layerVisible( L, 'arcs' );
		this.scorchMesh.visible = this.scorchMesh.visible && layerVisible( L, 'scorch' );
		this.scorchBaseMesh.visible = this.scorchBaseMesh.visible && layerVisible( L, 'scorch' );
		this.cloudMesh.visible = this.uCloudOp.value > 1e-3 && layerVisible( L, 'cloud' );
		this.sparks.ps.emitter.visible = layerVisible( L, 'sparks' ) && ! ( this.director.tier !== 'high' && this._impactActive );
		this.debris.ps.emitter.visible = layerVisible( L, 'debris' );
		this.dust.ps.emitter.visible = layerVisible( L, 'dust' );

	}

	onHide() {

		if ( this.lightHandle ) {

			this.director.releaseLight( this.lightHandle );
			this.lightHandle = null;

		}

	}

	dispose() {

		if ( this.lightHandle ) {

			this.director.releaseLight( this.lightHandle );
			this.lightHandle = null;

		}
		for ( const m of [ this.boltMesh, this.arcMeshA, this.arcMeshB, this.scorchMesh, this.scorchBaseMesh, this.impactMesh ] ) {

			m.geometry.dispose();
			m.material.dispose();

		}
		this.cloudMesh.geometry.dispose();
		this.cloudMesh.material.dispose();
		super.dispose();

	}

}

export function lightningDef( { id = 'bolt', maxPool = 2 } = {} ) {

	return {
		id,
		priority: PRIORITY.hit,
		maxPool,
		preload: 1,
		tierMask: ALL_TIERS,
		flashes: [],
		layerList: [
			{ id: 'cloud', role: 'smoke', start: 0, life: 1.2, blend: 'normal', hdr: 0.6, parts: 'cloudMesh' },
			{ id: 'bolt', role: 'body', start: 0.7, life: 1.0, blend: 'premult', hdr: 0.3, parts: 'boltMesh' },
			{ id: 'arcs', role: 'core', start: 0, life: 2.1, blend: 'premult', hdr: 1.6, parts: [ 'arcMeshA', 'arcMeshB' ] },
			{ id: 'scorchChar', role: 'ground', start: 1.02, life: 4.4, blend: 'normal', hdr: 0.05, parts: 'scorchBaseMesh' },
			{ id: 'scorch', role: 'ground', start: 1.02, life: 4.4, blend: 'additive', hdr: 1.8, parts: 'scorchMesh' },
			{ id: 'impact', role: 'sparks', start: 0.9, life: 0.12, blend: 'additive', hdr: 2.0, parts: 'impactMesh' },
			{ id: 'sparks', role: 'sparks', start: 0.9, life: 0.75, blend: 'additive', hdr: 2.2, parts: 'sparks' },
			{ id: 'debris', role: 'sparks', start: 0.9, life: 1.1, blend: 'premult', hdr: 0.2, parts: 'debris' },
			{ id: 'dust', role: 'smoke', start: 0.9, life: 1.2, blend: 'premult', hdr: 0.35, parts: 'dust' },
			{ id: 'boltLight', role: 'light', start: 0.9, life: 0.5, blend: 'none', hdr: 0 }
		],
		factory: ( director, def ) => new LightningInstance( director, def )
	};

}
