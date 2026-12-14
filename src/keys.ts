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

/**
 * Parse a chord as omp's key ids write it. A key without a modifier must be an F key (a bare letter or Enter would take
 * a key the prompt needs). Returns the canonical id (modifiers in omp's `ctrl+alt+shift+super` order) or an error.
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
	if (mods.size === 0 && !fKey)
		return { error: `"${text}" needs a modifier (ctrl+, alt+) or must be an F key, or it would take a typed key.` };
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

/** The input byte sequences a terminal may send for `chord` that are compared exactly (legacy and function keys). */
function exactForms({ mods, key }: Chord): string[] {
	const m = modParam(mods);
	const plainMods = [...mods].every(x => x === "ctrl" || x === "alt");
	const out: string[] = [];
	const f = /^f(\d+)$/.exec(key);
	if (f) {
		const code = F_KEYS[Number(f[1]) - 1] as string;
		if (code.endsWith("~")) out.push(m === 1 ? `\x1b[${code}` : `\x1b[${code.slice(0, -1)};${m}~`);
		else out.push(m === 1 ? `\x1bO${code}` : `\x1b[1;${m}${code}`);
		return out;
	}
	const named = NAMED[key];
	if (named?.csi) {
		const tilde = named.csi.endsWith("~");
		if (tilde) out.push(m === 1 ? `\x1b[${named.csi}` : `\x1b[${named.csi.slice(0, -1)};${m}~`);
		else out.push(m === 1 ? `\x1b[${named.csi}` : `\x1b[1;${m}${named.csi}`);
		return out;
	}
	if (!plainMods) return out;
	let legacy = named?.legacy ?? key;
	if (mods.has("ctrl")) {
		if (!/^[a-z]$/.test(key)) return out;
		legacy = String.fromCharCode(key.charCodeAt(0) - 96);
	}
	out.push(mods.has("alt") ? `\x1b${legacy}` : legacy);
	return out;
}

/** The code point a kitty or modifyOtherKeys report of `chord` names. */
const codeOf = ({ key }: Chord): number | null =>
	NAMED[key]?.code || (key.length === 1 ? (key.codePointAt(0) ?? null) : null);

/**
 * Whether `data` (one key as omp hands it to a view's `handleInput`) is `chord`: its legacy bytes, kitty's
 * `CSI cp[:alternates] ; mods[:event] u` (a release, event 3, is not) or modifyOtherKeys' `CSI 27 ; mods ; cp ~`.
 */
export function isChordInput(data: string, chord: Chord): boolean {
	if (exactForms(chord).includes(data)) return true;
	const code = codeOf(chord);
	if (!code) return false;
	const m = modParam(chord.mods);
	const u = /^\x1b\[(\d+)(?::\d*)*(?:;(\d+)(?::(\d+))?)?u$/.exec(data);
	if (u) return Number(u[1]) === code && Number(u[2] ?? 1) === m && u[3] !== "3";
	const other = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
	return other !== null && Number(other[1]) === m && Number(other[2]) === code;
}
