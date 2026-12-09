// DimRamp（P2C-ENG-1 复核 1、2）：压暗显示值的唯一调度 —— 只能按时钟限速逼近目标；换时钟来源那一帧不走时间。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DimRamp, DIM_MAX, DIM_MIN_RAMP_S, DIM_FRAME_DT_MAX_S } from '../../code/threejs/director-core.js';

const STEP = DIM_MAX * 0.1 / DIM_MIN_RAMP_S; // 100 ms 最多变化 0.0875

test( 'DimRamp：目标夹到 0..DIM_MAX，显示值每 100 ms 最多变 0.0875，负目标不提亮', () => {

	const r = new DimRamp();
	r.step( 0, 'wall' );
	r.setTarget( 9 );
	assert.equal( r.target, DIM_MAX );
	r.step( 100, 'wall' );
	assert.ok( Math.abs( r.value - STEP ) < 1e-12 );
	r.step( 1000, 'wall' );
	assert.equal( r.value, DIM_MAX );
	r.setTarget( - 1 );
	assert.equal( r.target, 0 );
	r.step( 1100, 'wall' );
	assert.ok( Math.abs( r.value - ( DIM_MAX - STEP ) ) < 1e-12 );

} );

test( 'DimRamp：第一帧、时钟倒退、换时钟来源时不走时间（不会一帧跳变）', () => {

	const r = new DimRamp();
	r.setTarget( DIM_MAX );
	r.step( 5000, 'wall' );
	assert.equal( r.value, 0 );
	r.step( 4000, 'wall' );
	assert.equal( r.value, 0 );
	r.step( 9e9, 'sim' );
	assert.equal( r.value, 0 );
	r.step( 9e9 + 50, 'sim' );
	assert.ok( Math.abs( r.value - STEP / 2 ) < 1e-9 );

} );

test( 'DimRamp：maxDtS 限制单次按多少秒算；snap 直接设显示值与目标（夹到 0..DIM_MAX）', () => {

	const r = new DimRamp();
	r.setTarget( DIM_MAX );
	r.step( 0, 'director', 0.1 );
	r.step( 5000, 'director', 0.1 );
	assert.ok( Math.abs( r.value - STEP ) < 1e-12 );
	r.snap( 0 );
	assert.equal( r.value, 0 );
	assert.equal( r.target, 0 );
	r.snap( 9 );
	assert.equal( r.value, DIM_MAX );

} );

test( 'DIM_FRAME_DT_MAX_S：相邻两帧最多变一个 100 ms 的量', () => {

	assert.equal( DIM_FRAME_DT_MAX_S, 0.1 );

} );

test( 'DimRamp.advanceBy：按固定步推进，第一步也算时间，不碰 step 的时间线', () => {

	const r = new DimRamp();
	r.setTarget( DIM_MAX );
	r.advanceBy( 1 / 60 );
	assert.ok( Math.abs( r.value - DIM_MAX / 24 ) < 1e-12 );
	r.step( 0, 'director' );
	r.step( 0, 'director' );
	assert.ok( Math.abs( r.value - DIM_MAX / 24 ) < 1e-12 );

} );
