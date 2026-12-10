// layer-lint.js —— 配方层清单与静态检查（纯函数，不依赖 three，可在 Node 里测：tests/engine/layer-lint.test.mjs）
//
// 每个预设在定义里报告自己的层（def.layerList）：[{ id, role, start, life, blend, hdr }]
//   role   flash 闪 / core 主核 / body 主形 / sparks 火花 / smoke 暗层（烟、尘、墨烟）/ ground 地面 / light 光源 / distortion 扭曲
//   start  该层相对特效开始的起始时刻（秒）；命中类以冲击帧为 0
//   life   该层持续时长（秒，取最长的那一颗或那一段）
//   blend  additive 加法 / premult 预乘 / normal 普通 / none（光源、扭曲这类不画颜色的层）
//   hdr    峰值 HDR 倍数（颜色 × 强度的最大值；光源、扭曲填 0）
//   parts  （可选）这一层由哪些部件画：部件名或部件名数组（Director._partNames 的名字，即配方存放系统 / 网格 / 刀光带的属性名）。
//          条带（尾迹带、刀光带，ENG-3）必须有一层认领：lintStrips 报没被认领的条带（STRIP_UNLISTED）。
// 依据：G6 §8.3 第 11 条（层清单）、§2.5（层 = role 不同的一项）。Director.layerManifest(id) 查询、lintLayers 检查。
//
// lintLayers 只出问题列表，不抛错（评审和预算 JSON 读它，不拦运行）。阈值照 G6 现行写法：
//   层数        >= 5（§2.2 定量表「层数 ≥5 层」；按 role 去重计，§2.5 第 1 条）
//   起始时刻档  >= 3（§2.2「起始时刻 ≥3 档」）；START_TIER_EPS 内的起始时刻算同一档【自定】
//   暗层        要有 role = smoke 且不是加法的层（§3.0 第 9 条：火、爆炸、金属碰撞必须有暗层）；冰、光这类传 dark: false
//   地面层      落地类（grounded: true，N1 重档和终结档、N3、N7）要有 role = ground（§2.3 K6）
//   烟尘不加法  role = smoke 的层 blend 不得是 additive（§2.3 K5）
//   HDR 瞬时    hdr > 4 的层寿命 <= 0.25 s（§3.0 第 5 条②）

export const LAYER_ROLES = Object.freeze( [ 'flash', 'core', 'body', 'sparks', 'smoke', 'ground', 'light', 'distortion' ] );
export const LAYER_BLENDS = Object.freeze( [ 'additive', 'premult', 'normal', 'none' ] );

export const LINT_LIMITS = Object.freeze( {
	minLayers: 5, // G6 §2.2
	minStartTiers: 3, // G6 §2.2
	startTierEps: 0.005, // 5 ms 内的起始时刻算同一档【自定：maneki 爆炸 0.04 / 0.045 s 仍算两档】
	hdrTransient: 4, // G6 §3.0 第 5 条：超过 4 只能是瞬时的
	hdrTransientLife: 0.25 // 同上②：每个粒子或面片处在 HDR > 4 的时间 <= 0.25 s
} );

function badLayer( l, i ) {

	if ( ! l || typeof l !== 'object' ) return `第 ${i} 项不是对象`;
	if ( ! l.id ) return `第 ${i} 项缺 id`;
	if ( ! LAYER_ROLES.includes( l.role ) ) return `层 ${l.id} 的 role「${l.role}」不在 ${LAYER_ROLES.join( ' / ' )} 里`;
	if ( ! LAYER_BLENDS.includes( l.blend ) ) return `层 ${l.id} 的 blend「${l.blend}」不在 ${LAYER_BLENDS.join( ' / ' )} 里`;
	if ( ! Number.isFinite( l.start ) || ! ( l.life >= 0 ) ) return `层 ${l.id} 的 start / life 不是数`;
	if ( l.parts !== undefined && ! partList( l.parts ) ) return `层 ${l.id} 的 parts 要是部件名或部件名数组`;
	return null;

}

/** 补默认值（hdr 1）、逐项冻结，返回新数组。不合法的项原样保留（交给 lintLayers 报 BAD_LAYER）。 */
export function normalizeLayers( list ) {

	if ( ! Array.isArray( list ) ) return Object.freeze( [] );
	return Object.freeze( list.map( ( l ) => ( l && typeof l === 'object'
		? Object.freeze( Object.assign( { hdr: 1 }, l ) )
		: l ) ) );

}

/**
 * 静态检查。opts：{ grounded = false（落地类）, dark = true（要求暗层）, limits = LINT_LIMITS }。
 * 返回 [{ code, message, layer?, value?, limit? }]；没有问题时返回空数组。
 */
export function lintLayers( list, { grounded = false, dark = true, limits = LINT_LIMITS } = {} ) {

	const out = [];
	if ( ! Array.isArray( list ) || list.length === 0 ) {

		out.push( { code: 'NO_LAYERS', message: '预设没有报告层清单（def.layerList）' } );
		return out;

	}

	const good = [];
	list.forEach( ( l, i ) => {

		const why = badLayer( l, i );
		if ( why ) out.push( { code: 'BAD_LAYER', message: why, layer: l && l.id } );
		else good.push( Object.assign( { hdr: 1 }, l ) );

	} );

	const roles = new Set( good.map( ( l ) => l.role ) );
	if ( roles.size < limits.minLayers ) {

		out.push( { code: 'TOO_FEW_LAYERS', message: `层数 ${roles.size}（按 role 去重）< ${limits.minLayers}`, value: roles.size, limit: limits.minLayers } );

	}

	const starts = good.map( ( l ) => l.start ).sort( ( a, b ) => a - b );
	let tiers = 0, last = - Infinity;
	for ( const s of starts ) {

		if ( s - last >= limits.startTierEps - 1e-12 ) {

			tiers ++;
			last = s;

		}

	}

	if ( tiers < limits.minStartTiers ) {

		out.push( { code: 'FEW_START_TIERS', message: `起始时刻 ${tiers} 档 < ${limits.minStartTiers}`, value: tiers, limit: limits.minStartTiers } );

	}

	if ( dark && ! good.some( ( l ) => l.role === 'smoke' && l.blend !== 'additive' ) ) {

		out.push( { code: 'NO_DARK_LAYER', message: '没有暗层（role = smoke 且不是加法混合）' } );

	}

	if ( grounded && ! roles.has( 'ground' ) ) {

		out.push( { code: 'NO_GROUND_LAYER', message: '落地类特效没有地面层（role = ground）' } );

	}

	for ( const l of good ) {

		if ( l.role === 'smoke' && l.blend === 'additive' ) {

			out.push( { code: 'ADDITIVE_SMOKE', message: `烟尘层 ${l.id} 用了加法混合（发光的烟，K5）`, layer: l.id } );

		}

		if ( l.hdr > limits.hdrTransient && l.life > limits.hdrTransientLife ) {

			out.push( { code: 'HDR_TOO_LONG', message: `层 ${l.id} HDR ${l.hdr} > ${limits.hdrTransient}，持续 ${l.life} s > ${limits.hdrTransientLife} s`,
				layer: l.id, value: l.life, limit: limits.hdrTransientLife } );

		}

	}

	return out;

}

function partList( parts ) {

	const a = typeof parts === 'string' ? [ parts ] : parts;
	return Array.isArray( a ) && a.every( ( x ) => typeof x === 'string' && x ) ? a : null;

}

/**
 * 条带进层清单（ENG-3）：strips = [{ name, kind }]（Director 按实例实读：kind 'ribbon' 刀光带 / 'trail' 尾迹带），
 * 每条都要被某一层的 parts 认领，否则报 { code: 'STRIP_UNLISTED', message, part, kind }。没有条带时返回空数组。
 */
export function lintStrips( list, strips ) {

	const out = [];
	if ( ! strips || ! strips.length ) return out;
	const claimed = new Set();
	for ( const l of Array.isArray( list ) ? list : [] ) {

		const a = l && typeof l === 'object' ? partList( l.parts ) : null;
		if ( a ) for ( const x of a ) claimed.add( x );

	}

	for ( const st of strips ) {

		if ( ! claimed.has( st.name ) ) out.push( { code: 'STRIP_UNLISTED', message: `${st.kind === 'trail' ? '尾迹带' : '刀光带'} ${st.name} 没有写进层清单（哪一层的 parts 都没有它）`, part: st.name, kind: st.kind } );

	}

	return out;

}
