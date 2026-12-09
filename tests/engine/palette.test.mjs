// palette.js（P2C-ENG-1 E10，G6 §8.3 第 17 条）：七个色槽，hi / deep / dim 按 G6 §3.1 的公式在 sRGB 十六进制上逐通道算。
// 期望值照抄 G6 §3.1 的取值表（公式对出来的结果，银行家舍入）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ELEMENT_BASE, PALETTE, deriveSlots, mixHex, scaleHex, rampEnd, hex } from '../../code/threejs/palette.js';

const G6 = {
	fire: [ '#fff4d6', '#ffc38b', '#ff7a1a', '#d94d12', '#b3200a', '#2d0802', '#241a16' ],
	ice: [ '#f2fbff', '#b6e7ff', '#5cc8ff', '#3b8ce8', '#1a4fd1', '#061434', null ],
	thunder: [ '#f6f4ff', '#cdc4ff', '#8f7bff', '#6453ec', '#3a2bd8', '#0e0b36', null ],
	wind: [ '#f4fff8', '#c4ffe3', '#7dffc4', '#48d09f', '#14a07a', '#05281e', null ],
	earth: [ '#fff0d0', '#f0ce9c', '#d99a4e', '#a26c32', '#6b3d17', '#1b0f06', '#3a2d22' ],
	water: [ '#eafcff', '#a6e1ff', '#3fb8ff', '#2584d0', '#0b4fa0', '#031428', null ],
	light: [ '#ffffff', '#fff3ca', '#ffe17a', '#e8b64c', '#d18a1f', '#342208', null ],
	dark: [ '#f0d8ff', '#ce9aff', '#9b3dff', '#6222a8', '#2a0850', '#0a0214', '#0d0612' ],
	poison: [ '#d6f25a', '#add73d', '#6fae12', '#545c2e', '#3a0b4a', '#0e0312', '#11160a' ],
	arcane: [ '#fff0ff', '#ffb5f3', '#ff5ce1', '#ad3edc', '#5b1fd6', '#170836', null ],
	physical: [ '#f2f6ff', '#d5ddeb', '#a9b8cc', '#7a8699', '#4a5566', '#12151a', '#2c2c30' ]
};
const SLOTS = [ 'core', 'hi', 'main', 'deep', 'accent', 'dim', 'smoke' ];

test( '十一个元素的七个槽都与 G6 §3.1 取值表逐个相等', () => {

	assert.deepEqual( Object.keys( PALETTE ).sort(), Object.keys( G6 ).sort() );
	for ( const [ el, row ] of Object.entries( G6 ) ) {

		SLOTS.forEach( ( slot, i ) => {

			const want = row[ i ];
			const got = PALETTE[ el ][ slot ];
			assert.equal( got === null ? null : hex( got ), want, `${el}.${slot}` );

		} );

	}

} );

test( '公式：hi = mix(core, main, 0.4)；deep = mix(main, accent, 0.5)；dim = accent × 0.25（逐通道、银行家舍入）', () => {

	assert.equal( hex( mixHex( 0xfff4d6, 0xff7a1a, 0.4 ) ), '#ffc38b' );
	assert.equal( hex( scaleHex( 0xb3200a, 0.25 ) ), '#2d0802' ); // 2.5 → 2（舍入到偶数）
	const d = deriveSlots( ELEMENT_BASE.ice );
	assert.equal( hex( d.dim ), '#061434' ); // 6.5 → 6
	assert.equal( hex( d.deep ), '#3b8ce8' );

} );

test( 'light 的色带末档用 accent × 0.8（#a76e19）；其余元素末档就是 accent', () => {

	assert.equal( hex( rampEnd( 'light' ) ), '#a76e19' );
	assert.equal( hex( rampEnd( 'fire' ) ), '#b3200a' );

} );

test( 'PALETTE 冻结，不能被配方改掉', () => {

	assert.ok( Object.isFrozen( PALETTE ) );
	assert.ok( Object.isFrozen( PALETTE.fire ) );

} );

test( 'holdHueValue（E4）：c / (max(c) · 0.22 + 1)，三通道同除一个数 —— 色相比例不变、越亮压得越多', async () => {

	const { holdHueValue, HOLD_HUE_K } = await import( '../../code/threejs/palette.js' );
	assert.equal( HOLD_HUE_K, 0.22 );
	const c = holdHueValue( [ 10, 5, 1 ] );
	const k = 10 * 0.22 + 1;
	for ( let i = 0; i < 3; i ++ ) assert.ok( Math.abs( c[ i ] - [ 10, 5, 1 ][ i ] / k ) < 1e-12 );
	assert.ok( Math.abs( c[ 1 ] / c[ 0 ] - 0.5 ) < 1e-12 );
	const low = holdHueValue( [ 0.2, 0.1, 0.05 ] );
	assert.ok( low[ 0 ] > 0.19 ); // 暗色几乎不动
	assert.deepEqual( holdHueValue( [ 0, 0, 0 ] ), [ 0, 0, 0 ] );

} );
