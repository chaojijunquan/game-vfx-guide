// ENG-2b-FIX2：overdraw 读数改成「第 N 高像素的层数」（meters.js overdrawStats 的 layers）。
// 口径（主会话定）：参考分辨率 320×180（1280×720 主画面的 1/4 分辨率离屏目标）下 N = 64，按实际目标像素数等比缩放、取整、至少 16；
// 覆盖像素少于 N 时退回覆盖区 p95。性质：任何像素的层数只增不减时，第 N 高只增不减 —— 再盖几张大而薄的面片，读数都不会降。
// 上一版的 max(覆盖区 p95, >=2 层 p95) 留作参考读数 layersMulti（ENG-2b-FIX 的单测在 eng2b-fix.test.mjs 里改断言它）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { overdrawStats, overdrawNth, OVERDRAW_CONSTANTS } from '../../code/threejs/meters.js';

function map( w, h, fn ) {

	const a = new Uint8Array( w * h );
	for ( let y = 0; y < h; y ++ ) for ( let x = 0; x < w; x ++ ) a[ y * w + x ] = fn( x, y );
	return a;

}

test( '④ N 按离屏目标像素数等比缩放：320×180 → 64，480×270 → 144，640×360 → 256；至少 16', () => {

	assert.equal( OVERDRAW_CONSTANTS.nth_ref_pixels, 320 * 180 );
	assert.equal( OVERDRAW_CONSTANTS.nth_ref_n, 64 );
	assert.equal( OVERDRAW_CONSTANTS.nth_min, 16 );
	assert.equal( overdrawNth( 320, 180 ), 64 );
	assert.equal( overdrawNth( 480, 270 ), 144 );
	assert.equal( overdrawNth( 640, 360 ), 256 );
	assert.equal( overdrawNth( 160, 90 ), 16 );
	assert.equal( overdrawNth( 100, 100 ), 16 );
	assert.equal( overdrawNth( 1, 1 ), 16 );
	assert.equal( overdrawStats( new Uint8Array( 480 * 270 ), 480, 270 ).nth, 144 );

} );

// 200×100：x < 150 整片 1 层（大量既有 1 层像素）；x 160–179、y 40–59 一块 20×20 是 3 层，中间 6×6 是 9 层
const hotCore = ( x, y ) => x >= 167 && x < 173 && y >= 47 && y < 53;
const hotRing = ( x, y ) => x >= 160 && x < 180 && y >= 40 && y < 60;
const base = ( x, y ) => ( hotCore( x, y ) ? 9 : hotRing( x, y ) ? 3 : x < 150 ? 1 : 0 );

test( '① 已有大量 1 层像素的分布上再盖一层大面片：layers 不降（上一版的 layersMulti 会被稀释）', () => {

	const a = overdrawStats( map( 200, 100, base ), 200, 100 );
	const b = overdrawStats( map( 200, 100, ( x, y ) => base( x, y ) + ( x < 120 ? 1 : 0 ) ), 200, 100 );
	assert.equal( a.nth, 22 );
	assert.equal( a.layers, 9 );
	assert.equal( a.layersFrom, 'nth' );
	assert.ok( b.layers >= a.layers, `layers 不应下降：${ a.layers } → ${ b.layers }` );
	assert.equal( a.layersMulti, 9 );
	assert.ok( b.layersMulti < a.layersMulti, `这张底图要能把上一版口径稀释掉（${ a.layersMulti } → ${ b.layersMulti }），否则测不到这种情况` );
	assert.ok( b.p95 < a.layers );

} );

test( '② 叠两张 1 层大面片（第二张盖住热点）：layers 每一步都不降', () => {

	const a = overdrawStats( map( 200, 100, base ), 200, 100 );
	const one = ( x, y ) => base( x, y ) + ( x < 120 ? 1 : 0 );
	const b = overdrawStats( map( 200, 100, one ), 200, 100 );
	const c = overdrawStats( map( 200, 100, ( x, y ) => one( x, y ) + ( x >= 50 ? 1 : 0 ) ), 200, 100 );
	assert.ok( b.layers >= a.layers );
	assert.ok( c.layers >= b.layers );
	assert.equal( c.layers, 10 );

} );

test( '③ 覆盖像素少于 N 时退回覆盖区 p95；正好 N 个时取第 N 高', () => {

	const few = overdrawStats( map( 100, 100, ( x, y ) => ( y === 0 && x < 10 ? 5 : 0 ) ), 100, 100 ); // 10 个 < 16
	assert.equal( few.nth, 16 );
	assert.equal( few.layers, 5 );
	assert.equal( few.layers, few.p95 );
	assert.equal( few.layersFrom, 'covered' );
	const exact = overdrawStats( map( 100, 100, ( x, y ) => ( y === 0 && x < 8 ? 6 : y === 1 && x < 8 ? 2 : 0 ) ), 100, 100 ); // 16 个
	assert.equal( exact.layers, 2 );
	assert.equal( exact.layersFrom, 'nth' );
	const z = overdrawStats( new Uint8Array( 16 ), 4, 4 );
	assert.equal( z.layers, 0 );

} );

test( '性质：随机分布上随机加几层矩形面片（覆盖像素已 >= N），layers 只增不减', () => {

	let seed = 12345;
	const rnd = () => ( ( seed = ( seed * 1103515245 + 12345 ) >>> 0 ) / 4294967296 );
	const W = 120, H = 80;
	for ( let k = 0; k < 40; k ++ ) {

		const m = new Uint8Array( W * H );
		for ( let i = 0; i < m.length; i ++ ) m[ i ] = rnd() < 0.5 ? 0 : rnd() < 0.8 ? 1 : 1 + Math.floor( rnd() * 12 );
		let prev = overdrawStats( m, W, H );
		for ( let r = 0; r < 4; r ++ ) {

			const x0 = Math.floor( rnd() * W ), y0 = Math.floor( rnd() * H ), x1 = Math.min( W, x0 + 10 + Math.floor( rnd() * W ) ), y1 = Math.min( H, y0 + 10 + Math.floor( rnd() * H ) );
			for ( let y = y0; y < y1; y ++ ) for ( let x = x0; x < x1; x ++ ) m[ y * W + x ] = Math.min( 255, m[ y * W + x ] + 1 );
			const cur = overdrawStats( m, W, H );
			assert.ok( prev.covered < prev.nth || cur.layers >= prev.layers, `第 ${ k } 组第 ${ r } 张：${ prev.layers } → ${ cur.layers }` );
			prev = cur;

		}

	}

} );
