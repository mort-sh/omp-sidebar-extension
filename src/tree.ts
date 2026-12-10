// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
import { stronger } from "./icons";
import { dirname, inside, join, relative } from "./paths";

export type FileNode = {
	id: string;
	parent: string;
	name: string;
	kind: "dir" | "file" | "link";
	hidden: boolean;
	mtime: number;
	size: number;
	loaded: boolean;
};

export type Branch = {
	head: string;
	upstream: string;
	ahead: number;
	behind: number;
};

export type Activity = {
	id: number;
	kind: string;
	label: string;
	state: "running" | "done" | "failed";
	detail: string;
	at: number;
	tone: string;
	nerd: string;
	plain: string;
};

export type FileTree = {
	root: string;
	nodes: FileNode[];
	expanded: string[];
	cursor: string;
	selected: string;
	query: string;
	/** Column the header sort orders by (upstream v0.8.3 `sortCol`); "" keeps the listing order. */
	sortCol: SortCol;
	sortDir: SortDir;
	showHidden: boolean;
	/** What the right-hand column shows (upstream `column`); the age is the date column with the controller's `showAge`. */
	column: Column;
	dirSizes: Record<string, number>;
	git: Record<string, string>;
	diff: Record<string, [number, number]>;
	ignored: string[];
	untrackedDirs: string[];
	top: string;
	prefix: string;
	branch: Branch | null;
	counts: Record<string, [number, number, number]>;
	flash: string[];
	flashDim: string[];
	flashOn: boolean;
	flashTones: Record<string, string>;
	scroll: number | null;
	preview: string;
	previewTop: number;
	/** The split preview of the file under the cursor is shown (upstream v0.8.3 `split`). */
	split: boolean;
};

export type SortCol = "" | "name" | "git" | "metric";
export type SortDir = "desc" | "asc";
/** The right-hand column of a tree (upstream `FileTree['column']`). */
export type Column = "date" | "size" | "loc" | "files";
/** Upstream `DateFormat`, `Clock` and `AgeStyle`: how the date and age columns write a time. */
export type DateFormat = "year-month-day" | "day-month" | "month-day";
export type Clock = "24h" | "12h";
export type AgeStyle = "short" | "words";

/** The value column's numbers, which the controller computes in the background (folder dates and sizes). */
export type MetricSource = {
	/** The value a row sorts by: the file's or the newest file's time, or the size in bytes. */
	value(n: FileNode): number;
	/** The value is there (files always; folders once their scan finished). */
	known(n: FileNode): boolean;
	/** A scan that will give the folder its value is queued or running. */
	working(n: FileNode): boolean;
};

export type PaneTheme = {
	fg: string;
	accent: string;
	muted: string;
	urgent: string;
	selection: string;
	bg: string;
};

export type Entry = { name: string; kind: "file" | "dir" | "other"; mtimeMs: number; size: number; isLink: boolean };
export type Row = { node: FileNode; depth: number; open: boolean };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export const DEFAULT_THEME: PaneTheme = {
	fg: "",
	accent: "#5b9bd5",
	muted: "#808a96",
	urgent: "#d0605e",
	selection: "#6b7280",
	bg: "",
};

export const LIGHT_THEME: PaneTheme = {
	fg: "",
	accent: "#1e3a8a",
	muted: "#374151",
	urgent: "#7f1d1d",
	selection: "#e2e6ec",
	bg: "",
};

export function emptyTree(root: string): FileTree {
	return {
		root,
		nodes: [],
		expanded: [],
		cursor: "",
		selected: "",
		query: "",
		sortCol: "",
		sortDir: "desc",
		showHidden: true,
		column: "date",
		dirSizes: {},
		git: {},
		diff: {},
		ignored: [],
		untrackedDirs: [],
		top: "",
		prefix: "",
		branch: null,
		counts: {},
		flash: [],
		flashDim: [],
		flashOn: false,
		flashTones: {},
		scroll: null,
		preview: "",
		previewTop: 0,
		split: false,
	};
}

export function parseTheme(toml: string): PaneTheme {
	const get = (k: string) => toml.match(new RegExp(`^${k}\\s*=\\s*"(#[0-9a-fA-F]{6})"`, "m"))?.[1];
	return {
		fg: get("foreground") ?? get("color7") ?? DEFAULT_THEME.fg,
		accent: get("accent") ?? get("color4") ?? DEFAULT_THEME.accent,
		muted: get("muted") ?? get("color8") ?? DEFAULT_THEME.muted,
		urgent: get("red") ?? get("color1") ?? DEFAULT_THEME.urgent,
		selection: get("selection") ?? DEFAULT_THEME.selection,
		bg: get("dark_background") ?? get("background") ?? DEFAULT_THEME.bg,
	};
}

export function dropBelow(nodes: FileNode[], dirs: string[]): FileNode[] {
	if (dirs.length === 0) return nodes;
	const under = (id: string) => dirs.some(d => id !== d && inside(d, id));
	const gone = new Set(dirs);
	return nodes.filter(n => !under(n.id)).map(n => (gone.has(n.id) && n.loaded ? { ...n, loaded: false } : n));
}

export function toNodes(dir: string, list: Entry[]): FileNode[] {
	return list
		.map(e => ({
			id: join(dir, e.name),
			parent: dir,
			name: e.name,
			kind: e.isLink ? ("link" as const) : e.kind === "dir" ? ("dir" as const) : ("file" as const),
			hidden: e.name.startsWith("."),
			mtime: e.mtimeMs,
			size: e.size,
			loaded: false,
		}))
		.sort((a, b) => (a.kind === "dir" ? 0 : 1) - (b.kind === "dir" ? 0 : 1) || collator.compare(a.name, b.name));
}

export function replaceChildren(nodes: FileNode[], listed: Map<string, FileNode[]>): FileNode[] {
	if (listed.size === 0) return nodes;
	const keep = new Map<string, FileNode>();
	for (const n of nodes) if (listed.has(n.parent)) keep.set(n.id, n);
	const freshIds = new Set<string>();
	for (const kids of listed.values()) for (const k of kids) freshIds.add(k.id);
	const gone = new Set([...keep.keys()].filter(id => !freshIds.has(id)));
	const under = (id: string) => {
		if (gone.size === 0) return false;
		for (let dir = dirname(id), prev = id; dir !== prev; prev = dir, dir = dirname(dir))
			if (gone.has(dir)) return true;
		return false;
	};
	const fresh: FileNode[] = [];
	for (const kids of listed.values()) {
		for (const k of kids) {
			if (under(k.id)) continue;
			const old = keep.get(k.id);
			fresh.push(old && old.kind === "dir" && k.kind === "dir" ? { ...k, loaded: old.loaded } : k);
		}
	}
	const out = nodes.filter(n => !listed.has(n.parent) && !under(n.id));
	return [...out.map(n => (listed.has(n.id) ? { ...n, loaded: true } : n)), ...fresh];
}

export type GitStatus = {
	git: Record<string, string>;
	ignored: string[];
	untrackedDirs: string[];
	branch: Branch | null;
	files: Record<string, Change>;
};

export type Change = "new" | "mod" | "del";

export function parseBranch(record: string): Branch {
	const body = record.replace(/^## /, "");
	if (body.startsWith("HEAD (no branch)")) return { head: "detached", upstream: "", ahead: 0, behind: 0 };
	const head = body.match(/^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.|\s|$)/)?.[1] ?? body;
	const upstream = body.match(/\.\.\.(\S+)/)?.[1] ?? "";
	const ahead = Number(body.match(/ahead (\d+)/)?.[1] ?? 0);
	const behind = Number(body.match(/behind (\d+)/)?.[1] ?? 0);
	return { head, upstream, ahead, behind };
}

export function mapper(root: string, prefix: string): (rel: string) => string | null {
	return rel =>
		rel.startsWith(prefix) ? join(root, rel.slice(prefix.length).replace(/\/$/, "")).replace(/\/$/, "") : null;
}

export function parseGit(stdout: string, root: string, prefix: string): GitStatus {
	const map = mapper(root, prefix);
	const git: Record<string, string> = {};
	const ignored: string[] = [];
	const untrackedDirs: string[] = [];
	const files: Record<string, Change> = {};
	let branch: Branch | null = null;
	const parts = stdout.split("\0");
	for (let i = 0; i < parts.length; i++) {
		const rec = parts[i] ?? "";
		if (rec.startsWith("## ")) {
			branch = parseBranch(rec);
			continue;
		}
		if (rec.length < 4) continue;
		const xy = rec.slice(0, 2);
		const raw = rec.slice(3);
		if (xy[0] === "R" || xy[0] === "C") i++;
		const path = map(raw);
		if (!path) continue;
		if (xy === "!!") {
			ignored.push(path);
			continue;
		}
		if (xy === "??" && raw.endsWith("/")) untrackedDirs.push(path);
		else
			files[path] =
				xy === "??" || (xy.includes("A") && !xy.includes("D"))
					? "new"
					: xy.includes("D") && !/U/.test(xy)
						? "del"
						: "mod";
		const letter =
			xy === "??"
				? "?"
				: /U/.test(xy) || xy === "AA" || xy === "DD"
					? "U"
					: (["D", "M", "R", "C", "A", "T"].find(c => xy.includes(c)) ?? "");
		if (!letter) continue;
		git[path] = stronger(git[path], letter);
		let dir = dirname(path);
		while (dir.length >= root.length && dir !== "/") {
			git[dir] = stronger(git[dir], letter);
			if (dir === root) break;
			dir = dirname(dir);
		}
	}
	return { git, ignored, untrackedDirs, branch, files };
}

export function parseNumstat(
	stdout: string,
	root: string,
	prefix: string,
	into: Record<string, [number, number]>,
): void {
	const map = mapper(root, prefix);
	const parts = stdout.split("\0");
	for (let i = 0; i < parts.length; i++) {
		const rec = parts[i] ?? "";
		if (!rec) continue;
		const m = rec.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
		if (!m) continue;
		let path = m[3] ?? "";
		if (path === "") {
			i += 2;
			path = parts[i] ?? "";
		}
		if (!path) continue;
		const add = m[1] === "-" ? 0 : Number(m[1]);
		const del = m[2] === "-" ? 0 : Number(m[2]);
		const abs = map(path);
		if (!abs) continue;
		const prev = into[abs] ?? [0, 0];
		into[abs] = [prev[0] + add, prev[1] + del];
	}
}

export function rollUp(diff: Record<string, [number, number]>, root: string): Record<string, [number, number]> {
	const out: Record<string, [number, number]> = { ...diff };
	for (const [path, [add, del]] of Object.entries(diff)) {
		let dir = dirname(path);
		while (dir.length >= root.length && dir !== "/") {
			const prev = out[dir] ?? [0, 0];
			out[dir] = [prev[0] + add, prev[1] + del];
			if (dir === root) break;
			dir = dirname(dir);
		}
	}
	return out;
}

export function rollCounts(files: Record<string, Change>, root: string): Record<string, [number, number, number]> {
	const out: Record<string, [number, number, number]> = {};
	const slot = { new: 0, mod: 1, del: 2 } as const;
	for (const [path, change] of Object.entries(files)) {
		let dir = dirname(path);
		while (dir.length >= root.length && dir !== "/") {
			const cur = out[dir] ?? [0, 0, 0];
			cur[slot[change]] += 1;
			out[dir] = cur;
			if (dir === root) break;
			dir = dirname(dir);
		}
	}
	return out;
}

export function underAny(id: string, set: Set<string>, root: string): boolean {
	if (set.size === 0) return false;
	let cur = id;
	while (cur.length >= root.length) {
		if (set.has(cur)) return true;
		const up = dirname(cur);
		if (up === cur) break;
		cur = up;
	}
	return false;
}

export function ancestorsOf(id: string, root: string): string[] {
	const out: string[] = [];
	if (!root) return out;
	for (
		let dir = dirname(id), prev = id;
		dir !== prev && dir !== root && inside(root, dir);
		prev = dir, dir = dirname(dir)
	)
		out.push(dir);
	return out;
}

/** Upstream `GIT_RANK`: how much a file's git status weighs when the Git column sorts (deleted heaviest). */
const GIT_RANK: Record<string, number> = { D: 5, M: 4, T: 4, R: 3, C: 3, A: 2, "?": 1 };

/** Upstream `gitOf`: lines changed, then the status rank (a folder: how many files below it changed). */
function gitOf(t: FileTree, n: FileNode): [number, number] {
	const d = t.diff[n.id];
	const c = t.counts[n.id];
	const rank = n.kind === "dir" ? (c ? c[0] + c[1] + c[2] : 0) : (GIT_RANK[t.git[n.id] ?? ""] ?? 0);
	return [d ? d[0] + d[1] : 0, rank];
}

/**
 * The sibling order of the header sort (upstream v0.8.3 `rowsOf`, hooks/register.tsx:1969-1993); undefined while
 * unsorted. `visibleRows` puts folders before files in either direction and sorts every level; ties keep the listing
 * order (stable sort: folders, then files, by name ascending).
 * - `name`: natural, case-insensitive name order (Intl.Collator numeric, base sensitivity).
 * - `git`: lines added + removed, then the status rank: a file by `GIT_RANK`, a folder by its changed-file count.
 * - `metric`: the value column: date or age by time (a folder: its newest file), size by bytes. A level that still
 *   has a value on the way sorts by name until it arrives, so rows do not jump about; known values come first,
 *   folders whose value is unknown (failed or not yet asked for) after them by name, in either direction.
 * `desc` (the first click) puts the largest value, the newest time, or Z first.
 */
export function sortOrder(t: FileTree, metric: MetricSource): ((a: FileNode, b: FileNode) => number) | undefined {
	if (!t.sortCol) return undefined;
	const sign = t.sortDir === "asc" ? 1 : -1;
	if (t.sortCol === "name") return (a, b) => sign * collator.compare(a.name, b.name);
	if (t.sortCol === "git")
		return (a, b) => {
			const x = gitOf(t, a);
			const y = gitOf(t, b);
			return sign * (x[0] - y[0] || x[1] - y[1]);
		};
	const pending = new Set<string>();
	for (const r of visibleRows(t))
		if (!pending.has(r.node.parent) && !metric.known(r.node) && metric.working(r.node)) pending.add(r.node.parent);
	return (a, b) => {
		if (pending.has(a.parent)) return collator.compare(a.name, b.name);
		const ka = metric.known(a);
		const kb = metric.known(b);
		if (ka !== kb) return ka ? -1 : 1;
		return (ka ? sign * (metric.value(a) - metric.value(b)) : 0) || collator.compare(a.name, b.name);
	};
}

export function visibleRows(t: FileTree, order?: (a: FileNode, b: FileNode) => number): Row[] {
	const kids = new Map<string, FileNode[]>();
	for (const n of t.nodes) {
		if (!t.showHidden && n.hidden) continue;
		const list = kids.get(n.parent);
		if (list) list.push(n);
		else kids.set(n.parent, [n]);
	}
	if (order)
		for (const list of kids.values())
			list.sort((a, b) => Number(b.kind === "dir") - Number(a.kind === "dir") || order(a, b));
	const q = t.query.trim().toLowerCase();
	let keep: Set<string> | null = null;
	if (q) {
		keep = new Set();
		for (const n of t.nodes) {
			if (!relative(t.root, n.id).toLowerCase().includes(q)) continue;
			keep.add(n.id);
			for (const a of ancestorsOf(n.id, t.root)) keep.add(a);
		}
	}
	const open = new Set(t.expanded);
	const rows: Row[] = [];
	const walk = (dir: string, depth: number) => {
		for (const n of kids.get(dir) ?? []) {
			if (keep && !keep.has(n.id)) continue;
			const isOpen = n.kind === "dir" && (keep ? kids.has(n.id) : open.has(n.id));
			rows.push({ node: n, depth, open: isOpen });
			if (isOpen) walk(n.id, depth + 1);
		}
	};
	walk(t.root, 0);
	return rows;
}

/**
 * Upstream v0.10.1 `stamp` (hooks/tree.ts:396-409): the local date and time a file changed. The day is
 * `2026-11-04`, `04-11` or `11-04` (`format`), the time `15:40` or ` 3:40 PM` (`clock`; the hour space-padded so the
 * column stays aligned).
 */
export function stamp(ms: number, format: DateFormat = "year-month-day", clock: Clock = "24h"): string {
	if (!ms) return "";
	const d = new Date(ms);
	const p = (v: number) => String(v).padStart(2, "0");
	const day =
		format === "day-month"
			? `${p(d.getDate())}-${p(d.getMonth() + 1)}`
			: format === "month-day"
				? `${p(d.getMonth() + 1)}-${p(d.getDate())}`
				: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
	const hours = d.getHours();
	const time =
		clock === "12h"
			? `${String(hours % 12 || 12).padStart(2, " ")}:${p(d.getMinutes())} ${hours < 12 ? "AM" : "PM"}`
			: `${p(hours)}:${p(d.getMinutes())}`;
	return `${day} ${time}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function age(ms: number, now: number): string {
	if (!ms) return "";
	const s = (now - ms) / 1000;
	if (s < 60 && s > -60) return "now";
	if (s > 0 && s < 3600) return `${Math.floor(s / 60)}m`;
	if (s > 0 && s < 86_400) return `${Math.floor(s / 3600)}h`;
	if (s > 0 && s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
	const d = new Date(ms);
	return Math.abs(s) < 365 * 86_400 ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : String(d.getFullYear());
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

/** Local calendar days from `ms` to `now` (midnight to midnight, so a DST day still counts as one). */
function calendarDays(ms: number, now: number): number {
	const a = new Date(ms);
	const b = new Date(now);
	return Math.round(
		(Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) /
			86_400_000,
	);
}

/**
 * Upstream v0.10.1 `ageWords` (hooks/tree.ts:433-446), the `ageStyle words` age: `just now`, `12 minutes ago`,
 * `3 hours ago` (under 6 hours, or the same day), `yesterday`, `2 days ago`, `3 weeks ago`, `2 months ago`, then
 * `full()` (the exact date and time) from 90 days on and for a time more than a minute in the future.
 */
export function ageWords(ms: number, now: number, full: () => string = () => stamp(ms)): string {
	if (!ms) return "";
	const s = Math.floor((now - ms) / 1000);
	if (s < -60) return full();
	if (s < 60) return "just now";
	if (s < 3600) return plural(Math.floor(s / 60), "minute");
	const days = calendarDays(ms, now);
	if (s < 6 * 3600 || days === 0) return plural(Math.floor(s / 3600), "hour");
	if (days === 1) return "yesterday";
	if (days < 7) return plural(days, "day");
	if (days < 30) return plural(Math.floor(days / 7), "week");
	if (days < 90) return plural(Math.floor(days / 30), "month");
	return full();
}

/** How the date column writes a time: as an age (`age`, in `ageStyle`) or as a date in `dates` and `clock`. */
export type WhenStyle = { age: boolean; ageStyle: AgeStyle; dates: DateFormat; clock: Clock };

/** Upstream v0.10.1 `whenText` (hooks/cells.ts:19-24): the date or age column's text for a time; "" for none. */
export function whenText(ms: number, now: number, style: WhenStyle): string {
	if (!ms) return "";
	const exact = () => stamp(ms, style.dates, style.clock);
	if (!style.age) return exact();
	return style.ageStyle === "words" ? ageWords(ms, now, exact) : age(ms, now);
}

export function formatSize(bytes: number): string {
	if (bytes < 0) return "?";
	if (bytes < 1024) return `${bytes} B`;
	const units = ["K", "M", "G", "T"];
	let v = bytes / 1024;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v < 100 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
