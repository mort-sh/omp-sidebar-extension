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
 * What a request for `target` that moved the pane to `landed` records after `prev`: nothing when it landed more than
 * a column (Zellij's rounding) under the target, so that the pane decides again from there once it settles. Steps cut
 * short to stay under the cap may land a column under the pane's estimate, and then one more step can still fit.
 */
export function fittedLanding(prev: Fitted | null, target: number, landed: number): Fitted | null {
	return landed < target - 1 ? null : fittedAfter(prev, target, landed);
}

/**
 * The fit's target (the want within `[low, high]`) and the width to ask for (`columns` itself: ask nothing).
 *
 * With a step of 1 (tmux) that is the target, unless shrinking to it would free fewer than `FIT_SHRINK_COLUMNS` (a
 * pane past the cap, `size` or `maxWidth`, always goes back to it).
 *
 * In steps (Zellij) the pane only lands on `columns + n * step`, rounded Zellij's way from a width up to half a column
 * off the one it sees, so:
 * - It grows by the fewest steps that reach the target, fewer while the width they would show passes `high`: the tree
 *   is not cut off when there is room, and the pane never passes the cap (but for the column Zellij's rounding may
 *   add). A grow whose estimate rounds to one past the cap is not asked, even where Zellij would land under it.
 * - It does not grow where it already decided for this target or a larger one: deciding again from a rounded landing
 *   would only chase Zellij's rounding. A landing more than that column under its target records no decision
 *   (`fittedLanding`), so the pane decides again from there and takes a step that still fits.
 * - A pane less than half a step under the minimum, for a tree that wants no more, stays put.
 * - It shrinks by the most steps that stay at or above the target, freeing at least `FIT_SHRINK_COLUMNS`, and only
 *   when the target is `FIT_SHRINK_COLUMNS` under the largest one decided at this width (always before a decision
 *   here). So a want moving by fewer columns than that does not shrink a pane it grew, and a want flipping between two
 *   such values cannot make it hunt. A pane past the cap by more than the rounding column shrinks by at least the
 *   fewest steps that show it under the cap.
 */
export function fitGoal({ columns, want, step, low, high, fitted }: FitInput): { target: number; goal: number } {
	const target = Math.max(low, Math.min(high, want));
	if (step <= 1)
		return {
			target,
			goal: target < columns && columns <= high && columns - target < FIT_SHRINK_COLUMNS ? columns : target,
		};
	const stay = { target, goal: columns };
	const decided = fitted?.at === columns ? fitted.target : null;
	if (target > columns) {
		if (decided !== null && target <= decided) return stay;
		if (want <= low && low - columns < step / 2) return stay;
		let n = Math.ceil((target - columns) / step);
		while (n > 0 && Math.round(columns + n * step) > high) n--;
		return { target, goal: Math.round(columns + n * step) };
	}
	let n = 0;
	if (columns > high + 1) while (Math.round(columns - n * step) > high) n++;
	if (decided === null || target <= decided - FIT_SHRINK_COLUMNS) {
		const fits = Math.floor((columns - target) / step);
		if (fits * step >= FIT_SHRINK_COLUMNS) n = Math.max(n, fits);
	}
	return { target, goal: Math.round(columns - n * step) };
}
