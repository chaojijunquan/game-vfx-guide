// fluid-passes.js —— GPU 后端各 pass 的 TSL 节点构造器（FLUID-DESIGN v1.6 §4.2、§4.3）。
//
// 每个函数逐条复刻 fluid-cpu.js 里同名 pass 的公式（同一套取样、邻居规则、夹紧顺序、同一个 pcgHash），浏览器里由 tests/browser/fluid_check.py 逐 pass 对拍。
// 约定：
//   - 格坐标用 screenCoordinate（两后端都按 WebGPU 约定，y = 0 在上）取整；渲染目标贴图的 textureLoad 在 WebGL 下 three 也按同一约定翻 y，
//     所以「写第 (i, j) 格」与「读第 (i, j) 格」两后端一致（逻辑 j = 0 对应面片底边那一行，读回时 WebGL 要按行翻转，见 fluid-sim.js probe）。
//   - 取样一律 textureLoad + 手写插值，越界手动夹边；不用硬件过滤。
//   - NaN / Inf 清零用位模式判定（floatBitsToUint 的指数位全 1），不依赖 x != x（编译器可能优化掉，S-F10）。
//   - 每个 pass 一个 NodeMaterial（只设 fragmentNode；模拟 pass 不进场景、不走 addMesh、不挂 MRT），贴图绑定在构造时定死（ping-pong 两套），pass 之间不改 TextureNode.value。
// 不碰模块级共享状态：所有 uniform 都由 makeFluidUniforms() 按实例新建。
import { NodeMaterial, NoBlending, Vector2, Vector3, Vector4 } from 'three/webgpu';
import {
	Fn, If, Loop, float, int, uint, vec2, vec4, ivec2, uniform, uniformArray, textureLoad, screenCoordinate,
	floor, min, max, abs, sqrt, exp, pow, clamp, select, floatBitsToUint, uintBitsToFloat, length
} from 'three/tsl';
import { HALF_EPS, VEL_CLAMP, TEMP_CLAMP, SCALAR_CLAMP, SOLID_CLEAR_CELLS, SOURCE_PULL, CARRY_RATE, SOURCE_SUBSTEPS, WARM_START, EXIT_NOISE_CELL, MAX_SOURCES, MAX_IMPULSES, MAX_COLLIDERS, MAX_STATICS, MAX_REACTION_PARAMS } from './fluid-core.js';
import { VORT_SCALE, NOISE_CURL_K, NOISE_CURL_CELL, SOLID_FAR, testReactionCpu } from './fluid-cpu.js';

export const COLLIDER_VEC4 = 9; // 每个碰撞体（解析静态 + 动态）占的 vec4 数
const MAX_SDF = MAX_STATICS + MAX_COLLIDERS;

/** 一个 sim 实例的全部 uniform（每实例新建，§3「没有模块级共享状态」）。 */
export function makeFluidUniforms() {

	const v4 = ( n ) => Array.from( { length: n }, () => new Vector4() );
	return {
		grid: uniform( new Vector4( 1, 1, 1, 1 ) ), // nx, ny, sx, sy
		k: uniform( 1 ), dx: uniform( 1 ), h: uniform( 1 / 60 ),
		A: uniform( new Vector2() ), F: uniform( new Vector2() ), carryT: uniform( new Vector2() ), upTB: uniform( new Vector2( 0, 1 ) ), yawCos: uniform( 1 ),
		pull: uniform( new Vector3() ), // 源回拉「只补不减」：d̂x, d̂y, keep（§4.4 方案 A，pk.pull）
		origin: uniform( new Vector3() ), T: uniform( new Vector3( 1, 0, 0 ) ), B: uniform( new Vector3( 0, 1, 0 ) ), anchor: uniform( new Vector2() ),
		open: uniform( new Vector4() ), band: uniform( new Vector4() ), sponge: uniform( new Vector4() ), rate: uniform( new Vector4() ), // 左、右、下、上
		exitNoise: uniform( 0.4 ), topNoise: uniform( new Vector2() ), noiseOff: uniform( new Vector2() ),
		step: uniform( 0, 'uint' ), noiseStep: uniform( 0, 'uint' ), seed: uniform( 0, 'uint' ), stepF: uniform( 0 ),
		cmb: uniform( new Vector4( 0.35, 6, 1.4, 0.35 ) ), cmbExpand: uniform( 0.6 ), // ignite, burnRate, heatPerFuel, sootPerFuel
		dec: uniform( new Vector4() ), decVel: uniform( 1 ), // cool, radiate, soot, fuel；decVel = e^{−decay.velocity·h}
		force: uniform( new Vector4() ), // buoyancy, sootWeight, ε·VORT_SCALE, noiseCurl
		useCurl: uniform( 0 ), inlineCurl: uniform( 0 ), fire: uniform( 1 ), warm: uniform( 0 ),
		src: uniformArray( v4( MAX_SOURCES * 3 ), 'vec4' ), srcN: uniform( 0, 'int' ),
		imp: uniformArray( v4( MAX_IMPULSES * 3 ), 'vec4' ), impN: uniform( 0, 'int' ),
		col: uniformArray( v4( MAX_SDF * COLLIDER_VEC4 ), 'vec4' ), colN: uniform( 0, 'int' ), baked: uniform( 0 ),
		rp: uniformArray( v4( MAX_REACTION_PARAMS / 4 ), 'vec4' ),
		nanTest: uniform( 0 ), zero: uniform( 0 ),
		// 重采样 / 拷贝 / 探针用
		srcGrid: uniform( new Vector4( 1, 1, 1, 1 ) ), srcDx: uniform( 1 ), srcK: uniform( 1 ),
		mapA: uniform( new Vector4( 1, 0, 0, 1 ) ), mapO: uniform( new Vector2() ), velA: uniform( new Vector4( 1, 0, 0, 1 ) ), srcSize: uniform( new Vector2( 1, 1 ) ),
		tile: uniform( new Vector4( 0, 0, 1, 1 ) ) // 探针：x0, y0, 源宽, 源高
	};

}

/** 把 FluidSimBase.pack(h) 的数据写进 uniform（GPU 后端每步调一次）。 */
export function writeUniforms( U, pk ) {

	U.grid.value.set( pk.nx, pk.ny, pk.sx, pk.sy );
	U.k.value = pk.k; U.dx.value = pk.dx; U.h.value = pk.h;
	U.A.value.set( pk.A[ 0 ], pk.A[ 1 ] ); U.F.value.set( pk.F[ 0 ], pk.F[ 1 ] );
	const target = pk.carryTarget;
	U.carryT.value.set( target[ 0 ], target[ 1 ] );
	const pl = pk.pull || [ 0, 0, 0 ];
	U.pull.value.set( pl[ 0 ], pl[ 1 ], pl[ 2 ] );
	U.upTB.value.set( pk.upTB[ 0 ], pk.upTB[ 1 ] ); U.yawCos.value = pk.yawCos;
	U.origin.value.set( ...pk.origin ); U.T.value.set( ...pk.T ); U.B.value.set( ...pk.B ); U.anchor.value.set( pk.anchor[ 0 ], pk.anchor[ 1 ] );
	const e = pk.edges, side = [ e.left, e.right, e.bottom, e.top ];
	U.open.value.set( ...side.map( ( s ) => s.open ? 1 : 0 ) );
	U.band.value.set( ...side.map( ( s ) => s.bandM ) );
	U.sponge.value.set( ...side.map( ( s ) => s.spongeM ) );
	U.rate.value.set( ...side.map( ( s ) => s.rate ) );
	U.topNoise.value.set( pk.topNoise ?? 0, pk.time );
	U.exitNoise.value = pk.exitNoise; U.noiseOff.value.set( pk.noiseOffset[ 0 ], pk.noiseOffset[ 1 ] );
	U.step.value = ( pk.step >>> 0 ) & 4095; U.noiseStep.value = Math.floor( pk.step / 6 ) & 4095; U.seed.value = pk.seed >>> 0; U.stepF.value = pk.step;
	const c = pk.combustion, d = pk.decay, f = pk.forces;
	U.cmb.value.set( c.ignite, c.burnRate, c.heatPerFuel, c.sootPerFuel ); U.cmbExpand.value = c.expand || 0;
	U.dec.value.set( d.cool, d.radiate, d.soot, d.fuel ); U.decVel.value = Math.exp( - d.velocity * pk.h );
	const buoy = pk.fire ? f.buoyancy : ( f.buoyancy ?? 0 ), sw = pk.fire ? f.sootWeight : ( f.sootWeight ?? 0 );
	U.force.value.set( buoy, sw, ( pk.vorticity || 0 ) * VORT_SCALE, pk.noiseCurl || 0 );
	U.useCurl.value = pk.curl && pk.vorticity > 0 ? 1 : 0; U.inlineCurl.value = ! pk.curl && pk.vorticity > 0 ? 1 : 0; U.fire.value = pk.fire ? 1 : 0;
	const S = U.src.array;
	for ( let i = 0; i < MAX_SOURCES; i ++ ) {

		const s = pk.sources[ i ];
		if ( ! s ) {

			S[ i * 3 ].set( 0, 0, 1, 1 ); S[ i * 3 + 1 ].set( 0, 0, 0, 0 ); S[ i * 3 + 2 ].set( 0, 0, 0, 0 );
			continue;

		}

		S[ i * 3 ].set( s.cx, s.cy, s.rx, s.ry ); S[ i * 3 + 1 ].set( s.fuel, s.heat, s.soot, s.noise ); S[ i * 3 + 2 ].set( s.jx, s.jy, s.expand, 0 );

	}

	U.srcN.value = pk.sources.length;
	const I = U.imp.array;
	for ( let i = 0; i < MAX_IMPULSES; i ++ ) {

		const m = pk.impulses[ i ];
		if ( ! m ) {

			I[ i * 3 ].set( 0, 0, 1, 0 ); I[ i * 3 + 1 ].set( 0, 0, 0, 0 ); I[ i * 3 + 2 ].set( 0, 0, 0, 0 );
			continue;

		}

		I[ i * 3 ].set( m.cx, m.cy, m.r, m.expand ); I[ i * 3 + 1 ].set( m.vx, m.vy, m.fuel, m.heat ); I[ i * 3 + 2 ].set( m.soot, 0, 0, 0 );

	}

	U.impN.value = pk.impulses.length;
	const all = pk.statics.concat( pk.colliders );
	const Cl = U.col.array;
	for ( let i = 0; i < MAX_SDF; i ++ ) {

		const p = all[ i ], o = i * COLLIDER_VEC4;
		if ( ! p ) {

			for ( let q = 0; q < COLLIDER_VEC4; q ++ ) Cl[ o + q ].set( 0, 0, 0, 0 );
			continue;

		}

		const s = p.shape, v = p.inv;
		Cl[ o ].set( p.code, s.R, s.r, s.height ); Cl[ o + 1 ].set( s.wall, s.len, s.R2, s.off ); Cl[ o + 2 ].set( s.thick, s.half[ 0 ], s.half[ 1 ], s.half[ 2 ] );
		Cl[ o + 3 ].set( v[ 0 ], v[ 1 ], v[ 2 ], v[ 9 ] ); Cl[ o + 4 ].set( v[ 3 ], v[ 4 ], v[ 5 ], v[ 10 ] ); Cl[ o + 5 ].set( v[ 6 ], v[ 7 ], v[ 8 ], v[ 11 ] );
		Cl[ o + 6 ].set( p.center[ 0 ], p.center[ 1 ], p.center[ 2 ], 0 ); Cl[ o + 7 ].set( p.vel[ 0 ], p.vel[ 1 ], p.vel[ 2 ], 0 ); Cl[ o + 8 ].set( p.ang[ 0 ], p.ang[ 1 ], p.ang[ 2 ], 0 );

	}

	U.colN.value = Math.min( all.length, MAX_SDF );
	U.baked.value = pk.bakedStatic ? 1 : 0;
	const R = U.rp.array;
	for ( let i = 0; i < MAX_REACTION_PARAMS / 4; i ++ ) R[ i ].set( pk.reactionParams[ i * 4 ], pk.reactionParams[ i * 4 + 1 ], pk.reactionParams[ i * 4 + 2 ], pk.reactionParams[ i * 4 + 3 ] );

}

// ---------------------------------------------------------------------------
// 小工具（节点）
// ---------------------------------------------------------------------------
/** NaN / Inf → 0（位模式：指数位全 1）。 */
export const fin = ( x ) => select( floatBitsToUint( x ).bitAnd( uint( 0x7f800000 ) ).equal( uint( 0x7f800000 ) ), float( 0 ), x );

/** 本像素的格坐标（int）。 */
const cellIJ = () => ivec2( floor( screenCoordinate.xy ) );

const clampI = ( v, a, b ) => min( max( v, a ), b );

/** pcg（uint 域，与 three.tsl.js hash 同一组常数），返回 uint。 */
export const pcgNode = ( v ) => {

	const state = uint( v ).mul( uint( 747796405 ) ).add( uint( 2891336453 ) );
	const word = state.shiftRight( state.shiftRight( uint( 28 ) ).add( uint( 4 ) ) ).bitXor( state ).mul( uint( 277803737 ) );
	return word.shiftRight( uint( 22 ) ).bitXor( word );

};

/** pcgHashU(cell, step, seed) ∈ [0, 1)：(h >> 8) × 2⁻²⁴。step 已在 CPU 侧 & 4095。 */
export const pcgHashUNode = ( cell, step, seed ) => float( pcgNode( pcgNode( pcgNode( cell ).bitXor( uint( step ) ) ).bitXor( uint( seed ) ) ).shiftRight( uint( 8 ) ) ).mul( 1 / 16777216 );

/** 值噪声（与 fluid-core.js valueNoise2 同一算法）。 */
export const valueNoiseNode = ( x, y, step, seed ) => {

	const ix = floor( x ), iy = floor( y );
	const fx = x.sub( ix ), fy = y.sub( iy );
	const sx = fx.mul( fx ).mul( float( 3 ).sub( fx.mul( 2 ) ) ), sy = fy.mul( fy ).mul( float( 3 ).sub( fy.mul( 2 ) ) );
	const id = ( i, j ) => uint( int( i ).add( 32768 ) ).bitAnd( uint( 0xffff ) ).bitOr( uint( int( j ).add( 32768 ) ).bitAnd( uint( 0xffff ) ).shiftLeft( uint( 16 ) ) );
	const a = pcgHashUNode( id( ix, iy ), step, seed ), b = pcgHashUNode( id( ix.add( 1 ), iy ), step, seed );
	const d = pcgHashUNode( id( ix, iy.add( 1 ) ), step, seed ), e = pcgHashUNode( id( ix.add( 1 ), iy.add( 1 ) ), step, seed );
	const ab = a.add( b.sub( a ).mul( sx ) ), de = d.add( e.sub( d ).mul( sx ) );
	return ab.add( de.sub( ab ).mul( sy ) );

};

const catmull = ( p0, p1, p2, p3, t ) => {

	const t2 = t.mul( t ), t3 = t2.mul( t );
	return p1.mul( 2 ).add( p2.sub( p0 ).mul( t ) ).add( p0.mul( 2 ).sub( p1.mul( 5 ) ).add( p2.mul( 4 ) ).sub( p3 ).mul( t2 ) ).add( p0.negate().add( p1.mul( 3 ) ).sub( p2.mul( 3 ) ).add( p3 ).mul( t3 ) ).mul( 0.5 );

};

/** 速度类（格心在 (i + 0.5)·dx）双线性，tex 是 nx × ny 的贴图；返回 vec4（.xy 有效）。与 CPU sampleVel / sampleScalar 同式。 */
export const bilinearNode = ( tex, nx, ny, dx, x, y ) => {

	const qx = clamp( x.div( dx ).sub( 0.5 ), 0, nx.sub( 1 ) ), qy = clamp( y.div( dx ).sub( 0.5 ), 0, ny.sub( 1 ) );
	const i0 = min( floor( qx ), max( nx.sub( 2 ), 0 ) ), j0 = min( floor( qy ), max( ny.sub( 2 ), 0 ) );
	const tx = qx.sub( i0 ), ty = qy.sub( j0 );
	const i1 = min( i0.add( 1 ), nx.sub( 1 ) ), j1 = min( j0.add( 1 ), ny.sub( 1 ) );
	const L = ( i, j ) => textureLoad( tex, ivec2( int( i ), int( j ) ) );
	const a = L( i0, j0 ), b = L( i1, j0 ), c = L( i0, j1 ), d = L( i1, j1 );
	const top = a.add( b.sub( a ).mul( tx ) ), bot = c.add( d.sub( c ).mul( tx ) );
	return top.add( bot.sub( top ).mul( ty ) );

};

/** 状态单调三次（16 次取样 Catmull-Rom，结果夹到回溯点 4 近邻 [min, max]），与 CPU sampleStateCubic 同式。 */
export const stateCubicNode = ( tex, sx, sy, ds, x, y ) => {

	const px = x.div( ds ).sub( 0.5 ), py = y.div( ds ).sub( 0.5 );
	const i0 = floor( px ), j0 = floor( py );
	const tx = px.sub( i0 ), ty = py.sub( j0 );
	const ix = [ - 1, 0, 1, 2 ].map( ( o ) => int( clamp( i0.add( o ), 0, sx.sub( 1 ) ) ) );
	const jy = [ - 1, 0, 1, 2 ].map( ( o ) => int( clamp( j0.add( o ), 0, sy.sub( 1 ) ) ) );
	const L = ( i, j ) => textureLoad( tex, ivec2( i, j ) );
	const rows = jy.map( ( j ) => catmull( L( ix[ 0 ], j ), L( ix[ 1 ], j ), L( ix[ 2 ], j ), L( ix[ 3 ], j ), tx ) );
	const v = catmull( rows[ 0 ], rows[ 1 ], rows[ 2 ], rows[ 3 ], ty );
	const a = L( ix[ 1 ], jy[ 1 ] ), b = L( ix[ 2 ], jy[ 1 ] ), d = L( ix[ 1 ], jy[ 2 ] ), e = L( ix[ 2 ], jy[ 2 ] );
	return clamp( v, min( min( a, b ), min( d, e ) ), max( max( a, b ), max( d, e ) ) );

};

/** 状态双线性（像素心在 (I + 0.5)·ds），给换档重采样与 copyFrom。 */
export const stateLinearNode = ( tex, sx, sy, ds, x, y ) => bilinearNode( tex, sx, sy, ds, x, y );

/** 各开边的海绵权重取最大（与 CPU spongeWeight 同式）。 */
const spongeNode = ( U, x, y ) => {

	const W = U.grid.x.mul( U.dx ), H = U.grid.y.mul( U.dx );
	const one = ( on, sp, d ) => select( on.greaterThan( 0.5 ).and( sp.greaterThan( 0 ) ), float( 1 ).sub( d.div( max( sp, 1e-9 ) ) ), float( 0 ) );
	const w = max( max( one( U.open.x, U.sponge.x, x ), one( U.open.y, U.sponge.y, W.sub( x ) ) ), max( one( U.open.z, U.sponge.z, y ), one( U.open.w, U.sponge.w, H.sub( y ) ) ) );
	return clamp( w, 0, 1 );

};

/** forces 里速度用的海绵权重 vec2(侧边与底边, 顶边)（与 CPU spongeWeightsVel 同式；顶边只压入流与切向，第 4 次返修）。 */
const spongeVelNode = ( U, x, y ) => {

	const W = U.grid.x.mul( U.dx ), H = U.grid.y.mul( U.dx );
	const one = ( on, sp, d ) => select( on.greaterThan( 0.5 ).and( sp.greaterThan( 0 ) ), float( 1 ).sub( d.div( max( sp, 1e-9 ) ) ), float( 0 ) );
	const ws = max( max( one( U.open.x, U.sponge.x, x ), one( U.open.y, U.sponge.y, W.sub( x ) ) ), one( U.open.z, U.sponge.z, y ) );
	return vec2( clamp( ws, 0, 1 ), clamp( one( U.open.w, U.sponge.w, H.sub( y ) ), 0, 1 ) );

};

const ellipseNode = ( U, s, x, y ) => {

	const c = U.src.element( s.mul( 3 ) );
	const ax = x.sub( c.x ).div( max( c.z, 1e-6 ) ), ay = y.sub( c.y ).div( max( c.w, 1e-6 ) );
	return clamp( float( 1 ).sub( ax.mul( ax ) ).sub( ay.mul( ay ) ), 0, 1 );

};

const discNode = ( U, s, x, y ) => {

	const c = U.imp.element( s.mul( 3 ) );
	const dx = x.sub( c.x ), dy = y.sub( c.y );
	return max( float( 1 ).sub( dx.mul( dx ).add( dy.mul( dy ) ).div( max( c.z.mul( c.z ), 1e-12 ) ) ), 0 );

};

const len2 = ( x, y ) => sqrt( x.mul( x ).add( y.mul( y ) ) );
const len3 = ( x, y, z ) => sqrt( x.mul( x ).add( y.mul( y ) ).add( z.mul( z ) ) );

/** 第 c 个碰撞体在世界点 pw 的 SDF（米），与 fluid-core.js sdfLocal 同式。 */
const colliderSdfNode = ( U, c, pw ) => {

	const base = c.mul( COLLIDER_VEC4 );
	const P = ( q ) => U.col.element( base.add( q ) );
	const v0 = P( 0 ), v1 = P( 1 ), v2 = P( 2 ), r0 = P( 3 ), r1 = P( 4 ), r2 = P( 5 );
	const x = r0.x.mul( pw.x ).add( r0.y.mul( pw.y ) ).add( r0.z.mul( pw.z ) ).add( r0.w ).toVar();
	const y = r1.x.mul( pw.x ).add( r1.y.mul( pw.y ) ).add( r1.z.mul( pw.z ) ).add( r1.w ).toVar();
	const z = r2.x.mul( pw.x ).add( r2.y.mul( pw.y ) ).add( r2.z.mul( pw.z ) ).add( r2.w ).toVar();
	const code = v0.x, R = v0.y, r = v0.z, height = v0.w, wall = v1.x, len = v1.y, R2 = v1.z, off = v1.w, thick = v2.x;
	const d = float( 1e6 ).toVar();
	If( code.lessThan( 1.5 ), () => {

		d.assign( len3( x, y, z ).sub( R ) );

	} ).ElseIf( code.lessThan( 2.5 ), () => {

		const yy = y.sub( clamp( y, len.negate(), len ) );
		d.assign( len3( x, yy, z ).sub( r ) );

	} ).ElseIf( code.lessThan( 3.5 ), () => {

		d.assign( len2( len2( x, z ).sub( R ), y ).sub( r ) );

	} ).ElseIf( code.lessThan( 4.5 ), () => {

		const qx = abs( x ).sub( v2.y ), qy = abs( y ).sub( v2.z ), qz = abs( z ).sub( v2.w );
		d.assign( len3( max( qx, 0 ), max( qy, 0 ), max( qz, 0 ) ).add( min( max( max( qx, qy ), qz ), 0 ) ) );

	} ).ElseIf( code.lessThan( 5.5 ), () => {

		const ddx = len2( x, z ).sub( R ), ddy = abs( y ).sub( len );
		d.assign( min( max( ddx, ddy ), 0 ).add( len2( max( ddx, 0 ), max( ddy, 0 ) ) ) );

	} ).ElseIf( code.lessThan( 6.5 ), () => {

		const h2 = height.mul( 0.5 );
		const ox = len2( x, z ).sub( R ), oy = abs( y.sub( h2 ) ).sub( h2 );
		const outer = min( max( ox, oy ), 0 ).add( len2( max( ox, 0 ), max( oy, 0 ) ) );
		const ih = height.add( 1 ).sub( wall ).mul( 0.5 ), ic = wall.add( ih );
		const ix = len2( x, z ).sub( R.sub( wall ) ), iy = abs( y.sub( ic ) ).sub( ih );
		const inner = min( max( ix, iy ), 0 ).add( len2( max( ix, 0 ), max( iy, 0 ) ) );
		d.assign( max( outer, inner.negate() ) );

	} ).ElseIf( code.lessThan( 7.5 ), () => {

		const cc = max( len2( x, z ).sub( R ), len2( x.sub( off ), z ).sub( R2 ).negate() );
		const dy = abs( y ).sub( thick );
		d.assign( min( max( cc, dy ), 0 ).add( len2( max( cc, 0 ), max( dy, 0 ) ) ) );

	} );
	return d;

};

/** 格 (i, j) 的面片米坐标（格心）。 */
const cellXY = ( U, ij ) => vec2( float( ij.x ).add( 0.5 ).mul( U.dx ), float( ij.y ).add( 0.5 ).mul( U.dx ) );

const fluidMaterial = ( node, name ) => {

	const m = new NodeMaterial();
	m.name = name;
	m.fragmentNode = node;
	m.depthTest = false;
	m.depthWrite = false;
	m.blending = NoBlending;
	m.transparent = false;
	return m;

};

// ---------------------------------------------------------------------------
// pass（§4.2）
// ---------------------------------------------------------------------------
/** 1 obstacle：烘焙静态（baked 贴图，格）、解析静态与动态碰撞体取 min；GB = 固体速度投影 − A。 */
export function obstaclePass( U, bakedTex ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const p = cellXY( U, ij );
		const pw = U.origin.add( U.T.mul( p.x ) ).add( U.B.mul( p.y ) ).toVar();
		const sd = float( SOLID_FAR ).toVar();
		const vel = vec4( 0 ).toVar();
		If( U.baked.greaterThan( 0.5 ), () => {

			sd.assign( min( sd, textureLoad( bakedTex, ij ).x ) );

		} );
		Loop( { start: int( 0 ), end: U.colN, type: 'int', condition: '<' }, ( { i } ) => {

			const d = colliderSdfNode( U, i, pw ).div( U.dx );
			If( d.lessThan( sd ), () => {

				sd.assign( d );
				const base = i.mul( COLLIDER_VEC4 );
				const ctr = U.col.element( base.add( 6 ) ), lin = U.col.element( base.add( 7 ) ), ang = U.col.element( base.add( 8 ) );
				const rx = pw.x.sub( ctr.x ), ry = pw.y.sub( ctr.y ), rz = pw.z.sub( ctr.z );
				vel.x.assign( lin.x.add( ang.y.mul( rz ) ).sub( ang.z.mul( ry ) ) );
				vel.y.assign( lin.y.add( ang.z.mul( rx ) ).sub( ang.x.mul( rz ) ) );
				vel.z.assign( lin.z.add( ang.x.mul( ry ) ).sub( ang.y.mul( rx ) ) );

			} );

		} );
		const vT = vel.x.mul( U.T.x ).add( vel.y.mul( U.T.y ) ).add( vel.z.mul( U.T.z ) ).sub( U.A.x );
		const vB = vel.x.mul( U.B.x ).add( vel.y.mul( U.B.y ) ).add( vel.z.mul( U.B.z ) ).sub( U.A.y );
		return vec4( min( sd, SOLID_FAR ), vT, vB, 0 );

	} )(), 'fluid-obstacle' );

}

/** 2 curl：ω = (∂v/∂x − ∂u/∂y)，中心差分、越界夹边。 */
export function curlPass( U, velTex ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const nx = int( U.grid.x ), ny = int( U.grid.y );
		const L = ( i, j ) => textureLoad( velTex, ivec2( i, j ) );
		const r = L( clampI( ij.x.add( 1 ), 0, nx.sub( 1 ) ), ij.y ), l = L( clampI( ij.x.sub( 1 ), 0, nx.sub( 1 ) ), ij.y );
		const t = L( ij.x, clampI( ij.y.add( 1 ), 0, ny.sub( 1 ) ) ), b = L( ij.x, clampI( ij.y.sub( 1 ), 0, ny.sub( 1 ) ) );
		const w = r.y.sub( l.y ).sub( t.x.sub( b.x ) ).div( U.dx.mul( 2 ) );
		return vec4( w, 0, 0, 0 );

	} )(), 'fluid-curl' );

}

const noisePsiNode = ( U, x, y ) => valueNoiseNode( x.add( U.noiseOff.x ).div( NOISE_CURL_CELL ), y.add( U.noiseOff.y ).div( NOISE_CURL_CELL ), U.noiseStep, U.seed );

/** k × k 盒平均（温度、烟）。 */
const boxTS = ( U, stateTex, ij ) => {

	const acc = vec2( 0 ).toVar();
	const k = int( U.k );
	Loop( { start: int( 0 ), end: k, type: 'int', condition: '<', name: 'kb' }, ( { kb: b } ) => {

		Loop( { start: int( 0 ), end: k, type: 'int', condition: '<', name: 'ka' }, ( { ka: a } ) => {

			const s = textureLoad( stateTex, ivec2( ij.x.mul( k ).add( a ), ij.y.mul( k ).add( b ) ) );
			acc.addAssign( vec2( s.x, s.z ) );

		} );

	} );
	return acc.div( U.k.mul( U.k ) );

};

/** 格 (i, j) 的旋度，由速度贴图现算（与 CPU curlAt 同式、越界夹边；low 档没有旋度 pass 时 forces 里用）。 */
const curlAtNode = ( U, velTex, i, j ) => {

	const nx = int( U.grid.x ), ny = int( U.grid.y );
	const ii = clampI( i, 0, nx.sub( 1 ) ), jj = clampI( j, 0, ny.sub( 1 ) );
	const L = ( a, b ) => textureLoad( velTex, ivec2( a, b ) );
	const r = L( clampI( ii.add( 1 ), 0, nx.sub( 1 ) ), jj ), l = L( clampI( ii.sub( 1 ), 0, nx.sub( 1 ) ), jj );
	const t = L( ii, clampI( jj.add( 1 ), 0, ny.sub( 1 ) ) ), b = L( ii, clampI( jj.sub( 1 ), 0, ny.sub( 1 ) ) );
	return r.y.sub( l.y ).sub( t.x.sub( b.x ) ).div( U.dx.mul( 2 ) );

};

/** 3 forces（与 CPU passForces 同序：转向重投影、浮力、涡量约束（旋度贴图 / low 现算）、噪声旋度、源回拉（只补不减）、冲量、固体、海绵（顶边只压入流与切向）、夹紧）。 */
export function forcesPass( U, velTex, curlTex, stateTex, obsTex ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const p = cellXY( U, ij );
		const nx = int( U.grid.x ), ny = int( U.grid.y );
		const v0 = textureLoad( velTex, ij );
		const u = v0.x.mul( U.yawCos ).toVar(), v = v0.y.toVar();
		const ts = boxTS( U, stateTex, ij );
		const fb = U.force.x.mul( ts.x ).sub( U.force.y.mul( ts.y ) );
		u.addAssign( U.h.mul( fb ).mul( U.upTB.x ) );
		v.addAssign( U.h.mul( fb ).mul( U.upTB.y ) );
		const confine = ( cAt ) => {

			const c = ( i, j ) => abs( cAt( i, j ) );
			const gx = c( ij.x.add( 1 ), ij.y ).sub( c( ij.x.sub( 1 ), ij.y ) ).div( U.dx.mul( 2 ) );
			const gy = c( ij.x, ij.y.add( 1 ) ).sub( c( ij.x, ij.y.sub( 1 ) ) ).div( U.dx.mul( 2 ) );
			const l = sqrt( gx.mul( gx ).add( gy.mul( gy ) ) ).add( 1e-5 );
			const w0 = cAt( ij.x, ij.y );
			const s = U.force.z.mul( U.dx );
			u.addAssign( U.h.mul( s ).mul( gy.div( l ) ).mul( w0 ) );
			v.subAssign( U.h.mul( s ).mul( gx.div( l ) ).mul( w0 ) );

		};

		If( U.useCurl.greaterThan( 0.5 ), () => {

			confine( ( i, j ) => textureLoad( curlTex, ivec2( clampI( i, 0, nx.sub( 1 ) ), clampI( j, 0, ny.sub( 1 ) ) ) ).x );

		} ).ElseIf( U.inlineCurl.greaterThan( 0.5 ), () => {

			confine( ( i, j ) => curlAtNode( U, velTex, i, j ) );

		} );
		If( U.force.w.greaterThan( 0 ), () => {

			const dpy = noisePsiNode( U, p.x, p.y.add( U.dx ) ).sub( noisePsiNode( U, p.x, p.y.sub( U.dx ) ) ).div( U.dx.mul( 2 ) );
			const dpx = noisePsiNode( U, p.x.add( U.dx ), p.y ).sub( noisePsiNode( U, p.x.sub( U.dx ), p.y ) ).div( U.dx.mul( 2 ) );
			u.addAssign( U.h.mul( U.force.w ).mul( NOISE_CURL_K * NOISE_CURL_CELL ).mul( dpy ) );
			v.subAssign( U.h.mul( U.force.w ).mul( NOISE_CURL_K * NOISE_CURL_CELL ).mul( dpx ) );

		} );
		Loop( { start: int( 0 ), end: U.srcN, type: 'int', condition: '<' }, ( { i } ) => {

			const w = ellipseNode( U, i, p.x, p.y );
			If( w.greaterThan( 0 ), () => {

				const jet = U.src.element( i.mul( 3 ).add( 2 ) );
				const a = min( 1, U.h.mul( SOURCE_PULL ).mul( w ) );
				// 与 passForces 同式，先求出沿运动方向的传递量再写速度的两个分量。
				const du = U.carryT.x.add( jet.x ).sub( u ), dv = U.carryT.y.add( jet.y ).sub( v );
				const along = du.mul( U.pull.x ).add( dv.mul( U.pull.y ) ).toVar();
				const coupling = float( 1 ).sub( exp( U.h.mul( - CARRY_RATE ).mul( sqrt( w ) ) ) );
				const transfer = U.pull.z.mul( max( along, 0 ).mul( coupling ).sub( a.mul( along ) ) ).toVar();
				u.addAssign( du.mul( a ).add( transfer.mul( U.pull.x ) ) );
				v.addAssign( dv.mul( a ).add( transfer.mul( U.pull.y ) ) );

			} );

		} );
		Loop( { start: int( 0 ), end: U.impN, type: 'int', condition: '<' }, ( { i } ) => {

			const w = discNode( U, i, p.x, p.y );
			const im = U.imp.element( i.mul( 3 ).add( 1 ) );
			u.addAssign( im.x.mul( w ) );
			v.addAssign( im.y.mul( w ) );

		} );
		const ob = textureLoad( obsTex, ij );
		If( ob.x.lessThan( 0 ), () => {

			u.assign( ob.y );
			v.assign( ob.z );

		} );
		const spw = spongeVelNode( U, p.x, p.y );
		const spu = float( 1 ).sub( max( spw.x, spw.y ) ), spv = float( 1 ).sub( max( spw.x, select( v.greaterThan( 0 ), float( 0 ), spw.y ) ) );
		u.assign( fin( u.mul( spu ).add( select( U.nanTest.greaterThan( 0.5 ), uintBitsToFloat( uint( 0x7fc00000 ).bitOr( U.seed.bitAnd( uint( 0 ) ) ) ), float( 0 ) ) ) ) );
		v.assign( fin( v.mul( spv ) ) );
		const mag = sqrt( u.mul( u ).add( v.mul( v ) ) );
		If( mag.greaterThan( VEL_CLAMP ), () => {

			u.mulAssign( float( VEL_CLAMP ).div( mag ) );
			v.mulAssign( float( VEL_CLAMP ).div( mag ) );

		} );
		return vec4( u, v, 0, 0 );

	} )(), 'fluid-forces' );

}

/** divergence / gradient 共用的速度邻居：越界开边取本格、墙边法向 0；固体邻居取固体速度。axis 0 = x（取 .x），1 = y。 */
const velNbr = ( U, velTex, obsTex, ij, di, dj, center ) => {

	const nx = int( U.grid.x ), ny = int( U.grid.y );
	const ii = ij.x.add( di ), jj = ij.y.add( dj );
	const outL = ii.lessThan( 0 ), outR = ii.greaterThanEqual( nx ), outB = jj.lessThan( 0 ), outT = jj.greaterThanEqual( ny );
	const out = outL.or( outR ).or( outB ).or( outT );
	const openSide = select( outL, U.open.x, select( outR, U.open.y, select( outB, U.open.z, U.open.w ) ) );
	const cIJ = ivec2( clampI( ii, 0, nx.sub( 1 ) ), clampI( jj, 0, ny.sub( 1 ) ) );
	const nv = textureLoad( velTex, cIJ ), no = textureLoad( obsTex, cIJ );
	const inside = select( no.x.lessThan( 0 ), vec2( no.y, no.z ), nv.xy );
	const wallV = vec2( di !== 0 ? float( 0 ) : center.x, dj !== 0 ? float( 0 ) : center.y );
	const outside = select( openSide.greaterThan( 0.5 ), center.xy, wallV );
	return select( out, outside, inside );

};

/** 膨胀源：燃烧膨胀（k × k 盒平均）+ 源 expand + 冲量 expand（1/s）。 */
const expansionNode = ( U, stateTex, ij, p ) => {

	const e = float( 0 ).toVar();
	If( U.fire.greaterThan( 0.5 ).and( U.cmbExpand.notEqual( 0 ) ), () => {

		const acc = float( 0 ).toVar();
		const k = int( U.k );
		Loop( { start: int( 0 ), end: k, type: 'int', condition: '<', name: 'eb' }, ( { eb: b } ) => {

			Loop( { start: int( 0 ), end: k, type: 'int', condition: '<', name: 'ea' }, ( { ea: a } ) => {

				const s = textureLoad( stateTex, ivec2( ij.x.mul( k ).add( a ), ij.y.mul( k ).add( b ) ) );
				acc.addAssign( U.cmb.y.mul( s.y ).mul( clamp( s.x.sub( U.cmb.x ).div( 0.1 ), 0, 1 ) ) );

			} );

		} );
		e.addAssign( U.cmbExpand.mul( acc ).div( U.k.mul( U.k ) ) );

	} );
	Loop( { start: int( 0 ), end: U.srcN, type: 'int', condition: '<' }, ( { i } ) => {

		e.addAssign( U.src.element( i.mul( 3 ).add( 2 ) ).z.mul( ellipseNode( U, i, p.x, p.y ) ) );

	} );
	Loop( { start: int( 0 ), end: U.impN, type: 'int', condition: '<' }, ( { i } ) => {

		e.addAssign( U.imp.element( i.mul( 3 ) ).w.mul( discNode( U, i, p.x, p.y ) ) );

	} );
	return e;

};

/** 4 divergence。 */
export function divergencePass( U, velTex, obsTex, stateTex ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const p = cellXY( U, ij );
		const c = textureLoad( velTex, ij );
		const L = velNbr( U, velTex, obsTex, ij, - 1, 0, c ), R = velNbr( U, velTex, obsTex, ij, 1, 0, c );
		const Bt = velNbr( U, velTex, obsTex, ij, 0, - 1, c ), Tp = velNbr( U, velTex, obsTex, ij, 0, 1, c );
		const div = R.x.sub( L.x ).add( Tp.y.sub( Bt.y ) ).div( U.dx.mul( 2 ) );
		const out = fin( div.sub( expansionNode( U, stateTex, ij, p ) ) );
		return vec4( select( textureLoad( obsTex, ij ).x.lessThan( 0 ), float( 0 ), out ), 0, 0, 0 );

	} )(), 'fluid-divergence' );

}

/** 压力邻居：越界开边 0、墙边取本格；固体邻居取本格；其余 p × scale。 */
const pNbr = ( U, pTex, obsTex, ij, di, dj, pc, scale ) => {

	const nx = int( U.grid.x ), ny = int( U.grid.y );
	const ii = ij.x.add( di ), jj = ij.y.add( dj );
	const outL = ii.lessThan( 0 ), outR = ii.greaterThanEqual( nx ), outB = jj.lessThan( 0 ), outT = jj.greaterThanEqual( ny );
	const out = outL.or( outR ).or( outB ).or( outT );
	const openSide = select( outL, U.open.x, select( outR, U.open.y, select( outB, U.open.z, U.open.w ) ) );
	const cIJ = ivec2( clampI( ii, 0, nx.sub( 1 ) ), clampI( jj, 0, ny.sub( 1 ) ) );
	const inside = select( textureLoad( obsTex, cIJ ).x.lessThan( 0 ), pc, textureLoad( pTex, cIJ ).x.mul( scale ) );
	return select( out, select( openSide.greaterThan( 0.5 ), float( 0 ), pc ), inside );

};

/** 方向 (di, dj) 所在边的开边标志（JS 常数方向，越界只可能落在这一侧）。 */
const openOf = ( U, di, dj ) => di > 0 ? U.open.y : di < 0 ? U.open.x : dj > 0 ? U.open.w : U.open.z;

/**
 * Jacobi 的一个方向（与 fluid-cpu.js passJacobi 逐条同式）：返回 vec2(已知部分, 对角计数)。
 *   n = c + d 界内流体：P(c + 2d)（越界开边 0、墙边或固体取 p(n)），对角 1；n 固体或墙边越界：0, 0；
 *   n 越界且开边：−P(c − d)（越界开边 0；墙边或固体时是 p(c) 自己 → 对角 1）。
 */
const jacobiDir = ( U, pTex, obsTex, ij, di, dj, s ) => {

	const nx = int( U.grid.x ), ny = int( U.grid.y );
	const inb = ( a, b ) => a.greaterThanEqual( 0 ).and( a.lessThan( nx ) ).and( b.greaterThanEqual( 0 ) ).and( b.lessThan( ny ) );
	const at = ( a, b ) => ivec2( clampI( a, 0, nx.sub( 1 ) ), clampI( b, 0, ny.sub( 1 ) ) );
	const ni = ij.x.add( di ), nj = ij.y.add( dj ), qi = ij.x.add( 2 * di ), qj = ij.y.add( 2 * dj ), oi = ij.x.sub( di ), oj = ij.y.sub( dj );
	const nIJ = at( ni, nj ), qIJ = at( qi, qj ), oIJ = at( oi, oj );
	const pn = textureLoad( pTex, nIJ ).x.mul( s ), pq = textureLoad( pTex, qIJ ).x.mul( s ), po = textureLoad( pTex, oIJ ).x.mul( s );
	const solidN = textureLoad( obsTex, nIJ ).x.lessThan( 0 ), solidQ = textureLoad( obsTex, qIJ ).x.lessThan( 0 ), solidO = textureLoad( obsTex, oIJ ).x.lessThan( 0 );
	const openD = openOf( U, di, dj ).greaterThan( 0.5 ), openBack = openOf( U, - di, - dj ).greaterThan( 0.5 );
	// 情形 A：n 界内流体
	const far = select( inb( qi, qj ), select( solidQ, pn, pq ), select( openD, float( 0 ), pn ) );
	// 情形 C：n 越界且开边
	const cNum = select( inb( oi, oj ), select( solidO, float( 0 ), po.negate() ), float( 0 ) );
	const cM = select( inb( oi, oj ), select( solidO, float( 1 ), float( 0 ) ), select( openBack, float( 0 ), float( 1 ) ) );
	const inN = inb( ni, nj );
	const num = select( inN, select( solidN, float( 0 ), far ), select( openD, cNum, float( 0 ) ) );
	const m = select( inN, select( solidN, float( 0 ), float( 1 ) ), select( openD, cM, float( 0 ) ) );
	return vec2( num, m );

};

/**
 * 5 Jacobi（一次），解 L p = div，L = D∘G（divergence 与 gradient 同一套邻居规则组成的算子；第 3 次返修，审查 P1 选 C，推导见 fluid-cpu.js passJacobi）。
 * 内部格就是间隔 2 的 5 点模板 p = (p(i±2) + p(j±2)) / 4 − dx²·div；U.warm = 1 时读入压力 × 0.8（暖启动，只在第一次）。
 */
export function jacobiPass( U, pTex, divTex, obsTex ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const s = select( U.warm.greaterThan( 0.5 ), float( WARM_START ), float( 1 ) );
		const pc = textureLoad( pTex, ij ).x.mul( s );
		const a = jacobiDir( U, pTex, obsTex, ij, 1, 0, s ).add( jacobiDir( U, pTex, obsTex, ij, - 1, 0, s ) )
			.add( jacobiDir( U, pTex, obsTex, ij, 0, 1, s ) ).add( jacobiDir( U, pTex, obsTex, ij, 0, - 1, s ) );
		const solved = a.x.sub( U.dx.mul( U.dx ).mul( 4 ).mul( textureLoad( divTex, ij ).x ) ).div( max( a.y, 1 ) );
		const out = select( a.y.greaterThan( 0.5 ), solved, pc );
		return vec4( fin( select( textureLoad( obsTex, ij ).x.lessThan( 0 ), pc, out ) ), 0, 0, 0 );

	} )(), 'fluid-jacobi' );

}

/** 5+N gradient subtract。 */
export function gradientPass( U, velTex, pTex, obsTex ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const ob = textureLoad( obsTex, ij );
		const pc = textureLoad( pTex, ij ).x;
		const gx = pNbr( U, pTex, obsTex, ij, 1, 0, pc, 1 ).sub( pNbr( U, pTex, obsTex, ij, - 1, 0, pc, 1 ) ).div( U.dx.mul( 2 ) );
		const gy = pNbr( U, pTex, obsTex, ij, 0, 1, pc, 1 ).sub( pNbr( U, pTex, obsTex, ij, 0, - 1, pc, 1 ) ).div( U.dx.mul( 2 ) );
		const v = textureLoad( velTex, ij );
		const out = vec2( fin( v.x.sub( gx ) ), fin( v.y.sub( gy ) ) );
		return vec4( select( ob.x.lessThan( 0 ), vec2( ob.y, ob.z ), out ), 0, 0 );

	} )(), 'fluid-gradient' );

}

/** 出口侵蚀带权重（与 fluid-core.js exitWeight 同式）。 */
const exitWeightNode = ( d, bandM, spongeM ) => {

	const t = clamp( bandM.sub( d ).div( max( bandM.sub( spongeM ), 1e-6 ) ), 0, 1 );
	return select( d.greaterThanEqual( bandM ), float( 0 ), t.mul( t ).mul( float( 3 ).sub( t.mul( 2 ) ) ) );

};

/**
 * 反应钩子的 ctx（§3 约定字段表，与 fluid-cpu.js reactionCtx 同一张表）。hash(n) 的 n 必须是 JS 整数。
 */
export function reactionCtxNode( U, velTex, obsTex, I, J, x, y, state, uvel ) {

	const nx = int( U.grid.x ), ny = int( U.grid.y );
	const i = clampI( int( floor( x.div( U.dx ) ) ), 0, nx.sub( 1 ) ), j = clampI( int( floor( y.div( U.dx ) ) ), 0, ny.sub( 1 ) );
	const L = ( a, b ) => textureLoad( velTex, ivec2( a, b ) );
	const vr = L( clampI( i.add( 1 ), 0, nx.sub( 1 ) ), j ), vl = L( clampI( i.sub( 1 ), 0, nx.sub( 1 ) ), j );
	const vt = L( i, clampI( j.add( 1 ), 0, ny.sub( 1 ) ) ), vb = L( i, clampI( j.sub( 1 ), 0, ny.sub( 1 ) ) );
	const curl = vr.y.sub( vl.y ).sub( vt.x.sub( vb.x ) ).div( U.dx.mul( 2 ) );
	const sdfAt = ( xx, yy ) => bilinearNode( obsTex, U.grid.x, U.grid.y, U.dx, xx, yy ).x;
	const sdf = sdfAt( x, y );
	const gsx = sdfAt( x.add( U.dx ), y ).sub( sdfAt( x.sub( U.dx ), y ) ).div( 2 );
	const gsy = sdfAt( x, y.add( U.dx ) ).sub( sdfAt( x, y.sub( U.dx ) ) ).div( 2 );
	const cell = uint( J ).mul( uint( U.grid.z ) ).add( uint( I ) );
	return {
		state, velocity: U.A.add( uvel.xy ), ambient: U.A, frame: U.F, curl, sdf, sdfGrad: vec2( gsx, gsy ),
		pos: vec2( x.sub( U.anchor.x ), y.sub( U.anchor.y ) ), world: U.origin.add( U.T.mul( x ) ).add( U.B.mul( y ) ),
		dt: U.h, step: U.stepF, seed: U.seed,
		hash: ( n ) => pcgHashUNode( cell.mul( uint( 8 ) ).add( uint( n & 7 ) ), U.step, U.seed ),
		params: ( n ) => U.rp.element( int( n >> 2 ) )[ 'xyzw'[ n & 3 ] ]
	};

}

/** 6+N 状态平流 + 内置反应 + 反应钩子 + 注入 + 固体清零 + 出口侵蚀 + 海绵层 + ε 耗散 + 夹紧。hookTsl：( ctx ) => vec4 或 null。 */
export function advectStatePass( U, stateTex, velTex, obsTex, hookTsl = null ) {

	return fluidMaterial( Fn( () => {

		const IJ = cellIJ();
		const ds = U.dx.div( U.k );
		const x = float( IJ.x ).add( 0.5 ).mul( ds ), y = float( IJ.y ).add( 0.5 ).mul( ds );
		const uv = bilinearNode( velTex, U.grid.x, U.grid.y, U.dx, x, y );
		const mx = x.sub( U.A.x.add( uv.x ).sub( U.F.x ).mul( U.h ).mul( 0.5 ) ), my = y.sub( U.A.y.add( uv.y ).sub( U.F.y ).mul( U.h ).mul( 0.5 ) );
		const um = bilinearNode( velTex, U.grid.x, U.grid.y, U.dx, mx, my );
		const bx = U.A.x.add( um.x ).sub( U.F.x ).mul( U.h ), by = U.A.y.add( um.y ).sub( U.F.y ).mul( U.h );
		const s = stateCubicNode( stateTex, U.grid.z, U.grid.w, ds, x.sub( bx ), y.sub( by ) ).toVar();
		// 内置反应与源注入沿回溯路径分 M 段交替（同 CPU：回溯线段外包盒碰到某个源的外包盒时 M = SOURCE_SUBSTEPS，否则 1 = 原式）
		const touch = int( 0 ).toVar();
		const sx0 = min( x, x.sub( bx ) ), sx1 = max( x, x.sub( bx ) ), sy0 = min( y, y.sub( by ) ), sy1 = max( y, y.sub( by ) );
		Loop( { start: int( 0 ), end: U.srcN, type: 'int', condition: '<', name: 'sb' }, ( { sb } ) => {

			const c = U.src.element( sb.mul( 3 ) );
			If( sx1.greaterThanEqual( c.x.sub( c.z ) ).and( sx0.lessThanEqual( c.x.add( c.z ) ) ).and( sy1.greaterThanEqual( c.y.sub( c.w ) ) ).and( sy0.lessThanEqual( c.y.add( c.w ) ) ), () => {

				touch.assign( 1 );

			} );

		} );
		const M = select( touch.greaterThan( 0 ), int( SOURCE_SUBSTEPS ), int( 1 ) );
		const hs = U.h.div( float( M ) );
		const react = () => {

			If( U.fire.greaterThan( 0.5 ), () => {

				const burn = min( U.cmb.y.mul( s.y ).mul( clamp( s.x.sub( U.cmb.x ).div( 0.1 ), 0, 1 ) ).mul( hs ), s.y );
				s.y.subAssign( burn );
				s.x.addAssign( U.cmb.z.mul( burn ) );
				s.z.addAssign( U.cmb.w.mul( burn ) );
				const T0 = s.x.mul( exp( U.dec.x.negate().mul( hs ) ) );
				const T1 = T0.div( pow( float( 1 ).add( U.dec.y.mul( 3 ).mul( hs ).mul( T0 ).mul( T0 ).mul( T0 ) ), 1 / 3 ) );
				s.x.assign( select( T0.lessThanEqual( 0 ), T0, T1 ) );
				s.y.mulAssign( exp( U.dec.w.negate().mul( hs ) ) );
				s.z.mulAssign( exp( U.dec.z.negate().mul( hs ) ) );

			} ).Else( () => {

				s.x.mulAssign( exp( U.dec.x.negate().mul( hs ) ) );
				s.y.mulAssign( exp( U.dec.w.negate().mul( hs ) ) );
				s.z.mulAssign( exp( U.dec.z.negate().mul( hs ) ) );

			} );

		};

		const cell = uint( IJ.y ).mul( uint( U.grid.z ) ).add( uint( IJ.x ) );
		const nz = pcgHashUNode( cell, U.step, U.seed );
		const inject = ( qx, qy ) => {

			Loop( { start: int( 0 ), end: U.srcN, type: 'int', condition: '<' }, ( { i } ) => {

				const w = ellipseNode( U, i, qx, qy );
				If( w.greaterThan( 0 ), () => {

					const q = U.src.element( i.mul( 3 ).add( 1 ) );
					const amt = w.mul( float( 1 ).sub( q.w ).add( q.w.mul( nz ) ) );
					s.x.assign( max( s.x, q.y.mul( amt ) ) );
					s.y.assign( max( s.y, q.x.mul( amt ) ) );
					s.z.assign( max( s.z, q.z.mul( amt ) ) );
					s.w.mulAssign( float( 1 ).sub( amt ) );

				} );

			} );

		};

		// 前 M − 1 段：反应 h/M，再在该段终点 x − b·(1 − (m+1)/M) 注入
		Loop( { start: int( 0 ), end: M.sub( 1 ), type: 'int', condition: '<', name: 'ms' }, ( { ms } ) => {

			react();
			const f = float( 1 ).sub( float( ms.add( 1 ) ).div( float( M ) ) );
			inject( x.sub( bx.mul( f ) ), y.sub( by.mul( f ) ) );

		} );
		// 最后一段：反应 h/M、火龄 + h、钩子、在本像素注入（M = 1 时就是原式）
		react();
		If( U.fire.greaterThan( 0.5 ), () => {

			s.w.addAssign( U.h );

		} );
		if ( hookTsl ) s.assign( hookTsl( reactionCtxNode( U, velTex, obsTex, IJ.x, IJ.y, x, y, vec4( s ), uv ) ) );
		inject( x, y );
		Loop( { start: int( 0 ), end: U.impN, type: 'int', condition: '<' }, ( { i } ) => {

			const w = discNode( U, i, x, y );
			const a = U.imp.element( i.mul( 3 ).add( 1 ) ), b = U.imp.element( i.mul( 3 ).add( 2 ) );
			s.x.addAssign( a.w.mul( w ) ); s.y.addAssign( a.z.mul( w ) ); s.z.addAssign( b.x.mul( w ) );

		} );
		If( bilinearNode( obsTex, U.grid.x, U.grid.y, U.dx, x, y ).x.lessThan( SOLID_CLEAR_CELLS ), () => {

			s.assign( vec4( 0 ) );

		} );
		// 出口侵蚀带：四条开边取权重最大的那条（同权按 左、右、上、下 先到先得，同 CPU）
		const W = U.grid.x.mul( U.dx ), H = U.grid.y.mul( U.dx );
		const wl = float( 0 ).toVar(), rl = float( 0 ).toVar();
		const edge = ( on, d, band, sponge, rate ) => {

			If( on.greaterThan( 0.5 ), () => {

				const w = exitWeightNode( d, band, sponge );
				If( w.greaterThan( wl ), () => {

					wl.assign( w ); rl.assign( rate );

				} );

			} );

		};

		edge( U.open.x, x, U.band.x, U.sponge.x, U.rate.x );
		edge( U.open.y, W.sub( x ), U.band.y, U.sponge.y, U.rate.y );
		// 同 passAdvectState，列噪声只在配置的顶带内计算，缩短侵蚀段时同步补偿速率。
		const dTop = H.sub( y );
		If( U.open.w.greaterThan( 0.5 ).and( dTop.lessThan( U.band.w ) ), () => {

			const shift = float( 0 ).toVar();
			If( U.topNoise.x.greaterThan( 0 ).and( U.band.w.greaterThan( U.sponge.w ) ), () => {

				shift.assign( U.topNoise.x.mul( valueNoiseNode( x.add( U.noiseOff.x ).div( EXIT_NOISE_CELL ), U.topNoise.y, uint( 0 ), U.seed ) ) );

			} );
			const localBand = U.band.w.sub( shift.mul( U.band.w.sub( U.sponge.w ) ) );
			edge( U.open.w, dTop, localBand, U.sponge.w, U.rate.w.div( float( 1 ).sub( shift ) ) );

		} );
		edge( U.open.z, y, U.band.z, U.sponge.z, U.rate.z );
		If( wl.greaterThan( 0 ), () => {

			const n = valueNoiseNode( x.add( U.noiseOff.x ).div( EXIT_NOISE_CELL ), y.add( U.noiseOff.y ).div( EXIT_NOISE_CELL ), uint( 0 ), U.seed );
			const er = rl.mul( wl ).mul( float( 1 ).sub( U.exitNoise ).add( U.exitNoise.mul( n ) ) ).mul( U.h );
			s.x.assign( max( s.x.sub( er ), 0 ) ); s.y.assign( max( s.y.sub( er ), 0 ) ); s.z.assign( max( s.z.sub( er ), 0 ) );

		} );
		const sp = float( 1 ).sub( spongeNode( U, x, y ) );
		// 测试注入 NaN：位模式 0x7fc00000，混进 uniform 让它在运行期求值（WGSL 拒绝常量 NaN；GLSL 的 0/0 在部分驱动上不出 NaN）
		const nanAdd = select( U.nanTest.greaterThan( 0.5 ), uintBitsToFloat( uint( 0x7fc00000 ).bitOr( U.seed.bitAnd( uint( 0 ) ) ) ), float( 0 ) );
		const q0 = clamp( fin( s.x.add( nanAdd ) ).mul( sp ).sub( HALF_EPS ), 0, TEMP_CLAMP );
		const q1 = clamp( fin( s.y ).mul( sp ).sub( HALF_EPS ), 0, SCALAR_CLAMP );
		const q2 = clamp( fin( s.z ).mul( sp ).sub( HALF_EPS ), 0, SCALAR_CLAMP );
		const q3 = clamp( fin( s.w ), 0, SCALAR_CLAMP );
		return vec4( q0, q1, q2, q3 );

	} )(), hookTsl ? 'fluid-advect-state-hook' : 'fluid-advect-state' );

}

/** 7+N 速度平流（中点法、手写双线性、耗散、夹紧）。 */
export function advectVelocityPass( U, velTex ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const p = cellXY( U, ij );
		const v0 = textureLoad( velTex, ij );
		const mx = p.x.sub( U.A.x.add( v0.x ).sub( U.F.x ).mul( U.h ).mul( 0.5 ) ), my = p.y.sub( U.A.y.add( v0.y ).sub( U.F.y ).mul( U.h ).mul( 0.5 ) );
		const m = bilinearNode( velTex, U.grid.x, U.grid.y, U.dx, mx, my );
		const bx = U.A.x.add( m.x ).sub( U.F.x ).mul( U.h ), by = U.A.y.add( m.y ).sub( U.F.y ).mul( U.h );
		const s = bilinearNode( velTex, U.grid.x, U.grid.y, U.dx, p.x.sub( bx ), p.y.sub( by ) );
		const u = fin( s.x.mul( U.decVel ) ).toVar(), v = fin( s.y.mul( U.decVel ) ).toVar();
		const mag = sqrt( u.mul( u ).add( v.mul( v ) ) );
		If( mag.greaterThan( VEL_CLAMP ), () => {

			u.mulAssign( float( VEL_CLAMP ).div( mag ) );
			v.mulAssign( float( VEL_CLAMP ).div( mag ) );

		} );
		return vec4( u, v, 0, 0 );

	} )(), 'fluid-advect-velocity' );

}

// ---------------------------------------------------------------------------
// 辅助 pass（不计入每步 pass 预算）：清零、写常数、重采样、拷贝、copyFrom(world)、上传、探针
// ---------------------------------------------------------------------------
/** 写常数 vec4（清零；障碍图清成「无障碍」用 (SOLID_FAR, 0, 0, 0)）。 */
export function constPass( value, name ) {

	const u = uniform( new Vector4( ...value ) );
	const m = fluidMaterial( Fn( () => u )(), name );
	m.userData.value = u;
	return m;

}

/** 原样拷贝（同尺寸）。 */
export function copyPass( tex, name ) {

	return fluidMaterial( Fn( () => textureLoad( tex, cellIJ() ) )(), name );

}

/**
 * 同面片重采样（换档）：新网格格心的米坐标在旧网格上双线性（速度：格心 (i + 0.5)·dx；状态：像素心 (I + 0.5)·ds）。
 * U.srcGrid = 旧 (nx, ny, sx, sy)，U.srcDx = 旧 dx，U.srcK = 旧 k；U.dx / U.k 已是新档。
 */
export function resamplePass( U, tex, kind ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		if ( kind === 'velocity' ) {

			const p = cellXY( U, ij );
			return bilinearNode( tex, U.srcGrid.x, U.srcGrid.y, U.srcDx, p.x, p.y );

		}

		const ds2 = U.dx.div( U.k ), ds1 = U.srcDx.div( U.srcK );
		return stateLinearNode( tex, U.srcGrid.z, U.srcGrid.w, ds1, float( ij.x ).add( 0.5 ).mul( ds2 ), float( ij.y ).add( 0.5 ).mul( ds2 ) );

	} )(), `fluid-resample-${kind}` );

}

/**
 * copyFrom(world)：dst 米 (x, y) → src 米 (xs, ys) = mapO + mapA·(x, y)；在 src 面片外写 0。速度另按 velA 换基（src 基 → dst 基）。
 * srcTexNode 是构造时建的 TextureNode（.value 在 copyFrom 时换成对方的贴图——这是唯一在运行中改 .value 的辅助 pass，换完立刻渲、渲完换回占位）。
 */
export function copyWorldPass( U, srcTexNode, kind ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const ds2 = U.dx.div( U.k );
		const step = kind === 'velocity' ? U.dx : ds2;
		const x = float( ij.x ).add( 0.5 ).mul( step ), y = float( ij.y ).add( 0.5 ).mul( step );
		const xs = U.mapO.x.add( U.mapA.x.mul( x ) ).add( U.mapA.y.mul( y ) ), ys = U.mapO.y.add( U.mapA.z.mul( x ) ).add( U.mapA.w.mul( y ) );
		if ( kind === 'velocity' ) {

			const u = bilinearNode( srcTexNode, U.srcGrid.x, U.srcGrid.y, U.srcDx, xs, ys );
			return vec4( u.x.mul( U.velA.x ).add( u.y.mul( U.velA.z ) ), u.x.mul( U.velA.y ).add( u.y.mul( U.velA.w ) ), 0, 0 );

		}

		const ds1 = U.srcDx.div( U.srcK );
		const inside = xs.greaterThanEqual( 0 ).and( ys.greaterThanEqual( 0 ) ).and( xs.lessThanEqual( U.srcSize.x ) ).and( ys.lessThanEqual( U.srcSize.y ) );
		return select( inside, stateLinearNode( srcTexNode, U.srcGrid.z, U.srcGrid.w, ds1, xs, ys ), vec4( 0 ) );

	} )(), `fluid-copy-world-${kind}` );

}

/** 探针分块拷贝：把源贴图 [x0, x0 + 32) × [y0, y0 + 32) 拷进 32 × 32 的 RGBA32F 探针目标（越界写 0）。 */
export function probePass( U, tex, name ) {

	return fluidMaterial( Fn( () => {

		const ij = cellIJ();
		const si = ij.x.add( int( U.tile.x ) ), sj = ij.y.add( int( U.tile.y ) );
		const ok = si.lessThan( int( U.tile.z ) ).and( sj.lessThan( int( U.tile.w ) ) );
		return select( ok, textureLoad( tex, ivec2( min( si, int( U.tile.z ).sub( 1 ) ), min( sj, int( U.tile.w ).sub( 1 ) ) ) ), vec4( 0 ) );

	} )(), name );

}

// ---------------------------------------------------------------------------
// 核心自带的测试反应钩子（§12.1 #23；fluid_check.py 不带 --hook 时全量对拍、带 --hook 时自测用）：与 fluid-cpu.js testReactionCpu 同一套数学
// ---------------------------------------------------------------------------
const tanhNode = ( x ) => {

	const e = exp( clamp( x, - 15, 15 ).mul( 2 ) );
	return e.sub( 1 ).div( e.add( 1 ) );

};

export function testReactionTsl( ctx ) {

	const s = ctx.state;
	const tr = s.w.mul( 0.5 ).mul( ctx.dt );
	const du = length( ctx.velocity.sub( ctx.ambient ) );
	const g = du.mul( 0.1 ).add( select( abs( ctx.curl ).greaterThan( 2 ), float( 0.05 ), float( 0 ) ) );
	const r = s.x.add( ctx.params( 0 ).mul( 0.001 ).mul( ctx.hash( 1 ) ) )
		.add( tanhNode( ctx.frame.x ).mul( 0.0005 ).mul( select( ctx.sdf.greaterThan( 3 ), float( 1 ), float( 0 ) ) ) )
		.add( select( ctx.pos.y.greaterThan( 0 ), float( 0.0002 ), float( 0 ) ) )
		.add( tanhNode( ctx.world.y ).mul( 0.0001 ) ).add( ctx.sdfGrad.x.mul( 0.0001 ) );
	return vec4( r, g, s.z.add( tr ), s.w.sub( tr ) );

}

export const TEST_REACTION = Object.freeze( { tsl: testReactionTsl, cpu: testReactionCpu } );
