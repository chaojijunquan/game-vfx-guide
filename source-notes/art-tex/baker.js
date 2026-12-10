'use strict';
// 自有序列帧烘焙器（ART-TEX 阶段 1 原型）。WebGL2，不引第三方库。
//   模拟：N³ 体素的欧拉流体，体素按片平铺在一张 2D 半浮点贴图里。每个子步：
//         平流（速度半拉格朗日；标量 MacCormack + 限幅）→ 旋度 → 外力（涡度约束、浮力、湍流、燃烧放热 / 出烟 / 膨胀、冷却）
//         → 散度 → 压力（多重网格 V 循环）→ 投影。标量四个通道：烟密度、温度、燃料、「染料」（一份跟着流场走的高频噪声，渲染时调制密度和火的亮度）。
//   渲染：正交相机沿 -z 逐步积分（发光 + 吸收 + 单次散射）。自阴影来自朝主光预积分的光学厚度体（另有朝上的天光遮蔽、周围火光给烟的暖光）。
//         火的颜色 = 黑体色带（暗红 → 红橙 → 橙 → 黄橙）× 强度，再过 1 − exp(−x) 的曝光曲线（越亮越偏黄白）。
//   循环：两份一模一样的模拟，一份超前一整圈，把两份的标量场按 cos / sin 权重混起来再着色（混的是温度场，不是两张图）。
//   输出：线性、预乘 alpha 的 float32 帧，由 bake.py 做 sRGB 编码、抖动、量化、拼图集和降档。
// 四套预设在 PRESETS；数值参数可以写成 [[u, v], ...] 的折线（u = 归一化时间 0..1）。

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform int uN;
uniform int uTX;
ivec3 voxelOf( ivec2 px ) { int tx = px.x / uN, ty = px.y / uN; return ivec3( px.x - tx * uN, px.y - ty * uN, ty * uTX + tx ); }
ivec2 pixelOf( ivec3 c ) { return ivec2( c.x + ( c.z % uTX ) * uN, c.y + ( c.z / uTX ) * uN ); }
bool inGrid( ivec3 c ) { return all( greaterThanEqual( c, ivec3( 0 ) ) ) && all( lessThan( c, ivec3( uN ) ) ); }
vec4 fetchC( sampler2D t, ivec3 c ) { return texelFetch( t, pixelOf( clamp( c, ivec3( 0 ), ivec3( uN - 1 ) ) ), 0 ); }
// 体素空间三线性采样（体素中心在 整数 + 0.5）；xy 夹在片内，不串到相邻的片
vec4 tri( sampler2D t, vec3 p ) {
	float Nf = float( uN );
	p = clamp( p, vec3( 0.5 ), vec3( Nf - 0.5 ) );
	float z = p.z - 0.5, k0 = floor( z ), f = z - k0, k1 = min( k0 + 1.0, Nf - 1.0 );
	vec2 ts = vec2( textureSize( t, 0 ) ), tx = vec2( float( uTX ) );
	vec2 o0 = vec2( mod( k0, tx.x ), floor( k0 / tx.x ) ) * Nf, o1 = vec2( mod( k1, tx.x ), floor( k1 / tx.x ) ) * Nf;
	return mix( textureLod( t, ( o0 + p.xy ) / ts, 0.0 ), textureLod( t, ( o1 + p.xy ) / ts, 0.0 ), f );
}
bool inside( vec3 p ) { return all( greaterThanEqual( p, vec3( 0.0 ) ) ) && all( lessThanEqual( p, vec3( float( uN ) ) ) ); }
uvec3 pcg3d( uvec3 v ) {
	v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
	v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v;
}
float h1( ivec3 p, int seed ) { return float( pcg3d( uvec3( p + ivec3( seed * 131, seed * 31, seed * 57 ) + 1048576 ) ).x >> 8u ) * ( 1.0 / 16777216.0 ); }
float vnoise( vec3 x, int seed ) {
	ivec3 i = ivec3( floor( x ) ); vec3 f = fract( x ); vec3 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	float a = mix( h1( i, seed ), h1( i + ivec3( 1, 0, 0 ), seed ), u.x ), b = mix( h1( i + ivec3( 0, 1, 0 ), seed ), h1( i + ivec3( 1, 1, 0 ), seed ), u.x );
	float c = mix( h1( i + ivec3( 0, 0, 1 ), seed ), h1( i + ivec3( 1, 0, 1 ), seed ), u.x ), d = mix( h1( i + ivec3( 0, 1, 1 ), seed ), h1( i + ivec3( 1, 1, 1 ), seed ), u.x );
	return mix( mix( a, b, u.y ), mix( c, d, u.y ), u.z );
}
float fbm( vec3 x, int seed, int oct ) {
	float a = 0.5, s = 0.0, w = 0.0;
	for ( int i = 0; i < oct; i ++ ) { s += a * vnoise( x, seed + i * 17 ); w += a; x = x * 2.03 + vec3( 11.3, 5.7, 7.9 ); a *= 0.5; }
	return s / w;
}
vec3 fbm3( vec3 x, int seed, int oct ) { return vec3( fbm( x, seed, oct ), fbm( x + 17.1, seed + 101, oct ), fbm( x - 9.7, seed + 202, oct ) ) * 2.0 - 1.0; }
`;

const VS = `#version 300 es
void main() { vec2 p = vec2( float( ( gl_VertexID << 1 ) & 2 ), float( gl_VertexID & 2 ) ); gl_Position = vec4( p * 2.0 - 1.0, 0.0, 1.0 ); }`;

const FS_INIT = ( P ) => COMMON + `
uniform float uSeed, uDyeFreq;
layout( location = 0 ) out vec4 oV; layout( location = 1 ) out vec4 oS;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); oV = vec4( 0.0 ); oS = vec4( 0.0 ); if ( c.z >= uN ) return;
	float Nf = float( uN ); vec3 q = ( vec3( c ) + 0.5 ) / Nf; vec3 v = vec3( 0.0 ); vec4 s = vec4( 0.0 );
	${P.glslInit || ''}
	s.a = fbm( q * uDyeFreq + uSeed * 1.7, 91, 3 );
	oV = vec4( v * Nf, 0.0 ); oS = s;
}`;

// 平流（速度 + 标量），RK2 回溯。出界：开放边界带进来的是空的（标量 0）；地面（uFloor）是实心，夹在域内。
const FS_ADVECT = COMMON + `
uniform sampler2D uV, uS; uniform float uDt; uniform vec4 uDiss; uniform int uFloor;
layout( location = 0 ) out vec4 oV; layout( location = 1 ) out vec4 oS;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); oV = vec4( 0.0 ); oS = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec3 p = vec3( c ) + 0.5; vec3 v = texelFetch( uV, ivec2( gl_FragCoord.xy ), 0 ).xyz;
	vec3 vm = tri( uV, p - 0.5 * uDt * v ).xyz; vec3 pb = p - uDt * vm;
	if ( uFloor == 1 ) pb.y = max( pb.y, 0.5 );
	float open = inside( pb ) ? 1.0 : 0.0;
	oV = vec4( tri( uV, pb ).xyz, 0.0 );
	oS = tri( uS, pb ) * uDiss * open;
}`;

// MacCormack 第二步：把平流后的标量按 +dt 推回去
const FS_ADVBACK = COMMON + `
uniform sampler2D uV, uS; uniform float uDt; out vec4 o;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec3 p = vec3( c ) + 0.5; vec3 v = texelFetch( uV, ivec2( gl_FragCoord.xy ), 0 ).xyz;
	vec3 vm = tri( uV, p + 0.5 * uDt * v ).xyz;
	o = tri( uS, p + uDt * vm );
}`;

// MacCormack 第三步：修正 + 限幅（uS 旧场，uSh 平流后的，uSt 推回去的）
const FS_ADVFIX = COMMON + `
uniform sampler2D uV, uS, uSh, uSt; uniform float uDt; uniform vec4 uDiss; uniform int uFloor; out vec4 o;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec3 p = vec3( c ) + 0.5; vec3 v = texelFetch( uV, ivec2( gl_FragCoord.xy ), 0 ).xyz;
	vec3 vm = tri( uV, p - 0.5 * uDt * v ).xyz; vec3 pb = p - uDt * vm;
	if ( uFloor == 1 ) pb.y = max( pb.y, 0.5 );
	float open = inside( pb ) ? 1.0 : 0.0;
	vec4 sh = texelFetch( uSh, ivec2( gl_FragCoord.xy ), 0 );
	vec4 r = sh + 0.5 * ( texelFetch( uS, ivec2( gl_FragCoord.xy ), 0 ) - texelFetch( uSt, ivec2( gl_FragCoord.xy ), 0 ) );
	ivec3 i0 = ivec3( floor( clamp( pb, vec3( 0.5 ), vec3( float( uN ) - 0.5 ) ) - 0.5 ) ); vec4 mn = vec4( 1e9 ), mx = vec4( - 1e9 );
	for ( int k = 0; k < 8; k ++ ) { vec4 q = fetchC( uS, i0 + ivec3( k & 1, ( k >> 1 ) & 1, ( k >> 2 ) & 1 ) ); mn = min( mn, q ); mx = max( mx, q ); }
	o = clamp( r, mn, mx ) * uDiss * open;
}`;

const FS_CURL = COMMON + `
uniform sampler2D uV; out vec4 o;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec3 xr = fetchC( uV, c + ivec3( 1, 0, 0 ) ).xyz, xl = fetchC( uV, c - ivec3( 1, 0, 0 ) ).xyz;
	vec3 yr = fetchC( uV, c + ivec3( 0, 1, 0 ) ).xyz, yl = fetchC( uV, c - ivec3( 0, 1, 0 ) ).xyz;
	vec3 zr = fetchC( uV, c + ivec3( 0, 0, 1 ) ).xyz, zl = fetchC( uV, c - ivec3( 0, 0, 1 ) ).xyz;
	vec3 w = 0.5 * vec3( ( yr.z - yl.z ) - ( zr.y - zl.y ), ( zr.x - zl.x ) - ( xr.z - xl.z ), ( xr.y - xl.y ) - ( yr.x - yl.x ) );
	o = vec4( w, length( w ) );
}`;

// 外力 + 燃烧 + 源。速度单位：体素 / 秒；参数里的长度都按「域边长 = 1」给，着色器里乘 N。oV.w 带散度源（膨胀）。
const FS_FORCE = ( P ) => COMMON + `
uniform sampler2D uV, uS, uC; uniform float uDt, uT, uU, uSeed; uniform int uFloor;
uniform float uConf, uBuoyT, uBuoyS, uCool1, uCool4, uCoolDye, uDiffT, uDiffS, uTurbAmp, uTurbFreq, uTurbDrift, uDamp, uBurn, uHeat, uSoot, uExpand, uVmax;
uniform vec2 uIgn;
layout( location = 0 ) out vec4 oV; layout( location = 1 ) out vec4 oS;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); oV = vec4( 0.0 ); oS = vec4( 0.0 ); if ( c.z >= uN ) return;
	float Nf = float( uN ); vec3 q = ( vec3( c ) + 0.5 ) / Nf; float t = uT, dt = uDt, u = uU;
	vec3 v = texelFetch( uV, ivec2( gl_FragCoord.xy ), 0 ).xyz; vec4 s = texelFetch( uS, ivec2( gl_FragCoord.xy ), 0 );
	// 涡度约束
	vec4 w = texelFetch( uC, ivec2( gl_FragCoord.xy ), 0 );
	vec3 eta = 0.5 * vec3( fetchC( uC, c + ivec3( 1, 0, 0 ) ).w - fetchC( uC, c - ivec3( 1, 0, 0 ) ).w,
		fetchC( uC, c + ivec3( 0, 1, 0 ) ).w - fetchC( uC, c - ivec3( 0, 1, 0 ) ).w, fetchC( uC, c + ivec3( 0, 0, 1 ) ).w - fetchC( uC, c - ivec3( 0, 0, 1 ) ).w );
	float el = length( eta ); if ( el > 1e-5 ) v += dt * uConf * cross( eta / el, w.xyz );
	// 热扩散（和一点烟的扩散）：MacCormack 平流把锋面保得很陡，火的轮廓在图集里会是一级一级的硬边；扩散把它抹成几个体素宽的渐变，也给火团一层凉一点的外皮
	if ( uDiffT > 0.0 || uDiffS > 0.0 ) {
		vec4 lap = fetchC( uS, c + ivec3( 1, 0, 0 ) ) + fetchC( uS, c - ivec3( 1, 0, 0 ) ) + fetchC( uS, c + ivec3( 0, 1, 0 ) ) + fetchC( uS, c - ivec3( 0, 1, 0 ) )
			+ fetchC( uS, c + ivec3( 0, 0, 1 ) ) + fetchC( uS, c - ivec3( 0, 0, 1 ) ) - 6.0 * s;
		s.g += uDiffT * lap.g; s.r += uDiffS * lap.r;
	}
	// 燃烧：燃料在够热的地方烧掉，放热、出烟、膨胀
	float ign = smoothstep( uIgn.x, uIgn.y, s.g ); float db = s.b * ( 1.0 - exp( - uBurn * ign * dt ) );
	s.b -= db; s.g += uHeat * db; s.r += uSoot * db; float phi = uExpand * db / dt;
	// 冷却（线性 + 四次方：越热凉得越快，暗红的余温拖得久）
	// 冷却快慢跟着「染料」起伏：染料随流场走，所以凉得快的是一团一团跟着翻的，不是钉在空间里的花纹
	float cd = clamp( 1.0 + uCoolDye * ( s.a * 2.0 - 1.0 ) * 2.2, 0.15, 3.0 );
	s.g = max( 0.0, s.g - dt * cd * ( uCool1 * s.g + uCool4 * s.g * s.g * s.g * s.g ) );
	// 浮力
	v.y += dt * Nf * ( uBuoyT * s.g - uBuoyS * s.r );
	// 湍流：只搅有东西的地方
	float body = smoothstep( 0.0, 0.08, s.r + s.g + s.b );
	if ( uTurbAmp > 0.0 && body > 0.0 ) v += dt * Nf * uTurbAmp * body * fbm3( q * uTurbFreq + vec3( uSeed, - t * uTurbDrift, t * uTurbDrift * 0.37 ), 41, 2 );
	${P.glslSrc || ''}
	v *= exp( - uDamp * dt );
	float vl = length( v ), vmax = uVmax * Nf; if ( vl > vmax ) v *= vmax / vl;
	if ( uFloor == 1 && c.y == 0 ) v.y = max( v.y, 0.0 );
	oV = vec4( v, phi ); oS = max( s, vec4( 0.0 ) );
}`;

const NB = `
uniform int uFloor;
vec3 velNb( sampler2D t, ivec3 c, ivec3 d, vec3 self ) { ivec3 n = c + d; if ( inGrid( n ) ) return texelFetch( t, pixelOf( n ), 0 ).xyz;
	if ( uFloor == 1 && n.y < 0 ) return vec3( self.x, - self.y, self.z ); return self; }
float prNb( sampler2D t, ivec3 c, ivec3 d, float self ) { ivec3 n = c + d; if ( inGrid( n ) ) return texelFetch( t, pixelOf( n ), 0 ).r;
	if ( uFloor == 1 && n.y < 0 ) return self; return 0.0; }
`;

const FS_DIV = COMMON + NB + `
uniform sampler2D uV, uP; out vec4 o;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec4 v = texelFetch( uV, ivec2( gl_FragCoord.xy ), 0 );
	float d = 0.5 * ( velNb( uV, c, ivec3( 1, 0, 0 ), v.xyz ).x - velNb( uV, c, ivec3( - 1, 0, 0 ), v.xyz ).x
		+ velNb( uV, c, ivec3( 0, 1, 0 ), v.xyz ).y - velNb( uV, c, ivec3( 0, - 1, 0 ), v.xyz ).y
		+ velNb( uV, c, ivec3( 0, 0, 1 ), v.xyz ).z - velNb( uV, c, ivec3( 0, 0, - 1 ), v.xyz ).z ) - v.w;
	o = vec4( texelFetch( uP, ivec2( gl_FragCoord.xy ), 0 ).r, d, 0.0, 0.0 );
}`;

// 压力：多重网格 V 循环。每层一对贴图（r = 解，g = 右端项）；方程 (Σ邻 − 6p) / h² = f。
const FS_SMOOTH = COMMON + NB + `
uniform sampler2D uP; uniform float uH2, uOmega; out vec4 o;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec4 p = texelFetch( uP, ivec2( gl_FragCoord.xy ), 0 );
	float s = prNb( uP, c, ivec3( 1, 0, 0 ), p.r ) + prNb( uP, c, ivec3( - 1, 0, 0 ), p.r ) + prNb( uP, c, ivec3( 0, 1, 0 ), p.r )
		+ prNb( uP, c, ivec3( 0, - 1, 0 ), p.r ) + prNb( uP, c, ivec3( 0, 0, 1 ), p.r ) + prNb( uP, c, ivec3( 0, 0, - 1 ), p.r );
	o = vec4( mix( p.r, ( s - uH2 * p.g ) / 6.0, uOmega ), p.g, 0.0, 0.0 );
}`;

// 细层残差 → 粗层右端项（8 个子格平均），粗层的解清零。输出在粗层（uN / uTX 是粗层的），细层布局用 uNf / uTXf。
const FS_RESTRICT = COMMON + `
uniform sampler2D uP; uniform int uNf, uTXf, uFloor; uniform float uH2f; out vec4 o;
ivec2 pixF( ivec3 c ) { return ivec2( c.x + ( c.z % uTXf ) * uNf, c.y + ( c.z / uTXf ) * uNf ); }
float pF( ivec3 n, float self ) { if ( all( greaterThanEqual( n, ivec3( 0 ) ) ) && all( lessThan( n, ivec3( uNf ) ) ) ) return texelFetch( uP, pixF( n ), 0 ).r;
	if ( uFloor == 1 && n.y < 0 ) return self; return 0.0; }
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	float acc = 0.0;
	for ( int k = 0; k < 8; k ++ ) {
		ivec3 f = c * 2 + ivec3( k & 1, ( k >> 1 ) & 1, ( k >> 2 ) & 1 ); vec4 p = texelFetch( uP, pixF( f ), 0 );
		float s = pF( f + ivec3( 1, 0, 0 ), p.r ) + pF( f - ivec3( 1, 0, 0 ), p.r ) + pF( f + ivec3( 0, 1, 0 ), p.r ) + pF( f - ivec3( 0, 1, 0 ), p.r )
			+ pF( f + ivec3( 0, 0, 1 ), p.r ) + pF( f - ivec3( 0, 0, 1 ), p.r );
		acc += p.g - ( s - 6.0 * p.r ) / uH2f;
	}
	o = vec4( 0.0, acc / 8.0, 0.0, 0.0 );
}`;

// 粗层的修正量加回细层（三线性插值）。输出在细层，粗层布局用 uNc / uTXc。
const FS_PROLONG = COMMON + `
uniform sampler2D uP, uPc; uniform int uNc, uTXc, uFloor; out vec4 o;
float eC( ivec3 n ) { if ( uFloor == 1 ) n.y = max( n.y, 0 );
	if ( any( lessThan( n, ivec3( 0 ) ) ) || any( greaterThanEqual( n, ivec3( uNc ) ) ) ) return 0.0;
	return texelFetch( uPc, ivec2( n.x + ( n.z % uTXc ) * uNc, n.y + ( n.z / uTXc ) * uNc ), 0 ).r; }
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec4 p = texelFetch( uP, ivec2( gl_FragCoord.xy ), 0 );
	vec3 x = ( vec3( c ) + 0.5 ) * 0.5 - 0.5; ivec3 i = ivec3( floor( x ) ); vec3 f = x - vec3( i ); float e = 0.0;
	for ( int k = 0; k < 8; k ++ ) { ivec3 d = ivec3( k & 1, ( k >> 1 ) & 1, ( k >> 2 ) & 1 ); vec3 w = mix( 1.0 - f, f, vec3( d ) ); e += w.x * w.y * w.z * eC( i + d ); }
	o = vec4( p.r + e, p.g, 0.0, 0.0 );
}`;

const FS_PROJECT = COMMON + NB + `
uniform sampler2D uV, uP; out vec4 o;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	vec3 v = texelFetch( uV, ivec2( gl_FragCoord.xy ), 0 ).xyz; float p = texelFetch( uP, ivec2( gl_FragCoord.xy ), 0 ).r;
	v -= 0.5 * vec3( prNb( uP, c, ivec3( 1, 0, 0 ), p ) - prNb( uP, c, ivec3( - 1, 0, 0 ), p ), prNb( uP, c, ivec3( 0, 1, 0 ), p ) - prNb( uP, c, ivec3( 0, - 1, 0 ), p ),
		prNb( uP, c, ivec3( 0, 0, 1 ), p ) - prNb( uP, c, ivec3( 0, 0, - 1 ), p ) );
	if ( uFloor == 1 && c.y == 0 ) v.y = max( v.y, 0.0 );
	o = vec4( v, 0.0 );
}`;

// 渲染用的公共部分：消光、火的强度
const SHADE = `
uniform float uKs, uKf, uFade, uFireLo, uFireHi, uFirePow, uHotClear, uHotLo, uHotHi, uDetail, uErode;
float fireI( float T ) { return pow( smoothstep( uFireLo, uFireHi, T ), uFirePow ); }
// 烟的有效密度：够热的地方碳粒在发光、不挡光，随冷却显成烟
// 密度先被「染料」调制（跟着流场走的细丝），再减掉一个随染料起伏的量（侵蚀：薄的地方先没，收尾是散成丝、不是整体变淡）
float smokeOf( vec4 s ) {
	float r = s.r * clamp( 1.0 + uDetail * clamp( s.a * 2.0 - 1.0, - 1.0, 1.0 ) * 2.2, 0.0, 2.0 );
	r = max( 0.0, r - uErode * ( 0.5 + s.a ) );
	return r * ( 1.0 - uHotClear * smoothstep( uHotLo, uHotHi, s.g ) );
}
float extOf( vec4 s ) { return ( uKs * smokeOf( s ) + uKf * fireI( s.g ) ) * uFade; }
// 场级混合：循环图集把「超前一圈」和「当前」两份模拟的标量场按权重混起来再着色（不是混两张图）
uniform sampler2D uS2; uniform vec2 uMix;
vec4 mixS( sampler2D a, vec3 p ) { vec4 r = tri( a, p ); if ( uMix.y > 0.0 ) r = r * uMix.x + tri( uS2, p ) * uMix.y; return r; }
`;

// 光学厚度体：r 朝主光、g 朝上（天光遮蔽）、b 周围火光（给烟打暖光）
const FS_SHADOW = COMMON + SHADE + `
uniform sampler2D uS; uniform vec3 uLdir; uniform float uFireLit; out vec4 o;
void main() {
	ivec3 c = voxelOf( ivec2( gl_FragCoord.xy ) ); o = vec4( 0.0 ); if ( c.z >= uN ) return;
	float Nf = float( uN ); vec3 p = vec3( c ) + 0.5;
	float tau = 0.0, sl = 1.0; vec3 q = p;
	for ( int i = 0; i < 40; i ++ ) { q += uLdir * sl; if ( ! inside( q ) ) break; tau += extOf( mixS( uS, q ) ) * sl; sl *= 1.06; }
	float tup = 0.0; sl = 1.5; q = p;
	for ( int i = 0; i < 14; i ++ ) { q += vec3( 0.0, 1.0, 0.0 ) * sl; if ( ! inside( q ) ) break; tup += extOf( mixS( uS, q ) ) * sl; sl *= 1.2; }
	float fl = 0.0;
	if ( uFireLit > 0.0 ) {
		for ( int i = 0; i < 14; i ++ ) {
			vec3 d = i < 6 ? vec3( i == 0 ? 1.0 : ( i == 1 ? - 1.0 : 0.0 ), i == 2 ? 1.0 : ( i == 3 ? - 1.0 : 0.0 ), i == 4 ? 1.0 : ( i == 5 ? - 1.0 : 0.0 ) )
				: normalize( vec3( ( ( i - 6 ) & 1 ) == 0 ? 1.0 : - 1.0, ( ( i - 6 ) & 2 ) == 0 ? 1.0 : - 1.0, ( ( i - 6 ) & 4 ) == 0 ? 1.0 : - 1.0 ) );
			fl += fireI( mixS( uS, p + d * 0.035 * Nf ).g ) + 0.6 * fireI( mixS( uS, p + d * 0.09 * Nf ).g ) + 0.3 * fireI( mixS( uS, p + d * 0.17 * Nf ).g );
		}
		fl /= 14.0 * 1.9;
	}
	o = vec4( tau / Nf, tup / Nf, fl, 0.0 );
}`;

// 出图：正交相机沿 -z 从前往后逐步积分。输出线性、预乘 alpha。
const FS_RENDER = COMMON + SHADE + `
uniform sampler2D uS, uL; uniform float uRes, uGain, uFireLit, uMs, uDetailFire, uSeed, uT, uFloorFade, uWin; uniform vec4 uView; uniform int uSteps;
uniform vec3 uAlb, uSun, uAmbT, uAmbB, uFireC0, uFireC1, uFireC2, uFireC3, uFireLitC; uniform float uWhite, uWhiteLo, uWhiteHi;
out vec4 o;
vec3 fireRGB( float T ) {
	float x = clamp( ( T - uFireLo ) / max( 1e-4, uFireHi - uFireLo ), 0.0, 1.0 );
	vec3 c = mix( uFireC0, uFireC1, smoothstep( 0.0, 0.33, x ) ); c = mix( c, uFireC2, smoothstep( 0.33, 0.66, x ) ); c = mix( c, uFireC3, smoothstep( 0.66, 1.0, x ) );
	// 白热核：温度超过色带顶端之后再往上，颜色往白走、再亮一截（只有刚炸开的头几帧够得着）
	float wh = uWhite * smoothstep( uWhiteLo, uWhiteHi, T );
	return ( c + vec3( 0.0, 0.3, 0.55 ) * wh ) * pow( x, uFirePow ) * ( 1.0 + 1.5 * wh );
}
void main() {
	vec2 xy = ( gl_FragCoord.xy / uRes - uView.xy ) / uView.zw; o = vec4( 0.0 );
	if ( any( lessThan( xy, vec2( 0.0 ) ) ) || any( greaterThan( xy, vec2( 1.0 ) ) ) ) return;
	float Nf = float( uN ), dz = Nf / float( uSteps ), tr = 1.0; vec3 acc = vec3( 0.0 );
	// 靠近格子边的地方柔和收掉（兜底：正常情况下云团不该碰到边）
	float win = uWin > 0.0 ? smoothstep( 0.0, uWin, min( min( xy.x, 1.0 - xy.x ), min( 1.0 - xy.y, uFloorFade > 0.0 ? 1.0 : xy.y ) ) ) : 1.0;
	for ( int i = 0; i < uSteps; i ++ ) {
		vec3 p = vec3( xy * Nf, Nf - ( float( i ) + 0.5 ) * dz );
		vec4 s = mixS( uS, p );
		float dye = clamp( s.a * 2.0 - 1.0, - 1.0, 1.0 ) * 2.2;
		float rho = smokeOf( s ) * uFade * win, fi = fireI( s.g ) * uFade * win * clamp( 1.0 + uDetailFire * dye, 0.0, 2.0 );
		if ( uFloorFade > 0.0 ) { float ff = smoothstep( 0.0, uFloorFade, p.y / Nf ); rho *= ff; fi *= ff; }
		float es = uKs * rho, ef = uKf * fi, ext = ( es + ef ) / Nf;
		if ( ext > 1e-6 || fi > 1e-5 ) {
			vec4 L = tri( uL, p );
			float sh = max( exp( - L.r ), uMs * exp( - 0.25 * L.r ) );
			vec3 scat = uAlb * ( uSun * sh + uAmbT * exp( - 0.6 * L.g ) + uAmbB + uFireLitC * uFireLit * L.b );
			float a = 1.0 - exp( - ext * dz );
			acc += tr * ( scat * a * ( es / max( 1e-6, es + ef ) ) + fireRGB( s.g ) * ( fi / max( 1e-5, fireI( s.g ) ) ) * uGain * dz / Nf );
			tr *= 1.0 - a;
			if ( tr < 0.003 ) { tr = 0.0; break; }
		}
	}
	o = vec4( acc, 1.0 - tr );
}`;

// 超采样合并（盒式）+ 色调映射。仍是线性、预乘。
const FS_RESOLVE = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uSrc; uniform int uSS; uniform float uTone, uExposure, uEdge, uAlphaLum; uniform int uPx; out vec4 o;
void main() {
	ivec2 b = ivec2( gl_FragCoord.xy ) * uSS; vec4 c = vec4( 0.0 );
	for ( int y = 0; y < uSS; y ++ ) for ( int x = 0; x < uSS; x ++ ) c += texelFetch( uSrc, b + ivec2( x, y ), 0 );
	c /= float( uSS * uSS );
	vec3 rgb = c.rgb * uExposure; if ( uTone > 0.5 ) rgb = 1.0 - exp( - rgb );
	// 格子边上留一圈零：邻帧之间双线性采样不串色
	vec2 e = min( gl_FragCoord.xy, float( uPx ) - gl_FragCoord.xy ); float k = smoothstep( 1.0, 1.0 + uEdge, min( e.x, e.y ) );
	float a = c.a; if ( uAlphaLum > 0.0 ) a = max( a, 1.0 - exp( - uAlphaLum * max( rgb.r, max( rgb.g, rgb.b ) ) ) );
	o = vec4( rgb, a ) * k;
}`;

const PRESETS = {};

// ---- 烟团（一次性）：一团带初速的热烟，翻卷上升、变淡 ----
PRESETS.smoke = {
	N: 192, TX: 16, frames: 64, fps: 30, sub: 3, warm: 0, vcycles: 3, floor: 0,
	glslInit: `
		vec3 c0 = vec3( 0.5, 0.40, 0.5 ); vec3 d = q - c0; float r = length( d * vec3( 1.0, 1.1, 1.0 ) );
		float n = fbm( q * 6.0 + uSeed, 11, 4 ); float R = 0.165 * ( 0.5 + 1.0 * n );
		float m = smoothstep( R, R * 0.45, r );
		s = vec4( m, m, 0.0, 0.0 );
		vec3 dir = r > 1e-4 ? normalize( d ) : vec3( 0.0, 1.0, 0.0 );
		v = ( dir * 1.9 * ( 0.3 + 1.4 * fbm( q * 5.0 - uSeed, 23, 3 ) ) + fbm3( q * 7.0 + uSeed, 31, 3 ) * 1.8 ) * m;`,
	glslSrc: `phi += 16.0 * s.r * exp( - t * 20.0 );`,
	conf: 18.0, buoyT: 0.45, buoyS: 0.0, cool1: 1.1, cool4: 0.0, turbAmp: [ [ 0, 4.0 ], [ 0.15, 1.6 ], [ 1, 0.6 ] ], turbFreq: 13.0, turbDrift: 0.6,
	damp: [ [ 0, 0.4 ], [ 0.3, 1.2 ], [ 1, 1.4 ] ], burn: 0, heat: 0, soot: 0, expand: 0, ign: [ 0.2, 0.4 ], vmax: 5.0,
	diss: [ [ 0, 0.05 ], [ 0.45, 0.4 ], [ 1, 1.8 ] ], dissT: 0, dissF: 0,
	ks: 34.0, kf: 0.0, fade: [ [ 0, 1 ], [ 0.82, 1 ], [ 0.99, 0 ] ], erode: [ [ 0, 0 ], [ 0.5, 0 ], [ 1, 0.07 ] ], fireLo: 0.2, fireHi: 1.2, firePow: 1.5, gain: 0.0, fireLit: 0.0, ms: 0.5,
	alb: [ 0.5, 0.5, 0.5 ], sun: [ 1.15, 1.15, 1.15 ], ambT: [ 0.26, 0.26, 0.26 ], ambB: [ 0.06, 0.06, 0.06 ], fireLitC: [ 0, 0, 0 ],
	fireC: [ [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ] ],
	ldir: [ - 0.55, 0.72, 0.42 ], view: [ 0.06, 0.07, 0.88, 0.88 ], tone: 0, exposure: 1.0, detail: 0.35, detailFreq: 26.0
};

// 黑体色带（线性）：暗红 → 红橙 → 橙 → 黄橙。再往上的黄白由曝光曲线 1 − exp(−x) 逐通道压出来（越亮越白），色带本身不含白
const FIRE_RAMP = [ [ 0.6, 0.02, 0.0 ], [ 1.0, 0.12, 0.0 ], [ 1.0, 0.34, 0.02 ], [ 1.0, 0.58, 0.07 ] ];

// ---- 爆炸火团（一次性）：燃料球点着 → 放热膨胀 → 上浮翻卷、冷成暗红 → 黑烟 ----
PRESETS.explosion = {
	N: 192, TX: 16, frames: 64, fps: 48, sub: 3, warm: 0, vcycles: 3, floor: 0, dyeFreq: 9,
	glslInit: `
		vec3 c0 = vec3( 0.5, 0.40, 0.5 ); vec3 d = q - c0; float r = length( d ); vec3 dir = r > 1e-4 ? d / r : vec3( 0.0, 1.0, 0.0 );
		// 轮廓：按方向的低频起伏（几个往外鼓的瓣）+ 细一层的噪声；燃料和初温在球里是一块一块的（频率按球的大小给，不然整颗球是一个值）
		float lobe = fbm( dir * 2.2 + uSeed, 71, 3 ), n = fbm( q * 16.0 + uSeed, 11, 3 );
		float R = 0.094 * ( 0.3 + 0.9 * lobe + 0.6 * n );
		float m = smoothstep( R, R * 0.72, r );
		s = vec4( 0.0, m * ( 0.4 + 1.2 * fbm( q * 26.0 + uSeed, 61, 3 ) ), m * clamp( 2.6 * fbm( q * 22.0 - uSeed, 51, 3 ) - 0.45, 0.05, 1.9 ), 0.0 );
		v = ( dir * 2.5 * pow( lobe * 1.6, 2.0 ) + fbm3( q * 16.0 + uSeed, 31, 3 ) * 2.0 ) * m;`,
	glslSrc: ``,
	conf: 24.0, buoyT: 0.9, buoyS: 0.0, cool1: 1.4, cool4: 0.12, coolDye: 0.8, turbAmp: [ [ 0, 14.0 ], [ 0.12, 4.0 ], [ 1, 0.6 ] ], turbFreq: 10.0, turbDrift: 0.8,
	damp: [ [ 0, 0.3 ], [ 0.25, 1.0 ], [ 1, 1.4 ] ], burn: 26.0, heat: 1.6, soot: 1.0, expand: 2.9, ign: [ 0.15, 0.4 ], vmax: 6.0,
	diss: [ [ 0, 0.0 ], [ 0.5, 0.3 ], [ 1, 1.6 ] ], dissT: 0, dissF: 0,
	ks: 36.0, kf: 10.0, fade: [ [ 0, 1 ], [ 0.84, 1 ], [ 0.99, 0 ] ], erode: [ [ 0, 0 ], [ 0.55, 0 ], [ 1, 0.16 ] ], fireLo: 0.25, fireHi: 3.4, firePow: 1.5, gain: [ [ 0, 26.0 ], [ 0.2, 40.0 ], [ 0.7, 40.0 ], [ 0.93, 0.0 ] ], fireLit: 1.0, ms: 0.5,
	hotClear: 0.85, hotLo: 0.4, hotHi: 1.0, alphaLum: 2.5, detail: 0.3, detailFire: 0.4,
	alb: [ 0.11, 0.10, 0.095 ], sun: [ 1.2, 1.2, 1.2 ], ambT: [ 0.30, 0.30, 0.32 ], ambB: [ 0.06, 0.06, 0.06 ], fireLitC: [ 4.0, 1.5, 0.4 ],
	fireC: FIRE_RAMP, white: 1.0, whiteLo: 2.2, whiteHi: 3.3,
	ldir: [ - 0.55, 0.72, 0.42 ], view: [ 0.035, 0.01, 0.965, 0.965 ], tone: 1, exposure: 1.0
};

// ---- 循环火焰：底部的球形火源持续出燃料，烧着往上窜；拍两倍帧数、前后半段交叉淡变成首尾相接 ----
PRESETS.fire_loop = {
	N: 192, TX: 16, frames: 64, fps: 30, sub: 3, warm: 120, vcycles: 3, floor: 0, loop: 1, loopSpan: 1000,
	glslInit: ``,
	glslSrc: `
		vec3 c0 = vec3( 0.5, 0.19, 0.5 );
		float fl = fbm( vec3( q.x * 8.0, t * 2.6, q.z * 8.0 ) + uSeed, 7, 3 );
		float R = 0.125 * ( 0.7 + 0.6 * fl );
		float m = smoothstep( R, R * 0.5, length( ( q - c0 ) * vec3( 1.0, 1.2, 1.0 ) ) );
		s.b = max( s.b, m ); s.g = max( s.g, m * 0.9 );
		v.y = mix( v.y, 0.4 * Nf, m * 0.3 );`,
	conf: 22.0, buoyT: 4.6, buoyS: 0.0, cool1: 3.0, cool4: 1.2, turbAmp: 4.0, turbFreq: 10.0, turbDrift: 1.5,
	damp: 0.4, burn: 7.5, diffT: 0.015, heat: 1.8, soot: 0.0, expand: 1.2, ign: [ 0.15, 0.4 ], vmax: 6.0,
	diss: 0.5, dissT: 0, dissF: 0,
	ks: 0.0, kf: 2.0, fade: 1, fireLo: 0.3, fireHi: 1.9, firePow: 1.7, gain: 26.0, fireLit: 0.0, ms: 0.5,
	alb: [ 0.2, 0.2, 0.2 ], sun: [ 1, 1, 1 ], ambT: [ 0.3, 0.3, 0.3 ], ambB: [ 0.06, 0.06, 0.06 ], fireLitC: [ 0, 0, 0 ],
	fireC: FIRE_RAMP,
	ldir: [ - 0.55, 0.72, 0.42 ], view: [ 0.03, 0.02, 0.94, 0.94 ], tone: 1, exposure: 1.0, detail: 0.0, detailFreq: 26.0,
	alphaLum: 3.0,
	detailFire: 0.3
};

// ---- 贴地尘团（一次性）：地面上一圈尘被掀起，贴地往外滚、往上卷，慢慢落下散掉。中性灰，运行时乘色 ----
PRESETS.dust = {
	N: 192, TX: 16, frames: 64, fps: 30, sub: 3, warm: 0, vcycles: 3, floor: 1,
	glslInit: `
		vec2 dxz = q.xz - vec2( 0.5 ); float rr = length( dxz );
		float n = fbm( q * vec3( 7.0, 11.0, 7.0 ) + uSeed, 3, 4 ), n2 = fbm( q * 4.0 - uSeed, 9, 3 ), n3 = fbm( q * vec3( 6.0, 3.0, 6.0 ) + uSeed, 13, 3 );
		float h = 0.19 * ( 0.4 + 1.2 * n );
		float m = smoothstep( 0.22 * ( 0.6 + 0.8 * n2 ), 0.06, rr ) * smoothstep( h, h * 0.25, q.y );
		s = vec4( m, 0.7 * m, 0.0, 0.0 );
		vec2 dir = rr > 1e-4 ? dxz / rr : vec2( 1.0, 0.0 );
		v = ( vec3( dir.x, 0.0, dir.y ) * 0.85 * smoothstep( 0.0, 0.08, rr ) * ( 0.3 + 1.4 * n3 ) + vec3( 0.0, 7.5 * n3 * n3, 0.0 ) ) * m
			+ fbm3( q * 8.0 + uSeed, 31, 3 ) * 1.4 * m;`,
	glslSrc: `phi += 4.0 * s.r * exp( - t * 18.0 );`,
	conf: 16.0, buoyT: 3.4, buoyS: 0.05, cool1: 1.4, cool4: 0, turbAmp: [ [ 0, 3.5 ], [ 0.2, 1.8 ], [ 1, 1.0 ] ], turbFreq: 12.0, turbDrift: 0.5,
	damp: [ [ 0, 0.5 ], [ 0.3, 1.3 ], [ 1, 1.6 ] ], burn: 0, heat: 0, soot: 0, expand: 0, ign: [ 0.2, 0.4 ], vmax: 5.0,
	diss: [ [ 0, 0.05 ], [ 0.45, 0.45 ], [ 1, 1.9 ] ], dissT: 0, dissF: 0,
	ks: 20.0, kf: 0.0, fade: [ [ 0, 1 ], [ 0.82, 1 ], [ 0.99, 0 ] ], erode: [ [ 0, 0 ], [ 0.45, 0 ], [ 1, 0.05 ] ], fireLo: 0.2, fireHi: 1.2, firePow: 1.5, gain: 0.0, fireLit: 0.0, ms: 0.6, floorFade: 0.11, win: 0.2,
	alb: [ 0.6, 0.6, 0.6 ], sun: [ 1.0, 1.0, 1.0 ], ambT: [ 0.32, 0.32, 0.32 ], ambB: [ 0.10, 0.10, 0.10 ], fireLitC: [ 0, 0, 0 ],
	fireC: [ [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ] ],
	ldir: [ - 0.55, 0.72, 0.42 ], view: [ - 0.02, 0.05, 1.04, 1.04 ], tone: 0, exposure: 1.0, detail: 0.35, detailFreq: 26.0
};

let gl = null, cv = null, vao = null, ST = null; const SLOTS = [ null, null ];

function compile( type, src ) {

	const sh = gl.createShader( type ); gl.shaderSource( sh, src ); gl.compileShader( sh );
	if ( ! gl.getShaderParameter( sh, gl.COMPILE_STATUS ) ) {

		const log = gl.getShaderInfoLog( sh );
		const m = /ERROR: \d+:(\d+)/.exec( log ); const ln = m ? + m[ 1 ] : 0; const lines = src.split( '\n' );
		throw new Error( 'shader: ' + log + '\n>> ' + lines.slice( Math.max( 0, ln - 3 ), ln + 1 ).join( '\n>> ' ) );

	}

	return sh;

}

function program( fs ) {

	const p = gl.createProgram(); gl.attachShader( p, compile( gl.VERTEX_SHADER, VS ) ); gl.attachShader( p, compile( gl.FRAGMENT_SHADER, fs ) ); gl.linkProgram( p );
	if ( ! gl.getProgramParameter( p, gl.LINK_STATUS ) ) throw new Error( 'link: ' + gl.getProgramInfoLog( p ) );
	const u = {}; const n = gl.getProgramParameter( p, gl.ACTIVE_UNIFORMS );
	for ( let i = 0; i < n; i ++ ) { const a = gl.getActiveUniform( p, i ); u[ a.name ] = { loc: gl.getUniformLocation( p, a.name ), type: a.type }; }
	return { p, u };

}

function tex( w, h, internal = gl.RGBA16F, filter = gl.LINEAR ) {

	const t = gl.createTexture(); gl.bindTexture( gl.TEXTURE_2D, t );
	gl.texStorage2D( gl.TEXTURE_2D, 1, internal, w, h );
	gl.texParameteri( gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter ); gl.texParameteri( gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter );
	gl.texParameteri( gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE ); gl.texParameteri( gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE );
	return { t, w, h };

}

function fbo( ...targets ) {

	const f = gl.createFramebuffer(); gl.bindFramebuffer( gl.FRAMEBUFFER, f );
	targets.forEach( ( t, i ) => gl.framebufferTexture2D( gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.t, 0 ) );
	gl.drawBuffers( targets.map( ( _, i ) => gl.COLOR_ATTACHMENT0 + i ) );
	const st = gl.checkFramebufferStatus( gl.FRAMEBUFFER ); if ( st !== gl.FRAMEBUFFER_COMPLETE ) throw new Error( 'fbo incomplete 0x' + st.toString( 16 ) );
	return { f, w: targets[ 0 ].w, h: targets[ 0 ].h };

}

function run( prog, target, uniforms ) {

	gl.bindFramebuffer( gl.FRAMEBUFFER, target.f ); gl.viewport( 0, 0, target.w, target.h ); gl.useProgram( prog.p );
	let unit = 0;
	for ( const k in uniforms ) {

		const u = prog.u[ k ]; if ( ! u ) continue; const v = uniforms[ k ];
		if ( v && v.t ) { gl.activeTexture( gl.TEXTURE0 + unit ); gl.bindTexture( gl.TEXTURE_2D, v.t ); gl.uniform1i( u.loc, unit ++ ); }
		else if ( u.type === gl.INT ) gl.uniform1i( u.loc, v );
		else if ( typeof v === 'number' ) gl.uniform1f( u.loc, v );
		else if ( v.length === 2 ) gl.uniform2fv( u.loc, v );
		else if ( v.length === 3 ) gl.uniform3fv( u.loc, v );
		else gl.uniform4fv( u.loc, v );

	}

	gl.drawArrays( gl.TRIANGLES, 0, 3 );

}

/** 折线参数：数字原样；[[u, v], ...] 按 u 线性插值。 */
function key( v, u ) {

	if ( typeof v === 'number' ) return v;
	if ( u <= v[ 0 ][ 0 ] ) return v[ 0 ][ 1 ];
	for ( let i = 1; i < v.length; i ++ ) if ( u <= v[ i ][ 0 ] ) { const a = v[ i - 1 ], b = v[ i ]; return a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * ( u - a[ 0 ] ) / Math.max( 1e-9, b[ 0 ] - a[ 0 ] ); }
	return v[ v.length - 1 ][ 1 ];

}

const baker = {

	presets: PRESETS,

	init( name, over = {}, slot = 0 ) {

		if ( ! gl ) {

			cv = document.createElement( 'canvas' ); cv.width = cv.height = 16;
			gl = cv.getContext( 'webgl2', { antialias: false, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' } );
			if ( ! gl ) throw new Error( 'no webgl2' );
			if ( ! gl.getExtension( 'EXT_color_buffer_float' ) ) throw new Error( 'no EXT_color_buffer_float' );
			vao = gl.createVertexArray(); gl.bindVertexArray( vao ); gl.disable( gl.BLEND ); gl.disable( gl.DEPTH_TEST ); gl.disable( gl.DITHER );

		}

		const P = Object.assign( {}, PRESETS[ name ], over ); if ( ! PRESETS[ name ] ) throw new Error( 'unknown preset ' + name );
		const N = P.N, TX = P.TX, TY = Math.ceil( N / TX ), W = N * TX, H = N * TY;
		if ( SLOTS[ slot ] ) { ST = SLOTS[ slot ]; baker.dispose(); }
		const mk = () => tex( W, H );
		// 多重网格的层：N, N/2, ...（到 <= 16 或除不尽为止）
		const MG = [];
		for ( let n = N; ; n /= 2 ) { const tx = n === N ? TX : Math.ceil( Math.sqrt( n ) ), ty = Math.ceil( n / tx ); const a = tex( n * tx, n * ty, gl.RGBA16F, gl.NEAREST ), b = tex( n * tx, n * ty, gl.RGBA16F, gl.NEAREST );
			MG.push( { n, tx, h2: ( N / n ) * ( N / n ), t: [ a, b ], f: [ fbo( a ), fbo( b ) ], i: 0 } ); if ( n <= 16 || n % 2 ) break; }
		ST = { P, N, TX, W, H, V: mk(), Vb: mk(), S: mk(), Sb: mk(), Sc: mk(), Sd: mk(), C: mk(), L: mk(), MG, fbos: new Map(), step: 0, t: 0, dt: 1 / ( P.fps * P.sub ),
			dur: P.frames / P.fps * ( P.loopSpan || 1 ), out: {},
			prog: { init: program( FS_INIT( P ) ), advect: program( FS_ADVECT ), advback: program( FS_ADVBACK ), advfix: program( FS_ADVFIX ), curl: program( FS_CURL ), force: program( FS_FORCE( P ) ),
				div: program( FS_DIV ), smooth: program( FS_SMOOTH ), restrict: program( FS_RESTRICT ), prolong: program( FS_PROLONG ), project: program( FS_PROJECT ),
				shadow: program( FS_SHADOW ), render: program( FS_RENDER ), resolve: program( FS_RESOLVE ) } };
		SLOTS[ slot ] = ST; ST.slot = slot;
		const g = { uN: N, uTX: TX };
		for ( const f of [ ...MG.flatMap( ( m ) => m.f ), T( ST.C ), T( ST.L ) ] ) { gl.bindFramebuffer( gl.FRAMEBUFFER, f.f ); gl.clearColor( 0, 0, 0, 0 ); gl.clear( gl.COLOR_BUFFER_BIT ); }
		run( ST.prog.init, T( ST.V, ST.S ), Object.assign( { uSeed: P.seed || 0, uDyeFreq: P.dyeFreq || 22 }, g ) );
		const dbg = gl.getExtension( 'WEBGL_debug_renderer_info' );
		return { N, W, H, dt: ST.dt, dur: ST.dur, renderer: dbg ? gl.getParameter( dbg.UNMASKED_RENDERER_WEBGL ) : gl.getParameter( gl.RENDERER ), maxTex: gl.getParameter( gl.MAX_TEXTURE_SIZE ) };

	},

	dispose() {

		if ( ! ST ) return;
		for ( const t of [ ST.V, ST.Vb, ST.S, ST.Sb, ST.Sc, ST.Sd, ST.C, ST.L, ...ST.MG.flatMap( ( m ) => m.t ) ] ) gl.deleteTexture( t.t );
		for ( const f of [ ...ST.fbos.values(), ...ST.MG.flatMap( ( m ) => m.f ) ] ) gl.deleteFramebuffer( f.f );
		for ( const k in ST.out ) { gl.deleteTexture( ST.out[ k ].a.t ); gl.deleteTexture( ST.out[ k ].b.t ); gl.deleteFramebuffer( ST.out[ k ].fa.f ); gl.deleteFramebuffer( ST.out[ k ].fb.f ); }
		for ( const k in ST.prog ) gl.deleteProgram( ST.prog[ k ].p );
		SLOTS[ ST.slot ] = null; ST = null;

	},

	use( slot ) { ST = SLOTS[ slot ]; return !! ST; },

	/** 走 n 个子步（slot 给了就先切到那个槽）。 */
	step( n = 1, slot ) {

		if ( slot !== undefined ) ST = SLOTS[ slot ];

		const { P, N, TX } = ST; const g = { uN: N, uTX: TX, uFloor: P.floor | 0 };
		for ( let k = 0; k < n; k ++ ) {

			const dt = ST.dt, u = Math.min( 1, ST.t / ST.dur );
			const dS = Math.exp( - key( P.diss, u ) * dt ), dT = Math.exp( - key( P.dissT || 0, u ) * dt ), dF = Math.exp( - key( P.dissF || 0, u ) * dt );
			// 1 平流：速度半拉格朗日；标量 MacCormack（P.macc = 0 时退回半拉格朗日）
			const macc = P.macc === undefined ? 1 : P.macc, diss = [ dS, dT, dF, 1 ];
			run( ST.prog.advect, T( ST.Vb, ST.Sb ), Object.assign( { uV: ST.V, uS: ST.S, uDt: dt, uDiss: macc ? [ 1, 1, 1, 1 ] : diss }, g ) );
			if ( macc ) {

				run( ST.prog.advback, T( ST.Sc ), Object.assign( { uV: ST.V, uS: ST.Sb, uDt: dt }, g ) );
				run( ST.prog.advfix, T( ST.Sd ), Object.assign( { uV: ST.V, uS: ST.S, uSh: ST.Sb, uSt: ST.Sc, uDt: dt, uDiss: diss }, g ) );
				[ ST.S, ST.Sd ] = [ ST.Sd, ST.S ];

			} else [ ST.S, ST.Sb ] = [ ST.Sb, ST.S ];
			[ ST.V, ST.Vb ] = [ ST.Vb, ST.V ];
			// 2 旋度
			run( ST.prog.curl, T( ST.C ), Object.assign( { uV: ST.V }, g ) );
			// 3 外力、燃烧、源
			run( ST.prog.force, T( ST.Vb, ST.Sb ), Object.assign( { uV: ST.V, uS: ST.S, uC: ST.C, uDt: dt, uT: ST.t, uU: u, uSeed: P.seed || 0,
				uConf: key( P.conf, u ), uBuoyT: key( P.buoyT, u ), uBuoyS: key( P.buoyS, u ), uCool1: key( P.cool1, u ), uCool4: key( P.cool4, u ), uCoolDye: P.coolDye || 0, uDiffT: P.diffT || 0, uDiffS: P.diffS || 0,
				uTurbAmp: key( P.turbAmp, u ), uTurbFreq: P.turbFreq, uTurbDrift: P.turbDrift, uDamp: key( P.damp, u ), uBurn: key( P.burn, u ), uHeat: P.heat, uSoot: P.soot,
				uExpand: key( P.expand, u ), uIgn: P.ign, uVmax: P.vmax }, g ) );
			[ ST.V, ST.Vb ] = [ ST.Vb, ST.V ]; [ ST.S, ST.Sb ] = [ ST.Sb, ST.S ];
			// 4 散度（带上一轮的压力当初值）
			const M0 = ST.MG[ 0 ];
			run( ST.prog.div, M0.f[ 1 - M0.i ], Object.assign( { uV: ST.V, uP: M0.t[ M0.i ] }, g ) ); M0.i = 1 - M0.i;
			// 5 压力：V 循环
			for ( let j = 0; j < ( P.vcycles || 2 ); j ++ ) vcycle( 0 );
			// 6 投影
			run( ST.prog.project, T( ST.Vb ), Object.assign( { uV: ST.V, uP: M0.t[ M0.i ] }, g ) );
			[ ST.V, ST.Vb ] = [ ST.Vb, ST.V ];
			ST.t += dt; ST.step ++;

		}

		gl.flush();
		return ST.t;

	},

	/** 渲染当前状态：px × px 的 float32 线性预乘 RGBA（GL 行序，自下而上），base64。ss = 超采样倍数。 */
	capture( px = 128, ss = 2, extra = {} ) {

		if ( extra.slot !== undefined ) ST = SLOTS[ extra.slot ];
		const mix = extra.mixSlot !== undefined ? { uS2: SLOTS[ extra.mixSlot ].S, uMix: [ extra.wa, extra.wb ] } : { uS2: ST.S, uMix: [ 1, 0 ] };
		const { P, N, TX } = ST; const g = { uN: N, uTX: TX }; const u = Math.min( 1, ST.t / ST.dur ); const R = px * ss, id = px + 'x' + ss;
		const fade = extra.fade !== undefined ? extra.fade : key( P.fade, u );
		const sh = { uKs: key( P.ks, u ), uKf: key( P.kf, u ), uFade: fade, uFireLo: P.fireLo, uFireHi: P.fireHi, uFirePow: P.firePow,
			uDetail: key( P.detail || 0, u ), uErode: key( P.erode || 0, u ), uHotClear: P.hotClear || 0, uHotLo: P.hotLo === undefined ? 0.3 : P.hotLo, uHotHi: P.hotHi === undefined ? 0.9 : P.hotHi };
		run( ST.prog.shadow, T( ST.L ), Object.assign( { uS: ST.S, uLdir: norm( P.ldir ), uFireLit: P.fireLit }, mix, sh, g ) );
		if ( ! ST.out[ id ] ) { const a = tex( R, R, gl.RGBA16F, gl.NEAREST ), b = tex( px, px, gl.RGBA32F, gl.NEAREST ); ST.out[ id ] = { a, b, fa: fbo( a ), fb: fbo( b ) }; }
		const o = ST.out[ id ];
		run( ST.prog.render, o.fa, Object.assign( { uS: ST.S, uL: ST.L, uRes: R, uGain: key( P.gain, u ), uFireLit: P.fireLit, uMs: P.ms, uView: P.view, uSteps: P.steps || Math.round( N * 1.25 ),
			uAlb: P.alb, uSun: P.sun, uAmbT: P.ambT, uAmbB: P.ambB, uFireC0: P.fireC[ 0 ], uFireC1: P.fireC[ 1 ], uFireC2: P.fireC[ 2 ], uFireC3: P.fireC[ 3 ], uFireLitC: P.fireLitC, uWhite: P.white || 0, uWhiteLo: P.whiteLo || 4.0, uWhiteHi: P.whiteHi || 5.0,
			uDetailFire: key( P.detailFire || 0, u ), uSeed: P.seed || 0, uT: ST.t, uFloorFade: P.floorFade || 0, uWin: P.win === undefined ? 0.05 : P.win }, mix, sh, g ) );
		run( ST.prog.resolve, o.fb, { uSrc: o.a, uSS: ss, uTone: P.tone, uExposure: key( P.exposure, u ), uEdge: P.edge === undefined ? 2.0 : P.edge, uPx: px, uAlphaLum: P.alphaLum || 0 } );
		const buf = new Float32Array( px * px * 4 ); gl.bindFramebuffer( gl.FRAMEBUFFER, o.fb.f ); gl.readPixels( 0, 0, px, px, gl.RGBA, gl.FLOAT, buf );
		return b64( new Uint8Array( buf.buffer ) );

	},

	info() { return ST ? { t: ST.t, step: ST.step, u: ST.t / ST.dur } : null; },

	glError() { return gl.getError(); },

	/** 调试：当前速度场的散度（不含源）RMS / 最大值，和速度的 RMS / 最大值。会覆盖压力贴图里的右端项，只在调试时用。 */
	debugDiv() {

		const { N, TX, W, H } = ST; const M0 = ST.MG[ 0 ], g = { uN: N, uTX: TX, uFloor: ST.P.floor | 0 };
		const rd = ( fb, ch ) => { const buf = new Float32Array( W * H * 4 ); gl.bindFramebuffer( gl.FRAMEBUFFER, fb.f ); gl.readPixels( 0, 0, W, H, gl.RGBA, gl.FLOAT, buf );
			let s2 = 0, mx = 0; for ( let i = 0; i < W * H; i ++ ) { let v = 0; for ( const c of ch ) v += buf[ i * 4 + c ] * buf[ i * 4 + c ]; s2 += v; if ( v > mx ) mx = v; } return [ Math.sqrt( s2 / ( N * N * N ) ), Math.sqrt( mx ) ]; };
		run( ST.prog.div, M0.f[ 1 - M0.i ], Object.assign( { uV: ST.V, uP: M0.t[ M0.i ] }, g ) );
		const d = rd( M0.f[ 1 - M0.i ], [ 1 ] ), v = rd( T( ST.V ), [ 0, 1, 2 ] );
		return { divRms: d[ 0 ], divMax: d[ 1 ], velRms: v[ 0 ], velMax: v[ 1 ] };

	}

};

let TEXID = 0;
/** 贴图组合 → 帧缓冲（缓存）。贴图在步进里自由换手，帧缓冲跟着贴图走。 */
function T( ...ts ) {

	const k = ts.map( ( t ) => t.id || ( t.id = ++ TEXID ) ).join( '|' ); let f = ST.fbos.get( k );
	if ( ! f ) { f = fbo( ...ts ); ST.fbos.set( k, f ); }
	return f;

}

function smooth( l, n ) {

	const M = ST.MG[ l ];
	for ( let j = 0; j < n; j ++ ) { run( ST.prog.smooth, M.f[ 1 - M.i ], { uN: M.n, uTX: M.tx, uFloor: ST.P.floor | 0, uP: M.t[ M.i ], uH2: M.h2, uOmega: 0.8 } ); M.i = 1 - M.i; }

}

function vcycle( l ) {

	const M = ST.MG[ l ], fl = ST.P.floor | 0;
	if ( l === ST.MG.length - 1 ) { smooth( l, 40 ); return; }
	smooth( l, ST.P.mgPre || 4 );
	const Mc = ST.MG[ l + 1 ];
	run( ST.prog.restrict, Mc.f[ 0 ], { uN: Mc.n, uTX: Mc.tx, uFloor: fl, uP: M.t[ M.i ], uNf: M.n, uTXf: M.tx, uH2f: M.h2 } ); Mc.i = 0;
	vcycle( l + 1 );
	run( ST.prog.prolong, M.f[ 1 - M.i ], { uN: M.n, uTX: M.tx, uFloor: fl, uP: M.t[ M.i ], uPc: Mc.t[ Mc.i ], uNc: Mc.n, uTXc: Mc.tx } ); M.i = 1 - M.i;
	smooth( l, ST.P.mgPost || 4 );

}

function norm( v ) { const l = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] ); return [ v[ 0 ] / l, v[ 1 ] / l, v[ 2 ] / l ]; }

function b64( u8 ) { let s = ''; const CH = 0x8000; for ( let i = 0; i < u8.length; i += CH ) s += String.fromCharCode.apply( null, u8.subarray( i, i + CH ) ); return btoa( s ); }

window.baker = baker;
