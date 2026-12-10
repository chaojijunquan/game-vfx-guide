// 示范清单。D5–D8 先列出、禁用，P2c 实现（设计书 §3.2）。
import { D1 } from './d1.js';
import { D2 } from './d2.js';
import { D3 } from './d3.js';
import { D4 } from './d4.js';

export const DEMOS = [
	D1,
	D2,
	D3,
	D4,
	{ id: 'D5', name: '落地冲击波', disabled: true },
	{ id: 'D6', name: '预警法阵 → 陨石', disabled: true },
	{ id: 'D7', name: '像素冲刺斩', disabled: true },
	{ id: 'D8', name: '冰冻 + 火把 + 拾取 + 高亮', disabled: true }
];
