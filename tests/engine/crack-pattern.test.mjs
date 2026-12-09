// crack-pattern.js（P2C-ENG-1 E7）：三层地面贴花共用的程序化裂纹图案（同 seed 三层对齐）与时间曲线（G6 L13）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	crackPattern, CRACK_DEFAULTS, decalMaskRadius, glowColorAt, glowHdrAt, DECAL_CRAWL_S, GLOW_STOPS
} from '../../code/threejs/crack-pattern.js';

const near = ( a, b, eps = 1e-9 ) => assert.ok( Math.abs( a - b ) <= eps, `${a} ≉ ${b}` );

function coverage( data, ch, thr = 128 ) {

	let n = 0;
	for ( let i = ch; i < data.length; i += 4 ) if ( data[ i ] >= thr ) n ++;
	return n / ( data.length / 4 );

}

test( 'crackPattern：同参数同结果、换 seed 不同；默认 13 条射线 + Voronoi、扭曲 0.08（G6 L13）', () => {

	assert.deepEqual( { rays: CRACK_DEFAULTS.rays, warp: CRACK_DEFAULTS.warp }, { rays: 13, warp: 0.08 } );
	const a = crackPattern( 64, { seed: 3 } ), b = crackPattern( 64, { seed: 3 } ), c = crackPattern( 64, { seed: 4 } );
	assert.equal( a.length, 64 * 64 * 4 );
	assert.deepEqual( a, b );
	assert.notDeepEqual( a, c );

} );

test( 'crackPattern 三个通道：R 宽裂纹（暗层）、G 窄裂纹芯（发光层，落在 R 里）、B 浅色碎屑；A = 1', () => {

	const d = crackPattern( 128, { seed: 7 } );
	const r = coverage( d, 0 ), g = coverage( d, 1 ), b = coverage( d, 2 );
	assert.ok( r > 0.03 && r < 0.4, `R 覆盖 ${r}` );
	assert.ok( g > 0.005 && g < r, `G 覆盖 ${g}（R ${r}）` );
	assert.ok( b > 0.003 && b < 0.12, `B 覆盖 ${b}` );
	let gOutsideR = 0, gTotal = 0;
	for ( let i = 0; i < d.length; i += 4 ) {

		if ( d[ i + 1 ] >= 128 ) {

			gTotal ++;
			if ( d[ i ] < 64 ) gOutsideR ++;

		}

		assert.equal( d[ i + 3 ], 255 );

	}

	assert.ok( gOutsideR / gTotal < 0.02, '发光芯几乎都在暗裂纹里（三层对齐）' );
	// 外圈（r > 1）是空的
	const s = 128, row = 2;
	for ( let x = 0; x < 4; x ++ ) assert.equal( d[ ( row * s + x ) * 4 ], 0 );

} );

test( 'decalMaskRadius：前 3 帧爬到 0.95，30% 寿命收到 0.85，结束收到 0.25', () => {

	assert.equal( DECAL_CRAWL_S, 3 / 60 );
	const life = 2.6;
	near( decalMaskRadius( 0, life ), 0 );
	near( decalMaskRadius( DECAL_CRAWL_S, life ), 0.95 );
	near( decalMaskRadius( 0.3 * life, life ), 0.85 );
	near( decalMaskRadius( life, life ), 0.25 );
	assert.ok( decalMaskRadius( DECAL_CRAWL_S / 2, life ) > 0 && decalMaskRadius( DECAL_CRAWL_S / 2, life ) < 0.95 );

} );

test( '发光五段冷却：(.75,.85,1) → (1,.85,.55)@3% → (1,.55,.18)@10% → (1,.3,.05)@30% → (.5,.06,.01)@60%，之后高光为 0', () => {

	assert.equal( GLOW_STOPS.length, 5 );
	const eq = ( a, b ) => a.forEach( ( v, i ) => near( v, b[ i ], 1e-9 ) );
	eq( glowColorAt( 0 ), [ 0.75, 0.85, 1 ] );
	eq( glowColorAt( 0.03 ), [ 1, 0.85, 0.55 ] );
	eq( glowColorAt( 0.1 ), [ 1, 0.55, 0.18 ] );
	eq( glowColorAt( 0.3 ), [ 1, 0.3, 0.05 ] );
	eq( glowColorAt( 0.6 ), [ 0.5, 0.06, 0.01 ] );
	// HDR：3.5–4 → 2.2–2.4（10%）→ 1.1–1.4（30%）→ 0（60% 之后）
	const h0 = glowHdrAt( 0 ), h1 = glowHdrAt( 0.1 ), h3 = glowHdrAt( 0.3 );
	assert.ok( h0 >= 3.5 && h0 <= 4 && h1 >= 2.2 && h1 <= 2.4 && h3 >= 1.1 && h3 <= 1.4, `${h0} ${h1} ${h3}` );
	assert.equal( glowHdrAt( 0.6 ), 0 );
	assert.equal( glowHdrAt( 0.9 ), 0 );

} );
