// Ported from data-goblin/claude-code-filetree v0.10.1 hooks/jump.ts (MIT, Copyright (c) 2026 Kurt Buhler): the pure
// parts of the `z` folder jump list (zoxide output, visit frecency, fragment matching and ranking).

/** One remembered folder visit (upstream `Visit`): how many times the tree was rooted there, and when last. */
export type Visit = { n: number; at: number };
/** A folder the list can offer, with its score (zoxide's, a visit's frecency, or 0 for a folder of the tree). */
export type Candidate = { path: string; score: number };

const HOUR = 3_600_000;

/** Upstream `parseZoxide`: `zoxide query --list --score` lines, `<padded score> <path>`; the path is kept exactly. */
export function parseZoxide(stdout: string): Candidate[] {
	const out: Candidate[] = [];
	for (const line of stdout.split("\n")) {
		const m = /^\s*([\d.]+) (.+)$/.exec(line);
		if (m?.[2]) out.push({ path: m[2], score: Number(m[1]) });
	}
	return out;
}

/** Upstream `frecency`: visits weighted by how recent the last one is (×4 within an hour, ×2 a day, ×0.5 a week). */
export function frecency(v: Visit, now: number): number {
	const age = now - v.at;
	const weight = age < HOUR ? 4 : age < 24 * HOUR ? 2 : age < 7 * 24 * HOUR ? 0.5 : 0.25;
	return v.n * weight;
}

/** Upstream `terms`: the query's lower-cased fragments. */
export function terms(query: string): string[] {
	return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** The last path segment (trailing slashes ignored). */
function base(path: string): string {
	return path.slice(path.replace(/\/+$/, "").lastIndexOf("/") + 1);
}

/** Upstream `jumpMatch`, zoxide's rule: the fragments appear in the path in order, and the last one in its last segment. */
export function jumpMatch(path: string, words: string[]): boolean {
	if (!words.length) return true;
	const text = path.toLowerCase();
	let from = 0;
	for (const w of words) {
		const at = text.indexOf(w, from);
		if (at < 0) return false;
		from = at + w.length;
	}
	return base(text).includes(words[words.length - 1] ?? "");
}

/** Upstream `tier`: the folder's name equals the last fragment (0), starts with it (1), contains it (2), or not (3). */
function tier(path: string, last: string): number {
	if (!last) return 0;
	const name = base(path.toLowerCase());
	return name === last ? 0 : name.startsWith(last) ? 1 : name.includes(last) ? 2 : 3;
}

/** Upstream `rankJump`: matching folders, one each (its best score), by name tier, then score, then path; at most `limit`. */
export function rankJump(candidates: Candidate[], query: string, limit = 50): string[] {
	const words = terms(query);
	const last = words[words.length - 1] ?? "";
	const best = new Map<string, number>();
	for (const c of candidates) if (jumpMatch(c.path, words)) best.set(c.path, Math.max(best.get(c.path) ?? 0, c.score));
	return [...best]
		.map(([path, score]) => ({ path, score, tier: tier(path, last) }))
		.sort((a, b) => a.tier - b.tier || b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
		.slice(0, limit)
		.map(r => r.path);
}

/** Upstream `recentJump`: visited folders, most recent first. */
export function recentJump(visits: Record<string, Visit>): string[] {
	return Object.entries(visits)
		.sort((a, b) => b[1].at - a[1].at)
		.map(([path]) => path);
}

/** Upstream `recordVisit`: one more visit to `dir` at `now`; only the 500 most recent folders are kept. */
export function visited(visits: Record<string, Visit>, dir: string, now: number): Record<string, Visit> {
	const all = { ...visits, [dir]: { n: (visits[dir]?.n ?? 0) + 1, at: now } };
	return Object.fromEntries(
		Object.entries(all)
			.sort((a, b) => b[1].at - a[1].at)
			.slice(0, 500),
	);
}

/** Visits as stored (untyped JSON): entries that are not `{n, at}` with finite numbers are dropped. */
export function readVisits(value: unknown): Record<string, Visit> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const out: Record<string, Visit> = {};
	for (const [path, v] of Object.entries(value as Record<string, unknown>)) {
		const { n, at } = (v ?? {}) as { n?: unknown; at?: unknown };
		if (typeof n === "number" && typeof at === "number" && Number.isFinite(n) && Number.isFinite(at))
			out[path] = { n, at };
	}
	return out;
}
