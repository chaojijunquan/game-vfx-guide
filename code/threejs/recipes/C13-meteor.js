// C13 —— 陨石（N7 大招简版 · N3 冲击）：天上砸下来的火团 + 落地冲击（冲击壳 r ∝ x^0.4、爆炸、贴地环、焦坑地裂、碎石、扬尘、余烬、击飞）
//
// 配方：C13 冲击壳（ultra-elements Shockwaves：r = r0 + (r1 − r0)·x^0.4、自发光 (1 − x)³，G2 §1.2 R12）· C01 通用冲击叠层（光源 → 辉光 → 火 → 地面环和贴花 → 尘 → 颗粒）·
//       M13 贴地冲击环（粗细 1 → 0 easeOutCubic；半径跟冲击壳走）· C06 节拍表（meteor-core.js METEOR_BEATS）· K05 compute 击飞（K05-compute-knockback.js，
//       只在 high 且 WebGPU；否则 quarks 爆散代替）。火、烟、余烬复用 D1 的贴图与材质（sprite-fx.js 的火团 / 火舌 / 爆炸 / 尘团，C12 的拉伸烟丝），按实例建。
// 画法（ART-D6）：
//   陨石（MeteorInstance，sight → hit）：火团头（单帧火团流动扭曲 + 光晕，越近越亮越大）+ 火舌尾（循环火舌序列帧，转到屏幕里速度的反方向，越快越长）
//     + 烟迹（C12 拉伸烟丝，按飞过的距离发，寿命 0.9–1.5 s：天上留一道慢慢散开的暗烟，亮场里靠它读出轨迹）+ 掉落余烬 + 跟随点光（越近越亮，照亮法阵和木桩：落地前的光照预告）。
//   冲击（MeteorImpactInstance，hit → end）：
//     地面一张面片（一层）：闪光光池（过闪光限流）→ 焦黑地（噪声边）→ 焦坑（坑底暗、朝光一侧坑壁亮、坑沿一圈亮边）→ 熔缝（地裂数据贴图，刚裂开时白热 → 橙 → 红 → 暗缝，
//       各缝按到达时刻自己冷却）→ 贴地冲击环（跟冲击壳的 x^0.4 前沿走，前沿被火光照暖、往后是土色、尾边按噪声撕开，外侧一道细暗边）→ 地上的火星点；外缘都按噪声淡出。
//     冲击壳（ART-D6-FIX P1-4：原来的压扁半球读成「玻璃罩」、把火团扣在里面）：贴地往外推的一圈矮墙（开口圆柱带，高 = 半径 × 0.2、封顶 0.36 m），
//       墙顶与贴地一圈都是软边、竖向噪声条纹往上卷（热浪的扭曲感），侧面（轮廓处）浓、正对相机处淡 —— 读成一圈气浪而不是罩子；
//       自发光 (1 − x)³（乘闪光放行系数）、透明度 (1 − x)³（随扩张快速淡掉）。
//     爆炸：一张公告板（high / med 烘焙的「爆炸转烟」序列帧 + 单帧火团；low 单帧火团 + 烟团），白热与辉光乘闪光放行系数。
//     扬尘（只 high）：一张贴地尘团面片（横向推开、往上翻，按场景环境光上色，头几帧被火光打暖）。
//     碎石：一次绘制的实例化网格（自己抖过顶点的二十面体，受光三档 + 烧红的一面慢慢冷）。
//     击飞：high + WebGPU 用 K05 compute（512 颗碎屑：烧红 → 冷成暗土，重力、阻尼、落地弹一次）；其余档位 / WebGL2 用 quarks 爆散（拉伸火星）。
//     余烬：quarks（ember 图集），甩出去、被湍流带着往上飘（low 不出）。
//   亮场景（正午）：按 Director.ambientLight 的亮度（sceneLit）调整焦黑地、环外暗边、尘与碎屑的受光，靠明暗结构读出，不整体加亮。
// 光敏：放行系数跟着这一发的预警法阵（法阵出场时按整招 1 + METEOR_FLASH_UNITS 份申请过；没有法阵时陨石出场自己按 METEOR_FLASH_UNITS = 2 份申请，
//   全放行才算放行），命中时交给冲击（params.flash）—— 越来越亮的火团、跟随光、法阵圈心的光照预告、
//   命中的光池 / 白热 / 辉光 / 冲击壳自发光 / 熔缝白热 / 碎屑烧红 / 余烬 / 瞬时光源都乘这一个放行系数（出场和命中隔固定的 flight 秒，1 秒窗口里放行的发数不变）。
//   被限流的一发（放行 0）是「暗画的弱化版」（METEOR_DIM）：火团头、火舌还有火色（亮度 × 0.42、小一号），没有光晕、不点灯、不拖烟，
//   落地是小一号的暗火转烟、少量碎石和焦坑，震屏减到 0.25；减闪模式封顶 0.15。示范里放不放行先过闪光闸（meteor-core MeteorFlashGate）。
//   火团落地：命中前几帧火团底边已经插进地面（贴地软边接住，看得到陨石砸进地里）；命中那一帧火团头收掉、同一位置的爆炸接上
//   （ART-D6-FIX：原来头在 0.1 s 里淡掉，和爆炸、地面叠成三层，low 档全画面 overdraw 顶到 3）。
// 时钟（顿帧分层）：冲击壳、地面、爆炸走 core；碎石、击飞、火星走 sparks（顿帧结束一起飞出）；扬尘、余烬走 ambient。
// GPU 资源：每个实例自己的几何、材质、地裂数据贴图、compute 缓冲（dispose 时一起释放）；共享的 atlas 贴图不释放；没有模块级共享 uniform。
import {
	Mesh, Sprite, PlaneGeometry, CylinderGeometry, IcosahedronGeometry, MeshBasicNodeMaterial, DataTexture, RGBAFormat, UnsignedByteType, LinearFilter,
	ClampToEdgeWrapping, DoubleSide, FrontSide, Vector3, Matrix4, Quaternion, Euler, Color, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor
} from 'three/webgpu';
import {
	uniform, uv, vec2, vec3, float, texture, smoothstep, mix, max, min, abs, exp, atan, step, color, dot, normalWorld, normalView, positionViewDirection, positionGeometry, pow,
	positionWorld
} from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { atlasTexture, atlasInfo, hasAtlas } from '../atlas.js';
import { radialTexture } from '../textures.js';
import { envelope } from '../envelope.js';
import { PALETTE } from '../palette.js';
import { withNativeRandom } from '../rng.js';
import { burstFrame, burstDuration, burstCurves, spriteBurstCurves, dustCurves, dissolveParams, flipbookFrame, sstep, SPRITE_BURST } from '../atlas-core.js';
import { burstMaterial, spriteBurstMaterial, dustMaterial, flameTailMaterial, fireBallMaterial } from '../sprite-fx.js';
import { additiveMaterial, premultMaterial, gradient, curveKeys, burstSystem, rateSystem, RenderMode, ConeEmitter, SphereEmitter } from './K01-quarks.js';
import { smokeWispSystem } from './C12-fire-smoke.js';
import { sceneLit } from './shield-core.js';
import { ComputeKnockback } from './K05-compute-knockback.js';
import {
	METEOR_BEATS, METEOR_FLIGHT, METEOR_IMPACT, METEOR_GROUND, METEOR_TIERS, METEOR_DIM, meteorTier, KNOCKBACK, useCompute, flightProgress, flightSpeed,
	shellRadius, shellGlow, shellAlpha, shellHeight, groundRingRadius, groundRingWidth, groundRingFade, crackHeat, groundFade, requestFlashUnits, METEOR_FLASH_UNITS,
	crackLayout, rasterizeCracks, rockSeed, rockPose, easeOutCubic, smooth01, nextGroundSeq, restackGround, blastEnvelope
} from './meteor-core.js';

export { METEOR_FLIGHT, METEOR_IMPACT, METEOR_GROUND, METEOR_TIERS, meteorTier, useCompute };

const FIRE = PALETTE.fire, EARTH = PALETTE.earth;
const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const UP = new Vector3( 0, 1, 0 );
const AXIS_Z = new Vector3( 0, 0, 1 );
const lin = ( hex ) => new Color( hex ).toArray();
/** 场景光向（舞台太阳 (−4, 9, 6)）在地面上的投影方向（同 M13：没有读场景灯的方向）。 */
const SUN = new Vector3( - 4, 9, 6 ).normalize();
const SUN_XZ = [ - 4 / Math.hypot( 4, 6 ), 6 / Math.hypot( 4, 6 ) ];
/** 贴地软边的高度（米）：面片在离地这么高以内淡到 0（不被地面切出直线）。 */
const GROUND_SOFT = 0.22;

/**
 * 朝相机的面片贴地软边：colorNode / opacityNode 乘按世界高度的淡入（premult：两个一起乘）。soft：软边高度（米）。
 * offU（米）：SpriteNodeMaterial 的 positionWorld 是「没按 center 平移、没转向相机」的面片顶点（three 在 setupPositionView 里才减 center − 0.5），
 * center.y ≠ 0.5 的公告板要把 (0.5 − center.y) × 竖向缩放 加回来，软边才在真实的离地高度上（ART-D6-FIX P1-6：爆炸 center.y 0.40、边长 2.7 m，
 * 不补的话软边实际在离地 0.27 + 0.12 m，火团下半截被淡掉，看起来悬在半空）。
 */
function groundSoft( m, floorU, soft = GROUND_SOFT, offU = null ) {

	const h = positionWorld.y.sub( floorU );
	const k = smoothstep( 0, soft, offU ? h.add( offU ) : h );
	m.colorNode = m.colorNode.mul( k );
	m.opacityNode = m.opacityNode.mul( k );
	m.needsUpdate = true;

}

/** 哑火（被限流的一发）的整体量级：爆炸缩到 0.55 + 0.45 × FIZZLE、贴地环与爆炸不透明度乘它。 */
const FIZZLE = 0.25;
/** 碎石出生点往外挪多少（米）：从焦坑沿崩出。 */
const ROCK_RIM = 0.55;
/** 余烬在命中后多久甩出（秒，ambient 时钟）：火转烟时从烟里飘出来；不和碎石、冲击壳同时叠在爆炸芯上（overdraw）。 */
const EMBER_DELAY = 0.25;
/** 爆炸公告板的贴地软边（米）：比火团头的软边窄（爆炸中心压在地面上，火从接触点往上翻，软边太高会读成火悬在半空）。 */
const BLAST_SOFT = 0.12;
/** 冲击地面面片的半边长（米）：比环的最大半径多一圈噪声起伏的余量。 */
const GROUND_HALF = 3.0;

/** low 档单帧烟团的受光色（线性，乘场景环境光）：和 high / med 烘焙「爆炸转烟」的暖灰同色相（烘焙帧 40 去预乘均值 ≈ sRGB (0.47, 0.39, 0.38)），
 *  原来用 SPRITE_BURST 的中性灰（0.47, 0.44, 0.42），三档对照里 low 是一团冷灰烟（ART-D6-FIX P2）。 */
const SMOKE_TINT = Object.freeze( [ 0.5, 0.41, 0.37 ] );
/** 转烟后的烟、贴地尘团在亮场里减薄的比例（暗场减一半）。 */
const SMOKE_THIN = 0.35;
/** 亮场里烟、尘后半段再散掉的比例（乘场景亮度 lit；暗场不动）。 */
const SMOKE_LATE = 0.7;

/** 外观参数（ART-D6 看图定）。颜色 sRGB。 */
export const METEOR_LOOK = Object.freeze( {
	char: 0x120a06, crackDark: 0x0e0704, wall: 0x8a5a34, rimLight: 0xe0b98a, rimDark: 0x24160c,
	molten: Object.freeze( [ 0xfff2c8, 0xffa040, 0xd2380c, 0x3a0e04 ] ), // 熔缝：白热 → 橙 → 红 → 冷
	dustHi: 0xd8c3a2, dustMid: 0xa48a6c, dustLo: 0x6a5644, ringLip: 0x1e130b,
	rock: Object.freeze( [ 0x2e2018, 0x5e4632, 0x9a7a58 ] ),
	shellHot: 0xffd8a0, shellDust: 0xbfa888,
	pool: 0xff8a3a
} );

const premult = ( m ) => {

	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

};

const over = ( acc, c, k ) => ( { rgb: c.mul( k ).add( acc.rgb.mul( float( 1 ).sub( k ) ) ), a: k.add( acc.a.mul( float( 1 ).sub( k ) ) ) } );
const glowAdd = ( acc, c ) => ( { rgb: acc.rgb.add( c ), a: acc.a } );

// =====================================================================================================================
// 陨石（sight → hit）
// =====================================================================================================================

export class MeteorInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.from = new Vector3();
		this.to = new Vector3();
		this.dir = new Vector3();
		this.pos = new Vector3();
		this.prev = new Vector3();
		this.lightPos = new Vector3();
		this.tmp = new Vector3();
		const F = METEOR_FLIGHT, tiles = atlasTexture( 'tiles' ), loop = atlasInfo( 'fire_loop' );
		this.loop = loop;
		this.flame = this.addMesh( new Sprite( flameTailMaterial( { atlas: atlasTexture( 'fire_loop' ), grid: loop.grid, frames: loop.frames, tiles } ) ), 0.7 );
		this.flame.center.set( 0.5, F.tail.root );
		this.head = this.addMesh( new Sprite( fireBallMaterial( { fire: atlasTexture( 'fire_ball' ), tiles } ) ), 1.0 );
		this.flame.renderOrder = RENDER_ORDER.body;
		this.head.renderOrder = RENDER_ORDER.body + 1;
		// 贴地软边（ART-D6-FIX P1-6）：火团最后几帧插进地面，插进去的那截按世界高度淡掉（不被地面深度切出水平直边）
		// 火舌不加：它转向速度方向（material.rotation），positionWorld 不含这个旋转，按它算的高度不对；火舌根在火团身后，落地前那一下由火团头盖住
		this.floorU = uniform( 0 );
		groundSoft( this.head.material, this.floorU );
		// 烟迹（C12 拉伸烟丝，按飞过的距离发）：寿命拉长到 0.9–1.5 s、更粗，天上留一道慢慢散开的暗烟
		const SM = F.smoke;
		this.smoke = this.addSystem( smokeWispSystem( { seed: 9, soft: false, life: SM.life, width: SM.width, speed: [ 0.3, 2.2 ], cone: 0.5, radius: 0.3, damp: 2.4,
			stretch: 0.25, minLen: 2.2, rise: 0.5, intensity: 0.55 } ), { layer: 'ambient', spacing: SM.spacing } );
		this.embers = null;
		this._tierLayers( director.tier );

	}

	/** 掉落余烬：low 档不建（预算按实例结构数发射器）。 */
	_tierLayers( tier ) {

		if ( ! meteorTier( tier ).embers || this.embers ) return;
		const E = METEOR_FLIGHT.embers;
		this.embers = this.addSystem( rateSystem( {
			material: premultMaterial( atlasTexture( 'ember' ), { emissive: 0.8 } ),
			life: E.life, speed: E.speed, startSize: E.size, radius: 0.3, damp: 1.6,
			turbulence: { scale: 0.5, strength: 3.0, timeScale: 1.2, seed: 23 },
			color: gradient( [ [ 0, 1, 1, 1, 1 ], [ 0.6, 1, 1, 1, 1 ], [ 1, 0, 0, 0, 0 ] ] ),
			size: curveKeys( [ [ 0, 1 ], [ 0.5, 0.8 ], [ 1, 0.3 ] ] ),
			shade: { tiles: { cols: 2, rows: 2, random: true, loops: 0 }, hdr: [ [ 0, 1.7 ], [ 1, 0.9 ] ] },
			force: [ 0, - 1, 0, 6 ], renderOrder: RENDER_ORDER.sparks
		} ), { layer: 'sparks', baseRate: E.rate } );

	}

	/**
	 * params：{ position（落点，世界；y 取地面）, from（天上的起点，世界）, flight = METEOR_FLIGHT.flight（秒）, floorY = 0, telegraph?（这一发的预警法阵句柄）}
	 * 出场（sight）就在天上，越飞越快，flight 秒后落地：发 hit 事件（role 'meteor'）、生成冲击子特效，火团交给冲击层。
	 * 出场时申请这一发的闪光（放行系数 flash 乘到所有亮层，命中时交给冲击；也设给法阵的光照预告）。
	 */
	start( p ) {

		if ( ! p.position || ! p.from ) throw new Error( `${ this.def.id }：需要落点 position 与起点 from（Vector3）` );
		this.to.copy( p.position );
		this.from.copy( p.from );
		this.floorY = p.floorY ?? 0;
		this.floorU.value = this.floorY;
		this.flight = p.flight ?? METEOR_FLIGHT.flight;
		// 火团中心飞到落点上方 endLift 处（< 可见半径 contact：底边插进地面，贴地软边接住）；命中点、冲击在地面落点
		this.aim = ( this.aim || new Vector3() ).copy( this.to ).setY( this.floorY + METEOR_FLIGHT.endLift * this.scale );
		this.dir.subVectors( this.aim, this.from );
		this.distance = this.dir.length();
		this.dir.normalize();
		this.t = 0;
		this.clock = 0;
		this.phase = 'flight';
		this.lit = sceneLit( this.director.ambientLight( 0.5 ).lum ); // 白天跟随光收一点（照亮地面的那片不冲成高亮）
		// 放行系数：跟着这一发的预警法阵（法阵出场时已按整招申请过）；单独用（没有法阵）时自己按 METEOR_FLASH_UNITS 份申请
		this.tgHandle = p.telegraph || null; // 句柄（按代号认：池化实例回收后再出场的不算）
		const tg = p.telegraph && p.telegraph.active ? p.telegraph._inst : null;
		const k = this.flash = tg && typeof tg.flash === 'number' ? tg.flash : requestFlashUnits( ( x ) => this.director.requestFlash( x ), METEOR_FLASH_UNITS );
		if ( tg && typeof tg.setGlowGain === 'function' ) tg.setGlowGain( k );
		this.pos.copy( this.from );
		this.prev.copy( this.from );
		this.tailOn = meteorTier( this.director.tier ).tail !== false; // low 不画火舌（overdraw 余量）
		this.flame.visible = this.tailOn;
		this.head.visible = true;
		this.smoke.ps.emitter.position.copy( this.from );
		this.smoke.ps.emitter.quaternion.setFromUnitVectors( AXIS_Z, this.dir.clone().negate() );
		this.breakTrail( this.smoke );
		if ( this.embers ) {

			this.embers.ps.emitter.position.copy( this.from );
			this.embers.phase = k > 0 ? 1 : 0;

		}

		this.lightPos.copy( this.from );
		this.light = k > 0 ? this.director.light( { position: this.from, color: METEOR_FLIGHT.light.color, intensity: 0, rise: 0.001, decay: Infinity,
			distance: METEOR_FLIGHT.light.distance * this.scale, follow: this.lightPos } ) : null;
		this.update( ZERO_DT );

	}

	onTier( tier ) {

		const n = this.systems.length;
		withNativeRandom( () => this._tierLayers( tier ) );
		if ( this.systems.length !== n ) this._applyScale();
		if ( this.embers ) this.embers.phase = meteorTier( tier ).embers && this.phase === 'flight' && this.flash > 0 ? 1 : 0;
		this.tailOn = meteorTier( tier ).tail !== false;
		if ( this.phase === 'flight' ) this.flame.visible = this.tailOn;

	}

	update( dt ) {

		const h = dt.core;
		this.t += h;
		this.clock += h;
		if ( this.phase !== 'flight' ) return this.liveParticles() > 0;
		const k = this.flash;
		const F = METEOR_FLIGHT, S = this.scale, cam = this.director.camera;
		const u = clamp01( this.t / this.flight );
		this.prev.copy( this.pos );
		this.pos.copy( this.from ).addScaledVector( this.dir, this.distance * flightProgress( u ) );
		const vel = flightSpeed( u, this.distance );
		// 进入时的亮度递增：越近越亮、越大（远处是一颗小亮点，最后 0.3 s 冲到满）
		const near = Math.pow( u, 1.6 );
		const r = F.radius * S * ( 0.55 + 0.45 * near );
		const hu = this.head.material.userData.u, fu = this.flame.material.userData.u;
		this.head.position.copy( this.pos );
		hu.phase.value = ( this.clock / 0.7 ) % 1;
		// 被限流的一发：暗画的弱化版（METEOR_DIM.fire：还有火色、不发亮，没有光晕；连放时一颗颗亮火团划过画面也是明暗跳变）
		const dim = METEOR_DIM.fire + ( 1 - METEOR_DIM.fire ) * k;
		hu.gain.value = ( F.head.gain0 + ( F.head.gain1 - F.head.gain0 ) * near ) * dim;
		hu.halo.value = ( F.head.halo0 + ( F.head.halo1 - F.head.halo0 ) * near ) * k;
		// 火舌：面片绕火根转到「速度反方向」在屏幕上的方向；越对着相机越短
		const tv = this.tmp.copy( this.dir ).negate().transformDirection( cam.matrixWorldInverse );
		const proj = Math.hypot( tv.x, tv.y );
		const rot = proj > 1e-4 ? Math.atan2( tv.y, tv.x ) - Math.PI / 2 : 0;
		this.flame.material.rotation = rot;
		this.head.material.rotation = rot;
		const hs = r * F.head.size * ( k > 0 ? 1 : METEOR_DIM.size );
		// 不画火舌时（low）火团沿屏幕上的速度方向拉长、往身后挪一截（ART-D6-FIX2 P2：low 1.60 s 读成一颗没有方向的火球）；落地前 0.15 进度收回四成（着地那几帧接近圆形）
		const st0 = this.tailOn ? 0 : F.head.stretch * Math.min( 1, proj * 1.5 ), land = smooth01( ( u - 0.85 ) / 0.15 );
		const st = st0 * ( 1 - 0.6 * land );
		this.head.scale.set( hs * 0.92 * ( 1 - 0.12 * st ), hs * 1.12 * ( 1 + st ), 1 );
		if ( st0 > 0 ) this.head.position.addScaledVector( this.dir, - hs * 1.12 * st0 * ( 1 - land ) * 0.3 ); // 着地那一刻回到落点上（和爆炸接得上）
		const len = Math.min( F.tail.max, Math.max( F.tail.min, vel * F.tail.perSpeed ) ) * S;
		this.flame.position.copy( this.pos );
		const ts = k > 0 ? 1 : METEOR_DIM.size;
		this.flame.scale.set( r * F.tail.width * ts, Math.max( 1e-3, len * Math.max( 0.4, proj ) * ts ), 1 );
		fu.frame.value = flipbookFrame( this.clock, this.loop );
		fu.phase.value = ( this.clock * this.loop.fps / this.loop.frames ) % 1;
		fu.gain.value = F.tail.gain * ( 0.6 + 0.15 * near ) * dim; // 越近越亮只给一点（近景里火舌是一大片饱和橙，算高亮）
		fu.alpha.value = 1;
		// 烟迹从火舌尖后面发，按屏幕上走过的距离发（飞行方向贴着视线时一屏里叠不成一摞：间距按投影比例放大）；余烬从火团身上甩
		// 被限流的一发不拖烟（正午里一道道暗烟划过亮天空，连放时同样是明暗跳变）
		// 不画火舌时（low）烟迹密一倍（档位乘子 0.3 之后原来只剩 3 颗，读不出轨迹；ART-D6-FIX2 P2）
		this.smoke.spacing = k > 0 ? METEOR_FLIGHT.smoke.spacing * ( this.tailOn ? 1 : METEOR_FLIGHT.smoke.lowSpacing ) / Math.max( METEOR_FLIGHT.smoke.minScreen, proj ) : 1e9;
		this.smoke.ps.emitter.position.copy( this.pos ).addScaledVector( this.dir, - len * 0.95 ); // 火舌尖后面（不和火团、火舌叠在一起）
		if ( this.embers ) this.embers.ps.emitter.position.copy( this.pos );
		this.lightPos.copy( this.pos );
		if ( this.light ) this.light.peak = this.lightPeak = ( F.light.peak0 + ( F.light.peak1 - F.light.peak0 ) * near ) * S * S * k * ( 1 - 0.6 * this.lit ) * ( 1 + 0.08 * Math.sin( this.clock * 41 ) );
		if ( u >= 1 ) this._hit();
		return true;

	}

	_hit() {

		this.phase = 'fade';
		if ( this.embers ) this.embers.phase = 0;
		// 火团头和火舌命中那一帧收掉，同一位置的爆炸接上（爆炸从 lead 秒起播，命中那一帧已经是一大团火；头已经插在地里，位置接得上）：
		// 留着淡会和爆炸、冲击地面叠成三层（overdraw；low 档全画面顶到上限 3）
		this.flame.visible = false;
		this.head.visible = false;
		if ( this.light ) {

			// 跟随光交给冲击的瞬时光源（同一帧点亮），两盏不叠着亮
			this.director.releaseLight( this.light );
			this.light = null;

		}

		this.breakTrail( this.smoke );
		this.smoke.phase = 0;
		// 预警同一帧收掉（和冲击的地面层交接）
		const th = this.tgHandle;
		if ( th && th.active && typeof th._inst.land === 'function' ) th._inst.land();
		this.tgHandle = null;
		const H = METEOR_IMPACT.hit;
		// 被限流的一发震屏减到哑火档（连放时每 0.3 s 一次满幅震屏，正午近景里高反差的边跟着抖，也是明暗跳变）
		const shake = H.shake * ( this.flash > 0 ? 1 : METEOR_DIM.shake );
		this.director.emitHit( this, { point: this.to, power: H.power, index: 0, role: 'meteor', dir: this.dir, shake, hitStop: H.hitStop } );
		// 交接（ART-D6-FIX2 P1）：跟随光的强度与位置交给冲击的瞬时光源（同一盏灯接着亮、再往上升、再衰减），命中那一帧地面不暗一下
		this.child( 'impact', { position: this.to, floorY: this.floorY, dir: this.dir, scale: this.spawnScale, flash: this.flash,
			handoff: { light: this.lightPeak || 0, from: this.pos.clone() } } );

	}

	stop() {

		super.stop();
		if ( this.phase === 'flight' ) {

			this.phase = 'fade';
			this.flame.visible = false;
			this.head.visible = false;

		}

	}

	onHide() {

		if ( this.light ) {

			this.director.releaseLight( this.light );
			this.light = null;

		}

	}

	inspect() {

		return { phase: this.phase, flash: this.flash, t: +this.t.toFixed( 4 ), pos: this.pos.toArray().map( ( x ) => +x.toFixed( 3 ) ), distance: +this.distance.toFixed( 3 ), emitters: this.systems.length };

	}

}

/** 陨石的层清单（出场 = sight = 0；飞 1.45 s 落地）。hdr：火团 1.25、火舌 1.5 × 1.55、余烬 1.7；烟迹是暗层。 */
export const METEOR_LAYER_LIST = Object.freeze( [
	{ id: 'head', role: 'core', start: 0, life: METEOR_FLIGHT.flight, blend: 'premult', hdr: 1.6, parts: 'head' },
	{ id: 'tail', role: 'body', start: 0, life: METEOR_FLIGHT.flight, blend: 'premult', hdr: 2.3, parts: 'flame' },
	{ id: 'smoke', role: 'smoke', start: 1 / 60, life: METEOR_FLIGHT.flight + METEOR_FLIGHT.smoke.life[ 1 ], blend: 'premult', hdr: 0.6, parts: 'smoke' },
	{ id: 'embers', role: 'sparks', start: 1 / 30, life: METEOR_FLIGHT.flight + METEOR_FLIGHT.embers.life[ 1 ], blend: 'premult', hdr: 1.7, parts: 'embers' },
	{ id: 'light', role: 'light', start: 0, life: METEOR_FLIGHT.flight, blend: 'none', hdr: 0 }
] );

/** 陨石预设：sight 出场，flight 秒后落地并生成冲击（def.children.impact）。闪光在冲击里申请。 */
export function meteorDef( { id = 'meteor', impact = 'impact', maxPool = 8, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.projectile, maxPool, preload,
		children: { impact },
		layerList: METEOR_LAYER_LIST,
		layerLint: {},
		budget: { maxParticles: 220 },
		timeline: { first: 0, last: METEOR_FLIGHT.flight, end: METEOR_FLIGHT.flight + 0.8 },
		flashes: [],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new MeteorInstance( director, def )
	};

}

// =====================================================================================================================
// 冲击（hit → end）
// =====================================================================================================================

/**
 * 冲击地面面片（预乘，平躺）：光池 → 焦黑地 → 焦坑 → 熔缝 → 贴地冲击环 → 火星点，一个着色器里按前后叠（一层 overdraw）。
 * U：t（命中后秒数）、flash（光池强度，已乘放行系数）、charA、crater、reveal / cool（地裂揭示 / 冷却 0..1）、heat（缝里余热，已乘放行系数）、
 * ringR / ringW / ringA（米）、warm（环前沿被火光照暖的程度）、fade（整体）、lit（场景亮度 0..1）。
 */
function impactGroundMaterial( U, crackTex, noise, size ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const G = GROUND_HALF, E = METEOR_GROUND.cracks.extent, L = METEOR_LOOK;
	const q = uv().mul( 2 ).sub( 1 );
	const pm = vec2( q.x, q.y.negate() ).mul( G );
	const r = pm.length();
	const Ls = vec2( SUN_XZ[ 0 ], SUN_XZ[ 1 ] );
	const nz = texture( noise, pm.mul( 0.4 ) ).level( 0 );
	const nzL = texture( noise, pm.mul( 0.17 ).add( 2.3 ) ).level( 0 );
	const lit = U.lit;
	const amb = mix( float( 0.35 ), float( 1 ), lit ); // 坑壁、坑沿按场景亮度：暗场里不留一圈发白的坑沿

	// —— 焦黑地：半径 char，边缘按两层噪声撕开（不是一个圆盘）；正午更重一点（亮地上读出被烧过的一片）
	const charR = float( METEOR_IMPACT.char ).mul( nzL.r.mul( 0.5 ).add( 0.75 ) ).mul( nz.g.mul( 0.2 ).add( 0.9 ) );
	const charA = float( 1 ).sub( smoothstep( charR.mul( 0.55 ), charR, r ) ).mul( U.charA ).mul( mix( float( 0.62 ), float( 0.8 ), lit ) );
	let acc = { rgb: color( L.char ).mul( charA ), a: charA };

	// —— 焦坑：坑底暗、朝光一侧坑壁亮、坑沿一圈亮边
	const rc = nz.b.sub( 0.5 ).mul( 0.12 ).add( METEOR_IMPACT.crater );
	const rdir = pm.div( max( r, 1e-3 ) );
	const side = dot( rdir, Ls );
	const crater = float( 1 ).sub( smoothstep( rc.sub( 0.06 ), rc, r ) ).mul( U.crater );
	const wallLit = smoothstep( 0.2, 0.7, side.negate() ).mul( smoothstep( rc.mul( 0.62 ), rc.mul( 0.9 ), r ) );
	acc = over( acc, mix( color( L.crackDark ), color( L.wall ).mul( amb.mul( 0.8 ) ), wallLit.mul( 0.7 ) ), crater.mul( 0.88 ) );
	const rim = smoothstep( rc.sub( 0.02 ), rc.add( 0.01 ), r ).mul( float( 1 ).sub( smoothstep( rc.add( 0.05 ), rc.add( 0.15 ), r ) ) ).mul( U.crater );
	acc = over( acc, mix( color( L.rimDark ), color( L.rimLight ).mul( amb ), smoothstep( - 0.1, 0.35, side ) ), rim.mul( 0.7 ) );
	// 坑底的余热（乘放行系数；冷得比缝快）
	const pit = float( 1 ).sub( smoothstep( 0, rc.mul( 0.8 ), r ) ).mul( U.heat ).mul( U.crater );
	acc = glowAdd( acc, color( L.molten[ 1 ] ).mul( pit.mul( pit ).mul( 0.9 ) ) );

	// —— 熔缝：数据贴图（R 距离比 / 3、G 到达路程、B 半宽、A 编号；slam-core rasterizeCracks）
	const tuv = pm.div( 2 * E ).add( 0.5 );
	const inBox = step( max( abs( pm.x ), abs( pm.y ) ), float( E ) );
	const T = texture( crackTex, tuv ).level( 0 );
	const f = T.r.mul( 3 ).add( nz.r.sub( 0.5 ).mul( 0.45 ) );
	const arr = T.g, wn = T.b, cid = T.a;
	const vis = float( 1 ).sub( smoothstep( U.reveal.sub( 0.05 ), U.reveal.add( 0.001 ), arr ) );
	const k = U.cool;
	const e = float( 1 ).sub( smoothstep( 0, 1, k.mul( arr.mul( 0.9 ).add( 0.6 ) ).add( cid.sub( 0.5 ).mul( 0.25 ).mul( k ) ) ) ).mul( vis ).mul( inBox );
	const live = step( 0.03, e );
	const inside = float( 1 ).sub( smoothstep( e.sub( 0.16 ), e, f ) ).mul( live );
	const lip = float( 1 ).sub( smoothstep( e.add( 0.15 ), e.add( 0.6 ), f ) ).mul( float( 1 ).sub( inside ) ).mul( live );
	const depth = float( 1 ).sub( f.div( max( e, 1e-3 ) ) ).clamp( 0, 1 );
	// 余热：越靠里、越粗的缝越热；按到达路程各自晚一点开始冷却
	const hk = U.heat.mul( exp( arr.mul( - 1.6 ) ) ).mul( wn.mul( 0.5 ).add( 0.5 ) ).mul( depth.mul( 0.7 ).add( 0.3 ) );
	const molten = mix( mix( mix( color( L.molten[ 3 ] ), color( L.molten[ 2 ] ), smoothstep( 0.05, 0.3, hk ) ), color( L.molten[ 1 ] ), smoothstep( 0.3, 0.65, hk ) ),
		color( L.molten[ 0 ] ), smoothstep( 0.75, 1.0, hk ) );
	acc = over( acc, color( L.rimDark ), lip.mul( 0.55 ) );
	acc = over( acc, color( L.crackDark ), inside.mul( 0.95 ) );
	acc = glowAdd( acc, molten.mul( inside ).mul( smoothstep( 0.04, 0.25, hk ) ).mul( mix( float( 1.6 ), float( 1.2 ), lit ) ) );

	// —— 地上的火星点：焦黑地上零星烧红的点，冷却同缝
	const speck = smoothstep( 0.78, 0.86, nz.a ).mul( charA ).mul( U.heat ).mul( float( 1 ).sub( crater ) );
	acc = glowAdd( acc, color( L.molten[ 1 ] ).mul( speck.mul( 0.8 ) ) );

	// —— 贴地冲击环（M13 画法，半径跟冲击壳 x^0.4）：前沿亮、往后土色、尾边撕开；外侧细暗边
	const ang = atan( pm.y, pm.x );
	const rn = texture( noise, vec2( ang.mul( 3 / ( 2 * Math.PI ) ), 0.47 ) ).level( 0 );
	const streak = texture( noise, vec2( ang.mul( 14 / ( 2 * Math.PI ) ), r.mul( 0.3 ).sub( U.t.mul( 0.5 ) ) ) ).level( 0 );
	const R = U.ringR.mul( rn.b.sub( 0.5 ).mul( 0.08 ).add( 1 ) );
	const W = U.ringW.mul( rn.r.mul( 0.6 ).add( 0.7 ) );
	const x = R.sub( r ).div( max( W, 1e-3 ) );
	const far = smoothstep( 0.25, 0.9, r );
	const front = smoothstep( - 0.05, 0.0, x );
	const cut = mix( float( 0.8 ), rn.g.mul( 0.5 ).add( streak.g.mul( 0.12 ) ).add( 0.42 ), far );
	const torn = float( 1 ).sub( smoothstep( cut.sub( 0.06 ), cut, x ) );
	const thin = float( 1 ).sub( smoothstep( 0.25, 1.0, x ).mul( 0.5 ) ).mul( streak.r.sub( 0.5 ).mul( 0.35 ).mul( far ).add( 0.92 ) ).min( 1 );
	const body = front.mul( torn ).mul( thin ).mul( U.ringA );
	const core = float( 1 ).sub( smoothstep( 0.1, 0.2, x ) ).mul( rn.g.mul( 0.35 ).add( 0.65 ) );
	const mid = float( 1 ).sub( smoothstep( 0.35, 0.55, x.add( streak.r.sub( 0.5 ).mul( 0.25 ).mul( far ) ) ) );
	// 环是被扬起的土：按场景环境光上色（暗场是暗土色，不在黑地上扫出一圈亮带），前沿被火光照暖（乘放行系数，0.18 s 指数退）
	const dustAmb = mix( float( 0.3 ), float( 1 ), lit );
	const dustRgb = mix( color( L.dustMid ).mul( dustAmb.mul( 0.8 ) ), color( L.dustHi ).mul( dustAmb ), mid );
	const warmRgb = mix( dustRgb, color( FIRE.hi ).mul( 0.8 ), U.warm );
	const ringRgb = mix( dustRgb, warmRgb, core );
	const outline = smoothstep( - 0.22, - 0.12, x ).mul( float( 1 ).sub( smoothstep( - 0.07, - 0.03, x ) ) ).mul( U.ringA ).mul( mix( float( 0.25 ), float( 0.6 ), lit ) );
	acc = over( acc, color( L.ringLip ), outline );
	acc = over( acc, ringRgb, body.mul( mix( float( 0.8 ), float( 0.95 ), core ) ) );

	// —— 光池（命中那一下地面被照亮；乘放行系数，只加光不挡）
	const pool = exp( r.mul( r ).div( - 1.6 ) ).mul( U.flash );
	acc = glowAdd( acc, color( L.pool ).mul( pool ) );

	// 外缘统一按噪声淡出（面片四边都是透明的，不会被切出直边）
	const outer = float( 1 ).sub( smoothstep( 2.55, 2.95, r.mul( nz.g.mul( 0.1 ).add( 0.95 ) ) ) );
	m.colorNode = acc.rgb.mul( U.fade ).mul( outer );
	m.opacityNode = acc.a.min( 1 ).mul( U.fade ).mul( outer );
	m.maskNode = acc.a.add( pool ).add( acc.rgb.r ).mul( outer ).greaterThan( 0.003 );
	m.name = 'vfx:meteor:ground';
	return m;

}

/**
 * 冲击壳材质（贴地气浪，预乘，两面都画：近侧看外壁、远侧看内壁，读成一整圈）。几何是开口圆柱带（y 0 = 地面 .. 1 = 墙顶），按 (R, 墙高, R) 缩放。
 *   ART-D6-FIX2 P1（连放时落在旧焦坑上读成「玻璃培养皿 / 饼干模」：半透明的整圈墙 + 一道干净的顶边）：
 *   - 墙顶参差：每一列的顶高按沿圈一圈的低频噪声取（墙高的 0.4–1），从顶高的 1/4 处就开始往上淡，整圈没有一条连续的顶边；
 *   - 一股股土柱：竖向噪声条纹按阈值断开（条纹之间是空的），不是一层连续的膜；
 *   - 正对相机处只留 0.1（轮廓处浓）：圈里的地面不被一层灰膜罩住；
 *   - 颜色：贴地暗（被扬起的土挡着光）、往上亮，按场景环境光上色；前沿刚扫出来时被火光烧成白热（hot，乘放行系数）。
 * U：a（透明度包络）、hot、erode、t、lit。
 */
function shellMaterial( U, noise ) {

	const m = premult( new MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: DoubleSide } ) );
	const L = METEOR_LOOK;
	const facing = abs( dot( normalView, positionViewDirection ) );
	const rimK = pow( float( 1 ).sub( facing ), 1.6 );
	const y = positionGeometry.y; // 0（地面）.. 1（墙顶）
	const ux = uv().x; // 沿圈一圈 0..1
	const n1 = texture( noise, vec2( ux.mul( 9 ), y.mul( 0.7 ).sub( U.t.mul( 1.4 ) ) ) ).level( 0 );
	const n2 = texture( noise, vec2( ux.mul( 23 ).add( 0.31 ), y.mul( 1.3 ).sub( U.t.mul( 2.2 ) ) ) ).level( 0 );
	const streak = n1.g.mul( 0.65 ).add( n2.r.mul( 0.35 ) );
	// 每一列的顶高（墙高的 0.4–1）：沿圈低频噪声 × 条纹，墙顶参差、没有连续的顶边
	const col = texture( noise, vec2( ux.mul( 5 ).add( 0.17 ), 0.61 ) ).level( 0 );
	const top = col.b.mul( 0.6 ).add( 0.4 ).mul( streak.mul( 0.5 ).add( 0.75 ) ).min( 1 );
	const prof = smoothstep( 0.0, 0.1, y ).mul( float( 1 ).sub( smoothstep( top.mul( 0.25 ), top, y ) ) );
	// 一股股土柱：条纹之间断开
	const jets = smoothstep( 0.4, 0.62, streak );
	const keep = smoothstep( U.erode, U.erode.add( 0.22 ), streak.sub( y.mul( 0.35 ) ).add( 0.3 ) );
	const a = rimK.mul( 0.7 ).add( 0.1 ).mul( jets.mul( 0.8 ).add( 0.2 ) ).mul( keep ).mul( prof ).mul( U.a ).min( 1 );
	const amb = mix( float( 0.5 ), float( 1 ), U.lit );
	const dust = mix( color( L.dustLo ), color( L.shellDust ), streak.mul( 0.6 ).add( y.mul( 0.5 ) ).min( 1 ) ).mul( amb.mul( 0.8 ) );
	const hotRgb = color( L.shellHot ).mul( 1.8 );
	const rgb = mix( dust, hotRgb, U.hot.mul( float( 1 ).sub( y.mul( 0.5 ) ) ) );
	m.colorNode = rgb.mul( a );
	m.opacityNode = a.mul( float( 1 ).sub( U.hot.mul( 0.4 ) ) );
	m.maskNode = a.greaterThan( 0.004 );
	m.name = 'vfx:meteor:shell';
	return m;

}

/** 碎石（实例化网格，不透明）：三档受光 + 朝下一面烧红（U.heat，冷却同地裂）。 */
function rockMaterial( U ) {

	const m = new MeshBasicNodeMaterial( { side: FrontSide } );
	const n = normalWorld;
	const l = dot( n, vec3( SUN.x, SUN.y, SUN.z ) );
	const R = METEOR_LOOK.rock;
	const tone = mix( mix( color( R[ 0 ] ), color( R[ 1 ] ), step( - 0.15, l ) ), color( R[ 2 ] ), step( 0.5, l ) );
	const under = smoothstep( 0.1, - 0.6, n.y );
	m.colorNode = tone.mul( U.amb ).add( color( METEOR_LOOK.molten[ 1 ] ).mul( under.mul( U.heat ).mul( 1.4 ) ) );
	m.name = 'vfx:meteor:rocks';
	return m;

}

/** 碎石几何（同 M13 的做法，自己一份）：二十面体按整数哈希抖顶点，平面法线。 */
function rockGeometry() {

	const g = new IcosahedronGeometry( 1, 0 );
	const p = g.attributes.position;
	const key = ( x, y, z ) => `${x.toFixed( 3 )},${y.toFixed( 3 )},${z.toFixed( 3 )}`;
	const jit = new Map();
	let k = 0;
	for ( let i = 0; i < p.count; i ++ ) {

		const id = key( p.getX( i ), p.getY( i ), p.getZ( i ) );
		if ( ! jit.has( id ) ) jit.set( id, 0.7 + 0.45 * ( ( ( k ++ ) * 0.7548776662 ) % 1 ) );
		const s = jit.get( id );
		p.setXYZ( i, p.getX( i ) * s, p.getY( i ) * s * 0.78, p.getZ( i ) * s );

	}

	g.computeVertexNormals();
	return g;

}

const _q = new Quaternion(), _e = new Euler(), _m = new Matrix4(), _s = new Vector3(), _p = new Vector3();

export class MeteorImpactInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.noise = atlasTexture( 'tiles' );
		const T = meteorTier( director.tier );
		this.texSize = T.crackTex;
		this.crackData = new Uint8Array( this.texSize * this.texSize * 4 );
		this.crackTex = new DataTexture( this.crackData, this.texSize, this.texSize, RGBAFormat, UnsignedByteType );
		this.crackTex.magFilter = this.crackTex.minFilter = LinearFilter;
		this.crackTex.wrapS = this.crackTex.wrapT = ClampToEdgeWrapping;
		this.crackTex.generateMipmaps = false;
		this.crackTex.needsUpdate = true;
		this.center = new Vector3();
		this.lightPos = new Vector3();
		this.U = {
			t: uniform( 0 ), flash: uniform( 0 ), charA: uniform( 0 ), crater: uniform( 0 ), reveal: uniform( 0 ), cool: uniform( 0 ), heat: uniform( 0 ),
			ringR: uniform( 0 ), ringW: uniform( 0.1 ), ringA: uniform( 0 ), warm: uniform( 0 ), fade: uniform( 1 ), lit: uniform( 0 )
		};
		const gg = new PlaneGeometry( GROUND_HALF * 2, GROUND_HALF * 2 );
		gg.rotateX( - Math.PI / 2 );
		this.ground = this.addMesh( new Mesh( gg, impactGroundMaterial( this.U, this.crackTex, this.noise, this.texSize ) ), 0.5 );
		this.ground.renderOrder = RENDER_ORDER.ground;
		// 贴地层叠放（ART-D6-FIX2 P1）：按出场先后排在 GROUND_STACK.impact 里（新一发的贴地环不被前几发的焦坑盖住），预警法阵总在冲击地面上面
		this.groundKind = 'impact';
		this.groundMesh = this.ground;
		this.groundSeq = 0;
		// 冲击壳（贴地气浪）：开口圆柱带（单位半径、y 0..1），按 (R, 墙高, R) 缩放
		this.SU = { a: uniform( 0 ), hot: uniform( 0 ), erode: uniform( 0 ), t: uniform( 0 ), lit: uniform( 0 ) };
		const sg = new CylinderGeometry( 1, 1, 1, 64, 3, true );
		sg.translate( 0, 0.5, 0 );
		this.shell = this.addMesh( new Mesh( sg, shellMaterial( this.SU, this.noise ) ), 0.6 );
		// 气浪画在爆炸下面（ART-D6-FIX2 P1）：原来 core + 0.5 压在火上，近侧那片墙像一层膜挡在火团前面（「火团坐在玻璃皿里」）
		this.shell.renderOrder = RENDER_ORDER.body - 0.5;
		// 爆炸：有烘焙图集（high / med）用组合；没有（low）用纯单帧
		const tiles = this.noise;
		this.baked = hasAtlas( 'explosion' );
		if ( this.baked ) {

			const ex = atlasInfo( 'explosion' );
			this.track = ex.track;
			this.fireRadius = atlasInfo( 'fire_burst' ).rms_radius;
			this.blast = this.addMesh( new Sprite( burstMaterial( { atlas: atlasTexture( 'explosion' ), grid: ex.grid, frames: ex.frames, fire: atlasTexture( 'fire_burst' ), tiles } ) ), 0.9 );
			this.blast.center.set( this.track[ 0 ][ 0 ], 1 - this.track[ 0 ][ 1 ] );
			this.duration = burstDuration();

		} else {

			this.blast = this.addMesh( new Sprite( spriteBurstMaterial( { fire: atlasTexture( 'fire_burst' ), smoke: atlasTexture( 'smoke_puff' ), tiles } ) ), 0.9 );
			this.blast.center.set( 0.5, 0.48 );
			this.duration = SPRITE_BURST.duration;

		}

		this.blast.renderOrder = RENDER_ORDER.body;
		// 贴地软边：朝相机的面片下半截伸到地面以下，深度测试会把它齐刷刷切成一条水平直线（近景低机位最明显）——
		// 按片元的世界高度在离地 GROUND_SOFT 米内把颜色和不透明度一起淡到 0（premult），不改共用材质（每实例自己的材质）
		this.groundU = uniform( 0 );
		this.blastOff = uniform( 0 ); // (0.5 − center.y) × 竖向缩放（start 里按这一发的尺寸设）
		groundSoft( this.blast.material, this.groundU, BLAST_SOFT, this.blastOff );
		// 贴地尘团（只 high；med / low 少一层）
		this.dust = null;
		if ( hasAtlas( 'dust_burst' ) ) {

			const di = atlasInfo( 'dust_burst' );
			this.dust = this.addMesh( new Sprite( dustMaterial( { dust: atlasTexture( 'dust_burst' ), tiles, base: di.base } ) ), 0 );
			this.dust.center.set( 0.5, 1 - di.base );
			this.dust.renderOrder = RENDER_ORDER.smoke; // 尘团贴图底边就是地面（center 按 base 放），没有伸到地下的部分，不用软边

		}

		// 碎石
		this.RU = { amb: uniform( 1 ), heat: uniform( 0 ) };
		this.rocks = this.addInstanced( rockGeometry(), rockMaterial( this.RU ), METEOR_GROUND.rocks.count, 0.3 );
		this.rocks.renderOrder = RENDER_ORDER.core;
		this.seeds = [];
		this.layout = null;
		this.knock = null;
		this.debris = null;
		this.embers = null;
		this._tierLayers( director.tier );

	}

	/** 按档位补建：compute 击飞（high + WebGPU）/ quarks 爆散（其余）、余烬（low 不建）。运行中升档时 onTier 再调。 */
	_tierLayers( tier ) {

		const d = this.director, T = meteorTier( tier );
		if ( useCompute( tier, d.backend, d.renderer ) ) {

			if ( ! this.knock ) {

				this.knock = new ComputeKnockback( d.renderer, { count: KNOCKBACK.count } );
				this.knockMesh = this.addMesh( this.knock.mesh, 0.5 );
				this.knock.mesh.renderOrder = RENDER_ORDER.sparks;
				// 预热：建好就派发一次 init，管线在预热里编译（不在首次命中时卡一下）
				this.knock.reset( { center: new Vector3(), seed: 1, flash: 0 } );

			}

		} else if ( ! this.debris && T.debris ) {

			// quarks 爆散（代替 compute 击飞）：拉伸火星，烧红 → 暗；落地弹一下
			this.debris = this.addSystem( burstSystem( {
				material: additiveMaterial( radialTexture( { size: 16, power: 1.0 } ), { emissive: 0.8 } ),
				life: KNOCKBACK.life, speed: KNOCKBACK.speed, startSize: [ 0.02, 0.05 ], shape: new SphereEmitter( { radius: 1.1, thickness: 0.25 } ), // 从环带甩出（不在爆炸芯里叠成一团）
				renderMode: RenderMode.StretchedBillBoard, streak: { seconds: 0.03 },
				color: gradient( [ [ 0, 1, 1, 1, 0 ], [ 0.06, 1, 1, 1, 1 ], [ 0.7, 1, 1, 1, 1 ], [ 1, 1, 1, 1, 0 ] ] ),
				size: curveKeys( [ [ 0, 1 ], [ 0.6, 0.8 ], [ 1, 0.3 ] ] ),
				shade: { ramp: [ [ 0, FIRE.core ], [ 0.2, FIRE.main ], [ 0.55, FIRE.accent ], [ 1, 0x2a1a10 ] ], hdr: [ [ 0, 2.0 ], [ 0.3, 1.2 ], [ 1, 0.6 ] ] },
				force: [ 0, - 1, 0, KNOCKBACK.gravity ], damp: KNOCKBACK.drag, renderOrder: RENDER_ORDER.sparks
			} ), { layer: 'sparks', baseBurst: KNOCKBACK.burst, onFloor: { bounce: KNOCKBACK.bounce, friction: KNOCKBACK.friction } } );

		}

		if ( T.embers && ! this.embers ) {

			// 余烬：甩出去、被湍流带着往上飘（预乘 ember 图集）
			this.embers = this.addSystem( burstSystem( {
				material: premultMaterial( atlasTexture( 'ember' ), { emissive: 0.8 } ),
				life: [ 0.9, 1.75 ], speed: [ 1.5, 5.5 ], startSize: [ 0.07, 0.14 ], shape: new ConeEmitter( { radius: 1.0, thickness: 1, angle: 0.9 } ), damp: 2.2,
				turbulence: { scale: 0.6, strength: 2.8, timeScale: 0.9, seed: 37 },
				color: gradient( [ [ 0, 0, 0, 0, 0 ], [ 0.08, 1, 1, 1, 1 ], [ 0.7, 1, 1, 1, 1 ], [ 1, 0, 0, 0, 0 ] ] ),
				size: curveKeys( [ [ 0, 1 ], [ 0.5, 0.85 ], [ 1, 0.35 ] ] ),
				shade: { tiles: { cols: 2, rows: 2, random: true, loops: 0 }, hdr: [ [ 0, 1.8 ], [ 1, 0.9 ] ] },
				force: [ 0, 1, 0, 0.9 ], renderOrder: RENDER_ORDER.sparks
			} ), { layer: 'ambient', baseBurst: 14 } );

		}

	}

	/**
	 * params：{ position（落点，世界；y 取地面）, floorY = 0, dir?（来向）, flash?（陨石出场时申请到的放行系数；单独生成时没有，就在这里申请）}
	 * 出场即命中那一刻：放行系数乘到所有亮层、起冲击壳与贴地环、炸开、裂地、甩碎石与碎屑。
	 */
	start( p ) {

		const d = this.director, S = this.scale, I = METEOR_IMPACT;
		this.floorY = p.floorY ?? 0;
		this.groundU.value = this.floorY;
		this.center.set( p.position.x, this.floorY, p.position.z );
		this.t = 0;
		this.ts = 0;
		this.ta = 0;
		this.flash = p.flash !== undefined ? Math.min( 1, Math.max( 0, p.flash ) ) : requestFlashUnits( ( x ) => d.requestFlash( x ), METEOR_FLASH_UNITS );
		this.tierAtStart = d.tier;
		const T = meteorTier( d.tier );
		this.T = T;
		const rng = () => this.rng.next();
		this.layout = crackLayout( rng, METEOR_GROUND );
		rasterizeCracks( this.layout, this.texSize, this.crackData, METEOR_GROUND );
		this.crackTex.needsUpdate = true;
		// 被限流的一发（放行 0）是「哑火」：小一号的暗火转烟、少量碎石和焦坑，不出贴地环、冲击壳、扬尘、击飞
		// （连放时正午里每发都扬起一大片亮土也会读成明暗跳变：限流管住的是这一发整体的存在感，不只是发亮层）
		this.full = this.flash > 0;
		this.mag = this.full ? 1 : FIZZLE;
		this.rockCount = this.full ? T.rocks : Math.ceil( T.rocks / 3 );
		this.seeds.length = 0;
		for ( let i = 0; i < METEOR_GROUND.rocks.count; i ++ ) {

			// 碎石从焦坑沿崩出（出生点往外挪 ROCK_RIM 米）：不从爆炸芯里穿上来（和火团、冲击壳叠成一摞，overdraw）
			const sd = rockSeed( i, rng, METEOR_GROUND ), r0 = Math.hypot( sd.x0, sd.z0 ) || 1;
			sd.x0 += sd.x0 / r0 * ROCK_RIM;
			sd.z0 += sd.z0 / r0 * ROCK_RIM;
			this.seeds.push( sd );

		}
		// 场景亮度
		const amb = d.ambientLight( 0.5 );
		const lit = sceneLit( amb.lum );
		this.lit = lit;
		this.U.lit.value = this.SU.lit.value = lit;
		this.RU.amb.value = 0.65 + 0.5 * lit;
		this.ambLum = amb.lum === null ? 0.45 : Math.min( 1, Math.max( 0.04, amb.lum * 1.6 ) );
		// 贴地层叠放：这一发最新，排到在场冲击地面的最上面
		this.groundSeq = nextGroundSeq( d );
		restackGround( d, 'impact', RENDER_ORDER.ground );
		// 位置
		this.ground.position.set( this.center.x, this.floorY + 0.014 * S, this.center.z );
		this.ground.scale.setScalar( S );
		this.ground.visible = true;
		this.shell.position.copy( this.center );
		this.shell.visible = T.shell && this.full;
		this.rocks.position.set( this.center.x, this.floorY, this.center.z );
		const B = I.blast;
		// 单帧爆炸（low）中心抬到火团头着地时的高度附近（它的火团是正圆、下半截被贴地软边淡掉，压在 −0.06 m 时命中那一帧比火团头矮一截）
		this.blast.position.set( this.center.x, this.floorY + ( this.baked ? B.lift : B.liftSprite ) * S, this.center.z );
		this.blastBase = S * ( T.blastScale ?? 1 ) * ( 0.55 + 0.45 * this.mag );
		this.blast.scale.setScalar( B.size * this.blastBase );
		this.blastOff.value = ( 0.5 - this.blast.center.y ) * this.blast.scale.y;
		this.blast.visible = true;
		this.dustOn = T.dust && !! this.dust && this.full;
		if ( this.dust ) {

			this.dust.visible = false;
			this.dust.position.set( this.center.x, this.floorY + 0.02 * S, this.center.z );
			const c = lin( I.dust.color ), du = this.dust.material.userData.u;
			const dl = Math.min( 0.85, this.ambLum * 2 ); // 正午封顶：浅土色在太阳下不冲成高亮白
			du.tint.value.set( c[ 0 ] * dl, c[ 1 ] * dl, c[ 2 ] * dl );

		}

		// 击飞：compute（high + WebGPU）或 quarks 爆散
		this.useKnock = !! this.knock && useCompute( d.tier, d.backend, d.renderer ) && this.full;
		if ( this.knock ) {

			this.knock.mesh.visible = this.useKnock;
			if ( this.useKnock ) this.knock.reset( { center: this.center, floorY: this.floorY, scale: S, seed: Math.floor( this.rng.next() * 1e6 ), flash: this.flash, lit } );

		}

		this.fired = { debris: false, embers: false };
		const up = _q.setFromUnitVectors( AXIS_Z, UP );
		if ( this.debris ) {

			this.debris.ps.emitter.position.set( this.center.x, this.floorY + 0.3 * S, this.center.z );
			this.debris.ps.emitter.quaternion.copy( up );

		}

		if ( this.embers ) {

			this.embers.ps.emitter.position.set( this.center.x, this.floorY + 0.35 * S, this.center.z );
			this.embers.ps.emitter.quaternion.copy( up );

		}

		// 瞬时光源（过闪光限流：被限流的那一发不点灯）
		this.light = null;
		if ( this.flash > 0 ) {

			const LI = I.light, hand = p.handoff || null;
			this.lightLift0 = hand && hand.from ? Math.min( LI.lift, Math.max( 0, ( hand.from.y - this.floorY ) / S ) ) : LI.lift;
			this.lightPos.set( this.center.x, this.floorY + this.lightLift0 * S, this.center.z );
			this.light = d.light( { position: this.lightPos, color: 0xff9a50, intensity: Math.max( LI.intensity * this.flash * S * S * ( 1 - 0.6 * lit ), hand ? hand.light : 0 ),
				distance: LI.distance * S, follow: this.lightPos, env: { attack: LI.attack, hold: LI.hold, release: LI.release, releaseEase: 'outQuad' } } );

		}

		this.update( ZERO_DT );

	}

	update( dt ) {

		const S = this.scale, I = METEOR_IMPACT, U = this.U, k = this.flash;
		this.t += dt.core;
		this.ts += dt.sparks;
		this.ta += dt.ambient;
		const t = this.t;
		// 地面
		U.t.value = t;
		U.flash.value = envelope( t, { attack: 0, hold: 0.04, release: 0.36 } ) * 0.3 * k * ( 1 - 0.7 * this.lit ); // 白天的光池只是一点暖色
		U.charA.value = Math.min( 1, t / 0.08 );
		U.crater.value = Math.min( 1, t / 0.04 );
		const C = METEOR_GROUND.cracks;
		U.reveal.value = easeOutCubic( t / C.reveal );
		U.cool.value = clamp01( ( t - C.reveal - C.hold ) / C.fade );
		const heat = crackHeat( t ) * ( 0.3 + 0.7 * k );
		U.heat.value = heat;
		U.ringR.value = groundRingRadius( t ) * S;
		U.ringW.value = groundRingWidth( t ) * S;
		U.ringA.value = this.full ? groundRingFade( t ) : 0;
		U.warm.value = Math.exp( - t / 0.18 ) * k;
		U.fade.value = groundFade( t );
		// 瞬时光源从陨石跟随光的高度升到 light.lift（火团往上翻）
		if ( this.light ) this.lightPos.y = this.floorY + S * ( this.lightLift0 + ( I.light.lift - this.lightLift0 ) * easeOutCubic( t / I.light.rise ) );
		// 冲击壳
		const shellOn = this.T.shell && this.full && t < I.shell.life;
		this.shell.visible = shellOn;
		if ( shellOn ) {

			const R = shellRadius( t ) * S;
			this.shell.scale.set( R, Math.max( 1e-3, shellHeight( t ) * S ), R );
			this.SU.a.value = shellAlpha( t );
			this.SU.hot.value = shellGlow( t ) * k;
			this.SU.t.value = t;
			this.SU.erode.value = clamp01( ( t / I.shell.life - 0.2 ) / 0.8 ) * 0.9;

		}

		// 爆炸（同 C01b 的曲线；白热、辉光乘放行系数，被限流的一发是暗火转烟：火 METEOR_DIM.blast、烟量 METEOR_DIM.smoke）
		const B = I.blast, BU = this.blast.material.userData.u;
		const fl = envelope( t, B.flash ) * B.flash.peak * k;
		const hot = this.full ? 0.1 + 0.9 * k : METEOR_DIM.blast;
		// 命中那一刻最亮、和火团头一样大，之后往外长、亮度只往下走（meteor-core blastEnvelope，ART-D6-FIX2 P1 / P2 量级）；
		// low 不长（blastGrow false）：面片一长，崩出来的碎石就落在爆炸面片里，爆炸 + 地面 + 碎石叠到 low 上限 3 层
		const env = blastEnvelope( t, k, this.T.blastGrow !== false ), boost = env.gain;
		let smokeW = 0;
		// 爆炸从它自己时间线的 lead 秒处起播：命中那一帧火已经是一大团（陨石本身就大），之后只往下走 —— 块亮度单调衰减，不在命中后再亮一次
		const tb = t + ( this.baked ? B.lead : B.leadSprite );
		const kk = clamp01( tb / this.duration );
		if ( this.baked ) {

			const frame = burstFrame( tb ), u = frame / ( this.track.length - 1 );
			const c = burstCurves( u, { track: this.track, frame, fireRadius: this.fireRadius } );
			const w = sstep( 0.34, 0.62, u ), g = B.gain * hot * boost * ( 1 - w ) + B.smoke * Math.min( 1.0, this.ambLum * 2.2 ) * w;
			smokeW = w;
			BU.frame.value = frame;
			BU.t.value = u;
			BU.center.value.set( c.cx, c.cy );
			BU.scale.value = c.scale;
			BU.amp.value = c.amp;
			BU.threshold.value = c.threshold;
			BU.cool.value.set( c.cool[ 0 ], c.cool[ 1 ], c.cool[ 2 ] );
			BU.hot.value = 1 + ( c.hot - 1 ) * k * 0.6; // 白热核收一点（近景高亮 <= 8%）
			BU.tint.value.set( c.baseTint[ 0 ] * g, c.baseTint[ 1 ] * g, c.baseTint[ 2 ] * g );
			BU.gain.value = B.gain * hot * boost;
			BU.smoke.value = w;

		} else {

			const c = spriteBurstCurves( kk ), f = c.fire, s = c.smoke, dp = dissolveParams( s.dissolve ), amb = Math.min( 1.0, this.ambLum * 2.2 );
			BU.t.value = kk;
			// 命中那一帧火团就撑满（不小于 fire0，和火团头一样大），之后按曲线只长不缩（ART-D6-FIX2 P1：low 命中那一帧原来比火团头小一圈）
			BU.fScale.value = Math.max( f.scale, B.fire0 );
			BU.fAmp.value = f.amp;
			BU.fThreshold.value = f.threshold;
			BU.cool.value.set( f.cool[ 0 ], f.cool[ 1 ], f.cool[ 2 ] );
			BU.hot.value = 1 + ( f.hot - 1 ) * k;
			BU.sScale.value = s.scale;
			BU.sAmp.value = s.amp;
			BU.sRise.value = s.rise;
			BU.sThreshold.value = dp.threshold;
			// low 档的烟（单帧烟团）：少一点、早一点散（余韵三档逐级递减：high 烘焙烟 + 扬尘 > med 烘焙烟 > low），色相换成和烘焙烟一样的暖灰（SMOKE_TINT）
			const T = this.T, amt = ( T.smoke ?? 1 ) * ( 1 - sstep( T.smokeOut ?? 1, 1, kk ) );
			BU.sFade.value = dp.fade * s.appear * amt;
			const SM = SPRITE_BURST.smoke, base = s.lift * amb, glow = s.glow * hot, tn = SMOKE_TINT;
			BU.lit.value.set( tn[ 0 ] * base + SM.warm[ 0 ] * glow, tn[ 1 ] * base + SM.warm[ 1 ] * glow, tn[ 2 ] * base + SM.warm[ 2 ] * glow );
			smokeW = sstep( 0.25, 0.6, kk );
			BU.gain.value = B.gain * hot * boost * 0.8; // 单帧火团没有烘焙序列的烟遮着，火亮得更久：收一点

		}

		BU.flash.value = fl;
		// 爆炸往外长（ART-D6-FIX2 P2 量级）：命中那一帧和火团头一样大（size），growT 秒里 easeOutCubic 长到 grow（火团的 2.5 倍以上），贴地软边的补偿跟着改
		const bs = env.size * this.blastBase;
		this.blast.scale.setScalar( bs );
		this.blastOff.value = ( 0.5 - this.blast.center.y ) * bs;
		// 烟（ART-D6-FIX P2）：转烟后薄一点，亮场再薄一点（正午近景里一发的「爆炸转烟」+ 扬尘就盖住半屏，连放时积成一大片蓝灰雾）；
		// 哑火：火 0.75、烟 METEOR_DIM.smoke
		const thin = 1 - SMOKE_THIN * smokeW * ( 0.5 + 0.5 * this.lit );
		// 亮场里转烟后半段早点散（ART-D6-FIX2 P2：正午近景命中后 1.2–1.6 s 上升的烟盖在蓝天上读成左上 1/3 屏的一层蓝灰薄雾；爆炸放大后更明显）
		const late = 1 - SMOKE_LATE * this.lit * sstep( 0.5, 0.92, kk );
		BU.fade.value = ( 1 - sstep( 0.9, 1, kk ) ) * thin * late * ( this.full ? 1 : 0.75 + ( METEOR_DIM.smoke - 0.75 ) * smokeW );
		this.blast.visible = tb < this.duration;
		// 贴地尘团（ambient 时钟，比火晚一拍）
		if ( this.dust ) {

			const D = I.dust;
			const u = clamp01( ( this.ta - D.delay ) / D.life ), on = this.dustOn && this.ta >= D.delay && u < 1;
			this.dust.visible = on;
			if ( on ) {

				const c = dustCurves( u ), dp = dissolveParams( c.dissolve ), du = this.dust.material.userData.u;
				this.dust.scale.set( D.size * S * c.sx, D.size * S * c.sy * D.squash, 1 ); // 压矮（ART-D6-FIX2 P2：贴地尘团升到木桩两倍高，正午里盖在天空上读成一层薄雾）
				du.t.value = u;
				du.amp.value = c.amp;
				du.threshold.value = dp.threshold;
				du.fade.value = dp.fade;
				// 出场慢慢浓起来（共用曲线 dustCurves 是一出来就 55%：5.6 m 的尘团在近景一帧盖住一大片 = 一次明暗跳变），火光暖色也慢慢退
				du.appear.value = sstep( 0, 0.22, u ) * D.alpha * ( 1 - SMOKE_THIN * this.lit ) * ( 1 - SMOKE_LATE * this.lit * sstep( 0.25, 0.75, u ) ); // 亮场薄一点、后半段早点散（同爆炸的烟）
				const fc = lin( 0xff9a50 ), w = k * 0.7 * ( 1 - sstep( 0, 0.6, u ) );
				du.warm.value.set( fc[ 0 ] * w, fc[ 1 ] * w, fc[ 2 ] * w );

			}

		}

		// 碎屑：sparks 时钟第一次走动（顿帧结束）那一步一起飞出
		const go = dt.sparks > 0 || this.ts > 0;
		if ( go && ! this.fired.debris ) {

			this.fired.debris = true;
			if ( this.debris && ! this.useKnock && k > 0 ) this.fire( this.debris, k );

		}

		if ( this.useKnock ) this.knock.step( dt.sparks );
		if ( this.embers && ! this.fired.embers && this.ta >= EMBER_DELAY ) {

			this.fired.embers = true;
			if ( k > 0 ) this.fire( this.embers, k );

		}

		// 碎石（sparks 时钟）：烧红的一面跟缝一起冷
		this.RU.heat.value = heat;
		let n = 0;
		for ( let i = 0; i < this.rockCount; i ++ ) {

			const pose = rockPose( this.seeds[ i ], this.ts, METEOR_GROUND );
			if ( ! pose.live || pose.s <= 0.001 ) continue;
			const sd = this.seeds[ i ];
			_e.set( pose.rx, pose.ry, pose.rz );
			_q.setFromEuler( _e );
			_s.set( sd.stretch[ 0 ], sd.stretch[ 1 ], sd.stretch[ 2 ] ).multiplyScalar( sd.size * pose.s * S * this.T.rockScale );
			_p.set( pose.x * S, pose.y * S, pose.z * S );
			this.rocks.setMatrixAt( n ++, _m.compose( _p, _q, _s ) );

		}

		this.rocks.count = n;
		this.rocks.visible = n > 0;
		if ( n > 0 ) this.rocks.instanceMatrix.needsUpdate = true;
		if ( this.knock && this.useKnock ) this.knock.mesh.visible = this.ts < KNOCKBACK.life[ 1 ] + 0.05;
		const live = t < I.life;
		this.ground.visible = live;
		return live || ( this.liveParticles() > 0 && t < I.life + 0.2 );

	}

	onTier( tier ) {

		const n = this.systems.length;
		withNativeRandom( () => this._tierLayers( tier ) );
		if ( this.systems.length !== n ) this._applyScale();

	}

	onHide() {

		if ( this.knock ) this.knock.mesh.visible = false;

	}

	inspect() {

		return {
			center: this.center.toArray(), t: +this.t.toFixed( 4 ), flash: this.flash, cracks: this.layout ? this.layout.count : 0, rocks: this.rocks.count, rockCount: this.rockCount,
			compute: !! this.useKnock, debris: !! this.debris, embers: !! this.embers, shell: !! ( this.T && this.T.shell ), dust: !! this.dustOn, emitters: this.systems.length,
			texSize: this.texSize
		};

	}

	dispose() {

		super.dispose();
		this.crackTex.dispose();
		if ( this.knock ) this.knock.dispose();

	}

}

/**
 * 冲击层清单（命中 = 0）。hdr：光池 0.3、爆炸白热 ≈ 1.8（头 0.1 s）、冲击壳白热 2.2 × (1 − x)³（头 0.15 s 以内过 1）、熔缝 1.6、碎屑 2.2、余烬 1.8。
 */
export const IMPACT_LAYER_LIST = Object.freeze( [
	{ id: 'glow', role: 'flash', start: 0, life: 0.4, blend: 'premult', hdr: 0.3, parts: 'ground' },
	{ id: 'fire', role: 'core', start: 0, life: 0.85, blend: 'premult', hdr: 1.8, parts: 'blast' },
	{ id: 'shell', role: 'body', start: 0, life: METEOR_IMPACT.shell.life, blend: 'premult', hdr: 2.2, parts: 'shell' },
	{ id: 'ground', role: 'ground', start: 0, life: METEOR_IMPACT.life, blend: 'premult', hdr: 1.6, parts: 'ground' },
	{ id: 'smoke', role: 'smoke', start: 0.6, life: 1.3, blend: 'premult', hdr: 0.9, parts: 'blast' },
	{ id: 'dust', role: 'smoke', start: METEOR_IMPACT.dust.delay, life: METEOR_IMPACT.dust.life, blend: 'premult', hdr: 0.9, parts: 'dust' },
	{ id: 'debris', role: 'sparks', start: 1 / 60, life: KNOCKBACK.life[ 1 ], blend: 'premult', hdr: 2.2, parts: [ 'knockMesh', 'debris', 'rocks' ] },
	{ id: 'embers', role: 'sparks', start: EMBER_DELAY, life: 1.75, blend: 'premult', hdr: 1.8, parts: 'embers' },
	{ id: 'light', role: 'light', start: 0, life: 0.56, blend: 'none', hdr: 0 }
] );

/** 冲击预设（陨石落地时由 meteorDef 的 children 生成）：命中后 2.0 s 回收；闪光 1 次（命中那一下，过 Director 限流）。 */
export function meteorImpactDef( { id = 'impact', maxPool = 8, preload = 1 } = {} ) {

	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		layerList: IMPACT_LAYER_LIST,
		layerLint: { grounded: true },
		budget: { maxParticles: 160 },
		timeline: { first: 0, last: 0.06, end: METEOR_IMPACT.life },
		flashes: [ 0 ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new MeteorImpactInstance( director, def )
	};

}
