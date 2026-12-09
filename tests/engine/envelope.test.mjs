// envelope.js 单测：分层时间曲线（错峰起止、起势 / 保持 / 衰减、缓动）与色标渐变插值
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EASE, envelope, layerSpan, ramp, rampColor } from '../../code/threejs/envelope.js';

const near = ( a, b, eps = 1e-9 ) => assert.ok( Math.abs( a - b ) <= eps, `${a} ≉ ${b}` );

test( 'EASE：端点 0→0、1→1，outExpo 前段比 linear 快，inQuad 前段比 linear 慢', () => {

	for ( const [ name, f ] of Object.entries( EASE ) ) {

		near( f( 0 ), 0, 1e-3 );
		near( f( 1 ), 1, 1e-3 );
		assert.ok( Number.isFinite( f( 0.5 ) ), name );

	}

	assert.ok( EASE.outExpo( 0.2 ) > 0.2 );
	assert.ok( EASE.inQuad( 0.2 ) < 0.2 );
	near( EASE.smooth( 0.5 ), 0.5 );

} );

test( 'envelope：delay 之前为 0，起势线性升到峰值，保持，衰减回 0，之后保持 0', () => {

	const e = { delay: 0.1, attack: 0.1, hold: 0.2, release: 0.4, peak: 2 };
	near( envelope( 0.05, e ), 0 );
	near( envelope( 0.1, e ), 0 );
	near( envelope( 0.15, e ), 1 ); // 起势一半 → 峰值一半
	near( envelope( 0.2, e ), 2 );
	near( envelope( 0.35, e ), 2 ); // 保持段
	near( envelope( 0.6, e ), 1 ); // 衰减一半（linear）
	near( envelope( 0.8, e ), 0 );
	near( envelope( 5, e ), 0 );

} );

test( 'envelope：attack = 0 时 delay 那一刻直接到峰值；缓动按名字或函数生效', () => {

	near( envelope( 0, { attack: 0, hold: 0.1, release: 0.1 } ), 1 );
	const quad = envelope( 0.05, { attack: 0.1, attackEase: 'inQuad' } );
	near( quad, 0.25 );
	const custom = envelope( 0.15, { attack: 0, hold: 0.1, release: 0.1, releaseEase: ( x ) => x * x } );
	near( custom, 1 - 0.25 ); // 衰减段按 1 - ease(x)
	assert.throws( () => envelope( 0.1, { attack: 0.2, attackEase: 'nope' } ), /未知缓动/ );

} );

test( 'envelope：release = Infinity 表示一直保持峰值（常亮层）', () => {

	near( envelope( 100, { attack: 0.05, release: Infinity } ), 1 );

} );

test( 'layerSpan：给出层的起止时刻，判断活跃与否；多层错峰时 end 取最晚', () => {

	const s = layerSpan( { delay: 0.05, attack: 0.03, hold: 0.1, release: 0.3 } );
	near( s.start, 0.05 );
	near( s.end, 0.48 );
	assert.equal( s.active( 0.04 ), false );
	assert.equal( s.active( 0.2 ), true );
	assert.equal( s.active( 0.49 ), false );

} );

test( 'ramp：分段线性，端点外夹住；数组值逐分量插值；色标须按 x 递增', () => {

	const stops = [ [ 0, 0 ], [ 0.5, 10 ], [ 1, 0 ] ];
	near( ramp( stops, - 1 ), 0 );
	near( ramp( stops, 0.25 ), 5 );
	near( ramp( stops, 0.5 ), 10 );
	near( ramp( stops, 0.75 ), 5 );
	near( ramp( stops, 3 ), 0 );
	assert.deepEqual( ramp( [ [ 0, [ 0, 0, 0 ] ], [ 1, [ 1, 2, 4 ] ] ], 0.5 ), [ 0.5, 1, 2 ] );
	assert.throws( () => ramp( [ [ 0.5, 1 ], [ 0.2, 2 ] ], 0.3 ), /递增/ );

} );

test( 'rampColor：十六进制色标转线性 [r,g,b]，结果写进 out 复用', () => {

	const out = [ 0, 0, 0 ];
	const r = rampColor( [ [ 0, 0xffffff ], [ 1, 0x000000 ] ], 0.5, out );
	assert.equal( r, out );
	for ( const c of out ) near( c, 0.5, 1e-6 );
	const red = rampColor( [ [ 0, 0xff0000 ] ], 0.7, [ 0, 0, 0 ] );
	assert.deepEqual( red, [ 1, 0, 0 ] );

} );
