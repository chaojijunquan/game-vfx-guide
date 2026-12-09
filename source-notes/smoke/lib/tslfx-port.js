// tslfx 的 impact / shape 两个工厂与它们用到的工具函数，按原样去掉 TypeScript 类型后移植成 JS，只供 S11 冒烟用。
// 来源：verekia/tslfx（https://github.com/verekia/tslfx）commit f8d6785，
//   src/shaders/impact.ts、shape.ts、util.ts、easing.ts、sdf/circle.ts、sdf/vesica.ts。
// 节点逻辑与参数未改；改动只有：删掉类型标注和 `import type`，shape 的 uniform 逐个声明压成按 shapeDefaults 键循环（键集合相同）。
//
// MIT License
//
// Copyright (c) 2024 Verekia
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import { Vector2, Vector4 } from 'three/webgpu';
import { uniform, vec2, float, rotate, PI, hash, Fn, Loop, vec4, mix, smoothstep, select, pow, length, sqrt, uv } from 'three/tsl';

// util.ts
export const multiplyRgbByAlpha = ( color ) => vec4( color.xyz.mul( color.w ), color.w );
export const uvCenterNdc = () => uv().mul( 2 ).sub( 1 );

// sdf/circle.ts、sdf/vesica.ts（https://iquilezles.org/articles/distfunctions2d/）
export const sdCircle = ( n, r ) => n.length().sub( r );
export const sdVesica = ( p, r, d ) => {

	const pAbs = p.abs();
	const b = sqrt( float( r ).mul( r ).sub( float( d ).mul( d ) ) );
	const condition = pAbs.y.sub( b ).mul( d ).greaterThan( pAbs.x.mul( b ) );
	return select( condition, length( pAbs.sub( vec2( 0, b ) ) ), length( pAbs.sub( vec2( float( - 1 ).mul( d ), 0 ) ) ).sub( r ) );

};

// easing.ts
export const linear = ( x ) => x;
export const easeInCubic = ( x ) => x.mul( x ).mul( x );
export const easeOutCubic = ( x ) => float( 1 ).sub( pow( float( 1 ).sub( x ), 3 ) );
export const easeInOutCubic = ( x ) => select( x.lessThan( 0.5 ), x.mul( 4 ).mul( x ).mul( x ), float( 1 ).sub( pow( x.mul( - 2 ).add( 2 ), 3 ).div( 2 ) ) );

// impact.ts
export const defaultImpactUniforms = {
	time: 0, aspect: 1, circleColor: new Vector4( 0, 0, 0, 1 ), vesicaColor: new Vector4( 1, 1, 1, 1 ), duration: 1, seed: 0,
	vesicaCount: 5, circleSizeStart: 0, circleSizeEnd: 1, circleThickness: 0.2
};

export const impact = ( uniforms = {}, options = {} ) => {

	const init = { ...defaultImpactUniforms, ...uniforms };
	const u = {
		time: uniform( init.time ), aspect: uniform( init.aspect ), circleColor: uniform( init.circleColor ), vesicaColor: uniform( init.vesicaColor ),
		duration: uniform( init.duration ), seed: uniform( init.seed ), circleSizeStart: uniform( init.circleSizeStart ), circleSizeEnd: uniform( init.circleSizeEnd ),
		circleThickness: uniform( init.circleThickness ), vesicaCount: uniform( init.vesicaCount )
	};
	const seedAndIndex = u.seed.add( options.instanceIndex ? options.instanceIndex.toFloat() : 0 );
	const position = uvCenterNdc().mul( vec2( u.aspect, 1 ) );
	const tWithOffset = options.instanceIndex && options.instanceCount
		? u.time.add( options.instanceIndex.toFloat().div( options.instanceCount ).mul( 0.3 ) ).mod( 1 )
		: u.time;
	const radius = tWithOffset.pow( 0.5 );
	const thickness = u.circleThickness.mul( 0.5 );
	const circleSize = u.circleSizeStart.add( u.circleSizeEnd.sub( u.circleSizeStart ).mul( radius ) ).sub( thickness );
	const circle = sdCircle( position, circleSize ).abs().step( thickness ).oneMinus().toVec4().mul( multiplyRgbByAlpha( u.circleColor ) );
	const createVesica = ( pos, se ) => {

		const vesicaR = float( 1 ).mul( tWithOffset.oneMinus().mul( tWithOffset ).mul( 2 ) );
		const vesicaD = float( 0.8 ).mul( tWithOffset.oneMinus().mul( tWithOffset ).mul( 2 ) );
		const rotatedPForVesica = rotate( pos, hash( se ).mul( 2 ).sub( 1 ).mul( PI ) ).add( vec2( 0, tWithOffset.mul( 0.9 ) ) );
		return sdVesica( rotatedPForVesica, vesicaR, vesicaD ).step( 0 ).oneMinus().toVec4().mul( multiplyRgbByAlpha( u.vesicaColor ) );

	};

	const vesicas = Fn( () => {

		const result = vec4( 0 ).toVar();
		Loop( u.vesicaCount, ( { i } ) => {

			result.addAssign( createVesica( position, seedAndIndex.add( i ) ) );

		} );
		return result;

	} )();
	const colorNode = circle.add( vesicas );
	return { uniforms: u, nodes: { colorNode } };

};

// shape.ts
export const shapeDefaults = {
	time: 0, duration: 1, visible: 1, easing: 0, boomerang: 0, proportional: 0,
	startColor: new Vector4( 0, 0, 0, 1 ), startSize: 0, startThickness: 1, startInnerFade: 0, startOuterFade: 0, startOffset: new Vector2( 0, 0 ),
	endColor: new Vector4( 1, 1, 1, 1 ), endSize: 1, endThickness: 1, endInnerFade: 0, endOuterFade: 0, endOffset: new Vector2( 0, 0 )
};

export const shape = ( params ) => {

	const init = { ...shapeDefaults, ...params };
	const u = {};
	for ( const k of Object.keys( shapeDefaults ) ) u[ k ] = uniform( init[ k ] );
	const boomerangTime = select( u.boomerang, select( u.time.greaterThan( 0.5 ), float( 1 ).sub( u.time.sub( 0.5 ).mul( 2 ) ), u.time.mul( 2 ) ), u.time );
	const easedTime = select( u.easing.equal( 1 ), easeInCubic( boomerangTime ),
		select( u.easing.equal( 2 ), easeOutCubic( boomerangTime ), select( u.easing.equal( 3 ), easeInOutCubic( boomerangTime ), linear( boomerangTime ) ) ) );
	const color = mix( u.startColor, u.endColor, easedTime );
	const size = mix( u.startSize, u.endSize, easedTime );
	const thickness = mix( u.startThickness, u.endThickness, easedTime ).mul( select( u.proportional, size, 1 ) );
	const innerFade = mix( u.startInnerFade, u.endInnerFade, easedTime ).mul( select( u.proportional, size, 1 ) );
	const outerFade = mix( u.startOuterFade, u.endOuterFade, easedTime ).mul( select( u.proportional, size, 1 ) );
	const offset = mix( u.startOffset, u.endOffset, easedTime );
	const innerRadius = size.sub( thickness );
	const position = uvCenterNdc();
	const dist = sdCircle( position.add( offset.mul( - 1 ) ), innerRadius );
	const innerEdge = smoothstep( float( 0 ).sub( innerFade ), 0, dist );
	const outerEdge = smoothstep( thickness.sub( outerFade ), thickness, dist );
	const opacity = innerEdge.sub( outerEdge ).mul( color.w );
	const colorNode = multiplyRgbByAlpha( vec4( color.xyz, opacity ) );
	const colorNodeVisible = select( u.visible, colorNode, 0 );
	return { uniforms: u, nodes: { colorNode: colorNodeVisible } };

};
