// D6「预警法阵 → 陨石」（ART-D6）的纯函数与实例测试：
//   节拍表压缩（预警到命中 >= 1.4 s、N12 / N3 / N7 时长窗）、预警红与火的明度差、细线折亮度、冲击壳 r ∝ x^0.4 与 (1 − x)³、贴地环停在预警圈上、
//   一发两份闪光额度（全放行才放行；连放 1 秒最多放行 1 发完整的）、compute 只在 high + WebGPU、连放间隔夹取；
//   真建实例（Node 里的 VFXDirector，three / three.quarks 走 demo/vendor）：scale ≠ 1 时环前沿 = 半径 × scale、每个实例自己的 GPU 资源、
//   被限流的一发不点灯不放余烬、命中只发一次 hit 事件；示范清单里 D6 已启用；d6.budget.json 的硬读数。
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const VENDOR = join( ROOT, 'demo', 'vendor' );
const MAP = {
	'three': 'three/build/three.webgpu.js',
	'three/webgpu': 'three/build/three.webgpu.js',
	'three/tsl': 'three/build/three.tsl.js',
	'three.quarks': 'three.quarks/dist/three.quarks.esm.js',
	'three.quarks/webgpu': 'three.quarks/dist/three.quarks.webgpu.esm.js',
	'quarks.core': 'quarks.core/dist/quarks.core.esm.js'
};
registerHooks( {
	resolve( spec, ctx, next ) {

		if ( MAP[ spec ] ) return { url: pathToFileURL( join( VENDOR, MAP[ spec ] ) ).href, format: 'module', shortCircuit: true };
		if ( spec.startsWith( 'three/addons/' ) ) return { url: pathToFileURL( join( VENDOR, 'three', 'examples', 'jsm', spec.slice( 13 ) ) ).href, format: 'module', shortCircuit: true };
		return next( spec, ctx );

	}
} );

const imp = ( p ) => import( pathToFileURL( join( ROOT, p ) ).href );
const THREE = await import( 'three/webgpu' );
const { VFXDirector } = await imp( 'code/threejs/director.js' );
const { FlashLimiter } = await imp( 'code/threejs/director-core.js' );
const { loadAtlasSet } = await imp( 'code/threejs/atlas.js' );
const MC = await imp( 'code/threejs/recipes/meteor-core.js' );
const M12 = await imp( 'code/threejs/recipes/M12-telegraph.js' );
const C13 = await imp( 'code/threejs/recipes/C13-meteor.js' );

const fileFetch = async ( url ) => {

	const buf = readFileSync( fileURLToPath( url ) );
	return { ok: true, status: 200, json: async () => JSON.parse( buf.toString( 'utf8' ) ), arrayBuffer: async () => buf.buffer.slice( buf.byteOffset, buf.byteOffset + buf.byteLength ) };

};

const TEX_URL = pathToFileURL( join( ROOT, 'demo', 'assets', 'vfx-tex' ) + '/' ).href;
const FAKE_RENDERER = { backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace };
const N = { N12: [ 0.8, 1.8 ], N3: [ 2.0, 3.4 ], N7: [ 3.6, 6.5 ] };
const near = ( a, b, e = 1e-9 ) => Math.abs( a - b ) <= e;

test( '节拍表：原表 { 0.5, 1.5, 1.9, 3.3, 4.6, 8.4 } 压到 3.6 s；预警到命中 >= 1.4 s 且在 N12 窗里；sight → hit 1.45 s；命中后 2.0 s（N3）；命中在总长 40–60%（N7）', () => {

	const B = MC.METEOR_BEATS, S = MC.METEOR_SOURCE_BEATS;
	assert.equal( B.end, 3.6 );
	for ( const k of [ 'rise', 'call', 'sight', 'hit', 'land', 'end' ] ) assert.ok( near( MC.compressBeat( S[ k ] ), B[ k ] ), k );
	let prev = - 1;
	for ( let t = 0; t <= 8.4; t += 0.05 ) {

		const v = MC.compressBeat( t );
		assert.ok( v >= prev - 1e-12, '单调' );
		prev = v;

	}

	const lead = B.hit - MC.warnReadableAt();
	assert.ok( lead >= 1.4 && lead >= N.N12[ 0 ] && lead <= N.N12[ 1 ], `预警到命中 ${lead}` );
	assert.ok( near( B.hit - B.sight, 1.45, 1e-9 ) && near( MC.METEOR_FLIGHT.flight, 1.45, 1e-9 ) );
	const after = B.end - B.hit;
	assert.ok( after >= N.N3[ 0 ] && after <= N.N3[ 1 ] );
	assert.ok( near( MC.METEOR_IMPACT.life, after ) );
	assert.ok( B.end >= N.N7[ 0 ] && B.end <= N.N7[ 1 ] );
	const share = B.hit / B.end;
	assert.ok( share >= 0.4 && share <= 0.6 );
	// 外圈 0.12 s 画完、过半在 0.025 s；倒计时 call → hit 线性推到外圈
	assert.ok( near( MC.ringReveal( B.call ), 1 ) && MC.ringReveal( MC.warnReadableAt() ) >= MC.SIGIL.ring.readable - 1e-9 );
	assert.equal( MC.countdown( B.call ), 0 );
	assert.equal( MC.countdown( B.hit ), 1 );
	assert.ok( near( MC.countdown( ( B.call + B.hit ) / 2 ), 0.5, 1e-9 ) );
	// 外圈呼吸 <= 2 Hz；命中前 preFade 秒起淡、命中那一刻淡完
	assert.ok( MC.SIGIL.pulse.hz <= 2 );
	assert.equal( MC.sigilFade( B.hit - MC.SIGIL.preFade - 1e-6 ), 1 );
	assert.ok( MC.sigilFade( B.hit - MC.SIGIL.preFade / 2 ) > 0.4 );
	assert.equal( MC.sigilFade( B.hit + MC.SIGIL.burn ), 0 );

} );

test( '预警红和火的主色（#b3200a）明度差 >= 30%；暗衬比两者都暗', () => {

	const Lw = MC.lightnessL( MC.WARN_RED ), Lf = MC.lightnessL( 0xb3200a ), Ld = MC.lightnessL( MC.WARN_DARK );
	assert.ok( ( Lw - Lf ) / Lf >= 0.3, `L* ${Lw} vs ${Lf}` );
	assert.ok( Ld < Lf && Ld < 10 );

} );

test( '细线 >= 0.6 px：不足的画成 0.6 px、亮度按比例折；够宽的不动', () => {

	assert.deepEqual( MC.lineFold( 2 ), { width: 2, gain: 1 } );
	const f = MC.lineFold( 0.3 );
	assert.equal( f.width, 0.6 );
	assert.ok( near( f.gain, 0.5 ) );
	assert.equal( MC.SIGIL.minPx, 0.6 );

} );

test( '冲击壳：r = r0 + (r1 − r0)·x^0.4（快出慢停）、自发光 (1 − x)³；贴地环同一条曲线，最后停在预警圈上（范围 = 判定）', () => {

	const I = MC.METEOR_IMPACT, life = I.shell.life;
	for ( const x of [ 0.1, 0.25, 0.5, 0.9 ] ) {

		const r = MC.shellRadius( x * life );
		assert.ok( near( r, I.shell.r0 + ( I.shell.r1 - I.shell.r0 ) * Math.pow( x, 0.4 ), 1e-9 ) );
		assert.ok( near( MC.shellGlow( x * life ), Math.pow( 1 - x, 3 ), 1e-9 ) );

	}

	// 前 20% 时间走完一半以上的半径（x^0.4：0.2^0.4 = 0.525）
	assert.ok( ( MC.shellRadius( 0.2 * life ) - I.shell.r0 ) / ( I.shell.r1 - I.shell.r0 ) > 0.5 );
	assert.equal( MC.shellGlow( life ), 0 );
	assert.ok( near( MC.groundRingRadius( life ), MC.SIGIL.radius, 1e-9 ) && near( I.shell.r1, MC.SIGIL.radius ) );
	assert.ok( near( MC.groundRingRadius( life * 2 ), MC.SIGIL.radius, 1e-9 ) );
	assert.equal( MC.groundRingFade( I.ring.life ), 0 );
	assert.ok( MC.groundRingWidth( 0 ) > MC.groundRingWidth( I.ring.life * 0.99 ) );

} );

test( '闪光额度：一发按 2 份申请、全放行才放行；连放每 0.3 s 一发时任意 1 秒最多放行 1 发完整的', () => {

	assert.equal( MC.METEOR_FLASH_UNITS, 2 );
	const lim = new FlashLimiter();
	let t = 0;
	const req = ( x ) => lim.request( t, x );
	const granted = [];
	for ( let i = 0; i < 14; i ++, t = + ( i * 0.3 ).toFixed( 6 ) ) {

		const k = MC.requestFlashUnits( req );
		assert.ok( k === 0 || k === 1 );
		if ( k > 0 ) granted.push( t );

	}

	assert.ok( granted.length >= 3 );
	for ( let i = 1; i < granted.length; i ++ ) assert.ok( granted[ i ] - granted[ i - 1 ] > 1 - 1e-9, `放行间隔 ${granted}` );
	// 减闪：放行系数封顶 0.15
	const lr = new FlashLimiter();
	assert.equal( MC.requestFlashUnits( ( x ) => lr.request( 0, x, { reducedFlash: true } ) ), 0.15 );

} );

test( 'compute 击飞只在 high + WebGPU + 渲染器能 compute；连放间隔夹到 [0.25, 4]', () => {

	const R = { compute() {} };
	assert.equal( MC.useCompute( 'high', 'WebGPU', R ), true );
	assert.equal( MC.useCompute( 'high', 'WebGL2', R ), false );
	assert.equal( MC.useCompute( 'med', 'WebGPU', R ), false );
	assert.equal( MC.useCompute( 'high', 'WebGPU', {} ), false );
	assert.equal( MC.meteorGap( null ), 0 );
	assert.equal( MC.meteorGap( 'x' ), 0 );
	assert.equal( MC.meteorGap( '0.1' ), 0.25 );
	assert.equal( MC.meteorGap( '9' ), 4 );
	assert.equal( MC.meteorGap( '0.3' ), 0.3 );
	assert.equal( MC.meteorTier( 'low' ).shell, false );
	assert.equal( MC.meteorTier( 'nope' ), MC.METEOR_TIERS.high );

} );

async function makeDirector( tier = 'high' ) {

	await loadAtlasSet( TEX_URL, { tier, fetch: fileFetch } );
	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( - 0.7, 2, 3.9 );
	camera.lookAt( 4.3, 1, 0 );
	camera.updateMatrixWorld();
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 1 } );
	d.register( M12.telegraphDef( { id: 'sigil' } ) );
	d.register( C13.meteorImpactDef( { id: 'impact' } ) );
	d.register( C13.meteorDef( { id: 'meteor', impact: 'impact' } ) );
	return d;

}

const instOf = ( d, h ) => d._all.find( ( i ) => i.handle === h );

test( '实例：scale 1.5 时贴地环前沿 = 半径 × scale；命中只发一次 hit（role meteor）；冲击继承陨石申请到的放行系数', async () => {

	const d = await makeDirector( 'high' );
	const hits = [];
	d.on( 'hit', ( e ) => hits.push( { role: e.role, source: e.source, t: e.t } ) );
	const S = 1.5, pos = new THREE.Vector3( 4, 0, - 0.5 );
	const sg = d.spawn( 'sigil', { position: pos, floorY: 0, hitAt: 1.45 } );
	const mh = d.spawn( 'meteor', { position: pos, from: pos.clone().add( new THREE.Vector3( 20, 8, - 15 ) ), flight: 1.45, floorY: 0, scale: S, telegraph: sg } );
	const m = instOf( d, mh ), s = instOf( d, sg );
	assert.equal( m.flash, 1 );
	assert.equal( s.glowK, 1 );
	let imp = null, checked = 0;
	for ( let k = 0; k < 400; k ++ ) {

		d.tick( 1 / 120 );
		imp = imp || d._all.find( ( i ) => i.def.id === 'impact' && i.slot );
		if ( imp && imp.slot && imp.t > 0 && imp.t < MC.METEOR_IMPACT.shell.life ) {

			assert.ok( near( imp.U.ringR.value, MC.groundRingRadius( imp.t ) * S, 1e-6 ) );
			checked ++;

		}

	}

	assert.ok( imp, '落地生成了冲击' );
	assert.ok( checked > 20 );
	assert.equal( imp.flash, 1 );
	assert.equal( imp.scale, S );
	const mh2 = hits.filter( ( h ) => h.source === 'meteor' );
	assert.equal( mh2.length, 1 );
	assert.equal( mh2[ 0 ].role, 'meteor' );
	assert.equal( imp.useKnock, false, '假渲染器没有 compute：走 quarks 爆散' );
	assert.ok( imp.debris, 'quarks 爆散建了' );

} );

test( '实例：被限流的一发（1 秒里额度已用完）陨石不点灯、法阵不亮光照预告，冲击放行 0、不点灯、不放余烬和碎屑', async () => {

	const d = await makeDirector( 'high' );
	for ( let i = 0; i < 3; i ++ ) d.requestFlash( 1 ); // 把这 1 秒的 3 个名额用掉
	const pos = new THREE.Vector3( 4, 0, - 0.5 );
	const sg = d.spawn( 'sigil', { position: pos, floorY: 0, hitAt: 0.5 } );
	const mh = d.spawn( 'meteor', { position: pos, from: pos.clone().add( new THREE.Vector3( 6, 4, - 4 ) ), flight: 0.5, floorY: 0, telegraph: sg } );
	const m = instOf( d, mh ), s = instOf( d, sg );
	assert.equal( m.flash, 0 );
	assert.equal( m.light, null );
	assert.equal( s.glowK, 0 );
	let imp = null, emberPeak = 0, debrisPeak = 0;
	for ( let k = 0; k < 200; k ++ ) {

		d.tick( 1 / 120 );
		assert.equal( s.U.glow.value, 0 );
		imp = imp || d._all.find( ( i ) => i.def.id === 'impact' && i.slot );
		if ( imp && imp.slot ) {

			if ( imp.embers ) emberPeak = Math.max( emberPeak, imp.embers.ps.particleNum );
			if ( imp.debris ) debrisPeak = Math.max( debrisPeak, imp.debris.ps.particleNum );
			assert.equal( imp.U.flash.value, 0 );
			assert.equal( imp.U.warm.value, 0 );
			assert.equal( imp.SU.hot.value, 0 );

		}

	}

	assert.ok( imp );
	assert.equal( imp.flash, 0 );
	assert.equal( imp.light, null );
	assert.equal( emberPeak, 0 );
	assert.equal( debrisPeak, 0 );

} );

test( '整招一次申请：法阵按 1 + METEOR_FLASH_UNITS 份申请（全给才放行），陨石、冲击沿用法阵的放行系数；被拒的一发法阵暗画、冲击哑火（不出贴地环 / 扬尘 / 冲击壳）', async () => {

	const d = await makeDirector( 'high' );
	const pos = new THREE.Vector3( 4, 0, - 0.5 );
	const from = pos.clone().add( new THREE.Vector3( 6, 4, - 4 ) );
	const units = 1 + MC.METEOR_FLASH_UNITS;
	// 第一发：额度够 → 法阵亮、陨石沿用
	const sg1 = d.spawn( 'sigil', { position: pos, floorY: 0, hitAt: 0.5, flashUnits: units } );
	const mh1 = d.spawn( 'meteor', { position: pos, from, flight: 0.5, floorY: 0, telegraph: sg1 } );
	const s1 = instOf( d, sg1 ), m1 = instOf( d, mh1 );
	assert.ok( s1.flash > 0 );
	assert.equal( s1.U.lum.value, 1 );
	assert.equal( m1.flash, s1.flash );
	// 第二发（同一秒）：额度已用光 → 法阵暗画、陨石 0；之后陨石不再自己申请（额度还给后面的整招）
	d.tick( 0.1 );
	const sg2 = d.spawn( 'sigil', { position: pos, floorY: 0, hitAt: 0.5, flashUnits: units } );
	const s2 = instOf( d, sg2 );
	assert.equal( s2.flash, 0 );
	assert.equal( s2.U.lum.value, MC.SIGIL.dim );
	const mh2 = d.spawn( 'meteor', { position: pos, from, flight: 0.5, floorY: 0, telegraph: sg2 } );
	assert.equal( instOf( d, mh2 ).flash, 0 );
	// 被拒那发的冲击：哑火
	let imp2 = null;
	for ( let k = 0; k < 120 && ! imp2; k ++ ) {

		d.tick( 1 / 120 );
		imp2 = d._all.find( ( i ) => i.def.id === 'impact' && i.slot && i.flash === 0 );

	}
	assert.ok( imp2, '被拒那发有冲击实例' );
	assert.equal( imp2.full, false );
	assert.equal( imp2.dustOn, false );
	assert.equal( imp2.shell.visible, false );
	for ( let k = 0; k < 30; k ++ ) {

		d.tick( 1 / 120 );
		assert.equal( imp2.U.ringA.value, 0 );

	}

} );

test( '实例：每个实例自己的 GPU 资源（几何、材质、uniform、地裂数据贴图），dispose 只释放自己的', async () => {

	const d = await makeDirector( 'med' );
	const a = new C13.MeteorImpactInstance( d, d.defs.get( 'impact' ) );
	const b = new C13.MeteorImpactInstance( d, d.defs.get( 'impact' ) );
	assert.notEqual( a.crackTex, b.crackTex );
	assert.notEqual( a.ground.material, b.ground.material );
	assert.notEqual( a.ground.geometry, b.ground.geometry );
	assert.notEqual( a.shell.material, b.shell.material );
	assert.notEqual( a.U.ringR, b.U.ringR );
	assert.notEqual( a.rocks.material, b.rocks.material );
	const t1 = new M12.TelegraphInstance( d, d.defs.get( 'sigil' ) ), t2 = new M12.TelegraphInstance( d, d.defs.get( 'sigil' ) );
	assert.notEqual( t1.plane.material, t2.plane.material );
	assert.notEqual( t1.U.ring, t2.U.ring );
	let disposed = 0;
	a.crackTex.addEventListener( 'dispose', () => disposed ++ );
	b.crackTex.addEventListener( 'dispose', () => assert.fail( '另一个实例的贴图不该被释放' ) );
	a.dispose();
	assert.equal( disposed, 1 );

} );

test( '示范清单：D6 已启用，导出与 D1–D5 同一形状', async () => {

	const { DEMOS } = await imp( 'demo/engine/demos/index.js' );
	const D6 = DEMOS.find( ( x ) => x.id === 'D6' );
	assert.ok( D6 && ! D6.disabled );
	for ( const k of [ 'name', 'covers', 'style', 'recipes', 'cycle', 'camera', 'effectIds', 'groupMeta', 'preload', 'setup' ] ) assert.ok( k in D6, k );
	assert.equal( D6.covers, 'N12 N3 N7' );
	assert.deepEqual( Object.keys( D6.effectIds ), [ 'telegraph', 'meteor', 'impact' ] );

} );

test( 'd6.budget.json：高亮 <= 8%、闪光 <= 3 次/秒（含正午、连放）、预警到命中 >= 1.4 s、overdraw 不超 PC 档上限（high 5、med 4、low 3）、闪光时刻：法阵出场、冲击命中', () => {

	const f = join( ROOT, 'demo', 'engine', 'demos', 'd6.budget.json' );
	assert.ok( existsSync( f ), 'd6.budget.json 已导出' );
	const b = JSON.parse( readFileSync( f, 'utf8' ) );
	const m = b._meta.d6;
	for ( const cam of [ 'mid', 'close' ] ) for ( const tier of [ 'high', 'med', 'low' ] ) {

		const r = m.readings[ cam ][ tier ];
		assert.ok( r.peakBrightPct <= 8 && r.peakFlashesPerS <= 3 && r.alarms === 0, `${cam} ${tier}` );

	}

	assert.ok( Object.keys( m.flash_cases ).length >= 8 );
	for ( const [ k, r ] of Object.entries( m.flash_cases ) ) assert.ok( r.peakBrightPct <= 8 && r.peakFlashesPerS <= 3 && r.alarms === 0, k );
	assert.ok( m.lead_s >= 1.4 );
	for ( const t of [ 'high', 'med', 'low' ] ) {

		const tm = m.timing[ t ];
		assert.ok( tm.lead_s >= 1.4 && tm.lead_s <= 1.8 && tm.after_hit_s >= 2 && tm.after_hit_s <= 3.4 && tm.total_s >= 3.6 && tm.total_s <= 6.5 );

	}

	const lim = { high: 5, med: 4, low: 3 }; // 预算检查器的 PC 档上限；余量记在 _meta.d6.overdraw_margin
	for ( const t of [ 'high', 'med', 'low' ] ) {

		assert.ok( m.scene_overdraw_layers[ t ] <= lim[ t ], `scene overdraw ${t}` );
		for ( const v of Object.values( m.overdraw_by_cam[ t ] ) ) assert.ok( v.mid <= lim[ t ] && v.close <= lim[ t ] );

	}

	const fx = Object.fromEntries( b.effects.map( ( e ) => [ e.id, e ] ) );
	assert.deepEqual( fx[ 'D6-impact' ].flash_times_ms, [ 0 ] );
	assert.deepEqual( fx[ 'D6-telegraph' ].flash_times_ms, [ 0 ] );
	assert.deepEqual( fx[ 'D6-meteor' ].flash_times_ms, [] );

} );
