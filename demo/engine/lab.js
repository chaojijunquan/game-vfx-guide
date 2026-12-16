// lab.js —— three.js 3D 游戏特效实验室外壳
// 引擎模块从 ../../code/threejs/ 引用（单一真源）；本文件只管页面：URL 开关、控件、HUD、打击感演示消费端、确定性截取。
//
// URL 开关（设计书 §3.5）：
//   forceWebGL=1（别名 backend=webgl）· fx=D1…D8 · t=<秒> · seed=<整数> · tier=low|med|high|auto · reduced=flash,motion
//   hitfeel=off · bg=dark|noon|scene · cam=action|wuxia|far|iso|fps|shoulder|side|top · melee=1 · crowd=<n>
//   once=1 · evidence=1 · meter=off|on|full|overdraw · hud=0 · paused=1
//   meter=overdraw：overdraw 诊断模式（code/threejs/overdraw.js）—— 15 Hz 把特效单独画进 1/4 分辨率离屏目标数层数，HUD 显示 rasterized / surviving
//   两种计数的覆盖区 p95、平均、最大、覆盖率；画面本身不变（材质与批画完即还原）。读不到时 HUD 显示 N/A。
// 确定性：固定 1/60 步长；?t= 时重置种子后按固定步重放到 t（不看墙钟）；tier=auto 且给了 t 时锁定 high（调速器看墙钟，会破坏复现）。
import * as THREE from 'three/webgpu';
import { VFXDirector } from '../../code/threejs/director.js';
import { buildPipeline } from '../../code/threejs/post.js';
import { bindScreenWave } from '../../code/threejs/recipes/P04-screen-wave.js';
import { VfxMeter, analyzeFrame, LAB_CONSTANTS, OVERDRAW_CONSTANTS } from '../../code/threejs/meters.js';
import { OverdrawMeter, OVERDRAW_MODES } from '../../code/threejs/overdraw.js';
import { buildBudgetJson } from './budget.js';
import { createStage, applyCamera, cameraInfo } from './stage.js';
import { RingGeometry, MeshStandardNodeMaterial, DoubleSide } from 'three/webgpu';
import { Hud } from './hud.js';
import { HitFeelDemo } from './hitfeel-demo.js';
import { DEMOS } from './demos/index.js';
import { measureDissipation } from './dissipation.js';
import { buildDemoSwitchSearch } from './demo-switch.js';

const W = 960, H = 540;
const PIXEL_RATIO_CAP = { high: 2, med: 1.5, low: 1 }; // §3.3
const STEP = 1 / 60;

const qs = new URLSearchParams( location.search );
const pick = ( key, allowed, def ) => ( allowed.includes( qs.get( key ) ) ? qs.get( key ) : def );
const reducedParam = qs.has( 'reduced' ) ? new Set( qs.get( 'reduced' ).split( ',' ).map( ( s ) => s.trim() ) ) : null;
const prefersReduced = typeof matchMedia === 'function' && matchMedia( '(prefers-reduced-motion: reduce)' ).matches;
const P = {
	forceWebGL: qs.get( 'forceWebGL' ) === '1' || qs.get( 'backend' ) === 'webgl',
	fx: ( qs.get( 'fx' ) || 'D1' ).toUpperCase(),
	t: qs.has( 't' ) ? Math.max( 0, Number( qs.get( 't' ) ) || 0 ) : null,
	seed: qs.has( 'seed' ) ? ( parseInt( qs.get( 'seed' ), 10 ) >>> 0 ) : 1,
	tier: pick( 'tier', [ 'low', 'med', 'high', 'auto' ], 'auto' ),
	reducedFlash: reducedParam ? reducedParam.has( 'flash' ) : prefersReduced,
	reducedMotion: reducedParam ? reducedParam.has( 'motion' ) : prefersReduced,
	hitfeel: qs.get( 'hitfeel' ) !== 'off',
	bg: pick( 'bg', [ 'dark', 'noon', 'scene' ], 'dark' ),
	cam: pick( 'cam', [ 'action', 'wuxia', 'far', 'iso', 'fps', 'shoulder', 'side', 'top', 'mid', 'close' ], null ),
	melee: qs.get( 'melee' ) === '1',
	crowd: qs.has( 'crowd' ) ? Math.max( 0, parseInt( qs.get( 'crowd' ), 10 ) || 0 ) : 0,
	once: qs.get( 'once' ) === '1',
	evidence: qs.get( 'evidence' ) === '1',
	meter: pick( 'meter', [ 'off', 'on', 'full', 'overdraw' ], 'on' ),
	hud: qs.get( 'hud' ) !== '0',
	paused: qs.get( 'paused' ) === '1'
};

const $ = ( id ) => document.getElementById( id );
const notes = [];

/** n 个目标沿施法方向的侧向错开 2.5 m，触发依次晚 0.2 s。原点一起平移，施法距离不变。 */
function crowdSlots( stage, n ) {

	const a = stage.attackerPos, t = stage.targetPos;
	const dx = t.x - a.x, dz = t.z - a.z;
	const len = Math.hypot( dx, dz ) || 1;
	const rx = dz / len, rz = - dx / len;
	const mid = ( n - 1 ) / 2;
	const slots = [];
	for ( let i = 0; i < n; i ++ ) {

		const o = ( i - mid ) * 2.5;
		const shift = new THREE.Vector3( rx * o, 0, rz * o );
		slots.push( {
			origin: stage.casterHand.clone().add( shift ),
			target: stage.targetPoint.clone().add( shift ),
			ground: new THREE.Vector3( t.x + shift.x, 0.03, t.z + shift.z ),
			delay: i * 0.2
		} );

	}

	return slots;

}

function warnRing( ground ) {

	// 普通网格，不进特效引擎。用和舞台一样的 Standard 节点材质，避免基础材质在场景 MRT 里丢输出。
	const mesh = new THREE.Mesh(
		new RingGeometry( 2.72, 3, 64 ),
		new MeshStandardNodeMaterial( {
			color: 0xff2a2a, emissive: 0xff2a2a, emissiveIntensity: 0.45,
			roughness: 1, metalness: 0, transparent: true, opacity: 0.5,
			side: DoubleSide, depthWrite: false
		} )
	);
	mesh.rotation.x = - Math.PI / 2;
	mesh.position.copy( ground );
	mesh.name = 'warn-ring';
	return mesh;

}

function fnvBytes( bytes ) {

	let h = 0x811c9dc5;
	for ( let i = 0; i < bytes.length; i ++ ) h = Math.imul( h ^ bytes[ i ], 0x01000193 ) >>> 0;
	return ( h >>> 0 ).toString( 16 ).padStart( 8, '0' );

}

function toBase64( bytes ) {

	let s = '';
	for ( let i = 0; i < bytes.length; i += 0x8000 ) s += String.fromCharCode.apply( null, bytes.subarray( i, i + 0x8000 ) );
	return btoa( s );

}

function fromBase64( b64 ) {

	const s = atob( b64 );
	const out = new Uint8Array( s.length );
	for ( let i = 0; i < s.length; i ++ ) out[ i ] = s.charCodeAt( i );
	return out;

}

function pipelineOptions( tier, meterOn, post = null ) {

	// high：选择性 bloom 全分辨率；med：bloom 半分辨率；low：关 bloom（与 emissive MRT）与扰动，改物体级发光。
	// 扰动通道（distortion.js）high / med 档开：D1 冲击的扭曲波（C01 wave，0–0.4 s）要它才画（ENG-2b 第 10 条；原来只给能力验证示范开，
	// D1 页面和接触表都看不到冲击波。打开后 D1 金标随之更新，见 tests/browser/lab_check.py GOLDEN_HASH 旁的说明）
	// 示范声明了 post.vignette 才开暗角（P12，D3 的常驻暗角；三档都开，合成那一步里乘、不另开 pass）。没声明的示范（D1 / D2）管线开关与原来逐项相同
	// 示范声明了 post.screenWave 才开 P04 屏幕冲击波（D5；并进输出 shader，三档都开）。没声明的示范管线开关与原来逐项相同
	const vignette = post && post.vignette ? { vignette: post.vignette } : {};
	if ( post && post.screenWave ) vignette.screenWave = true;
	if ( tier === 'low' ) return Object.assign( { bloom: false, vfxMask: meterOn }, vignette );
	// bloom 强度 / 半径 / 阈值 / 预夹用 post.js 的 BLOOM_DEFAULTS（0.35 / 0.25 / 0.8 / 9，P2C-ENG-1 E4；原来写死 0.6 / 0.3 / 0.7）
	const opts = { bloom: { resolutionScale: tier === 'high' ? 1 : 0.5 }, vfxMask: meterOn, distortion: true };
	// 示范声明了 post.ca 才开色差通道（P02，D2 的终结击；low 档不开）。没声明的示范（D1）管线开关与原来逐项相同
	if ( post && post.ca ) opts.ca = true;
	return Object.assign( opts, vignette );

}

async function main() {

	const status = $( 'status' );
	// ?demo=caps：引擎能力验证示范（P2C-ENG-1；不在正式清单里，按需加载）
	const capsDemo = qs.get( 'demo' ) === 'caps' ? ( await import( './demos/caps.js' ) ).CAPS : null;
	const demoDef = capsDemo || DEMOS.find( ( d ) => d.id === P.fx );
	let demoUsed = demoDef && ! demoDef.disabled ? demoDef : DEMOS[ 0 ];
	if ( demoDef && demoDef.disabled ) notes.push( `${demoDef.id}「${demoDef.name}」P2c 实现，先显示 D1` );
	const lockedAuto = P.tier === 'auto' && P.t !== null;
	const startTier = lockedAuto ? 'high' : P.tier;
	if ( lockedAuto ) notes.push( '给了 ?t=，auto 档锁定为 high（调速器看墙钟，会破坏复现）' );

	const renderer = new THREE.WebGPURenderer( { antialias: false, forceWebGL: P.forceWebGL, trackTimestamp: true } );
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.setPixelRatio( Math.min( window.devicePixelRatio || 1, PIXEL_RATIO_CAP[ startTier === 'auto' ? 'high' : startTier ] ) );
	renderer.setSize( W, H, false );
	$( 'view' ).appendChild( renderer.domElement );
	await renderer.init();

	const stage = createStage( { bg: P.bg, aspect: W / H, melee: P.melee || demoUsed.melee === true } ); // 近战示范（D2）自带近战站位
	if ( P.cam || demoUsed.camera ) {

		// 没给 ?cam= 时用示范自己的默认机位（D3：mid）。它就是这个示范的「页面默认机位」，所以 camPreset 仍报告 null（接触表按默认机位核对）
		applyCamera( stage, P.cam || demoUsed.camera );
		if ( ! P.cam ) stage.camPreset = null;
		stage.cameraBase.position.copy( stage.camera.position );
		stage.cameraBase.quaternion.copy( stage.camera.quaternion );

	}

	const { scene, camera } = stage;
	const director = new VFXDirector( renderer, scene, camera, { tier: startTier, seed: P.seed, reducedFlash: P.reducedFlash, reducedMotion: P.reducedMotion } );
	const slots = P.crowd >= 2 ? crowdSlots( stage, P.crowd ) : null;
	if ( slots ) scene.add( warnRing( slots[ Math.floor( ( slots.length - 1 ) / 2 ) ].ground ) );
	// 示范要的贴图在注册预设之前加载（D1：demo/assets/vfx-tex/，按档位取文件；auto 档按 high 取）
	if ( demoUsed.preload ) await demoUsed.preload( { tier: startTier === 'auto' ? 'high' : startTier } );
	// query：示范自己的 URL 开关（D4 的 ?grade= / ?volley=）；不读它的示范（D1–D3）不受影响
	const demo = demoUsed.setup( { director, stage, slots, once: P.once, query: qs } );
	// 特效组（预算 JSON 的一个特效 = 几个预设）：D1-fireball = fireball；D1-impact = impact + scorch。Director 按组记 draw call 峰值
	const groupKeys = Object.keys( demoUsed.effectIds );
	const groupName = ( key ) => `${demoUsed.id}-${key}`;
	const groupIds = Object.fromEntries( groupKeys.map( ( k ) => [ groupName( k ), demoUsed.effectIds[ k ] ] ) );
	director.trackFootprint( groupIds );
	const groupOf = ( id ) => groupKeys.find( ( k ) => demoUsed.effectIds[ k ].includes( id ) ) || groupKeys[ groupKeys.length - 1 ];
	const hitfeel = new HitFeelDemo( { enabled: P.hitfeel, shake: P.hitfeel && ! P.evidence } );
	director.on( 'hit', ( e ) => hitfeel.onHit( e ) );
	director.onStep( demo.hook );
	director.onStep( ( h ) => {

		hitfeel.step( h );
		director.setHitStop( hitfeel.hitStopActive );

	} );

	const meterOn = P.meter !== 'off';
	// 示范自己建管线（D7 的像素管线 X01）：setup 返回的对象带 pipeline() 时，建 / 重建管线都问它；其余示范照旧
	const makePipe = ( tier ) => ( typeof demo.pipeline === 'function' ? demo.pipeline( { renderer, scene, camera, tier, meterOn } )
		: buildPipeline( renderer, scene, camera, pipelineOptions( tier, meterOn, demoUsed.post ) ) );
	let pipe = makePipe( director.tier );
	director.usePipeline( pipe ); // 接法 c：本引擎管线，特效材质挂 MRT（emissive / vfxMask）
	bindScreenWave( pipe, director ); // P04（D5）：管线开了 screenWave 才接上这个 Director 的波源表
	const meter = new VfxMeter( renderer );
	let meterReason = '';
	if ( P.meter === 'off' ) meterReason = '?meter=off';
	else if ( P.meter === 'overdraw' ) meterReason = 'overdraw 诊断模式不采样画面读数';
	if ( meterOn ) {

		await meter.init();
		if ( meter.available ) meter.setSource( pipe );
		else meterReason = meter.error || '后端不支持读回';

	}

	// overdraw 诊断模式：?meter=overdraw 时一开始就开；别的模式下 __lab.overdraw.setLive(true) 按需初始化（自测不过 → N/A）
	const overdraw = new OverdrawMeter( renderer );
	const od = { live: P.meter === 'overdraw', inited: false, lastT: - Infinity, reason: '' };
	async function ensureOverdraw() {

		if ( ! od.inited ) {

			od.inited = true;
			await overdraw.init();
			if ( ! overdraw.available ) od.reason = overdraw.error || '后端不支持';

		}

		return overdraw.available;

	}

	if ( od.live ) await ensureOverdraw();

	const state = {
		paused: P.paused, stepping: false, drawCalls: null, cpuMs: null, gpuMs: null, tierReason: '',
		peaks: { drawCalls: 0, fireballParticles: 0, impactParticles: 0, brightFireball: 0, brightImpact: 0, concurrent: 0, gpuMs: 0 },
		groupParticles: {},
		// 整帧 draw call 拆成「特效 + 其余」：nonVfxDrawCalls = 每帧（整帧 − 当帧特效）的峰值；noEffectDrawCalls = 没有特效在场那几帧的整帧峰值（一直有特效时为 null）
		nonVfxDrawCalls: null, noEffectDrawCalls: null,
		sampleClock: new Map(), lastSampleT: null, capture: null
	};
	if ( state.paused ) director.setStepMode( true ); // ?paused=1：一开始就是取证口径

	director.on( 'tier', ( { tier, auto, change } ) => {

		state.tierReason = change ? change.reason : '';
		overdraw.resetPeaks();
		pipe.dispose();
		pipe = makePipe( tier );
		director.usePipeline( pipe ); // low 档关 bloom 但仍有 vfxMask（读数开时），两种情况 MRT 都在；读数关 + low 档时才没有 MRT
		bindScreenWave( pipe, director );
		renderer.setPixelRatio( Math.min( window.devicePixelRatio || 1, PIXEL_RATIO_CAP[ tier ] ) );
		renderer.setSize( W, H, false );
		if ( meter.available ) meter.setSource( pipe );
		syncControls();
		if ( ! auto ) resetPeaks();

	} );

	status.textContent = '预热中（编译着色器）…';
	await director.warmup( async () => {

		director.beforeRender();
		pipe.render();
		if ( meter.available ) meter.renderToTarget();
		if ( od.live && overdraw.available ) overdraw.prewarm( director, camera ); // 诊断用的两种着色器也先编译

	} );

	function resetPeaks() {

		meter.resetPeaks();
		overdraw.resetPeaks();
		for ( const k of Object.keys( state.peaks ) ) state.peaks[ k ] = 0;
		state.groupParticles = {};
		state.nonVfxDrawCalls = null;
		state.noEffectDrawCalls = null;
		director._peakParticles = director._particles;

	}

	function restart( seed = director.seed ) {

		director.reset( seed );
		demo.reset();
		hitfeel.reset();
		if ( P.t !== null && ! restart.used ) {

			director.advance( Math.round( P.t / STEP ) );
			restart.used = true;

		}

		resetPeaks();

	}

	/** 暂停那一刻就进步进 / 取证模式（压暗不再按墙钟追目标，第一次步进之前也不动）；继续播放后 tick() 自动回到实时模式。 */
	function setPaused( v ) {

		state.paused = !! v;
		if ( state.paused ) director.setStepMode( true );

	}

	/** 跳到模拟时刻 t（重置种子后按固定步重放）并暂停；与 ?t= 首次加载的画面一致。 */
	function seek( t, seed = director.seed ) {

		// 离屏取证：进步进模式（压暗随模拟时间走）、reset 后压暗立即归零，再按固定步重放 —— 同 seed 同画面，和之前实时播到哪无关
		director.setStepMode( true );
		director.reset( seed );
		director.resetDim( { immediate: true } );
		demo.reset();
		hitfeel.reset();
		director.advance( Math.round( Math.max( 0, t ) / STEP ) );
		resetPeaks();
		setPaused( true );
		syncControls();

	}

	restart( P.seed );
	status.textContent = '';

	// ---- 控件 ----
	const demoBox = $( 'demos' );
	for ( const d of DEMOS ) {

		const b = document.createElement( 'button' );
		b.textContent = `${d.id} ${d.name}`;
		b.disabled = !! d.disabled;
		b.title = d.disabled ? 'P2c 实现' : `${d.covers} · ${d.style} · ${d.recipes}`;
		if ( d.disabled ) b.append( Object.assign( document.createElement( 'small' ), { textContent: ' P2c 实现' } ) );
		if ( d === demoUsed ) b.classList.add( 'active' );
		b.dataset.demo = d.id;
		if ( ! d.disabled ) {

			b.addEventListener( 'click', () => {

				if ( d === demoUsed ) return;
				location.search = buildDemoSwitchSearch( location.search, d.id );

			} );

		}
		demoBox.append( b );

	}

	const tierButtons = {};
	for ( const t of [ 'low', 'med', 'high', 'auto' ] ) {

		const b = document.createElement( 'button' );
		b.textContent = t;
		b.title = { low: '键盘 1', med: '键盘 2', high: '键盘 3', auto: '键盘 0' }[ t ];
		b.addEventListener( 'click', () => setTier( t ) );
		$( 'tiers' ).append( b );
		tierButtons[ t ] = b;

	}

	function setTier( t ) {

		director.setTier( t );
		syncControls();

	}

	function syncControls() {

		for ( const [ t, b ] of Object.entries( tierButtons ) ) b.classList.toggle( 'active', director.auto ? t === 'auto' : t === director.tier );
		$( 'reducedFlash' ).checked = director.reducedFlash;
		$( 'reducedMotion' ).checked = director.reducedMotion;
		$( 'pause' ).textContent = state.paused ? '继续' : '暂停';

	}

	$( 'reducedFlash' ).addEventListener( 'change', ( e ) => director.setSafety( { reducedFlash: e.target.checked } ) );
	$( 'reducedMotion' ).addEventListener( 'change', ( e ) => director.setSafety( { reducedMotion: e.target.checked } ) );
	$( 'replay' ).addEventListener( 'click', () => restart() );
	$( 'pause' ).addEventListener( 'click', () => {

		setPaused( ! state.paused );
		syncControls();

	} );
	$( 'seed' ).value = String( P.seed );
	$( 'applySeed' ).addEventListener( 'click', () => restart( parseInt( $( 'seed' ).value, 10 ) >>> 0 ) );
	$( 'exportBudget' ).addEventListener( 'click', () => {

		$( 'budgetOut' ).value = JSON.stringify( budgetJson(), null, 2 );
		$( 'budgetOut' ).hidden = false;

	} );
	window.addEventListener( 'keydown', ( e ) => {

		if ( e.target && e.target.tagName === 'INPUT' ) return;
		const map = { Digit1: 'low', Digit2: 'med', Digit3: 'high', Digit0: 'auto' };
		if ( map[ e.code ] ) setTier( map[ e.code ] );
		else if ( e.code === 'Space' ) {

			setPaused( ! state.paused );
			syncControls();
			e.preventDefault();

		} else if ( e.code === 'KeyR' ) restart();
		else if ( typeof demo.onKey === 'function' && demo.onKey( e.code ) ) e.preventDefault(); // 示范自己的键（D4：N / P 切换格挡档）

	} );
	syncControls();

	const hud = new Hud( $( 'hud' ) );
	if ( ! P.hud ) $( 'hud' ).hidden = true;
	if ( ! P.hitfeel ) notes.push( 'hitfeel=off：hit 事件照发，震屏与顿帧置 0' );
	if ( director.caps.note ) notes.push( director.caps.note );
	if ( P.forceWebGL ) notes.push( '固定走 WebGL2 回退后端（?forceWebGL=1）' );
	$( 'notes' ).textContent = notes.join( '；' );

	// ---- 预算 JSON（vfx_budget_check.py 的输入格式；组装在 budget.js）----
	// 全部从 Director / 配方实读（p2-notes §8.6 第 2 条）：组成（parts）、贴图（textures：材质上实际挂着的贴图）、draw call（footprintGroup：
	// 按档位与可见性数的整段峰值）、时长（footprint 的实测寿命）、闪光时刻（预设的 flashes）。示范只提供分组与命中时刻。
	function probeDef( id ) {

		const parts = director.parts( id ) || { id, tierMask: null, systems: [], meshes: [] };
		const fp = director.footprint( id ) || { emitters: 0, drawCalls: 0, drawCallsMax: 0, lifeS: 0, ends: 0 };
		return Object.assign( parts, {
			textures: director.textures( id ) || [],
			footprint: { emitters: fp.emitters, drawCalls: fp.drawCalls, drawCallsMax: fp.drawCallsMax },
			life: { maxLifeS: fp.lifeS, ends: fp.ends }
		} );

	}

	function budgetJson() {

		const s = director.stats();
		const pk = state.peaks;
		const mp = meter.peaks;
		const hitMs = Math.round( demo.hitTime * 1000 );
		const meterOk = meter.available && mp.samples > 0;
		const inTier = ( id ) => {

			const d = director.defs.get( id );
			return ! d.tierMask || d.tierMask.includes( s.tier );

		};

		// 每个特效组怎么记：示范可以写 groupMeta[key] = { start: 0 | 'hit'（从本轮开始还是从命中算）, post（整帧管线记在这一组上）,
		// bright: 'pre' | 'post' | 'all'（高亮读数取命中前 / 命中后 / 整段的峰值） }；没写的照 D1 的约定（impact 组从命中算、带管线）
		const metaOf = ( key ) => ( demoUsed.groupMeta && demoUsed.groupMeta[ key ] )
			|| ( key === 'impact' ? { start: 'hit', post: true, bright: 'post' } : { start: 0, post: false, bright: 'pre' } );
		const effects = groupKeys.map( ( key ) => {

			const gm = metaOf( key );
			const ids = demoUsed.effectIds[ key ].filter( ( id ) => director.defs.has( id ) );
			const g = director.footprintGroup( groupName( key ) );
			// 结构上限：Director 按「每个预设一个实例」算；一个预设同时有几个实例在场的示范（D2 连招：前一刀的尾巴还在、后一刀已经起手）
			// 在 groupMeta 里写 instances: { 预设 id: 同时在场的个数 }，多出来的实例各加一份网格数（粒子批是共用的，不加）。
			// 不写就是 1（D1），数字不变。这样 draw_calls（实测峰值）<= draw_calls_max 在 D2 里也成立（ART-D2-FIX 第 6 条）
			const extraMeshes = ids.reduce( ( n, id ) => n + Math.max( 0, ( ( gm.instances && gm.instances[ id ] ) || 1 ) - 1 ) * ( ( director.footprint( id ) || {} ).meshes || 0 ), 0 );
			const flashes = new Set();
			for ( const id of ids ) if ( inTier( id ) ) for ( const f of director.defs.get( id ).flashes || [] ) flashes.add( Math.round( f * 1000 ) );
			const probe = {
				id: groupName( key ),
				start_ms: gm.start === 'hit' ? hitMs : 0,
				// 示范自己量了闪光时刻（一个预设连放几次的连招，D2）就用它的；否则用各预设声明的 flashes
				flash_times_ms: typeof demo.flashTimes === 'function' ? demo.flashTimes( key ) : [ ...flashes ].sort( ( a, b ) => a - b ),
				// 管线是整帧共享的，记在命中特效上（bloom 按 1 项计）。色差（P02）并在合成那一步里、不另开全屏 pass，pipe.passCount 不算它；
				// 预算口径按「项」算（vfx_budget_check.py 把色差列为一项后处理），所以开了 ca 的示范这里加 1（D1 不开 ca，数字不变）；
				// 暗角（P12，D3）同理按一项算（vfx_budget_check.py 的 pc 档上限注释里列了暗角）
				// P04 屏幕冲击波（D5）同理：并进输出 shader、不另开 pass，按一项算
				post_passes: gm.post ? pipe.passCount + ( pipe.options.ca === true ? 1 : 0 ) + ( pipe.options.vignette ? 1 : 0 ) + ( pipe.options.screenWave ? 1 : 0 ) : 0,
				particles: state.groupParticles[ key ] || 0,
				group: { drawCalls: g.drawCalls, drawCallsMax: g.drawCallsMax + extraMeshes },
				defs: ids.map( probeDef )
			};
			// 层清单与静态检查（E8，Director.layerManifest）：按组里第一个预设（主特效）；layer_count 按 role 去重，layer_lint 是问题代码
			const m = ids.length ? director.layerManifest( ids[ 0 ] ) : null;
			if ( m ) {

				probe.layer_count = new Set( m.layers.map( ( l ) => l.role ) ).size;
				probe.layer_lint = m.lint.map( ( x ) => x.code );
				// 条带（刀光带 / 尾迹带，ENG-3）：组里各预设的条带都列出来（层清单 lint 的 STRIP_UNLISTED 查它们有没有被某层认领）
				const strips = [];
				for ( const id of ids ) for ( const st of director.strips( id ) || [] ) strips.push( { def: id, name: st.name, kind: st.kind } );
				if ( strips.length ) probe.strips = strips;

			}

			if ( meterOk ) {

				const bright = gm.bright === 'pre' ? pk.brightFireball : gm.bright === 'all' ? Math.max( pk.brightFireball, pk.brightImpact ) : pk.brightImpact;
				probe.bright_coverage_pct = +bright.toFixed( 3 );
				probe.fullscreen_flash = gm.bright === 'pre' ? false : mp.alarms > 0;

			}

			return probe;

		} );

		const scene = {
			peak_concurrent_effects: pk.concurrent,
			global_particles: s.peakParticles,
			frame_draw_calls: pk.drawCalls
		};
		if ( pk.gpuMs > 0 ) scene.gpu_frame_ms = +pk.gpuMs.toFixed( 3 );
		if ( meterOk ) scene.bright_coverage_pct = +mp.brightPct.toFixed( 3 );
		return buildBudgetJson( {
			platform: 'pc',
			tier: s.tier,
			effects,
			scene,
			accessibility: { reduced_flash: true, reduced_motion: true },
			meta: {
				source: 'demo/vfx-lab.html 实测导出（__lab.budgetJson()，组装见 demo/engine/budget.js）',
				backend: s.backend, seed: director.seed, bg: P.bg, meter: P.meter,
				meter_samples: mp.samples, peak_flashes_per_s: mp.flashes1s, fullscreen_alarms: mp.alarms,
				draw_calls_frame: {
					frame_peak: pk.drawCalls, // = scene.frame_draw_calls：renderer.info.render.drawCalls 的峰值（整帧：场景 + 后处理 + 特效）
					vfx_peak: director.footprintGroup( '*' ).drawCalls, // 全部特效（批去重）真会画的峰值，Director 每个固定步数
					non_vfx_peak: state.nonVfxDrawCalls, // 每帧「整帧 − 当帧特效」的峰值：场景、后处理全屏绘制、深度载体等。frame_peak <= vfx_peak + non_vfx_peak
					no_effect_peak: state.noEffectDrawCalls ?? '未测：整段一直有特效在场' // 没有特效在场那几帧的整帧峰值
				},
				overdraw_layers: '未测：要用 ?meter=overdraw 的 GPU 诊断模式逐帧量（tests/browser/lab_check.py --budget-out 会量并填上）',
				layer_lint: 'layer_count / layer_lint 来自 director.layerManifest(id)（def.layerList + layer-lint.js lintLayers）；冲击的子特效（焦痕）不并入，hdr 是按材质系数估算的值',
				gpu_frame_ms: pk.gpuMs > 0 ? 'renderer.resolveTimestampsAsync("render") 每 10 帧取最近一帧的峰值（浏览器时间戳有量化，偏乐观）' : '未测：时间戳不可用'
			}
		} );

	}

	// ---- 确定性截取（自动化验证用，不弹任何对话框）----
	function captureNow( label ) {

		return new Promise( ( resolve ) => {

			state.capture = { label, resolve };

		} );

	}

	async function doCapture( req ) {

		meter.renderToTarget();
		const px = await meter.readTopDown();
		const w = meter.w, h = meter.h;
		let sum = 0;
		for ( let i = 0; i < px.length; i += 4 ) sum += px[ i ] + px[ i + 1 ] + px[ i + 2 ];
		const blocks = new Float32Array( LAB_CONSTANTS.block_cols * LAB_CONSTANTS.block_rows );
		const st = analyzeFrame( px, w, h, LAB_CONSTANTS.block_cols, LAB_CONSTANTS.block_rows, blocks );
		const info = {
			label: req.label, backend: director.backend, tier: director.tier, seed: director.seed, time: +director.time.toFixed( 4 ),
			steps: director.steps, w, h, hash: fnvBytes( px ), meanRGB: +( sum / ( w * h * 3 ) ).toFixed( 3 ),
			brightPct: +st.brightPct.toFixed( 4 ), coveragePct: +st.coveragePct.toFixed( 4 ), rowOrder: meter.rowOrder
		};
		try {

			localStorage.setItem( 'vfxlab:cap:' + req.label, JSON.stringify( Object.assign( { b64: toBase64( px ) }, info ) ) );

		} catch ( e ) {

			info.storeError = String( e && e.message || e );

		}

		req.resolve( info );

	}

	function compareCaptures( a, b ) {

		const A = JSON.parse( localStorage.getItem( 'vfxlab:cap:' + a ) || 'null' );
		const B = JSON.parse( localStorage.getItem( 'vfxlab:cap:' + b ) || 'null' );
		if ( ! A || ! B ) return { error: '找不到截取：' + ( A ? b : a ) };
		const pa = fromBase64( A.b64 ), pb = fromBase64( B.b64 );
		if ( pa.length !== pb.length ) return { error: '尺寸不同' };
		let sum = 0, maxd = 0, changed = 0;
		for ( let i = 0; i < pa.length; i += 4 ) {

			let ch = false;
			for ( let c = 0; c < 3; c ++ ) {

				const d = Math.abs( pa[ i + c ] - pb[ i + c ] );
				sum += d;
				if ( d > maxd ) maxd = d;
				if ( d ) ch = true;

			}

			if ( ch ) changed ++;

		}

		const n = pa.length / 4;
		return {
			a: { label: a, backend: A.backend, hash: A.hash, brightPct: A.brightPct, time: A.time },
			b: { label: b, backend: B.backend, hash: B.hash, brightPct: B.brightPct, time: B.time },
			meanAbsDiff: +( sum / ( n * 3 ) ).toFixed( 4 ), maxAbsDiff: maxd, changedPixels: changed, totalPixels: n,
			brightPctDiff: +Math.abs( A.brightPct - B.brightPct ).toFixed( 4 )
		};

	}

	// ---- 主循环 ----
	let last = performance.now(), hudAt = 0, gpuPending = false, framesSinceGpu = 0, cpuEma = null;
	renderer.setAnimationLoop( () => {

		const now = performance.now();
		// step() 自己渲那一帧。这里让开，避免和它抢同一次管线渲染。
		if ( state.stepping ) {

			last = now;
			return;

		}
		const dtMs = now - last;
		last = now;
		if ( dtMs > 0 && dtMs < 250 ) cpuEma = cpuEma === null ? dtMs : cpuEma + 0.1 * ( dtMs - cpuEma );
		if ( ! state.paused && ! state.stepping ) director.tick( dtMs / 1000 );
		if ( demo.sync ) demo.sync(); // 示范里跟着特效走的普通物体（D2 的刀）：渲染前按这一步的结果摆好
		hitfeel.apply( camera, stage.cameraBase );
		director.beforeRender();
		pipe.render();
		state.drawCalls = renderer.info.render.drawCalls;

		// 峰值：draw call、按效果分的粒子、同屏实例数
		const pk = state.peaks;
		if ( state.drawCalls > pk.drawCalls ) pk.drawCalls = state.drawCalls;
		const gp = {};
		for ( const s of director.kernel.active() ) {

			const k = groupOf( s.id );
			gp[ k ] = ( gp[ k ] || 0 ) + s.instance.liveParticles();

		}

		for ( const k of Object.keys( gp ) ) if ( gp[ k ] > ( state.groupParticles[ k ] || 0 ) ) state.groupParticles[ k ] = gp[ k ];
		pk.fireballParticles = state.groupParticles.fireball || 0;
		pk.impactParticles = state.groupParticles.impact || 0;
		if ( director.kernel.activeCount > pk.concurrent ) pk.concurrent = director.kernel.activeCount;
		const nonVfx = state.drawCalls - director.footprintLive().drawCalls;
		if ( state.nonVfxDrawCalls === null || nonVfx > state.nonVfxDrawCalls ) state.nonVfxDrawCalls = nonVfx;
		if ( director.kernel.activeCount === 0 && ( state.noEffectDrawCalls === null || state.drawCalls > state.noEffectDrawCalls ) ) state.noEffectDrawCalls = state.drawCalls;

		if ( meter.available && ( P.meter === 'on' || P.meter === 'full' ) ) {

			state.sampleClock.set( now / 1000, director.time );
			meter.update( now / 1000, { reducedFlash: director.reducedFlash, full: P.meter === 'full' } );
			const rt = meter.readings.sampleT;
			if ( rt !== null && rt !== state.lastSampleT ) {

				state.lastSampleT = rt;
				const simT = state.sampleClock.get( rt );
				for ( const k of state.sampleClock.keys() ) if ( k <= rt ) state.sampleClock.delete( k );
				if ( simT !== undefined ) {

					const local = simT % demoUsed.cycle;
					const b = meter.readings.brightPct;
					if ( local < demo.hitTime ) {

						if ( b > pk.brightFireball ) pk.brightFireball = b;

					} else if ( b > pk.brightImpact ) pk.brightImpact = b;

				}

			}

		}

		if ( state.capture ) {

			const req = state.capture;
			state.capture = null;
			doCapture( req );

		}

		// overdraw 诊断：15 Hz（读回异步，结果按发起时的步号记）；上一次还没读回就跳过
		if ( od.live && overdraw.available && ! overdraw.busy && now / 1000 - od.lastT >= 1 / OVERDRAW_CONSTANTS.sample_hz - 1e-6 ) {

			od.lastT = now / 1000;
			overdraw.measure( { director, camera } ).catch( ( e ) => {

				od.reason = String( e && e.message || e );

			} );

		}

		framesSinceGpu ++;
		if ( ! gpuPending && framesSinceGpu >= 10 ) {

			gpuPending = true;
			framesSinceGpu = 0;
			renderer.resolveTimestampsAsync( 'render' ).then( ( ms ) => {

				gpuPending = false;
				// r187：返回「最近一帧」各 pass 的 GPU 时长之和（毫秒）。Chrome 默认把时间戳量化到 100 µs 级，只作参考。
				if ( typeof ms === 'number' && ms > 0 ) {

					state.gpuMs = ms;
					if ( ! state.paused && state.gpuMs > pk.gpuMs ) pk.gpuMs = state.gpuMs;

				}

			}, () => {

				gpuPending = false;

			} );

		}

		state.cpuMs = cpuEma;
		if ( P.hud && now - hudAt > 100 ) {

			hudAt = now;
			const s = director.stats();
			hud.update( {
				backend: s.backend, capsNote: director.caps.note, tier: s.tier, auto: s.auto, tierReason: state.tierReason,
				cpuMs: state.cpuMs, gpuMs: state.gpuMs, drawCalls: state.drawCalls, particles: s.particles, peakParticles: s.peakParticles,
				meterAvailable: meter.available && ( P.meter === 'on' || P.meter === 'full' ), meterReason,
				readings: meter.readings, peaks: meter.peaks, lastHit: hitfeel.lastHit, hitfeelOff: ! P.hitfeel,
				overdraw: { live: od.live, available: od.inited ? overdraw.available : null, reason: od.reason || overdraw.error, readings: overdraw.readings, peaks: overdraw.peaks }
			} );
			hud.setNote( `t = ${s.time.toFixed( 2 )} s · seed ${director.seed}${state.paused ? ' · 已暂停' : ''}${director.reducedFlash ? ' · 减闪' : ''}${director.reducedMotion ? ' · 减动' : ''}${typeof demo.note === 'function' ? ' · ' + demo.note() : ''}` );

		}

	} );

	async function stepFrames( n = 1 ) {

		const count = Math.max( 0, Math.floor( Number( n ) ) );
		state.stepping = true;
		try {

			for ( let i = 0; i < count; i ++ ) director.step();
			if ( demo.sync ) demo.sync();
			hitfeel.apply( camera, stage.cameraBase );
			director.beforeRender();
			const drawn = pipe.render();
			if ( drawn && typeof drawn.then === 'function' ) await drawn;
			if ( typeof director._waitGpu === 'function' ) await director._waitGpu();

		} finally {

			state.stepping = false;

		}

		return { frame: director.steps, t: director.time };

	}

	async function lockCamera() {

		// 取证相机钉在基准姿态上。顿帧仍由 hitfeel 写给 Director，这里只停震屏。
		// 与 stepFrames 一样占住 stepping，主循环在这次渲染结束前不抢管线。
		state.stepping = true;
		try {

			hitfeel.lockCamera = true;
			if ( demo.sync ) demo.sync();
			hitfeel.apply( camera, stage.cameraBase );
			director.beforeRender();
			const drawn = pipe.render();
			if ( drawn && typeof drawn.then === 'function' ) await drawn;
			if ( typeof director._waitGpu === 'function' ) await director._waitGpu();
			return { frame: director.steps, t: director.time };

		} finally {

			state.stepping = false;

		}

	}

	// ---- 自动化接口（只读为主；不弹 alert / confirm / prompt）----
	window.__vfx = {
		camInfo: () => cameraInfo( stage ),
		actual: () => ( {
			demo: demoUsed.id,
			cam: stage.camPreset,
			demoKnown: !! demoDef,
			camKnown: ! qs.has( 'cam' ) || P.cam !== null
		} ),
		lockCamera,
		pause() {

			setPaused( true );
			syncControls();

		},
		resume() {

			setPaused( false );
			syncControls();

		},
		step: ( n = 1 ) => stepFrames( n ),
		// 所有示范同一个量法：活跃数先升后归零的那一步，上限 3 个循环周期（dissipation.js）。会推进导演，量完要重新加载。
		measureEnd: () => measureDissipation( director, { cycle: demoUsed.cycle, casts: typeof demo.casts === 'function' ? demo.casts : null } ),
		casts: () => ( typeof demo.casts === 'function' ? demo.casts() : null ),
		cycle: demoUsed.cycle,
		caps: demo.caps || null,
		// 会把角色吃掉的示范（D3 溶解）：接触表拍残留基准时要先把角色藏起来（hideSubject(true)），拍完还原
		consumes: demoUsed.consumes === true,
		hideSubject: ( on ) => ( typeof demo.hideSubject === 'function' ? ( demo.hideSubject( !! on ), true ) : false ),
		hitTime: demo.hitTime ?? null,
		// 示范自报的状态（D4：格挡档、命中槽号、放行的闪光、护盾状态）；没有就是 null
		demo: () => ( typeof demo.inspect === 'function' ? demo.inspect() : null ),
		// 示范自己的键（D4：N / P），和按键盘同一条路
		key: ( code ) => ( typeof demo.onKey === 'function' ? demo.onKey( code ) : false ),
		// 只是示范自报的参考值；不再回退到循环周期（会截掉余韵）。取证终点以 measureEnd() 为准。
		endTime: demo.endTime ?? null
	};
	window.__lab = {
		ready: true,
		readyAt: performance.now(), // lab_check 量「预热后首播最长帧」用
		params: P,
		get backend() {

			return director.backend;

		},
		director, meter,
		pipeOptions: () => pipe.options, // 当前管线开关（bloom 参数、distortion……）
		screenWaveAmps: () => pipe.screenWaveAmps || [], // P04（D5）：上一次渲染写进输出 shader 的各槽冲击波幅度（没开 screenWave 时空）
		cameraBase: stage.cameraBase.position.clone(),
		stats: () => Object.assign( director.stats(), { drawCalls: state.drawCalls, cpuMs: state.cpuMs, gpuMs: state.gpuMs } ),
		meterPeaks: () => Object.assign( {}, meter.peaks, { peaks: Object.assign( {}, state.peaks ) } ),
		readings: () => Object.assign( {}, meter.readings ),
		resetPeaks,
		replay: () => restart(),
		seek,
		setTier,
		setPaused: ( v ) => {

			setPaused( v );
			syncControls();

		},
		setSafety: ( o ) => {

			director.setSafety( o );
			syncControls();

		},
		capture: captureNow,
		compare: compareCaptures,
		budgetJson,
		// overdraw 诊断模式（code/threejs/overdraw.js）。measure / breakdown 量当前这一帧（暂停或步进后调，结果带步号）
		overdraw: {
			get available() {

				return od.inited ? overdraw.available : null;

			},
			get error() {

				return od.reason || overdraw.error;

			},
			get live() {

				return od.live;

			},
			init: () => ensureOverdraw(),
			/** 打开 / 关闭诊断模式的实时采样（开时按需初始化并自测）。关掉后材质与批已还原，画面逐像素回到原样。 */
			async setLive( on ) {

				if ( on ) await ensureOverdraw();
				od.live = !! on && overdraw.available;
				return od.live;

			},
			groups: () => Object.assign( {}, groupIds ),
			measure: async ( { groups = false } = {} ) => ( ( await ensureOverdraw() ) ? overdraw.measure( { director, camera, groups: groups ? groupIds : null } ) : null ),
			breakdown: async () => ( ( await ensureOverdraw() ) ? overdraw.breakdown( { director, camera, groups: groupIds } ) : null ),
			readings: () => overdraw.readings,
			peaks: () => overdraw.peaks,
			selfTest: () => overdraw.selfTestResult,
			modes: OVERDRAW_MODES,
			/** 当前全部特效材质（网格 + quarks 批）的混合状态快照，核对诊断前后是否完全还原。 */
			blendSnapshot: () => {

				const mats = [];
				for ( const inst of director._all ) for ( const m of inst.meshes.concat( inst.distortions ) ) mats.push( ...[ m.material ].flat() );
				for ( const b of director.batch.batches ) if ( b.material ) mats.push( b.material );
				return OverdrawMeter.blendSnapshot( mats );

			},
			/** 测 N/A 显示用：把诊断模式标成不可用（reason 写进 HUD）。 */
			markUnavailable( reason ) {

				od.inited = true;
				overdraw.available = false;
				overdraw.error = reason;
				od.reason = reason;

			}
		},
		lastHit: () => hitfeel.lastHit,
		hitfeel: () => ( { enabled: hitfeel.enabled, hits: hitfeel.hits, trauma: hitfeel.trauma, hitStopActive: hitfeel.hitStopActive } )
	};
	document.title = document.title.replace( '（加载中）', '' );

}

main().catch( ( e ) => {

	console.error( e );
	const status = $( 'status' );
	if ( status ) status.textContent = '初始化失败：' + ( e && e.message || e );

} );
