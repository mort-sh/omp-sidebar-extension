// Ported from data-goblin/claude-code-filetree v0.10.1 hooks/loc.ts and the pure parts of hooks/sizes.ts
// (MIT, Copyright (c) 2026 Kurt Buhler): the `loc` and `files` right columns. Pure: argv builders and parsers only.
import { dirname } from "./paths";

/** Files the `loc` column never counts (minified bundles and lock files), upstream `SKIP`. */
const SKIP = [/\.min\.(js|css)$/i, /-lock\.json$/i, /\.lock$/i, /lock\.yaml$/i];
/** The same names as `find -iname` patterns. */
const SKIP_NAMES = ["*.min.js", "*.min.css", "*-lock.json", "*.lock", "*lock.yaml"];
/** A blank line for `grep -v`. */
const BLANK = "^[[:space:]]*$";

/** The file's lines are counted (upstream `counted`): not a minified bundle or a lock file. */
export function counted(name: string): boolean {
	return !SKIP.some(r => r.test(name));
}

/**
 * Where a scan of `dir` starts: `dir/.`, so that a `-prune` on a name such as `node_modules` skips the folders below
 * `dir` but never `dir` itself. {@link scanned} takes the `/.` out of the paths `find` prints again.
 */
export function scanFrom(dir: string): string {
	return `${dir.replace(/\/+$/, "")}/.`;
}

/** `find` output of a scan from {@link scanFrom} with the paths back under `dir`. */
export function scanned(text: string, dir: string): string {
	const base = dir.replace(/\/+$/, "");
	return text.split(`${base}/./`).join(`${base}/`);
}

/**
 * Upstream `locArgv`: count the non-blank lines of every file under `dir` (`prune`: the `find` arguments that skip
 * ignored folders). `grep -I` skips binary files and `-c -H` prints `path:count` per file; `shallow` stops at the files
 * directly in `dir`.
 */
export function locArgv(dir: string, prune: string[], shallow = false): string[] {
	const skip = SKIP_NAMES.flatMap(n => ["!", "-iname", n]);
	return [
		"find",
		scanFrom(dir),
		"-xdev",
		...(shallow ? ["-maxdepth", "1"] : []),
		...prune,
		"-type",
		"f",
		...skip,
		"-exec",
		"grep",
		"-cvIH",
		"-e",
		BLANK,
		"--",
		"{}",
		"+",
	];
}

/** The `files` column's scan: every file under `dir` (`shallow`: directly in it), one path per line. */
export function countArgv(dir: string, prune: string[], shallow = false): string[] {
	return ["find", scanFrom(dir), "-xdev", ...(shallow ? ["-maxdepth", "1"] : []), ...prune, "-type", "f", "-print"];
}

/** Upstream `parseLocIn`: `path:count` lines of a {@link locArgv} scan of `dir`; files with no counted line are left out. */
export function parseLoc(text: string, dir: string): Map<string, number> {
	const out = new Map<string, number>();
	for (const line of scanned(text, dir).split("\n")) {
		const at = line.lastIndexOf(":");
		if (at < 1) continue;
		const n = Number(line.slice(at + 1));
		if (Number.isInteger(n) && n > 0) out.set(line.slice(0, at), n);
	}
	return out;
}

/** Upstream `sumDirs`: each folder from `dir` down with the lines of the files below it; `dir` is there even at 0. */
export function sumDirs(files: Map<string, number>, dir: string): Map<string, number> {
	const dirs = new Map<string, number>([[dir, 0]]);
	for (const [path, n] of files)
		for (let d = dirname(path); d.length >= dir.length; d = dirname(d)) {
			dirs.set(d, (dirs.get(d) ?? 0) + n);
			if (d === dir || d === dirname(d)) break;
		}
	return dirs;
}

/** Upstream `takeCounts`: each folder from `dir` down with the number of files below it, from a {@link countArgv} scan. */
export function countFiles(text: string, dir: string): Map<string, number> {
	const counts = new Map<string, number>([[dir, 0]]);
	const base = `${dir.replace(/\/+$/, "")}/`;
	for (const line of scanned(text, dir).split("\n")) {
		if (!line.startsWith(base)) continue;
		for (let d = dirname(line); d.length >= dir.length; d = dirname(d)) {
			counts.set(d, (counts.get(d) ?? 0) + 1);
			if (d === dir || d === dirname(d)) break;
		}
	}
	return counts;
}

/** Upstream `formatLoc`: `812`, `1.25k`, `12.5k`, `125k`, `1.25M`; "" below 0. */
export function formatLoc(n: number): string {
	if (n < 0) return "";
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 2 : n < 100_000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : n < 100_000_000 ? 1 : 0)}M`;
}

/** Upstream `long` option: `off` (0, never) or a line count above which a file's count is red; default 500. */
export function longFile(value: string): number {
	const v = value.trim();
	return v === "off" ? 0 : /^\d+$/.test(v) ? Number(v) : 500;
}
