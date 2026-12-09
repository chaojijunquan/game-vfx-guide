// director-core.js（VFXDirector 不依赖 three 的池与调度内核）测试：
// 优先级淘汰、每预设池上限、maxActive、粒子封顶、档位乘子 1 / 0.6 / 0.3、tierMask、闪光限流、全屏弱提亮守卫。
// 口径：source-notes/skill-content-plan.md §2.2 director-design ③ ⑧ ⑨、§3.1、§3.3、§7 第 1 条。
import test from 'node:test';
import assert from 'node:assert/strict';
import { PoolKernel, FlashLimiter, PulseGuard, TIER_MULT, PRIORITY } from '../../code/threejs/director-core.js';

function kernel( maxActive ) {

	const k = new PoolKernel( { maxActive } );
	k.define( { id: 'amb', priority: PRIORITY.ambient } );
	k.define( { id: 'status', priority: PRIORITY.status } );
	k.define( { id: 'proj', priority: PRIORITY.projectile } );
	k.define( { id: 'hit', priority: PRIORITY.hit } );
	return k;

}

test( '常量：优先级 3 命中 > 2 投射物 > 1 状态 > 0 环境；档位乘子 1 / 0.6 / 0.3', () => {

	assert.deepEqual( PRIORITY, { ambient: 0, status: 1, projectile: 2, hit: 3 } );
	assert.deepEqual( TIER_MULT, { high: 1, med: 0.6, low: 0.3 } );

} );

test( '满额时淘汰优先级最低的实例', () => {

	const k = kernel( 3 );
	const a = k.acquire( 'amb', 0 ).slot;
	k.acquire( 'status', 1 );
	k.acquire( 'proj', 2 );
	const r = k.acquire( 'hit', 3 );
	assert.ok( r.slot );
	assert.deepEqual( r.evicted, [ a ] );
	assert.equal( a.active, false );
	assert.equal( k.activeCount, 3 );
	// 现在是 status / proj / hit；再来一个投射物 → 淘汰 status
	const r2 = k.acquire( 'proj', 4 );
	assert.equal( r2.evicted.length, 1 );
	assert.equal( r2.evicted[ 0 ].id, 'status' );

} );

test( '同为最低优先级时淘汰最旧的', () => {

	const k = kernel( 3 );
	const old = k.acquire( 'amb', 1 ).slot;
	k.acquire( 'amb', 2 );
	k.acquire( 'proj', 3 );
	const r = k.acquire( 'hit', 4 );
	assert.deepEqual( r.evicted, [ old ] );

} );

test( '没有更低优先级可淘汰时：非命中类被拒并计数', () => {

	const k = kernel( 2 );
	k.acquire( 'proj', 0 );
	k.acquire( 'hit', 1 );
	const r = k.acquire( 'amb', 2 );
	assert.equal( r.slot, null );
	assert.equal( r.reason, 'full' );
	assert.equal( k.stats.rejected, 1 );
	assert.equal( k.activeCount, 2 );

} );

test( '命中类不被拒：全是命中时淘汰最旧的命中', () => {

	const k = kernel( 2 );
	const h1 = k.acquire( 'hit', 0 ).slot;
	k.acquire( 'hit', 1 );
	const r = k.acquire( 'hit', 2 );
	assert.ok( r.slot );
	assert.deepEqual( r.evicted, [ h1 ] );
	assert.equal( k.stats.rejected, 0 );
	assert.equal( k.stats.evicted, 1 );

} );

test( '每预设池上限：同一预设超过 maxPool 时回收它自己最旧的实例', () => {

	const k = new PoolKernel( { maxActive: 128 } );
	k.define( { id: 'spark', priority: 3, maxPool: 2 } );
	const s1 = k.acquire( 'spark', 0 ).slot;
	k.acquire( 'spark', 1 );
	const r = k.acquire( 'spark', 2 );
	assert.deepEqual( r.evicted, [ s1 ] );
	assert.equal( k.countOf( 'spark' ), 2 );
	// 默认 maxPool 是 8（plume maxPoolPer）
	k.define( { id: 'x', priority: 0 } );
	assert.equal( k.defs.get( 'x' ).maxPool, 8 );

} );

test( 'maxActive：任何时候在场实例数都不超过上限；release 后可再用', () => {

	const k = kernel( 4 );
	for ( let i = 0; i < 50; i ++ ) {

		k.acquire( [ 'amb', 'status', 'proj', 'hit' ][ i % 4 ], i );
		assert.ok( k.activeCount <= 4 );

	}

	for ( const s of [ ...k.active() ] ) k.release( s );
	assert.equal( k.activeCount, 0 );
	assert.ok( k.acquire( 'amb', 99 ).slot );

} );

test( 'tierMask：当前档不在 tierMask 里时不创建（reason = tier）', () => {

	const k = new PoolKernel( { maxActive: 8 } );
	k.define( { id: 'embers', priority: 0, tierMask: [ 'med', 'high' ] } );
	k.setTier( 'low' );
	const r = k.acquire( 'embers', 0 );
	assert.equal( r.slot, null );
	assert.equal( r.reason, 'tier' );
	k.setTier( 'med' );
	assert.ok( k.acquire( 'embers', 1 ).slot );

} );

test( '档位乘子作用到每实例粒子上限：600 → 600 / 360 / 180', () => {

	const k = new PoolKernel( { maxActive: 8 } );
	k.define( { id: 'fire', priority: 2, maxParticles: 600 } );
	const s = k.acquire( 'fire', 0 ).slot;
	const caps = [ 'high', 'med', 'low' ].map( ( t ) => { k.setTier( t ); return k.particleCap( s ); } );
	assert.deepEqual( caps, [ 600, 360, 180 ] );

} );

test( '粒子封顶：在场粒子达到上限时发射乘子归零并计溢出（three.quarks 自己不封顶）', () => {

	const k = new PoolKernel( { maxActive: 8 } );
	k.define( { id: 'fire', priority: 2, maxParticles: 100 } );
	k.setTier( 'med' );
	const s = k.acquire( 'fire', 0 ).slot;
	assert.equal( k.emissionScale( s, 10, 10 ), 0.6 );
	assert.equal( k.emissionScale( s, 60, 60 ), 0 );
	assert.equal( k.emissionScale( s, 70, 70 ), 0 );
	assert.equal( k.stats.overflow, 2 );

} );

test( '全局粒子上限：超过时非命中类停发，命中类在自己的上限内照发', () => {

	const k = new PoolKernel( { maxActive: 8, globalParticles: { high: 100, med: 60, low: 30 } } );
	k.define( { id: 'amb', priority: 0, maxParticles: 500 } );
	k.define( { id: 'hit', priority: 3, maxParticles: 500 } );
	const a = k.acquire( 'amb', 0 ).slot, h = k.acquire( 'hit', 1 ).slot;
	assert.equal( k.globalParticleCap, 100 );
	assert.equal( k.emissionScale( a, 50, 120 ), 0 );
	assert.equal( k.emissionScale( h, 50, 120 ), 1 );
	k.setTier( 'low' );
	assert.equal( k.globalParticleCap, 30 );

} );

test( '闪光限流：任意 1 秒闭区间内最多 3 次，被拒的不计数', () => {

	const f = new FlashLimiter();
	assert.equal( f.request( 0, 1 ), 1 );
	assert.equal( f.request( 0.2, 1 ), 1 );
	assert.equal( f.request( 0.4, 0.5 ), 0.5 );
	assert.equal( f.request( 0.6, 1 ), 0, '第 4 次被拒' );
	assert.equal( f.request( 1.0, 1 ), 0, '闭区间：t=0 与 t=1.0 同窗' );
	assert.equal( f.count( 1.0 ), 3 );
	assert.equal( f.request( 1.01, 1 ), 1, 't=0 出窗后放行' );
	assert.equal( f.stats.denied, 2 );

} );

test( '闪光限流：减闪模式下强度封顶 0.15，次数规则不变；强度夹到 [0, 1]', () => {

	const f = new FlashLimiter();
	assert.equal( f.request( 0, 1, { reducedFlash: true } ), 0.15 );
	assert.equal( f.request( 0.1, 0.1, { reducedFlash: true } ), 0.1 );
	assert.equal( f.request( 0.2, 3 ), 1 );
	assert.equal( f.request( 0.3, 1, { reducedFlash: true } ), 0 );

} );

test( '全屏弱提亮守卫：Δ 夹到 0.08（留余量）、每秒 <= 3 次、减闪模式直接拒绝', () => {

	const g = new PulseGuard();
	assert.equal( g.request( 0, 0.06 ), 0.06 );
	assert.equal( g.request( 0.1, 0.2 ), 0.08, 'Δ >= 0.10 的请求被压到 0.08' );
	assert.equal( g.request( 0.2, 0.05 ), 0.05 );
	assert.equal( g.request( 0.3, 0.05 ), 0, '第 4 次被拒' );
	assert.equal( g.request( 1.21, 0.05 ), 0.05 );
	assert.equal( g.request( 1.5, 0.05, { reducedFlash: true } ), 0 );
	assert.equal( g.request( 3, 0, {} ), 0 );

} );
