// D12「天雷：分形分叉闪电 + 余辉 + 电离烟」（ART-D12 · FLUID-DESIGN §14.4）纯函数、契约与实例单测。
// 运行：node --test tests/engine/d12.test.mjs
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
const { vfxMrtOn } = await imp( 'code/threejs/post.js' );
const { lintLayers } = await imp( 'code/threejs/layer-lint.js' );
const C = await imp( 'code/threejs/recipes/bolt-core.js' );
const B = await imp( 'code/threejs/recipes/bolt.js' );
const C08 = await imp( 'code/threejs/recipes/C08-lightning.js' );
const F05 = await imp( 'code/threejs/recipes/F05-ion-smoke.js' );
const { DEMOS } = await imp( 'demo/engine/demos/index.js' );

const FAKE_RENDERER = {
	backend: { isWebGPUBackend: true },
	outputColorSpace: THREE.SRGBColorSpace,
	getRenderTarget: () => null,
	setRenderTarget: () => {},
	getMRT: () => null,
	setMRT: () => {},
	render: () => {},
	autoClear: true,
	info: { render: { frame: 0, drawCalls: 0 } }
};

function makeTestDirector( tier = 'high' ) {

	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 2.0, 6.4 );
	camera.lookAt( 0, 1.0, 0 );
	camera.updateMatrixWorld();
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 7 } );
	d.usePipeline( { mrt: true } );
	d.register( C08.lightningDef( { id: 'bolt' } ) );
	d.register( F05.ionSmokeDef( { id: 'ion', backend: 'cpu' } ) );
	return { d, scene, camera };

}

test( '树形折线：同种子同树、换种子不同；主干 64 段；中点位移深度 6、粗糙度 0.42–0.58', () => {

	const a = C.makeBoltTree( 7 ), b = C.makeBoltTree( 7 ), c = C.makeBoltTree( 8 );
	assert.deepEqual( a, b, '同种子必须逐点一致' );
	assert.notDeepEqual( a.trunk, c.trunk, '换种子树必须不同' );
	assert.equal( a.trunk.length, 65, '主干 64 段 = 65 个点' );
	const straightX = a.trunk.map( ( p, i ) => 0.12 + ( 0 - 0.12 ) * ( i / 64 ) );
	const macroBend = Math.max( ...a.trunk.map( ( p, i ) => Math.abs( p[ 0 ] - straightX[ i ] ) ) );
	assert.ok( macroBend > 0.8, `主干深度 6 中点位移须保留宏观折弯，实测 ${macroBend}` );
	assert.equal( C.MIDPOINT_DEPTH, 6 );
	assert.ok( C.TREE_ROUGHNESS >= 0.42 && C.TREE_ROUGHNESS <= 0.58, `粗糙度 ${C.TREE_ROUGHNESS}` );
	assert.ok( a.branches.length >= 6, `high 全树分叉 ${a.branches.length} ≥ 6` );
	for ( const br of a.branches ) {

		assert.ok( br.level >= 1 && br.level <= 3, `分叉层级 ${br.level}` );
		assert.ok( br.points.length >= 3, '分叉至少 3 个点' );

	}

} );

test( '三档分叉层数与计数递减：high ≥ 6 / med ≥ 4 / low ≥ 2；三层宽 0.34 / 0.13 / 0.038 合并一次绘制', () => {

	const tree = C.makeBoltTree( 7 );
	const hi = C.branchCountForTier( tree, 'high' ), md = C.branchCountForTier( tree, 'med' ), lw = C.branchCountForTier( tree, 'low' );
	assert.ok( hi >= 6 && md >= 4 && lw >= 2, `${hi}/${md}/${lw}` );
	assert.ok( hi > md && md > lw, '分叉数三档严格递减' );
	const selected = C.selectBoltBranches( tree, 'high' );
	assert.equal( selected.length, 12 );
	const rootYs = selected.map( ( b ) => b.points[ 0 ][ 1 ] );
	assert.ok( Math.max( ...rootYs ) - Math.min( ...rootYs ) > 3, '绘制分叉须覆盖主通道全高，不只取树顶' );
	const medCore = C.selectBoltBranches( tree, 'med' ).filter( ( b ) => b.points[ 0 ][ 1 ] >= 0.6 && b.points[ 0 ][ 1 ] <= 5.2 );
	const highIds = new Set( selected.map( ( b ) => b.id ) );
	for ( const br of medCore ) assert.ok( highIds.has( br.id ), 'high 必须包含 med 的屏幕可见中段核心分叉' );
	const ids = new Set( selected.map( ( b ) => b.id ) );
	for ( const br of selected ) {

		assert.ok( Number.isInteger( br.id ), '每条分叉须有稳定 id' );
		if ( br.level > 1 ) assert.ok( Number.isInteger( br.parentId ) && ids.has( br.parentId ), `L${br.level} 分叉父节点必须同批入选，不得悬空` );

	}
	assert.deepEqual( C.D12_WIDTHS, [ 0.34, 0.13, 0.038 ] );
	assert.equal( C.D12_TIERS.high.branchLevels, 3 );
	assert.equal( C.D12_TIERS.med.branchLevels, 2 );
	assert.equal( C.D12_TIERS.low.branchLevels, 1 );
	assert.equal( C.D12_TIERS.high.sparks, 24 );
	assert.equal( C.D12_TIERS.med.sparks, 14 );
	assert.equal( C.D12_TIERS.low.sparks, 8 );
	assert.equal( C.D12_TIERS.low.ion, false, '电离烟 low 关' );
	// bolt.js：全部层宽与分叉合进同一个 BufferGeometry（一次绘制）
	const mesh = B.createBoltMesh( { profile: true } );
	assert.equal( mesh.isMesh, true );
	assert.ok( mesh.geometry.getAttribute( 'position' ), '单一 BufferGeometry' );
	const camera = { position: new THREE.Vector3( 0, 0, 10 ) };
	const profileVerts = B.updateRibbons( mesh, [ { points: [ [ 0, 0, 0 ], [ 0, 1, 0 ], [ 0, 2, 0 ] ] } ], { camera, layers: 3 } );
	assert.equal( profileVerts, 12, '三层宽由单份 ribbon 剖面完成，不提交三份重叠 quad' );
	mesh.geometry.dispose();
	mesh.material.dispose();

} );

test( 'ribbon 折点使用平均切线：相邻段共享左右端点，不出现横向矩形接缝', () => {

	const mesh = B.createBoltMesh();
	const camera = { position: new THREE.Vector3( 0, 0, 10 ) };
	const count = B.updateRibbons( mesh, [ { points: [ [ 0, 0, 0 ], [ 1, 0, 0 ], [ 1, 1, 0 ] ] } ], { camera, layers: 1 } );
	assert.equal( count, 12 );
	const p = mesh.geometry.getAttribute( 'position' ).array;
	const vertex = ( i ) => Array.from( p.slice( i * 3, i * 3 + 3 ), ( x ) => +x.toFixed( 6 ) );
	assert.deepEqual( vertex( 2 ), vertex( 7 ), '第一段正侧终点 = 第二段正侧起点' );
	assert.deepEqual( vertex( 5 ), vertex( 6 ), '第一段负侧终点 = 第二段负侧起点' );
	mesh.geometry.dispose();
	mesh.material.dispose();

} );

test( '阶梯先导不画尚未抵达高度的半空分叉', () => {

	const mesh = B.createBoltMesh( { profile: true } );
	const camera = { position: new THREE.Vector3( 0, 0, 10 ) };
	const trunk = [ [ 0, 2, 0 ], [ 0, 1, 0 ], [ 0, 0, 0 ] ];
	const lowerBranch = [ [ 0, 0.4, 0 ], [ 0.5, 0.2, 0 ], [ 0.8, 0, 0 ] ];
	B.updateRibbons( mesh, [ { points: trunk }, { points: lowerBranch, startFrac: 0.8, taper: true } ], { camera, layers: 3, leaderFrac: 0.5 } );
	assert.equal( mesh.userData.verts, 6, 'leaderFrac=0.5 时 startFrac=0.8 分叉必须完全不可见' );
	mesh.geometry.dispose();
	mesh.material.dispose();

} );

test( '节拍：预警 ≥ 0.8 s、阶梯先导 0.70–0.90、主击 0.90、一轮 4.0 s', () => {

	assert.equal( C.D12_CYCLE, 4.0 );
	assert.ok( C.D12_BEATS.hit >= 0.8, '预警到主击 ≥ 0.8 s' );
	assert.equal( C.D12_BEATS.leaderStart, 0.70 );
	assert.equal( C.D12_BEATS.hit, 0.90 );
	assert.equal( C.boltEnvelope( 0.5 ).phase, 'warn' );
	assert.equal( C.boltEnvelope( 0.80 ).phase, 'leader' );
	assert.equal( C.boltEnvelope( 0.90 ).phase, 'peak' );
	assert.equal( C.boltEnvelope( 54 / 60 ).phase, 'peak', '60 Hz 第 54 步浮点必须对齐主击' );
	assert.equal( C.boltEnvelope( 1.05 ).phase, 'afterglow' );
	assert.equal( C.boltEnvelope( 1.45 ).phase, 'beads' );
	assert.equal( C.boltEnvelope( 3.9 ).phase, 'idle' );

} );

test( '峰值保持 2–3 帧后余辉单调不增、可见 ≥ 0.25 s；再击起伏 ≤ 8%；减闪峰值 × 0.5 只留余辉', () => {

	const p0 = C.boltEnvelope( 0.90 ).intensity, p1 = C.boltEnvelope( 0.90 + 1 / 60 ).intensity, p2 = C.boltEnvelope( 0.90 + 2 / 60 ).intensity;
	assert.equal( p0, 1.0 );
	assert.equal( p1, p0, '峰值保持第 2 帧同一次闪光' );
	assert.equal( p2, p0, '峰值保持第 3 帧同一次闪光' );
	let prev = Infinity;
	for ( let t = 0.95; t <= 1.70; t += 1 / 120 ) {

		const v = C.boltEnvelope( t ).intensity;
		assert.ok( v <= prev + 1e-9, `余辉单调不增：t=${t} ${v} > ${prev}` );
		prev = v;

	}
	assert.ok( C.boltEnvelope( 0.95 ).intensity > 0.05 && C.boltEnvelope( 1.20 ).intensity > 0.01, '余辉可见 ≥ 0.25 s' );
	// 余辉颜色：蓝白 → 紫 → 压暗暗玫红，宽度收细
	const c0 = C.boltEnvelope( 0.95 ).color, c1 = C.boltEnvelope( 1.12 ).color, c2 = C.boltEnvelope( 1.24 ).color;
	assert.ok( c0[ 2 ] >= c0[ 0 ], '主击余辉蓝白偏蓝' );
	assert.ok( c1[ 2 ] > c1[ 1 ], '中段偏紫' );
	assert.ok( c2[ 0 ] > c2[ 2 ], '末段暗玫红偏红' );
	const before = C.boltEnvelope( 1.10 - 1e-4 ).color, after = C.boltEnvelope( 1.10 + 1e-4 ).color;
	const jump = Math.hypot( ...before.map( ( v, i ) => v - after[ i ] ) );
	assert.ok( jump < 0.02, `k=0.5 色相须连续，实测跳变 ${jump}` );
	assert.ok( C.boltEnvelope( 1.2 ).widthScale < C.boltEnvelope( 0.95 ).widthScale, '余辉宽度收细' );
	assert.ok( C.RESTRIKE_AMP <= 0.08, '再击起伏上限 8%' );
	const rs0 = C.boltEnvelope( 1.02, { restrike: 1 } ).intensity;
	const rsBase = C.boltEnvelope( 1.02 ).intensity;
	assert.ok( Math.abs( rs0 - rsBase ) <= rsBase * 0.08 + 1e-9, '再击起伏 ≤ 8%' );
	const rf = C.boltEnvelope( 0.92, { reducedFlash: true } );
	assert.ok( Math.abs( rf.intensity - 0.5 ) < 1e-9, '减闪主击峰值 × 0.5' );
	assert.equal( C.boltEnvelope( 0.92, { reducedFlash: true } ).phase, 'afterglow', '减闪只留余辉（无峰值保持段）' );

} );

test( '贴地电弧：连续爬动（相位连续）、换形 ≤ 4 Hz、交叉淡化总亮度起伏 < 0.10；减闪静止', () => {

	assert.ok( C.ARC_MORPH_HZ <= 4.0 );
	let prev = C.arcCrawlPhase( 0 );
	for ( let t = 1 / 60; t < 2.0; t += 1 / 60 ) {

		const ph = C.arcCrawlPhase( t );
		assert.ok( ph >= prev && ph - prev < 0.2, `爬动相位连续 t=${t}` );
		prev = ph;

	}
	for ( let t = 0; t < 2.0; t += 0.01 ) {

		const cf = C.arcCrossfade( t );
		assert.ok( cf.hz <= 4.0 );
		assert.ok( Math.abs( cf.a + cf.b - 1 ) < 1e-9, '交叉淡化权重和恒 1（总亮度起伏 < 0.10）' );
		assert.ok( cf.a >= 0 && cf.b >= 0 );

	}
	assert.equal( C.arcCrossfade( 0.3 ).static, undefined );
	assert.equal( C.arcCrawlPhase( 0.5, { reducedFlash: true } ), C.arcCrawlPhase( 0.5, { reducedFlash: true } ), '减闪电弧静止（相位冻结）' );
	assert.equal( C.arcCrawlPhase( 0.9, { reducedFlash: true } ), C.arcCrawlPhase( 0.5, { reducedFlash: true } ), '减闪相位不随时间前进' );

} );

test( 'ionReactionCpu：电离度单调转进烟通道、总量守恒、进度参数为 0 不转', () => {

	const mk = () => ( { state: [ 0.8, 0.0, 0.2, 0.0 ], dt: 1 / 60, params: [ 1, 0, 0, 0 ], hash: () => 0.5 } );
	const ctx = mk();
	const before = ctx.state.reduce( ( a, b ) => a + b, 0 );
	const out = C.ionReactionCpu( ctx );
	assert.ok( out[ 0 ] < ctx.state[ 0 ], '电离度下降' );
	assert.ok( out[ 2 ] > ctx.state[ 2 ], '烟通道上升' );
	assert.ok( Math.abs( out.reduce( ( a, b ) => a + b, 0 ) - before ) < 1e-9, '总量守恒' );
	let prevIon = ctx.state[ 0 ];
	for ( let i = 0; i < 120; i ++ ) {

		const o = C.ionReactionCpu( { state: [ prevIon, 0, 0.2, 0 ], dt: 1 / 60, params: [ 1, 0, 0, 0 ], hash: () => 0.5 } );
		assert.ok( o[ 0 ] <= prevIon + 1e-12, '电离度单调不增' );
		prevIon = o[ 0 ];

	}
	const zero = C.ionReactionCpu( { state: [ 0.8, 0, 0.2, 0 ], dt: 1 / 60, params: [ 0, 0, 0, 0 ], hash: () => 0.5 } );
	assert.deepEqual( zero, [ 0.8, 0, 0.2, 0 ], '进度参数为 0 时不转' );
	const noParams = C.ionReactionCpu( { state: [ 0.8, 0, 0.2, 0 ], dt: 1 / 60, params: [], hash: () => 0.5 } );
	assert.deepEqual( noParams, [ 0.8, 0, 0.2, 0 ], '无进度参数不转' );
	// F05 导出的钩子成对：cpu 与 bolt-core 同一函数，tsl 为函数
	assert.equal( F05.ionReaction.cpu, C.ionReactionCpu );
	assert.equal( typeof F05.ionReaction.tsl, 'function' );

} );

test( 'BoltFlashGate：任意 1.1 s 窗 ≤ 2 段、时间倒退清空、按 director 共享；被拒一发暗画不哑场', () => {

	const g = new C.BoltFlashGate();
	assert.equal( g.admits( 0, 0.9 ), true );
	g.grant( 0, 0.9 );
	assert.equal( g.admits( 0.2, 1.1 ), true, '两段落在同一 1.1 s 窗仍有名额（cap=2）' );
	g.grant( 0.2, 1.1 );
	assert.equal( g.admits( 0.4, 1.3 ), false, '第三段挤进同一 1.1 s 窗必拒' );
	assert.equal( g.admits( 2.5, 3.4 ), true, '隔开后的发放行' );
	g.grant( 2.5, 3.4 );
	g.admits( 0.1, 1.0 ); // 时间倒退
	assert.equal( g.granted.length, 0, '时间倒退清空' );
	const { d } = makeTestDirector();
	assert.equal( C.boltFlashGate( d ), C.boltFlashGate( d ), '按 director 共享同一个闸' );
	const dim = C.dimmedCastParams( { granted: false } );
	assert.equal( dim.channelScale, 0.3 );
	assert.equal( dim.light, 0 );
	assert.equal( dim.sparks, 0 );
	assert.ok( dim.channelScale > 0, '暗画而不是哑场' );
	const ok = C.dimmedCastParams( { granted: true } );
	assert.equal( ok.channelScale, 1.0 );
	assert.ok( ok.sparks > 0 );

} );

test( '照度上限 LIGHT_DELTA_CAP = 0.07；最细线 < 0.8 px 按 0.8 px 画且亮度折算', () => {

	assert.equal( C.LIGHT_DELTA_CAP, 0.07 );
	assert.equal( C.clampLightDelta( 0.20 ), 0.07 );
	assert.equal( C.clampLightDelta( 0.03 ), 0.03 );
	assert.equal( C.MIN_LINE_PX, 0.8 );
	const f = C.foldLinePx( 0.4, 1.0 );
	assert.equal( f.px, 0.8 );
	assert.ok( Math.abs( f.gain - 0.5 ) < 1e-9, '0.4 px 画成 0.8 px 时亮度 × 0.5' );
	const g = C.foldLinePx( 1.2, 0.9 );
	assert.equal( g.px, 1.2 );
	assert.equal( g.gain, 0.9 );

} );

test( '实例契约：maxPool 显式、每实例 GPU 资源独立、材质先设再 addMesh、烟层非加法', () => {

	const defB = C08.lightningDef( { id: 'bolt' } );
	const defI = F05.ionSmokeDef( { id: 'ion', backend: 'cpu' } );
	assert.ok( Number.isInteger( defB.maxPool ) && defB.maxPool >= 1, 'C08 maxPool 显式' );
	assert.deepEqual( lintLayers( defB.layerList, { grounded: true } ), [], 'C08 层清单 role / blend / 时长全部合法' );
	assert.ok( Number.isInteger( defI.maxPool ) && defI.maxPool >= 1, 'F05 maxPool 显式' );
	for ( const l of defI.layerList ) if ( l.role === 'smoke' ) assert.notEqual( l.blend, 'additive' );
	const { d } = makeTestDirector( 'high' );
	const b1 = defB.factory( d, defB ), b2 = defB.factory( d, defB );
	assert.notEqual( b1.boltMesh.material, b2.boltMesh.material, '每实例独立材质' );
	assert.notEqual( b1.dust.ps.material.blending, THREE.AdditiveBlending, '尘环不得用加法混合（G6 K5）' );
	assert.notEqual( b1.boltMesh.geometry, b2.boltMesh.geometry, '每实例独立几何' );
	assert.equal( vfxMrtOn( b1.boltMesh.material ), true, '先设材质再 addMesh（已挂 MRT）' );
	const i1 = defI.factory( d, defI ), i2 = defI.factory( d, defI );
	assert.notEqual( i1.mats.ion, i2.mats.ion, 'F05 每实例独立材质' );
	assert.notEqual( i1.slab.geometry, i2.slab.geometry );
	b1.dispose(); b2.dispose(); i1.dispose(); i2.dispose();

} );

test( '独立多发：gap=0.3 不截断单发，第 54 步真实主击并产生熔溅', () => {

	const { d } = makeTestDirector( 'high' );
	const h = d.spawn( 'bolt', { position: new THREE.Vector3( 0, 0, 0 ), gap: 0.3, bornAt: 0 } );
	for ( let s = 0; s < 55; s ++ ) d.step();
	assert.ok( h._inst.emitCounts.sparks > 0, `gap < hit 也必须完成主击：${JSON.stringify( { t: d.time, counts: h._inst.emitCounts, phase: h._inst._phase, bornAt: h._inst.bornAt, lastT: h._inst._lastT } )}` );
	assert.equal( h._inst._phase, 'peak' );
	assert.ok( h._inst._castCount >= 1 );

} );

test( 'F05 运行时换档：high → med → low → high 分辨率、显存与可见性真实切换', () => {

	const { d } = makeTestDirector( 'high' );
	const def = F05.ionSmokeDef( { id: 'ion-runtime', backend: 'cpu' } );
	const inst = def.factory( d, def );
	inst.start( { position: new THREE.Vector3() } );
	const high = inst.sim.info();
	assert.equal( high.jacobi, 12 );
	const medRes = inst.onTier( 'med' );
	const med = inst.sim.info();
	assert.ok( medRes.ok );
	assert.ok( med.res[ 0 ] < high.res[ 0 ] && med.jacobi < high.jacobi, 'med 降分辨率与 Jacobi' );
	assert.ok( med.allocatedKB < high.allocatedKB );
	const lowRes = inst.onTier( 'low' );
	assert.equal( lowRes.ok, false );
	assert.equal( inst.sim.active(), false );
	assert.equal( inst.ionMesh.visible, false );
	const highRes = inst.onTier( 'high' );
	assert.ok( highRes.ok && highRes.restarted );
	assert.equal( inst.sim.info().jacobi, 12 );
	assert.equal( inst.ionMesh.visible, true );
	inst.dispose();

} );

test( '显示开关只改显示（?layers= 各组合下 rng、发射计数、流体哈希逐位相同；无接力层 ?handoff=0 忽略）', () => {

	const runCombo = ( layers ) => {

		const { d } = makeTestDirector( 'med' );
		const hb = d.spawn( 'bolt', { position: new THREE.Vector3( 0, 0, 0 ), layers } );
		const hi = d.spawn( 'ion', { position: new THREE.Vector3( 0, 0, 0 ), layers } );
		for ( let s = 0; s < 40; s ++ ) d.step();
		const bi = hb._inst, ii = hi._inst;
		const hashBuf = ( arr ) => {

			let h = 2166136261;
			const u = new Uint32Array( arr.buffer, arr.byteOffset, arr.byteLength >> 2 );
			for ( let i = 0; i < u.length; i ++ ) h = Math.imul( h ^ u[ i ], 16777619 ) >>> 0;
			return h;

		};
		return {
			rngB: bi.rng.seed, rngI: ii.rng.seed,
			emitB: bi.emitCounts,
			stateI: hashBuf( ii.sim.fluid.stateCur )
		};

	};
	const base = runCombo( null );
	const ionOnly = runCombo( C.parseD12Layers( 'ion', null ) );
	const boltOnly = runCombo( C.parseD12Layers( 'bolt,arcs', null ) );
	const handoff = runCombo( C.parseD12Layers( null, '0' ) );
	assert.deepEqual( ionOnly, base, '?layers=ion 不得影响 rng / 发射 / 流体' );
	assert.deepEqual( boltOnly, base, '?layers=bolt,arcs 不得影响 rng / 发射 / 流体' );
	assert.deepEqual( handoff, base, '?handoff=0（无接力层）不得影响任何状态' );

} );

test( '同页重放：reset 后同种子主击粒子位置、数量与实例随机流逐位一致', () => {

	const { d } = makeTestDirector( 'high' );
	const run = () => {

		const h = d.spawn( 'bolt', { position: new THREE.Vector3( 0, 0, 0 ) } );
		for ( let s = 0; s < 56; s ++ ) d.step();
		const bi = h._inst;
		const particles = ( entry ) => entry.ps.particles.slice( 0, entry.ps.particleNum ).map( ( p ) => [
			p.position.x, p.position.y, p.position.z, p.velocity.x, p.velocity.y, p.velocity.z
		] );
		return { rng: bi.rng.seed, counts: bi.emitCounts, sparks: particles( bi.sparks ), debris: particles( bi.debris ), dust: particles( bi.dust ) };

	};
	const a = run();
	d.reset( 7 );
	assert.deepEqual( run(), a );

} );

test( '源码静态守卫：不直接给流体网格赋 .material =、不导入 M08、不用 ../../、无 placeholder；onTier 只调 sim.setTier', () => {

	for ( const f of [ 'code/threejs/recipes/C08-lightning.js', 'code/threejs/recipes/F05-ion-smoke.js', 'code/threejs/recipes/bolt.js', 'code/threejs/recipes/bolt-core.js', 'demo/engine/demos/d12.js' ] ) {

		const src = readFileSync( join( ROOT, f ), 'utf8' );
		if ( ! f.startsWith( 'demo/' ) ) assert.ok( ! src.includes( '../../' ), `${f} 不得上跳两级` ); // demo 与 d9 一样用 ../../../ 相对仓根
		assert.ok( ! src.includes( 'placeholder' ), `${f} 不得带 placeholder` );
		assert.ok( ! /M08-torch/.test( src ), `${f} 不得复用 M08` );
		assert.ok( ! /\.\s*material\s*=/.test( src ), `${f} 不得直接赋 .material =（换材质只走 slab.swapMaterial）` );

	}
	const f05 = readFileSync( join( ROOT, 'code/threejs/recipes/F05-ion-smoke.js' ), 'utf8' );
	const m = f05.match( /onTier\(\s*tier\s*\)\s*\{([\s\S]*?)\n\t\}/ );
	assert.ok( m, 'F05 必须有 onTier' );
	assert.ok( m[ 1 ].includes( 'this.sim.setTier( tier )' ), 'onTier 只调 sim.setTier' );
	assert.ok( ! m[ 1 ].includes( 'acquire(' ), 'onTier 不得重新 acquire' );
	assert.ok( ! m[ 1 ].includes( 'this.sim.reset(' ), 'onTier 不得自己 reset' );
	// bolt-core 不 import three
	const core = readFileSync( join( ROOT, 'code/threejs/recipes/bolt-core.js' ), 'utf8' );
	assert.ok( ! /from\s+['"]three/.test( core ), 'bolt-core.js 不得 import three' );

} );

test( '示范清单：D12 已启用且不带 placeholder；目标木桩为落点', () => {

	const d = DEMOS.find( ( x ) => x.id === 'D12' );
	assert.ok( d, 'DEMOS 里有 D12' );
	assert.ok( ! d.disabled, 'D12 必须启用' );
	assert.ok( ! d.placeholder, 'D12 不得带 placeholder' );
	assert.ok( d.cycle >= 4.0 );
	assert.ok( typeof d.setup === 'function' );

} );

test( 'd12.budget.json 硬读数（若已生成）：draw call / 发射器 / texture_kb / overdraw 在上限内', () => {

	const p = join( ROOT, 'demo/engine/demos/d12.budget.json' );
	if ( ! existsSync( p ) ) return;
	const j = JSON.parse( readFileSync( p, 'utf8' ) );
	const g = j.effects.find( ( e ) => e.id === 'D12-bolt' );
	assert.ok( g, 'budget.json 含特效组' );
	const lim = { emitters: 8, drawCalls: 200, textureKb: 4096 };
	const emit = g.emitters ?? g.emitters_peak ?? 0;
	const dc = g.draw_calls ?? g.drawCalls ?? 0;
	const kb = g.texture_kb ?? g.textureKb ?? 0;
	assert.ok( emit <= lim.emitters, `emitters ${emit} ≤ 8` );
	assert.ok( dc <= lim.drawCalls, `draw_calls ${dc} ≤ 200` );
	assert.ok( kb <= lim.textureKb, `texture_kb ${kb} ≤ 4096` );
	assert.ok( g.overdraw_layers <= 4, `high overdraw ${g.overdraw_layers} ≤ 4` );
	const od = j._meta.tiers;
	assert.ok( od.high['D12-bolt'].overdraw_layers <= 4 );
	assert.ok( od.med['D12-bolt'].overdraw_layers <= 3 );
	assert.ok( od.low['D12-bolt'].overdraw_layers <= 2 );

} );
