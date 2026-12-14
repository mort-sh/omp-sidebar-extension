/**
 * Pure helpers for the configurable shortcuts (`toggleKey`, `focusKey`): parse a chord as omp writes key ids
 * (`ctrl+b`, `alt+shift+t`, `f5`), label it for the user, and recognise its bytes in raw terminal input (legacy, kitty
 * CSI-u and xterm modifyOtherKeys), which is how the inline view sees keys while it has the focus.
 */

const MODIFIERS = ["ctrl", "alt", "shift", "super"] as const;
type Modifier = (typeof MODIFIERS)[number];

const NAMED: Record<string, { code: number; legacy?: string; csi?: string }> = {
	escape: { code: 27, legacy: "\x1b" },
	enter: { code: 13, legacy: "\r" },
	tab: { code: 9, legacy: "\t" },
	space: { code: 32, legacy: " " },
	backspace: { code: 127, legacy: "\x7f" },
	insert: { code: 2, csi: "2~" },
	delete: { code: 3, csi: "3~" },
	pageup: { code: 5, csi: "5~" },
	pagedown: { code: 6, csi: "6~" },
	up: { code: 0, csi: "A" },
	down: { code: 0, csi: "B" },
	right: { code: 0, csi: "C" },
	left: { code: 0, csi: "D" },
	home: { code: 0, csi: "H" },
	end: { code: 0, csi: "F" },
};
const ALIASES: Record<string, string> = { esc: "escape", return: "enter" };
const F_KEYS = ["P", "Q", "R", "S", "15~", "17~", "18~", "19~", "20~", "21~", "23~", "24~"];
const SYMBOLS = "`-=[]\\;',./!@#$%^&*()_+|~{}:<>?";

/** A parsed chord: its modifiers and its key (a lowercase letter, digit, symbol, named key or `f1`..`f12`). */
export interface Chord {
	mods: ReadonlySet<Modifier>;
	key: string;
}

/** Keys that are text, or editing the prompt types into: without ctrl, alt or super a shortcut would take them over. */
const TYPING_NAMED: Record<string, true> = { escape: true, enter: true, tab: true, space: true, backspace: true };

/**
 * Ctrl chords whose legacy byte is another key's (Enter, Tab, Backspace, Esc, a newline): a terminal without the kitty
 * protocol or modifyOtherKeys sends the same byte for both, so a shortcut on one would take over the other.
 */
const CTRL_ALIASES: Record<string, string> = {
	m: "Enter",
	j: "Enter (a newline)",
	i: "Tab",
	h: "Backspace",
	"[": "Esc",
	"3": "Esc",
	"8": "Backspace",
};

/**
 * Parse a chord as omp's key ids write it. A text key (a letter, digit, symbol, Space, Enter, Tab, Backspace, Esc) needs
 * ctrl, alt or super, or it would take over typing (Shift alone only types another character); F keys and the
 * non-text keys (arrows, Home, End, PgUp, PgDn, Insert, Delete) may stand alone. Ctrl chords whose legacy byte is an
 * editing key's are refused. Returns the canonical id (modifiers in omp's `ctrl+alt+shift+super` order) or an error.
 */
export function parseChord(text: string): { id: string; chord: Chord } | { error: string } {
	const parts = text.trim().toLowerCase().split("+");
	// `ctrl++` is ctrl and the `+` key.
	if (parts.length > 1 && parts.at(-1) === "" && parts.at(-2) === "") parts.splice(-2, 2, "+");
	const raw = parts.pop() ?? "";
	const key = ALIASES[raw] ?? raw;
	const mods = new Set<Modifier>();
	for (const p of parts) {
		if (!(MODIFIERS as readonly string[]).includes(p) || mods.has(p as Modifier))
			return { error: `"${text}" is not a key: use modifiers ctrl, alt, shift, super joined with + (e.g. ctrl+b).` };
		mods.add(p as Modifier);
	}
	const fKey = /^f([1-9]|1[0-2])$/.test(key);
	const known = /^[a-z0-9]$/.test(key) || (key.length === 1 && SYMBOLS.includes(key)) || key in NAMED || fKey;
	if (!known) return { error: `"${text}" is not a key omp knows (a letter, digit, symbol, named key or f1-f12).` };
	const typing = key.length === 1 || TYPING_NAMED[key] === true;
	if (typing && !mods.has("ctrl") && !mods.has("alt") && !mods.has("super"))
		return { error: `"${text}" needs ctrl, alt or super: without one it would take over typing.` };
	const alias = CTRL_ALIASES[key];
	if (alias && mods.has("ctrl"))
		return { error: `"${text}" sends the same byte as ${alias} in many terminals; pick another key.` };
	const id = [...MODIFIERS.filter(m => mods.has(m)), key].join("+");
	return { id, chord: { mods, key } };
}

/** `ctrl+shift+x` → `Ctrl+Shift+X`, `f5` → `F5`. */
export function chordLabel(id: string): string {
	return id
		.split(/\+(?!$)/)
		.map(p => (p.length === 1 ? p.toUpperCase() : p[0]?.toUpperCase() + p.slice(1)))
		.join("+");
}

/** xterm modifier parameter: 1 + shift 1 + alt 2 + ctrl 4 + super 8. */
const modParam = (mods: ReadonlySet<Modifier>): number =>
	1 +
	(mods.has("shift") ? 1 : 0) +
	(mods.has("alt") ? 2 : 0) +
	(mods.has("ctrl") ? 4 : 0) +
	(mods.has("super") ? 8 : 0);

/** A reported modifier parameter without Caps Lock (64) and Num Lock (128), which kitty and Ghostty add. */
const withoutLocks = (param: number): number => ((Math.max(1, param) - 1) & ~(64 | 128)) + 1;

/** How the key is reported with a modifier parameter: `CSI 1 ; m <final>` or `CSI <number> ; m ~`. */
function csiOf(key: string): { final: string } | { tilde: number } | null {
	const f = /^f(\d+)$/.exec(key);
	const code = f ? (F_KEYS[Number(f[1]) - 1] as string) : NAMED[key]?.csi;
	if (!code) return null;
	return code.endsWith("~") ? { tilde: Number(code.slice(0, -1)) } : { final: code };
}

/** The unmodified legacy bytes of `chord` (no modifier parameter): plain keys, Ctrl+letter and Alt as an ESC prefix. */
function legacyForms({ mods, key }: Chord): string[] {
	const csi = csiOf(key);
	if (csi) {
		if (mods.size > 0) return [];
		if ("tilde" in csi) return [`\x1b[${csi.tilde}~`];
		return /^f\d+$/.test(key) ? [`\x1bO${csi.final}`] : [`\x1b[${csi.final}`, `\x1bO${csi.final}`];
	}
	if (![...mods].every(x => x === "ctrl" || x === "alt")) return [];
	let legacy = NAMED[key]?.legacy ?? key;
	if (mods.has("ctrl")) {
		if (!/^[a-z]$/.test(key)) return [];
		legacy = String.fromCharCode(key.charCodeAt(0) - 96);
	}
	return [mods.has("alt") ? `\x1b${legacy}` : legacy];
}

/**
 * The code points a kitty or modifyOtherKeys report of `chord` may name: the key's own, and for a shifted letter also
 * the shifted one (xterm's modifyOtherKeys reports the keysym after Shift, `CSI 27;2;72~` for Shift+H; kitty reports
 * the unshifted key).
 */
function codesOf({ mods, key }: Chord): number[] {
	const named = NAMED[key];
	if (named) return named.code ? [named.code] : [];
	if (key.length !== 1) return [];
	const code = key.codePointAt(0) as number;
	return mods.has("shift") && /^[a-z]$/.test(key) ? [code, key.toUpperCase().codePointAt(0) as number] : [code];
}

/**
 * Whether `data` (one key as omp hands it to a view's `handleInput`) is `chord`: its legacy bytes, `CSI 1;m X` and
 * `CSI n;m ~` for arrows and function keys, kitty's `CSI cp[:alternates] ; mods[:event] u` (a release, event 3, is not)
 * or modifyOtherKeys' `CSI 27 ; mods ; cp ~`. Caps Lock and Num Lock in a reported modifier are ignored.
 */
export function isChordInput(data: string, chord: Chord): boolean {
	if (legacyForms(chord).includes(data)) return true;
	const m = modParam(chord.mods);
	const csi = csiOf(chord.key);
	const letter = /^\x1b\[1;(\d+)([A-DHFP-S])$/.exec(data);
	if (letter)
		return csi !== null && "final" in csi && csi.final === letter[2] && withoutLocks(Number(letter[1])) === m;
	const other = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
	if (other) return withoutLocks(Number(other[1])) === m && codesOf(chord).includes(Number(other[2]));
	const tilde = /^\x1b\[(\d+);(\d+)~$/.exec(data);
	if (tilde)
		return csi !== null && "tilde" in csi && csi.tilde === Number(tilde[1]) && withoutLocks(Number(tilde[2])) === m;
	const u = /^\x1b\[(\d+)(?::\d*)*(?:;(\d+)(?::(\d+))?)?u$/.exec(data);
	if (u) return codesOf(chord).includes(Number(u[1])) && withoutLocks(Number(u[2] ?? 1)) === m && u[3] !== "3";
	return false;
}
