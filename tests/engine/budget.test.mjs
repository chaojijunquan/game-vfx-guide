// 实验室预算 JSON 的组装（demo/engine/budget.js，纯函数）：p2-notes §8.6 第 2 条 ——
// 贴图清单、particles_note、duration_ms 不再写死，改为从配方 / Director 实读（lab.js 的 budgetJson() 只负责把实读数据交进来）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { effectEntry, particlesNote, buildBudgetJson } from '../../demo/engine/budget.js';

const fireball = () => ( {
	id: 'D1-fireball', start_ms: 0, flash_times_ms: [], post_passes: 0, particles: 76,
	group: { drawCalls: 7, drawCallsMax: 8 },
	defs: [ {
		id: 'fireball', tierMask: null,
		systems: [ { name: 'gather', baseRate: 60 }, { name: 'flame', spacing: 0.13 }, { name: 'embers', baseRate: 24 } ],
		meshes: [ 'core', 'shell', 'tongues', 'orbs', 'telegraph' ],
		textures: [ { key: 'radial:32:1.5:false', kb: 6 }, { key: 'star:64:4:22', kb: 22 } ],
		footprint: { emitters: 3, drawCalls: 7, drawCallsMax: 8 },
		life: { maxLifeS: 2.1, ends: 1 }, peakParticles: 76
	} ]
} );

const impact = () => ( {
	id: 'D1-impact', start_ms: 1125, flash_times_ms: [ 0 ], post_passes: 1, particles: 85,
	group: { drawCalls: 12, drawCallsMax: 14 },
	defs: [
		{ id: 'impact', tierMask: null, systems: [ { name: 'billows', baseBurst: 12, bursts: 5 }, { name: 'sparks', baseBurst: 14 } ], meshes: [ 'star', 'blast' ],
			textures: [ { key: 'star:64:4:22', kb: 22 }, { key: 'radial:16:1:false', kb: 2 } ],
			footprint: { emitters: 2, drawCalls: 6, drawCallsMax: 7 }, life: { maxLifeS: 2.0, ends: 1 }, peakParticles: 70 },
		{ id: 'scorch', tierMask: null, systems: [], meshes: [ 'char', 'glow' ], textures: [ { key: 'crack:256:{}', kb: 342 } ],
			footprint: { emitters: 0, drawCalls: 4, drawCallsMax: 4 }, life: { maxLifeS: 3.25, ends: 1 }, peakParticles: 0 },
		{ id: 'embers', tierMask: [ 'med', 'high' ], systems: [ { name: 'rise', baseRate: 12 } ], meshes: [],
			textures: [ { key: 'radial:16:1.3:false', kb: 2 } ],
			footprint: { emitters: 1, drawCalls: 1, drawCallsMax: 1 }, life: { maxLifeS: 2.2, ends: 1 }, peakParticles: 15 }
	]
} );

test( 'texture_kb：按配方实际用到的贴图去重相加（同一张贴图在几个子特效里只算一次）', () => {

	const e = effectEntry( impact(), 'high' );
	assert.equal( e.texture_kb, 22 + 2 + 342 + 2 );
	const f = effectEntry( fireball(), 'high' );
	assert.equal( f.texture_kb, 28 );

} );

test( '当前档不出的子特效（tierMask）不计贴图、发射器与时长', () => {

	const low = effectEntry( impact(), 'low' );
	assert.equal( low.texture_kb, 22 + 2 + 342 );
	assert.equal( low.emitters, 2 );
	const high = effectEntry( impact(), 'high' );
	assert.equal( high.emitters, 3 );

} );

test( 'duration_ms：实测寿命（spawn 到回收）的最大值；没量到寿命就不写这个字段（预算脚本记缺失），不回退到写死的数', () => {

	assert.equal( effectEntry( impact(), 'high' ).duration_ms, 3250 );
	assert.equal( effectEntry( fireball(), 'high' ).duration_ms, 2100 );
	const p = fireball();
	p.defs[ 0 ].life = { maxLifeS: 0, ends: 0 };
	assert.equal( 'duration_ms' in effectEntry( p, 'high' ), false );

} );

test( 'draw_calls：整段实际画出的峰值（档位与可见性都算进去），不是结构上限', () => {

	assert.equal( effectEntry( impact(), 'high' ).draw_calls, 12 );
	assert.equal( effectEntry( fireball(), 'high' ).draw_calls, 7 );

} );

test( 'particles_note：由各子特效的系统名、发射参数和峰值拼出来，配方换了系统说明跟着变', () => {

	const n = particlesNote( [ fireball(), impact() ], 'high' );
	for ( const s of [ 'D1-fireball', 'D1-impact', 'gather', 'flame', 'billows', 'sparks', 'scorch', '纯网格', 'embers', 'med / high' ] ) assert.ok( n.includes( s ), `缺 ${s}：${n}` );
	const p = impact();
	p.defs[ 0 ].systems.push( { name: 'shards', baseBurst: 6 } );
	assert.ok( particlesNote( [ p ], 'high' ).includes( 'shards' ) );

} );

test( 'buildBudgetJson：结构与 vfx_budget_check.py 的输入一致，_meta 带贴图清单与说明', () => {

	const j = buildBudgetJson( {
		platform: 'pc', tier: 'high', effects: [ fireball(), impact() ],
		scene: { peak_concurrent_effects: 4, global_particles: 141, frame_draw_calls: 38 },
		accessibility: { reduced_flash: true, reduced_motion: true },
		meta: { backend: 'WebGPU' }
	} );
	assert.equal( j.platform, 'pc' );
	assert.equal( j.tier, 'high' );
	assert.equal( j.effects.length, 2 );
	assert.equal( j.effects[ 1 ].start_ms, 1125 );
	assert.deepEqual( j.effects[ 1 ].flash_times_ms, [ 0 ] );
	assert.equal( j._meta.backend, 'WebGPU' );
	assert.ok( j._meta.particles_note.includes( 'billows' ) );
	assert.deepEqual( j._meta.textures[ 'D1-impact' ].map( ( t ) => t.key ).sort(), [ 'crack:256:{}', 'radial:16:1.3:false', 'radial:16:1:false', 'star:64:4:22' ] );
	assert.ok( /draw/.test( j._meta.draw_calls ) );

} );

test( 'lab.js 的 budgetJson() 里不再写死贴图清单、particles_note、duration_ms', () => {

	const src = readFileSync( fileURLToPath( new URL( '../../demo/engine/lab.js', import.meta.url ) ), 'utf8' );
	assert.equal( /duration_ms:\s*\d/.test( src ), false, 'duration_ms 写死了数字' );
	assert.equal( /hitMs\s*\+\s*1000/.test( src ), false, 'duration_ms 用 hitMs + 1000 估' );
	assert.equal( /particles_note:\s*'/.test( src ), false, 'particles_note 写死了字符串' );
	assert.equal( /texKB\(\s*\[/.test( src ), false, '贴图清单手写' );

} );
