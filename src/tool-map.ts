/**
 * Pure mapping from omp 19 `tool_call` / `tool_result` events to the pane's `ToolCall` / `ToolResult`, with all path
 * normalisation (read selectors, hashline headers, relative -> absolute, non-file targets skipped). Unknown tools map
 * to nothing. One omp call can map to several pane calls (multi-file edit, `a.ts;b.ts` reads): ids are then
 * `<toolCallId>#<n>`.
 *
 * omp facts (omp 19.4.9): tool names `bash read write edit ast_edit grep glob find`; `read` takes `{path}` with inline
 * selectors (`:raw`, `:50-80`, `:-20`, ...) or a URL/internal scheme; `write` paths may be hashline headers
 * `[path#TAG]`; `edit` takes `{input}` and reports files in `details.path` / `details.perFileResults[].path`;
 * `grep`/`glob` report `details.files` (+ `details.cwd`); `find` reports `details.hits[].rel` relative to `details.cwd`.
 */
import type { ToolCall, ToolResult } from "./controller";
import { drivesOn, resolve, useDrives } from "./paths";

/** The fields of omp's `ToolCallEvent` this module reads. */
export interface ToolCallEventLike {
	toolCallId: string;
	toolName: string;
	input: unknown;
}

/** The fields of omp's `ToolResultEvent` this module reads. */
export interface ToolResultEventLike extends ToolCallEventLike {
	content: { type: string; text?: string }[];
	details: unknown;
	isError: boolean;
}

/** `unwrapHashlineHeaderPath` as omp ships it (root export); injectable so this module stays host-free. */
export type Unwrap = (path: string) => string;

const HASHLINE_HEADER_RE = /^\[(?:([\s\S]+)#[0-9A-Fa-f]{4}|([^#]+))\]$/;

/** Same behaviour as omp's `unwrapHashlineHeaderPath`: strips `[PATH]` / `[PATH#XXXX]`, anything else unchanged. */
export const unwrapHeader: Unwrap = p => {
	const m = HASHLINE_HEADER_RE.exec(p);
	return m ? (m[1] ?? m[2] ?? p) : p;
};

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const SELECTOR_RE = /(?::(?:raw|conflicts|img|-?\d+(?:[-+]\d*)?(?:,-?\d+(?:[-+]\d*)?)*))+$/i;

export interface MapOptions {
	/** `true` on Windows: backslashes and drive letters are normalised. */
	win?: boolean;
	unwrap?: Unwrap;
}

/** Run `fn` with the drive-letter handling of `paths.ts` set for this platform, restoring the previous mode. */
function withDrives<T>(win: boolean, fn: () => T): T {
	const prev = drivesOn();
	useDrives(win);
	try {
		return fn();
	} finally {
		useDrives(prev);
	}
}

/** Absolute posix-style path for a raw tool path; `null` for URLs, internal schemes and empty input. */
export function absolutePath(raw: string, cwd: string, opts: MapOptions = {}, stripSelectors = false): string | null {
	const unwrap = opts.unwrap ?? unwrapHeader;
	let p = unwrap(raw.trim()).trim();
	if (!p || SCHEME_RE.test(p)) return null;
	if (stripSelectors) p = p.replace(SELECTOR_RE, "");
	if (!p) return null;
	return withDrives(Boolean(opts.win), () => resolve(cwd, p));
}

/** Paths a `read` call touches (`a.ts:1-9;b.ts` lists included). */
export function readPaths(raw: string, cwd: string, opts: MapOptions = {}): string[] {
	const out = new Set<string>();
	for (const part of raw.split(";")) {
		const p = absolutePath(part, cwd, opts, true);
		if (p) out.add(p);
	}
	return [...out];
}

/** File paths named by an `edit` input (hashline `[path#TAG]` headers, apply_patch `*** Update File:` lines). */
export function editPathsFromInput(text: string, cwd: string, opts: MapOptions = {}): string[] {
	const out = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		const l = line.trim();
		const patch = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/.exec(l) ?? /^\*\*\* Move to:\s*(.+)$/.exec(l);
		const raw = patch ? (patch[1] as string) : HASHLINE_HEADER_RE.test(l) ? l : null;
		if (raw === null) continue;
		const p = absolutePath(raw, cwd, opts);
		if (p) out.add(p);
	}
	return [...out];
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const isGlob = (p: string) => /[*?[\]{}]/.test(p);

const idFor = (base: string, index: number, count: number) => (count > 1 ? `${base}#${index}` : base);

/** Paths a finished `edit` / `ast_edit` call changed, from its details (absolute against the details/event cwd). */
export function editedPaths(
	details: unknown,
	cwd: string,
	opts: MapOptions = {},
): { path: string; isError: boolean }[] {
	const d = rec(details);
	const out = new Map<string, boolean>();
	const add = (raw: unknown, isError = false) => {
		const s = str(raw);
		const p = s ? absolutePath(s, cwd, opts) : null;
		if (p) out.set(p, (out.get(p) ?? false) || isError);
	};
	const per = Array.isArray(d.perFileResults) ? d.perFileResults : [];
	for (const entry of per) {
		const e = rec(entry);
		add(e.path, e.isError === true);
		add(e.move);
		add(e.sourcePath);
	}
	add(d.path);
	add(d.move);
	add(d.sourcePath);
	for (const f of strs(d.files)) add(f);
	return [...out].map(([path, isError]) => ({ path, isError }));
}

/** Pane calls for a `tool_call` event (before execution). */
export function mapToolCall(event: ToolCallEventLike, cwd: string, opts: MapOptions = {}): ToolCall[] {
	const id = event.toolCallId;
	const input = rec(event.input);
	switch (event.toolName) {
		case "bash": {
			const command = str(input.command);
			return command === undefined ? [] : [{ id, kind: "shell", command }];
		}
		case "read": {
			const paths = readPaths(str(input.path) ?? "", cwd, opts);
			return paths.map((path, i) => ({ id: idFor(id, i, paths.length), kind: "read" as const, path }));
		}
		case "write": {
			const p = absolutePath(str(input.path) ?? "", cwd, opts);
			return p ? [{ id, kind: "write", path: p }] : [];
		}
		case "edit": {
			const paths = editPathsFromInput(str(input.input) ?? "", cwd, opts);
			return paths.map((path, i) => ({ id: idFor(id, i, paths.length), kind: "write" as const, path }));
		}
		case "ast_edit": {
			const paths = strs(input.paths)
				.filter(p => !isGlob(p))
				.map(p => absolutePath(p, cwd, opts))
				.filter((p): p is string => p !== null);
			return paths.map((path, i) => ({ id: idFor(id, i, paths.length), kind: "write" as const, path }));
		}
		case "grep":
		case "glob":
		case "find":
			return [{ id, kind: "search" }];
		default:
			return [];
	}
}

/** One pane `toolEnd`: when `call` is set the pane has not seen a start for `id` yet (send it first). */
export interface MappedResult {
	id: string;
	call?: ToolCall;
	result: ToolResult;
}

const textOf = (content: { type: string; text?: string }[]): string =>
	content.map(c => (c.type === "text" && typeof c.text === "string" ? c.text : "")).join("");

/**
 * Pane results for a `tool_result` event. `started` are the calls `mapToolCall` produced for this event: write-like
 * tools take their real file list from the details and reuse those ids in order, adding new ids (with `call`) for
 * extra files; ids that stay unused get an error result so the pane forgets them.
 */
export function mapToolResult(
	event: ToolResultEventLike,
	cwd: string,
	started: ToolCall[],
	opts: MapOptions = {},
): MappedResult[] {
	const id = event.toolCallId;
	const details = rec(event.details);
	switch (event.toolName) {
		case "bash": {
			const exit = typeof details.exitCode === "number" ? details.exitCode : 0;
			return [{ id, result: { isError: event.isError || exit !== 0, stdout: textOf(event.content) } }];
		}
		case "read":
			return started.map(c => ({ id: c.id, result: { isError: event.isError } }));
		case "write":
			return started.map(c => ({ id: c.id, result: { isError: event.isError } }));
		case "edit":
		case "ast_edit": {
			const dCwd = str(details.cwd) ?? cwd;
			const files = editedPaths(event.details, dCwd, opts);
			if (files.length === 0) return started.map(c => ({ id: c.id, result: { isError: event.isError } }));
			const count = Math.max(files.length, started.length);
			const out: MappedResult[] = files.map((f, i) => {
				const existing = started[i];
				const useId = existing ? existing.id : idFor(id, i, count);
				const result: ToolResult = { isError: event.isError || f.isError };
				// Send a (new) start when the pane has none for this id or it was derived from a different path.
				const needsStart = existing?.kind !== "write" || existing.path !== f.path;
				return needsStart
					? { id: useId, call: { id: useId, kind: "write", path: f.path }, result }
					: { id: useId, result };
			});
			// Started calls beyond the real file list end as errors so the pane forgets them.
			for (const c of started.slice(files.length)) out.push({ id: c.id, result: { isError: true } });
			return out;
		}
		case "grep":
		case "glob": {
			const dCwd = str(details.cwd) ?? cwd;
			const filenames = strs(details.files)
				.map(f => absolutePath(f, dCwd, opts))
				.filter((f): f is string => f !== null);
			return [{ id, result: { isError: event.isError, filenames } }];
		}
		case "find": {
			const dCwd = str(details.cwd) ?? cwd;
			const hits = Array.isArray(details.hits) ? details.hits : [];
			const filenames = hits
				.map(h => str(rec(h).rel))
				.filter((r): r is string => r !== undefined)
				.map(r => absolutePath(r, dCwd, opts))
				.filter((f): f is string => f !== null);
			return [{ id, result: { isError: event.isError, filenames } }];
		}
		default:
			return [];
	}
}
