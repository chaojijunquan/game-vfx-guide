// dissipation.js —— 取证用的消散终点，所有示范共用（不靠示范自己报，也不回退到循环周期）。
// 终点 = 导演层活跃特效数「最后一次」归零的那一步：归零之后要整整安静一个循环周期（活跃数一直为 0）才算数；
// 中途归零、隔一会儿又出余韵（延迟火星、二段爆）时，前一次归零作废，终点往后挪。
// 按实际步数算，含顿帧把环境时钟放慢的部分（不按理论时长推）。
// 安全上限 MAX_CYCLES 个循环周期，从调用时的当前步起算（确认用的那一个安静周期也算在内）：
// 到上限还没确认（一直没有特效、一直不归零、或归零后安静不满一个周期）就报 timeout，由调用方判失败。
// 不依赖 three，只用 director.step() / director.steps / director.time / director.kernel.activeCount。

export const MAX_CYCLES = 3;

export function measureDissipation( director, { cycle, maxCycles = MAX_CYCLES, casts = null } = {} ) {

	if ( ! ( Number.isFinite( cycle ) && cycle > 0 ) ) throw new Error( 'measureDissipation: cycle（示范循环周期，秒）必须是正数' );
	const quietSteps = Math.max( 1, Math.round( cycle * 60 ) );
	const limitSteps = quietSteps * maxCycles;
	const limit = director.steps + limitSteps;
	const read = () => ( typeof casts === 'function' ? casts() : null );
	let saw = false;
	let zeroStep = null, zeroTime = null, lastZero = null;
	while ( director.steps < limit ) {

		director.step();
		const n = director.kernel.activeCount;
		if ( n > 0 ) {

			saw = true;
			zeroStep = null; // 安静没满一个周期又活跃：上一次归零不算终点
			continue;

		}

		if ( ! saw ) continue;
		if ( zeroStep === null ) {

			zeroStep = director.steps;
			zeroTime = director.time;
			lastZero = zeroStep;

		}

		if ( director.steps - zeroStep >= quietSteps ) {

			return { time: zeroTime, steps: zeroStep, casts: read(), active: 0, timeout: false, limitSteps, quietSteps, confirmedAt: director.steps };

		}

	}

	return { time: director.time, steps: director.steps, casts: read(), active: director.kernel.activeCount, timeout: true, limitSteps, quietSteps, lastZero };

}
