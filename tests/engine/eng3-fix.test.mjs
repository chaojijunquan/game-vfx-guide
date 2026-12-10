// P2C-ENG3-FIX（纯逻辑部分）：零时长阶段不出 NaN（swingSampler windup = 0 / recover = 0）、
// WebGL2 读帧缓冲同步（director-core.js syncReadFramebuffer：深度拷贝之前把 READ_FRAMEBUFFER 对回当前画的那张）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { swingSampler, RibbonRing, subdivideRibbon, ribbonColumns, STRIP_STEP_HZ } from '../../code/threejs/strip-core.js';

const h = 1 / STRIP_STEP_HZ;
const v3 = () => ( { x: 0, y: 0, z: 0 } );
const finite3 = ( p ) => Number.isFinite( p.x ) && Number.isFinite( p.y ) && Number.isFinite( p.z );

test( '零起手（windup = 0）：开挥前一步也采样，角度停在 from，不出 NaN', () => {

	const sw = swingSampler( { center: [ 0, 1, 0 ], normal: [ 0, 0, 1 ], zero: [ 1, 0, 0 ], from: 10, to: 100, windup: 0, sweep: 0.1, windupBack: 15 } );
	const r = v3(), t = v3();
	for ( const time of [ - 2 * h, - h, - h * 0.5, - 1e-9, 0, h ] ) {

		const st = sw.sample( time, 0.5, 1, r, t );
		assert.ok( Number.isFinite( st.angle ), `t=${time} angle=${st.angle}` );
		assert.ok( finite3( r ) && finite3( t ), `t=${time}` );

	}

	assert.equal( sw.angleAt( - h * 0.5 ), 10 );
	assert.equal( sw.sample( - h * 0.5, 0.5, 1, r, t ).sampling, true ); // 采样窗口前多一步照旧
	assert.equal( sw.phaseAt( - h * 0.5 ), 'windup' );
	assert.equal( sw.phaseAt( 0 ), 'sweep' );

} );

test( '零收尾（recover = 0）：收住后停在 to（overshoot 需要收尾时长），不出 NaN', () => {

	const sw = swingSampler( { from: - 30, to: 60, windup: 0.05, sweep: 0.1, recover: 0, overshoot: 12 } );
	const r = v3(), t = v3();
	for ( const time of [ 0.15, 0.15 + h * 0.5, 0.15 + h, 1 ] ) {

		const st = sw.sample( time, 0.2, 0.9, r, t );
		assert.ok( Number.isFinite( st.angle ) && finite3( r ) && finite3( t ), `t=${time}` );

	}

	assert.equal( sw.angleAt( 0.15 + h * 0.5 ), 60 );
	assert.equal( sw.angleAt( 5 ), 60 );
	assert.equal( sw.phaseAt( 0.151 ), 'done' );
	assert.equal( sw.sample( 0.15 + h * 0.5, 0, 1 ).sampling, true ); // 收住那一步照旧采
	assert.equal( sw.sample( 0.15 + h * 1.5, 0, 1 ).sampling, false ); // 没有收尾段：不继续采

} );

test( '起手、收尾都为 0，固定步驱动整条带子：细分后每个顶点都是有限数', () => {

	const sw = swingSampler( { center: [ 1, 2, 3 ], normal: [ 0.3, 1, 0.2 ], zero: [ 1, 0, 0 ], from: 0, to: 190, windup: 0, sweep: 0.18, recover: 0, windupBack: 20, overshoot: 8 } );
	const ring = new RibbonRing( 32 );
	const r = v3(), t = v3();
	for ( let k = - 3; k <= 20; k ++ ) {

		const time = k * h;
		if ( sw.sample( time, 0.3, 1.1, r, t ).sampling ) ring.push( r, t, time );

	}

	assert.ok( ring.count >= 11, 'samples ' + ring.count );
	const m = ribbonColumns( ring.count, 8 );
	const c = { root: new Float64Array( m * 3 ), tip: new Float64Array( m * 3 ), birth: new Float64Array( m ) };
	subdivideRibbon( ring, 8, c );
	assert.ok( [ ...c.root, ...c.tip, ...c.birth ].every( Number.isFinite ) );

} );

test( 'WebGL2 读帧缓冲同步：READ_FRAMEBUFFER 留在别处（异步读回）时对回缓存里当前画的那张；不是 WebGL 后端什么也不做', async () => {

	const { syncReadFramebuffer } = await import( '../../code/threejs/director-core.js' );
	const gl = { FRAMEBUFFER: 0x8d40, READ_FRAMEBUFFER: 0x8ca8, DRAW_FRAMEBUFFER: 0x8ca9, calls: [], bindFramebuffer( target, fb ) {

		this.calls.push( [ target, fb ] );

	} };
	const scene = { name: 'sceneFB' }, readback = { name: 'readbackFB' };
	const state = { currentBoundFramebuffers: { [ gl.FRAMEBUFFER ]: scene, [ gl.DRAW_FRAMEBUFFER ]: scene, [ gl.READ_FRAMEBUFFER ]: readback } };
	const backend = { isWebGLBackend: true, gl, state };
	assert.equal( syncReadFramebuffer( backend ), true );
	assert.deepEqual( gl.calls, [ [ gl.READ_FRAMEBUFFER, scene ] ] );
	assert.equal( state.currentBoundFramebuffers[ gl.READ_FRAMEBUFFER ], scene );
	// 读回结束时 three 把 READ 绑回 null（默认帧缓冲）：同样对回
	state.currentBoundFramebuffers[ gl.READ_FRAMEBUFFER ] = null;
	syncReadFramebuffer( backend );
	assert.deepEqual( gl.calls[ 1 ], [ gl.READ_FRAMEBUFFER, scene ] );
	// 缓存里 FRAMEBUFFER 是 null（画到画布）：READ 也对到 null
	state.currentBoundFramebuffers[ gl.FRAMEBUFFER ] = undefined;
	syncReadFramebuffer( backend );
	assert.deepEqual( gl.calls[ 2 ], [ gl.READ_FRAMEBUFFER, null ] );
	assert.equal( syncReadFramebuffer( { isWebGPUBackend: true } ), false );
	assert.equal( syncReadFramebuffer( null ), false );

} );
