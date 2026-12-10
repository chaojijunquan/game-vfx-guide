// T1 / T1+ —— 三层刀光带（赛璐璐斩击）：一刀 = BladeRibbon × 3（body 预乘、inner / gold 加法）+ 剑尖星芒 + 命中火花 + 瞬时光，
// 终结击另出子特效 Smash（M11）和色差脉冲（P02）。连招由调用方按节奏 spawn 几次（role = first / link / final）。
//
// 出处与取舍：
//   三层结构、层宽（body 0.8 m / inner 0.5 m / gold 0.22 m）、gold 的 HDR 2.6、只在攻击窗口内写点、收尾三件套 —— XSXB-Slash（MIT，
//     sparklecatta-lang__XSXB-Slash/docs/SPEC.md:52-70，G2 §1.7）。它的溶解是着色器里按世界弧长取噪声；这里把「每一行在什么年龄熄灭」
//     烘进贴图（u = 年龄），用 BladeRibbon 现成的贴图入口，不改引擎的着色。它的贴图是 AI 生成的，没有带进来，这里三张都是代码生成。
//   节奏（起手 0.12 s、挥砍 0.18 s、sweep 190°、起手 0.6 处剑尖闪星芒、首击顿帧 40 ms / 连击段 30% / 终结更重、震屏 0.3 / 0.12 / 0.3 × 力量）
//     —— rollshade slash（G2 §1.1）。
//   赛璐璐（vfx-matrix §S3）：硬边、2–3 档色阶、只让细亮线进 bloom。
// 刀光的形状分两处定：
//   沿弧（哪里粗哪里细）靠几何：每个采样的带宽 = 层宽 × slashProfile(挥砍进度)，起刀处从一个尖长出来、命中前后最宽、收刀处再收成一个尖 ——
//     两头都是尖的月牙（收尾三件套里的「头切」用这个代替）。
//   挥到一半时的带头（含顿帧冻住的那几帧）靠贴图：年龄最小的那一段只画贴着刀尖的一根细尖，往后沿一道弧开到满宽（slash.py HEAD_DEG，SLASH.headDeg）——
//     带头是一只往里弯的角，前缘是近白的刀锋，不是一条垂直于刀路的平边（ART-D2-FIX：原来挥砍途中带头是剪出来的一道直边）。
//   随时间（怎么消散）靠贴图：u = 年龄，靠刀根的行先熄、靠刀尖的行留得久，行与行长短不齐，整条月牙往刀尖一侧收成几道细羽再没掉；
//     最后 tailOut 秒整体淡出（延尾），不会啪地消失。拖尾寿命照 N5 模板的 0.24 s（三刀 × 0.9 / 1.0 / 1.05），顿帧冻住的时间另算。
// 时钟（设计书顿帧分层）：挥砍时间和三条带子走 sparks 时钟（顿帧期间刀停在目标身上、带子不长也不淡）；星芒、命中闪光、光源走 core 时钟
//   （顿帧期间照常播完）；火花是 sparks 层（顿帧结束一起飞出）。
// 贴图要先加载：await loadAtlasSet( 贴图目录, { tier } )（atlas.js；slash_body，high / med 档另有 slash_glow / slash_edge）。
// low 档：只画 body 一层，不画 inner 柔光和 gold，也不发色差脉冲（贴图按 low 加载时根本不建这两条带；运行中切到 low 时停止给它们写点）——
//   三连时两刀交叠，body + inner 两层叠两刀就是 4 层（ART-D2-FIX 缩短拖尾后重测：low 加回 inner 读数 4，不加 3），low 档的 overdraw 上限是 3。
// 画法参数和纯函数（SLASH、slashProfile、slashStepDeg、slashSteps、swingHit）在 slash-core.js，这里再导出。
import { Sprite, SpriteNodeMaterial, AdditiveBlending, Vector3, Quaternion, Color } from 'three/webgpu';
import { uniform, uv, vec2, vec3, float, mix, smoothstep } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { BladeRibbon, swingSampler } from '../ribbon.js';
import { RENDER_ORDER } from '../shade-core.js';
import { radialTexture } from '../textures.js';
import { atlasTexture, hasAtlas } from '../atlas.js';
import { PALETTE } from '../palette.js';
import { additiveMaterial, gradient, curveKeys, burstSystem, RenderMode, ConeEmitter } from './K01-quarks.js';
import { starShape } from './M11-smash.js';
import { SLASH, SLASH_CAPACITY, SLASH_SUBDIVISIONS, slashProfile, slashStepDeg, slashSteps, swingHit } from './slash-core.js';

export { SLASH, SLASH_CAPACITY, SLASH_SUBDIVISIONS, slashProfile, slashStepDeg, slashSteps, swingHit };

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const sstep = ( a, b, x ) => {

	const t = clamp01( ( x - a ) / ( b - a ) );
	return t * t * ( 3 - 2 * t );

};

const AXIS_Z = new Vector3( 0, 0, 1 );
const lin = ( hex ) => new Color( hex ).toArray(); // sRGB 十六进制 → 线性 [r, g, b]

/** 火花色标：近白 → 金 → 暗金（光元素色槽）。 */
export const SLASH_SPARK_RAMP = Object.freeze( [ [ 0, PALETTE.light.core ], [ 0.3, PALETTE.light.main ], [ 1, PALETTE.light.accent ] ] );

/** 星芒材质（加法、硬边四角星 + 白芯）。uniform：size 0..1（芒尖离中心，面片半边长 = 1）、gain 亮度倍数。 */
export function glintMaterial( { tilt = 0.5, core = PALETTE.light.core, main = PALETTE.light.main } = {} ) {

	const U = { size: uniform( 0 ), gain: uniform( 2 ) };
	const m = new SpriteNodeMaterial();
	m.transparent = true;
	m.depthWrite = false;
	m.blending = AdditiveBlending;
	const p = uv().sub( 0.5 ).mul( 2 );
	const ct = Math.cos( tilt ), st = Math.sin( tilt );
	const q = vec2( p.x.mul( ct ).add( p.y.mul( st ) ), p.y.mul( ct ).sub( p.x.mul( st ) ) );
	const on = smoothstep( 0.01, 0.03, U.size );
	const a = starShape( q, U.size, float( 0.03 ) ).mul( on );
	const hot = starShape( q, U.size.mul( 0.5 ), float( 0.03 ) ).mul( on );
	m.colorNode = mix( vec3( ...lin( main ) ), vec3( ...lin( core ) ), hot ).mul( U.gain );
	m.opacityNode = a;
	m.userData.u = U;
	m.name = 'vfx:slash:glint';
	return m;

}

export class BladeSlashInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		const L = SLASH.layers;
		// 三条带子。容量：190° 一刀约 110 个点（两头加密，见 SLASH.subDeg），留余量；寿命在 start 里按这一刀再写（ribbon.life / uInvLife）
		this.body = new BladeRibbon( { name: 'body', capacity: SLASH_CAPACITY, subdivisions: SLASH_SUBDIVISIONS, life: L.body.life, color: [ 1, 1, 1 ], tailColor: L.body.tail, intensity: L.body.hdr, alpha: 1, width: 1,
			map: atlasTexture( 'slash_body' ), blending: 'premult', occlusion: L.body.occlusion, renderOrder: RENDER_ORDER.body } );
		this.inner = hasAtlas( 'slash_glow' ) ? new BladeRibbon( { name: 'inner', capacity: SLASH_CAPACITY, subdivisions: SLASH_SUBDIVISIONS, life: L.inner.life, color: lin( PALETTE.ice.main ), intensity: L.inner.hdr, alpha: 1, width: 1,
			map: atlasTexture( 'slash_glow' ), blending: 'additive', renderOrder: RENDER_ORDER.body + 1 } ) : null;
		this.gold = hasAtlas( 'slash_edge' ) ? new BladeRibbon( { name: 'gold', capacity: SLASH_CAPACITY, subdivisions: SLASH_SUBDIVISIONS, life: L.gold.life, color: [ 1, 1, 1 ], intensity: L.gold.hdr, alpha: 1, width: 1,
			map: atlasTexture( 'slash_edge' ), blending: 'additive', renderOrder: RENDER_ORDER.core } ) : null;
		this.addMesh( this.body.mesh, L.body.bloom );
		if ( this.inner ) this.addMesh( this.inner.mesh, L.inner.bloom );
		if ( this.gold ) this.addMesh( this.gold.mesh, L.gold.bloom );
		// 星芒：起手时在剑尖亮一下；first / link 命中时再当一次十字闪用
		this.glint = this.addMesh( new Sprite( glintMaterial( { tilt: SLASH.glint.tilt } ) ), 1 );
		this.glint.renderOrder = RENDER_ORDER.flash;
		// 命中火花：沿刀的走向甩出去的细针；出生时透明，顿帧那几帧看不到一团冻住的刺
		const SP = SLASH.sparks;
		this.sparks = this.addSystem( burstSystem( {
			material: additiveMaterial( radialTexture( { size: 16, power: 1.0 } ), { emissive: 0.8 } ),
			life: SP.life, speed: SP.speed, startSize: SP.width, shape: new ConeEmitter( { radius: 0.05, thickness: 1, angle: SP.cone } ),
			renderMode: RenderMode.StretchedBillBoard, streak: { seconds: SP.stretch },
			color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.12, 1, 1, 1, 1 ], [ 0.7, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.6, 0.8 ], [ 1, 0.2 ] ] ),
			shade: { ramp: SLASH_SPARK_RAMP, hdr: [ [ 0, 2.4 ], [ 1, 1.2 ] ] },
			force: [ 0, - 1, 0, SP.gravity ], damp: SP.damp, renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseBurst: SP.count } );
		this._root = new Vector3();
		this._fs = new Float64Array( SLASH_CAPACITY ); // 这一步要补的点（挥砍进度）
		this._a = new Vector3();
		this._b = new Vector3();
		this._tip = new Vector3();
		this._hit = new Vector3();
		this._dir = new Vector3();
		this._q = new Quaternion();
		this._lightPos = new Vector3();

	}

	_layers() {

		const L = SLASH.layers;
		if ( ! this._list ) this._list = [ [ this.body, L.body ], [ this.inner, L.inner ], [ this.gold, L.gold ] ].filter( ( e ) => e[ 0 ] );
		return this._list;

	}

	/**
	 * params：
	 *   center            挥砍圆心（世界坐标 {x, y, z} 或 [x, y, z]，一般是持刀手的肩）；normal 挥砍平面的法线；zero 0° 的方向（缺省 +x）
	 *   from / to         起止角（度，绕 normal 按右手定则增加）；缺省按 SLASH.sweepDeg 从 95° 砍到 −95°
	 *   radius = 1.45     刀尖半径（米，× 实例尺度）
	 *   role = 'final'    'first' | 'link' | 'final'（SLASH.roles：手感建议值、亮度、火花量、出不出 Smash 与色差脉冲）
	 *   power = 1         力量：层宽、星芒、火花、光都按 √power 或 power 缩放
	 *   index = 0         连招里的第几刀（原样带进 hit 事件）
	 *   hitPoint          目标点（世界坐标）：刀扫到它的方位角那一刻发 hit、出火花和闪光；不给或不在这一刀扫过的范围里 = 挥空
	 *   hitStop / shake   覆盖 role 的建议值
	 *   sockets           { root, tip }：武器刀根、刀尖的世界坐标（游戏每步更新）。给了就照武器的位置写点，swing 只管时间窗口和沿弧的带宽
	 *   pose              { root, tip, phase }：每步把刀的位置写回这个对象（示范里用来摆刀的模型；用 sockets 时不写）
	 */
	start( p ) {

		const S = this.scale, K = SLASH;
		this.role = K.roles[ p.role ] ? p.role : 'final';
		this.R = K.roles[ this.role ];
		this.power = p.power ?? 1;
		this.sp = Math.sqrt( this.power );
		this.radius = ( p.radius ?? 1.45 ) * S;
		const from = p.from ?? K.sweepDeg / 2, to = p.to ?? - K.sweepDeg / 2;
		this.swing = swingSampler( { center: p.center, normal: p.normal || [ 0, 0, 1 ], zero: p.zero || [ 1, 0, 0 ], from, to,
			windup: K.windup, sweep: K.sweep, recover: K.recover, ease: K.ease, windupBack: K.windupBack } );
		this.t = 0; // sparks 时钟：挥砍时间
		this.tc = 0; // core 时钟：星芒、命中闪光
		this.hit = p.hitPoint ? swingHit( this.swing, p.hitPoint, K ) : null;
		if ( this.hit ) this._hit.copy( p.hitPoint );
		this.hitDone = false;
		this.fPrev = 0; // 上一个写下的点的挥砍进度
		this.started = false; // 带子写过起点了没有
		this.glintAt = - 1; // 星芒开始的 core 时刻（< 0 = 还没亮）
		this.glintLife = 0;
		this.glintSize = 0;
		this.glinted = false;
		this.flash = 0;
		// 这一刀的层寿命与亮度（SLASH.roles 的 life / gain：终结击更亮、留得略久）
		const lifeK = this.R.life;
		for ( const [ r, L ] of this._layers() ) {

			r.life = L.life * lifeK;
			r.uInvLife.value = 1 / r.life;
			r.uIntensity.value = L.hdr * ( L === K.layers.body ? 1 : this.R.gain );

		}

		this.body.uOcclusion.value = K.layers.body.occlusion;
		// 渲染顺序按出场序号错开：几刀同时在场时后出的画在上面。带子的网格都在世界原点（顶点就是世界坐标），深度排序分不出先后，
		// 不错开的话先后取决于池里哪个实例被拿去用，同一个 seed 重放两遍画面会不一样（第 5 版 lab_check 确定性项抓到的）
		const ro = ( this.spawnIndex % 16 ) * 0.02;
		this.body.mesh.renderOrder = RENDER_ORDER.body + ro;
		if ( this.inner ) this.inner.mesh.renderOrder = RENDER_ORDER.body + 1 + ro;
		if ( this.gold ) this.gold.mesh.renderOrder = RENDER_ORDER.core + ro;
		// 带子全部熄灭的时刻（sparks 时钟）：最后一个点在挥砍结束后一步写下，再过 body 的寿命
		this.tEnd = K.windup + K.sweep + 1 / 60 + this.body.life;
		this.glint.visible = false;

	}

	/**
	 * 给三条带子写点。两种来源：
	 *   挥砍采样（缺省）：这一步刀从上一个写下的点（进度 fPrev）扫到 f，中间按 slashStepDeg 的间隔补点，点就取在圆弧上（不靠样条去猜弧）；
	 *     带子的时钟在挥砍段按「扫过的弧长比例」走（两个点之间走 sweep × 进度差 秒，整段挥砍加起来仍是 sweep 秒，挥完和真实时间对齐）。
	 *     outCubic 的挥砍头一步就扫过四分之一条弧，按真实时间记年龄的话整条弧几乎同龄，贴图里按年龄画的收尖只会整条一起变细；
	 *     按弧长记，年龄沿弧均匀铺开，贴图的尾巴才落在刀路的起点一侧（第 1、2 版看到的）。
	 *     刀几乎不动的那几步先攒着，攒够半格再写（挨得太近的点会让样条在那里打一个小折，第 5 版量到相邻段夹角 5.2°）；
	 *     最后一个点总是落在刀现在的位置（离上一个点 0.5 … 1.5 格），带头贴着刀走；收刀（f = 1）时剩下的不到半格也写上，不到 0.75° 就不要了。
	 *   武器（params.sockets）：每步一个点，位置用武器的刀根 / 刀尖，时钟按真实时间走，弧由 BladeRibbon 的样条细分去补。
	 * 带宽 = 层宽 × slashProfile(进度)；带子贴着刀尖一侧。顿帧（h = 0）不调用。
	 */
	_feed( h, f, sampling, root, tip ) {

		const K = SLASH, S = this.scale, sw = this.swing, low = this.director.tier === 'low';
		const sockets = !! this.params.sockets;
		const span = Math.abs( sw.to - sw.from ), f0 = this.fPrev, gap = span * ( f - f0 );
		const moved = sampling && this.started && ! sockets && ( gap >= slashStepDeg( f0 ) / 2 || ( f >= 1 && gap >= 0.75 ) );
		const first = sampling && ( ! this.started || sockets );
		if ( sampling ) this.started = true;
		const fs = this._fs, n = moved ? slashSteps( f0, f, span, fs ) : 0;
		if ( moved ) this.fPrev = f;

		for ( const [ r, L ] of this._layers() ) {

			if ( low && r !== this.body ) {

				r.update( h );
				continue;

			}

			const out = L.out * this.sp * S, wd = L.width * this.sp * S, a = this._a, b = this._b;
			if ( moved ) {

				for ( let i = 0, fa = f0; i < n; i ++ ) {

					// 往里收的层（inner）连外沿一起按带宽倍率收：两头变尖的地方它仍然落在刀身里面，不会在尾巴下面单独挂一道淡影
					const fi = fs[ i ], ang = sw.from + ( sw.to - sw.from ) * fi, pf = slashProfile( fi ), edge = this.radius + ( out < 0 ? out * pf : out );
					sw.point( ang, edge, b );
					sw.point( ang, edge - wd * pf, a );
					r.update( K.sweep * ( fi - fa ), a, b );
					fa = fi;

				}

			} else if ( first && ! sockets ) {

				// 挥砍采样的起点：进度 0，宽度 0 的那个尖，就取在圆弧上
				sw.point( sw.from, this.radius + out, b );
				r.update( h, b, b );

			} else if ( first ) {

				// 武器模式：每步一个点，刀尖在外、往刀根方向量出带宽（往里收的层同样连外沿一起按带宽倍率收）
				const len = Math.max( 1e-6, Math.hypot( tip.x - root.x, tip.y - root.y, tip.z - root.z ) );
				const dx = ( tip.x - root.x ) / len, dy = ( tip.y - root.y ) / len, dz = ( tip.z - root.z ) / len, pf = slashProfile( f ), w = wd * pf, o = out < 0 ? out * pf : out;
				b.set( tip.x + dx * o, tip.y + dy * o, tip.z + dz * o );
				a.set( b.x - dx * w, b.y - dy * w, b.z - dz * w );
				r.update( h, a, b );

			} else if ( ! sampling || f >= 1 || sockets ) r.update( h ); // 起手、挥完之后：按真实时间变老。挥砍段里刀没动的那一步不走时钟

		}

	}

	_showGlint( pos, size, life, gain ) {

		this.glint.position.copy( pos );
		this.glint.scale.setScalar( size );
		this.glint.material.userData.u.gain.value = gain;
		this.glintAt = this.tc;
		this.glintLife = life;
		this.glintSize = 1;

	}

	_onHit() {

		const K = SLASH, S = this.scale, R = this.R, p = this.params, d = this.director;
		this.hitDone = true;
		// 局部闪光过 Director 限流（1 秒内第 4 次起不放行；减闪封顶 0.15）。一刀只申请一次，Smash 用同一个放行系数
		this.flash = d.requestFlash( 1 );
		// 刀在命中处的走向（切线 × 挥砍方向）
		const { u: U, v: V } = this.swing.basis, a = this.hit.angle * Math.PI / 180, sg = this.swing.dir;
		this._dir.set( ( - Math.sin( a ) * U[ 0 ] + Math.cos( a ) * V[ 0 ] ) * sg, ( - Math.sin( a ) * U[ 1 ] + Math.cos( a ) * V[ 1 ] ) * sg, ( - Math.sin( a ) * U[ 2 ] + Math.cos( a ) * V[ 2 ] ) * sg );
		d.emitHit( this, { point: this._hit, power: this.power, index: p.index ?? 0, role: this.role, dir: this._dir,
			shake: ( p.shake ?? R.shake ) * this.power, hitStop: p.hitStop ?? R.hitStop } );
		this.sparks.ps.emitter.position.copy( this._hit );
		this.sparks.ps.emitter.quaternion.copy( this._q.setFromUnitVectors( AXIS_Z, this._dir ) );
		this.fire( this.sparks, R.sparks * this.power );
		if ( R.smash ) this.child( 'smash', { position: this._hit, power: this.power, dir: this._dir, flash: this.flash, scale: this.spawnScale } );
		else if ( this.flash > 0 ) this._showGlint( this._hit, K.hitFlash.size * this.sp * S * ( 0.5 + 0.5 * this.flash ), K.hitFlash.life, 2.2 * this.flash + 0.4 );
		if ( this.flash > 0 ) {

			this._lightPos.copy( this._hit ).addScaledVector( this._dir, - 0.3 * S );
			d.light( { position: this._lightPos, color: K.light.color, intensity: K.light.intensity * this.flash * this.power * S * S, distance: K.light.distance * S, env: K.light.env } );

		}

		if ( R.chroma > 0 ) d.requestChroma( R.chroma, K.chromaSeconds ); // 减动模式与 low 档由 Director 归零

	}

	update( dt ) {

		const K = SLASH, S = this.scale, h = dt.sparks, p = this.params, sw = this.swing;
		this.t += h;
		this.tc += dt.core;
		const st = sw.sample( this.t, this.radius * 0.3, this.radius, this._root, this._tip );
		const f = clamp01( ( st.angle - sw.from ) / ( sw.to - sw.from ) );
		const sampling = st.sampling;
		// 起手 K.glint.at 处，剑尖闪一个星芒（很小的局部亮点，不占闪光限流的名额）
		if ( ! this.glinted && this.t >= K.windup * K.glint.at ) {

			this.glinted = true;
			this._showGlint( p.sockets ? p.sockets.tip : this._tip, K.glint.size * this.sp * S, K.glint.life, 2.2 );

		}

		// 武器的刀根 / 刀尖：给了 sockets 用武器的，否则用挥砍采样的
		const root = p.sockets ? p.sockets.root : this._root, tip = p.sockets ? p.sockets.tip : this._tip;
		if ( p.pose && ! p.sockets ) {

			p.pose.root.copy( root );
			p.pose.tip.copy( tip );
			p.pose.phase = st.phase;

		}

		if ( h > 0 ) this._feed( h, f, sampling, root, tip );
		if ( this.hit && ! this.hitDone && this.t >= this.hit.t ) this._onHit();
		// 延尾：最后 tailOut 秒整体淡出（预乘的 body 连遮挡一起淡）
		const fade = 0.5 + 0.5 * Math.cos( Math.PI * clamp01( ( this.t - ( this.tEnd - K.tailOut ) ) / K.tailOut ) );
		for ( const [ r, L ] of this._layers() ) r.uIntensity.value = L.hdr * ( L === K.layers.body ? 1 : this.R.gain ) * fade;
		this.body.uOcclusion.value = K.layers.body.occlusion * fade;
		// 星芒 / 十字闪：先猛地张开、再缩没
		const gx = this.glintAt >= 0 ? ( this.tc - this.glintAt ) / this.glintLife : 1;
		const gOn = gx < 1;
		this.glint.visible = gOn;
		if ( gOn ) this.glint.material.userData.u.size.value = ( 0.35 + 0.65 * sstep( 0, 0.25, gx ) ) * Math.pow( 1 - gx, 0.7 );
		return this.t < this.tEnd || gOn || this.liveParticles() > 0;

	}

}

/**
 * 层清单（这一刀开始 = 0）。命中时刻随参数变，这里按挥砍进度 0.6 处命中估（起手 0.12 s + 约 0.05 s）。
 * hdr：body 近白 × 1；inner 本色 × 0.32 × 贴图强度；gold 2.6；星芒 2.2；火花 2.4；光源不画颜色。low 档只有 body（inner / gold 两条带不建）。
 */
export const SLASH_LAYER_LIST = Object.freeze( [
	{ id: 'glint', role: 'flash', start: SLASH.windup * SLASH.glint.at, life: SLASH.glint.life, blend: 'additive', hdr: 2.2, parts: 'glint' },
	{ id: 'body', role: 'body', start: SLASH.windup, life: SLASH.sweep + SLASH.layers.body.life, blend: 'premult', hdr: 1, parts: 'body' },
	{ id: 'inner', role: 'body', start: SLASH.windup, life: SLASH.sweep + SLASH.layers.inner.life, blend: 'additive', hdr: SLASH.layers.inner.hdr, parts: 'inner' },
	{ id: 'gold', role: 'core', start: SLASH.windup, life: SLASH.sweep + SLASH.layers.gold.life, blend: 'additive', hdr: 2.6, parts: 'gold' },
	{ id: 'sparks', role: 'sparks', start: SLASH.windup + 0.05, life: SLASH.sparks.life[ 1 ], blend: 'additive', hdr: 2.4, parts: 'sparks' },
	{ id: 'light', role: 'light', start: SLASH.windup + 0.05, life: 0.15, blend: 'none', hdr: 0 }
] );

/**
 * 一刀：priority 3（命中，满额也不被拒）。三连要同时在场三个实例（上一刀的带子还没熄），maxPool / preload 至少 3。
 * flashes 声明命中闪光的时刻（相对这一刀开始，秒；按挥砍进度 0.6 处命中估，实际时刻随 hitPoint 变，hit 事件里有准确的）。
 * 粒子上限按终结击力量 1.5（high 档 12 × 1.6 × 1.5 ≈ 29 颗）留余量。贴图要先 loadAtlasSet。
 */
export function bladeSlashDef( { id = 'slash', maxPool = 4, preload = 3, smash = 'smash' } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		children: { smash }, // 终结击的子特效（M11 Smash）：预热时检查注册了没有；spawn 参数 smash: null = 不出
		layerList: SLASH_LAYER_LIST,
		layerLint: { dark: false }, // 冰 / 光元素的刀光没有暗层（layer-lint.js：冰、光这类传 dark: false）
		budget: { maxParticles: 40 },
		timeline: { first: SLASH.windup * SLASH.glint.at, last: SLASH.windup + SLASH.sweep, end: SLASH.windup + SLASH.sweep + SLASH.layers.body.life * SLASH.roles.final.life },
		flashes: [ SLASH.windup + 0.05 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new BladeSlashInstance( director, def )
	};

}
