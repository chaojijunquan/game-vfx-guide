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
	Mesh, Sprite, BoxGeometry, BufferGeometry, RingGeometry, MeshBasicNodeMaterial, SpriteNodeMaterial, Vector3, Vector4, Quaternion, Matrix4, Color,
	CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, Float32BufferAttribute, DoubleSide
} from 'three/webgpu';
import { uniform, uv, vec2, float, max, abs, atan, step, dot, pow, sin, cos, mix, length, fwidth, positionLocal } from 'three/tsl';
import { VFXInstance, PRIORITY } from '../director.js';
import { RENDER_ORDER } from '../shade-core.js';
import { bayerNode, rampUniforms, rampPick } from './X03-pixel-ramp.js';
import { requestFlashUnits } from './meteor-core.js';
import {
	PIXEL_STYLE, SLASH, SLASH_LIFE, GHOST, DASH, D7_RAMP, POSES, dashTimes, dashProgress, poseAt, slashState, ghostIntensity, ghostCap, ghostGap, frameTime,
	DASH_FLASH_UNITS, sceneLit
} from './pixel-core.js';

export { SLASH, GHOST, DASH, POSES, DASH_FLASH_UNITS };

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
const ZERO_DT = Object.freeze( { h: 0, core: 0, sparks: 0, ambient: 0 } );
const UP = new Vector3( 0, 1, 0 );

// ---- 角色造型与姿势表（示范里的角色和残影共用；每次调用都新建几何，谁建谁释放）----

/** 姿势参数（POSES 同序）：crouch 下蹲（米）、lean 上身前倾（弧度，正 = 往前）、legs 前 / 后腿摆角、sword 持刀臂角（0 = 平指前方，正 = 往上）、cape 围巾扬起。 */
export const POSE_TABLE = Object.freeze( [
	Object.freeze( { crouch: 0.0, lean: 0.06, legs: [ 0.14, - 0.12 ], sword: - 1.2, cape: - 0.35 } ), // idle
	Object.freeze( { crouch: 0.15, lean: 0.32, legs: [ 0.42, - 0.32 ], sword: 2.75, cape: 0.05 } ), // windup：蹲身、刀拉到背后上方（起手方向与打击方向相反）
	Object.freeze( { crouch: 0.1, lean: 0.55, legs: [ 0.5, - 0.62 ], sword: 3.4, cape: 0.5 } ), // dash：压低前冲、刀拖在身后、围巾扬平
	Object.freeze( { crouch: 0.1, lean: 0.4, legs: [ 0.5, - 0.45 ], sword: - 0.55, cape: 0.4 } ), // slash：刀挥到前下方
	Object.freeze( { crouch: 0.13, lean: 0.26, legs: [ 0.45, - 0.4 ], sword: - 0.95, cape: 0.12 } ), // follow：收刀
	Object.freeze( { crouch: 0.05, lean: - 0.08, legs: [ - 0.28, 0.3 ], sword: - 1.1, cape: - 0.15 } ) // back：退步
] );

/** 角色配色（sRGB）：深蓝衣、暗腿、肤色头、红围巾（正午靠它读出）、钢色刀。 */
export const HERO_COLORS = Object.freeze( { cloth: 0x2c3c6e, legs: 0x1f2236, skin: 0xd9ab80, hair: 0x2a1a14, cape: 0xc8413a, blade: 0xc4d2e4, hilt: 0x5a3c22 } );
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

/**
 * 一个姿势的角色几何（合成一张网格，带顶点色）：局部 +x = 冲刺方向，+y 向上，+z 朝相机一侧（持刀臂在这一侧）。脚底 y = 0。
 * 方块造型（像素风读得出大剪影）：两条腿、上身、头（带头发）、围巾、持刀臂 + 刀。
 * ghost = true（残影用）：不要头发、围巾、刀柄 —— 残影是半透明叠加，块与块重叠处叠层翻倍；近景里一个残影自身就顶到 3 层（实测），
 * 去掉这三块后剪影不变、叠层少一层。
 */
export function poseGeometry( pose, colors = HERO_COLORS, ghost = false ) {

	const C = colors;
	const hipY = 0.84 - pose.crouch;
	const parts = [];
	// 腿：转轴在胯（上端），前腿在 z−、后腿在 z+
	parts.push( part( 0.15, 0.84, 0.15, C.legs, at( 0, hipY, - 0.09, pose.legs[ 0 ], 0, 0.42 ) ) );
	parts.push( part( 0.15, 0.84, 0.15, C.legs, at( 0, hipY, 0.09, pose.legs[ 1 ], 0, 0.42 ) ) );
	// 上身：转轴在胯，往前倾 = 绕 z 负转
	const torso = at( 0, hipY, 0, - pose.lean, 0, - 0.27 );
	parts.push( part( 0.34, 0.54, 0.26, C.cloth, torso ) );
	// 头 + 头发：在上身顶上
	const neck = new Vector3( 0, 0.27, 0 ).applyMatrix4( torso );
	parts.push( part( 0.25, 0.25, 0.25, C.skin, at( neck.x, neck.y + 0.12, 0, - pose.lean * 0.6 ) ) );
	if ( ! ghost ) parts.push( part( 0.27, 0.09, 0.27, C.hair, at( neck.x - 0.01, neck.y + 0.25, 0, - pose.lean * 0.6 ) ) );
	// 围巾：从脖子往后飘，扬起角 cape
	if ( ! ghost ) parts.push( part( 0.46, 0.07, 0.12, C.cape, at( neck.x - 0.02, neck.y + 0.02, - 0.02, Math.PI - pose.cape, - 0.23, 0 ) ) );
	// 持刀臂 + 刀：转轴在肩（上身顶前侧，朝相机一侧），臂长 0.42，刀身 0.95
	const shoulder = new Vector3( 0.06, 0.18, 0.17 ).applyMatrix4( torso );
	parts.push( part( 0.42, 0.1, 0.1, C.cloth, at( shoulder.x, shoulder.y, 0.17, pose.sword, - 0.21, 0 ) ) );
	const hand = new Vector3( Math.cos( pose.sword ) * 0.42, Math.sin( pose.sword ) * 0.42, 0 ).add( shoulder );
	if ( ! ghost ) parts.push( part( 0.16, 0.05, 0.05, C.hilt, at( hand.x, hand.y, 0.2, pose.sword, 0.0, 0 ) ) );
	parts.push( part( 0.95, 0.06, 0.025, C.blade, at( hand.x, hand.y, 0.2, pose.sword, - 0.55, 0 ) ) );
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

/** 残影材质：平涂发光色阶，上身亮一档。uniform：k（强度 0..0.5，X08）、occl（正午的遮挡 0..1）、gain。 */
export function ghostMaterial( ramp = D7_RAMP ) {

	const U = { k: uniform( 0 ), occl: uniform( 0 ), gain: uniform( 1 ), ramp: rampUniforms( ramp ) };
	const m = premult( new MeshBasicNodeMaterial() );
	const y = positionLocal.y.div( HERO_HEIGHT ).clamp( 0, 1 );
	const l = U.k.mul( GHOST_GAIN ).mul( float( 0.62 ).add( y.mul( 0.5 ) ) );
	const pick = rampPick( l, U.ramp, { dither: PIXEL_STYLE.dither } );
	// 残影是光：亮度也跟着强度走（新的 ×1、快没了的 ×0.4），和色阶降档叠在一起，一个比一个暗
	m.colorNode = pick.color.mul( pick.on ).mul( U.gain ).mul( U.k.mul( GHOST_LIGHT[ 1 ] ).add( GHOST_LIGHT[ 0 ] ) );
	m.opacityNode = pick.on.mul( U.occl ).mul( U.k.mul( 2 ) );
	m.userData.u = U;
	m.name = 'vfx:d7-ghost';
	return m;

}

/** 残影亮度换算：强度 0.5 的新残影上身到色阶第 3 档（基色混暖），下身第 2 档；旧的一档档暗下去（自定）。 */
/** 被拒的一发：主弧宽度系数。 */
export const DENIED_SLASH_WIDTH = 0.3;
/** 被拒的一发：hit 事件里的震屏系数。 */
export const DENIED_SHAKE = 0.2;
export const GHOST_GAIN = 0.6;
/** 残影亮度随强度：a + b·k（k 0..0.5）：新残影 × 0.88、快没了的 × 0.28（GHOST_GAIN 0.72 / 1.3 时近景常规节奏每秒记 2 次闪光，实测）。 */
export const GHOST_LIGHT = Object.freeze( [ 0.28, 1.2 ] );

/** 刀光材质（圆环扇形网格，局部 xy 是刀光平面，弧心在原点）。uniform 见 crescentMaterial 里的 U。 */
export function crescentMaterial( ramp = D7_RAMP, S = SLASH ) {

	const U = {
		vh: uniform( 0 ), vt: uniform( 0 ), k: uniform( 0 ), cut: uniform( 0 ), // 主弧：头 / 尾（沿弧 0..1）、亮度、尾部断开
		evh: uniform( 0 ), evt: uniform( 0 ), ek: uniform( 0 ), // 回声弧
		glint: uniform( 0 ), hd: uniform( S.from ), // 刀尖高光强度、头的角度
		hot: uniform( 1 ), // 放行系数换算的亮度上限（被拒的一发只到中间那档）
		wk: uniform( 1 ), // 主弧宽度系数（被拒的一发收成细线）
		artPx: uniform( 1 ), occl: uniform( 0 ), gain: uniform( S.gain ), ramp: rampUniforms( ramp )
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
		return { on, d, vl };

	};

	const main = band( U.vh, U.vt, S.radius, U.wk.mul( S.width ) );
	// 外沿最亮、往里暗；靠头的一段比尾部亮；trail 段整体降档、尾部那截先断（cut）
	const lMain = main.on.mul( U.k ).mul( float( 1 ).sub( main.d.mul( 0.75 ) ) ).mul( float( 0.35 ).add( main.vl.mul( 0.65 ) ) )
		.sub( U.cut.mul( float( 1 ).sub( main.vl ) ).mul( 0.35 ) );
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
	m.colorNode = pick.color.mul( pick.on ).mul( U.gain );
	m.opacityNode = pick.on.mul( U.occl );
	m.userData.u = U;
	m.name = 'vfx:d7-crescent';
	return m;

}

/** 命中公告板的半边长（米）。 */
export const HIT_HALF = 0.7;
const SPARK_SLOTS = 15;

/** 命中材质：白主帧（十字 + 芯）+ 火花（每颗一段短线）。uniform：star（0..1 白主帧强度）、sparks[i] = { a: (x, y, dx, dy), b: (长度, 粗细美术像素, 亮度, 0) }。 */
export function hitMaterial( ramp = D7_RAMP ) {

	const U = {
		star: uniform( 0 ), artPx: uniform( 1 ), occl: uniform( 0 ), gain: uniform( 1 ), ramp: rampUniforms( ramp ),
		sparks: Array.from( { length: SPARK_SLOTS }, () => ( { a: uniform( new Vector4( 0, 0, 1, 0 ) ), b: uniform( new Vector4( 0, 1, 0, 0 ) ) } ) )
	};
	const m = premult( new SpriteNodeMaterial() );
	const p = uv().sub( 0.5 ).mul( HIT_HALF * 2 );
	const px = max( fwidth( p.x ), fwidth( p.y ) ).mul( U.artPx );
	// 白主帧：实心芯（半径 2.5 美术像素）+ 十字（臂长 8、粗 1.5）
	const rr = length( p );
	const core = step( rr, px.mul( 2.5 ) );
	const arm = px.mul( 8 ), thick = px.mul( 0.75 );
	const cross = max( step( abs( p.x ), arm ).mul( step( abs( p.y ), thick ) ), step( abs( p.y ), arm ).mul( step( abs( p.x ), thick ) ) );
	let l = max( core, cross.mul( 0.86 ) ).mul( U.star );
	for ( const { a: A, b: B } of U.sparks ) {

		const d = p.sub( A.xy );
		const along = dot( d, A.zw ), perp = dot( d, vec2( A.w.negate(), A.z ) );
		const seg = step( B.x.negate(), along ).mul( step( along, px.mul( 0.5 ) ) ).mul( step( abs( perp ), B.y.mul( px ).mul( 0.5 ) ) );
		l = max( l, seg.mul( B.z ) );

	}

	const pick = rampPick( l, U.ramp, { dither: PIXEL_STYLE.dither } );
	m.colorNode = pick.color.mul( pick.on ).mul( U.gain );
	m.opacityNode = pick.on.mul( U.occl );
	m.userData.u = U;
	m.name = 'vfx:d7-hit';
	return m;

}

/** 扬尘公告板半边长（米）与尘团数。 */
export const DUST_HALF = 0.34;
const DUST_BLOBS = 6;

/** 扬尘材质（真半透明，预乘）：几团圆尘横向推开、慢慢长大变淡，上半团受光亮一档。uniform：age01、alpha、色（暗 / 亮两档）、blobs[i] = (x, y, 半径, 0)。 */
export function dustMaterial() {

	const U = {
		age: uniform( 0 ), alpha: uniform( 0 ), lo: uniform( new Color( 0x4a5068 ) ), hi: uniform( new Color( 0x6a7088 ) ),
		blobs: Array.from( { length: DUST_BLOBS }, () => uniform( new Vector4( 0, 0, 0.1, 0 ) ) )
	};
	const m = premult( new SpriteNodeMaterial() );
	const p = uv().sub( 0.5 ).mul( DUST_HALF * 2 );
	let cov = float( 0 ), top = float( 0 );
	for ( const B of U.blobs ) {

		const d = p.sub( B.xy );
		const inside = step( length( d ), B.z );
		cov = max( cov, inside );
		top = max( top, inside.mul( step( B.z.mul( 0.25 ), d.y ) ) );

	}

	const a = cov.mul( U.alpha );
	const col = mix( U.lo, U.hi, top );
	m.colorNode = col.mul( a );
	m.opacityNode = a;
	m.userData.u = U;
	m.name = 'vfx:d7-dust';
	return m;

}

// ---- 实例 ----

export class DashSlashInstance extends VFXInstance {

	constructor( director, def ) {

		super( director, def );
		this.poseGeoms = buildPoseGeometries( HERO_COLORS, true );
		this.ghosts = [];
		for ( let i = 0; i < GHOST.max; i ++ ) {

			const g = this.addMesh( new Mesh( this.poseGeoms[ 2 ], ghostMaterial() ), 0 );
			g.renderOrder = RENDER_ORDER.body;
			this.ghosts.push( g );

		}

		const ringIn = SLASH.echo.radius - SLASH.echo.width - 0.03, ringOut = SLASH.radius + 0.04;
		const a0 = SLASH.to - 0.08, a1 = SLASH.from + 0.08;
		this.crescent = this.addMesh( new Mesh( new RingGeometry( ringIn, ringOut, 56, 1, a0, a1 - a0 ), crescentMaterial() ), 0 );
		this.crescent.renderOrder = RENDER_ORDER.core;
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
			const ang = base + ( back ? Math.PI : 0 ) + this.rng.range( - 1.05, 1.05 );
			this.sparkSeeds.push( { ang, speed: this.rng.range( 1.6, 3.6 ) * ( back ? 0.6 : 1 ), life: this.rng.range( 0.55, 1 ) * DASH.sparkLife, thick: this.rng.next() < 0.35 ? 2 : 1, delay: this.rng.range( 0, 0.03 ) } );

		}

		for ( let k = 0; k < 2; k ++ ) {

			const list = this.dustSeeds[ k ];
			list.length = 0;
			for ( let i = 0; i < DUST_BLOBS; i ++ ) list.push( { x: this.rng.range( - 0.14, 0.14 ), y: this.rng.range( - 0.08, 0.02 ), r: this.rng.range( 0.04, 0.075 ), vx: this.rng.range( - 0.5, 0.5 ) - ( k === 0 ? 0.35 : - 0.25 ), vy: this.rng.range( 0.05, 0.25 ) } );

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
		this.crescent.position.copy( this.to ).addScaledVector( this.dir, SLASH.center[ 0 ] * S ).addScaledVector( UP, SLASH.center[ 1 ] * S );
		this.crescent.position.addScaledVector( cam.clone().sub( this.crescent.position ).normalize(), 0.42 * S );
		this.hit.position.copy( this.hitPoint ).addScaledVector( cam.clone().sub( this.hitPoint ).normalize(), 0.45 * S );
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
		const lit = this.lit, occl = 0.62 * lit, deny = granted ? 1 : 0.3;
		const kf = granted ? this.flash : 0;
		this.posAt( t, this.heroPos );

		// 残影（X08）：冲刺段每 1/30 s 记一个（这一步角色所在的位置与姿势）
		if ( ts >= T.dash - 1e-9 && ts <= T.stop + 1e-9 && ts > this.lastRec + 1e-9 ) {

			this.lastRec = ts;
			const pos = this.posAt( ts, new Vector3() );
			const last = this.rec[ this.rec.length - 1 ];
			if ( ! last || last.pos.distanceTo( pos ) >= ghostGap( d.tier ) * S ) this.rec.push( { t: ts, pos, pose: poseAt( ts, this.windup ) } );

		}

		const cap = ghostCap( d.tier );
		const alive = this.rec.filter( ( r ) => ghostIntensity( ts - r.t ) > 0 && r.pos.distanceTo( this.heroPos ) >= ghostGap( d.tier ) * S );
		const show = alive.slice( - cap );
		let gLive = 0;
		for ( let i = 0; i < this.ghosts.length; i ++ ) {

			const g = this.ghosts[ i ], r = show[ i ];
			if ( ! r ) {

				g.visible = false;
				continue;

			}

			gLive ++;
			g.visible = true;
			g.geometry = this.poseGeoms[ r.pose ];
			g.position.copy( r.pos );
			g.quaternion.copy( this.yaw );
			g.scale.setScalar( S );
			const U = g.material.userData.u;
			U.k.value = ghostIntensity( ts - r.t ) * ( granted ? 1 : 0.5 );
			U.occl.value = 0.35 * lit * deny; // 残影是光：正午只遮一点点（遮多了深色残影在亮地上一个个蹦出来，就是闪光）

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
		CU.ek.value = granted ? se.k : 0;
		CU.hd.value = st.head;
		const gt = ts - T.slash - SLASH.glint.from;
		CU.glint.value = gt >= 0 && gt < SLASH.glint.life ? kf * ( 1 - gt / SLASH.glint.life * 0.4 ) : 0;
		// 被拒：主弧收成细线（宽 × 0.3）、到第 1 档为止、暗一半，读得出「挥了一刀」，但不再是一块亮面
		CU.hot.value = granted ? 0.5 + 0.5 * kf : 0.3;
		CU.wk.value = granted ? 1 : DENIED_SLASH_WIDTH;
		CU.gain.value = SLASH.gain * ( granted ? 1 : 0.5 );
		CU.artPx.value = artPx;
		// 正午只遮一点（0.3）：刀光叠在亮地上是「加亮」，不会比地面暗 —— 遮得多时内沿的暗档比地面暗，和角色停步那一帧一起往暗跳，近景正午偶尔一秒记 2 次闪光（实测）
		CU.occl.value = 0.3 * lit * deny;
		this.crescent.visible = st.k > 0 && st.phase !== 'done' && st.phase !== 'idle';

		// 命中：挥完那一刻发 hit 事件（顿帧 / 震屏只是建议值，执行归 game-hit-feel）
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
			const age = sa - sd.delay;
			if ( i >= nSpark || ! sd || age < 0 || age >= sd.life ) {

				B.z = 0;
				continue;

			}

			sparkLive ++;
			const x = age / sd.life;
			const vx = Math.cos( sd.ang ) * sd.speed, vy = Math.sin( sd.ang ) * sd.speed;
			const drag = ( 1 - Math.exp( - 5 * age ) ) / 5;
			const px = vx * drag, py = vy * drag - 2.2 * age * age;
			const cvx = vx * Math.exp( - 5 * age ), cvy = vy * Math.exp( - 5 * age ) - 4.4 * age;
			const sp = Math.hypot( cvx, cvy ) || 1;
			A.set( px, py, cvx / sp, cvy / sp );
			B.set( Math.min( 0.18, 0.02 + sp * 0.045 ), sd.thick, ( granted ? 1 - 0.85 * x : 0.4 * ( 1 - x ) ) * ( 0.55 + 0.45 * kf ), 0 );

		}

		this.sparkLive = sparkLive;
		HU.artPx.value = artPx;
		HU.occl.value = occl * deny;
		this.hit.visible = HU.star.value > 0 || sparkLive > 0;

		// 扬尘：起步那一下（冲刺开始）、刹停那一下（冲刺结束）
		const lo = new Color( 0x4a5068 ).lerp( new Color( 0x8a8170 ), lit ), hi = new Color( 0x6a7088 ).lerp( new Color( 0xb4ab98 ), lit );
		for ( let k = 0; k < 2; k ++ ) {

			const s = this.dust[ k ], U = s.material.userData.u;
			const age = ts - ( k === 0 ? T.dash : T.stop );
			if ( age < 0 || age >= DASH.dustLife ) {

				s.visible = false;
				continue;

			}

			const x = age / DASH.dustLife;
			s.visible = true;
			U.age.value = x;
			U.alpha.value = 0.42 * Math.pow( 1 - x, 1.4 ) * ( k === 0 ? 1 : 0.8 );
			U.lo.value.copy( lo );
			U.hi.value.copy( hi );
			const sign = this.flipDust();
			this.dustSeeds[ k ].forEach( ( b, i ) => {

				const grow = 1 + 1.6 * Math.sqrt( x );
				U.blobs[ i ].value.set( ( b.x + b.vx * age * sign ) , Math.min( DUST_HALF - b.r * grow, b.y + b.vy * age ), Math.min( b.r * grow, DUST_HALF * 0.5 ), 0 );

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
			t: +this.t.toFixed( 4 ), flash: this.flash, lit: +this.lit.toFixed( 3 ), ghosts: this.ghostsLive, recorded: this.rec.length,
			sparks: this.sparkLive, star: this.hit.material.userData.u.star.value, crescent: this.crescent.visible, hitSent: this.hitSent,
			times: Object.assign( {}, this.T )
		};

	}

	dispose() {

		for ( const g of this.ghosts ) g.geometry = this.poseGeoms[ 0 ];
		super.dispose();
		for ( const g of this.poseGeoms ) g.dispose();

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
