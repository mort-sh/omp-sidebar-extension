/**
 * Persisted settings: the upstream options this port carries (same allowed values, with our own `column` and `collapse`
 * defaults), plus `size`, `autosize`, the width limits, the `launch` command template, the shortcuts and the inline
 * view's height. Stored as tab-indented JSON in omp's agent dir;
 * a missing, unreadable or malformed file falls back to defaults field by field.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAgentDir } from "@oh-my-pi/pi-coding-agent";
import { COLUMNS, DEFAULT_SIZE, FIT_MIN_COLUMNS, SIZE_MAX, SIZE_MIN } from "./constants";
import { DEFAULT_OPTIONS, type Options } from "./host";
import { parseChord } from "./keys";

/** Inline view height limits (fraction of omp's rows). */
export const VIEW_HEIGHT_MIN = 0.2;
export const VIEW_HEIGHT_MAX = 0.9;
export const DEFAULT_VIEW_HEIGHT = 0.6;

/** Column range `maxWidth` and `minWidth` accept. */
export const WIDTH_MIN = 10;
export const WIDTH_MAX = 999;

export interface Settings extends Omit<Options, "nerdHint" | "start"> {
	/** Fraction of the window the pane takes, clamped to `SIZE_MIN`–`SIZE_MAX`; the upper limit while auto-sizing. */
	size: number;
	/** `on`: in tmux and Zellij 0.44.0+ the pane fits itself to the tree (at most `size`) until resized by hand. */
	autosize: "on" | "off";
	/** `""` = auto-detect Windows Terminal / tmux / Zellij; else a command template with `{command}` and `{cwd}`. */
	launch: string;
	/** Most columns the pane auto-sizes to (and the inline view's widest frame): a whole number or `off`. */
	maxWidth: string;
	/** Fewest columns the pane auto-sizes to: a whole number. */
	minWidth: string;
	/** Shortcut that shows/hides the sidebar: an omp key id (`ctrl+b`) or `off`; applies at the next omp start. */
	toggleKey: string;
	/** Shortcut that opens the sidebar with focus: an omp key id or `off`; applies at the next omp start. */
	focusKey: string;
	/** Inline view height as a fraction of omp's rows. */
	viewHeight: number;
}

export const DEFAULT_SETTINGS: Settings = {
	activity: DEFAULT_OPTIONS.activity,
	glyphs: DEFAULT_OPTIONS.glyphs,
	follow: DEFAULT_OPTIONS.follow,
	column: DEFAULT_OPTIONS.column,
	dates: DEFAULT_OPTIONS.dates,
	clock: DEFAULT_OPTIONS.clock,
	ageStyle: DEFAULT_OPTIONS.ageStyle,
	long: DEFAULT_OPTIONS.long,
	hints: DEFAULT_OPTIONS.hints,
	headers: DEFAULT_OPTIONS.headers,
	// On here (upstream: off): folders the agent opened close once it is done with them, unless you went into them.
	collapse: "on",
	split: DEFAULT_OPTIONS.split,
	open: DEFAULT_OPTIONS.open,
	edit: DEFAULT_OPTIONS.edit,
	size: DEFAULT_SIZE,
	autosize: "on",
	launch: "",
	maxWidth: "off",
	minWidth: String(FIT_MIN_COLUMNS),
	toggleKey: "ctrl+b",
	focusKey: "off",
	viewHeight: DEFAULT_VIEW_HEIGHT,
};

export type SettingKey = keyof Settings;

/** Keys with a fixed set of values, in the order `/filetree-config` offers them. */
export const ENUM_VALUES = {
	activity: ["reads and writes", "writes", "reads", "none"],
	glyphs: ["auto", "nerd", "plain"],
	follow: ["on", "off"],
	column: COLUMNS,
	dates: ["year-month-day", "day-month", "month-day"],
	clock: ["24h", "12h"],
	ageStyle: ["short", "words"],
	hints: ["on", "off"],
	headers: ["on", "off"],
	collapse: ["on", "off"],
	split: ["bottom", "top"],
	autosize: ["on", "off"],
} as const;

/** Keys taking free text (or a number for `size`). */
export const FREE_KEYS = [
	"open",
	"edit",
	"launch",
	"size",
	"long",
	"maxWidth",
	"minWidth",
	"toggleKey",
	"focusKey",
	"viewHeight",
] as const;

/** Keys whose change applies at the next omp start (shortcuts are registered when omp loads the extension). */
export const SHORTCUT_KEYS: readonly SettingKey[] = ["toggleKey", "focusKey"];

/**
 * Keys only the omp side reads: changing one does not restart a running pane (which would lose its tree state).
 * `viewHeight` is the inline view's, read on every repaint.
 */
export const GLUE_KEYS: readonly SettingKey[] = ["viewHeight", ...SHORTCUT_KEYS];

export const SETTING_KEYS: SettingKey[] = [
	"activity",
	"glyphs",
	"follow",
	"column",
	"dates",
	"clock",
	"ageStyle",
	"long",
	"hints",
	"headers",
	"collapse",
	"split",
	"open",
	"edit",
	"size",
	"autosize",
	"maxWidth",
	"minWidth",
	"launch",
	"toggleKey",
	"focusKey",
	"viewHeight",
];

/** One line per key for `/filetree-config` help. */
export const SETTING_HELP: Record<SettingKey, string> = {
	activity: "which Claude activity shimmers: reads and writes | writes | reads | none",
	glyphs: "icon set: auto | nerd | plain",
	follow: "the tree scrolls to what Claude touches: on | off",
	column:
		"right column (the Σ button cycles it, `e` flips age and date): date | age | size | loc (non-blank lines) | files (files in a folder)",
	dates: "how the date column writes a day: year-month-day (2026-11-04 15:40) | day-month (04-11 15:40) | month-day (11-04 15:40)",
	clock: "how the date column writes the time: 24h (15:40) | 12h (3:40 PM)",
	ageStyle:
		"how the age column writes an age: short (now, 12m, 3h, 5d, Oct 9, 2025) | words (just now, 12 minutes ago, yesterday, 2 weeks ago; the date from 90 days on)",
	long: "loc column: a file with more non-blank lines than this shows its count in red: a whole number | off (0 also turns it off; default 500)",
	hints: "git-init hint line outside a repo: on | off",
	headers: "Name / Git / Modified header row above the tree: on | off",
	collapse: "close folders opened for the agent 10 s after its last touch (also `a`): on | off",
	split: "where the file preview that `p` shows sits: bottom | top",
	open: 'what a double-click/Enter does with a file: "" (default app) | editor | preview | a command with {path}/{dir}',
	edit: 'what `e` does in the preview: "" ($VISUAL/$EDITOR/vi in tmux) | a command with {path}/{line}',
	size: `fraction of the window the pane takes (${SIZE_MIN}-${SIZE_MAX}, default ${DEFAULT_SIZE})`,
	autosize:
		"tmux, Zellij 0.44.0+: fit the pane to the tree, at most `size` of the window, until you resize it by hand: on | off",
	launch:
		'pane launch command, "" = auto; template with {command} and {cwd}, e.g. wezterm cli split-pane --right --percent 25 --cwd {cwd} -- {command}',
	maxWidth: `most columns the pane auto-sizes to (the smaller of this and \`size\` wins; also the inline view's widest frame, never under 40 there): ${WIDTH_MIN}-${WIDTH_MAX} | off`,
	minWidth: `fewest columns the pane auto-sizes to (never more than the cap): ${WIDTH_MIN}-${WIDTH_MAX} (default ${FIT_MIN_COLUMNS})`,
	toggleKey: "shortcut that shows and hides the sidebar, e.g. ctrl+b, alt+t, f5 | off (applies at the next omp start)",
	focusKey:
		"shortcut that opens the sidebar with focus, like /filetree: e.g. alt+f | off (applies at the next omp start)",
	viewHeight: `height of the tree inside omp (no split pane), a fraction of the screen (${VIEW_HEIGHT_MIN}-${VIEW_HEIGHT_MAX}, default ${DEFAULT_VIEW_HEIGHT})`,
};

export function clampSize(size: number): number {
	if (!Number.isFinite(size)) return DEFAULT_SIZE;
	return Math.min(SIZE_MAX, Math.max(SIZE_MIN, size));
}

export function defaultSettingsPath(): string {
	return path.join(getAgentDir(), "sidebar-extension.json");
}

const isEnum = <K extends keyof typeof ENUM_VALUES>(key: K, value: unknown): value is (typeof ENUM_VALUES)[K][number] =>
	(ENUM_VALUES[key] as readonly unknown[]).includes(value);

/** `long`: `off` or a whole number. */
const isLong = (value: unknown): value is string => typeof value === "string" && /^(off|\d+)$/.test(value.trim());
/** A whole number of columns within `WIDTH_MIN`–`WIDTH_MAX`. */
const isWidth = (value: unknown): value is string =>
	typeof value === "string" && /^\d+$/.test(value.trim()) && Number(value) >= WIDTH_MIN && Number(value) <= WIDTH_MAX;

/** `off` or a chord omp accepts, in its canonical spelling; null for anything else. */
export function normalizeKey(value: unknown): string | null {
	if (typeof value !== "string") return null;
	if (value.trim() === "off") return "off";
	const parsed = parseChord(value);
	return "id" in parsed ? parsed.id : null;
}

const clampHeight = (n: number): number =>
	Number.isFinite(n) ? Math.min(VIEW_HEIGHT_MAX, Math.max(VIEW_HEIGHT_MIN, n)) : DEFAULT_VIEW_HEIGHT;

/** A whole-number setting as a number (`off` and anything else: undefined). */
export function widthLimit(value: string): number | undefined {
	return /^[1-9]\d*$/.test(value) ? Number(value) : undefined;
}

/** Per-field validation of untyped data (a parsed file or user input already split into fields). */
export function normalizeSettings(data: Record<string, unknown>): Settings {
	const d = DEFAULT_SETTINGS;
	return {
		activity: isEnum("activity", data.activity) ? data.activity : d.activity,
		glyphs: isEnum("glyphs", data.glyphs) ? data.glyphs : d.glyphs,
		follow: isEnum("follow", data.follow) ? data.follow : d.follow,
		column: isEnum("column", data.column) ? data.column : d.column,
		dates: isEnum("dates", data.dates) ? data.dates : d.dates,
		clock: isEnum("clock", data.clock) ? data.clock : d.clock,
		ageStyle: isEnum("ageStyle", data.ageStyle) ? data.ageStyle : d.ageStyle,
		long: isLong(data.long) ? data.long.trim() : d.long,
		hints: isEnum("hints", data.hints) ? data.hints : d.hints,
		headers: isEnum("headers", data.headers) ? data.headers : d.headers,
		collapse: isEnum("collapse", data.collapse) ? data.collapse : d.collapse,
		split: isEnum("split", data.split) ? data.split : d.split,
		open: typeof data.open === "string" ? data.open : d.open,
		edit: typeof data.edit === "string" ? data.edit : d.edit,
		size: typeof data.size === "number" ? clampSize(data.size) : d.size,
		autosize: isEnum("autosize", data.autosize) ? data.autosize : d.autosize,
		launch: typeof data.launch === "string" ? data.launch : d.launch,
		maxWidth: data.maxWidth === "off" || isWidth(data.maxWidth) ? String(Number(data.maxWidth) || "off") : d.maxWidth,
		minWidth: isWidth(data.minWidth) ? String(Number(data.minWidth)) : d.minWidth,
		toggleKey: normalizeKey(data.toggleKey) ?? d.toggleKey,
		focusKey: normalizeKey(data.focusKey) ?? d.focusKey,
		viewHeight: typeof data.viewHeight === "number" ? clampHeight(data.viewHeight) : d.viewHeight,
	};
}

export async function loadSettings(file = defaultSettingsPath()): Promise<Settings> {
	let raw: unknown;
	try {
		raw = JSON.parse(await fs.readFile(file, "utf8"));
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
	const data = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const settings = normalizeSettings(data);
	// `start` (open the pane when a session starts) was removed in 0.7.0: drop a saved one from the file.
	if ("start" in data) await saveSettings(settings, file).catch(() => {});
	return settings;
}

/**
 * Write a temp file and rename it over the settings file, so a crash or a full disk mid-write never leaves a truncated
 * file (which would load as all defaults). A symlinked settings file is written through to its target.
 */
export async function saveSettings(settings: Settings, file = defaultSettingsPath()): Promise<void> {
	const target = await fs.realpath(file).catch(() => file);
	await fs.mkdir(path.dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.tmp`;
	try {
		await fs.writeFile(tmp, `${JSON.stringify(normalizeSettings({ ...settings }), null, "\t")}\n`, "utf8");
		await fs.rename(tmp, target);
	} catch (err) {
		await fs.unlink(tmp).catch(() => {});
		throw err;
	}
}

export type SettingResult = { ok: true; settings: Settings } | { ok: false; error: string };

/** Validate and apply one `key value` pair (the value is the raw text the user typed or picked). */
export function setSetting(settings: Settings, key: string, raw: string): SettingResult {
	if (!(SETTING_KEYS as string[]).includes(key))
		return { ok: false, error: `Unknown setting "${key}". Keys: ${SETTING_KEYS.join(", ")}.` };
	const k = key as SettingKey;
	const value = raw.trim();
	if (k === "size") {
		const n = Number(value);
		if (value === "" || !Number.isFinite(n))
			return { ok: false, error: `size must be a number between ${SIZE_MIN} and ${SIZE_MAX}.` };
		return { ok: true, settings: { ...settings, size: clampSize(n) } };
	}
	if (k === "long") {
		if (!isLong(value)) return { ok: false, error: "long must be a whole number of lines or off." };
		return { ok: true, settings: { ...settings, long: value } };
	}
	if (k === "maxWidth") {
		if (value !== "off" && !isWidth(value))
			return {
				ok: false,
				error: `maxWidth must be off or a whole number of columns from ${WIDTH_MIN} to ${WIDTH_MAX}.`,
			};
		return { ok: true, settings: { ...settings, maxWidth: value === "off" ? value : String(Number(value)) } };
	}
	if (k === "minWidth") {
		if (!isWidth(value))
			return { ok: false, error: `minWidth must be a whole number of columns from ${WIDTH_MIN} to ${WIDTH_MAX}.` };
		return { ok: true, settings: { ...settings, minWidth: String(Number(value)) } };
	}
	if (k === "toggleKey" || k === "focusKey") {
		if (value === "off") return { ok: true, settings: { ...settings, [k]: "off" } };
		const parsed = parseChord(value);
		if ("error" in parsed) return { ok: false, error: parsed.error };
		return { ok: true, settings: { ...settings, [k]: parsed.id } };
	}
	if (k === "viewHeight") {
		const n = Number(value);
		if (value === "" || !Number.isFinite(n))
			return { ok: false, error: `viewHeight must be a number between ${VIEW_HEIGHT_MIN} and ${VIEW_HEIGHT_MAX}.` };
		return { ok: true, settings: { ...settings, viewHeight: clampHeight(n) } };
	}
	if (k === "open" || k === "edit" || k === "launch")
		return { ok: true, settings: { ...settings, [k]: value === '""' || value === "''" ? "" : value } };
	const allowed = ENUM_VALUES[k] as readonly string[];
	if (!allowed.includes(value)) return { ok: false, error: `${k} must be one of: ${allowed.join(" | ")}.` };
	return { ok: true, settings: { ...settings, [k]: value } };
}

/** The pane's `Options` for these settings; `nerdHint` comes from the host theme's symbol preset. */
export function toOptions(settings: Settings, nerdHint: boolean): Options {
	return {
		activity: settings.activity,
		glyphs: settings.glyphs,
		follow: settings.follow,
		// The sidebar opens only when you open it (no setting), and once launched the pane always starts its tree.
		start: "on",
		column: settings.column,
		dates: settings.dates,
		clock: settings.clock,
		ageStyle: settings.ageStyle,
		long: settings.long,
		hints: settings.hints,
		headers: settings.headers,
		collapse: settings.collapse,
		split: settings.split,
		open: settings.open,
		edit: settings.edit,
		nerdHint,
	};
}
