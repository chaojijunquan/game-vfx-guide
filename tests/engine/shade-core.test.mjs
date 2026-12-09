// shade-core.js（P2C-ENG-1 E1）：粒子自定义着色的纯逻辑 —— 规格校验与缓存键、寿命 / 种子打包进 uvTile、
// 每粒子种子与寿命比例的 quarks 行为、烟按远近排序、渲染顺序约定。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	SHADE_SEED_SLOTS, SHADE_AGE_MAX, SHADE_SHAPES, encodeAgeSeed, decodeAgeSeed, normalizeShade, ShadeBehavior,
	sortBackToFront, RENDER_ORDER
} from '../../code/threejs/shade-core.js';

const near = ( a, b, eps = 1e-6 ) => assert.ok( Math.abs( a - b ) <= eps, `${a} ≉ ${b}` );

test( 'encodeAgeSeed / decodeAgeSeed：整数部分是种子档、小数部分是寿命比例，float32 往返误差 < 1e-3', () => {

	assert.equal( SHADE_SEED_SLOTS, 1024 );
	for ( const [ seed, age ] of [ [ 0, 0 ], [ 0.5, 0.25 ], [ 0.999, 0.999 ], [ 0.123, 0.5 ] ] ) {

		const v = Math.fround( encodeAgeSeed( seed, age ) );
		const d = decodeAgeSeed( v );
		near( d.seed, Math.floor( seed * SHADE_SEED_SLOTS ) / SHADE_SEED_SLOTS, 1e-9 );
		near( d.age, Math.min( age, SHADE_AGE_MAX ), 1e-3 );

	}

	// 寿命夹到 [0, 0.999]：到 1 也不进位到下一个种子档
	assert.equal( Math.floor( encodeAgeSeed( 0.5, 1.7 ) ), 512 );
	assert.equal( Math.floor( encodeAgeSeed( 0.5, - 1 ) ), 512 );

} );

test( 'normalizeShade：声明式字段校验、默认值，缓存键只随规格变（同规格同键、换回调换键）', () => {

	const a = normalizeShade( { ramp: [ [ 0, 0xffffff ], [ 1, 0xff0000 ] ], shape: 'ring', hdr: 2 } );
	const b = normalizeShade( { ramp: [ [ 0, 0xffffff ], [ 1, 0xff0000 ] ], shape: 'ring', hdr: 2 } );
	assert.equal( a.key, b.key );
	assert.notEqual( a.key, normalizeShade( { shape: 'star' } ).key );
	assert.equal( a.erode, null );
	const e = normalizeShade( { erode: { edge: 0.1, edgeColor: 0xffaa00 } } );
	assert.deepEqual( { from: e.erode.from, to: e.erode.to, edge: e.erode.edge, edgeHdr: e.erode.edgeHdr }, { from: 0, to: 1, edge: 0.1, edgeHdr: 2 } );
	const f1 = () => null, f2 = () => null;
	assert.equal( normalizeShade( { node: f1 } ).key, normalizeShade( { node: f1 } ).key );
	assert.notEqual( normalizeShade( { node: f1 } ).key, normalizeShade( { node: f2 } ).key );
	assert.deepEqual( SHADE_SHAPES, [ 'softDot', 'star', 'ring', 'spark' ] );
	// hdr 可以是关键帧（随寿命）
	assert.deepEqual( normalizeShade( { hdr: [ [ 0, 4 ], [ 0.2, 1 ] ] } ).hdr, [ [ 0, 4 ], [ 0.2, 1 ] ] );
	// 序列帧：tiles 给列 × 行，默认按寿命播完、不随机起始帧
	assert.deepEqual( normalizeShade( { tiles: { cols: 4, rows: 2 } } ).tiles, { cols: 4, rows: 2, frames: 8, random: false, loops: 1 } );

} );

test( 'normalizeShade：写错立即报中文错（未知字段、色标不递增、形状拼错、回调不是函数）', () => {

	assert.throws( () => normalizeShade( { rmap: [] } ), /未知字段/ );
	assert.throws( () => normalizeShade( { ramp: [ [ 0.5, 0xffffff ], [ 0.2, 0 ] ] } ), /递增/ );
	assert.throws( () => normalizeShade( { ramp: [ [ 0, 0xffffff ] ] } ), /至少/ );
	assert.throws( () => normalizeShade( { shape: 'circle' } ), /shape/ );
	assert.throws( () => normalizeShade( { node: 3 } ), /函数/ );
	assert.throws( () => normalizeShade( { erode: { from: 0.8, to: 0.2 } } ), /from/ );
	assert.throws( () => normalizeShade( null ), /对象/ );

} );

test( 'ShadeBehavior：出生时用 Math.random 取种子档（实例随机流里调用 = 可重放），每步写 uvTile = 种子档 + 寿命比例', () => {

	const beh = new ShadeBehavior();
	const saved = Math.random;
	let k = 0;
	Math.random = () => [ 0.25, 0.75 ][ k ++ ];
	try {

		const p1 = { age: 0, life: 2, uvTile: 0 }, p2 = { age: 0, life: 1, uvTile: 0 };
		beh.initialize( p1 );
		beh.initialize( p2 );
		assert.equal( Math.floor( p1.uvTile ), 256 );
		assert.equal( Math.floor( p2.uvTile ), 768 );
		p1.age = 0.5;
		beh.update( p1, 1 / 60 );
		near( p1.uvTile - 256, ( 0.5 + 1 / 60 ) / 2, 1e-9 );
		p2.age = 5;
		beh.update( p2, 1 / 60 );
		near( p2.uvTile - 768, SHADE_AGE_MAX, 1e-9 );
		assert.equal( k, 2, '只在出生时取随机数' );

	} finally {

		Math.random = saved;

	}

	assert.equal( beh.clone().type, 'VfxShade' );

} );

test( 'sortBackToFront：只排前 particleNum 个，按到相机距离从远到近（烟用预乘混合时要从远画到近）', () => {

	const P = ( z, tag ) => ( { position: { x: 0, y: 0, z }, tag } );
	const list = [ P( - 1, 'a' ), P( - 5, 'b' ), P( - 3, 'c' ), P( - 100, 'dead' ) ];
	sortBackToFront( list, 3, { x: 0, y: 0, z: 0 } );
	assert.deepEqual( list.map( ( p ) => p.tag ), [ 'b', 'c', 'a', 'dead' ] );

} );

test( 'RENDER_ORDER：地面 < 烟 < 主体 < 核心 < 火花 < 闪光（数值越大越后画）', () => {

	const o = RENDER_ORDER;
	assert.ok( o.ground < o.smoke && o.smoke < o.body && o.body < o.core && o.core < o.sparks && o.sparks < o.flash );
	assert.ok( Object.isFrozen( o ) );

} );
