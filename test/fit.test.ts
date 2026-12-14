import { describe, expect, test } from "bun:test";
import { FIT_MIN_COLUMNS, FIT_SHRINK_COLUMNS } from "../src/constants";
import { type Fitted, fitGoal, fittedAfter, fittedLanding } from "../src/pane/fit";

// Tab widths from 80 to 240 columns: Zellij steps of 4 to 12 columns, whole (4, 6, 8, 10) and fractional.
const WINDOWS = [80, 99, 120, 141, 157, 160, 171, 199, 202, 223, 240];
const SIZES = [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5];
/** Most requests one want change takes: its decision, and the steps still under the cap from where that landed. */
const MOST_REQUESTS = 2;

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
	/** The widest landing of a request so far. */
	highest = 0;
	/**
	 * Want changes whose requests went one way, then back: from more than a column past the cap (`pastCap`; a shrink
	 * that no estimated landing between the target and the cap brings under it lands under the target, then grows a
	 * step), or from anywhere else (`turns`).
	 */
	pastCap = 0;
	turns = 0;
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
	/**
	 * One want change, to the end: decide (a decision to stay is recorded too); a request steps from the width the pane
	 * sees and the landing is read back and recorded; one that records nothing is decided again once it settled.
	 * Returns the requests it took.
	 */
	fit(want: number): number {
		const { low, high } = bounds(this.window, this.size);
		const past = this.columns > high + 1;
		let way = 0;
		for (let sent = 0; ; ) {
			const columns = this.columns;
			const { target, goal } = fitGoal({ columns, want, step: this.step, low, high, fitted: this.fitted });
			if (goal === columns) {
				this.fitted = fittedAfter(this.fitted, target, columns);
				return sent;
			}
			if (++sent > 20) throw new Error(`${this.window}/${this.size} want ${want}: no end`);
			if (way === -Math.sign(goal - columns)) {
				if (past) this.pastCap++;
				else this.turns++;
			}
			way = Math.sign(goal - columns);
			this.requests++;
			this.exact += Math.round((goal - columns) / this.step) * this.step;
			this.highest = Math.max(this.highest, this.columns);
			this.fitted = fittedLanding(this.fitted, target, this.columns);
			if (this.fitted) return sent;
		}
	}
}

/**
 * Zellij's unrounded starting widths: half the tab (where Zellij opens the pane) and around the minimum, whole and off
 * by fractions either way (30.58 is the 31 of a pane that Zellij keeps 0.42 under what it shows).
 */
const starts = (window: number) => [
	window / 2,
	window / 2 + 0.3,
	window / 2 - 0.45,
	window / 2 + 0.49,
	window / 2 - 0.21,
	41.3,
	33.6,
	31,
	30.58,
	29.51,
	27.2,
	24.6,
	22.4,
];

const cases = function* () {
	for (const window of WINDOWS)
		for (const size of SIZES) {
			const { low, high } = bounds(window, size);
			for (const exact of starts(window)) yield { window, size, exact, low, high };
		}
};

/** The same pseudo-random wants from 10 to `high + 8` on every run (MINSTD). */
const walk = (n: number, high: number, seed: number) => {
	let s = seed;
	return Array.from({ length: n }, () => {
		s = (s * 48_271) % 2_147_483_647;
		return 10 + (s % (high - 1));
	});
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

	test("P3: a grow ends on what the tree wants (Zellij's rounding may take a column) or where one more step passes the cap", () => {
		const bad: string[] = [];
		for (const { window, size, exact, low, high } of cases()) {
			const step = window * 0.05;
			// From the start, and after a first fit to the minimum or to the middle of the range (a grow after a grow).
			for (const first of [null, low, Math.round((low + high) / 2)])
				for (let want = 10; want <= high + 8; want++) {
					const p = new Pane(window, exact, size);
					if (first !== null) p.fit(first);
					const from = p.columns;
					const target = Math.max(low, Math.min(high, want));
					// P4's case: a tree that fits the minimum and a pane less than half a step under it.
					if (target <= from || (want <= low && low - from < step / 2)) continue;
					p.fit(want);
					if (p.columns < target - 1 && Math.round(p.columns + step) <= high)
						bad.push(`${window}/${size} from ${exact} (${from}) want ${want}: ended ${p.columns}`);
				}
		}
		expect(bad).toEqual([]);
		// The reviewer's case: a 202-column tab at most 91 wide, from 31 (30.58 in Zellij) for 93: five steps land on
		// 81 (82 estimated), and the sixth, to 91, still fits.
		const p = new Pane(202, 30.58, 0.45);
		p.fit(93);
		expect([p.requests, p.columns]).toEqual([2, 91]);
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

	test("any want changes: each ends within MOST_REQUESTS requests one way, never past the cap + 1, then sends nothing", () => {
		const bad: string[] = [];
		let most = 0;
		for (const { window, size, exact, high } of cases())
			for (const seed of [7, 99, 2_024]) {
				const p = new Pane(window, exact, size);
				const wants = walk(40, high, seed);
				for (const want of wants) {
					const sent = p.fit(want);
					most = Math.max(most, sent);
					if (sent > MOST_REQUESTS) bad.push(`${window}/${size} from ${exact} want ${want}: ${sent} requests`);
				}
				const at = `${window}/${size} from ${exact} (seed ${seed})`;
				if (p.turns) bad.push(`${at}: turned back ${p.turns} times within a want change`);
				if (p.highest > high + 1) bad.push(`${at}: landed on ${p.highest}`);
				const last = wants.at(-1) ?? 0;
				if (p.fit(last) || p.fit(last)) bad.push(`${at}: want ${last} again sent more`);
			}
		expect(bad).toEqual([]);
		expect(most).toBe(MOST_REQUESTS);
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

	test("P5: with a step of 1 (tmux): the target, unless that frees fewer than 4 from under the cap", () => {
		const bad: string[] = [];
		for (let high = 1; high <= 80; high += 7) {
			const low = Math.min(FIT_MIN_COLUMNS, high);
			for (let columns = 1; columns <= 100; columns++)
				for (let want = 1; want <= 100; want++) {
					const target = Math.max(low, Math.min(high, want));
					// A pane past the cap goes back to it (the cap is a limit, the hysteresis only damps shrinks under it).
					const before =
						target < columns && columns <= high && columns - target < FIT_SHRINK_COLUMNS ? columns : target;
					for (const fitted of [null, { target, at: columns }, { target: high, at: columns }]) {
						const got = fitGoal({ columns, want, step: 1, low, high, fitted });
						if (got.target !== target || got.goal !== before) bad.push(`${high} ${columns} ${want}: ${got.goal}`);
					}
				}
		}
		expect(bad).toEqual([]);
	});
});

describe("tmux (one-column steps)", () => {
	test("a pane past the cap goes back to it however few columns over, as size and maxWidth require", () => {
		for (const columns of [61, 62, 63, 70])
			expect([columns, fitGoal({ columns, want: 80, step: 1, low: 30, high: 60, fitted: null }).goal]).toEqual([
				columns,
				60,
			]);
		// Under the cap the hysteresis still holds: a shrink freeing fewer than FIT_SHRINK_COLUMNS waits.
		expect(fitGoal({ columns: 52, want: 50, step: 1, low: 30, high: 60, fitted: null }).goal).toBe(52);
	});
});
