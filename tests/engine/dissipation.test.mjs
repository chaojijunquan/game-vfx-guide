// demo/engine/dissipation.js（取证用消散终点，所有示范共用）测试：
// 按导演层活跃特效数先升后归零判终点；安全上限 3 个循环周期，不归零就报超时；终点之后的下一发不算进来。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as dissipation from '../../demo/engine/dissipation.js';

const { measureDissipation } = dissipation;

/** 假导演：第 s 步之后的活跃数由 active(s) 给出。 */
function fakeDirector( active ) {

	const d = {
		steps: 0,
		time: 0,
		kernel: { activeCount: 0 },
		step() {

			d.steps += 1;
			d.time = d.steps / 60;
			d.kernel.activeCount = active( d.steps );

		}
	};
	return d;

}

test( '活跃数先升后归零、之后安静满一个循环：终点是那次归零的步，时刻按实际步数算', () => {

	const d = fakeDirector( ( s ) => ( s >= 10 && s < 227 ? 3 : 0 ) );
	const r = measureDissipation( d, { cycle: 3.6, casts: () => 1 } );
	assert.equal( r.timeout, false );
	assert.equal( r.steps, 227 );
	assert.equal( r.time, 227 / 60 );
	assert.equal( r.active, 0 );
	assert.equal( r.casts, 1 );

} );

test( '终点之后整整一个循环都安静，后面再来的特效不算进来', () => {

	// cycle 1 s = 60 步：50 步归零，到 110 步一直为 0，确认终点 50；115 步之后的特效不影响。
	const d = fakeDirector( ( s ) => ( ( s >= 5 && s < 50 ) || s >= 115 ? 1 : 0 ) );
	const r = measureDissipation( d, { cycle: 1 } );
	assert.equal( r.steps, 50 );
	assert.equal( r.time, 50 / 60 );
	assert.equal( r.timeout, false );
	assert.equal( r.casts, null );
	assert.equal( r.quietSteps, 60 );

} );

test( '中途归零后又出余韵（延迟火星、二段爆）：终点取最后一次归零', () => {

	// 10–100 步活跃，101–150 步归零，151–200 步余韵，201 步起归零：终点是 201，不是 101。
	const d = fakeDirector( ( s ) => ( ( s >= 10 && s <= 100 ) || ( s >= 151 && s <= 200 ) ? 2 : 0 ) );
	const r = measureDissipation( d, { cycle: 3.6, casts: () => 1 } );
	assert.equal( r.timeout, false );
	assert.equal( r.steps, 201 );
	assert.equal( r.time, 201 / 60 );
	assert.equal( r.casts, 1 );

} );

test( '安静不满一个循环又活跃：不算终点', () => {

	// cycle 1 s = 60 步：50 步归零，109 步（安静 59 步）又活跃，到 130 步归零，190 步确认。
	const d = fakeDirector( ( s ) => ( ( s >= 5 && s < 50 ) || ( s >= 109 && s < 130 ) ? 1 : 0 ) );
	const r = measureDissipation( d, { cycle: 1, maxCycles: 4 } );
	assert.equal( r.steps, 130 );
	assert.equal( r.timeout, false );

} );

test( '归零了但到上限还没安静满一个循环：报超时，不给终点', () => {

	// cycle 1 s，上限 180 步：150 步才归零，确认要到 210 步，超过上限。
	const d = fakeDirector( ( s ) => ( s < 150 ? 1 : 0 ) );
	const r = measureDissipation( d, { cycle: 1 } );
	assert.equal( r.timeout, true );
	assert.equal( r.steps, 180 );
	assert.equal( r.lastZero, 150 );

} );

test( '永不归零：到 3 个循环周期就停，报超时', () => {

	assert.equal( dissipation.MAX_CYCLES, 3 );
	const d = fakeDirector( () => 1 );
	const r = measureDissipation( d, { cycle: 1 } );
	assert.equal( r.timeout, true );
	assert.equal( r.steps, 180 );
	assert.equal( r.limitSteps, 180 );
	assert.equal( r.active, 1 );

} );

test( '一直没有特效：同样到上限报超时', () => {

	const d = fakeDirector( () => 0 );
	const r = measureDissipation( d, { cycle: 0.5 } );
	assert.equal( r.timeout, true );
	assert.equal( r.steps, 90 );

} );

test( '上限从当前步起算', () => {

	const d = fakeDirector( () => 1 );
	d.steps = 100;
	const r = measureDissipation( d, { cycle: 1, maxCycles: 2 } );
	assert.equal( r.steps, 220 );
	assert.equal( r.timeout, true );

} );

test( '没有循环周期就拒绝量（不能静默回退）', () => {

	const d = fakeDirector( () => 0 );
	assert.throws( () => measureDissipation( d, {} ), /cycle/ );
	assert.throws( () => measureDissipation( d, { cycle: 0 } ), /cycle/ );

} );
