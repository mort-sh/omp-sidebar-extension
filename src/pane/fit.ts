// Where the pane asks to go while auto-sizing: one decision per fit, from its width, the width the tree wants and the
// resize step of its multiplexer. Pure, for tests.
import { FIT_SHRINK_COLUMNS } from "../constants";

/** The width the last decision in a window left the pane at, and the largest target decided at that width. */
export type Fitted = { at: number; target: number };

export interface FitInput {
	/** The pane's width now. */
	columns: number;
	/** Columns the tree wants. */
	want: number;
	/** Columns one resize request moves the pane by: 1 where any width can be asked (tmux). */
	step: number;
	/** At least `low` columns (where a step allows) and at most `high`. */
	low: number;
	high: number;
	/** The last decision in this window (`fittedAfter`); null before one. */
	fitted: Fitted | null;
}

/** What a decision for `target` that left the pane at `at` (asked nothing, or landed there) records after `prev`. */
export function fittedAfter(prev: Fitted | null, target: number, at: number): Fitted {
	return { at, target: prev?.at === at ? Math.max(prev.target, target) : target };
}

/**
 * The fit's target (the want within `[low, high]`) and the width to ask for (`columns` itself: ask nothing).
 *
 * With a step of 1 (tmux) that is the target, unless shrinking to it would free fewer than `FIT_SHRINK_COLUMNS`.
 *
 * In steps (Zellij) the pane only lands on `columns + n * step`, rounded Zellij's way from a width up to half a column
 * off the one it sees, so:
 * - It grows by the fewest steps that reach the target, fewer while they would pass `high`: the tree is not cut off
 *   when there is room, and the pane never passes the cap (but for the column Zellij's rounding may add).
 * - It does not grow where it already decided for this target or a larger one: deciding again from a rounded landing
 *   would only chase Zellij's rounding.
 * - A pane less than half a step under the minimum, for a tree that wants no more, stays put.
 * - It shrinks by the most steps that stay at or above the target, freeing at least `FIT_SHRINK_COLUMNS`, and only
 *   when the target is `FIT_SHRINK_COLUMNS` under the largest one decided at this width (always before a decision
 *   here), or when it is past the cap by more than that rounding column. So a want moving by fewer columns than that
 *   does not shrink a pane it grew, and a want flipping between two such values cannot make it hunt.
 */
export function fitGoal({ columns, want, step, low, high, fitted }: FitInput): { target: number; goal: number } {
	const target = Math.max(low, Math.min(high, want));
	if (step <= 1) return { target, goal: target < columns && columns - target < FIT_SHRINK_COLUMNS ? columns : target };
	const stay = { target, goal: columns };
	const decided = fitted?.at === columns ? fitted.target : null;
	if (target > columns) {
		if (decided !== null && target <= decided) return stay;
		if (want <= low && low - columns < step / 2) return stay;
		let n = Math.ceil((target - columns) / step);
		while (n > 0 && Math.round(columns + n * step) > high) n--;
		return { target, goal: Math.round(columns + n * step) };
	}
	let n = columns > high + 1 ? Math.ceil((columns - high) / step) : 0;
	if (decided === null || target <= decided - FIT_SHRINK_COLUMNS) {
		const fits = Math.floor((columns - target) / step);
		if (fits * step >= FIT_SHRINK_COLUMNS) n = Math.max(n, fits);
	}
	return { target, goal: Math.round(columns - n * step) };
}
