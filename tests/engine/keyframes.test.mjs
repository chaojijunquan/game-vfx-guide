// envelope.js 关键帧曲线（P2C-ENG-1 E5，G6 §8.3 第 2 条）：[[t, v], …] + 插值方式，标量与颜色都能用，越界钳到端点。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INTERP, keyframes, sampleKeys, colorKeys, EASE } from '../../code/threejs/envelope.js';

const near = ( a, b, eps = 1e-9 ) => assert.ok( Math.abs( a - b ) <= eps, `${a} ≉ ${b}` );

test( 'INTERP：五种插值方式都在，名字固定', () => {

	for ( const k of [ 'linear', 'step', 'smooth', 'outBack', 'bell' ] ) assert.equal( typeof INTERP[ k ], 'function', k );

} );

test( '线性：端点与中点；越界钳到端点', () => {

	const k = [ [ 0, 0 ], [ 0.5, 10 ], [ 1, 4 ] ];
	near( sampleKeys( k, 0 ), 0 );
	near( sampleKeys( k, 0.25 ), 5 );
	near( sampleKeys( k, 0.5 ), 10 );
	near( sampleKeys( k, 0.75 ), 7 );
	near( sampleKeys( k, 1 ), 4 );
	near( sampleKeys( k, - 3 ), 0 );
	near( sampleKeys( k, 9 ), 4 );

} );

test( '分段常数：段内保持前一个关键帧的值，到下一个关键帧才跳', () => {

	const k = [ [ 0, 1 ], [ 0.2, 0 ], [ 0.4, 1 ] ];
	near( sampleKeys( k, 0.1, { interp: 'step' } ), 1 );
	near( sampleKeys( k, 0.1999, { interp: 'step' } ), 1 );
	near( sampleKeys( k, 0.2, { interp: 'step' } ), 0 );
	near( sampleKeys( k, 0.3, { interp: 'step' } ), 0 );
	near( sampleKeys( k, 0.5, { interp: 'step' } ), 1 );

} );

test( '平滑：smoothstep 形，中点等于线性中点，四分之一处比线性慢', () => {

	const k = [ [ 0, 0 ], [ 1, 1 ] ];
	near( sampleKeys( k, 0.5, { interp: 'smooth' } ), 0.5 );
	assert.ok( sampleKeys( k, 0.25, { interp: 'smooth' } ) < 0.25 );

} );

test( '过冲 outBack：段内越过目标值再回落，段末正好等于目标值', () => {

	const k = [ [ 0, 0 ], [ 1, 1 ] ];
	let peak = 0;
	for ( let i = 1; i < 100; i ++ ) peak = Math.max( peak, sampleKeys( k, i / 100, { interp: 'outBack' } ) );
	assert.ok( peak > 1.05, '应该有过冲：' + peak );
	near( sampleKeys( k, 1, { interp: 'outBack' } ), 1 );
	near( sampleKeys( k, 0, { interp: 'outBack' } ), 0 );

} );

test( '钟形 bell：段内从 v0 升到 v1（段中点）再回到 v0；越界取所在端段的端值', () => {

	const k = [ [ 0, 0 ], [ 1, 2 ] ];
	near( sampleKeys( k, 0, { interp: 'bell' } ), 0 );
	near( sampleKeys( k, 0.5, { interp: 'bell' } ), 2 );
	near( sampleKeys( k, 1, { interp: 'bell' } ), 0 );
	near( sampleKeys( k, 0.25, { interp: 'bell' } ), sampleKeys( k, 0.75, { interp: 'bell' } ) );
	near( sampleKeys( k, 5, { interp: 'bell' } ), 0 );

} );

test( '逐段覆写：关键帧第 3 项给出这一段的插值方式', () => {

	const k = [ [ 0, 0, 'step' ], [ 0.5, 1 ], [ 1, 0 ] ];
	near( sampleKeys( k, 0.25 ), 0 ); // 第一段分段常数
	near( sampleKeys( k, 0.75 ), 0.5 ); // 第二段用默认线性

} );

test( '数组值逐分量插值；颜色关键帧（sRGB 十六进制）在线性空间插值', () => {

	const v = sampleKeys( [ [ 0, [ 0, 2, 4 ] ], [ 1, [ 2, 2, 0 ] ] ], 0.5 );
	assert.deepEqual( v, [ 1, 2, 2 ] );
	const c = colorKeys( [ [ 0, 0xffffff ], [ 1, 0x000000 ] ] );
	const mid = c.at( 0.5 );
	for ( const x of mid ) near( x, 0.5, 1e-6 );
	assert.deepEqual( c.at( - 1 ), [ 1, 1, 1 ] );
	const out = [ 0, 0, 0 ];
	assert.equal( c.at( 2, out ), out );
	assert.deepEqual( out, [ 0, 0, 0 ] );

} );

test( 'keyframes()：编译一次反复取值；单关键帧恒为该值；t 不递增时报错', () => {

	const c = keyframes( [ [ 0, 0 ], [ 0.3, 1 ], [ 1, 0.25 ] ], { interp: 'smooth' } );
	near( c.at( 0.3 ), 1 );
	near( c.at( 1 ), 0.25 );
	assert.equal( c.start, 0 );
	assert.equal( c.end, 1 );
	near( keyframes( [ [ 0.4, 7 ] ] ).at( 100 ), 7 );
	assert.throws( () => keyframes( [ [ 0.5, 1 ], [ 0.2, 2 ] ] ), /递增/ );
	assert.throws( () => keyframes( [] ), /至少/ );
	assert.throws( () => keyframes( [ [ 0, 1 ], [ 1, 2 ] ], { interp: 'nope' } ), /插值/ );

} );

test( '缓动函数可以直接当插值方式传入（函数 x → y）', () => {

	near( sampleKeys( [ [ 0, 0 ], [ 1, 10 ] ], 0.5, { interp: EASE.inQuad } ), 2.5 );

} );
