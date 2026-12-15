// fluid-cpu-sim.js —— CpuFluidSim：与 GPU 后端同一 API 的 CPU 后端（FLUID-DESIGN v1.6 §2.1、§3、§4.7 第 3 级回退、D13 贴地尾流）。
//
// 逻辑与数值都在 fluid-cpu.js 的 CpuSimCore（FluidSimBase + CpuFluid，同一套 pass 与顺序）；这里只加显示用的数据贴图与节点：
// 每步把状态两份、速度、障碍（与旋度）上传成 Float32 RGBA 的 DataTexture，显示材质读 displayNodes() 的 TextureNode（每步换绑 .value，材质从不换）。
// 三档与「关闭（1 × 1）」四套数据贴图在构造时建齐（运行中换档只换 .value、不新建 three 对象）；只有当前那套会被上传，allocatedKB 只计它。
import { DataTexture, RGBAFormat, FloatType, NearestFilter, ClampToEdgeWrapping } from 'three/webgpu';
import { texture, uniform, vec2 } from 'three/tsl';
import { TIER_NAMES, FLUID_TIERS } from './fluid-core.js';
import { CpuSimCore } from './fluid-cpu.js';
import { withNativeRandom } from '../rng.js';

function makeTex( w, h ) {

	const data = new Float32Array( Math.max( 1, w * h ) * 4 );
	const t = new DataTexture( data, w, h, RGBAFormat, FloatType );
	t.minFilter = NearestFilter;
	t.magFilter = NearestFilter;
	t.wrapS = t.wrapT = ClampToEdgeWrapping;
	t.generateMipmaps = false;
	t.flipY = false;
	t.needsUpdate = true;
	return t;

}

export class CpuFluidSim extends CpuSimCore {

	constructor( renderer, o = {} ) {

		super( o ); // 基类构造里的 _resizeTargets → _onTargets 在贴图建好前直接返回
		this.renderer = renderer;
		this.upload = o.upload !== false;
		this.passBudget = false; // CPU 后端不占 GPU pass 预算（§3 约定），另记 CPU ms / 步
		withNativeRandom( () => {

			this.sets = {};
			for ( const t of TIER_NAMES ) {

				const g = this.gridFor( t );
				this.sets[ t ] = { g, state: [ makeTex( g.sx, g.sy ), makeTex( g.sx, g.sy ) ], velocity: makeTex( g.nx, g.ny ), obstacle: makeTex( g.nx, g.ny ),
					curl: FLUID_TIERS[ t ].curl ? makeTex( g.nx, g.ny ) : makeTex( 1, 1 ) };

			}

			this.sets.off = { g: { nx: 1, ny: 1, sx: 1, sy: 1 }, state: [ makeTex( 1, 1 ), makeTex( 1, 1 ) ], velocity: makeTex( 1, 1 ), obstacle: makeTex( 1, 1 ), curl: makeTex( 1, 1 ) };
			this._ambient = uniform( vec2( 0, 0 ) );
			this._mix = uniform( 1 );
			this._gridU = uniform( vec2( 1, 1 ) );
			this._stateU = uniform( vec2( 1, 1 ) );
			this._sizeU = uniform( vec2( this.size[ 0 ], this.size[ 1 ] ) );
			const s0 = this.sets.off;
			this._nodes = {
				state: texture( s0.state[ 0 ] ), statePrev: texture( s0.state[ 1 ] ), velocity: texture( s0.velocity ),
				curl: texture( s0.curl ), obstacle: texture( s0.obstacle ),
				mixWeight: this._mix, ambient: this._ambient, gridSize: this._gridU, stateSize: this._stateU, size: this._sizeU, time: uniform( 0 )
			};
			this._onTargets();

		} );

	}

	_set() {

		return this._targetsOn ? this.sets[ this.tier ] : this.sets.off;

	}

	/** 目标变化或推进后：换绑当前那套贴图并上传。 */
	_onTargets() {

		if ( ! this.sets ) return; // 基类构造期间贴图还没建
		const s = this._set();
		const n = this._nodes;
		n.state.value = s.state[ 0 ];
		n.statePrev.value = s.state[ 1 ];
		n.velocity.value = s.velocity;
		n.curl.value = s.curl;
		n.obstacle.value = s.obstacle;
		this._gridU.value.set( s.g.nx, s.g.ny );
		this._stateU.value.set( s.g.sx, s.g.sy );
		this._mix.value = this.mixWeight;
		n.time.value = this.time;
		this._sizeU.value.set( s.g.size ? s.g.size[ 0 ] : this.size[ 0 ], s.g.size ? s.g.size[ 1 ] : this.size[ 1 ] );
		const A = this.pack( 0 ).A;
		this._ambient.value.set( A[ 0 ], A[ 1 ] );
		if ( ! this._targetsOn || ! this.upload ) return;
		const f = this.fluid, g = f.g;
		// 槽 0 = 本步写的那份（state），槽 1 = 另一份（statePrev）
		s.state[ 0 ].image.data.set( f.stateCur.subarray( 0, g.sx * g.sy * 4 ) );
		s.state[ 1 ].image.data.set( f.statePrev.subarray( 0, g.sx * g.sy * 4 ) );
		const vd = s.velocity.image.data, od = s.obstacle.image.data, v = f.velocity;
		for ( let c = 0; c < g.nx * g.ny; c ++ ) {

			vd[ c * 4 ] = v[ c * 2 ]; vd[ c * 4 + 1 ] = v[ c * 2 + 1 ];
			od[ c * 4 ] = f.obs[ c * 4 ]; od[ c * 4 + 1 ] = f.obs[ c * 4 + 1 ]; od[ c * 4 + 2 ] = f.obs[ c * 4 + 2 ];

		}

		if ( FLUID_TIERS[ this.tier ].curl ) {

			const cd = s.curl.image.data;
			for ( let c = 0; c < g.nx * g.ny; c ++ ) cd[ c * 4 ] = f.curl[ c ];
			s.curl.needsUpdate = true;

		}

		for ( const t of [ s.state[ 0 ], s.state[ 1 ], s.velocity, s.obstacle ] ) t.needsUpdate = true;

	}

	step( dt ) {

		const r = super.step( dt );
		if ( this._mix ) {

			this._mix.value = this.mixWeight;
			this._nodes.time.value = this.time;

		}

		return r;

	}

	/** 显示与车道扩展节点（构造时建好；每步末尾换绑 .value）。 */
	displayNodes() {

		return this._nodes;

	}

	dispose() {

		for ( const s of Object.values( this.sets ) ) for ( const t of [ s.state[ 0 ], s.state[ 1 ], s.velocity, s.obstacle, s.curl ] ) t.dispose();
		super.dispose();

	}

}
