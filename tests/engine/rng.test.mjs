// rng.js 的纯逻辑测试：mulberry32、FNV-1a 三级种子派生、withVfxRng 的替换与恢复。
// 运行：node --test "tests/engine/*.test.mjs"（Node 24 不接受目录参数，用 Node 自己展开的 glob）
import test from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32, fnv1a, hashSeed, deriveSeed, VfxRng, withVfxRng, withNativeRandom } from '../../code/threejs/rng.js';

const take = ( fn, n ) => Array.from( { length: n }, () => fn() );

function pearson( a, b ) {

	const n = a.length;
	const ma = a.reduce( ( s, v ) => s + v, 0 ) / n, mb = b.reduce( ( s, v ) => s + v, 0 ) / n;
	let num = 0, da = 0, db = 0;
	for ( let i = 0; i < n; i ++ ) {

		num += ( a[ i ] - ma ) * ( b[ i ] - mb );
		da += ( a[ i ] - ma ) ** 2;
		db += ( b[ i ] - mb ) ** 2;

	}

	return num / Math.sqrt( da * db );

}

test( 'mulberry32：同种子同序列，取值在 [0, 1)', () => {

	const a = take( mulberry32( 7 ), 1000 ), b = take( mulberry32( 7 ), 1000 );
	assert.deepEqual( a, b );
	assert.ok( a.every( ( v ) => v >= 0 && v < 1 ) );
	assert.notDeepEqual( take( mulberry32( 8 ), 16 ), a.slice( 0, 16 ) );

} );

test( 'mulberry32：与冒烟页 smoke-common.js 的实现逐值一致（种子 7 前 4 个值）', () => {

	// 冒烟页 S2 用同一实现得到两种后端逐位相同的 CPU 状态；这里锁住数值，防止改坏
	const ref = ( seed ) => {

		let a = seed >>> 0;
		return () => {

			a = ( a + 0x6D2B79F5 ) >>> 0;
			let t = a;
			t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
			t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
			return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

		};

	};
	assert.deepEqual( take( mulberry32( 7 ), 4 ), take( ref( 7 ), 4 ) );

} );

test( 'fnv1a：标准 32 位 FNV-1a 测试向量', () => {

	assert.equal( fnv1a( '' ), 0x811c9dc5 );
	assert.equal( fnv1a( 'a' ), 0xe40c292c );
	assert.equal( fnv1a( 'foobar' ), 0xbf9cf968 );

} );

test( 'hashSeed / deriveSeed：确定、无符号 32 位，只取决于「谁、第几个」', () => {

	const s1 = deriveSeed( 7, 'fireball', 3 );
	const s2 = deriveSeed( 7, 'fireball', 3 );
	assert.equal( s1, s2 );
	assert.ok( Number.isInteger( s1 ) && s1 >= 0 && s1 <= 0xffffffff );
	// 调用顺序不影响结果
	deriveSeed( 7, 'impact', 0 );
	deriveSeed( 7, 'fireball', 9 );
	assert.equal( deriveSeed( 7, 'fireball', 3 ), s1 );
	// 三级都参与派生
	assert.notEqual( deriveSeed( 8, 'fireball', 3 ), s1 );
	assert.notEqual( deriveSeed( 7, 'impact', 3 ), s1 );
	assert.notEqual( deriveSeed( 7, 'fireball', 4 ), s1 );
	assert.equal( hashSeed( 7, 'fireball', 3 ), hashSeed( 7, 'fireball', 3 ) );
	assert.notEqual( hashSeed( 7, 'ab', 'c' ), hashSeed( 7, 'a', 'bc' ) );

} );

test( '派生流之间不相关：相邻出生序号、不同发射器的序列相关系数 |r| < 0.1', () => {

	const n = 2000;
	const base = take( mulberry32( deriveSeed( 7, 'fire', 0 ) ), n );
	const next = take( mulberry32( deriveSeed( 7, 'fire', 1 ) ), n );
	const other = take( mulberry32( deriveSeed( 7, 'smoke', 0 ) ), n );
	const sys = take( mulberry32( deriveSeed( 8, 'fire', 0 ) ), n );
	for ( const s of [ next, other, sys ] ) assert.ok( Math.abs( pearson( base, s ) ) < 0.1, 'r=' + pearson( base, s ) );

} );

test( 'VfxRng：reset 后重放、range / int / u32 落在区间内、fork 不扰动父流', () => {

	const r = new VfxRng( 42 );
	const a = take( () => r.next(), 50 );
	r.reset( 42 );
	assert.deepEqual( take( () => r.next(), 50 ), a );
	r.reset( 42 );
	for ( let i = 0; i < 200; i ++ ) {

		const v = r.range( - 2, 3 );
		assert.ok( v >= - 2 && v < 3 );
		const k = r.int( 5 );
		assert.ok( Number.isInteger( k ) && k >= 0 && k < 5 );
		const u = r.u32();
		assert.ok( Number.isInteger( u ) && u >= 0 && u <= 0xffffffff );

	}

	const p = new VfxRng( 9 ), q = new VfxRng( 9 );
	const child = p.fork( 'spark', 2 );
	assert.equal( child.seed, hashSeed( 9, 'spark', 2 ) );
	assert.equal( p.next(), q.next() );

} );

test( 'withVfxRng：回调期间 Math.random 走 rng_vfx，结束后恢复原函数，返回值透传', () => {

	const original = Math.random;
	const r = new VfxRng( 5 ), ref = new VfxRng( 5 );
	const got = withVfxRng( r, () => [ Math.random(), Math.random(), Math.random() ] );
	assert.deepEqual( got, [ ref.next(), ref.next(), ref.next() ] );
	assert.equal( Math.random, original );
	// 也接受裸函数
	const f = mulberry32( 11 ), g = mulberry32( 11 );
	assert.equal( withVfxRng( f, () => Math.random() ), g() );
	assert.equal( Math.random, original );

} );

test( 'withVfxRng：回调抛异常也一定恢复 Math.random，异常照常抛出', () => {

	const original = Math.random;
	assert.throws( () => withVfxRng( new VfxRng( 1 ), () => {

		Math.random();
		throw new Error( 'boom' );

	} ), /boom/ );
	assert.equal( Math.random, original );

} );

test( 'withVfxRng：嵌套时内层结束恢复到外层的 rng，外层结束恢复原函数', () => {

	const original = Math.random;
	const outer = new VfxRng( 1 ), inner = new VfxRng( 2 );
	const refOuter = new VfxRng( 1 ), refInner = new VfxRng( 2 );
	withVfxRng( outer, () => {

		assert.equal( Math.random(), refOuter.next() );
		withVfxRng( inner, () => assert.equal( Math.random(), refInner.next() ) );
		assert.equal( Math.random(), refOuter.next() );

	} );
	assert.equal( Math.random, original );

} );

test( 'withNativeRandom：在 withVfxRng 里临时换回原生 Math.random，结束后恢复成特效流（建对象不吃随机数）', () => {

	const native = Math.random;
	const rng = new VfxRng( 42 );
	const ref = new VfxRng( 42 );
	const got = withVfxRng( rng, () => {

		const a = Math.random();
		const inside = withNativeRandom( () => {

			assert.equal( Math.random, native, '里面是原生函数' );
			for ( let i = 0; i < 5; i ++ ) Math.random(); // 模拟 generateUUID：不应推进特效流
			return 7;

		} );
		assert.equal( inside, 7 );
		const b = Math.random();
		return [ a, b ];

	} );
	assert.deepEqual( got, [ ref.next(), ref.next() ], '特效流只被取了 2 次' );
	assert.equal( Math.random, native );
	assert.throws( () => withVfxRng( rng, () => withNativeRandom( () => {

		throw new Error( 'x' );

	} ) ) );
	assert.equal( Math.random, native, '抛异常也恢复' );

} );
