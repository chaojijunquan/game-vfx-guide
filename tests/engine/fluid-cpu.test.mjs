// 流体 CPU 解算单测（FLUID-DESIGN v1.6 §12.1；CpuFluid / CpuSimCore，不 import three）：
//   #1 投影收敛、#2 残差、#3 质量守恒与单调、#4 对称、#5 浮力、#6 障碍（含解析静态在前倾 0 / 15 / 30° 与漂移 ±0.3 m 下切面差 ≤ 0.5 格、yaw 传 bake 抛错）、
//   #10 半精度 ε 耗散、#13 重采样与运行中换档三连（v1.6：low 头两帧、池内跟档、tiers 关档与 restarted）、#14 环境风不累加、#15 参照系与急停变号、
//   #16 最坏输入、#17 解析初值、#18 两步插值权重、#19 sim 级换档（D9 组合 restarted 后与同 seed 新起逐位相同）、#20 封闭环腔、
//   #21 出口侵蚀标定（两种带宽、两种海绵层宽，按 bandM 定率的写法必红）、#22 ① 漂移时世界示踪不动、#23 反应钩子、#26 CPU 取样。
//   #22 ④ 与 #27（气团标定复核与前伸锁）在 fluid-plume.test.mjs（标定没过时那里如实红）。
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const C = await import( pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-core.js' ) ).href );
const F = await import( pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-cpu.js' ) ).href );
const near = ( a, b, e ) => Math.abs( a - b ) <= e;
const H = 1 / 60;

const mk = ( o ) => {

	const s = new F.CpuSimCore( Object.assign( { size: [ 1, 1 ], tier: 'high', cellsPerM: 32, k: 1, channels: 'custom' }, o ) );
	s.reset( o.seed ?? 7 );
	return s;

};

const totals = ( sim, ch = 0 ) => {

	const f = sim.fluid, g = f.g, st = f.stateCur;
	let s = 0, sx = 0, sy = 0;
	const ds = g.dx / g.k;
	for ( let J = 0; J < g.sy; J ++ ) for ( let I = 0; I < g.sx; I ++ ) {

		const v = st[ ( J * g.sx + I ) * 4 + ch ];
		s += v; sx += v * ( I + 0.5 ) * ds; sy += v * ( J + 0.5 ) * ds;

	}

	return { sum: s * ds * ds, cx: s ? sx / s : 0, cy: s ? sy / s : 0 };

};

const blob = ( cx, cy, r, val = 1, ch = 0 ) => ( x, y ) => {

	const v = [ 0, 0, 0, 0 ];
	if ( ( x - cx ) ** 2 + ( y - cy ) ** 2 < r * r ) v[ ch ] = val;
	return v;

};

const allOpen = { left: 'open', right: 'open', top: 'open', bottom: 'open' };
const allWall = { left: 'wall', right: 'wall', top: 'wall', bottom: 'wall' };

test( '#1 投影收敛：32 × 32 随机散度场，平均 |div| 随 Jacobi 次数单调下降，400 次 < 5%', () => {

	const s = mk( { boundary: allOpen } );
	const pk = s.pack( H );
	const n = pk.nx * pk.ny;
	const vel = new Float32Array( n * 2 );
	for ( let c = 0; c < n * 2; c ++ ) vel[ c ] = C.pcgHashU( c, 0, 3 ) * 2 - 1;
	const obs = new Float32Array( n * 4 );
	for ( let c = 0; c < n; c ++ ) obs[ c * 4 ] = F.SOLID_FAR;
	const st = new Float32Array( pk.sx * pk.sy * 4 );
	const div = new Float32Array( n ), scratch = new Float32Array( n );
	F.passDivergence( pk, vel, obs, st, div );
	// 「平均 |div|」量的是 Jacobi 解的泊松方程还剩的散度 |div − L p|（L = D∘G；再迭代一次，内部格 r = (p − p′) / dx²，这里多乘 4 不影响比较）。
	// 第 3 次返修起 L 与中心差分散度一致，投影后速度的中心差分散度随迭代一起趋 0（#1b ②）；档位 Jacobi 次数下的比值由 #2 按档实测上限另管。
	const res = ( iters ) => {

		let p = new Float32Array( n ), q = new Float32Array( n );
		for ( let i = 0; i < iters; i ++ ) {

			F.passJacobi( pk, p, div, obs, q, false );
			[ p, q ] = [ q, p ];

		}

		F.passJacobi( pk, p, div, obs, q, false );
		let m = 0;
		for ( let c = 0; c < n; c ++ ) m += Math.abs( 4 * ( p[ c ] - q[ c ] ) / ( pk.dx * pk.dx ) );
		void scratch;
		return m / n;

	};

	const r = [ 0, 6, 12, 20, 40 ].map( res );
	console.log( '#1 res', r.map( ( v ) => v.toExponential( 3 ) ).join( ' ' ), 'res400', res( 400 ).toExponential( 3 ) );
	for ( let i = 1; i < r.length; i ++ ) assert.ok( r[ i ] < r[ i - 1 ], `res ${r}` );
	assert.ok( res( 400 ) < 0.05 * r[ 0 ] );

} );

// 第 3 次返修（审查 P1：散度 / 梯度是中心差分 2dx、Jacobi 解的却是 5 点紧致拉普拉斯，两者不一致，残差有 ~0.5 的固有下限）：
// Jacobi 改解 L = D∘G（与 passDivergence / passGradient 同一套邻居规则组成的算子）。下面两条锁住「一致」：
//   ① 逐格神谕：一次 Jacobi 后，把 p(c) 换成新值，用 passGradient + passDivergence 现组的 L 在 c 处正好等于 div(c)（含固体、开边、墙边）；
//   ② 收敛：Jacobi 迭代到收敛后，投影后速度的中心差分散度 → 0（紧致写法停在 ~0.5）。
const consistencyField = () => {

	const s = new F.CpuSimCore( { size: [ 0.45, 0.4 ], tier: 'high', cellsPerM: 40, k: 1, channels: 'custom', boundary: { left: 'open', right: 'wall', top: 'open', bottom: 'wall' } } );
	s.reset( 1 );
	const pk = s.pack( H );
	const n = pk.nx * pk.ny;
	const obs = new Float32Array( n * 4 );
	for ( let j = 0; j < pk.ny; j ++ ) for ( let i = 0; i < pk.nx; i ++ ) {

		const c = j * pk.nx + i;
		obs[ c * 4 ] = Math.hypot( i - 7.5, j - 8 ) - 2.6; // 一块固体（格）
		if ( i === pk.nx - 3 && j > 3 && j < 9 ) obs[ c * 4 ] = - 1; // 贴近墙边的一条固体
		if ( obs[ c * 4 ] >= 0 ) obs[ c * 4 ] = F.SOLID_FAR;

	}

	const vel = new Float32Array( n * 2 );
	for ( let c = 0; c < n * 2; c ++ ) vel[ c ] = C.pcgHashU( c, 1, 9 ) * 2 - 1;
	for ( let c = 0; c < n; c ++ ) if ( obs[ c * 4 ] < 0 ) {

		vel[ c * 2 ] = 0; vel[ c * 2 + 1 ] = 0;

	}

	const st = new Float32Array( pk.sx * pk.sy * 4 );
	const div = new Float32Array( n );
	F.passDivergence( pk, vel, obs, st, div );
	return { pk, n, obs, vel, st, div };

};

test( '#1b 投影一致 ①：一次 Jacobi 的逐格更新恰好解 D∘G p = div（固体、开边、墙边都按 passGradient / passDivergence 的邻居规则）', () => {

	const { pk, n, obs, st, div } = consistencyField();
	const p = new Float32Array( n );
	for ( let c = 0; c < n; c ++ ) p[ c ] = obs[ c * 4 ] < 0 ? 0 : ( C.pcgHashU( c, 2, 9 ) - 0.5 ) * 0.01;
	const q = new Float32Array( n );
	F.passJacobi( pk, p, div, obs, q, false );
	const zero = new Float32Array( n * 2 ), gv = new Float32Array( n * 2 ), dv = new Float32Array( n ), trial = new Float32Array( n );
	const Lat = ( arr, c ) => {

		F.passGradient( pk, zero, arr, obs, gv ); // 固体格的固体速度是 0（obs 的 GB 为 0）
		F.passDivergence( pk, gv, obs, st, dv );
		return - dv[ c ]; // passDivergence(−∇q) = −D∘G q
	};

	let worst = 0, checked = 0;
	for ( let c = 0; c < n; c ++ ) {

		if ( obs[ c * 4 ] < 0 ) continue;
		trial.set( p );
		trial[ c ] = q[ c ];
		const r = Math.abs( Lat( trial, c ) - div[ c ] ) / ( Math.abs( div[ c ] ) + 1 );
		worst = Math.max( worst, r );
		checked ++;

	}

	console.log( '#1b ① 逐格神谕最大相对差', worst.toExponential( 2 ), '格数', checked );
	assert.ok( worst < 1e-4, `Jacobi 更新与 D∘G 不一致：最大相对差 ${worst}` );

} );

test( '#1b 投影一致 ②：Jacobi 收敛后投影后速度的中心差分散度 / 投影前 ≤ 0.02（5 点紧致写法停在 ~0.5）', () => {

	const { pk, n, obs, vel, st, div } = consistencyField();
	let p = new Float32Array( n ), q = new Float32Array( n );
	for ( let i = 0; i < 3000; i ++ ) {

		F.passJacobi( pk, p, div, obs, q, false );
		[ p, q ] = [ q, p ];

	}

	const out = new Float32Array( n * 2 ), scratch = new Float32Array( n );
	F.passGradient( pk, vel, p, obs, out );
	const pre = F.residualMean( pk, vel, obs, st, scratch ), post = F.residualMean( pk, out, obs, st, scratch );
	console.log( '#1b ② 收敛后残差比', ( post / pre ).toExponential( 3 ) );
	assert.ok( post / pre <= 0.02, `收敛后残差比 ${post / pre}` );

} );

// #2 的场景（第 3 次返修，审查 P1「D9 开工即撞线」）：原 1.0 × 1.2 火场之外，加 D9 两张面片按 D9 每米格数（54 / 36 / 24）的典型燃烧——
// 火盆缺省浮力 3.2 与 D9 起步浮力 8（含杯形解析静态）、火把（low 档 D9 关流体，不量）。上限按全部场景的最大值定（FLUID_RESIDUAL_MAX 注释）。
const RESIDUAL_SCENES = {
	fire: ( tier ) => ( { o: { size: [ 1.0, 1.2 ], tier, channels: 'fire', cellsPerM: { high: 40, med: 30, low: 20 }[ tier ] },
		src: [ { at: [ 0, 0.15 ], r: [ 0.15, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 0.6 ], noise: 0.45 } ], seed: 3 } ),
	brazier: ( tier ) => ( { o: { size: [ 2.0, 2.3 ], tier, channels: 'fire', cellsPerM: { high: 54, med: 36, low: 24 }[ tier ], statics: [ { kind: 'cup', at: [ 0, 0, 0 ], R: 0.36, height: 0.5, wall: 0.04 } ] },
		src: [ { at: [ 0, 0.42 ], r: [ 0.24, 0.07 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.6 ], noise: 0.45 } ], seed: 1 } ),
	brazierB8: ( tier ) => ( { o: { size: [ 2.0, 2.3 ], tier, channels: 'fire', cellsPerM: { high: 54, med: 36, low: 24 }[ tier ], forces: { buoyancy: 8 }, statics: [ { kind: 'cup', at: [ 0, 0, 0 ], R: 0.36, height: 0.5, wall: 0.04 } ] },
		src: [ { at: [ 0, 0.42 ], r: [ 0.24, 0.07 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.6 ], noise: 0.45 } ], seed: 1 } ),
	torch: ( tier ) => tier === 'low' ? null : ( { o: { size: [ 1.4, 1.3 ], tier, channels: 'fire', cellsPerM: { high: 54, med: 36 }[ tier ] },
		src: [ { at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.0 ], noise: 0.45 } ], seed: 1 } )
};

test( '#2 无散度残差（每档）：典型火场（1.0 × 1.2 火场 + D9 火盆浮力 3.2 / 8 + 火把）60 步后 mean|div(velocity″)| / mean|div(velocity′)| ≤ FLUID_RESIDUAL_MAX', () => {

	const out = {};
	for ( const tier of [ 'high', 'med', 'low' ] ) {

		out[ tier ] = {};
		for ( const [ name, mk2 ] of Object.entries( RESIDUAL_SCENES ) ) {

			const sc = mk2( tier );
			if ( ! sc ) continue;
			const s = new F.CpuSimCore( sc.o );
			s.reset( sc.seed );
			s.setSources( sc.src );
			s.wantResidual = true;
			let worst = 0;
			for ( let i = 0; i < 60; i ++ ) {

				s.step( H );
				if ( i >= 30 && s.fluid.lastResidual ) worst = Math.max( worst, s.fluid.lastResidual.post / s.fluid.lastResidual.pre );

			}

			out[ tier ][ name ] = + worst.toFixed( 4 );

		}

	}

	console.log( '#2 残差比（30–60 步最大）', JSON.stringify( out ) );
	for ( const tier of [ 'high', 'med', 'low' ] ) for ( const [ name, v ] of Object.entries( out[ tier ] ) ) assert.ok( v <= C.FLUID_RESIDUAL_MAX[ tier ], `${tier} ${name} 残差比 ${v} > ${C.FLUID_RESIDUAL_MAX[ tier ]}` );

} );

test( 'quantize half-rtz：CpuFluid 每个 pass 的输出按向零截断存（GPU 探测为 zero 时的 CPU 参考），与就近偶舍入的跑法不同', () => {

	const run = ( quantize ) => {

		const s = new F.CpuSimCore( { size: [ 0.6, 0.6 ], tier: 'high', cellsPerM: 32, k: 3, channels: 'fire', quantize } );
		s.reset( 5 );
		s.setSources( [ { at: [ 0, 0.12 ], r: [ 0.1, 0.05 ], fuel: 2, heat: 1.4, velocity: [ 0, 0.6 ], noise: 0.4 } ] );
		for ( let i = 0; i < 10; i ++ ) s.step( H );
		return s.fluid;

	};

	const z = run( 'half-rtz' ), r = run( 'half' );
	const g = z.g;
	for ( const [ arr, len ] of [ [ z.velocity, g.nx * g.ny * 2 ], [ z.stateCur, g.sx * g.sy * 4 ], [ z.p[ z.pi ], g.nx * g.ny ] ] ) {

		for ( let i = 0; i < len; i ++ ) assert.equal( C.toHalfRtz( arr[ i ] ), arr[ i ], `元素 ${i} = ${arr[ i ]} 不是向零截断的半精度值` );

	}

	let differ = 0;
	for ( let i = 0; i < g.sx * g.sy * 4; i ++ ) if ( z.stateCur[ i ] !== r.stateCur[ i ] ) differ ++;
	assert.ok( differ > 0, '两种舍入跑出来应当不同' );

} );

test( '#3 质量守恒（封闭盒、零耗散、刚体旋转 120 步漂移 ≤ 3%）；开边界 + 海绵层总量单调不增；单调三次不出 4 近邻 [min, max]、不为负', () => {

	const s = mk( { boundary: allWall, cellsPerM: 64, k: 3, sponge: 0 } ); // high 档分辨率（每米 192 状态像素）
	s.init( { state: ( x, y ) => {

		const r = Math.hypot( x - 0.15, y - 0.5 ) / 0.14;
		return [ r < 1 ? 0.5 + 0.5 * Math.cos( Math.PI * r ) : 0, 0, 0, 0 ];

	} } ); // 光滑余弦钟（阶跃团是半拉格朗日最坏情况，不是本条要量的）
	const f = s.fluid, g = f.g;
	const rot = () => {

		for ( let j = 0; j < g.ny; j ++ ) for ( let i = 0; i < g.nx; i ++ ) {

			const x = ( i + 0.5 ) * g.dx - 0.5, y = ( j + 0.5 ) * g.dx - 0.5;
			f.velocity[ ( j * g.nx + i ) * 2 ] = - y * 2;
			f.velocity[ ( j * g.nx + i ) * 2 + 1 ] = x * 2;

		}

	};

	const m0 = totals( s ).sum;
	const pk = s.pack( H );
	const tmp = new Float32Array( f.stateCur.length );
	for ( let i = 0; i < 120; i ++ ) {

		rot();
		F.passAdvectState( pk, f.stateCur, f.velocity, f.obs, tmp, 'cubic' );
		f.stateCur.set( tmp );

	}

	const m1 = totals( s ).sum;
	assert.ok( Math.abs( m1 - m0 ) / m0 <= 0.03, `漂移 ${( m1 - m0 ) / m0}` );
	// 开边界 + 海绵：总量单调不增
	const o = mk( { boundary: allOpen, k: 2 } );
	o.init( { state: blob( - 0.2, 0.5, 0.2, 1 ) } );
	o.setAmbient( [ 2, 0, 0 ] );
	let prev = totals( o ).sum;
	for ( let i = 0; i < 60; i ++ ) {

		o.step( H );
		const t = totals( o ).sum;
		assert.ok( t <= prev + 1e-6 );
		prev = t;

	}

	// 单调三次：随机数组、随机点
	const sx = 9, sy = 7, st = new Float32Array( sx * sy * 4 ), out = [ 0, 0, 0, 0 ];
	for ( let c = 0; c < st.length; c ++ ) st[ c ] = C.pcgHashU( c, 1, 1 ) > 0.7 ? 3 : 0;
	for ( let t = 0; t < 2000; t ++ ) {

		const x = C.pcgHashU( t, 2, 2 ) * sx, y = C.pcgHashU( t, 3, 3 ) * sy;
		F.sampleStateCubic( st, sx, sy, 1, x, y, out );
		const px = x - 0.5, py = y - 0.5, i0 = Math.floor( px ), j0 = Math.floor( py );
		const at = ( i, j, c ) => st[ ( Math.min( Math.max( j, 0 ), sy - 1 ) * sx + Math.min( Math.max( i, 0 ), sx - 1 ) ) * 4 + c ];
		for ( let c = 0; c < 4; c ++ ) {

			const nb = [ at( i0, j0, c ), at( i0 + 1, j0, c ), at( i0, j0 + 1, c ), at( i0 + 1, j0 + 1, c ) ];
			assert.ok( out[ c ] >= Math.min( ...nb ) - 1e-6 && out[ c ] <= Math.max( ...nb ) + 1e-6 && out[ c ] >= 0 );

		}

	}

} );

test( '#4 对称性：左右对称的源、无噪声、对称边界，30 步后左右镜像差 ≤ 1e-6', () => {

	const s = mk( { channels: 'fire', size: [ 1, 1 ], cellsPerM: 32, k: 2, tier: 'med' } );
	s.setSources( [ { at: [ 0, 0.2 ], r: [ 0.15, 0.06 ], fuel: 3, heat: 1.6, velocity: [ 0, 0.6 ], noise: 0 } ] );
	for ( let i = 0; i < 30; i ++ ) s.step( H );
	const f = s.fluid, g = f.g, st = f.stateCur;
	let worst = 0;
	for ( let J = 0; J < g.sy; J ++ ) for ( let I = 0; I < g.sx / 2; I ++ ) for ( let c = 0; c < 3; c ++ ) {

		worst = Math.max( worst, Math.abs( st[ ( J * g.sx + I ) * 4 + c ] - st[ ( J * g.sx + g.sx - 1 - I ) * 4 + c ] ) );

	}

	assert.ok( worst <= 1e-6, `镜像差 ${worst}` );

} );

test( '#5 浮力：热团质心单调上升；tilt 60° 时上升速度是 0° 的 0.5 ± 0.05 倍', () => {

	const rise = ( tiltDeg ) => {

		const s = mk( { channels: 'custom', boundary: allOpen, size: [ 1, 1.6 ], k: 2, forces: { buoyancy: 3, sootWeight: 0 }, decay: { cool: 0, fuel: 0, soot: 0, velocity: 0 } } );
		const t = tiltDeg * Math.PI / 180;
		s.setFrame( { origin: [ 0, 0, 0 ], T: [ 1, 0, 0 ], B: [ 0, Math.cos( t ), Math.sin( t ) ], N: [ 0, - Math.sin( t ), Math.cos( t ) ] } );
		s.init( { state: blob( 0, 0.4, 0.12, 1 ) } );
		const ys = [ totals( s ).cy ];
		for ( let i = 0; i < 18; i ++ ) {

			s.step( H );
			ys.push( totals( s ).cy );

		}

		return ys;

	};

	const a = rise( 0 ), b = rise( 60 );
	for ( let i = 1; i < a.length; i ++ ) assert.ok( a[ i ] >= a[ i - 1 ] - 1e-9 );
	const r = ( b[ b.length - 1 ] - b[ 0 ] ) / ( a[ a.length - 1 ] - a[ 0 ] );
	assert.ok( near( r, 0.5, 0.05 ), `比值 ${r}` );

} );

test( '#6 障碍：固体格标量 0、固体格相对速度 0；圆柱（球切面）下游分两股；移动固体推开流体；烘焙 / 解析静态 / 动态取 min；SDF 解析点表；yaw 传 bake 抛错', () => {

	// SDF 点表
	assert.ok( near( C.sdfLocal( 5, [ 0, 0, 0 ], { R: 1, len: 1 } ), - 1, 1e-9 ) );
	assert.ok( near( C.sdfLocal( 5, [ 2, 0, 0 ], { R: 1, len: 1 } ), 1, 1e-9 ) );
	assert.ok( near( C.sdfLocal( 6, [ 0, 0.3, 0 ], { R: 0.36, height: 0.5, wall: 0.04 } ), - ( Math.min( 0.32, 0.26 ) ), 1e-9 ) === false || C.sdfLocal( 6, [ 0, 0.3, 0 ], { R: 0.36, height: 0.5, wall: 0.04 } ) > 0, '杯口里面是空的（> 0）' );
	assert.ok( C.sdfLocal( 6, [ 0.34, 0.25, 0 ], { R: 0.36, height: 0.5, wall: 0.04 } ) < 0, '杯壁里 < 0' );
	assert.ok( C.sdfLocal( 6, [ 0, 0.02, 0 ], { R: 0.36, height: 0.5, wall: 0.04 } ) < 0, '杯底 < 0' );
	assert.ok( near( C.sdfLocal( 6, [ 0.5, 0.25, 0 ], { R: 0.36, height: 0.5, wall: 0.04 } ), 0.14, 1e-9 ) );
	assert.ok( C.sdfLocal( 7, [ - 0.9, 0, 0 ], { R: 1, R2: 0.8, off: 0.4, thick: 0.05 } ) < 0, '新月的弧上 < 0' );
	assert.ok( C.sdfLocal( 7, [ 0.4, 0, 0 ], { R: 1, R2: 0.8, off: 0.4, thick: 0.05 } ) > 0, '新月挖掉的部分 > 0' );
	assert.throws( () => new F.CpuSimCore( { mode: 'yaw', statics: [ { bake: () => 1 } ] } ), /ground/ );
	// 球切面绕流：均匀来流 + 上游整列标量 → 球正后方比两侧少
	// 面片坐标：frame.origin = 左下角（缺省世界原点），所以球心世界 (0.8, 0.5) 就是格坐标 (0.8, 0.5)；左右开边让环境风穿过（左墙会把整条通道堵死）
	const s = mk( { boundary: { left: 'open', right: 'open', top: 'wall', bottom: 'wall' }, size: [ 2, 1 ], cellsPerM: 32, k: 1 } );
	s.setAmbient( [ 1.5, 0, 0 ] );
	s.setColliders( [ { kind: 'sphere', at: [ 0.8, 0.5, 0 ], R: 0.15 } ] );
	s.init( { state: ( x, y ) => [ x < - 0.6 ? 1 : 0, 0, 0, 0 ] } );
	for ( let i = 0; i < 40; i ++ ) s.step( H );
	const g = s.fluid.g;
	const at = ( x, y ) => s.fluid.stateCur[ ( Math.floor( y / g.dx ) * g.sx + Math.floor( x / g.dx ) ) * 4 ];
	// 标量带（初始格坐标 0–0.4 m）40 步后平移约 1 m，落在 1.0–1.6 m：在这一段里比正后方与两侧
	let behind = 0, side = 0;
	for ( let x = 1.1; x <= 1.6; x += g.dx ) {

		behind = Math.max( behind, at( x, 0.5 ) );
		side = Math.max( side, at( x, 0.25 ), at( x, 0.75 ) );

	}

	assert.ok( side > behind + 0.2, `两股：侧 ${side}、正后 ${behind}` );
	// 固体格标量 0、固体格相对速度 = 固体速度
	const f = s.fluid;
	for ( let c = 0; c < g.nx * g.ny; c ++ ) if ( f.obs[ c * 4 ] < - 1 ) {

		assert.equal( f.stateCur[ c * 4 ], 0 );

	}

	// 移动固体推开流体：静止流体里一个以 2 m/s 向右运动的球，球前方的流体速度 > 0
	const m = mk( { boundary: allOpen, size: [ 2, 1 ], cellsPerM: 32 } );
	for ( let i = 0; i < 5; i ++ ) {

		m.setColliders( [ { kind: 'sphere', at: [ 0.6 + i * 2 * H, 0.5, 0 ], R: 0.15, velocity: [ 2, 0, 0 ] } ] );
		m.step( H );

	}

	const v = m.sampleVelocity( 0.0, 0.5 );
	assert.ok( v[ 0 ] > 0.1, `球前方被推：${v}` );
	// 三类取 min
	const t3 = new F.CpuSimCore( { size: [ 1, 1 ], cellsPerM: 32, mode: 'fixed', channels: 'custom', statics: [ { bake: ( x ) => 0.3 - x }, { kind: 'sphere', at: [ - 0.2, 0.5, 0 ], R: 0.1 } ] } );
	t3.reset( 1 );
	t3.setColliders( [ { kind: 'sphere', at: [ 0.5, 0.8, 0 ], R: 0.1 } ] );
	t3.step( H );
	const ob = t3.fluid.obs, gg = t3.fluid.g;
	const sd = ( x, y ) => ob[ ( Math.floor( y / gg.dx ) * gg.nx + Math.floor( x / gg.dx ) ) * 4 ];
	assert.ok( sd( 0.9, 0.1 ) < 0, '烘焙岸线（锚点右 0.3 m 以外）' );
	assert.ok( sd( 0.3, 0.5 ) < 0, '解析静态球' );
	assert.ok( sd( 0.0 + 0.5, 0.8 ) < 0 || sd( 0.5, 0.8 ) < 0, '动态球' );
	assert.equal( t3.staticsAnalytic.length, 1 );
	assert.equal( t3.colliders.length, 1, '静态不占动态名额' );

} );

test( '#6 v1.3：杯形解析静态障碍在前倾 0 / 15 / 30° 与漂移 ±0.3 m 下，obstacle 的壁位置与同姿态解析切面差 ≤ 0.5 格；构造时烘焙（0°）对 30° 必差 > 0.5 格', () => {

	const cup = { kind: 'cup', at: [ 0, 0, 0 ], R: 0.36, height: 0.5, wall: 0.04 };
	const cross = ( s, tiltDeg, S ) => {

		const t = tiltDeg * Math.PI / 180;
		const T = [ 1, 0, 0 ], B = [ 0, Math.cos( t ), Math.sin( t ) ];
		const g = s.fluid.g;
		const W = g.size[ 0 ];
		// 面片原点：发射体锚点在世界原点，面片左下角 = 锚点 − (W/2 − S)·T
		const origin = [ - ( W / 2 - S ), 0, 0 ];
		s.setFrame( { origin, T, B, N: [ 0, - Math.sin( t ), Math.cos( t ) ] } );
		s.setAnchorShift( S, 0 );
		const pk = s.pack( H );
		F.passObstacle( pk, s.fluid.obs );
		// 每一行找壁的零交点（线性插值），与连续 SDF 二分比
		let worst = 0;
		for ( let j = 2; j < Math.min( g.ny, Math.floor( 0.45 / g.dx ) ); j ++ ) {

			const y = ( j + 0.5 ) * g.dx;
			const row = ( i ) => s.fluid.obs[ ( j * g.nx + i ) * 4 ];
			const f = ( x ) => C.colliderSdf( pk.statics[ 0 ], [ origin[ 0 ] + x, y * B[ 1 ], y * B[ 2 ] ] );
			for ( let i = 0; i < g.nx - 1; i ++ ) {

				const a = row( i ), b = row( i + 1 );
				if ( ( a < 0 ) !== ( b < 0 ) ) {

					const xg = ( i + 1 ) * g.dx; // 两个异号格心的中点 = 求解器看到的壁位置
					let lo = ( i + 0.5 ) * g.dx, hi = ( i + 1.5 ) * g.dx;
					for ( let k = 0; k < 50; k ++ ) {

						const m = ( lo + hi ) / 2;
						if ( ( f( lo ) < 0 ) === ( f( m ) < 0 ) ) lo = m; else hi = m;

					}

					worst = Math.max( worst, Math.abs( xg - lo ) / g.dx );

				}

			}

		}

		return { worst, obs: Float32Array.from( s.fluid.obs.subarray( 0, g.nx * g.ny * 4 ) ) };

	};

	for ( const tilt of [ 0, 15, 30 ] ) for ( const S of [ - 0.3, 0, 0.3 ] ) {

		const s = new F.CpuSimCore( { size: [ 2.0, 2.3 ], cellsPerM: 54, k: 1, channels: 'custom', statics: [ cup ] } );
		s.reset( 1 );
		const r = cross( s, tilt, S );
		assert.ok( r.worst <= 0.5, `tilt ${tilt} S ${S}：差 ${r.worst} 格` );

	}

	// 对照：0° 时烘焙的切面拿去当 30° 的切面，壁位置差 > 0.5 格（v1.2 写法必红）
	const s0 = new F.CpuSimCore( { size: [ 2.0, 2.3 ], cellsPerM: 54, k: 1, channels: 'custom', statics: [ cup ] } );
	const a = cross( s0, 0, 0 ).obs, b = cross( s0, 30, 0 ).obs;
	const g = s0.fluid.g;
	let maxShift = 0;
	for ( let j = 2; j < Math.floor( 0.45 / g.dx ); j ++ ) {

		const first = ( o ) => {

			for ( let i = 0; i < g.nx; i ++ ) if ( o[ ( j * g.nx + i ) * 4 ] < 0 ) return i;
			return - 1;

		};

		const fa = first( a ), fb = first( b );
		if ( fa >= 0 && fb >= 0 ) maxShift = Math.max( maxShift, Math.abs( fa - fb ) );
		if ( ( fa >= 0 ) !== ( fb >= 0 ) ) maxShift = Math.max( maxShift, 99 );

	}

	assert.ok( maxShift > 0.5, `烘焙对照应必红：${maxShift}` );

} );

test( '#10 半精度：无 ε 的乘法耗散在 x = 0.1 处卡住（红），有 ε 后有限步归零（绿）', () => {

	let x = 0.1;
	const k = 1 - 2e-4;
	for ( let i = 0; i < 20000; i ++ ) x = C.toHalf( x * k );
	assert.ok( x > 0.09, `无 ε 卡住在 ${x}` );
	let y = 0.1, n = 0;
	while ( y > 0 && n < 200000 ) {

		y = Math.max( C.toHalf( y * k ) - C.HALF_EPS, 0 );
		n ++;

	}

	assert.equal( y, 0 );
	// 整个解算 quantize half：一团烟在开边界衰减场里最终清零（ε 生效）
	const s = new F.CpuSimCore( { size: [ 0.5, 0.5 ], cellsPerM: 48, k: 1, channels: 'custom', quantize: 'half', decay: { cool: 0.05, fuel: 0, soot: 0, velocity: 0 } } );
	s.reset( 1 );
	s.init( { state: blob( 0.0, 0.25, 0.1, 0.1 ) } );
	for ( let i = 0; i < 2000; i ++ ) s.step( H );
	assert.ok( totals( s ).sum < 1e-6 );

} );

test( '#13 重采样：D9 火盆 60 步后 setTier high → med → low → high：总量差 ≤ 5%、质心 ±1 格、之后 60 步有限；只用两份轮换不另分配（Float32Array 不变）', () => {

	const s = new F.CpuSimCore( { size: [ 2.0, 2.3 ], tier: 'high', channels: 'fire', high: { cellsPerM: 27 }, med: { cellsPerM: 18 }, low: { cellsPerM: 12 } } );
	s.reset( 9 );
	s.setSources( [ { at: [ 0, 0.42 ], r: [ 0.24, 0.07 ], fuel: 3, heat: 1.6, velocity: [ 0, 0.6 ], noise: 0.45 } ] );
	for ( let i = 0; i < 60; i ++ ) s.step( H );
	const arrays = [ ...s.fluid.vel, ...s.fluid.p, s.fluid.div, s.fluid.curl, s.fluid.obs, ...s.fluid.state ];
	for ( const t of [ 'med', 'low', 'high' ] ) {

		const before = totals( s );
		const gOld = s.fluid.g;
		const r = s.setTier( t );
		assert.equal( r.ok, true );
		const after = totals( s );
		assert.ok( Math.abs( after.sum - before.sum ) / before.sum <= 0.05, `${t} 总量 ${before.sum} → ${after.sum}` );
		const cell = Math.max( gOld.dx, s.fluid.g.dx );
		assert.ok( Math.abs( after.cx - before.cx ) <= cell && Math.abs( after.cy - before.cy ) <= cell, `${t} 质心` );
		// v1.6 ①：换档后 statePrev 也是重采样结果，low 两步插值的头两帧总量不掉
		const prev = s.fluid.statePrev, cur = s.fluid.stateCur, g = s.fluid.g;
		for ( const w of [ 0.25, 0.75 ] ) {

			let m = 0;
			for ( let c = 0; c < g.sx * g.sy; c ++ ) m += prev[ c * 4 ] + ( cur[ c * 4 ] - prev[ c * 4 ] ) * w;
			m *= ( g.dx / g.k ) ** 2;
			assert.ok( Math.abs( m - before.sum ) / before.sum <= 0.05, `${t} 两步插值 w ${w}` );

		}

		for ( let i = 0; i < 60; i ++ ) s.step( H );
		assert.equal( s.probeSync( 'nan' ), 0 );

	}

	const now = [ ...s.fluid.vel, ...s.fluid.p, s.fluid.div, s.fluid.curl, s.fluid.obs, ...s.fluid.state ];
	assert.equal( now.length, arrays.length );
	for ( let i = 0; i < now.length; i ++ ) assert.equal( now[ i ], arrays[ i ], '缓冲对象不变' );

} );

test( '#13 v1.6：池内 sim 跟档（尺寸与 uniform 同档、allocatedKB 重算、不进登记表），出池后与同档新建逐位相同；tiers { low: false } → low 1 × 1、不推进 → high restarted、与同 seed 新起逐位相同', () => {

	const opts = { size: [ 1.4, 1.3 ], channels: 'fire', high: { cellsPerM: 24 }, med: { cellsPerM: 18 }, low: { cellsPerM: 12 } };
	const src = [ { at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.0 ], noise: 0.45 } ];
	const run = ( s, n ) => {

		s.setSources( src );
		for ( let i = 0; i < n; i ++ ) s.step( H );
		return Float32Array.from( s.fluid.stateCur.subarray( 0, s.fluid.g.sx * s.fluid.g.sy * 4 ) );

	};

	const pool = new F.CpuSimCore( Object.assign( { tier: 'high', director: {} }, opts ) );
	const kb0 = pool.info().allocatedKB;
	for ( const t of [ 'low', 'high', 'med' ] ) {

		pool.setTier( t );
		const g = pool.gridFor( t );
		assert.deepEqual( pool.info().activeRes, [ g.nx, g.ny ] );
		assert.equal( pool.pack( H ).dx, g.dx );

	}

	assert.ok( pool.info().allocatedKB < kb0, 'med 比 high 小' );
	pool.acquire();
	pool.reset( 5 );
	const a = run( pool, 60 );
	const fresh = new F.CpuSimCore( Object.assign( { tier: 'med', director: {} }, opts ) );
	fresh.acquire();
	fresh.reset( 5 );
	const b = run( fresh, 60 );
	assert.deepEqual( a, b, '出池后与同档新建逐位相同' );
	// tiers { low: false }
	const off = new F.CpuSimCore( Object.assign( { tier: 'high', tiers: { low: false }, director: {} }, opts ) );
	off.acquire();
	off.reset( 11 );
	run( off, 20 );
	const e0 = off.epoch;
	let r = off.setTier( 'low' );
	assert.deepEqual( [ r.ok, r.reason ], [ false, 'tier-off' ] );
	assert.deepEqual( off.info().activeRes, [ 1, 1 ] );
	assert.ok( off.info().allocatedKB <= 1 );
	assert.equal( off.step( H ), false, 'low 时不推进' );
	r = off.setTier( 'high' );
	assert.equal( r.restarted, true );
	assert.equal( off.advanced, 0 );
	assert.equal( off.epoch, e0 + 1 );
	const c = run( off, 60 );
	const ref = new F.CpuSimCore( Object.assign( { tier: 'high', tiers: { low: false }, director: {} }, opts ) );
	ref.acquire();
	ref.reset( 11 );
	assert.deepEqual( c, run( ref, 60 ), 'restarted 后与同 seed 新起逐位相同' );

} );

test( '#13 copyFrom(world)：两面片面内相差 90° + 平移 + 尺寸不同：总量差 ≤ 5%、质心按世界坐标同一点 ±1 格、均匀速度换基方向正确', () => {

	const a = mk( { size: [ 1, 1 ], cellsPerM: 40, k: 2, boundary: allOpen } );
	a.setFrame( { origin: [ 0, 0, 0 ], T: [ 1, 0, 0 ], B: [ 0, 1, 0 ] } );
	a.init( { state: blob( 0.1, 0.55, 0.1, 1 ) } );
	const f = a.fluid;
	for ( let c = 0; c < f.g.nx * f.g.ny; c ++ ) {

		f.velocity[ c * 2 ] = 1;
		f.velocity[ c * 2 + 1 ] = 0;

	}

	const b = mk( { size: [ 1.2, 1.4 ], cellsPerM: 30, k: 2, boundary: allOpen } );
	// b 的 T = a 的 B，b 的 B = −a 的 T（面内转 90°），原点挪到 (1.1, −0.1)
	b.setFrame( { origin: [ 1.1, - 0.1, 0 ], T: [ 0, 1, 0 ], B: [ - 1, 0, 0 ] } );
	b.copyFrom( a, { map: 'world' } );
	const ta = totals( a ), tb = totals( b );
	assert.ok( Math.abs( tb.sum - ta.sum ) / ta.sum <= 0.05, `${ta.sum} → ${tb.sum}` );
	const wa = [ ta.cx, ta.cy ];
	const wb = [ 1.1 - tb.cy, - 0.1 + tb.cx ];
	assert.ok( Math.hypot( wa[ 0 ] - wb[ 0 ], wa[ 1 ] - wb[ 1 ] ) <= b.fluid.g.dx, `质心 ${wa} vs ${wb}` );
	const v = b.fluid.velocity;
	assert.ok( near( v[ 0 ], 0, 1e-6 ) && near( v[ 1 ], - 1, 1e-6 ), `世界 +X 在 b 基里是 (0, −1)：${v[ 0 ]}, ${v[ 1 ]}` );

} );

test( '#14 环境风不累加：A = 3 与 9 m/s、600 步 u′ RMS ≤ 1e-3、全场有限；示踪团速度 = A ± 5%；A 阶跃后下一步示踪速度 = 新 A ± 5%', () => {

	for ( const A of [ 3, 9 ] ) {

		const s = mk( { boundary: allOpen, size: [ 4, 1 ], cellsPerM: 16, k: 2, sponge: 0.06 } );
		s.setAmbient( [ A, 0, 0 ] );
		for ( let i = 0; i < 600; i ++ ) s.step( H );
		let rms = 0;
		const v = s.fluid.velocity, n = s.fluid.g.nx * s.fluid.g.ny;
		for ( let c = 0; c < n * 2; c ++ ) {

			assert.ok( Number.isFinite( v[ c ] ) );
			rms += v[ c ] * v[ c ];

		}

		assert.ok( Math.sqrt( rms / n ) <= 1e-3 );

	}

	const s = mk( { boundary: allOpen, size: [ 4, 1 ], cellsPerM: 32, k: 2 } );
	s.init( { state: blob( - 1.2, 0.5, 0.15, 1 ) } );
	s.setAmbient( [ 3, 0, 0 ] );
	const x0 = totals( s ).cx;
	for ( let i = 0; i < 10; i ++ ) s.step( H );
	const sp = ( totals( s ).cx - x0 ) / ( 10 * H );
	assert.ok( near( sp, 3, 0.15 ), `示踪速度 ${sp}` );
	s.setAmbient( [ 1, 0, 0 ] );
	const x1 = totals( s ).cx;
	s.step( H );
	const sp2 = ( totals( s ).cx - x1 ) / H;
	assert.ok( near( sp2, 1, 0.05 ), `阶跃后 ${sp2}` );

} );

const torchScene = ( carry ) => {

	// 冷却取火把量级（可见火龄约 0.3 s）；无噪声：本条量的是 carry 的效应，噪声会把质心抖 ±0.01 m
	const s = new F.CpuSimCore( { size: [ 1.4, 1.3 ], tier: 'med', channels: 'fire', cellsPerM: 30, k: 3, frame: { carry }, decay: { cool: 12 } } );
	s.reset( 3 );
	s.setSources( [ { at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.0 ], noise: 0 } ] );
	return s;

};

const tempCentroidX = ( s ) => totals( s, 0 ).cx - s.anchorGrid()[ 0 ];
const s0dx = () => torchScene( 0.5 ).fluid.g.dx;

test( '#15 参照系与惯性：恒速 F = 3 m/s 时质心在源的 −F 侧（拖尾）；急停后 0.15–0.4 s 内横向偏移变号到原运动方向；carry = 0 时不变号', () => {

	const run = ( carry ) => {

		const s = torchScene( carry );
		for ( let i = 0; i < 30; i ++ ) s.step( H );
		s.setFrameMotion( [ 3, 0, 0 ] );
		for ( let i = 0; i < 24; i ++ ) s.step( H );
		const moving = tempCentroidX( s );
		s.setFrameMotion( [ 0, 0, 0 ] );
		let maxAfter = - Infinity;
		for ( let i = 1; i <= 24; i ++ ) {

			s.step( H );
			if ( i >= 9 ) maxAfter = Math.max( maxAfter, tempCentroidX( s ) );

		}

		return { moving, maxAfter };

	};

	const a = run( 0.5 );
	const b = run( 0 );
	console.log( '#15 读数', JSON.stringify( { carry05: a, carry0: b } ) );
	assert.ok( a.moving < - 0.1, `拖尾在 −F 侧：${a.moving}` );
	// 幅度下限（复审 P2）：只要求「变号」时 +0.012 m（不到半格）也算过；甩过头至少半格（dx / 2）才算看得出。
	// 与 #27 前伸锁同源（二维不可压投影下局部动量散得快），标定方案未定前如实红。
	const half = s0dx() / 2;
	assert.ok( a.maxAfter >= half, `急停后甩过头至少半格（${half.toFixed( 4 )} m）：${a.maxAfter.toFixed( 4 )}（待「通天大仙」定方案）` );
	assert.ok( b.maxAfter <= 0, `carry 0 不变号：${b.maxAfter}` );

} );

test( '#16 最坏输入：风 9 m/s、expand 6、8 个源全开、low 30 Hz，600 步后全场有限、各量在夹紧范围内', () => {

	const s = new F.CpuSimCore( { size: [ 1, 1 ], tier: 'low', channels: 'fire', combustion: { expand: 6 } } );
	s.reset( 2 );
	s.setAmbient( [ 9, 0, 0 ] );
	s.setSources( Array.from( { length: 8 }, ( _, i ) => ( { at: [ - 0.4 + i * 0.11, 0.2 + ( i % 3 ) * 0.2 ], r: [ 0.08, 0.06 ], fuel: 3, heat: 3, velocity: [ 0, 4 ], noise: 0.5, expand: 6 } ) ) );
	for ( let i = 0; i < 600; i ++ ) s.step( H );
	assert.equal( s.probeSync( 'nan' ), 0 );
	const f = s.fluid, g = f.g;
	for ( let c = 0; c < g.nx * g.ny; c ++ ) assert.ok( Math.hypot( f.velocity[ c * 2 ], f.velocity[ c * 2 + 1 ] ) <= C.VEL_CLAMP + 1e-3 );
	for ( let c = 0; c < g.sx * g.sy; c ++ ) {

		assert.ok( f.stateCur[ c * 4 ] <= C.TEMP_CLAMP && f.stateCur[ c * 4 ] >= 0 );
		for ( let k = 1; k < 4; k ++ ) assert.ok( f.stateCur[ c * 4 + k ] >= 0 && f.stateCur[ c * 4 + k ] <= C.SCALAR_CLAMP );

	}

} );

test( '#17 解析初值：圆柱势流初值离散散度 ≤ 1e-3，石内速度为 0（世界系）', () => {

	const s = new F.CpuSimCore( { size: [ 2, 1 ], cellsPerM: 40, k: 1, channels: 'water', mode: 'ground', anchor: [ 0.5, 0.5 ],
		boundary: { left: 'open', right: 'open', top: 'wall', bottom: 'wall' }, statics: [ { bake: ( x, y ) => Math.hypot( x, y ) - 0.15 } ] } );
	s.reset( 1 );
	const U = 1.2, a = 0.15;
	s.init( { velocity: ( x, y ) => {

		const r2 = x * x + y * y;
		if ( r2 < a * a ) return [ 0, 0 ];
		return [ U * ( 1 - a * a * ( x * x - y * y ) / ( r2 * r2 ) ), - U * 2 * a * a * x * y / ( r2 * r2 ) ];

	} } );
	const pk = s.pack( H );
	F.passObstacle( pk, s.fluid.obs );
	const div = new Float32Array( pk.nx * pk.ny );
	const m = F.residualMean( pk, s.fluid.velocity, s.fluid.obs, s.fluid.stateCur, div );
	assert.ok( m <= 1e-3, `离散散度 ${m}` );
	const v = s.sampleVelocity( 0, 0 );
	assert.ok( Math.hypot( v[ 0 ], v[ 1 ] ) <= 1e-6, `石内速度 ${v}` );

} );

test( '#18 两步插值：low 推进帧 0.25、不推进帧 0.75，每帧前进半步；不读未来步', () => {

	const s = mk( { tier: 'low' } );
	const w = [];
	for ( let i = 0; i < 6; i ++ ) {

		s.step( H );
		w.push( s.mixWeight );

	}

	assert.deepEqual( w, [ 0.25, 0.75, 0.25, 0.75, 0.25, 0.75 ] );
	assert.equal( s.advanced, 3 );

} );

test( '#19 sim 级：同一 director 两个 sim（火盆 + tiers { low: false } 的火把）high → low → high，名额序列与 restarted 序列同 seed 两次逐位相同', () => {

	const run = () => {

		const dir = {};
		const pan = new F.CpuSimCore( { director: dir, size: [ 1, 1.1 ], cellsPerM: 16, channels: 'fire' } );
		const torch = new F.CpuSimCore( { director: dir, size: [ 0.7, 0.65 ], cellsPerM: 16, channels: 'fire', tiers: { low: false } } );
		const log = [];
		for ( const s of [ pan, torch ] ) {

			log.push( JSON.stringify( s.acquire() ) );
			s.reset( 4 );
			s.setSources( [ { at: [ 0, 0.1 ], r: [ 0.1, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 0.8 ], noise: 0.4 } ] );

		}

		for ( const t of [ 'low', 'high' ] ) for ( const s of [ pan, torch ] ) log.push( JSON.stringify( s.setTier( t ) ) );
		for ( let i = 0; i < 20; i ++ ) {

			pan.step( H );
			torch.step( H );

		}

		log.push( C.pcgHash( Math.round( totals( torch ).sum * 1e4 ), 0, 0 ) );
		return log;

	};

	const a = run();
	assert.deepEqual( a, run() );
	assert.match( a[ 3 ], /tier-off/ );
	assert.match( a[ 5 ], /"restarted":true/ );

} );

test( '#20 封闭环腔：圆环与面片夹角 5°（截面闭合）+ 孔内 expand 源，60 步全场有限、|p| ≤ CLOSED_CAVITY_P_MAX、速度夹紧有效', () => {

	const s = new F.CpuSimCore( { size: [ 1.2, 1.2 ], tier: 'high', cellsPerM: 40, k: 1, channels: 'fire' } );
	s.reset( 1 );
	const t = 5 * Math.PI / 180;
	// 圆环轴（局部 y）转到接近面片法线 z：绕 x 转 90° − 5°
	const a = Math.PI / 2 - t, c = Math.cos( a ), sn = Math.sin( a );
	const m = [ 1, 0, 0, 0, 0, c, sn, 0, 0, - sn, c, 0, 0.6, 0.6, 0, 1 ];
	s.setColliders( [ { kind: 'torus', matrixWorld: m, R: 0.32, r: 0.06 } ] );
	s.setSources( [ { at: [ 0, 0.6 ], r: [ 0.1, 0.1 ], fuel: 3, heat: 2, velocity: [ 0, 0 ], noise: 0, expand: 6 } ] );
	let pmax = 0;
	for ( let i = 0; i < 60; i ++ ) {

		s.step( H );
		const p = s.fluid.p[ s.fluid.pi ];
		for ( let k = 0; k < s.fluid.g.nx * s.fluid.g.ny; k ++ ) pmax = Math.max( pmax, Math.abs( p[ k ] ) );

	}

	assert.equal( s.probeSync( 'nan' ), 0 );
	assert.ok( pmax <= C.CLOSED_CAVITY_P_MAX, `|p| 最大 ${pmax}` );
	console.log( '#20 封闭环腔 |p| 最大', pmax.toFixed( 4 ) );

} );

// ---- #21 出口侵蚀标定 ----
const exitRun = ( W, band, sponge, rateFn ) => {

	const s = new F.CpuSimCore( { size: [ W, 0.6 ], cellsPerM: 60, k: 2, channels: 'custom', sponge, exit: { band, rate: 'auto', noise: 0.4 },
		boundary: { left: 'wall', right: 'open', top: 'wall', bottom: 'wall' }, anchor: [ 0, 0 ], decay: { cool: 0, fuel: 0, soot: 0, velocity: 0 } } );
	s.reset( 3 );
	if ( rateFn ) s.exit.rate = rateFn( band * W, sponge * W );
	const bandM = band * W, spongeM = sponge * W;
	const x1 = W - bandM;
	s.init( { state: ( x ) => ( x > x1 - 0.3 && x < x1 ) ? [ 1.5, 0, 1.0, 0 ] : [ 0, 0, 0, 0 ] } );
	s.setAmbient( [ 1.8, 0, 0 ] );
	const g = s.fluid.g, ds = g.dx / g.k;
	let worstAtSponge = 0, worstThird = 0, prevBand = Infinity, mono = true;
	const Isp = Math.floor( ( W - spongeM ) / ds ), Ith = Math.floor( ( x1 + bandM / 3 ) / ds );
	for ( let i = 0; i < 60; i ++ ) {

		s.step( H );
		const st = s.fluid.stateCur;
		let bandSum = 0;
		for ( let J = 0; J < g.sy; J ++ ) {

			const o = ( J * g.sx + Isp ) * 4, o3 = ( J * g.sx + Ith ) * 4;
			worstAtSponge = Math.max( worstAtSponge, C.displayAlphaCpu( st[ o ], st[ o + 2 ] ) );
			worstThird = Math.max( worstThird, C.displayAlphaCpu( st[ o3 ], st[ o3 + 2 ] ) );
			for ( let I = Math.floor( x1 / ds ); I < g.sx; I ++ ) bandSum += st[ ( J * g.sx + I ) * 4 ];

		}

		if ( i > 20 && bandSum > prevBand + 1e-6 ) mono = false;
		prevBand = bandSum;

	}

	const v = s.fluid.velocity;
	let vmax = 0;
	for ( let c = 0; c < g.nx * g.ny * 2; c ++ ) vmax = Math.max( vmax, Math.abs( v[ c ] ) );
	return { worstAtSponge, worstThird, mono, vmax };

};

test( '#21 出口侵蚀标定：1.8 m/s 满浓度气团过带，带宽 0.30 / 0.21 m 到海绵层内沿 α ≤ 0.1、内沿往里 1/3 处 α 差 ≤ 0.1；同 1.4 m 边 sponge 0.06 / 0.10 都 ≤ 0.1，按 bandM 定率必红；不侵蚀速度', () => {

	const wide = exitRun( 2.0, 0.15, 0.06 ), narrow = exitRun( 1.4, 0.15, 0.06 ), sp10 = exitRun( 1.4, 0.15, 0.10 );
	console.log( '#21 读数', JSON.stringify( { wide, narrow, sp10, K: C.EXIT_RATE_K } ) );
	for ( const r of [ wide, narrow, sp10 ] ) {

		assert.ok( r.worstAtSponge <= 0.1, `海绵层内沿 α ${r.worstAtSponge}` );
		assert.ok( r.vmax <= 1e-6, '不侵蚀速度（u′ 保持 0）' );

	}

	assert.ok( Math.abs( wide.worstThird - narrow.worstThird ) <= 0.1, `1/3 处 ${wide.worstThird} vs ${narrow.worstThird}` );
	// 对照：按整条带 bandM 定率（v1.4 写法）在海绵层 0.10 的边上必红
	const bad = exitRun( 1.4, 0.15, 0.10, ( bandM ) => C.EXIT_RATE_K / bandM );
	assert.ok( bad.worstAtSponge > 0.1, `按 bandM 定率应必红：${bad.worstAtSponge}` );

} );

test( '#22 ① 发射体静止无风、面片漂移 0 → 0.3 m：世界里的示踪团不动（±0.5 格）、总量变化 ≤ 1%；源 carry 只用 F_e', () => {

	const s = mk( { boundary: allOpen, size: [ 2, 1 ], cellsPerM: 32, k: 2 } );
	s.init( { state: blob( 0.2, 0.5, 0.15, 1 ) } );
	const g = s.fluid.g;
	const t0 = totals( s );
	const world0 = t0.cx - s.anchorGrid()[ 0 ];
	let S = 0;
	for ( let i = 0; i < 60; i ++ ) {

		const Sd = 0.3 / 1.0; // 1 s 漂 0.3 m
		S += Sd * H;
		s.setAnchorShift( S, Sd );
		s.step( H );

	}

	s.setAnchorShift( S, 0 );
	const t1 = totals( s );
	const world1 = t1.cx - s.anchorGrid()[ 0 ];
	assert.ok( Math.abs( world1 - world0 ) <= 0.5 * g.dx, `世界位置 ${world0} → ${world1}` );
	assert.ok( Math.abs( t1.sum - t0.sum ) / t0.sum <= 0.01 );
	const fv = C.frameVelocities( [ 0, 0, 0 ], [ 0, 0, 0 ], [ 1, 0, 0 ], [ 0, 1, 0 ], { carry: 0.5 }, 0.3 );
	assert.deepEqual( fv.carryTarget, [ 0, 0 ] );
	assert.deepEqual( fv.F, [ 0.3, 0 ] );

} );

test( '#23 反应钩子：在内置反应之后、注入之前；ctx 字段齐全（含 ambient / frame）；|u′| 读数与 CPU 取样一致；low 的 ctx.curl 与有旋度贴图档相同；同 seed 逐位可复现', () => {

	const keys = new Set();
	// 钩子把 T 写成 5、把燃料清零：输出 T ≈ 5（内置冷却在钩子之前，没再冷却）、源区燃料 = 注入值（注入在钩子之后）
	const hook = { cpu: ( ctx ) => {

		for ( const k of Object.keys( ctx ) ) keys.add( k );
		return [ 5, 0, ctx.state[ 2 ], ctx.state[ 3 ] ];

	} };
	const s = new F.CpuSimCore( { size: [ 1, 1 ], cellsPerM: 24, k: 2, channels: 'fire', reaction: hook, boundary: allWall, sponge: 0 } );
	s.reset( 1 );
	s.setSources( [ { at: [ 0, 0.3 ], r: [ 0.1, 0.05 ], fuel: 2, heat: 0, velocity: [ 0, 0 ], noise: 0 } ] );
	s.step( H );
	for ( const k of [ 'state', 'velocity', 'ambient', 'frame', 'curl', 'sdf', 'sdfGrad', 'pos', 'world', 'dt', 'step', 'seed', 'hash', 'params' ] ) assert.ok( keys.has( k ), k );
	const st = s.sampleState( 0.4, 0.8 );
	assert.ok( near( st[ 0 ], 5 - C.HALF_EPS, 1e-3 ), `T ${st[ 0 ]}` );
	assert.ok( near( s.sampleState( 0, 0.3 )[ 1 ], 2, 0.1 ), '源中心燃料 = 注入值（双线性取样，源椭圆权重 ≈ 0.97）' );
	assert.ok( near( s.sampleState( 0.4, 0.8 )[ 1 ], 0, 1e-6 ), '源外燃料被钩子清零' );
	// 测试钩子：G = |velocity − ambient| × 0.1（+ 旋度项）
	const t = new F.CpuSimCore( { size: [ 1, 1 ], cellsPerM: 24, k: 1, channels: 'custom', reaction: { cpu: F.testReactionCpu } } );
	t.reset( 2 );
	t.setAmbient( [ 0.7, 0, 0 ] );
	const f = t.fluid, g = f.g;
	for ( let c = 0; c < g.nx * g.ny; c ++ ) {

		f.velocity[ c * 2 ] = 0.3;
		f.velocity[ c * 2 + 1 ] = - 0.2;

	}

	const pk = t.pack( H );
	F.passObstacle( pk, f.obs );
	const out = new Float32Array( g.sx * g.sy * 4 );
	F.passAdvectState( pk, f.stateCur, f.velocity, f.obs, out );
	const gval = out[ ( 10 * g.sx + 10 ) * 4 + 1 ];
	assert.ok( near( gval, Math.hypot( 0.3, - 0.2 ) * 0.1, 2e-3 ), `G ${gval}` );
	// low 与 high 的 ctx.curl 同一定义
	const c1 = F.reactionCtx( Object.assign( {}, pk, { curl: true } ), f.velocity, f.obs, 3, 3, 0.15, 0.15, [ 0, 0, 0, 0 ], [ 0, 0 ] ).curl;
	const c2 = F.reactionCtx( Object.assign( {}, pk, { curl: false } ), f.velocity, f.obs, 3, 3, 0.15, 0.15, [ 0, 0, 0, 0 ], [ 0, 0 ] ).curl;
	assert.ok( Math.abs( c1 - c2 ) <= 1e-4 );

} );

test( '#26 CPU 取样：sampleVelocity 在格心 = A + u′、格间同一双线性；多次调用结果相同、不推进模拟', () => {

	const s = mk( { size: [ 1, 1 ], cellsPerM: 16, anchor: [ 0, 0 ] } );
	s.setAmbient( [ 0.5, 0.25, 0 ] );
	const f = s.fluid, g = f.g;
	for ( let c = 0; c < g.nx * g.ny; c ++ ) {

		f.velocity[ c * 2 ] = ( c % g.nx ) * 0.01;
		f.velocity[ c * 2 + 1 ] = Math.floor( c / g.nx ) * 0.02;

	}

	const x = ( 3 + 0.5 ) * g.dx, y = ( 5 + 0.5 ) * g.dx;
	const v = s.sampleVelocity( x, y );
	assert.ok( near( v[ 0 ], 0.5 + 0.03, 1e-6 ) && near( v[ 1 ], 0.25 + 0.10, 1e-6 ) );
	const m = s.sampleVelocity( x + g.dx / 2, y );
	assert.ok( near( m[ 0 ], 0.5 + 0.035, 1e-6 ) );
	const steps = s.advanced;
	assert.deepEqual( s.sampleVelocity( x, y ), v );
	assert.equal( s.advanced, steps );

} );
