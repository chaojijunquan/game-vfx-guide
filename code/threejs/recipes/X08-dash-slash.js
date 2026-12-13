// X08 + X09 —— 像素冲刺斩（D7）：冲刺残影（X08）+ 新月刀光（X09）+ 像素命中（局部白主帧 + 1–2 px 火花）+ 起步 / 刹停扬尘
//
// 配方：X08 加法发光残影（每 1/30 s 记一个、最多 7 个、寿命 0.16 s、强度 0.5·(1 − age / life)；G1 §1.1 pixelfx act.js 的数值，自写）·
//       X09 新月刀光（宽度 W·sin(π·v^2.2)^0.6，sweep 0.06 / hold 0.06 / trail 0.24 s，主弧 + 晚 0.017 s 的细回声弧 + 刀尖高光；G1 §1.1 sword-slash.js 的数值，
//       那个文件改编自 Hugo Duprez 的 slash（MIT），这里只用公式与时长，没有拷代码）·
//       X03 / X05 亮度 → 色相偏移色阶 + 4×4 Bayer 抖动 0.55（X03-pixel-ramp.js）· X07 30 fps 步进（姿势 12 fps，pixel-core.js）。
//       N1（vfx-matrix S1 行）：命中点半径内 2 帧局部白主帧，配 9–15 颗 1–2 美术像素的火花，色阶硬切，不用全屏 bloom。
// 画法：全部是网格（没有 quarks 批、没有 Line2：设计书 §3.5 冒烟 S13 —— quarks 批与 Line2 进像素 pass 会被画坏），所以整招都在像素管线（X01）里画、
//   一起被降到 1/16 像素；像素 off 时同一套材质画在全分辨率上（Bayer 按屏幕像素取，格子更细）。
//   残影：角色的姿势几何（buildPoseGeometries，和示范里的角色同一张姿势表、同一个造型函数；每个实例自己建一份）一份一张网格，
//     平涂发光色阶（上身亮一档），新的亮、旧的暗、最后抖动淡出（颜色递减）；离角色本体太近（< minGap）的不画，角色始终在残影前面。
//   刀光：一张圆环扇形网格（只盖弧带，不是整块方片：overdraw 少），着色器按极坐标画新月：外沿固定、内沿按宽度剖面挖进去，
//     外沿最亮、往里一档档暗；trail 段尾追向头、亮度一档档降，尾部抖动断开（不整体淡出）。弧在角色胸口前、最低点离地 > 0.3 m，不碰地面。
//   命中：一张公告板里画白主帧（2 帧，十字 + 实心芯，core 时钟：顿帧期间照播）和火花（每颗一段 1–2 美术像素粗的短线，按速度拉长、受重力，
//     由热到冷一档档降色；sparks 时钟，顿帧期间冻住）。美术像素的大小用 fwidth 量当前目标的像素再乘 artPx（像素 on = 1、off = pixelSize）。
//   扬尘：起步、刹停各一张公告板，几团真半透明的尘（预乘，不用抖动棋盘格：G1 §0 第 2 条），离地 >= 0.02 m（不被地面深度切出直边）。
// 光敏：整招在出场时一次申请 DASH_FLASH_UNITS = 3 份闪光额度（Director 1 秒窗口一共 3 个名额，全给才放行）→ 1 秒里最多放行 1 发完整的。
//   被拒的一发：刀光只到中间那档（没有热白档、没有回声弧和刀尖高光）、没有白主帧、火花只剩 3 颗暗的、残影暗一档；减闪模式放行系数封顶 0.15。
// 亮场景（正午）：按 Director.ambientLight 的亮度（sceneLit），刀光、残影、火花从纯加法渐变到带遮挡的预乘（遮住一部分背景），色阶最暗那档当轮廓。
// 时钟（顿帧分层）：冲刺、残影、刀光、火花、扬尘走 sparks（顿帧期间整招冻住，和角色一起停）；白主帧走 core（冻住的那几帧里照常闪完）。
// GPU 资源：每个实例自己的姿势几何、材质、uniform（dispose 时一起释放）；没有贴图、没有模块级共享 uniform。
import {
	Mesh, Sprite, BoxGeometry, BufferGeometry, RingGeometry, MeshBasicNodeMaterial, SpriteNodeMaterial, Vector2, Vector3, Vector4, Quaternion, Matrix4, Color,
	CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, Float32BufferAttribute, DoubleSide, LinearSRGBColorSpace
} from 'three/webgpu';
import { uniform, uv, vec2, float, max, min, abs, atan, step, dot, pow, sin, cos, mix, length, fwidth, positionLocal, attribute } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { bayerNode, rampUniforms, rampPick } from './X03-pixel-ramp.js';
import { requestFlashUnits } from './meteor-core.js';
import {
	PIXEL_STYLE, SLASH, SLASH_LIFE, GHOST, DASH, D7_RAMP, D7_SPARK_RAMP, POSES, POSE, dashTimes, dashProgress, slashState, ghostIntensity, ghostCap, frameTime,
	DASH_FLASH_UNITS, sceneLit, glowRamp, ghostCover, ghostPoseAt
} from './pixel-core.js';

export { SLASH, GHOST, DASH, POSES, POSE, DASH_FLASH_UNITS };

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const UP = new Vector3( 0, 1, 0 );
const _gc = new Vector3();
const _gd = new Vector3();
/** 残影沿视线往后推的距离（米，× scale）。 */
export const GHOST_PUSH = 0.35;

// ---- 角色造型与姿势表（示范里的角色和残影共用；每次调用都新建几何，谁建谁释放）----

/** 姿势参数（POSES 同序）：crouch 下蹲（米）、lean 上身前倾（弧度，正 = 往前）、legs 前 / 后腿摆角、sword 持刀臂角（0 = 平指前方，正 = 往上）、cape 围巾扬起。 */
export const POSE_TABLE = Object.freeze( [
	Object.freeze( { crouch: 0.0, lean: 0.06, legs: [ 0.14, - 0.12 ], sword: - 1.2, cape: - 0.35 } ), // idle
	Object.freeze( { crouch: 0.2, lean: 0.3, legs: [ 0.42, - 0.32 ], sword: 2.2, cape: 0.05 } ), // windup：蹲身、刀拉到背后上方（起手方向与打击方向相反；刀竖得高些，近景取景收得下）
	Object.freeze( { crouch: 0.12, lean: 0.6, legs: [ 0.32, - 0.72 ], sword: 3.45, cape: 0.55 } ), // dash：蹬地 —— 压低前冲、后腿蹬直、刀拖在身后（只给残影用）
	Object.freeze( { crouch: 0.12, lean: 0.35, legs: [ 0.5, - 0.45 ], sword: 0.95, cape: 0.45 } ), // swing：落位、刀举到前上方（刀光从这里扫下去）
	Object.freeze( { crouch: 0.1, lean: 0.4, legs: [ 0.5, - 0.45 ], sword: - 0.55, cape: 0.4 } ), // slash：刀挥到前下方（命中、顿帧定格）
	Object.freeze( { crouch: 0.13, lean: 0.26, legs: [ 0.45, - 0.4 ], sword: - 0.95, cape: 0.12 } ), // follow：收刀
	Object.freeze( { crouch: 0.05, lean: - 0.08, legs: [ - 0.28, 0.3 ], sword: - 1.1, cape: - 0.15 } ), // back：退步
	// 冲刺三个姿势（只给残影用，12 fps 一格；ART-D7-FIX2）：dash 蹬地（后腿蹬直）→ dashB 腾空（前腿摆高、后腿收在身下）→ dashC 落地刹步（上身抬起、刀往后上提，接抬刀）
	Object.freeze( { crouch: 0.06, lean: 0.5, legs: [ 0.78, - 0.18 ], sword: 3.3, cape: 0.65 } ), // dashB：腾空
	Object.freeze( { crouch: 0.16, lean: 0.3, legs: [ 0.62, - 0.42 ], sword: 2.5, cape: 0.42 } ) // dashC：落地刹步
] );

/**
 * 角色配色（sRGB）：明暗分块 —— 浅灰蓝上衣、深靛裤、肤色头、红围巾、钢色刀。上衣比暗场地面亮一大截（暗场读得出上半身），
 * 裤子比正午地面暗一大截（正午读得出下半身）；轮廓由像素管线的深度边压暗。ART-D7 原来全身深蓝，暗场里压在深蓝地面上读不出。
 */
export const HERO_COLORS = Object.freeze( { cloth: 0x8e9cc0, legs: 0x22263a, skin: 0xd9ab80, hair: 0x2a1a14, eyes: 0x14101c, cape: 0xc8413a, blade: 0xc4d2e4, hilt: 0x5a3c22 } );
export const HERO_HEIGHT = 1.8;

const _m = new Matrix4();
const _m2 = new Matrix4();
const _q = new Quaternion();
const _v = new Vector3();
const _s = new Vector3( 1, 1, 1 );
const AXIS_Z = new Vector3( 0, 0, 1 );

function part( w, h, d, color, mat ) {

	const g = new BoxGeometry( w, h, d ).toNonIndexed();
	g.applyMatrix4( mat );
	const c = new Color( color );
	const n = g.attributes.position.count;
	const arr = new Float32Array( n * 3 );
	for ( let i = 0; i < n; i ++ ) c.toArray( arr, i * 3 );
	g.setAttribute( 'color', new Float32BufferAttribute( arr, 3 ) );
	g.deleteAttribute( 'uv' );
	return g;

}

/** 几张非索引几何（position / normal / color）首尾相接成一张（vendor 里没有 BufferGeometryUtils，自写）。 */
function mergeParts( parts ) {

	const out = new BufferGeometry();
	for ( const name of [ 'position', 'normal', 'color' ] ) {

		const n = parts.reduce( ( a, g ) => a + g.attributes[ name ].array.length, 0 );
		const arr = new Float32Array( n );
		let o = 0;
		for ( const g of parts ) {

			arr.set( g.attributes[ name ].array, o );
			o += g.attributes[ name ].array.length;

		}

		out.setAttribute( name, new Float32BufferAttribute( arr, 3 ) );

	}

	return out;

}

/** 绕 z 轴转 angle 后平移到 (x, y, z) 的矩阵，pivot 是部件自己的转轴点（部件局部坐标）。 */
function at( x, y, z, angle, px = 0, py = 0 ) {

	_q.setFromAxisAngle( AXIS_Z, angle );
	_m.makeTranslation( - px, - py, 0 );
	_m2.compose( _v.set( x, y, z ), _q, _s );
	return _m2.clone().multiply( _m );

}

/** 刀身长（米）。 */
export const BLADE_LEN = 0.85;
/** low 档残影的刀身长（米）：比冲刺落点间距（>= 0.33 m）短，相邻残影的刀不首尾相叠。 */
export const BLADE_LEN_LOW = 0.42;
/** 头的边长（米）：ART-D7-FIX 从 0.25 放大到 0.3，残影、本体远景里读得出头。 */
export const HEAD = 0.3;
/** 残影的脖子空隙（米）：头和上身之间留一条缝，近景约 2 美术像素、中景约 1 个 —— 头、躯干分成两块读（ART-D7-FIX2）。 */
export const GHOST_NECK = 0.06;

/**
 * 残影几何的顶点色不是颜色，是「档位偏移」编码（r = (偏移 + 1) / 3，线性值；ghostMaterial 里解回来）：
 * 头、刀比躯干亮一档多，腿暗半档 —— 同一个残影里头、躯干、刀三块分得开（ART-D7-FIX2：原来按高度渐变，头和躯干同色连成一块斜板）。
 */
export const GHOST_PART_LEVEL = Object.freeze( { legs: - 0.45, cloth: 0, arm: 0, skin: 1.0, blade: 1.5 } );
const ghostPartColors = () => Object.fromEntries( Object.entries( GHOST_PART_LEVEL ).map( ( [ k, v ] ) => [ k, new Color().setRGB( ( v + 1 ) / 3, 0, 0, LinearSRGBColorSpace ) ] ) );

/**
 * 一个姿势的角色几何（合成一张网格，带顶点色）：局部 +x = 冲刺方向，+y 向上，+z 朝相机一侧（持刀臂在这一侧）。脚底 y = 0。
 * 方块造型（像素风读得出大剪影）：两条腿、上身、头（带头发）、围巾、持刀臂 + 刀。
 * ghost = true（残影用）：不要头发、围巾、刀柄，头和上身之间留 GHOST_NECK 的缝，顶点色换成档位偏移（GHOST_PART_LEVEL）。
 * ghost = 'low'（low 档残影）：再去掉持刀臂（臂压在上身上是残影自身唯一的两层叠；low 档 overdraw 上限 3，留 1 层余量 = 2），
 * 刀身缩成 0.42 m、刀根接在上身背后的肩角上往后拖 —— 刀和身体连着（ART-D7-FIX2：原来离手悬在身体前面，读成一块碎片）。
 * 本体（ghost = false）另加一条深色眼带（头朝前、朝相机的两面）。
 */
export function poseGeometry( pose, colors = HERO_COLORS, ghost = false ) {

	const C = ghost ? ghostPartColors() : colors;
	const hipY = 0.84 - pose.crouch;
	const parts = [];
	// 腿：转轴在胯（上端），前腿在 z−、后腿在 z+
	parts.push( part( 0.15, 0.84, 0.15, C.legs, at( 0, hipY, - 0.09, pose.legs[ 0 ], 0, 0.42 ) ) );
	parts.push( part( 0.15, 0.84, 0.15, C.legs, at( 0, hipY, 0.09, pose.legs[ 1 ], 0, 0.42 ) ) );
	// 上身：转轴在胯，往前倾 = 绕 z 负转
	const torso = at( 0, hipY, 0, - pose.lean, 0, - 0.27 );
	parts.push( part( 0.34, 0.54, 0.26, C.cloth, torso ) );
	// 头 + 头发：在上身顶上（残影沿上身轴往外挪出一条脖子缝）
	const neck = new Vector3( 0, 0.27 + ( ghost ? GHOST_NECK : 0 ), 0 ).applyMatrix4( torso );
	const headY = neck.y + HEAD / 2 - 0.005;
	parts.push( part( HEAD, HEAD, HEAD, C.skin, at( neck.x, headY, 0, - pose.lean * 0.6 ) ) );
	if ( ! ghost ) {

		parts.push( part( HEAD + 0.02, 0.09, HEAD + 0.02, C.hair, at( neck.x - 0.01, headY + HEAD / 2 + 0.01, 0, - pose.lean * 0.6 ) ) );
		// 眼带：头前面（+x）、朝相机那面（+z）偏前的一条深色块，像素化后读成「脸朝哪」
		parts.push( part( 0.02, 0.06, HEAD * 0.7, C.eyes, at( neck.x, headY, HEAD * 0.15, - pose.lean * 0.6, - HEAD / 2 - 0.005, - 0.03 ) ) );
		parts.push( part( HEAD * 0.45, 0.06, 0.02, C.eyes, at( neck.x, headY, HEAD / 2 + 0.005, - pose.lean * 0.6, - HEAD * 0.275, - 0.03 ) ) );

	}

	// 围巾：从脖子往后飘，扬起角 cape
	if ( ! ghost ) parts.push( part( 0.46, 0.07, 0.12, C.cape, at( neck.x - 0.02, neck.y + 0.02, - 0.02, Math.PI - pose.cape, - 0.23, 0 ) ) );
	// 持刀臂 + 刀：转轴在肩（上身顶前侧，朝相机一侧），臂长 0.42，刀身 0.95
	const shoulder = new Vector3( 0.06, 0.18, 0.17 ).applyMatrix4( torso );
	const hand = new Vector3( Math.cos( pose.sword ) * 0.42, Math.sin( pose.sword ) * 0.42, 0 ).add( shoulder );
	if ( ghost !== 'low' ) {

		parts.push( part( 0.42, 0.1, 0.1, C.arm || C.cloth, at( shoulder.x, shoulder.y, 0.17, pose.sword, - 0.21, 0 ) ) );
		if ( ! ghost ) parts.push( part( 0.16, 0.05, 0.05, C.hilt, at( hand.x, hand.y, 0.2, pose.sword, 0.0, 0 ) ) );
		parts.push( part( BLADE_LEN, 0.06, 0.025, C.blade, at( hand.x, hand.y, 0.2, pose.sword, - BLADE_LEN / 2 - 0.075, 0 ) ) );

	} else {

		// 刀根在上身背后靠上的那个角（上身局部 (−0.17, 0.2)），刀身沿持刀角往外拖：和上身只在刀根相接，不压在上身上
		const root = new Vector3( - 0.17, 0.2, 0 ).applyMatrix4( torso );
		parts.push( part( BLADE_LEN_LOW, 0.07, 0.025, C.blade, at( root.x, root.y, 0.0, pose.sword, - BLADE_LEN_LOW / 2, 0 ) ) );

	}
	const merged = mergeParts( parts );
	for ( const p of parts ) p.dispose();
	merged.computeBoundingSphere();
	return merged;

}

/** 姿势表里每个姿势各一张几何（新建；调用方负责 dispose）。 */
export function buildPoseGeometries( colors = HERO_COLORS, ghost = false ) {

	return POSE_TABLE.map( ( p ) => poseGeometry( p, colors, ghost ) );

}

// ---- 材质 ----

function premult( m ) {

	m.transparent = true;
	m.depthWrite = false;
	m.blending = CustomBlending;
	m.blendEquation = AddEquation;
	m.blendSrc = OneFactor;
	m.blendDst = OneMinusSrcAlphaFactor;
	return m;

}

/** 残影的主色（比刀光的 D7_MAIN 深一点的天蓝）与它的 X05 色阶：暗场最新一个残影的躯干落在第 1 档（相对亮度约 0.15）。 */
export const GHOST_MAIN = 0x3a8af0;
export const GHOST_RAMP = glowRamp( GHOST_MAIN );
/**
 * 残影档位：最新一个的躯干在 GHOST_LEVEL 档，越旧降得越多（最旧的降 GHOST_AGE_DROP 档）。正午整体抬 GHOST_NOON_LIFT 档、头和刀的提亮收一半。
 * 复审 P2 收口：正午不再抬档（FIX2 时抬 1.5 档）。抬档后残影躯干落在第 2–3 档（相对亮度约 0.3），和正午地面（约 0.27）几乎同亮，
 * 浅蓝点阵压在米色地上读不出人形；不抬档时躯干在第 1 档（约 0.15）、比地面暗一截，读成深蓝的点阵人形，
 * 一块 4×4 美术像素里的平均亮度差 ≈ 0.12 × 42% ≈ 0.05，仍在闪光计数器的跳变门槛 0.10 以下。
 * 落位时本体（深色）出现在残影那一带，残影暗了反而少翻几个块：正午近景冲刺段 56 / 49 → 47 / 56，相机平移近景 61–69 → 56–60（need 63）。
 */
export const GHOST_LEVEL = 1.0;
export const GHOST_NOON_LIFT = 0;
export const GHOST_AGE_DROP = 1.1;
/** 正午时头、刀这些提亮的部位偏移乘 1 − GHOST_NOON_TRIM。 */
export const GHOST_NOON_TRIM = 0.5;

/**
 * 残影材质（X08 + X04，ART-D7-FIX2）：每个残影是一张平涂色阶的剪影，用 Bayer 点亮一部分像素（GHOST.cover 起、随强度降），点亮的像素不透明、
 * 其余全透（预乘混合，α = 0 / 1）。Bayer 阈值是嵌套的：旧残影点亮的像素是新残影的子集，几个残影叠在一起只是「后画的盖住先画的」，不叠加变亮。
 * 这样一块 4×4 美术像素里的平均亮度 ≈ 点亮占比 × 色阶亮度：暗场最新一个约 0.5 × 0.15，冲刺时大面积的残影一出一收不构成闪光
 * （ART-D7-FIX 的加法残影：近景暗场 10° 窗口里同时翻亮的块 145 个，门槛 63）。
 * uniform：k（强度 0..0.5）、cover（点亮占比）、lift（正午抬档）、trim（正午收提亮）、gain。
 */
export function ghostMaterial( ramp = GHOST_RAMP ) {

	const U = { k: uniform( 0 ), cover: uniform( 0 ), lift: uniform( 0 ), trim: uniform( 0 ), gain: uniform( 1 ), ramp: rampUniforms( ramp ) };
	const m = premult( new MeshBasicNodeMaterial() );
	const off0 = attribute( 'color', 'vec3' ).x.mul( 3 ).sub( 1 ); // 部位档位偏移（GHOST_PART_LEVEL）
	const off = off0.sub( max( off0, 0 ).mul( U.trim ) ); // 正午：提亮的部位收一点
	const age = float( 1 ).sub( min( U.k.div( GHOST.peak ), 1 ) );
	const lvl = float( GHOST_LEVEL ).add( U.lift ).add( off ).sub( age.mul( GHOST_AGE_DROP ) );
	const bayer = bayerNode();
	const pick = rampPick( lvl.add( 0.5 ).div( PIXEL_STYLE.levels ), U.ramp, { dither: PIXEL_STYLE.dither, bayer } );
	const on = pick.on.mul( step( bayer, U.cover ) );
	m.colorNode = pick.color.mul( on ).mul( U.gain );
	m.opacityNode = on;
	m.userData.u = U;
	m.name = 'vfx:d7-ghost';
	return m;

}

/** 被拒的一发：主弧宽度系数。 */
export const DENIED_SLASH_WIDTH = 0.3;
/** 被拒的一发：hit 事件里的震屏系数。 */
export const DENIED_SHAKE = 0.2;
/** 被拒的一发：残影强度系数（ART-D7-FIX2 从 0.15 提到 0.5：抖动残影不再构成闪光，连放时被拒的几发也留得下一条淡拖尾）。 */
export const DENIED_GHOST = 0.5;
/** 火花在命中那一刻的尾端离命中点的距离（米，hit 平面内；加种子里的 0–0.1 m）。 */
export const SPARK_R0 = 0.14;
/** 火花在命中那一刻的长度（米，种子里取这个区间）：顿帧里定格成一圈长放射线，伸出刀光带外（ART-D7-FIX2：原来 0.02–0.1 m，读成一小撮橙点）。 */
export const SPARK_LEN = Object.freeze( [ 0.22, 0.5 ] );
/** 火花亮度：头（外端）SPARK_L、尾端 × SPARK_TAIL —— 头到浅橙档（第 3–4 档），尾是深一档的橙，一根读成「亮头拖橙尾」的放射线。 */
export const SPARK_L = 0.66;
export const SPARK_TAIL = 0.45;
/** 亮场暗描边的不透明度（× 场景受光）：白主帧的十字、火花外包这一档。 */
export const RIM_ALPHA = 0.85;
/** 火花的亮场暗描边颜色（深褐红）与不透明度（× 场景受光）：正午橙色火花压在土黄木桩、浅色天空上靠它读出来（比白主帧的描边淡：十几根细线一起出现）。 */
export const SPARK_RIM_COLOR = 0x3a1206;
export const SPARK_RIM = 0.6;
/**
 * 刀光的亮场暗描边不透明度（× 场景受光）：只描外沿那一条（内沿不描）。ART-D7-FIX 为闪光把内外两条都降到 0.47，上段描边几乎看不见。
 */
export const CRESCENT_RIM = 0.8;
/**
 * 正午主弧（ART-D7-FIX2）：色阶从冷钢青换到饱和的青（CRESCENT_NOON.main 的 X05 色阶），里段的暗档抬到第 2–3 档（lift：l + lift·(1 − l)），
 * 遮挡 occl —— 浅蓝天空上读成「热白外沿 + 饱和青带 + 外沿深靛描边」，青带的相对亮度（约 0.45–0.5）和天空（约 0.56）差不到 0.1：
 * 不靠压暗出对比（压暗一档半、不透明时实测正午近景命中段 10° 窗口里同时翻暗的块 74 个，门槛 63）。
 */
export const CRESCENT_NOON = Object.freeze( { main: 0x22b8f0, lift: 0.3, occl: 0.7 } );
const CRESCENT_NOON_RAMP = glowRamp( CRESCENT_NOON.main );

/** 亮场暗描边的颜色（深靛，sRGB）：刀光、白主帧在正午的轮廓。 */
export const RIM_COLOR = 0x1c2654;

/** 刀光材质（圆环扇形网格，局部 xy 是刀光平面，弧心在原点）。uniform 见 crescentMaterial 里的 U。 */
export function crescentMaterial( ramp = D7_RAMP, S = SLASH ) {

	const U = {
		vh: uniform( 0 ), vt: uniform( 0 ), k: uniform( 0 ), cut: uniform( 0 ), // 主弧：头 / 尾（沿弧 0..1）、亮度、尾部断开
		evh: uniform( 0 ), evt: uniform( 0 ), ek: uniform( 0 ), // 回声弧
		glint: uniform( 0 ), hd: uniform( S.from ), // 刀尖高光强度、头的角度
		hot: uniform( 1 ), // 放行系数换算的亮度上限（被拒的一发只到中间那档）
		wk: uniform( 1 ), // 主弧宽度系数（被拒的一发收成细线）
		artPx: uniform( 1 ), occl: uniform( 0 ), gain: uniform( S.gain ), ramp: rampUniforms( ramp ),
		rim: uniform( 0 ), rimC: uniform( new Color( RIM_COLOR ) ), // 亮场暗描边的不透明度（暗场 0）与颜色
		noon: uniform( 0 ), // 场景受光 0..1：正午主弧换色阶、抬暗档
		rimIn: uniform( 0 ) // 内沿描不描（0 / 1）
	};
	const m = premult( new MeshBasicNodeMaterial( { side: DoubleSide } ) );
	const p = positionLocal.xy;
	const r = length( p );
	const th = atan( p.y, p.x );
	const span = S.from - S.to;
	const v = float( S.from ).sub( th ).div( span );
	const band = ( vh, vt, R, W ) => {

		const vl = v.sub( vt ).div( max( vh.sub( vt ), 1e-3 ) );
		const inside = step( 0, vl ).mul( step( vl, 1 ) );
		const w = pow( max( sin( vl.clamp( 0, 1 ).pow( 2.2 ).mul( Math.PI ) ), 0 ), 0.6 ).mul( W );
		const d = float( R ).sub( r ).div( max( w, 1e-4 ) );
		const on = inside.mul( step( 0, d ) ).mul( step( d, 1 ) ).mul( step( 2e-3, w ) );
		return { on, d, vl, w, inside };

	};

	const main = band( U.vh, U.vt, S.radius, U.wk.mul( S.width ) );
	// 外沿最亮、往里暗；靠头的一段比尾部亮。trail 段（cut = trail 进度 x）降档从尾往头推：弧上 v 处的亮度系数 clamp(1 − (x − 0.75·v) / 0.25)，
	// 尾部（v = 0）在 x 0–0.25 降完、头（v = 1）在 x 0.75–1 降完，同一时刻只有约 1/3 段弧在降 —— 一档档降的那一刻沿弧错开，不是整条弧同一帧
	// 一起暗一档（ART-D7-FIX2：原来整条弧按 1 − x 同步降档，近景暗场收尾 10° 窗口里同时翻暗的块 57–67 个，门槛 63；现在 45–48）；
	// 尾部那截照旧先断（tail 追头，断口一直落在已经降完的那段里）
	const kLocal = U.k.mul( float( 1 ).sub( U.cut.sub( v.clamp( 0, 1 ).mul( 0.75 ) ).div( 0.25 ) ).clamp( 0, 1 ) );
	const lMain0 = main.on.mul( kLocal ).mul( float( 1 ).sub( main.d.mul( 0.75 ) ) ).mul( float( 0.35 ).add( main.vl.mul( 0.65 ) ) );
	// 正午：里段的暗档抬上去（只抬画着的片元：lMain0 <= 0 的仍不画）
	const lMain = lMain0.add( U.noon.mul( CRESCENT_NOON.lift ).mul( float( 1 ).sub( lMain0 ) ).mul( step( 1e-4, lMain0 ) ) );
	const echo = band( U.evh, U.evt, S.echo.radius, S.echo.width );
	const lEcho = echo.on.mul( U.ek ).mul( 0.42 );
	// 刀尖高光：头所在的位置一个「十」字（臂长 3 美术像素、粗 1 美术像素）
	const px = max( fwidth( p.x ), fwidth( p.y ) ).mul( U.artPx );
	const gp = vec2( cos( U.hd ), sin( U.hd ) ).mul( S.radius - 0.05 );
	const q = p.sub( gp );
	const arm = float( S.glint.size ).add( 0.5 ).mul( px ), thin = px.mul( 0.5 );
	const cross = max( step( abs( q.x ), arm ).mul( step( abs( q.y ), thin ) ), step( abs( q.y ), arm ).mul( step( abs( q.x ), thin ) ) );
	const lGlint = cross.mul( U.glint );
	const l = max( max( lMain, lEcho ), lGlint ).min( U.hot );
	const pick = rampPick( l, U.ramp, { dither: PIXEL_STYLE.dither } );
	// 亮场暗描边（正午读得出：刀光上段叠在浅色天空上、外沿的热白档和天空几乎同亮）：主弧外沿外、内沿内各 1 美术像素的深靛色细线，
	// 只描主弧还亮着的那一段（头部亮度系数过门槛）；细线面积小，不构成大面积亮度跳变
	const R = float( S.radius );
	const edgeLit = step( 0.12, kLocal.mul( float( 0.35 ).add( main.vl.mul( 0.65 ) ) ) );
	const live = main.inside.mul( step( 2e-3, main.w ) ).mul( edgeLit );
	const outer = step( R, r ).mul( step( r, R.add( px ) ) );
	const inner = step( R.sub( main.w ).sub( px ), r ).mul( step( r, R.sub( main.w ) ) );
	const rimOn = max( outer, inner.mul( U.rimIn ) ).mul( live ).mul( float( 1 ).sub( pick.on ) ).mul( U.rim );
	m.colorNode = pick.color.mul( pick.on ).mul( U.gain ).add( U.rimC.mul( rimOn ) );
	m.opacityNode = pick.on.mul( U.occl ).add( rimOn );
	m.userData.u = U;
	m.name = 'vfx:d7-crescent';
	return m;

}

/**
 * 命中公告板的半边长（米）与中心往冲刺方向（屏幕上）挪的距离：火花大多往前崩，顿帧里伸到 0.7 m、飞出去最远约 1.1 m；
 * 公告板往前挪 HIT_SHIFT，不罩住身后的残影和本体脚下的扬尘（overdraw：low 档这一帧原来是残影 + 刀光 + 命中三层）。
 */
export const HIT_HALF = 1.0;
export const HIT_SHIFT = 0.35;
const SPARK_SLOTS = 15;

/**
 * 命中材质：白主帧（十字 + 芯）+ 火花（每颗一段放射线：头亮尾橙）。uniform：star（0..1 白主帧强度）、
 * sparks[i] = { a: (头 x, 头 y, 方向 dx, dy), b: (长度, 粗细美术像素, 头的亮度, 0) }；rim（亮场暗描边）。
 */
export function hitMaterial( ramp = D7_RAMP, sparkRamp = D7_SPARK_RAMP ) {

	const U = {
		star: uniform( 0 ), artPx: uniform( 1 ), occl: uniform( 0 ), gain: uniform( 1 ), ramp: rampUniforms( ramp ), sparkRamp: rampUniforms( sparkRamp ),
		rim: uniform( 0 ), rimC: uniform( new Color( RIM_COLOR ) ), sparkRimC: uniform( new Color( SPARK_RIM_COLOR ) ), sparkRim: uniform( 0 ),
		ofs: uniform( new Vector2( 0, 0 ) ), // 公告板中心相对命中点的偏移（米，公告板平面内）
		sparks: Array.from( { length: SPARK_SLOTS }, () => ( { a: uniform( new Vector4( 0, 0, 1, 0 ) ), b: uniform( new Vector4( 0, 1, 0, 0 ) ) } ) )
	};
	const m = premult( new SpriteNodeMaterial() );
	const p = uv().sub( 0.5 ).mul( HIT_HALF * 2 ).add( U.ofs ); // 相对命中点
	const px = max( fwidth( p.x ), fwidth( p.y ) ).mul( U.artPx );
	// 白主帧：实心芯（半径 2.5 美术像素）+ 十字（臂长 8、粗 1.5）
	const rr = length( p );
	const core = step( rr, px.mul( 2.5 ) );
	const arm = px.mul( 8 ), thick = px.mul( 0.75 );
	const cross = max( step( abs( p.x ), arm ).mul( step( abs( p.y ), thick ) ), step( abs( p.y ), arm ).mul( step( abs( p.x ), thick ) ) );
	const lStar = max( core, cross.mul( 0.86 ) ).mul( U.star );
	let lSpark = float( 0 ), sparkRim = float( 0 );
	for ( const { a: A, b: B } of U.sparks ) {

		const d = p.sub( A.xy );
		const along = dot( d, A.zw ), perp = dot( d, vec2( A.w.negate(), A.z ) );
		const live = step( 1e-4, B.z );
		const seg = step( B.x.negate(), along ).mul( step( along, px.mul( 0.5 ) ) ).mul( step( abs( perp ), B.y.mul( px ).mul( 0.5 ) ) );
		// 头（along = 0）亮、尾（along = −长度）到 SPARK_TAIL
		const tAlong = float( 1 ).add( along.div( max( B.x, 1e-4 ) ) ).clamp( 0, 1 );
		lSpark = max( lSpark, seg.mul( B.z ).mul( float( SPARK_TAIL ).add( tAlong.mul( 1 - SPARK_TAIL ) ) ) );
		// 亮场暗描边：外包 1 美术像素
		const big = step( B.x.negate().sub( px ), along ).mul( step( along, px.mul( 1.5 ) ) ).mul( step( abs( perp ), B.y.mul( px ).mul( 0.5 ).add( px ) ) );
		sparkRim = max( sparkRim, big.mul( live ) );

	}

	// 白主帧走刀光的冷色阶，火花走暖色阶（同一个 Bayer）；两者重叠处取亮的那个
	const bayer = bayerNode();
	const pickStar = rampPick( lStar, U.ramp, { dither: PIXEL_STYLE.dither, bayer } );
	const pickSpark = rampPick( lSpark, U.sparkRamp, { dither: PIXEL_STYLE.dither, bayer } );
	const sparkWins = step( lStar, lSpark );
	const on = max( pickStar.on, pickSpark.on );
	// 亮场暗描边：白主帧的芯和十字外面再包 1 美术像素深靛色（正午白十字叠在浅色背景上才读得出）
	const coreBig = step( rr, px.mul( 3.5 ) );
	const crossBig = max( step( abs( p.x ), arm.add( px ) ).mul( step( abs( p.y ), thick.add( px ) ) ), step( abs( p.y ), arm.add( px ) ).mul( step( abs( p.x ), thick.add( px ) ) ) );
	const starRim = max( coreBig, crossBig ).sub( max( core, cross ) ).max( 0 ).mul( step( 1e-3, U.star ) ).mul( float( 1 ).sub( on ) ).mul( U.rim );
	const sparkRimOn = sparkRim.mul( float( 1 ).sub( on ) ).mul( float( 1 ).sub( step( 1e-3, starRim ) ) ).mul( U.sparkRim );
	const rimOn = max( starRim, sparkRimOn );
	m.colorNode = mix( pickStar.color.mul( pickStar.on ), pickSpark.color.mul( pickSpark.on ), sparkWins ).mul( U.gain )
		.add( U.rimC.mul( starRim ) ).add( U.sparkRimC.mul( sparkRimOn ) );
	m.opacityNode = on.mul( U.occl ).add( rimOn );
	m.userData.u = U;
	m.name = 'vfx:d7-hit';
	return m;

}

/** 扬尘公告板半边长（米）与尘团数。 */
export const DUST_HALF = 0.4;
const DUST_BLOBS = 6;
/** 扬尘：最浓处点亮占比（刚扬起时），随年龄 (1 − x)^1.2 降。 */
export const DUST_PEAK = 0.62;
/**
 * 扬尘颜色（sRGB，暗部 / 受光两档）：暗场比地面亮一点的冷灰；正午是比地面亮一点的土色（阳光里的尘是亮的）。
 * 复审 P2 收口：正午原来的受光档 #eee3c8 近白，在米色地面上读成一块白色棋盘格；现在两档都只比地面（约 #968f7c）亮一截，
 * 靠实心的团形和上亮下暗两档读出来，不靠亮度差（亮度差小也让实心团心不在闪光计数器里成块翻转）。
 */
export const DUST_COLORS = Object.freeze( { dark: Object.freeze( [ 0x464c62, 0x646b84 ] ), noon: Object.freeze( [ 0xa89f86, 0xc0b698 ] ) } );
/** 扬尘的抖动带（团形浓度 × 强度 落在这一段里才按 Bayer 点亮；高于上沿实心、低于下沿不画）：团心实心、只有边缘一圈抖动，随年龄从边上蚀掉。 */
export const DUST_BAND = Object.freeze( [ 0.22, 0.5 ] );

/**
 * 扬尘材质（X04 抖动，ART-D7-FIX2；复审 P2 收口改成实心团 + 抖动边）：几团贴地的扁尘团，浓度 (1 − (r / R)²) × 强度（alpha / DUST_PEAK）
 * 高于 DUST_BAND 上沿的团心实心画、落在抖动带里的边缘按 Bayer 点亮、低于下沿不画；上半团受光亮一档。随年龄强度降，团从边上蚀掉、缩小。
 * 原来整团按 Bayer 点亮（点亮占比 = 浓度 × alpha），团心 50% 左右就是一块规整的棋盘格，读成渲染噪点（正午近白，尤其显眼）。
 * uniform：alpha（最浓处点亮占比）、色（暗 / 亮两档）、blobs[i] = (x, y, 半径, 0)。
 */
export function dustMaterial() {

	const U = {
		age: uniform( 0 ), alpha: uniform( 0 ), lo: uniform( new Color( DUST_COLORS.dark[ 0 ] ) ), hi: uniform( new Color( DUST_COLORS.dark[ 1 ] ) ),
		blobs: Array.from( { length: DUST_BLOBS }, () => uniform( new Vector4( 0, 0, 0.1, 0 ) ) )
	};
	const m = premult( new SpriteNodeMaterial() );
	const p = uv().sub( 0.5 ).mul( DUST_HALF * 2 );
	let dens = float( 0 ), top = float( 0 );
	for ( const B of U.blobs ) {

		const d = p.sub( B.xy );
		const rr = length( vec2( d.x, d.y.mul( 1.4 ) ) ).div( max( B.z, 1e-4 ) ); // 扁一点：贴地的尘团横向宽
		const f = float( 1 ).sub( rr.mul( rr ) ).max( 0 );
		dens = max( dens, f );
		top = max( top, f.mul( step( B.z.mul( 0.12 ), d.y ) ) );

	}

	const v = dens.mul( U.alpha ).div( DUST_PEAK );
	const on = step( mix( float( DUST_BAND[ 0 ] ), float( DUST_BAND[ 1 ] ), bayerNode() ), v ).mul( step( 1e-3, dens ) );
	const col = mix( U.lo, U.hi, step( 1e-3, top ) );
	m.colorNode = col.mul( on );
	m.opacityNode = on;
	m.userData.u = U;
	m.name = 'vfx:d7-dust';
	return m;

}

// ---- 实例 ----

export class DashSlashInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		// 残影只用三个冲刺姿势（蹬地 / 腾空 / 落地，按记下的时刻 12 fps 取）：high / med 各一张（去掉头发、围巾、刀柄），low 各一张（再去掉持刀臂）。
		// 每个实例自己建；full / low 是蹬地那一张（兼容旧字段）
		const dashPoses = [ POSE.dash, POSE.dashB, POSE.dashC ];
		const fullPoses = dashPoses.map( ( k ) => poseGeometry( POSE_TABLE[ k ], HERO_COLORS, true ) );
		const lowPoses = dashPoses.map( ( k ) => poseGeometry( POSE_TABLE[ k ], HERO_COLORS, 'low' ) );
		this.ghostGeoms = { full: fullPoses[ 0 ], low: lowPoses[ 0 ], fullPoses, lowPoses, poseIndex: new Map( dashPoses.map( ( k, i ) => [ k, i ] ) ) };
		this.ghosts = [];
		for ( let i = 0; i < GHOST.max; i ++ ) {

			const g = this.addMesh( new Mesh( this.ghostGeoms.full, ghostMaterial() ), 0 );
			g.renderOrder = RENDER_ORDER.body;
			this.ghosts.push( g );

		}

		const ringIn = SLASH.echo.radius - SLASH.echo.width - 0.03, ringOut = SLASH.radius + 0.04;
		const a0 = SLASH.to - 0.08, a1 = SLASH.from + 0.08;
		this.crescent = this.addMesh( new Mesh( new RingGeometry( ringIn, ringOut, 56, 1, a0, a1 - a0 ), crescentMaterial() ), 0 );
		this.crescent.renderOrder = RENDER_ORDER.core;
		this.rampDay = D7_RAMP.map( ( h ) => new Color( h ) );
		this.rampNoon = CRESCENT_NOON_RAMP.map( ( h ) => new Color( h ) );
		this.hit = this.addMesh( new Sprite( hitMaterial() ), 0 );
		this.hit.renderOrder = RENDER_ORDER.sparks;
		this.dust = [ 0, 1 ].map( () => {

			const s = this.addMesh( new Sprite( dustMaterial() ), 0 );
			s.renderOrder = RENDER_ORDER.smoke;
			return s;

		} );
		this.rec = []; // 残影记录：{ t, pos: Vector3, pose }
		this.sparkSeeds = [];
		this.dustSeeds = [ [], [] ];
		this.from = new Vector3();
		this.to = new Vector3();
		this.dir = new Vector3( 1, 0, 0 );
		this.toCam = new Vector3( 0, 0, 1 );
		this.yaw = new Quaternion();
		this.hitPoint = new Vector3();
		this.heroPos = new Vector3();
		this.camPos = new Vector3( 0, 0, 10 );
		this.ghostsAlive = 0;

	}

	/**
	 * params：{ position（起点脚下）, to（冲刺终点脚下）, target（命中点）, toCam（朝相机的水平方向，刀光平面的法线）, windup = DASH.windup, floorY = 0,
	 *           artPx = 1（数或 () => 数：一个美术像素是当前目标的几个像素；像素 on = 1，off = pixelSize）, flash?（上级已申请过时传放行系数）,
	 *           viewFrom?（往相机挪的方向取自这个点；缺省取相机当前位置 —— 相机会被像素格对齐 / 震屏挪动时，传一个固定的基准位置，结果才可重放） }
	 */
	start( p ) {

		const S = this.scale;
		this.windup = p.windup ?? DASH.windup;
		this.T = dashTimes( this.windup );
		this.floorY = p.floorY ?? 0;
		this.from.copy( p.position ).setY( this.floorY );
		this.to.copy( p.to ).setY( this.floorY );
		this.dir.subVectors( this.to, this.from ).setY( 0 ).normalize();
		this.toCam.copy( p.toCam || new Vector3( 0, 0, 1 ) ).setY( 0 ).normalize();
		// 角色局部 +x = 冲刺方向、+z = 朝相机：z = x × y
		const z = new Vector3().crossVectors( this.dir, UP );
		this.yaw.setFromRotationMatrix( new Matrix4().makeBasis( this.dir, UP, z ) );
		this.hitPoint.copy( p.target );
		this.artPx = p.artPx ?? 1;
		this.t = 0;
		this.tc = 0; // core 时钟（白主帧）
		this.hitSent = false;
		this.starT = - 1;
		this.flash = p.flash !== undefined ? clamp01( p.flash ) : requestFlashUnits( ( x ) => this.director.requestFlash( x ), DASH_FLASH_UNITS );
		this.lit = sceneLit( this.director.ambientLight( 0.5 ).lum );
		this.rec.length = 0;
		this.lastRec = - 1;
		// 屏幕的右 / 上：传了 viewFrom 时由它看向命中点算（不读相机当前姿态 —— 震屏会转相机，回放时姿态随上一帧画面而变，结果不可重放）
		this.viewSide( p.viewFrom );
		// 火花：随机数总按 SPARK_SLOTS 颗取（随机数个数不随档位变）。方向沿冲刺方向在屏幕上的投影扇开，偏下；少数往回崩
		const sx = this.dir.dot( this.viewRight ), sy = this.dir.dot( this.viewUp );
		const base = Math.atan2( sy, sx ) - 0.25;
		this.sparkSeeds.length = 0;
		for ( let i = 0; i < SPARK_SLOTS; i ++ ) {

			const back = this.rng.next() < 0.18;
			const ang = base + ( back ? Math.PI : 0 ) + this.rng.range( - 1.45, 1.45 );
			this.sparkSeeds.push( { ang, speed: this.rng.range( 1.1, 2.3 ) * ( back ? 0.6 : 1 ), life: this.rng.range( 0.55, 1 ) * DASH.sparkLife, thick: this.rng.next() < 0.2 ? 2 : 1,
				r0: SPARK_R0 + this.rng.range( 0, 0.1 ), len: this.rng.range( SPARK_LEN[ 0 ], SPARK_LEN[ 1 ] ) * ( back ? 0.6 : 1 ) } );

		}

		for ( let k = 0; k < 2; k ++ ) {

			const list = this.dustSeeds[ k ];
			list.length = 0;
			for ( let i = 0; i < DUST_BLOBS; i ++ ) list.push( { x: this.rng.range( - 0.16, 0.16 ), y: this.rng.range( 0, 0.04 ), r: this.rng.range( 0.06, 0.1 ), vx: this.rng.range( - 0.45, 0.45 ) - ( k === 0 ? 0.4 : - 0.3 ), vy: this.rng.range( 0.08, 0.3 ) } );

		}

		// 刀光平面：x = 冲刺方向，y = 上，法线朝相机；弧心在终点上方、往前一点、往相机挪一点（在木桩前面画，不被木桩挡出竖直断口）
		const cz = new Vector3().crossVectors( this.dir, UP ).negate(); // 与 toCam 同侧
		if ( cz.dot( this.toCam ) < 0 ) cz.negate();
		const cx = new Vector3().crossVectors( UP, cz ).normalize();
		const basis = new Matrix4().makeBasis( cx, UP, cz );
		this.crescent.quaternion.setFromRotationMatrix( basis );
		this.flipX = cx.dot( this.dir ) < 0; // 刀光平面的 x 轴和冲刺方向相反时，角度镜像
		if ( this.flipX ) this.crescent.scale.set( - S, S, S ); else this.crescent.scale.setScalar( S );
		// 往相机挪（沿视线挪，屏幕上的位置不变）：刀光、命中画在木桩前面，不被木桩挡出竖直断口
		const cam = p.viewFrom ? p.viewFrom.clone() : this.director.camera.getWorldPosition( new Vector3() );
		this.camPos.copy( cam );
		this.crescent.position.copy( this.to ).addScaledVector( this.dir, SLASH.center[ 0 ] * S ).addScaledVector( UP, SLASH.center[ 1 ] * S );
		this.crescent.position.addScaledVector( cam.clone().sub( this.crescent.position ).normalize(), 0.42 * S );
		this.hit.position.copy( this.hitPoint ).addScaledVector( cam.clone().sub( this.hitPoint ).normalize(), 0.45 * S );
		const sn = Math.hypot( sx, sy ) || 1;
		const ofs = this.hit.material.userData.u.ofs.value.set( HIT_SHIFT * sx / sn, HIT_SHIFT * sy / sn );
		this.hit.position.addScaledVector( this.viewRight, ofs.x * S ).addScaledVector( this.viewUp, ofs.y * S );
		this.hit.scale.setScalar( HIT_HALF * 2 * S );
		this.dust[ 0 ].position.copy( this.from ).addScaledVector( UP, ( DUST_HALF + 0.02 ) * S ).addScaledVector( this.toCam, 0.1 * S );
		this.dust[ 1 ].position.copy( this.to ).addScaledVector( UP, ( DUST_HALF + 0.02 ) * S ).addScaledVector( this.toCam, 0.1 * S ).addScaledVector( this.dir, 0.15 * S );
		for ( const d of this.dust ) d.scale.setScalar( DUST_HALF * 2 * S );
		this.update( ZERO_DT );

	}

	/** 冲刺进度 → 角色脚下位置。 */
	posAt( t, out ) {

		return out.copy( this.from ).lerp( this.to, dashProgress( t, this.windup ) );

	}

	update( dt ) {

		const S = this.scale, T = this.T, d = this.director;
		this.t += dt.sparks;
		this.tc += dt.core;
		const t = this.t, ts = frameTime( t, PIXEL_STYLE.fps );
		const artPx = typeof this.artPx === 'function' ? this.artPx() : this.artPx;
		const granted = this.flash > 0;
		// 正午命中（白主帧、火花）几乎不透明：亮场里靠自身的色阶 + 深色描边读，不是一层加在亮背景上的淡光
		const lit = this.lit, occl = 0.9 * lit, deny = granted ? 1 : 0.3;
		const kf = granted ? this.flash : 0;
		this.posAt( t, this.heroPos );

		// 残影（X08）：冲刺那 5 步（本体不画）每 1/30 s 记一个，落点 = 这一步本体所在的位置；最新的一个强度满档，就是这一步的主体（前缘）。
		// 不按离本体多远过滤：冲刺段每一帧都有可读的主体；落位后本体出现，残影照寿命淡出
		if ( ts + 1e-9 >= T.dash && ts + 1e-9 < T.stop && ts > this.lastRec + 1e-9 ) {

			this.lastRec = ts;
			this.rec.push( { t: ts, pos: this.posAt( ts, new Vector3() ), pose: this.ghostGeoms.poseIndex.get( ghostPoseAt( ts, this.windup ) ) ?? 0 } );

		}

		const cap = ghostCap( d.tier );
		const alive = this.rec.filter( ( r ) => ghostIntensity( ts - r.t ) > 0 );
		// low 档：刀光出来那一步起残影不再画（这时最新的残影也只剩不到 30% 的点；刀光尾部扫过残影的头，是 low 档唯一的三层叠，overdraw 上限 3 要留 1 层）
		const show = d.tier === 'low' && ts + 1e-9 >= T.slash ? [] : alive.slice( - cap );
		const gGeoms = d.tier === 'low' ? this.ghostGeoms.lowPoses : this.ghostGeoms.fullPoses;
		this.ghostsAlive = alive.length;
		let gLive = 0;
		for ( let i = 0; i < this.ghosts.length; i ++ ) {

			const g = this.ghosts[ i ], r = show[ i ];
			if ( ! r ) {

				g.visible = false;
				continue;

			}

			gLive ++;
			g.visible = true;
			g.geometry = gGeoms[ r.pose ];
			// 新的后画（盖在旧的上面）：残影之间不叠加，只是后画的盖住先画的
			g.renderOrder = RENDER_ORDER.body + 0.05 * i;
			// 沿视线往后推 GHOST_PUSH 米、按距离放大回原来的屏幕大小：屏幕上位置、大小不变，深度落在本体后面 ——
			// 落位后本体和最后两个残影叠在一起时，本体（不透明、写深度）总在残影前面，不被残影的光糊住
			_gc.copy( r.pos ).addScaledVector( UP, 0.9 * S );
			_gd.subVectors( _gc, this.camPos );
			const dist = Math.max( 0.5, _gd.length() );
			g.position.copy( r.pos ).addScaledVector( _gd.normalize(), GHOST_PUSH * S );
			g.quaternion.copy( this.yaw );
			g.scale.setScalar( S * ( dist + GHOST_PUSH * S ) / dist );
			const U = g.material.userData.u;
			// 被拒的一发：残影强度乘 DENIED_GHOST（点亮占比、档位一起降）
			U.k.value = ghostIntensity( ts - r.t ) * ( granted ? 1 : DENIED_GHOST );
			// X04：强度 → 点亮占比；正午整体抬档（亮地上不发黑），点亮占比略高
			U.cover.value = ghostCover( U.k.value, lit );
			U.lift.value = GHOST_NOON_LIFT * lit;
			U.trim.value = GHOST_NOON_TRIM * lit;

		}

		this.ghostsLive = gLive;

		// 刀光（X09）
		const st = slashState( ts - T.slash ), se = slashState( ts - T.slash - SLASH.echo.lag );
		const CU = this.crescent.material.userData.u;
		const span = SLASH.from - SLASH.to;
		const vOf = ( a ) => ( SLASH.from - a ) / span;
		CU.vh.value = vOf( st.head );
		CU.vt.value = vOf( st.tail );
		CU.k.value = st.k;
		CU.cut.value = st.cut;
		CU.evh.value = vOf( se.head );
		CU.evt.value = vOf( se.tail );
		// low 档不画回声弧（细线、晚一步，手机上读不出来；省一层叠画）
		CU.ek.value = granted && d.tier !== 'low' ? se.k : 0;
		CU.hd.value = st.head;
		const gt = ts - T.slash - SLASH.glint.from;
		CU.glint.value = gt >= 0 && gt < SLASH.glint.life ? kf * ( 1 - gt / SLASH.glint.life * 0.4 ) : 0;
		// 被拒：主弧收成细线（宽 × 0.3）、到第 1 档为止、暗一半，读得出「挥了一刀」，但不再是一块亮面
		CU.hot.value = granted ? 0.5 + 0.5 * kf : 0.3;
		CU.wk.value = granted ? 1 : DENIED_SLASH_WIDTH;
		CU.gain.value = SLASH.gain * ( granted ? 1 : 0.5 );
		CU.artPx.value = artPx;
		// 正午：主弧换成饱和青色阶、暗档抬上去、遮 0.7（见 CRESCENT_NOON）；被拒的细线只遮 0.3
		CU.occl.value = ( granted ? CRESCENT_NOON.occl : 0.3 ) * lit;
		CU.noon.value = granted ? lit : 0;
		for ( let i = 0; i < CU.ramp.length; i ++ ) CU.ramp[ i ].value.copy( this.rampDay[ i ] ).lerp( this.rampNoon[ i ], granted ? lit : 0 );
		CU.rim.value = CRESCENT_RIM * lit * ( granted ? 1 : 0.5 );
		this.crescent.visible = st.k > 0 && st.phase !== 'done' && st.phase !== 'idle';

		// 命中：挥完那一刻发 hit 事件（顿帧 / 震屏只是建议值，执行归 game-hit-feel-add）
		if ( ! this.hitSent && ts >= T.hit - 1e-9 ) {

			this.hitSent = true;
			this.starT = this.tc;
			const H = DASH.hit;
			// 被拒的一发震屏只给 0.2 倍：像素管线里震屏是整格跳，连放时每发都满震，亮的刀光、木桩轮廓跟着整屏跳，闪光计数器一秒记 6 次（实测，?evidence=1 关震屏后 1 次）
			d.emitHit( this, { point: this.hitPoint, power: H.power, index: 0, role: 'dash', dir: this.dir, shake: H.shake * ( this.flash > 0 ? 1 : DENIED_SHAKE ), hitStop: H.hitStop } );

		}

		const HU = this.hit.material.userData.u;
		const starAge = this.starT >= 0 ? frameTime( this.tc - this.starT, PIXEL_STYLE.fps ) : - 1;
		HU.star.value = granted && starAge >= 0 && starAge < DASH.starLife ? kf : 0;
		const sa = ts - T.hit;
		const nSpark = granted ? DASH.sparks[ d.tier ] ?? DASH.sparks.high : 3;
		let sparkLive = 0;
		// 美术像素在命中点的世界尺寸（火花长度按它换算）
		for ( let i = 0; i < SPARK_SLOTS; i ++ ) {

			const A = HU.sparks[ i ].a.value, B = HU.sparks[ i ].b.value;
			const sd = this.sparkSeeds[ i ];
			const age = sa;
			if ( i >= nSpark || ! sd || age < 0 || age >= sd.life ) {

				B.z = 0;
				continue;

			}

			sparkLive ++;
			const x = age / sd.life;
			const vx = Math.cos( sd.ang ) * sd.speed, vy = Math.sin( sd.ang ) * sd.speed;
			const drag = ( 1 - Math.exp( - 5 * age ) ) / 5;
			// 命中那一刻火花已经崩成一圈长放射线（尾端离命中点 r0、头在 r0 + len）：顿帧 0.17 s 里 sparks 时钟停，定格的就是这一圈
			// （ART-D7-FIX2：放射线拉长到 0.22–0.5 m、伸出刀光带外）；之后头往外飞（阻力 + 重力），线一边缩短一边由热到冷降档
			const r1 = sd.r0 + sd.len;
			const px = Math.cos( sd.ang ) * r1 + vx * drag, py = Math.sin( sd.ang ) * r1 + vy * drag - 2.2 * age * age;
			const cvx = vx * Math.exp( - 5 * age ), cvy = vy * Math.exp( - 5 * age ) - 4.4 * age;
			const sp = Math.hypot( cvx, cvy ) || 1;
			A.set( px, py, cvx / sp, cvy / sp );
			const len = ( sd.len * Math.pow( 1 - x, 0.8 ) + 0.03 ) * ( granted ? 1 : 0.35 );
			B.set( len, sd.thick, ( granted ? 1 - 0.7 * x : 0.4 * ( 1 - x ) ) * ( 0.55 + 0.45 * kf ) * SPARK_L, 0 );

		}

		this.sparkLive = sparkLive;
		HU.artPx.value = artPx;
		HU.occl.value = occl * deny;
		HU.rim.value = RIM_ALPHA * lit;
		HU.sparkRim.value = SPARK_RIM * lit;
		this.hit.visible = HU.star.value > 0 || sparkLive > 0;

		// 扬尘：起步那一下（冲刺开始）、刹停那一下（冲刺结束）
		const lo = new Color( DUST_COLORS.dark[ 0 ] ).lerp( new Color( DUST_COLORS.noon[ 0 ] ), lit ), hi = new Color( DUST_COLORS.dark[ 1 ] ).lerp( new Color( DUST_COLORS.noon[ 1 ] ), lit );
		for ( let k = 0; k < 2; k ++ ) {

			const s = this.dust[ k ], U = s.material.userData.u;
			const age = ts - ( k === 0 ? T.dash : T.stop );
			// 只有 high 档画扬尘（两张公告板、真半透明）：med / low 省两次绘制和这两块半透明叠层（ART-D7-FIX：拉开档差）
			if ( age < 0 || age >= DASH.dustLife || d.tier !== 'high' ) {

				s.visible = false;
				continue;

			}

			const x = age / DASH.dustLife;
			s.visible = true;
			U.age.value = x;
			U.alpha.value = DUST_PEAK * Math.pow( 1 - x, 1.2 ) * ( k === 0 ? 1 : 0.85 );
			U.lo.value.copy( lo );
			U.hi.value.copy( hi );
			const sign = this.flipDust();
			this.dustSeeds[ k ].forEach( ( b, i ) => {

				// 尘团贴地：底边离公告板下沿 0.02 m 起，慢慢长大、往上飘一点、横向推开（不出公告板）
				const R = Math.min( b.r * ( 1 + 1.5 * Math.sqrt( x ) ), DUST_HALF * 0.45 );
				const cx = Math.max( - DUST_HALF + R, Math.min( DUST_HALF - R, b.x + b.vx * age * sign ) );
				const cy = Math.min( DUST_HALF - R, - DUST_HALF + 0.02 + R / 1.4 + b.y + b.vy * age );
				U.blobs[ i ].value.set( cx, cy, R, 0 );

			} );

		}

		return t < T.end;

	}

	/** 屏幕的右 / 上（世界坐标）：viewFrom 看向命中点；没给 viewFrom 时取相机当前姿态。 */
	viewSide( viewFrom ) {

		this.viewRight = this.viewRight || new Vector3();
		this.viewUp = this.viewUp || new Vector3();
		if ( viewFrom ) {

			const f = new Vector3().subVectors( this.hitPoint, viewFrom ).normalize();
			this.viewRight.crossVectors( f, UP ).normalize();
			this.viewUp.crossVectors( this.viewRight, f ).normalize();

		} else {

			const e = this.director.camera.matrixWorld.elements;
			this.viewRight.set( e[ 0 ], e[ 1 ], e[ 2 ] );
			this.viewUp.set( e[ 4 ], e[ 5 ], e[ 6 ] );

		}

	}

	/** 尘往冲刺反方向推开：屏幕上冲刺方向朝右时取 1。 */
	flipDust() {

		return this.dir.dot( this.viewRight ) >= 0 ? 1 : - 1;

	}

	onHide() {

		for ( const g of this.ghosts ) g.visible = false;

	}

	inspect() {

		return {
			t: +this.t.toFixed( 4 ), flash: this.flash, lit: +this.lit.toFixed( 3 ), ghosts: this.ghostsLive, ghostsAlive: this.ghostsAlive, recorded: this.rec.length,
			sparks: this.sparkLive, star: this.hit.material.userData.u.star.value, crescent: this.crescent.visible, hitSent: this.hitSent,
			times: Object.assign( {}, this.T )
		};

	}

	dispose() {

		for ( const g of this.ghosts ) g.geometry = this.ghostGeoms.full;
		super.dispose();
		for ( const geo of [ ...this.ghostGeoms.fullPoses, ...this.ghostGeoms.lowPoses ] ) geo.dispose();

	}

}

/** 层清单（从施放起）。hdr：色阶最亮档 × gain（热白 ≈ 1）。 */
export function dashLayerList( windup = DASH.windup ) {

	const T = dashTimes( windup );
	return Object.freeze( [
		{ id: 'ghosts', role: 'body', start: T.dash, life: DASH.dash + GHOST.life, blend: 'premult', hdr: 1, parts: 'ghosts' },
		{ id: 'crescent', role: 'core', start: T.slash, life: SLASH_LIFE, blend: 'premult', hdr: 1, parts: 'crescent' },
		{ id: 'star', role: 'flash', start: T.hit, life: DASH.starLife, blend: 'premult', hdr: 1, parts: 'hit' },
		{ id: 'sparks', role: 'sparks', start: T.hit, life: DASH.sparkLife, blend: 'premult', hdr: 1 },
		{ id: 'dust', role: 'smoke', start: T.dash, life: DASH.dustLife + DASH.dash, blend: 'premult', hdr: 0.4, parts: 'dust' }
	] );

}

/** 冲刺斩：priority 3（命中类）。一次释放一个实例（连放时同时在场的几发各是各的）。 */
export function dashSlashDef( { id = 'dash', maxPool = 6, preload = 1, windup = DASH.windup } = {} ) {

	const T = dashTimes( windup );
	return {
		id, priority: PRIORITY.hit, maxPool, preload,
		budget: { maxParticles: 0 },
		timeline: { first: T.dash, last: T.hit, end: T.end },
		layerList: dashLayerList( windup ),
		layerLint: { dark: true },
		flashes: [ T.hit ],
		hitstop: { core: 'realtime', sparks: 'freeze', ambient: 0.05 },
		factory: ( director, def ) => new DashSlashInstance( director, def )
	};

}
