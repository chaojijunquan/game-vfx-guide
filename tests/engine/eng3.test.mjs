// P2C-ENG-3：尾迹带与刀光带（纯逻辑部分，code/threejs/strip-core.js）。
//   曲线 keys · 环形缓冲（覆盖最老、绕回、按寿命裁尾）· Catmull-Rom 细分（过采样点、无折角、贴住圆弧）· 年龄淡出与 UV 参数
//   · 挥砍采样驱动（起手 → sweep 角 → 收尾的几何）· 细分档位 · 尾迹长度换算 · 尾迹沿带长的宽度 / 透明度
//   · 层清单认领条带（lintStrips）· 预算 JSON 写进尾迹带段数、刀光带条数、条带清单
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	normKeys, evalKeys, RibbonRing, subdivideRibbon, ribbonColumns, turnAngles, subdivisionsFor, RIBBON_SUBDIVISIONS,
	ribbonAge01, ribbonUV, EASES, swingSampler, STRIP_STEP_HZ, trailLengthSteps, TrailShape
} from '../../code/threejs/strip-core.js';
import { lintStrips, lintLayers, normalizeLayers } from '../../code/threejs/layer-lint.js';
import { effectEntry, particlesNote } from '../../demo/engine/budget.js';

const near = ( a, b, eps = 1e-9 ) => Math.abs( a - b ) <= eps;
const v3 = ( x = 0, y = 0, z = 0 ) => ( { x, y, z } );

// D2 设计书（skill-content-plan §3.2）：起手 0.12 s、挥砍 0.18 s、sweep 190°
const D2 = { center: [ 0, 1, 0 ], normal: [ 0, 1, 0 ], zero: [ 1, 0, 0 ], from: - 95, to: 95, windup: 0.12, sweep: 0.18, recover: 0.1 };

/** 按固定步驱动采样，返回环形缓冲（容量足够）与采样次数。 */
function swingRing( sw, inner, outer, cap = 64 ) {

	const ring = new RibbonRing( cap );
	const r = v3(), t = v3();
	const steps = Math.ceil( ( sw.duration + 0.05 ) * STRIP_STEP_HZ );
	for ( let k = 1; k <= steps; k ++ ) {

		const time = k / STRIP_STEP_HZ;
		if ( sw.sample( time, inner, outer, r, t ).sampling ) ring.push( r, t, time );

	}

	return ring;

}

function cols( ring, S ) {

	const m = ribbonColumns( ring.count, S );
	const c = { root: new Float64Array( m * 3 ), tip: new Float64Array( m * 3 ), birth: new Float64Array( m ) };
	assert.equal( subdivideRibbon( ring, S, c ), m );
	return Object.assign( c, { m } );

}

test( 'keys：数是常数曲线；分段线性、两端夹紧；非法的报错', () => {

	assert.deepEqual( normKeys( 0.5 ), [ [ 0, 0.5 ], [ 1, 0.5 ] ] );
	const k = normKeys( [ [ 0, 1 ], [ 0.25, 0.5 ], [ 1, 0 ] ] );
	assert.ok( Object.isFrozen( k ) && Object.isFrozen( k[ 1 ] ) );
	assert.equal( evalKeys( k, - 1 ), 1 );
	assert.equal( evalKeys( k, 0 ), 1 );
	assert.ok( near( evalKeys( k, 0.125 ), 0.75 ) );
	assert.ok( near( evalKeys( k, 0.25 ), 0.5 ) );
	assert.ok( near( evalKeys( k, 0.625 ), 0.25 ) );
	assert.equal( evalKeys( k, 1 ), 0 );
	assert.equal( evalKeys( k, 2 ), 0 );
	assert.throws( () => normKeys( [ [ 0, 1 ] ] ), /至少两个点/ );
	assert.throws( () => normKeys( [ [ 0.1, 1 ], [ 1, 0 ] ] ), /从 0 起/ );
	assert.throws( () => normKeys( [ [ 0, 1 ], [ 0.9, 0 ] ] ), /到 1 止/ );
	assert.throws( () => normKeys( [ [ 0, 1 ], [ 0.5, 0 ], [ 0.5, 1 ], [ 1, 0 ] ] ), /递增/ );
	assert.throws( () => normKeys( NaN ), /有限数/ );

} );

test( '环形缓冲：满了覆盖最老的、顺序不乱；写指针绕回计数；clear 清零', () => {

	assert.throws( () => new RibbonRing( 1 ), /capacity/ );
	const ring = new RibbonRing( 4 );
	for ( let i = 0; i < 10; i ++ ) ring.push( v3( i, 0, 0 ), v3( i, 1, 0 ), i * 0.1 );
	assert.equal( ring.count, 4 );
	assert.equal( ring.dropped, 6 );
	assert.equal( ring.pushes, 10 );
	assert.equal( ring.wraps, 2 ); // 槽位 0 写了 3 次：第 1 次不算，之后每次回到 0 算一次绕回
	assert.equal( ring.head, 9 % 4 );
	const p = v3();
	assert.deepEqual( [ 0, 1, 2, 3 ].map( ( i ) => ring.point( i, 0, p ).x ), [ 6, 7, 8, 9 ] );
	assert.deepEqual( [ 0, 1, 2, 3 ].map( ( i ) => ring.point( i, 1, p ).y ), [ 1, 1, 1, 1 ] );
	assert.ok( near( ring.birth( 0 ), 0.6 ) && near( ring.birth( 3 ), 0.9 ) );
	ring.clear();
	assert.equal( ring.count + ring.wraps + ring.dropped + ring.pushes, 0 );

} );

test( '环形缓冲按寿命裁尾：留一个已过寿命的点让淡出走到头；最新的也过了寿命就全清', () => {

	const ring = new RibbonRing( 8 );
	for ( let i = 0; i < 6; i ++ ) ring.push( v3( i ), v3( i, 1 ), i * 0.1 );
	// now = 0.75、life = 0.3：出生 <= 0.45 的都过了寿命（0、0.1 … 0.4），只留最后一个过寿命的 0.4
	assert.equal( ring.trim( 0.75, 0.3 ), 4 );
	assert.equal( ring.count, 2 );
	assert.ok( near( ring.birth( 0 ), 0.4 ) && near( ring.birth( 1 ), 0.5 ) );
	assert.ok( ribbonAge01( 0.75, ring.birth( 0 ), 0.3 ) === 1 && ribbonAge01( 0.75, ring.birth( 1 ), 0.3 ) < 1 );
	assert.equal( ring.trim( 0.8, 0.3 ), 2 );
	assert.equal( ring.count, 0 );
	// 全清以后接着写，物理槽位接着往后走（不回 0）
	ring.push( v3( 9 ), v3( 9, 1 ), 1 );
	assert.equal( ring.count, 1 );
	assert.equal( ring.head, 6 );

} );

test( '细分：列数 = (n − 1)·S + 1，第 j·S 列正好是第 j 个采样，出生时刻段内线性；S = 1 就是原折线；少于 2 个采样不出列', () => {

	const ring = new RibbonRing( 8 );
	const pts = [ [ 0, 0 ], [ 1, 0.2 ], [ 2, 1 ], [ 2.5, 2.2 ] ];
	pts.forEach( ( q, i ) => ring.push( v3( q[ 0 ], q[ 1 ], 0 ), v3( q[ 0 ], q[ 1 ], 1 ), i / 60 ) );
	for ( const S of [ 1, 3, 8 ] ) {

		const c = cols( ring, S );
		assert.equal( c.m, 3 * S + 1 );
		pts.forEach( ( q, j ) => {

			assert.ok( near( c.root[ j * S * 3 ], q[ 0 ], 1e-12 ) && near( c.root[ j * S * 3 + 1 ], q[ 1 ], 1e-12 ) );
			assert.ok( near( c.tip[ j * S * 3 + 2 ], 1, 1e-12 ) );
			assert.ok( near( c.birth[ j * S ], j / 60, 1e-12 ) );

		} );
		for ( let k = 1; k < c.m; k ++ ) assert.ok( c.birth[ k ] > c.birth[ k - 1 ] );

	}

	const one = new RibbonRing( 4 );
	one.push( v3(), v3( 0, 1 ), 0 );
	assert.equal( ribbonColumns( one.count, 8 ), 0 );
	assert.equal( subdivideRibbon( one, 8, { root: [], tip: [], birth: [] } ), 0 );

} );

// 相邻段夹角上限（D2 挥砍是最急的一档：起手第一步约 40°；实测 high 6.5°、med 10.2°、low 16.2°）。暂定：high 8°、med 12°、low 18°
const TURN_LIMIT = { high: 8, med: 12, low: 18 };

test( '细分无折角：D2 挥砍（190° / 0.18 s，outCubic）固定步采样，原折线拐角 >= 30°；各档细分后不超过 TURN_LIMIT；细分点贴住圆弧', () => {

	const sw = swingSampler( D2 );
	const inner = 0.4, outer = 1.2;
	const ring = swingRing( sw, inner, outer );
	assert.ok( ring.count >= 12, '采样数 ' + ring.count );
	const raw = cols( ring, 1 );
	const hi = cols( ring, subdivisionsFor( RIBBON_SUBDIVISIONS, 'high' ) );
	const md = cols( ring, subdivisionsFor( RIBBON_SUBDIVISIONS, 'med' ) );
	const lo = cols( ring, subdivisionsFor( RIBBON_SUBDIVISIONS, 'low' ) );
	const aRaw = turnAngles( raw.tip, raw.m ), aHi = turnAngles( hi.tip, hi.m ), aMd = turnAngles( md.tip, md.m ), aLo = turnAngles( lo.tip, lo.m );
	assert.ok( aRaw.max >= 30, 'raw ' + aRaw.max );
	assert.ok( aHi.max <= TURN_LIMIT.high, 'high ' + aHi.max );
	assert.ok( aMd.max <= TURN_LIMIT.med, 'med ' + aMd.max );
	assert.ok( aLo.max <= TURN_LIMIT.low, 'low ' + aLo.max );
	assert.ok( aHi.max < aMd.max && aMd.max < aLo.max && aLo.max < aRaw.max );
	assert.ok( turnAngles( hi.root, hi.m ).max <= TURN_LIMIT.high );
	// 细分点到圆心的距离（在挥砍平面里）偏离半径不超过 1.5%：向心 Catmull-Rom 贴着圆弧走，不打结、不冲过头
	let worst = 0;
	for ( let k = 0; k < hi.m; k ++ ) {

		const dx = hi.tip[ k * 3 ] - 0, dz = hi.tip[ k * 3 + 2 ] - 0;
		worst = Math.max( worst, Math.abs( Math.hypot( dx, dz ) - outer ) / outer );
		assert.ok( near( hi.tip[ k * 3 + 1 ], 1, 1e-9 ) ); // 挥砍平面 y = 1

	}

	assert.ok( worst <= 0.015, 'radius err ' + worst );

} );

test( '年龄淡出与 UV：年龄比例夹在 0..1、淡出曲线按它取值；u = 年龄比例 × repeat + scroll × now，v = 刀根 0 / 刀尖 1', () => {

	assert.equal( ribbonAge01( 1, 1, 0.25 ), 0 );
	assert.ok( near( ribbonAge01( 1.125, 1, 0.25 ), 0.5 ) );
	assert.equal( ribbonAge01( 2, 1, 0.25 ), 1 );
	assert.equal( ribbonAge01( 0.5, 1, 0.25 ), 0 );
	const fade = normKeys( [ [ 0, 1 ], [ 0.6, 0.8 ], [ 1, 0 ] ] );
	assert.ok( near( evalKeys( fade, ribbonAge01( 1.125, 1, 0.25 ) ), 1 - 0.2 * ( 0.5 / 0.6 ) ) );
	assert.deepEqual( ribbonUV( 0.5, 2, 1 ), { u: 0.5, v: 1 } );
	assert.deepEqual( ribbonUV( 0.5, 2, 0, { uvRepeat: 2, uvScroll: 0.25 } ), { u: 1.5, v: 0 } );

} );

test( '挥砍采样驱动：三段时刻、起止角、平面与半径、方向（右手定则）、采样窗口前后各多一步', () => {

	const sw = swingSampler( Object.assign( {}, D2, { windupBack: 20, overshoot: 10 } ) );
	assert.ok( near( sw.duration, 0.4 ) );
	assert.equal( sw.phaseAt( 0.05 ), 'windup' );
	assert.equal( sw.phaseAt( 0.12 ), 'sweep' );
	assert.equal( sw.phaseAt( 0.31 ), 'recover' );
	assert.equal( sw.phaseAt( 0.41 ), 'done' );
	assert.ok( near( sw.angleAt( 0 ), - 95 + 20 ) ); // 起手：从 from 往挥砍方向 windupBack 处拉回 from（蓄势，和挥砍反向）
	assert.ok( sw.angleAt( 0.06 ) < sw.angleAt( 0 ) && sw.angleAt( 0.06 ) > - 95 );
	assert.ok( near( sw.angleAt( 0.12 ), - 95 ) );
	assert.ok( near( sw.angleAt( 0.12 + 0.18 - 1e-12 ), 95, 1e-6 ) );
	assert.ok( near( sw.angleAt( 0.4 ), 105 ) );
	assert.ok( near( sw.angleAt( 1 ), 105 ) );
	// 挥砍段单调
	let prev = - Infinity;
	for ( let k = 0; k <= 100; k ++ ) {

		const a = sw.angleAt( 0.12 + 0.18 * k / 100 - 1e-12 );
		assert.ok( a >= prev - 1e-9 );
		prev = a;

	}

	// 几何：normal = +y、zero = +x，角度 90° 的方向按右手定则是 n × u = y × x = −z
	const r = v3(), t = v3();
	sw.point( 90, 2, t );
	assert.ok( near( t.x, 0, 1e-12 ) && near( t.y, 1 ) && near( t.z, - 2, 1e-12 ) );
	const st = sw.sample( 0.2, 0.5, 1.3, r, t );
	assert.equal( st.phase, 'sweep' );
	assert.ok( st.sampling );
	assert.ok( near( Math.hypot( t.x - r.x, t.y - r.y, t.z - r.z ), 0.8, 1e-12 ) ); // 刀根到刀尖 = outer − inner
	assert.ok( near( Math.hypot( r.x, r.z ), 0.5, 1e-12 ) && near( r.y, 1 ) );
	// 采样窗口：起手最后一步、收尾第一步也采（固定步对不齐起止时刻）
	const h = 1 / STRIP_STEP_HZ;
	const plain = swingSampler( D2 );
	assert.equal( plain.sample( 0.12 - h * 0.5, 0, 1 ).sampling, true );
	assert.equal( plain.sample( 0.12 - h * 1.5, 0, 1 ).sampling, false );
	assert.equal( plain.sample( 0.3 + h * 0.5, 0, 1 ).sampling, true );
	assert.equal( plain.sample( 0.3 + h * 1.5, 0, 1 ).sampling, false ); // overshoot = 0：收尾不再采
	assert.equal( sw.sample( 0.3 + h * 1.5, 0, 1 ).sampling, true ); // overshoot > 0：收尾继续采
	// 固定步驱动：带子从 from 附近起、到 to 收住（误差 < 2°）
	const ring = swingRing( plain, 0, 1 );
	const p = v3();
	const ang = ( i ) => Math.atan2( - ring.point( i, 1, p ).z, ring.point( i, 1, p ).x ) * 180 / Math.PI;
	assert.ok( Math.abs( ang( 0 ) - ( - 95 ) ) < 2, 'start ' + ang( 0 ) );
	assert.ok( Math.abs( ang( ring.count - 1 ) - 95 ) < 2, 'end ' + ang( ring.count - 1 ) );
	// 反向挥砍（from > to）：起手的方向跟着反
	const back = swingSampler( Object.assign( {}, D2, { from: 95, to: - 95, windupBack: 20 } ) );
	assert.ok( near( back.angleAt( 0 ), 75 ) );
	assert.throws( () => swingSampler( Object.assign( {}, D2, { to: - 95 } ) ), /不相等/ );
	assert.throws( () => swingSampler( Object.assign( {}, D2, { sweep: 0 } ) ), /sweep/ );
	assert.throws( () => swingSampler( Object.assign( {}, D2, { normal: [ 0, 1, 0 ], zero: [ 0, 2, 0 ] } ) ), /投影/ );
	assert.throws( () => swingSampler( Object.assign( {}, D2, { ease: 'bounce' } ) ), /缓动/ );

} );

test( '缓动两端固定、单调', () => {

	for ( const [ name, f ] of Object.entries( EASES ) ) {

		assert.ok( near( f( 0 ), 0, 1e-12 ) && near( f( 1 ), 1, 1e-12 ), name );
		let prev = - 1;
		for ( let k = 0; k <= 50; k ++ ) {

			const v = f( k / 50 );
			assert.ok( v >= prev - 1e-12, name );
			prev = v;

		}

	}

} );

test( '细分档位：数按比例降档、对象原样取；非法的报错', () => {

	assert.equal( subdivisionsFor( RIBBON_SUBDIVISIONS, 'high' ), 8 );
	assert.equal( subdivisionsFor( RIBBON_SUBDIVISIONS, 'low' ), 3 );
	assert.equal( subdivisionsFor( 10, 'high' ), 10 );
	assert.equal( subdivisionsFor( 10, 'med' ), 6 );
	assert.equal( subdivisionsFor( 10, 'low' ), 4 );
	assert.equal( subdivisionsFor( 1, 'low' ), 1 );
	assert.equal( subdivisionsFor( { high: 6, med: 4, low: 2 }, 'med' ), 4 );
	assert.throws( () => subdivisionsFor( { high: 6, med: 0, low: 2 }, 'med' ), /正整数/ );
	assert.throws( () => subdivisionsFor( 0, 'high' ), />= 1/ );
	assert.throws( () => subdivisionsFor( 4, 'ultra' ), /tier/ );

} );

test( '尾迹长度：秒按固定步换段数，或直接给段数；两个都给 / 都不给 / 不到 2 段报错', () => {

	assert.equal( trailLengthSteps( { seconds: 0.25 } ), 15 );
	assert.equal( trailLengthSteps( { seconds: 0.5 }, 30 ), 15 );
	assert.equal( trailLengthSteps( { segments: 12 } ), 12 );
	assert.equal( trailLengthSteps(), 15 );
	assert.throws( () => trailLengthSteps( { seconds: 0.2, segments: 4 } ), /只给一个/ );
	assert.throws( () => trailLengthSteps( {} ), /只给一个/ );
	assert.throws( () => trailLengthSteps( { seconds: 0.01 } ), /至少 2 段/ );

} );

test( '尾迹沿带长的宽度 / 透明度：乘在记录点自己的原值上，反复跑结果不变', () => {

	const recs = [ 0, 1, 2, 3 ].map( ( i ) => ( { size: 0.2 + i * 0.1, color: { w: 0.5 + i * 0.1 } } ) ); // 最老 → 最新
	const particle = { length: 4, previous: { length: 4, values: () => recs[ Symbol.iterator ]() } };
	const b = new TrailShape( { width: [ [ 0, 1 ], [ 1, 0 ] ], alpha: [ [ 0, 1 ], [ 1, 0.5 ] ] } );
	b.update( particle, 1 / 60 );
	const snap = recs.map( ( r ) => [ r.size, r.color.w ] );
	b.update( particle, 1 / 60 );
	assert.deepEqual( recs.map( ( r ) => [ r.size, r.color.w ] ), snap );
	// 按这一步记点之后的位置算：x = (len + 1 − i) / length —— 最老的 x = 5 / 4 夹到 1（宽 0、透明度 × 0.5，下一步记点时它被挤掉），
	// 第二老的 x = 1（记点之后它就是最老的：宽 0），最新的 x = 0.5
	assert.ok( near( recs[ 0 ].size, 0 ) && near( recs[ 0 ].color.w, 0.25 ) );
	assert.ok( near( recs[ 1 ].size, 0 ) && near( recs[ 1 ].color.w, 0.6 * 0.5 ) );
	assert.ok( near( recs[ 3 ].size, 0.5 * 0.5 ) && near( recs[ 3 ].color.w, 0.8 * ( 1 - 0.5 * 0.5 ) ) );
	assert.equal( b.clone().toJSON().type, 'VfxTrailShape' );

} );

test( '层清单认领条带：每条刀光带 / 尾迹带都要被某层的 parts 认领，没认领的报 STRIP_UNLISTED；parts 类型不对报 BAD_LAYER', () => {

	const layers = normalizeLayers( [
		{ id: 'blade', role: 'body', start: 0, life: 0.3, blend: 'additive', parts: [ 'hit1', 'hit2' ] },
		{ id: 'sparks', role: 'sparks', start: 0, life: 0.5, blend: 'additive', parts: 'trail' }
	] );
	const strips = [ { name: 'hit1', kind: 'ribbon' }, { name: 'hit2', kind: 'ribbon' }, { name: 'hit3', kind: 'ribbon' }, { name: 'trail', kind: 'trail' } ];
	const out = lintStrips( layers, strips );
	assert.deepEqual( out.map( ( x ) => [ x.code, x.part, x.kind ] ), [ [ 'STRIP_UNLISTED', 'hit3', 'ribbon' ] ] );
	assert.deepEqual( lintStrips( layers, [] ), [] );
	assert.deepEqual( lintStrips( [], [ { name: 'trail', kind: 'trail' } ] ).map( ( x ) => x.code ), [ 'STRIP_UNLISTED' ] );
	const bad = lintLayers( [ { id: 'x', role: 'body', start: 0, life: 1, blend: 'additive', parts: [ 3 ] } ], { dark: false } );
	assert.ok( bad.some( ( x ) => x.code === 'BAD_LAYER' && /parts/.test( x.message ) ) );
	// 没写 parts 的层清单照旧（D1 的预设都不写）
	assert.ok( ! lintLayers( [ { id: 'x', role: 'body', start: 0, life: 1, blend: 'additive' } ], { dark: false } ).some( ( x ) => x.code === 'BAD_LAYER' ) );

} );

test( '预算 JSON：尾迹带段数、刀光带条数写进 particles_note，条带清单原样进条目；没有条带时文字与字段不变', () => {

	const def = ( o ) => Object.assign( { id: 'd2', tierMask: null, systems: [], meshes: [], textures: [], footprint: { emitters: 0, drawCalls: 0, drawCallsMax: 0 }, life: { maxLifeS: 0, ends: 0 } }, o );
	const probe = ( defs, extra = {} ) => Object.assign( { id: 'D2-slash', start_ms: 0, flash_times_ms: [], post_passes: 0, particles: 6, group: { drawCalls: 4, drawCallsMax: 4 }, defs }, extra );
	const withStrips = probe( [ def( { systems: [ { name: 'sparks', baseBurst: 6, trail: 15 } ], meshes: [ 'hit1', 'hit2', 'flash' ], ribbons: [ 'hit1', 'hit2' ] } ) ],
		{ strips: [ { def: 'd2', name: 'hit1', kind: 'ribbon' }, { def: 'd2', name: 'sparks', kind: 'trail' } ] } );
	const note = particlesNote( [ withStrips ], 'high' );
	assert.match( note, /sparks（尾迹带 15 段） 爆发 6/ );
	assert.match( note, /网格 3 个（含刀光带 2 条）/ );
	assert.deepEqual( effectEntry( withStrips, 'high' ).strips, withStrips.strips );
	const pure = probe( [ def( { meshes: [ 'a', 'b' ], ribbons: [ 'a' ] } ) ] );
	assert.match( particlesNote( [ pure ], 'high' ), /纯网格 2 个（含刀光带 1 条）/ );
	const plain = probe( [ def( { systems: [ { name: 'core', baseRate: 30 } ], meshes: [ 'ring' ] } ) ] );
	assert.match( particlesNote( [ plain ], 'high' ), /d2（core 30\/s；网格 1 个）/ );
	assert.equal( 'strips' in effectEntry( plain, 'high' ), false );

} );
