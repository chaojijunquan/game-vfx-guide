// draw call 足迹（director-core.js 的纯逻辑；p2-notes §8.9 第 11 条）：
//   单特效的 draw call 要反映档位与可见性 —— 只数这一步真会画的网格与有在场粒子的批，取整段峰值；
//   结构上限（网格数 + 批数）另给 drawCallsMax。多个实例共用一个批时整帧只画一次（mergeFootprints 去重）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawCallFootprint, mergeFootprints, EffectLog } from '../../code/threejs/director-core.js';

const inst = ( o = {} ) => Object.assign( {
	active: true,
	meshes: [ { visible: true }, { visible: true }, { visible: false } ],
	systems: [ { batch: 0, visible: true, particles: 10 }, { batch: 1, visible: true, particles: 0 } ]
}, o );

test( '结构上限 = 网格数 + 批数；实际 = 可见网格 + 有在场粒子的批', () => {

	const f = drawCallFootprint( inst() );
	assert.equal( f.meshes, 3 );
	assert.equal( f.batches, 2 );
	assert.equal( f.drawCallsMax, 5 );
	assert.equal( f.liveMeshes, 2 );
	assert.equal( f.liveBatches, 1 );
	assert.equal( f.drawCalls, 3 );
	assert.deepEqual( f.batchIds, [ 0 ] );

} );

test( '随档位变化：配方在 low 档把两个网格关掉，实际 draw call 跟着降，结构上限不变', () => {

	const high = drawCallFootprint( inst( { meshes: [ { visible: true }, { visible: true }, { visible: true } ] } ) );
	const low = drawCallFootprint( inst( { meshes: [ { visible: true }, { visible: false }, { visible: false } ] } ) );
	assert.equal( high.drawCalls, 4 );
	assert.equal( low.drawCalls, 2 );
	assert.equal( high.drawCallsMax, low.drawCallsMax );

} );

test( '随可见性变化：实例不在场（回池）时 0；发射器隐藏的系统不算；几何体画 0 个的网格不算', () => {

	assert.equal( drawCallFootprint( inst( { active: false } ) ).drawCalls, 0 );
	const f = drawCallFootprint( inst( {
		meshes: [ { visible: true, drawn: false }, { visible: true } ],
		systems: [ { batch: 0, visible: false, particles: 10 }, { batch: 1, visible: true, particles: 3 } ]
	} ) );
	assert.equal( f.liveMeshes, 1 );
	assert.deepEqual( f.batchIds, [ 1 ] );
	assert.equal( f.drawCalls, 2 );

} );

test( '同一实例两个系统在同一个批里：批只算一次；没进批的系统不算', () => {

	const f = drawCallFootprint( inst( { meshes: [], systems: [
		{ batch: 4, visible: true, particles: 2 }, { batch: 4, visible: true, particles: 5 }, { batch: undefined, visible: true, particles: 9 }
	] } ) );
	assert.equal( f.batches, 1 );
	assert.equal( f.drawCalls, 1 );

} );

test( 'mergeFootprints：多个实例共用一个批时整帧只画一次，各自之和会多算', () => {

	const a = drawCallFootprint( inst( { meshes: [ { visible: true } ], systems: [ { batch: 2, visible: true, particles: 1 } ] } ) );
	const b = drawCallFootprint( inst( { meshes: [ { visible: true } ], systems: [ { batch: 2, visible: true, particles: 4 }, { batch: 3, visible: true, particles: 1 } ] } ) );
	const m = mergeFootprints( [ a, b ] );
	assert.equal( a.drawCalls + b.drawCalls, 5 );
	assert.equal( m.liveMeshes, 2 );
	assert.equal( m.liveBatches, 2 );
	assert.equal( m.drawCalls, 4 );
	assert.deepEqual( m.batchIds, [ 2, 3 ] );
	assert.equal( mergeFootprints( [] ).drawCalls, 0 );

} );

test( 'EffectLog：draw call 取峰值并记下当时的档位与时刻；寿命按回收时记最大值；reset 清空', () => {

	const log = new EffectLog();
	log.frame( 'impact', { drawCalls: 3 }, 'high', 1.0 );
	log.frame( 'impact', { drawCalls: 9 }, 'high', 1.2 );
	log.frame( 'impact', { drawCalls: 4 }, 'high', 1.4 );
	log.spawn( 'impact', 1.0 );
	log.end( 'impact', 2.5 );
	log.spawn( 'impact', 4.6 );
	log.end( 'impact', 2.4 );
	const g = log.get( 'impact' );
	assert.equal( g.drawCalls, 9 );
	assert.equal( g.drawCallsAt, 1.2 );
	assert.equal( g.tier, 'high' );
	assert.equal( g.maxLifeS, 2.5 );
	assert.equal( g.lastLifeS, 2.4 );
	assert.equal( g.ends, 2 );
	assert.equal( g.spawns, 2 );
	assert.equal( log.get( 'nope' ), null );
	log.reset();
	assert.equal( log.get( 'impact' ), null );

} );
