// D2「三连刀光」的纯函数单测（ART-D2）：色差脉冲的闸、刀光的沿弧带宽与补点间隔、命中时刻、Smash 花瓣曲线、示范的三连编排
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChromaPulse, CHROMA_MAX, CHROMA_MAX_SECONDS } from '../../code/threejs/director-core.js';
import { swingSampler } from '../../code/threejs/strip-core.js';
import {
	SLASH, SLASH_CAPACITY, SLASH_SUBDIVISIONS, slashProfile, slashStepDeg, slashSteps, swingHit, SMASH, petalSize
} from '../../code/threejs/recipes/slash-core.js';

const near = ( a, b, eps = 1e-9 ) => Math.abs( a - b ) <= eps;

test( 'ChromaPulse：强度和时长夹到上限，线性衰减到 0；在场的更强时不被弱的打断；减动一律 0', () => {

	const c = new ChromaPulse();
	assert.equal( c.value( 0 ), 0 );
	assert.equal( c.request( 1, 0.4, 0.12 ), 0.4 );
	assert.ok( near( c.value( 1 ), 0.4 ) && near( c.value( 1.06 ), 0.2, 1e-6 ) && c.value( 1.12 ) === 0 && c.value( 0.5 ) === 0 );
	// 超上限：夹住并记数
	const d = new ChromaPulse();
	assert.equal( d.request( 0, 5, 9 ), CHROMA_MAX );
	assert.equal( d.seconds, CHROMA_MAX_SECONDS );
	assert.equal( d.stats.clamped, 1 );
	assert.ok( CHROMA_MAX <= 0.6 && CHROMA_MAX_SECONDS <= 0.15, '设计书 P02：色差脉冲 <= 150 ms' );
	// 在场的更强：弱的不打断（曲线照旧），更强的顶掉
	const e = new ChromaPulse();
	e.request( 0, 0.4, 0.12 );
	e.request( 0.01, 0.1, 0.12 );
	assert.ok( near( e.value( 0.06 ), 0.2, 1e-6 ), '弱的没有重置起点' );
	e.request( 0.06, 0.5, 0.1 );
	assert.ok( near( e.value( 0.06 ), 0.5 ) && e.t0 === 0.06 );
	// 减动、非正数
	const f = new ChromaPulse();
	assert.equal( f.request( 0, 0.4, 0.12, { reducedMotion: true } ), 0 );
	assert.equal( f.value( 0.01 ), 0 );
	assert.equal( f.stats.denied, 1 );
	assert.equal( f.request( 0, 0, 0.1 ), 0 );
	assert.equal( f.request( 0, 0.3, 0 ), 0 );
	f.request( 0, 0.3, 0.1 );
	f.reset();
	assert.equal( f.value( 0.01 ), 0 );

} );

test( 'SLASH：节奏与层宽照设计书 D2 行（起手 0.12 s、挥砍 0.18 s、190°、body 0.8 / inner 0.5 / gold 0.22 m），三种角色的轻重有别', () => {

	assert.equal( SLASH.windup, 0.12 );
	assert.equal( SLASH.sweep, 0.18 );
	assert.equal( SLASH.sweepDeg, 190 );
	assert.deepEqual( [ SLASH.layers.body.width, SLASH.layers.inner.width, SLASH.layers.gold.width ], [ 0.8, 0.5, 0.22 ] );
	// 两条加法带不叠在一起：inner 的外沿收在 gold 的里沿，一个像素上一刀最多两层
	assert.ok( SLASH.layers.inner.out <= - SLASH.layers.gold.width + SLASH.layers.gold.out + 1e-9 );
	assert.ok( SLASH.layers.inner.width - SLASH.layers.inner.out <= SLASH.layers.body.width, 'inner 不伸到刀身外面' );
	const R = SLASH.roles;
	assert.deepEqual( Object.keys( R ), [ 'first', 'link', 'final' ] );
	assert.ok( R.final.hitStop > R.first.hitStop && R.first.hitStop > R.link.hitStop, '顿帧：终结 > 首击 > 连击段' );
	assert.ok( R.final.gain > R.link.gain && R.link.gain > R.first.gain && R.final.sparks > R.link.sparks );
	assert.ok( R.final.smash && ! R.first.smash && ! R.link.smash, '只有终结击出 Smash' );
	assert.ok( R.final.chroma === 0.4 && R.first.chroma === 0 && R.link.chroma === 0 && SLASH.chromaSeconds <= 0.15, '色差脉冲 0.4、<= 150 ms，只在终结击' );
	assert.ok( Object.isFrozen( SLASH ) && Object.isFrozen( SLASH_SUBDIVISIONS ) );

} );

test( 'slashProfile：两头是 0（尖），rise … fall 之间满宽，起笔单调长、收笔单调收', () => {

	assert.equal( slashProfile( 0 ), 0 );
	assert.equal( slashProfile( 1 ), 0 );
	assert.equal( slashProfile( - 1 ), 0 );
	assert.equal( slashProfile( 2 ), 0 );
	const { rise, fall } = SLASH.profile;
	for ( const f of [ rise, 0.3, 0.5, fall ] ) assert.ok( near( slashProfile( f ), 1 ), `f = ${ f }` );
	let prev = 0;
	for ( let i = 1; i <= 50; i ++ ) {

		const v = slashProfile( rise * i / 50 );
		assert.ok( v > prev - 1e-12 && v <= 1 );
		prev = v;

	}

	prev = 1;
	for ( let i = 1; i <= 50; i ++ ) {

		const v = slashProfile( fall + ( 1 - fall ) * i / 50 );
		assert.ok( v < prev + 1e-12 && v >= 0 );
		prev = v;

	}

	assert.ok( near( slashProfile( 0.5, { rise: 0.6, fall: 0.9 } ), Math.pow( ( ( 0.5 / 0.6 ) ** 2 ) * ( 3 - 2 * 0.5 / 0.6 ), 0.8 ) ), '可以另给 rise / fall' );

} );

test( 'slashStepDeg / slashSteps：带宽在变的两头加密、中段稀，相邻两格的间隔比不大；点升序、最后一个落在刀上；一刀的点数放得进带子', () => {

	const { rise, fall } = SLASH.profile;
	assert.equal( slashStepDeg( 0 ), SLASH.subDegRise );
	assert.equal( slashStepDeg( rise ), SLASH.subDegRise );
	assert.equal( slashStepDeg( 0.5 ), SLASH.subDeg );
	assert.equal( slashStepDeg( fall ), SLASH.subDegFall );
	assert.equal( slashStepDeg( 1 ), SLASH.subDegFall );
	assert.equal( slashStepDeg( - 3 ), SLASH.subDegRise );
	assert.ok( rise + SLASH.subBlend < fall - SLASH.subBlend, '两头的过渡不重叠' );

	// 一步走完整条弧（最坏情况）
	const out = new Float64Array( SLASH_CAPACITY );
	const n = slashSteps( 0, 1, SLASH.sweepDeg, out );
	assert.ok( n > 60 && n + 1 <= SLASH_CAPACITY - 16, `点数 ${ n }` );
	assert.equal( out[ n - 1 ], 1 );
	let prevGap = out[ 0 ];
	for ( let i = 1; i < n; i ++ ) {

		const gap = out[ i ] - out[ i - 1 ];
		assert.ok( gap > 0, '升序' );
		if ( i < n - 1 ) assert.ok( gap / prevGap < 1.35 && prevGap / gap < 1.35, `第 ${ i } 格的间隔比 ${ ( gap / prevGap ).toFixed( 3 ) }` );
		prevGap = gap;

	}

	// 相邻两个点的带宽差：再按 high 档的细分段数等分，每列不到 0.8%（齿高约是它的一半 × 带宽，近景不足一个像素）
	let worst = 0;
	for ( let i = 1; i < n; i ++ ) worst = Math.max( worst, Math.abs( slashProfile( out[ i ] ) - slashProfile( out[ i - 1 ] ) ) );
	assert.ok( worst / SLASH_SUBDIVISIONS.high < 0.008, `相邻两列的带宽差 ${ ( worst / SLASH_SUBDIVISIONS.high ).toFixed( 4 ) }` );

	// 分几步走：每一步的最后一个点都落在当时的进度上，离上一个点 0.5 … 1.5 格
	let f0 = 0, total = 0;
	for ( const f of [ 0.21, 0.42, 0.59, 0.72, 0.83, 0.9, 0.95, 0.98, 0.995, 1 ] ) {

		const k = slashSteps( f0, f, SLASH.sweepDeg, out );
		assert.equal( out[ k - 1 ], f );
		const last = ( f - ( k > 1 ? out[ k - 2 ] : f0 ) ) * SLASH.sweepDeg, st = slashStepDeg( k > 1 ? out[ k - 2 ] : f0 );
		assert.ok( last <= 1.5 * st + 1e-9, `最后一格 ${ last.toFixed( 3 ) }° / ${ st.toFixed( 2 ) }°` );
		total += k;
		f0 = f;

	}

	assert.ok( total + 1 <= SLASH_CAPACITY, `分步走的点数 ${ total }` );
	assert.equal( slashSteps( 0.5, 0.5, 190, out ), 0 );
	assert.equal( slashSteps( 0.6, 0.5, 190, out ), 0 );
	// 放不下：最后一个仍是 f
	const tiny = new Float64Array( 4 );
	assert.equal( slashSteps( 0, 1, 190, tiny ), 4 );
	assert.equal( tiny[ 3 ], 1 );

} );

test( 'swingHit：点在扫过的角度范围里时返回刀扫到那里的时刻（挥砍段内），不在范围里返回 null；正反两个方向都对', () => {

	const timing = { windup: SLASH.windup, sweep: SLASH.sweep };
	for ( const [ from, to ] of [ [ 118, - 72 ], [ - 78, 112 ] ] ) {

		const sw = swingSampler( { center: [ 0, 1.5, 0 ], normal: [ 0, 0, 1 ], zero: [ 1, 0, 0 ], from, to, windup: SLASH.windup, sweep: SLASH.sweep, recover: SLASH.recover, ease: SLASH.ease, windupBack: SLASH.windupBack } );
		const p = { x: 0, y: 0, z: 0 }, target = ( from + to ) / 2 + 12;
		sw.point( target, 1.3, p );
		const hit = swingHit( sw, p, timing );
		assert.ok( hit && near( hit.angle, target, 1e-6 ), `角度 ${ hit && hit.angle }` );
		assert.ok( hit.t > SLASH.windup && hit.t < SLASH.windup + SLASH.sweep );
		assert.ok( near( sw.angleAt( hit.t ), target, 1e-4 ), '那个时刻刀正好扫到这个角度' );
		// 圆弧外面的角度：挥空
		sw.point( Math.max( from, to ) + 20, 1.3, p );
		assert.equal( swingHit( sw, p, timing ), null );

	}

} );

test( 'Smash：6 片、0.5 s；花瓣大小曲线两头是 0、峰值 1 且在寿命前三成', () => {

	assert.equal( SMASH.petals, 6 );
	assert.equal( SMASH.life, 0.5 );
	assert.equal( petalSize( 0 ), 0 );
	assert.ok( near( petalSize( 1 ), 0 ) );
	let peak = 0, at = 0;
	for ( let i = 0; i <= 200; i ++ ) {

		const v = petalSize( i / 200 );
		assert.ok( v >= 0 && v <= 1 + 1e-12 );
		if ( v > peak ) {

			peak = v;
			at = i / 200;

		}

	}

	assert.ok( near( peak, 1, 1e-3 ) && at > 0.2 && at < 0.4, `峰值 ${ peak } @ ${ at }` );
	assert.equal( petalSize( - 1 ), 0 );
	assert.ok( SMASH.ring.life < SMASH.life && SMASH.star.life < SMASH.ring.life, '星最短、环其次、花瓣最久' );
	assert.ok( Object.isFrozen( SMASH ) );

} );
