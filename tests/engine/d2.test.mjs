// D2「三连刀光」的纯函数单测（ART-D2）：色差脉冲的闸、刀光的沿弧带宽与补点间隔、命中时刻、Smash 碎片的摆位与曲线、示范的三连编排
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChromaPulse, chromaAllowed, CHROMA_MAX, CHROMA_MAX_SECONDS } from '../../code/threejs/director-core.js';
import { VfxRng } from '../../code/threejs/rng.js';
import { swingSampler } from '../../code/threejs/strip-core.js';
import {
	SLASH, SLASH_CAPACITY, SLASH_SUBDIVISIONS, slashProfile, slashStepDeg, slashSteps, swingHit, SMASH, shardSize, shardTravel, shardSeed, shardPose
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

test( 'ChromaPulse：脉冲播到一半切到 low 档或打开减动，读值当帧归零；cancel 之后切回来也不接着播（审查 P2）', () => {

	assert.equal( chromaAllowed( { tier: 'high', reducedMotion: false } ), true );
	assert.equal( chromaAllowed( { tier: 'med', reducedMotion: false } ), true );
	assert.equal( chromaAllowed( { tier: 'low', reducedMotion: false } ), false );
	assert.equal( chromaAllowed( { tier: 'high', reducedMotion: true } ), false );
	const c = new ChromaPulse();
	c.request( 0, 0.4, 0.12 );
	assert.ok( c.value( 0.03 ) > 0.25 );
	assert.equal( c.value( 0.03, false ), 0, '不让出时读到 0' );
	assert.ok( c.value( 0.03, true ) > 0.25, '只是读值被拦，脉冲本身还在' );
	c.cancel();
	assert.equal( c.value( 0.03 ), 0, 'cancel 之后没有脉冲了' );
	assert.equal( c.stats.cancelled, 1 );
	c.cancel();
	assert.equal( c.stats.cancelled, 1, '没有在场的脉冲时 cancel 不记数' );
	assert.equal( c.request( 0.2, 0.3, 0.1 ), 0.3, 'cancel 之后照常申请' );

} );

test( 'SLASH：节奏与层宽照设计书 D2 行（起手 0.12 s、挥砍 0.18 s、190°、body 0.8 / inner 0.5 / gold 0.22 m），拖尾寿命照 N5 模板，三种角色的轻重有别', () => {

	assert.equal( SLASH.windup, 0.12 );
	assert.equal( SLASH.sweep, 0.18 );
	assert.equal( SLASH.sweepDeg, 190 );
	assert.deepEqual( [ SLASH.layers.body.width, SLASH.layers.inner.width, SLASH.layers.gold.width ], [ 0.8, 0.5, 0.22 ] );
	// 两条加法带不叠在一起：inner 的外沿收在 gold 的里沿，一个像素上一刀最多两层
	assert.ok( SLASH.layers.inner.out <= - SLASH.layers.gold.width + SLASH.layers.gold.out + 1e-9 );
	assert.ok( SLASH.layers.inner.width - SLASH.layers.inner.out <= SLASH.layers.body.width, 'inner 不伸到刀身外面' );
	const R = SLASH.roles;
	assert.deepEqual( Object.keys( R ), [ 'first', 'link', 'final' ] );
	// 拖尾寿命：N5 模板 trail 0.24 s（范围 0.18–0.4 s）。三刀都在 0.2–0.26 s，终结击最长但不超过 0.26 s（审查 P1：原来 0.432 s 拖沓）
	assert.equal( SLASH.layers.body.life, 0.24 );
	for ( const k of Object.keys( R ) ) {

		const life = SLASH.layers.body.life * R[ k ].life;
		assert.ok( life >= 0.2 && life <= 0.26, `${ k } 的 body 寿命 ${ life }` );

	}

	assert.ok( R.final.life > R.link.life && R.link.life > R.first.life );
	assert.ok( SLASH.layers.inner.life < SLASH.layers.body.life && SLASH.layers.gold.life < SLASH.layers.inner.life, '柔光和亮线比刀身先熄' );
	assert.ok( R.final.hitStop > R.first.hitStop && R.first.hitStop > R.link.hitStop, '顿帧：终结 > 首击 > 连击段' );
	assert.ok( R.final.gain > R.link.gain && R.link.gain > R.first.gain && R.final.sparks > R.link.sparks );
	assert.ok( R.final.smash && ! R.first.smash && ! R.link.smash, '只有终结击出 Smash' );
	assert.ok( R.final.chroma === 0.4 && R.first.chroma === 0 && R.link.chroma === 0 && SLASH.chromaSeconds <= 0.15, '色差脉冲 0.4、<= 150 ms，只在终结击' );
	assert.ok( Object.isFrozen( SLASH ) && Object.isFrozen( SLASH_SUBDIVISIONS ) );

} );

test( 'slashProfile：两头是 0（尖），rise … fall 之间满宽，起笔单调长、收笔单调收；收笔收得长、收得尖，没有一段近似直线的陡坡（审查 P1：刀头硬切）', () => {

	assert.equal( slashProfile( 0 ), 0 );
	assert.equal( slashProfile( 1 ), 0 );
	assert.equal( slashProfile( - 1 ), 0 );
	assert.equal( slashProfile( 2 ), 0 );
	const { rise, fall, power } = SLASH.profile;
	for ( const f of [ rise, 0.3, 0.5, fall ] ) assert.ok( near( slashProfile( f ), 1 ), `f = ${ f }` );
	let prev = 0;
	for ( let i = 1; i <= 50; i ++ ) {

		const v = slashProfile( rise * i / 50 );
		assert.ok( v > prev - 1e-12 && v <= 1 );
		prev = v;

	}

	prev = 1;
	let steepest = 0;
	for ( let i = 1; i <= 50; i ++ ) {

		const v = slashProfile( fall + ( 1 - fall ) * i / 50 );
		assert.ok( v < prev + 1e-12 && v >= 0 );
		steepest = Math.max( steepest, ( prev - v ) / ( ( 1 - fall ) / 50 ) );
		prev = v;

	}

	// 收笔至少占最后三分之一条弧；带宽每 1% 进度最多掉 4%（原来最陡处 6.5%，在弧上是一道 45° 的斜切）
	assert.ok( 1 - fall >= 0.33, `收笔占 ${ 1 - fall }` );
	assert.ok( steepest < 4, `最陡处每单位进度掉 ${ steepest.toFixed( 2 ) }` );
	// 尖：最后 5% 的弧上带宽不到 15%，最后 2% 不到 5%
	assert.ok( slashProfile( 0.95 ) < 0.15 && slashProfile( 0.98 ) < 0.05 );
	// 形状：离满宽处 s 的地方是 (1 − s²)^power；rise / fall / power 可以另给
	const s = ( 0.9 - fall ) / ( 1 - fall );
	assert.ok( near( slashProfile( 0.9 ), Math.pow( 1 - s * s, power ) ) );
	assert.ok( near( slashProfile( 0.3, { rise: 0.6, fall: 0.9, power: 2 } ), Math.pow( 1 - 0.25, 2 ) ) );
	// 命中前后（进度 0.4–0.75）还有至少七成半的带宽
	for ( const f of [ 0.4, 0.62, 0.74 ] ) assert.ok( slashProfile( f ) > 0.75, `f = ${ f }：${ slashProfile( f ) }` );
	assert.ok( SLASH.headDeg >= 15 && SLASH.headDeg <= 40, '刀头斜切的长度（画在贴图里，slash.py HEAD_DEG）' );

} );

test( 'slashStepDeg / slashSteps：带宽在变的两头加密、中段稀，相邻两格的间隔比不大；点升序、最后一个落在刀上；一刀的点数放得进带子', () => {

	const { rise, fall } = SLASH.profile;
	assert.equal( slashStepDeg( 0 ), SLASH.subDegRise );
	assert.equal( slashStepDeg( rise ), SLASH.subDegRise );
	assert.equal( slashStepDeg( ( rise + fall ) / 2 ), SLASH.subDeg, '满宽的中段用稀的间隔' );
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

	// 分几步走：每一步的最后一个点都落在当时的进度上，离上一个点不超过 1.25 格（1.25 … 2 格的对半分）
	let f0 = 0, total = 0;
	for ( const f of [ 0.21, 0.42, 0.59, 0.72, 0.83, 0.9, 0.95, 0.98, 0.995, 1 ] ) {

		const k = slashSteps( f0, f, SLASH.sweepDeg, out );
		assert.equal( out[ k - 1 ], f );
		const last = ( f - ( k > 1 ? out[ k - 2 ] : f0 ) ) * SLASH.sweepDeg, st = slashStepDeg( k > 1 ? out[ k - 2 ] : f0 );
		assert.ok( last <= 1.25 * st + 1e-9, `最后一格 ${ last.toFixed( 3 ) }° / ${ st.toFixed( 2 ) }°` );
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

test( 'Smash：6 片、0.5 s；碎片顿帧期间看不见、一出来就是满的、之后缩没；先快后慢地飞出去', () => {

	assert.equal( SMASH.count, 6 );
	assert.equal( SMASH.life, 0.5 );
	assert.equal( SMASH.fan.length, SMASH.count );
	assert.equal( shardSize( 0 ), 0, '顿帧期间 sparks 时钟停在 0：看不见' );
	assert.ok( near( shardSize( 1 ), 0 ) && shardSize( - 1 ) === 0 );
	let peak = 0, at = 0;
	for ( let i = 0; i <= 200; i ++ ) {

		const v = shardSize( i / 200 );
		assert.ok( v >= 0 && v <= 1 + 1e-12 );
		if ( v > peak ) {

			peak = v;
			at = i / 200;

		}

	}

	assert.ok( peak > 0.9 && at < 0.1, `峰值 ${ peak } @ ${ at }` );
	assert.equal( shardTravel( 0 ), 0 );
	assert.equal( shardTravel( 1 ), 1 );
	assert.ok( shardTravel( 0.2 ) > 0.33 && shardTravel( 0.5 ) > 0.7 && shardTravel( 0.8 ) < 0.97, '头两成寿命走完三成多的路，最后两成还在走' );
	for ( let i = 1; i <= 20; i ++ ) assert.ok( shardTravel( i / 20 ) > shardTravel( ( i - 1 ) / 20 ) );
	assert.ok( SMASH.ring.life < SMASH.life && SMASH.star.life < SMASH.ring.life, '星最短、环其次、碎片最久' );
	assert.ok( Object.isFrozen( SMASH ) );

} );

test( 'Smash 碎片：不是一圈均分的花瓣 —— 摆位顺着刀的走向成扇面、速度和大小差得开、每片两侧不对称；同 seed 同结果（审查 P1）', () => {

	const make = ( seed, base ) => {

		const rng = new VfxRng( seed );
		return Array.from( { length: SMASH.count }, ( _, i ) => shardSeed( i, rng, base ) );

	};

	for ( const seed of [ 1, 7, 42, 1234 ] ) {

		const base = 0.3, S = make( seed, base );
		assert.deepEqual( S, make( seed, base ), '同 seed 同结果' );
		// 摆位：相邻两片的夹角差得开（均分的话都是 60°）
		const ang = S.map( ( q ) => ( ( q.angle - base ) * 180 / Math.PI % 360 + 360 ) % 360 ).sort( ( a, b ) => a - b );
		const gaps = ang.map( ( a, i ) => ( ang[ ( i + 1 ) % ang.length ] - a + 360 ) % 360 );
		assert.ok( Math.max( ...gaps ) - Math.min( ...gaps ) > 25, `夹角 ${ gaps.map( ( g ) => g.toFixed( 0 ) ) }` );
		// 顺着刀走的方向（±45°）至少两片，而且是最快的
		const fwd = S.filter( ( q ) => Math.abs( Math.atan2( Math.sin( q.angle - base ), Math.cos( q.angle - base ) ) ) < Math.PI / 4 );
		assert.ok( fwd.length >= 2, `往前的 ${ fwd.length } 片` );
		const speeds = S.map( ( q ) => q.speed );
		assert.ok( Math.max( ...speeds ) / Math.min( ...speeds ) > 1.9, `速度比 ${ ( Math.max( ...speeds ) / Math.min( ...speeds ) ).toFixed( 2 ) }` );
		assert.ok( Math.min( ...fwd.map( ( q ) => q.speed ) ) >= Math.max( ...S.filter( ( q ) => ! fwd.includes( q ) ).map( ( q ) => q.speed ) ) - 0.31 );
		for ( const q of S ) {

			// 两侧一宽一窄（窄的不到宽的六成），最宽处不在正中
			const lo = Math.min( q.wide, q.thin ), hi = Math.max( q.wide, q.thin );
			assert.ok( lo / hi <= 0.6 + 1e-9 && lo / hi >= 0.3 - 1e-9, `两侧 ${ lo.toFixed( 2 ) } / ${ hi.toFixed( 2 ) }` );
			assert.ok( q.len >= 0.5 && q.len <= 1.5 && q.peak >= 0 && q.peak <= 0.3 && Math.abs( q.tilt ) <= 0.5 && Math.abs( q.spin ) >= 0.5 );

		}

	}

	// 四个 seed 里至少有一个把长度拉开到 1.8 倍以上（单个 seed 不保证，范围是 0.5–1.5）
	assert.ok( [ 1, 7, 42, 1234 ].some( ( seed ) => {

		const L = make( seed, 0 ).map( ( q ) => q.len );
		return Math.max( ...L ) / Math.min( ...L ) > 1.8;

	} ) );

	// 摆放：寿命比例 0 时尺寸是 0、在起点半径上；之后往外走、长轴跟着转
	const q = make( 7, 0.3 )[ 0 ];
	const vec = () => ( { v: [ 0, 0, 0, 0 ], set( x, y, z, w ) { this.v = [ x, y, z, w ]; } } );
	const a = vec(), b = vec();
	shardPose( q, 0, a, b );
	assert.ok( near( Math.hypot( a.v[ 0 ], a.v[ 1 ] ), SMASH.shard.from ) && b.v[ 0 ] === 0 && b.v[ 1 ] === 0 && b.v[ 2 ] === 0 );
	assert.ok( near( Math.hypot( a.v[ 2 ], a.v[ 3 ] ), 1 ) );
	const a0 = a.v.slice();
	shardPose( q, 0.3, a, b );
	assert.ok( Math.hypot( a.v[ 0 ], a.v[ 1 ] ) > SMASH.shard.from + 0.2 && b.v[ 0 ] > 0 && b.v[ 1 ] > 0 && b.v[ 2 ] > 0 && b.v[ 1 ] !== b.v[ 2 ] );
	assert.ok( near( Math.atan2( a.v[ 1 ], a.v[ 0 ] ), Math.atan2( a0[ 1 ], a0[ 0 ] ), 1e-9 ), '中心沿同一个方向往外走' );
	assert.ok( Math.abs( a.v[ 2 ] - a0[ 2 ] ) + Math.abs( a.v[ 3 ] - a0[ 3 ] ) > 0.05, '长轴转了' );
	assert.equal( b.v[ 3 ], q.peak );
	shardPose( q, 1, a, b );
	assert.ok( near( b.v[ 0 ], 0 ) && near( b.v[ 1 ], 0 ) );

} );
