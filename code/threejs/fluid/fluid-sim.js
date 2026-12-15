// fluid-sim.js —— FluidSim（GPU 后端）与 createFluidSim(renderer, opts)（FLUID-DESIGN v1.6 §2.1、§3、§4、§5、§6）。
//
// 逻辑（档位、登记表、运行中换档、输入、pack）都在 fluid-core.js 的 FluidSimBase，CPU 后端（fluid-cpu.js CpuSimCore）同一份；
// 这里只管 GPU 资源：半浮点渲染目标 ping-pong、每步 pass 调度、显示节点换绑、探针分块读回、显存统计、warm、dispose。
// 资源全部按实例建、按实例放（不用模块级共享 uniform 或贴图，D6 教训）；构造与 warm() 建齐全部对象，step / reset / init / copyFrom / probe 不新建 three 对象
// （generateUUID 会调 Math.random，§3 约定），兜底再把全部 GPU 调用包进 withNativeRandom。
//
// 每步 pass（§4.2）：obstacle → [curl] → forces → divergence → Jacobi × N → gradient → advect state（+ 内置反应 + 钩子 + 注入 + 出口侵蚀）→ advect velocity。
// ping-pong 用一个奇偶位 par：速度与状态每步都翻一次（换档重采样后再拷回，所以两者始终同奇偶）；压力另有 pi。每个读 ping-pong 的 pass 按奇偶各建一份材质，贴图绑定定死。
import { RenderTarget, QuadMesh, DataTexture, HalfFloatType, FloatType, RGFormat, RedFormat, RGBAFormat, NearestFilter, ClampToEdgeWrapping } from 'three/webgpu';
import { texture, uniform, vec2 } from 'three/tsl';
import { FluidSimBase, FLUID_TIERS, TIER_NAMES, toHalf, toHalfRtz, MAX_STATICS, fluidFallback, cpuFallbackOpts } from './fluid-core.js';
import { CpuSimCore, passObstacle, projectInit, SOLID_FAR } from './fluid-cpu.js';
import { CpuFluidSim } from './fluid-cpu-sim.js';
import {
	makeFluidUniforms, writeUniforms, obstaclePass, curlPass, forcesPass, divergencePass, jacobiPass, gradientPass, advectStatePass, advectVelocityPass,
	constPass, copyPass, resamplePass, copyWorldPass, probePass
} from './fluid-passes.js';
import { withNativeRandom } from '../rng.js';

export const PROBE_TILE_GPU = 32; // 探针分块：32 × 32 RGBA32F = 16 KB（与 §4.1 的每 sim 16 KB 相同；读回用 RGBA / FLOAT，两后端都保证支持）

const rtOpts = ( format, type = HalfFloatType ) => ( { type, format, depthBuffer: false, stencilBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, generateMipmaps: false } );

/** 半浮点位 → float（读回解码；FloatType 读回不用它）。 */
export function halfToFloat( h ) {

	const s = h & 0x8000 ? - 1 : 1, e = ( h >> 10 ) & 0x1f, m = h & 0x3ff;
	if ( e === 0 ) return s * m * 5.960464477539063e-8;
	if ( e === 31 ) return m ? NaN : s * Infinity;
	return s * ( 1 + m / 1024 ) * 2 ** ( e - 15 );

}

export class FluidSim extends FluidSimBase {

	constructor( renderer, o = {} ) {

		super( o );
		this.backend = 'gpu';
		this.renderer = renderer;
		this.isWebGL = !! ( renderer.backend && renderer.backend.isWebGLBackend );
		this.uploads = Object.assign( { velocity: false, state: false }, o.uploads || {} );
		// §4.7 第 2 级：'rgba' 时全部渲染目标改 RGBA16F（R / RG16F 不可渲染的设备；强制开关供单测与对拍）
		this.halfFormats = o.halfFormats === 'rgba' ? 'rgba' : 'native';
		this.residualProbe = !! o.residualProbe;
		this.par = 0;
		this.pi = 0;
		this._targetsOn = false;
		this._gridNominal = this.gridFor();
		this._lastFrame = - 1;
		withNativeRandom( () => this._build() );
		if ( this.tierOn( this.tier ) ) this._resizeTargets( this.gridFor(), 'grow' );
		else this._resizeTargets( null, 'shrink' );

	}

	// ---- 构造：渲染目标、材质、显示节点（全部在这里建齐，运行期只 setSize / 改 uniform） ----
	_build() {

		const rgba = this.halfFormats === 'rgba';
		const mk = ( f ) => new RenderTarget( 1, 1, rtOpts( rgba ? RGBAFormat : f ) );
		this.rt = {
			vel: [ mk( RGFormat ), mk( RGFormat ) ], p: [ mk( RedFormat ), mk( RedFormat ) ], div: mk( RedFormat ), curl: mk( RedFormat ),
			obs: mk( RGBAFormat ), state: [ mk( RGBAFormat ), mk( RGBAFormat ) ],
			probe: new RenderTarget( 1, 1, rtOpts( RGBAFormat, FloatType ) ),
			divPre: this.residualProbe ? mk( RedFormat ) : null, divPost: this.residualProbe ? mk( RedFormat ) : null
		};
		// 烘焙静态障碍：每档一张（没有 bake 时共用一张 1 × 1），构造时烘焙上传（只给 ground / fixed，FluidSimBase 已校验）
		this.baked = {};
		const blank = this._dataTex( 1, 1, new Float32Array( [ SOLID_FAR, 0, 0, 0 ] ) );
		for ( const t of TIER_NAMES ) {

			if ( ! this.bakers.length ) {

				this.baked[ t ] = blank;
				continue;

			}

			const g = this.gridFor( t ), a = CpuSimCore.prototype._bake.call( this, g );
			const d = new Float32Array( g.nx * g.ny * 4 );
			for ( let c = 0; c < g.nx * g.ny; c ++ ) d[ c * 4 ] = a[ c ];
			this.baked[ t ] = this._dataTex( g.nx, g.ny, d );

		}

		this._blank = blank;
		// 解析初值上传（D10 等；只有声明了 uploads 才建，按三档最大尺寸，HalfFloat RGBA）
		const cap = TIER_NAMES.map( ( t ) => this.gridFor( t ) );
		this.upload = {
			velocity: this.uploads.velocity ? this._dataTex( Math.max( ...cap.map( ( g ) => g.nx ) ), Math.max( ...cap.map( ( g ) => g.ny ) ), null, true ) : null,
			state: this.uploads.state ? this._dataTex( Math.max( ...cap.map( ( g ) => g.sx ) ), Math.max( ...cap.map( ( g ) => g.sy ) ), null, true ) : null
		};
		const U = this.U = makeFluidUniforms();
		const R = this.rt, T = ( rt ) => rt.texture;
		const hook = this.reaction && this.reaction.tsl ? this.reaction.tsl : null;
		const two = ( f ) => [ f( 0 ), f( 1 ) ];
		this.mat = {
			obstacle: Object.fromEntries( TIER_NAMES.map( ( t ) => [ t, obstaclePass( U, this.baked[ t ] ) ] ) ),
			curl: two( ( q ) => curlPass( U, T( R.vel[ q ] ) ) ),
			forces: two( ( q ) => forcesPass( U, T( R.vel[ q ] ), T( R.curl ), T( R.state[ q ] ), T( R.obs ) ) ),
			divergence: two( ( q ) => divergencePass( U, T( R.vel[ 1 - q ] ), T( R.obs ), T( R.state[ q ] ) ) ),
			jacobi: two( ( q ) => jacobiPass( U, T( R.p[ q ] ), T( R.div ), T( R.obs ) ) ),
			gradient: two( ( q ) => two( ( pq ) => gradientPass( U, T( R.vel[ 1 - q ] ), T( R.p[ pq ] ), T( R.obs ) ) ) ),
			advectState: two( ( q ) => advectStatePass( U, T( R.state[ q ] ), T( R.vel[ q ] ), T( R.obs ), hook ) ),
			advectVelocity: two( ( q ) => advectVelocityPass( U, T( R.vel[ q ] ) ) ),
			zero: constPass( [ 0, 0, 0, 0 ], 'fluid-zero' ),
			obsClear: constPass( [ SOLID_FAR, 0, 0, 0 ], 'fluid-obs-clear' ),
			resampleVel: two( ( q ) => resamplePass( U, T( R.vel[ q ] ), 'velocity' ) ),
			resampleState: two( ( q ) => resamplePass( U, T( R.state[ q ] ), 'state' ) ),
			copyVel: two( ( q ) => copyPass( T( R.vel[ q ] ), 'fluid-copy-vel' ) ),
			copyState: two( ( q ) => copyPass( T( R.state[ q ] ), 'fluid-copy-state' ) ),
			uploadVel: this.upload.velocity ? copyPass( this.upload.velocity, 'fluid-upload-vel' ) : null,
			uploadState: this.upload.state ? copyPass( this.upload.state, 'fluid-upload-state' ) : null,
			// 残差探针（测试专用，不计入 pass 预算）：投影前散度拷一份、投影后对 velocity'' 重算（同一模板、同一份状态）
			copyDiv: R.divPre ? copyPass( T( R.div ), 'fluid-copy-div' ) : null,
			divPost: R.divPost ? two( ( q ) => divergencePass( U, T( R.vel[ q ] ), T( R.obs ), T( R.state[ q ] ) ) ) : null,
			probe: {}
		};
		this._srcState = texture( this._blank );
		this._srcVel = texture( this._blank );
		this.mat.copyWorldState = copyWorldPass( U, this._srcState, 'state' );
		this.mat.copyWorldVel = copyWorldPass( U, this._srcVel, 'velocity' );
		const probes = { state0: R.state[ 0 ], state1: R.state[ 1 ], vel0: R.vel[ 0 ], vel1: R.vel[ 1 ], p0: R.p[ 0 ], p1: R.p[ 1 ], div: R.div, curl: R.curl, obs: R.obs };
		if ( R.divPre ) Object.assign( probes, { divPre: R.divPre, divPost: R.divPost } );
		for ( const [ k, rt ] of Object.entries( probes ) ) this.mat.probe[ k ] = probePass( U, T( rt ), `fluid-probe-${k}` );
		this.quad = new QuadMesh();
		// 显示节点（§4.3）：构造时建好，每步末尾换绑 .value；显示材质从不换
		this._nodes = {
			state: texture( R.state[ 0 ].texture ), statePrev: texture( R.state[ 1 ].texture ), velocity: texture( R.vel[ 0 ].texture ),
			curl: texture( R.curl.texture ), obstacle: texture( R.obs.texture )
		};
		this._initDisplayUniforms();

	}

	_initDisplayUniforms() {

		// 显示用的 uniform 单独建（与模拟 pass 的 this.U 分开：模拟 pass 在 pass 之间改 uniform，显示材质不能跟着变）；
		// 名字与 CpuFluidSim 的显示节点一一对应，构造时建好，运行期只改 .value
		const n = this._nodes;
		this._disp = {
			mixWeight: uniform( 1 ), // low 两步插值权重：推进帧 0.25、不推进帧 0.75，60 Hz 恒 1（§6、#18）
			ambient: uniform( vec2( 0, 0 ) ), // A（面片切向，m/s）
			gridSize: uniform( vec2( 1, 1 ) ), // 速度网格 nx, ny
			stateSize: uniform( vec2( 1, 1 ) ), // 状态网格 sx, sy
			size: uniform( vec2( 1, 1 ) ), // 面片宽、覆盖高（米）
			time: uniform( 0 ) // 模拟时间（秒，假细节流图滚动用）
		};
		Object.assign( n, this._disp );

	}

	_dataTex( w, h, data, half = false ) {

		const d = data || ( half ? new Uint16Array( w * h * 4 ) : new Float32Array( w * h * 4 ) );
		const t = new DataTexture( d, w, h, RGBAFormat, half ? HalfFloatType : FloatType );
		t.minFilter = NearestFilter; t.magFilter = NearestFilter;
		t.wrapS = t.wrapT = ClampToEdgeWrapping;
		t.generateMipmaps = false; t.flipY = false;
		t.needsUpdate = true;
		return t;

	}

	// ---- 渲染 ----
	_render( mat, target ) {

		this.quad.material = mat;
		this.renderer.setRenderTarget( target );
		this.quad.render( this.renderer );

	}

	/** 进 pass 前保存并清空 MRT、渲染目标、autoClear，finally 还原；WebGL 同一呈现帧第 2 步起临时关计时（§4.3）。 */
	_withPasses( fn ) {

		const r = this.renderer;
		const prevRT = r.getRenderTarget(), prevMRT = r.getMRT ? r.getMRT() : null, prevAuto = r.autoClear;
		const be = r.backend, gl = this.isWebGL, tt = gl ? be.trackTimestamp : false;
		const frame = r.info && r.info.render ? r.info.render.frame : - 1;
		const second = frame === this._lastFrame;
		this._lastFrame = frame;
		if ( gl && second ) be.trackTimestamp = false;
		try {

			if ( r.setMRT ) r.setMRT( null );
			r.autoClear = false;
			fn();

		} finally {

			r.setRenderTarget( prevRT );
			if ( r.setMRT ) r.setMRT( prevMRT );
			r.autoClear = prevAuto;
			if ( gl ) be.trackTimestamp = tt;

		}

	}

	// ---- FluidSimBase 子类实现 ----
	_setGridUniforms( g ) {

		const U = this.U;
		U.grid.value.set( g.nx, g.ny, g.sx, g.sy );
		U.dx.value = g.dx; U.k.value = g.k;
		this._disp.gridSize.value.set( g.nx, g.ny );
		this._disp.stateSize.value.set( g.sx, g.sy );
		this._disp.size.value.set( g.size[ 0 ], g.size[ 1 ] );

	}

	_sizeAll( g ) {

		const R = this.rt;
		const n = g ? [ g.nx, g.ny ] : [ 1, 1 ], s = g ? [ g.sx, g.sy ] : [ 1, 1 ];
		for ( const rt of [ ...R.vel, ...R.p, R.div, R.obs ] ) rt.setSize( n[ 0 ], n[ 1 ] );
		for ( const rt of [ R.divPre, R.divPost ] ) if ( rt ) rt.setSize( n[ 0 ], n[ 1 ] );
		const curlOn = g && FLUID_TIERS[ this.tier ].curl;
		R.curl.setSize( curlOn ? n[ 0 ] : 1, curlOn ? n[ 1 ] : 1 );
		for ( const rt of R.state ) rt.setSize( s[ 0 ], s[ 1 ] );
		const ps = g ? PROBE_TILE_GPU : 1;
		R.probe.setSize( ps, ps );

	}

	_resizeTargets( g, mode, prevTier ) {

		withNativeRandom( () => {

			if ( mode === 'shrink' ) {

				this._sizeAll( null );
				this._targetsOn = false;
				this._gridNominal = this.gridFor();
				this._bakedStatic = null;
				this._onTargets();
				return;

			}

			if ( mode === 'resample' && this._targetsOn && this._grid ) {

				const g1 = this._grid, R = this.rt, U = this.U, par = this.par;
				this._withPasses( () => {

					U.srcGrid.value.set( g1.nx, g1.ny, g1.sx, g1.sy );
					U.srcDx.value = g1.dx; U.srcK.value = g1.k;
					this._setGridUniforms( g );
					// 速度：当前 → 另一份（新尺寸），当前 setSize 后原样拷回
					R.vel[ 1 - par ].setSize( g.nx, g.ny );
					this._render( this.mat.resampleVel[ par ], R.vel[ 1 - par ] );
					R.vel[ par ].setSize( g.nx, g.ny );
					this._render( this.mat.copyVel[ 1 - par ], R.vel[ par ] );
					// 状态：同上，两份都留重采样结果（low 两步插值第一帧不混进空目标，§3 约定 ②）
					R.state[ 1 - par ].setSize( g.sx, g.sy );
					this._render( this.mat.resampleState[ par ], R.state[ 1 - par ] );
					R.state[ par ].setSize( g.sx, g.sy );
					this._render( this.mat.copyState[ 1 - par ], R.state[ par ] );
					// 压力清零；散度、旋度、障碍直接 setSize
					for ( const rt of R.p ) {

						rt.setSize( g.nx, g.ny );
						this._render( this.mat.zero, rt );

					}

					R.div.setSize( g.nx, g.ny );
					for ( const rt of [ R.divPre, R.divPost ] ) if ( rt ) rt.setSize( g.nx, g.ny );
					const curlOn = FLUID_TIERS[ this.tier ].curl;
					R.curl.setSize( curlOn ? g.nx : 1, curlOn ? g.ny : 1 );
					R.obs.setSize( g.nx, g.ny );
					this._render( this.mat.obsClear, R.obs );

				} );
				this.tierSwitchPasses += 7;
				void prevTier;

			} else {

				this._sizeAll( g );
				this._setGridUniforms( g );
				this._grid = g;
				this._targetsOn = true;
				this._clearAll();

			}

			this._grid = g;
			this._targetsOn = true;
			this._gridNominal = g;
			this._bakedStatic = this.bakers.length ? true : null;
			this._onTargets();

		} );

	}

	_clearAll() {

		const R = this.rt;
		this._withPasses( () => {

			for ( const rt of [ ...R.vel, ...R.p, R.div, R.curl, ...R.state ] ) this._render( this.mat.zero, rt );
			for ( const rt of [ R.divPre, R.divPost ] ) if ( rt ) this._render( this.mat.zero, rt );
			this._render( this.mat.obsClear, R.obs );

		} );
		this.par = 0;
		this.pi = 0;

	}

	_clearTargets() {

		if ( ! this._targetsOn ) return;
		this._clearAll();
		this._onTargets();

	}

	/** 目标变化或推进后：显示节点换绑到最新目标（state ← 本步写的那份、statePrev ← 另一份）。 */
	_onTargets() {

		if ( ! this._nodes ) return;
		const R = this.rt, n = this._nodes, par = this.par;
		n.state.value = R.state[ par ].texture;
		n.statePrev.value = R.state[ 1 - par ].texture;
		n.velocity.value = R.vel[ par ].texture;
		n.curl.value = R.curl.texture;
		n.obstacle.value = R.obs.texture;
		n.mixWeight.value = this.mixWeight;
		n.time.value = this.time;
		const g = this._targetsOn ? this._grid : null;
		if ( g ) this._setGridUniforms( g );
		const A = this.pack ? this._ambientNow() : [ 0, 0 ];
		n.ambient.value.set( A[ 0 ], A[ 1 ] );

	}

	/**
	 * 推进一个固定步后同步显示 uniform（第 2 次返修 P1）：基类 step() 在 _advance 返回之后才改 mixWeight（推进帧 0.25），
	 * 不推进的帧（low 奇数步 0.75）根本不进 _advance，所以只在 _onTargets 里写会让 GPU low 档显示每两帧停一帧。照 CpuFluidSim.step 写。
	 */
	step( dt ) {

		const r = super.step( dt );
		if ( this._nodes ) {

			this._nodes.mixWeight.value = this.mixWeight;
			this._nodes.time.value = this.time;

		}

		return r;

	}

	_ambientNow() {

		const f = this.frame;
		return [ this.W[ 0 ] * f.T[ 0 ] + this.W[ 1 ] * f.T[ 1 ] + this.W[ 2 ] * f.T[ 2 ], this.W[ 0 ] * f.B[ 0 ] + this.W[ 1 ] * f.B[ 1 ] + this.W[ 2 ] * f.B[ 2 ] ];

	}

	_advance( pk ) {

		const U = this.U, R = this.rt, M = this.mat;
		writeUniforms( U, pk );
		this._withPasses( () => {

			const par = this.par;
			this._render( M.obstacle[ this.tier ], R.obs );
			if ( pk.curl ) this._render( M.curl[ par ], R.curl );
			this._render( M.forces[ par ], R.vel[ 1 - par ] );
			this._render( M.divergence[ par ], R.div );
			if ( R.divPre ) this._render( M.copyDiv, R.divPre );
			for ( let n = 0; n < pk.jacobi; n ++ ) {

				U.warm.value = n === 0 ? 1 : 0;
				this._render( M.jacobi[ this.pi ], R.p[ 1 - this.pi ] );
				this.pi = 1 - this.pi;

			}

			U.warm.value = 0;
			this._render( M.gradient[ par ][ this.pi ], R.vel[ par ] );
			if ( R.divPost ) this._render( M.divPost[ par ], R.divPost );
			this._render( M.advectState[ par ], R.state[ 1 - par ] );
			this._render( M.advectVelocity[ par ], R.vel[ 1 - par ] );
			this.par = 1 - par;

		} );
		this._onTargets();

	}

	/** 解析初值：CPU 上算好（与 CpuSimCore 同一套：速度减 A、按同一模板投影），HalfFloat 上传后拷进目标。 */
	_applyInit( args ) {

		if ( ! this._targetsOn ) return;
		if ( ( args.velocity && ! this.upload.velocity ) || ( args.state && ! this.upload.state ) ) throw new Error( 'init 需要在 createFluidSim 时声明 uploads: { velocity / state: true }（上传贴图在构造时建，运行期不新建对象）' );
		const g = this._grid, anc = this.anchorGrid(), pk = this.pack( 1 / 60 );
		const R = this.rt, par = this.par;
		this._withPasses( () => {

			if ( args.velocity ) {

				const vel = new Float32Array( g.nx * g.ny * 2 );
				for ( let j = 0; j < g.ny; j ++ ) for ( let i = 0; i < g.nx; i ++ ) {

					const v = args.velocity( ( i + 0.5 ) * g.dx - anc[ 0 ], ( j + 0.5 ) * g.dx - anc[ 1 ] );
					vel[ ( j * g.nx + i ) * 2 ] = v[ 0 ] - pk.A[ 0 ];
					vel[ ( j * g.nx + i ) * 2 + 1 ] = v[ 1 ] - pk.A[ 1 ];

				}

				if ( args.project !== false ) {

					const obs = new Float32Array( g.nx * g.ny * 4 );
					passObstacle( pk, obs );
					projectInit( pk, vel, obs );

				}

				const t = this.upload.velocity, d = t.image.data, W = t.image.width;
				d.fill( 0 );
				for ( let j = 0; j < g.ny; j ++ ) for ( let i = 0; i < g.nx; i ++ ) {

					d[ ( j * W + i ) * 4 ] = toHalfBits( vel[ ( j * g.nx + i ) * 2 ] );
					d[ ( j * W + i ) * 4 + 1 ] = toHalfBits( vel[ ( j * g.nx + i ) * 2 + 1 ] );

				}

				t.needsUpdate = true;
				this._render( this.mat.uploadVel, R.vel[ par ] );

			}

			if ( args.state ) {

				const t = this.upload.state, d = t.image.data, W = t.image.width, ds = g.dx / g.k;
				d.fill( 0 );
				for ( let J = 0; J < g.sy; J ++ ) for ( let I = 0; I < g.sx; I ++ ) {

					const v = args.state( ( I + 0.5 ) * ds - anc[ 0 ], ( J + 0.5 ) * ds - anc[ 1 ] );
					if ( v ) for ( let c = 0; c < 4; c ++ ) d[ ( J * W + I ) * 4 + c ] = toHalfBits( v[ c ] );

				}

				t.needsUpdate = true;
				this._render( this.mat.uploadState, R.state[ par ] );
				this._render( this.mat.copyState[ par ], R.state[ 1 - par ] );

			}

		} );
		this._onTargets();

	}

	/** copyFrom(other, { map: 'world' })：按两张面片的世界坐标系仿射重采样（含面内旋转、速度换基）；'self' 由 setTier 完成，这里空操作。 */
	copyFrom( other, { map = 'world' } = {} ) {

		if ( map === 'self' ) return;
		if ( ! ( other instanceof FluidSim ) ) throw new Error( 'GPU copyFrom 只接 GPU 后端的 sim' );
		if ( ! this._targetsOn || ! other._targetsOn ) return;
		const s = other.frame, d = this.frame, dot = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];
		const d0 = [ d.origin[ 0 ] - s.origin[ 0 ], d.origin[ 1 ] - s.origin[ 1 ], d.origin[ 2 ] - s.origin[ 2 ] ];
		const a = dot( d.T, s.T ), b = dot( d.B, s.T ), c = dot( d.T, s.B ), e = dot( d.B, s.B );
		const U = this.U, g1 = other._grid, R = this.rt, par = this.par;
		withNativeRandom( () => this._withPasses( () => {

			U.mapA.value.set( a, b, c, e ); U.mapO.value.set( dot( d0, s.T ), dot( d0, s.B ) ); U.velA.value.set( a, b, c, e );
			U.srcGrid.value.set( g1.nx, g1.ny, g1.sx, g1.sy ); U.srcDx.value = g1.dx; U.srcK.value = g1.k;
			U.srcSize.value.set( g1.sx * g1.dx / g1.k, g1.sy * g1.dx / g1.k );
			this._srcState.value = other.rt.state[ other.par ].texture;
			this._srcVel.value = other.rt.vel[ other.par ].texture;
			this._render( this.mat.copyWorldState, R.state[ par ] );
			this._render( this.mat.copyState[ par ], R.state[ 1 - par ] );
			this._render( this.mat.copyWorldVel, R.vel[ par ] );
			this._srcState.value = this._blank;
			this._srcVel.value = this._blank;

		} ) );
		this._onTargets();

	}

	/** 显示与车道扩展节点（构造时建好；每步末尾换绑 .value）。 */
	displayNodes() {

		return this._nodes;

	}

	/**
	 * 测试探针：'state' | 'velocity' | 'pressure' | 'divergence' | 'obstacle' | 'curl' | 'residual' | 'nan'；rect = [x0, y0, w, h]（格 / 状态像素）。
	 * 按 32 × 32 分块拷进 RGBA32F 探针目标、逐块读回拼成 Float32Array（每像素 4 通道，行序 j = 0 在面片底边）。
	 */
	async probe( kind, { rect = null } = {} ) {

		if ( ! this._targetsOn ) return kind === 'nan' || kind === 'residual' ? 0 : new Float32Array( 0 );
		const g = this._grid;
		if ( kind === 'nan' ) {

			const a = await this._read( 'state' ), b = await this._read( 'velocity' );
			let n = 0;
			for ( const arr of [ a, b ] ) for ( let i = 0; i < arr.length; i ++ ) if ( ! Number.isFinite( arr[ i ] ) ) n ++;
			return n;

		}

		if ( kind === 'residual' ) {

			if ( ! this.rt.divPre ) throw new Error( "probe('residual') 需要 createFluidSim({ residualProbe: true })（测试专用，多两张散度目标）" );
			// 最近一步：投影前散度（divPre）与对 velocity'' 重算的散度（divPost，同一模板、同一份状态的膨胀源），与 CPU lastResidual 同义
			const post = await this._read( 'divPost' ), pre = await this._read( 'divPre' ), obs = await this._read( 'obstacle' );
			let sp = 0, sq = 0, n = 0;
			for ( let c = 0; c < g.nx * g.ny; c ++ ) if ( obs[ c * 4 ] >= 0 ) {

				sp += Math.abs( post[ c * 4 ] ); sq += Math.abs( pre[ c * 4 ] ); n ++;

			}

			return n && sq > 1e-12 ? sp / sq : 0;

		}

		return this._read( kind, rect );

	}

	async _read( kind, rect = null ) {

		const g = this._grid, R = this.rt, par = this.par;
		const map = {
			state: [ 'state' + par, g.sx, g.sy ], statePrev: [ 'state' + ( 1 - par ), g.sx, g.sy ], velocity: [ 'vel' + par, g.nx, g.ny ], velocityPrev: [ 'vel' + ( 1 - par ), g.nx, g.ny ],
			pressure: [ 'p' + this.pi, g.nx, g.ny ], divergence: [ 'div', g.nx, g.ny ], obstacle: [ 'obs', g.nx, g.ny ],
			curl: [ 'curl', R.curl.width, R.curl.height ], divPre: [ 'divPre', g.nx, g.ny ], divPost: [ 'divPost', g.nx, g.ny ]
		};
		const m = map[ kind ];
		if ( ! m ) throw new Error( `未知探针 ${kind}` );
		const [ key, W, H ] = m;
		const [ x0, y0, w, h ] = rect || [ 0, 0, W, H ];
		const out = new Float32Array( w * h * 4 );
		const U = this.U, T = PROBE_TILE_GPU;
		for ( let ty = 0; ty < h; ty += T ) for ( let tx = 0; tx < w; tx += T ) {

			this._withPasses( () => {

				U.tile.value.set( x0 + tx, y0 + ty, W, H );
				this._render( this.mat.probe[ key ], R.probe );

			} );
			const buf = await this.renderer.readRenderTargetPixelsAsync( R.probe, 0, 0, T, T );
			for ( let j = 0; j < T && ty + j < h; j ++ ) {

				const row = this.isWebGL ? T - 1 - j : j; // WebGL 读回按内存行（逻辑 j 翻转），WebGPU 按逻辑行
				for ( let i = 0; i < T && tx + i < w; i ++ ) for ( let c = 0; c < 4; c ++ ) out[ ( ( ty + j ) * w + tx + i ) * 4 + c ] = buf[ ( row * T + i ) * 4 + c ];

			}

		}

		return out;

	}

	/** 测试开关（S-F10）：下一步在 forces 与状态平流里注入 0/0，验证 NaN 清零有效。 */
	setNanTest( on ) {

		this.U.nanTest.value = on ? 1 : 0;

	}

	/** 编译全部 pass 变体（含三档障碍、钩子、重采样、拷贝、copyFrom、上传、探针）后清零（§5）。 */
	warm() {

		if ( this._warmed ) return;
		withNativeRandom( () => {

			const R = this.rt, M = this.mat, on = this._targetsOn;
			const g = on ? this._grid : this.gridFor();
			if ( ! on ) {

				this._sizeAll( g );
				this._setGridUniforms( g );

			}

			this._withPasses( () => {

				for ( const t of TIER_NAMES ) this._render( M.obstacle[ t ], R.obs );
				for ( const q of [ 0, 1 ] ) {

					this._render( M.curl[ q ], R.curl );
					this._render( M.forces[ q ], R.vel[ 1 - q ] );
					this._render( M.divergence[ q ], R.div );
					this._render( M.jacobi[ q ], R.p[ 1 - q ] );
					for ( const pq of [ 0, 1 ] ) this._render( M.gradient[ q ][ pq ], R.vel[ q ] );
					this._render( M.advectState[ q ], R.state[ 1 - q ] );
					this._render( M.advectVelocity[ q ], R.vel[ 1 - q ] );
					this._render( M.resampleVel[ q ], R.vel[ 1 - q ] );
					this._render( M.copyVel[ q ], R.vel[ 1 - q ] );
					this._render( M.resampleState[ q ], R.state[ 1 - q ] );
					this._render( M.copyState[ q ], R.state[ 1 - q ] );

				}

				this._render( M.copyWorldState, R.state[ 0 ] );
				this._render( M.copyWorldVel, R.vel[ 0 ] );
				if ( M.uploadVel ) this._render( M.uploadVel, R.vel[ 0 ] );
				if ( M.uploadState ) this._render( M.uploadState, R.state[ 0 ] );
				if ( R.divPre ) {

					this._render( M.copyDiv, R.divPre );
					for ( const q of [ 0, 1 ] ) this._render( M.divPost[ q ], R.divPost );

				}
				for ( const k of Object.keys( M.probe ) ) this._render( M.probe[ k ], R.probe );

			} );
			if ( on ) this._clearAll();
			else this._sizeAll( null );
			this._onTargets();

		} );
		this._warmed = true;

	}

	/** 已分配显存（KB）：按渲染目标实际尺寸与格式算（速度 RG16F 4 B、标量 R16F 2 B、RGBA16F 8 B），含探针 16 KB、烘焙与上传贴图。 */
	_allocatedKB() {

		const R = this.rt;
		if ( ! R ) return 0;
		const px = ( rt ) => rt.width * rt.height;
		const wide = this.halfFormats === 'rgba'; // 第 2 级回退：R / RG 都按 RGBA16F 8 B 计
		const vB = wide ? 8 : 4, sB = wide ? 8 : 2;
		let b = 0;
		for ( const rt of R.vel ) b += px( rt ) * vB;
		for ( const rt of R.p ) b += px( rt ) * sB;
		b += px( R.div ) * sB + px( R.curl ) * sB + px( R.obs ) * 8;
		for ( const rt of [ R.divPre, R.divPost ] ) if ( rt ) b += px( rt ) * sB;
		for ( const rt of R.state ) b += px( rt ) * 8;
		if ( this.bakers.length && this._targetsOn ) {

			const t = this.baked[ this.tier ];
			b += t.image.width * t.image.height * 16;

		}

		for ( const t of [ this.upload.velocity, this.upload.state ] ) if ( t ) b += t.image.width * t.image.height * 8;
		b += px( R.probe ) * 16; // RGBA32F 16 B/px（激活 32×32 = 16 KB，关闭态 1×1 = 0.0156 KB）
		return b / 1024;

	}

	activeRes() {

		if ( ! this._targetsOn ) return { res: [ 1, 1 ], stateRes: [ 1, 1 ] };
		return { res: [ this.rt.vel[ 0 ].width, this.rt.vel[ 0 ].height ], stateRes: [ this.rt.state[ 0 ].width, this.rt.state[ 0 ].height ] };

	}

	info() {

		const i = super.info();
		const a = this.activeRes();
		i.activeRes = a.res;
		i.activeStateRes = a.stateRes;
		return i;

	}

	sampleVelocity() {

		throw new Error( 'sampleVelocity / sampleState 只有 CPU 后端（GPU 读回有 1–3 帧延迟，会破坏确定性，§0.2）' );

	}

	sampleState() {

		throw new Error( 'sampleVelocity / sampleState 只有 CPU 后端' );

	}

	dispose() {

		if ( this.present && this.director ) this.release();
		const R = this.rt;
		for ( const rt of [ ...R.vel, ...R.p, R.div, R.curl, R.obs, ...R.state, R.probe, R.divPre, R.divPost ] ) if ( rt ) rt.dispose();
		const seen = new Set();
		for ( const t of Object.values( this.baked ) ) if ( ! seen.has( t ) ) {

			seen.add( t );
			t.dispose();

		}

		if ( ! seen.has( this._blank ) ) this._blank.dispose();
		for ( const t of [ this.upload.velocity, this.upload.state ] ) if ( t ) t.dispose();
		const mats = [];
		const walk = ( v ) => {

			if ( ! v ) return;
			if ( v.isMaterial ) mats.push( v );
			else if ( Array.isArray( v ) ) v.forEach( walk );
			else if ( typeof v === 'object' ) Object.values( v ).forEach( walk );

		};

		walk( this.mat );
		for ( const m of new Set( mats ) ) m.dispose();
		this.quad.geometry.dispose();

	}

}

const _hf = new Float32Array( 1 ), _hu = new Uint32Array( _hf.buffer );
/** float → 半精度位（就近偶舍入，与 toHalf 同一结果）。 */
export function toHalfBits( x ) {

	const v = toHalf( x );
	if ( v !== v ) return 0x7e00;
	if ( v === Infinity ) return 0x7c00;
	if ( v === - Infinity ) return 0xfc00;
	_hf[ 0 ] = v;
	const b = _hu[ 0 ], s = ( b >>> 16 ) & 0x8000, e = ( b >>> 23 ) & 0xff, m = b & 0x7fffff;
	if ( e === 0 ) return s;
	const he = e - 127 + 15;
	if ( he <= 0 ) return s | ( ( m | 0x800000 ) >>> ( 14 - he ) );
	return s | ( he << 10 ) | ( m >>> 13 );

}

// 每个渲染器的半浮点探测结果（§4.7）。以渲染器为键的 WeakMap，同 fluid-core 的登记表：不是共享的 GPU 资源，渲染器释放后自动回收。
const DETECTED = new WeakMap();

/** 取这个渲染器的探测结果（detectHalfFloat 跑过才有，否则 null）。 */
export function fluidDetected( renderer ) {

	return renderer ? DETECTED.get( renderer ) || null : null;

}

/**
 * 工厂（§3、§4.7 回退阶梯）。探测是异步的（建 4 × 4 目标写已知值、读回比对，不靠捕获异常），所以分两步：
 *   示范 / 页面启动时 await detectHalfFloat(renderer) 一次（结果按渲染器缓存）；之后同步的 createFluidSim 按缓存结果选级：
 *   第 1 级 GPU 原生格式；第 2 级 GPU 全部 RGBA16F（halfFormats 'rgba'）；第 3 级 CpuFluidSim（low 网格 30 Hz）。
 *   回退时 HUD 文本在 info().note，级别在 info().fallbackLevel（0 = 没探测过，按第 1 级走）。
 *   opts.detect 可直接给探测结果（单测用）；opts.halfFormats 'rgba' 是第 2 级的强制开关；backend 'gpu' / 'cpu' 跳过阶梯直接选。
 * GPU 后端用 init({ velocity / state }) 时必须在这里声明 uploads: { velocity, state }（上传贴图按三档最大尺寸在构造时建，运行期不新建对象）。
 */
export function createFluidSim( renderer, opts = {} ) {

	const be = opts.backend || 'auto';
	if ( be === 'cpu' ) return new CpuFluidSim( renderer, opts );
	if ( be === 'gpu' ) {

		const sim = new FluidSim( renderer, opts );
		if ( sim.halfFormats === 'rgba' ) sim.note = fluidFallback( { formats: { R: false, RG: false, RGBA: true } } ).note;
		sim.fallbackLevel = sim.halfFormats === 'rgba' ? 2 : 1;
		return sim;

	}

	const fb = fluidFallback( opts.detect !== undefined ? opts.detect : fluidDetected( renderer ) );
	const sim = fb.backend === 'cpu' ? new CpuFluidSim( renderer, cpuFallbackOpts( opts ) )
		: new FluidSim( renderer, Object.assign( {}, opts, { halfFormats: opts.halfFormats === 'rgba' ? 'rgba' : fb.halfFormats } ) );
	sim.note = sim.halfFormats === 'rgba' && fb.level < 2 ? fluidFallback( { formats: { R: false, RG: false, RGBA: true } } ).note : fb.note;
	sim.fallbackLevel = sim.halfFormats === 'rgba' && fb.level < 2 ? 2 : fb.level;
	return sim;

}

/** 回退阶梯第 1 级探测（§4.7）：建 4 × 4 目标写已知值，读回比对。返回 { ok, formats: { R, RG, RGBA } }。异步，测试 / 示范启动时调。 */
export async function detectHalfFloat( renderer ) {

	const out = {};
	for ( const [ name, fmt ] of [ [ 'R', RedFormat ], [ 'RG', RGFormat ], [ 'RGBA', RGBAFormat ] ] ) {

		const rt = new RenderTarget( 4, 4, rtOpts( fmt ) );
		const probe = new RenderTarget( 4, 4, rtOpts( RGBAFormat, FloatType ) );
		const m1 = constPass( [ 0.375, - 1.25, 2.5, 3 ], 'fluid-detect-write' ), m2 = copyPass( rt.texture, 'fluid-detect-copy' );
		const q = new QuadMesh();
		const prev = renderer.getRenderTarget();
		try {

			q.material = m1; renderer.setRenderTarget( rt ); q.render( renderer );
			q.material = m2; renderer.setRenderTarget( probe ); q.render( renderer );
			renderer.setRenderTarget( prev );
			const buf = await renderer.readRenderTargetPixelsAsync( probe, 0, 0, 4, 4 );
			const want = [ 0.375, - 1.25, 2.5, 3 ].slice( 0, name === 'R' ? 1 : name === 'RG' ? 2 : 4 );
			out[ name ] = want.every( ( v, c ) => Math.abs( buf[ c ] - v ) < 1e-3 );

		} catch ( e ) {

			out[ name ] = false;

		} finally {

			renderer.setRenderTarget( prev );
			rt.dispose(); probe.dispose(); m1.dispose(); m2.dispose(); q.geometry.dispose();

		}

	}

	const res = { ok: out.R && out.RG && out.RGBA, formats: out, rounding: out.RGBA ? await detectHalfRounding( renderer ) : 'unknown' };
	DETECTED.set( renderer, res );
	return res;

}

/**
 * 半浮点渲染目标写入 float32 时的舍入方式（第 3 次返修）：写 1 + 0.75 ulp、−(1 + 0.75 ulp)、0.3、1 + 0.25 ulp 读回。
 * 'nearest'（就近偶舍入：1 + ulp、−(1 + ulp)、0.30005、1）| 'zero'（向零截断：1、−1、0.29980、1）| 'unknown'。
 * CPU 参考（CpuFluid quantize 'half' / 'half-rtz'）按它选，对拍才对得上（本机两后端都是 'zero'）。
 */
async function detectHalfRounding( renderer ) {

	const u = 2 ** - 10;
	const vals = [ 1 + 0.75 * u, - ( 1 + 0.75 * u ), 0.3, 1 + 0.25 * u ];
	const rt = new RenderTarget( 4, 4, rtOpts( RGBAFormat ) );
	const probe = new RenderTarget( 4, 4, rtOpts( RGBAFormat, FloatType ) );
	const m1 = constPass( vals, 'fluid-detect-round' ), m2 = copyPass( rt.texture, 'fluid-detect-round-copy' );
	const q = new QuadMesh();
	const prev = renderer.getRenderTarget();
	try {

		q.material = m1; renderer.setRenderTarget( rt ); q.render( renderer );
		q.material = m2; renderer.setRenderTarget( probe ); q.render( renderer );
		renderer.setRenderTarget( prev );
		const buf = await renderer.readRenderTargetPixelsAsync( probe, 0, 0, 1, 1 );
		const got = [ buf[ 0 ], buf[ 1 ], buf[ 2 ], buf[ 3 ] ];
		const same = ( f ) => vals.every( ( v, i ) => got[ i ] === f( v ) );
		return same( toHalf ) ? 'nearest' : same( toHalfRtz ) ? 'zero' : 'unknown';

	} catch ( e ) {

		return 'unknown';

	} finally {

		renderer.setRenderTarget( prev );
		rt.dispose(); probe.dispose(); m1.dispose(); m2.dispose(); q.geometry.dispose();

	}

}

/** 按探测到的舍入方式给 CPU 参考选量化模式（'half' 就近、'half-rtz' 截断；没探测过或 unknown 按 'half'）。 */
export function cpuQuantizeFor( renderer ) {

	const d = fluidDetected( renderer );
	return d && d.rounding === 'zero' ? 'half-rtz' : 'half';

}

export { MAX_STATICS };
