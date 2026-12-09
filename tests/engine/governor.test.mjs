// governor.js 的纯逻辑测试：按帧耗时自动升降档，带滞回，不来回抖。
// 规则出处：source-notes/skill-content-plan.md §2.3 runtime-governor（帧预算 1/58 s、EMA 0.12、
// 持续 1 s 超 1.2 倍降档、2 s 内 >4% 掉 vsync 降档、低于 1.05 倍持续 3 s 升档、忽略单个长帧）与 §3.3。
import test from 'node:test';
import assert from 'node:assert/strict';
import { TierGovernor, GOVERNOR_DEFAULTS, TIERS } from '../../code/threejs/governor.js';

// 以固定帧耗时喂 seconds 秒，返回期间发生的切换记录
function feed( gov, frameMs, seconds ) {

	const changes = [];
	let t = 0;
	while ( t < seconds * 1000 ) {

		const c = gov.sample( frameMs );
		if ( c ) changes.push( c );
		t += frameMs;

	}

	return changes;

}

test( '默认常量与设计书一致', () => {

	assert.equal( GOVERNOR_DEFAULTS.budgetMs, 1000 / 58 );
	assert.equal( GOVERNOR_DEFAULTS.emaAlpha, 0.12 );
	assert.equal( GOVERNOR_DEFAULTS.downRatio, 1.2 );
	assert.equal( GOVERNOR_DEFAULTS.downHoldS, 1 );
	assert.equal( GOVERNOR_DEFAULTS.upRatio, 1.05 );
	assert.equal( GOVERNOR_DEFAULTS.upHoldS, 3 );
	assert.equal( GOVERNOR_DEFAULTS.vsyncMissRatio, 0.04 );
	assert.equal( GOVERNOR_DEFAULTS.vsyncWindowS, 2 );
	assert.deepEqual( TIERS, [ 'low', 'med', 'high' ] );

} );

test( '60 fps 稳定帧：high 档不变', () => {

	const gov = new TierGovernor( { tier: 'high' } );
	assert.deepEqual( feed( gov, 1000 / 60, 10 ), [] );
	assert.equal( gov.tier, 'high' );

} );

test( '持续超预算降档：33 ms 帧 2 s 内从 high 降到 med，继续超载再降到 low', () => {

	const gov = new TierGovernor( { tier: 'high' } );
	const first = feed( gov, 33, 2 );
	assert.equal( first.length, 1 );
	assert.deepEqual( [ first[ 0 ].from, first[ 0 ].to ], [ 'high', 'med' ] );
	assert.ok( typeof first[ 0 ].reason === 'string' && first[ 0 ].reason.length > 0 );
	feed( gov, 33, 6 );
	assert.equal( gov.tier, 'low' );
	// 已到最低档，不再继续「降」
	assert.deepEqual( feed( gov, 33, 5 ), [] );

} );

test( '恢复后升档：低于 1.05 倍预算持续 3 s 升一档，最终回到 high', () => {

	const gov = new TierGovernor( { tier: 'low' } );
	const early = feed( gov, 10, 2.5 );
	assert.deepEqual( early, [], '不到 3 s 不升档' );
	const ups = feed( gov, 10, 12 );
	assert.deepEqual( ups.map( ( c ) => c.to ), [ 'med', 'high' ] );
	assert.equal( gov.tier, 'high' );

} );

test( '抖动输入不反复切换：16 / 24 ms 交替（EMA 落在 1.05–1.2 倍之间）10 s 内零切换', () => {

	const gov = new TierGovernor( { tier: 'med' } );
	let changes = 0;
	for ( let i = 0; i < 500; i ++ ) if ( gov.sample( i % 2 ? 24 : 16 ) ) changes ++;
	assert.equal( changes, 0 );
	assert.equal( gov.tier, 'med' );

} );

test( '抖动输入不反复切换：重载 / 轻载每 0.8 s 交替 20 s，只降不升（不来回抖），最多 2 次', () => {

	const gov = new TierGovernor( { tier: 'high' } );
	const changes = [];
	for ( let k = 0; k < 13; k ++ ) {

		changes.push( ...feed( gov, 40, 0.8 ) );
		changes.push( ...feed( gov, 10, 0.8 ) );

	}

	assert.ok( changes.length <= 2, JSON.stringify( changes ) );
	assert.ok( changes.every( ( c ) => TIERS.indexOf( c.to ) < TIERS.indexOf( c.from ) ), '出现了升档：' + JSON.stringify( changes ) );

} );

test( '忽略单个长帧（编译、切页签）：单个 500 ms 帧不降档', () => {

	const gov = new TierGovernor( { tier: 'high' } );
	feed( gov, 1000 / 60, 1 );
	assert.equal( gov.sample( 500 ), null );
	assert.deepEqual( feed( gov, 1000 / 60, 3 ), [] );
	assert.equal( gov.tier, 'high' );

} );

test( 'reset：清空滤波器与计时，档位可指定', () => {

	const gov = new TierGovernor( { tier: 'high' } );
	feed( gov, 33, 0.9 );
	gov.reset( 'med' );
	assert.equal( gov.tier, 'med' );
	assert.equal( gov.ema, null );
	assert.deepEqual( feed( gov, 1000 / 60, 0.5 ), [] );

} );
