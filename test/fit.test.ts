import { describe, expect, test } from "bun:test";
import { FIT_MIN_COLUMNS, FIT_SHRINK_COLUMNS } from "../src/constants";
import { type Fitted, fitGoal, fittedAfter } from "../src/pane/fit";

// Tab widths with whole (6, 8, 10) and fractional (7.85) Zellij steps.
const WINDOWS = [120, 157, 160, 200];
const SIZES = [0.25, 0.3];

const bounds = (window: number, size: number) => {
	const high = Math.max(1, Math.round(window * size));
	return { high, low: Math.min(FIT_MIN_COLUMNS, high) };
};

/**
 * A pane in a Zellij tab, fitted the way PaneApp does it with the Zellij sizer: Zellij keeps an unrounded width
 * (`exact`) and moves it by 5% of the tab per step; the program sees, and the read-back reports, its rounding.
 */
class Pane {
	fitted: Fitted | null = null;
	requests = 0;
	constructor(
		readonly window: number,
		public exact: number,
		readonly size: number,
	) {}
	get step(): number {
		return this.window * 0.05;
	}
	get columns(): number {
		return Math.round(this.exact);
	}
	/** One fit for `want`: decide (a decision to stay is recorded too), step from the width it sees, read back. */
	fit(want: number): void {
		const { low, high } = bounds(this.window, this.size);
		const { target, goal } = fitGoal({
			columns: this.columns,
			want,
			step: this.step,
			low,
			high,
			fitted: this.fitted,
		});
		if (goal !== this.columns) {
			this.requests++;
			this.exact += Math.round((goal - this.columns) / this.step) * this.step;
		}
		this.fitted = fittedAfter(this.fitted, target, this.columns);
	}
}

/** Starting widths: half the tab (where Zellij opens the pane), off by fractions, and around the minimum. */
const starts = (window: number) => [
	window / 2,
	window / 2 + 0.3,
	window / 2 - 0.45,
	window / 2 + 0.49,
	41.3,
	33.6,
	24.6,
	27.2,
	29.51,
];

const cases = function* () {
	for (const window of WINDOWS)
		for (const size of SIZES) {
			const { low, high } = bounds(window, size);
			for (const exact of starts(window)) yield { window, size, exact, low, high };
		}
};

describe("fitting in Zellij's steps", () => {
	test("P1: with a constant want, fitting again after the landing sends nothing, however often", () => {
		const bad: string[] = [];
		for (const { window, size, exact, high } of cases())
			for (let want = 10; want <= high + 8; want++) {
				const p = new Pane(window, exact, size);
				p.fit(want);
				const first = p.requests;
				for (let i = 0; i < 5; i++) p.fit(want);
				if (p.requests !== first)
					bad.push(`${window}/${size} from ${exact} want ${want}: ${p.requests - first} more`);
			}
		expect(bad).toEqual([]);
	});

	test("P2: a want alternating between values fewer than FIT_SHRINK_COLUMNS apart sends nothing once both were seen", () => {
		const bad: string[] = [];
		for (const { window, size, exact, high } of cases())
			for (let a = 10; a <= high + 4; a++)
				for (let d = 1; d < FIT_SHRINK_COLUMNS; d++)
					for (const [x, y] of [
						[a, a + d],
						[a + d, a],
					] as const) {
						const p = new Pane(window, exact, size);
						p.fit(x);
						p.fit(y);
						const seen = p.requests;
						for (let i = 0; i < 10; i++) p.fit(i % 2 ? y : x);
						if (p.requests !== seen)
							bad.push(`${window}/${size} from ${exact}: ${x}<->${y} sent ${p.requests - seen}`);
					}
		// The reviewer's case: 36 <-> 37 in a 157-column tab used to send 40, 32, 40, 32, ...
		const p = new Pane(157, 40, 0.3);
		for (let i = 0; i < 10; i++) p.fit(i % 2 ? 37 : 36);
		expect(p.requests).toBe(0);
		expect(bad).toEqual([]);
	});

	test("P3: the pane lands at least on what the tree wants when Zellij can land there within the cap", () => {
		const bad: string[] = [];
		for (const window of WINDOWS)
			for (const size of SIZES) {
				const { low, high } = bounds(window, size);
				const step = window * 0.05;
				for (let columns = 5; columns < high; columns++)
					for (let want = columns + 1; want <= high + 8; want++) {
						const target = Math.max(low, Math.min(high, want));
						// P4's case: a tree that fits the minimum and a pane less than half a step under it.
						if (target <= columns || (want <= low && low - columns < step / 2)) continue;
						const p = new Pane(window, columns, size);
						p.fit(want);
						const landable: number[] = [];
						for (let n = -40; n <= 40; n++) landable.push(Math.round(columns + n * step));
						const room = landable.some(x => x >= target && x <= high);
						const best = Math.max(...landable.filter(x => x <= high));
						if (room ? p.columns < target : p.columns !== best)
							bad.push(`${window}/${size} ${columns} want ${want}: landed ${p.columns}`);
					}
			}
		expect(bad).toEqual([]);
	});

	test("P3: a shrink never lands under what the tree wants", () => {
		const bad: string[] = [];
		for (const { window, size, exact, low, high } of cases())
			for (let want = 10; want <= high; want++) {
				const p = new Pane(window, exact, size);
				p.fit(want + 20);
				const before = p.columns;
				p.fit(want);
				const target = Math.max(low, want);
				if (before >= target && p.columns < target)
					bad.push(`${window}/${size} ${before} want ${want}: ${p.columns}`);
			}
		expect(bad).toEqual([]);
	});

	test("P4: a pane less than half a step under the minimum stays put when the tree wants no more", () => {
		const bad: string[] = [];
		for (const window of WINDOWS)
			for (const size of SIZES) {
				const { low } = bounds(window, size);
				const step = window * 0.05;
				for (let columns = Math.ceil(low - step / 2 + 0.01); columns < low; columns++)
					for (let want = 5; want <= low; want++) {
						const p = new Pane(window, columns, size);
						p.fit(want);
						if (p.requests) bad.push(`${window}/${size} at ${columns} want ${want}: went to ${p.columns}`);
					}
			}
		// The reviewer's case: a landing at 29 grew a whole step to 39 for a want of 20.
		const p = new Pane(200, 29, 0.25);
		p.fit(20);
		expect(p.requests).toBe(0);
		expect(bad).toEqual([]);
	});

	test("P5: with a step of 1 (tmux) it decides as before Zellij: the target, unless that frees fewer than 4", () => {
		const bad: string[] = [];
		for (let high = 1; high <= 80; high += 7) {
			const low = Math.min(FIT_MIN_COLUMNS, high);
			for (let columns = 1; columns <= 100; columns++)
				for (let want = 1; want <= 100; want++) {
					const target = Math.max(low, Math.min(high, want));
					const before = target < columns && columns - target < FIT_SHRINK_COLUMNS ? columns : target;
					for (const fitted of [null, { target, at: columns }, { target: high, at: columns }]) {
						const got = fitGoal({ columns, want, step: 1, low, high, fitted });
						if (got.target !== target || got.goal !== before) bad.push(`${high} ${columns} ${want}: ${got.goal}`);
					}
				}
		}
		expect(bad).toEqual([]);
	});
});
