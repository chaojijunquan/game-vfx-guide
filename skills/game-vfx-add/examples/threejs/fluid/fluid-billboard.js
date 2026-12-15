// fluid-billboard.js —— FluidSlab：流体的显示网格 + 面片坐标系 + 朝向 + 锚点漂移 + 出口事件（FLUID-DESIGN v1.6 §3、§4.3、§4.8、§7）。
//
// 一个 FluidSlab 绑一个 sim（GPU 或 CPU 后端同一 API）。每个固定步 orient(camera, dt) 一次：
//   朝向（yaw / velocity / ground / fixed）、前倾与运动倾斜、俯视盖片权重（55° → 72°）→ 气团运动学推进一步 + 锚点漂移（AnchorDrift，§4.8）
//   → 把面片原点、T / B / N、漂移 S / Ṡ、偏航重投影 yawCos 写进 sim → 摆显示网格。
// 绘制顺序照 shade-core.js RENDER_ORDER：烟 smoke 0、火 body 5、盖片 body + 1 = 6（§4.3）。
// setMaterials() 必须在 addMesh 之前调：addMesh 在登记那一刻对「当时的材质」做 markVfxMaterial + applyVfxMrt（director.js:511-514），
// 之后换上的材质没有 MRT、不进 bloom 口径；运行中换材质（调试视图、S-F12 退路）只许走 swapMaterial(mesh, next)，它先按 director._mrt 同步 MRT 再换（§4.3 v1.6）。
// 运行期不新建 three 对象（网格、几何体、盖片材质都在构造时建好）。
import { Mesh, PlaneGeometry, Vector3, Matrix4, MeshBasicNodeMaterial, AdditiveBlending, DoubleSide } from 'three/webgpu';
import { Fn, float, uint, vec2, vec4, uv, uniform, atan, cos, length, clamp, smoothstep, pow, max, min, floor, fract, mix } from 'three/tsl';
import { RENDER_ORDER } from '../shade-core.js';
import { applyVfxMrt } from '../post.js';
import { AnchorDrift, yawStep, pitchPolicy, motionTilt, frameVelocities, FIRE_GLOW } from './fluid-core.js';
import { plumePreset } from './fluid-cpu.js';
import { sampleState, fireRamp, rampUNode, edgeFade } from './fluid-material.js';
import { valueNoiseNode } from './fluid-passes.js';

export const SLAB_ORDER = Object.freeze( { smoke: RENDER_ORDER.smoke, fire: RENDER_ORDER.body, cap: RENDER_ORDER.body + 1 } );

const _v = new Vector3(), _m = new Matrix4();
// 俯视盖片的固定基（T = +X、B = −Z、N = +Y）：模块级只读常量，运行期不每步新建（第 2 次返修 nit）
const CAP_T = Object.freeze( new Vector3( 1, 0, 0 ) ), CAP_B = Object.freeze( new Vector3( 0, 0, - 1 ) ), CAP_N = Object.freeze( new Vector3( 0, 1, 0 ) );

export class FluidSlab {

	/**
	 * sim：createFluidSim 的结果。o = { mode（缺省 sim.mode）, anchor: 'bottom' | 'center' | [u, v], tiltMax 30, motionTiltMax 20,
	 *   anchorShift: { max, omega, maxRate, hot, tau } | null, plume: { mix: 'auto' | n, rise: 'auto' | n, spread: 'auto' | n, life, preset: 'torch' | 'brazier' } | null,
	 *   cap: bool, renderer, groundY }。
	 */
	constructor( sim, o = {} ) {

		this.sim = sim;
		this.mode = o.mode || sim.mode || 'yaw';
		this.renderer = o.renderer || sim.renderer || null;
		this.director = sim.director || o.director || null;
		const a = o.anchor === 'center' ? [ 0.5, 0.5 ] : Array.isArray( o.anchor ) ? o.anchor : [ 0.5, 0 ];
		this.anchorUV = a;
		sim.anchorUV = a;
		this.tiltMax = ( o.tiltMax ?? 30 ) * Math.PI / 180;
		this.motionTiltMax = o.motionTiltMax ?? 20;
		const preset = ( o.plume && o.plume.preset ) || 'torch';
		const cal = plumePreset( preset );
		const pl = o.plume || {};
		const auto = ( k ) => pl[ k ] === undefined || pl[ k ] === 'auto' ? cal[ k ] : pl[ k ];
		this.plumeOpts = { mix: auto( 'mix' ), rise: auto( 'rise' ), spread: auto( 'spread' ), life: pl.life ?? 2.0, calibrated: cal.calibrated };
		this.drift = new AnchorDrift( { anchorShift: o.anchorShift || null, plume: this.plumeOpts, anchorU: a[ 0 ] } );
		this.plumeOn = !! ( o.anchorShift || o.plume );
		// slab.plume：只读公开（exits() 给配方放接力烟团；tracker 给测试与读数）
		const drift = this.drift;
		this.plume = { exits: () => drift.exits(), get tracker() {

			return drift.tracker;

		}, get info() {

			return drift.info;

		} };
		this.yaw = { yaw: 0, rate: 0 };
		this.mtilt = { tilt: 0, rate: 0 };
		this.pitch = 0;
		this.weights = { slab: 1, cap: 0 };
		this.position = new Vector3();
		this.T = new Vector3( 1, 0, 0 ); this.B = new Vector3( 0, 1, 0 ); this.N = new Vector3( 0, 0, 1 );
		this.origin = new Vector3();
		this._epoch = sim.epoch;
		this._placed = false;
		const [ W, H ] = sim.size;
		this.geometry = new PlaneGeometry( W, H );
		this.smokeMesh = new Mesh( this.geometry );
		this.fireMesh = new Mesh( this.geometry );
		this.smokeMesh.name = 'fluid-smoke'; this.fireMesh.name = 'fluid-fire';
		this.smokeMesh.renderOrder = SLAB_ORDER.smoke;
		this.fireMesh.renderOrder = SLAB_ORDER.fire;
		for ( const m of [ this.smokeMesh, this.fireMesh ] ) {

			m.matrixAutoUpdate = false;
			m.frustumCulled = false;

		}

		this.cap = null;
		if ( o.cap ) {

			this.capGeometry = new PlaneGeometry( W, W );
			this.capUniforms = { weight: uniform( 0 ), seed: uniform( 0 ), spin: uniform( 0 ) };
			this.cap = new Mesh( this.capGeometry, capMaterial( sim, this.capUniforms ) );
			this.cap.name = 'fluid-cap';
			this.cap.renderOrder = SLAB_ORDER.cap;
			this.cap.matrixAutoUpdate = false;
			this.cap.frustumCulled = false;

		}

	}

	/**
	 * 设显示材质（{ fire, smoke } 或单张 { smoke }）。必须在 addMesh 之前调（见文件头）：同时按 RENDER_ORDER 设 renderOrder（烟 0、火 5、盖片 6）。
	 */
	setMaterials( mats ) {

		if ( mats.smoke ) this.smokeMesh.material = mats.smoke;
		if ( mats.fire ) this.fireMesh.material = mats.fire;
		this.smokeMesh.renderOrder = SLAB_ORDER.smoke;
		this.fireMesh.renderOrder = SLAB_ORDER.fire;
		if ( this.cap ) this.cap.renderOrder = SLAB_ORDER.cap;
		this.materials = mats;
		return this;

	}

	/**
	 * 运行中换材质的唯一入口（v1.6，§4.3）：先 applyVfxMrt(next, director._mrt, renderer) 再赋值。
	 * director.usePipeline 换档时只同步「当时挂着的」材质（director.js:1657），不在网格上的那份留着旧 MRT 状态，切回来就与管线不一致。
	 */
	swapMaterial( mesh, next ) {

		const d = this.director;
		applyVfxMrt( next, d ? !! d._mrt : false, this.renderer || ( d && d.renderer ) || null );
		mesh.material = next;
		return mesh;

	}

	/** start() 里调：发射体位置；清气团、漂移、运动倾斜；偏航直接对准相机（不从旧方向转过来）。 */
	place( position, camera = null ) {

		this.position.copy( position );
		this.drift.clear();
		this.mtilt.tilt = 0; this.mtilt.rate = 0;
		if ( camera ) {

			const az = this._camAzimuth( camera );
			this.yaw.yaw = az; this.yaw.rate = 0;

		}

		this._epoch = this.sim.epoch;
		this._placed = true;
		this._writeFrame( 0 );
		return this;

	}

	setPosition( position ) {

		this.position.copy( position );

	}

	_camAzimuth( camera ) {

		camera.getWorldPosition( _v );
		return Math.atan2( _v.x - this.position.x, _v.z - this.position.z );

	}

	/** 每个固定步：朝向 + 气团运动学推进一步 + 锚点漂移；把面片坐标系写进 sim。 */
	orient( camera, dt ) {

		const sim = this.sim;
		if ( sim.epoch !== this._epoch ) {

			// 核心升档重新起（restarted）：清气团与漂移（S、Ṡ 归零），偏航弹簧不动（§3 约定 ②）
			this.drift.clear();
			this._epoch = sim.epoch;

		}

		if ( camera ) {

			camera.getWorldPosition( _v );
			const dx = _v.x - this.position.x, dy = _v.y - this.position.y, dz = _v.z - this.position.z;
			const horiz = Math.hypot( dx, dz );
			this.pitch = Math.atan2( dy, Math.max( horiz, 1e-6 ) ) * 180 / Math.PI;
			if ( this.mode === 'yaw' ) yawStep( this.yaw, Math.atan2( dx, dz ), dt );
			else if ( this.mode === 'fixed' && ! this._placed ) this.yaw.yaw = Math.atan2( dx, dz );

		}

		this.weights = this.mode === 'yaw' && this.cap ? pitchPolicy( this.pitch ) : { slab: 1, cap: 0 };
		// 运动倾斜：发射体相对风的速度沿 N 的分量（§7.1）
		const nrm = this._basisN();
		const rel = ( sim.ve[ 0 ] - sim.W[ 0 ] ) * nrm[ 0 ] + ( sim.ve[ 1 ] - sim.W[ 1 ] ) * nrm[ 1 ] + ( sim.ve[ 2 ] - sim.W[ 2 ] ) * nrm[ 2 ];
		motionTilt( this.mtilt, rel, dt, { max: this.motionTiltMax } );
		this._writeFrame( dt );
		// 气团运动学 + 锚点漂移（§4.8）
		if ( this.plumeOn && dt > 0 ) {

			const T = [ this.T.x, this.T.y, this.T.z ], B = [ this.B.x, this.B.y, this.B.z ];
			const fv = frameVelocities( sim.W, sim.ve, T, B, sim.frameOpts, 0 );
			const g = sim._gridNominal || sim.gridFor();
			const edges = sim.edges( g );
			const anchorWorld = [ this.position.x, this.position.y, this.position.z ];
			this.drift.step( dt, { A: fv.A, Fe: fv.Fe, carry: sim.frameOpts.carry, carryTau: sim.frameOpts.carryTau, sources: sim.sources, size: g.size, edges,
				exitFrame: { anchorWorld, T, B, W: sim.W, sootDecay: sim.channels === 'fire' ? sim.decay.soot : undefined } } );
			sim.setAnchorShift( this.drift.st.S, this.drift.st.Sdot );
			sim._anchorInfo = this.drift.info;
			this._writeFrame( dt );

		}

		return this;

	}

	_basisN() {

		return [ Math.sin( this.yaw.yaw ), 0, Math.cos( this.yaw.yaw ) ];

	}

	/** 由偏航、前倾、运动倾斜、漂移算 T / B / N 与原点，写进 sim 与网格矩阵。dt = 本步时长（偏航重投影用；place 时 0）。 */
	_writeFrame( dt = 0 ) {

		const sim = this.sim, [ W, H ] = sim.size;
		if ( this.mode === 'ground' ) {

			this.T.set( 1, 0, 0 ); this.B.set( 0, 0, - 1 ); this.N.set( 0, 1, 0 );

		} else {

			const n0 = this._basisN();
			const tilt = Math.min( Math.max( this.pitch * Math.PI / 180, 0 ), this.tiltMax ) + this.mtilt.tilt * Math.PI / 180;
			const c = Math.cos( tilt ), s = Math.sin( tilt );
			this.T.set( n0[ 2 ], 0, - n0[ 0 ] );
			this.B.set( - s * n0[ 0 ], c, - s * n0[ 2 ] );
			this.N.set( c * n0[ 0 ], s, c * n0[ 2 ] );

		}

		const S = sim.shift ? sim.shift.S : 0;
		const ax = W * this.anchorUV[ 0 ] - S, ay = H * this.anchorUV[ 1 ];
		this.origin.copy( this.position ).addScaledVector( this.T, - ax ).addScaledVector( this.B, - ay );
		sim.setFrame( { origin: this.origin, T: this.T, B: this.B, N: this.N, up: [ 0, 1, 0 ] } );
		// 偏航转了 Δ = 角速度 × 本步 dt：旧切向速度在新切向上只剩 cos Δ（§7.1），forces 里乘 yawCos（第 2 次返修：原先写死 1/60）
		sim.setYawCos( Math.cos( this.yaw.rate * dt ) );
		_m.makeBasis( this.T, this.B, this.N );
		_v.copy( this.origin ).addScaledVector( this.T, W / 2 ).addScaledVector( this.B, H / 2 );
		_m.setPosition( _v );
		for ( const m of [ this.smokeMesh, this.fireMesh ] ) {

			m.matrix.copy( _m );
			m.matrixWorldNeedsUpdate = true;

		}

		if ( this.cap ) {

			_m.makeBasis( CAP_T, CAP_B, CAP_N );
			_v.copy( this.position ).addScaledVector( this.B, H * 0.25 );
			_m.setPosition( _v );
			this.cap.matrix.copy( _m );
			this.cap.matrixWorldNeedsUpdate = true;
			this.capUniforms.weight.value = this.weights.cap;
			this.capUniforms.spin.value = sim.time * 0.35;
			this.capUniforms.seed.value = ( sim.seed % 997 ) + 1;

		}

	}

	/** 竖片 / 盖片的显示权重（显示材质或配方据此调 visible / 透明度）。 */
	visibilityWeights() {

		return this.weights;

	}

	/** 屏幕四角（像素，左上原点）：给 lab_check 定位面片。返回 [[x, y] × 4]（左下、右下、右上、左上）。 */
	screenQuad( camera, w, h ) {

		const [ W, H ] = this.sim.size;
		const pts = [ [ 0, 0 ], [ W, 0 ], [ W, H ], [ 0, H ] ];
		return pts.map( ( [ x, y ] ) => {

			const p = this.origin.clone().addScaledVector( this.T, x ).addScaledVector( this.B, y ).project( camera );
			return [ ( p.x * 0.5 + 0.5 ) * w, ( 1 - ( p.y * 0.5 + 0.5 ) ) * h ];

		} );

	}

	dispose() {

		this.geometry.dispose();
		if ( this.cap ) {

			this.capGeometry.dispose();
			this.cap.material.dispose();

		}

	}

}

/**
 * 俯视盖片（§7.1）：取竖片中线一窄带（u = 0.5 ± 0.08，4 次取样平均）按高度得径向轮廓 ρ(r)（中心 = 火根、半径 ∝ 高度），
 * 角向用种子偏移的 2π 周期值噪声（随时间旋转漂移）调制密度——不镜像、无接缝。加法混合（和火同层），权重 = pitchPolicy 的 cap。
 */
function capMaterial( sim, cu ) {

	const n = sim.displayNodes();
	const m = new MeshBasicNodeMaterial();
	m.name = 'fluid-cap';
	m.transparent = true;
	m.depthWrite = false;
	m.blending = AdditiveBlending;
	m.side = DoubleSide;
	m.colorNode = Fn( () => {

		const p = uv().sub( 0.5 ).mul( 2 );
		const r = length( p );
		// 最小修复（P2-1 消融定稿）：仅替换角向噪声为无接缝奇数 3+5 瓣 + 反对称 cos(phi)，保留严格居中、原半径公式 0.85+0.3*noise 与原淡边 0.85
		const phi = atan( p.y, p.x );
		const ang = phi.div( Math.PI * 2 ).add( 0.5 );
		const a5 = fract( ang.add( cu.spin ) ).mul( 5 );
		const i0 = floor( a5 ), t5 = a5.sub( i0 );
		const wrap5 = ( i ) => i.sub( floor( i.div( 5 ) ).mul( 5 ) );
		const h5 = ( i ) => valueNoiseNode( wrap5( i ), float( 0 ), uint( 0 ), uint( cu.seed ) );
		const n5 = mix( h5( i0 ), h5( i0.add( 1 ) ), t5.mul( t5 ).mul( float( 3 ).sub( t5.mul( 2 ) ) ) );
		const a3 = fract( ang.sub( cu.spin.mul( 0.6 ) ).add( 0.17 ) ).mul( 3 );
		const j0 = floor( a3 ), t3 = a3.sub( j0 );
		const wrap3 = ( i ) => i.sub( floor( i.div( 3 ) ).mul( 3 ) );
		const h3 = ( i ) => valueNoiseNode( wrap3( i ), float( 1 ), uint( 0 ), uint( cu.seed ) );
		const n3 = mix( h3( j0 ), h3( j0.add( 1 ) ), t3.mul( t3 ).mul( float( 3 ).sub( t3.mul( 2 ) ) ) );
		const asym = cos( phi.add( cu.spin.mul( Math.PI * 2 ) ).add( cu.seed.mul( 1.37 ) ) ).mul( 0.5 ).add( 0.5 );
		const noise = clamp( n3.mul( 0.35 ).add( n5.mul( 0.25 ) ).add( asym.mul( 0.65 ) ).sub( 0.12 ), 0, 1 );
		const rr = clamp( r.mul( float( 0.78 ).add( noise.mul( 0.44 ) ) ), 0, 1 );
		const v = rr; // 半径 ∝ 高度
		let acc = vec4( 0 );
		for ( const du of [ - 0.08, - 0.027, 0.027, 0.08 ] ) acc = acc.add( sampleState( n, vec2( float( 0.5 + du ), v ) ) );
		const s = acc.div( 4 );
		const T = s.x;
		const emit = fireRamp( rampUNode( T ) ).mul( pow( max( T, 0 ), 1.5 ) ).mul( smoothstep( FIRE_GLOW, FIRE_GLOW + 0.1, T ) );
		const peak = max( max( emit.x, emit.y ), emit.z );
		const capped = emit.mul( min( float( 1 ), float( 3 ).div( max( peak, 1e-6 ) ) ) );
		return vec4( capped.mul( cu.weight ).mul( float( 1 ).sub( smoothstep( 0.85, 1, r ) ) ).mul( edgeFade( uv() ) ), 1 );

	} )();
	return m;

}
