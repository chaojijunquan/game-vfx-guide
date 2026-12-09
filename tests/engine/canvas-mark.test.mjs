// 第五轮：宿主钩子标明画布（MAIN_CANVAS 的首选判断，读 three 内部字段只作兜底）；管线只接受 DimRamp 发的读值函数。
import test from 'node:test';
import assert from 'node:assert/strict';
import { markCanvasRender, canvasMarked, isCanvasTarget, DimRamp, isDimReader } from '../../code/threejs/director-core.js';

test( 'isCanvasTarget：宿主钩子标了画布就认，不读内部字段；没标时按 three r187 内部字段兜底', () => {

	const bare = {}; // 没有任何内部字段（模拟升级后字段改名）
	const rt = { isRenderTarget: true };
	assert.equal( isCanvasTarget( bare, rt ), false );
	assert.equal( markCanvasRender( bare, () => isCanvasTarget( bare, rt ) ), true );
	assert.equal( canvasMarked( bare ), false );
	const canvasTarget = {}, fb = { isRenderTarget: true };
	const r187 = { _canvasTarget: canvasTarget, _outputRenderTarget: null, _frameBufferTargets: new Map( [ [ canvasTarget, fb ] ] ) };
	assert.equal( isCanvasTarget( r187, fb ), true );
	assert.equal( isCanvasTarget( r187, rt ), false );
	assert.equal( isCanvasTarget( r187, null ), true );

} );

test( 'markCanvasRender：可嵌套，抛错时也会撤掉标记', () => {

	const r = {};
	markCanvasRender( r, () => markCanvasRender( r, () => assert.equal( canvasMarked( r ), true ) ) );
	assert.equal( canvasMarked( r ), false );
	assert.throws( () => markCanvasRender( r, () => {

		throw new Error( 'x' );

	} ) );
	assert.equal( canvasMarked( r ), false );

} );

test( 'isDimReader：只认 DimRamp.issueReader 发的函数；读值函数返回显示值并先调 onRead', () => {

	const ramp = new DimRamp();
	let n = 0;
	const fn = ramp.issueReader( () => n ++ );
	assert.equal( isDimReader( fn ), true );
	assert.equal( isDimReader( () => 0.35 ), false );
	assert.equal( isDimReader( null ), false );
	assert.equal( fn(), 0 );
	assert.equal( n, 1 );

} );
