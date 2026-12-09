// director-core.js 新增的纯逻辑（P2C-ENG-1）：
//   E2 按移动距离发射的补发计划 · E6 不等距爆点表、子特效解析与缺失校验 · E9 场景压暗守卫
//   E11 沿路径依次出生 · E12 光池代号、kernel.active() 不分配
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	PoolKernel, distanceSpawnCount, distanceSpawnPoints, BurstTable, resolveChild, missingChildren,
	DimGuard, DIM_MAX, DIM_MIN_RAMP_S, sweepDue, polylineAt, LightSlots
} from '../../code/threejs/director-core.js';

const near = ( a, b, eps = 1e-9 ) => assert.ok( Math.abs( a - b ) <= eps, `${a} ≉ ${b}` );

// ---------------------------------------------------------------- E2

test( 'E2 distanceSpawnCount：ceil(d / spacing)；静止或 spacing 非正时 0', () => {

	assert.equal( distanceSpawnCount( 0.5, 0.15 ), 4 );
	assert.equal( distanceSpawnCount( 0.45, 0.15 ), 3 ); // 正好整除不多补
	assert.equal( distanceSpawnCount( 0, 0.15 ), 0 );
	assert.equal( distanceSpawnCount( 1e-9, 0.15 ), 0 );
	assert.equal( distanceSpawnCount( 0.5, 0 ), 0 );
	assert.equal( distanceSpawnCount( 0.5, - 1 ), 0 );

} );

test( 'E2 distanceSpawnPoints：出生点在上一步与这一步之间插值，出生时刻按比例回拨（越早出生越老）', () => {

	const out = distanceSpawnPoints( [ 0, 0, 0 ], [ 0.5, 0, 0 ], 0.15, 1 / 60 );
	assert.equal( out.length, 4 );
	near( out[ 3 ].p[ 0 ], 0.5 );
	near( out[ 3 ].age, 0 );
	near( out[ 0 ].p[ 0 ], 0.125 );
	near( out[ 0 ].age, ( 1 - 0.25 ) / 60 );
	for ( let i = 1; i < out.length; i ++ ) assert.ok( out[ i ].age < out[ i - 1 ].age );

} );

test( 'E2 判据：30 m/s 飞 1 s、spacing 0.15 m，相邻出生点间距最大值 <= spacing × 1.05；静止不发射', () => {

	const h = 1 / 60, spacing = 0.15;
	const pts = [];
	let prev = [ 0, 1, 0 ];
	for ( let s = 1; s <= 60; s ++ ) {

		const cur = [ 30 * s * h, 1, 0 ];
		for ( const q of distanceSpawnPoints( prev, cur, spacing, h ) ) pts.push( q.p[ 0 ] );
		prev = cur;

	}

	pts.sort( ( a, b ) => a - b );
	let maxGap = 0;
	for ( let i = 1; i < pts.length; i ++ ) maxGap = Math.max( maxGap, pts[ i ] - pts[ i - 1 ] );
	assert.ok( maxGap <= spacing * 1.05, 'maxGap ' + maxGap );
	assert.ok( pts.length >= 30 / spacing, '点数 ' + pts.length );
	assert.equal( distanceSpawnPoints( [ 1, 1, 1 ], [ 1, 1, 1 ], spacing, h ).length, 0 );

} );

// ---------------------------------------------------------------- E6

test( 'E6 BurstTable：不等距爆点 [[t, count], …]，按经过时间逐个放出，顿帧（dt = 0）不放', () => {

	const b = new BurstTable( [ [ 0, 10 ], [ 0.05, 4 ], [ 0.13, 6 ] ] );
	b.start();
	assert.equal( b.advance( 1 / 60 ), 10 ); // t = 0 那一发在第一步放出
	assert.equal( b.advance( 0 ), 0 );
	assert.equal( b.advance( 1 / 60 ), 0 ); // 0.033
	assert.equal( b.advance( 1 / 60 ), 4 ); // 0.05
	assert.equal( b.done, false );
	assert.equal( b.advance( 0.2 ), 6 );
	assert.equal( b.done, true );
	assert.equal( b.advance( 1 ), 0 );
	b.start();
	assert.equal( b.advance( 1 ), 20 ); // 一大步里多个爆点合并
	assert.throws( () => new BurstTable( [ [ 0.2, 1 ], [ 0.1, 1 ] ] ), /递增/ );
	assert.throws( () => new BurstTable( [ [ 0, - 1 ] ] ), /count/ );

} );

test( 'E6 resolveChild：spawn 参数 children 覆盖 > 旧写法同名参数 > 定义里的 children；null 表示不派生', () => {

	const def = { scorch: 'scorch', embers: 'embers' };
	assert.equal( resolveChild( def, {}, 'scorch' ), 'scorch' );
	assert.equal( resolveChild( def, { children: { scorch: 'scorch2' } }, 'scorch' ), 'scorch2' );
	assert.equal( resolveChild( def, { children: { scorch: null } }, 'scorch' ), null );
	assert.equal( resolveChild( def, { scorch: null }, 'scorch' ), null ); // 旧写法
	assert.equal( resolveChild( def, { scorch: 'x' }, 'scorch' ), 'x' );
	assert.equal( resolveChild( def, {}, 'impact' ), null );
	assert.equal( resolveChild( undefined, {}, 'impact' ), null );

} );

test( 'E6 missingChildren：列出没注册的子预设（定义与 spawn 覆盖都查），null 不算缺', () => {

	const has = ( id ) => id === 'scorch';
	assert.deepEqual( missingChildren( { scorch: 'scorch', embers: 'embers' }, has ), [ { name: 'embers', id: 'embers' } ] );
	assert.deepEqual( missingChildren( { scorch: 'scorch', embers: null }, has ), [] );
	assert.deepEqual( missingChildren( { scorch: 'scorch' }, has, { children: { scorch: 'nope' } } ), [ { name: 'scorch', id: 'nope' } ] );
	assert.deepEqual( missingChildren( null, has ), [] );

} );

// ---------------------------------------------------------------- E9

test( 'E9 DimGuard：上限 0.35；渐入渐出至少 DIM_MIN_RAMP_S，100 ms 内的变化 < 0.10（不会被算成闪光）', () => {

	assert.equal( DIM_MAX, 0.35 );
	assert.ok( DIM_MIN_RAMP_S >= 0.35 );
	const g = new DimGuard();
	const granted = g.request( 1, 0.6, { attack: 0.05, hold: 1, release: 0.05 } );
	near( granted, 0.35 );
	near( g.value( 1 ), 0 );
	const half = 1 + DIM_MIN_RAMP_S / 2;
	near( g.value( half ), 0.175, 1e-9 );
	near( g.value( 1 + DIM_MIN_RAMP_S + 0.5 ), 0.35 );
	let maxStep = 0;
	for ( let t = 0.9; t < 4; t += 0.01 ) maxStep = Math.max( maxStep, Math.abs( g.value( t + 0.1 ) - g.value( t ) ) );
	assert.ok( maxStep < 0.1, 'maxStep ' + maxStep );
	near( g.value( 10 ), 0 );
	assert.equal( g.request( 2, 0 ), 0 );

} );

test( 'E9 DimGuard：多个请求取最大值；reset 清空', () => {

	const g = new DimGuard();
	g.request( 0, 0.2, { attack: 0.4, hold: 5, release: 0.4 } );
	g.request( 0, 0.3, { attack: 0.4, hold: 1, release: 0.4 } );
	near( g.value( 1 ), 0.3 );
	near( g.value( 3 ), 0.2 );
	g.reset();
	near( g.value( 3 ), 0 );

} );

// ---------------------------------------------------------------- E11

test( 'E11 sweepDue：count 颗在 duration 内沿路径依次出生，每步给出这一步该出生的序号区间', () => {

	// 第 i 颗在 i / 10 秒出生；时间段左闭右开
	assert.deepEqual( sweepDue( 10, 1, 0, 0.1 ), [ 0, 1 ] ); // [0, 0.1) → 第 0 颗
	assert.deepEqual( sweepDue( 10, 1, 0.1, 0.35 ), [ 1, 4 ] ); // 0.1、0.2、0.3
	assert.deepEqual( sweepDue( 10, 1, 0.85, 2 ), [ 9, 10 ] );
	assert.deepEqual( sweepDue( 10, 1, 2, 3 ), [ 10, 10 ] );
	assert.deepEqual( sweepDue( 4, 0, 0, 0.01 ), [ 0, 4 ] ); // duration 0 = 一次全出

} );

test( 'E11 polylineAt：按弧长取折线上的点（u 0..1，越界钳住）', () => {

	const pts = [ [ 0, 0, 0 ], [ 1, 0, 0 ], [ 1, 3, 0 ] ];
	assert.deepEqual( polylineAt( pts, 0 ), [ 0, 0, 0 ] );
	assert.deepEqual( polylineAt( pts, 0.25 ), [ 1, 0, 0 ] );
	assert.deepEqual( polylineAt( pts, 0.5 ), [ 1, 1, 0 ] );
	assert.deepEqual( polylineAt( pts, 2 ), [ 1, 3, 0 ] );

} );

// ---------------------------------------------------------------- E12

test( 'E12 kernel.active()：直接返回在场数组，不每步新建生成器', () => {

	const k = new PoolKernel();
	k.define( { id: 'a' } );
	k.acquire( 'a' );
	const a = k.active();
	assert.ok( Array.isArray( a ) );
	assert.equal( a, k.active() );
	assert.equal( a.length, 1 );

} );

test( 'E12 LightSlots：被抢走的灯位，原主释放时代号不符，不关新主的灯', () => {

	const s = new LightSlots( 1 );
	const a = s.acquire( 0 );
	s.tick( 0.5 );
	const b = s.acquire( 0.5 ); // 只有 1 盏：抢走 a 的
	assert.equal( a.index, b.index );
	assert.equal( s.release( a ), false ); // 原主释放：代号不符，不动
	assert.equal( s.slots[ b.index ].busy, true );
	assert.equal( s.owns( a ), false );
	assert.equal( s.owns( b ), true );
	assert.equal( s.release( b ), true );
	assert.equal( s.slots[ b.index ].busy, false );

} );

test( 'E12 LightSlots：先用空闲灯位；全忙时抢最老的', () => {

	const s = new LightSlots( 2 );
	const a = s.acquire();
	s.tick( 1 );
	const b = s.acquire();
	assert.notEqual( a.index, b.index );
	s.tick( 0.1 );
	const c = s.acquire();
	assert.equal( c.index, a.index ); // a 更老
	s.resetAll();
	assert.equal( s.slots.every( ( x ) => ! x.busy ), true );

} );
