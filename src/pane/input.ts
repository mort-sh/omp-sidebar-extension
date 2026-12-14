// Terminal input parser: raw stdin bytes → key, paste, mouse and focus events. Pure; the caller owns the lone-ESC timer.

/** A key press. `key` uses upstream's names: up down left right pageup pagedown home end return space escape
 * backspace delete tab insert f1..f12, or the single printable character (uppercase letters carry `shift`). */
export type KeyEvent = { type: "key"; key: string; ctrl: boolean; shift: boolean; alt: boolean };
/** Bracketed paste. */
export type PasteEvent = { type: "paste"; text: string };
/** SGR mouse report with 0-based cell coordinates. `by` is -1 (wheel up) / +1 (wheel down) for `wheel`. */
export type MouseEvent = {
	type: "mouse";
	kind: "down" | "up" | "move" | "wheel";
	button: "left" | "middle" | "right" | undefined;
	x: number;
	y: number;
	by?: number;
	ctrl: boolean;
	shift: boolean;
};
/** Terminal focus reporting (`CSI I` / `CSI O`). */
export type FocusEvent = { type: "focus"; focused: boolean };
export type InputEvent = KeyEvent | PasteEvent | MouseEvent | FocusEvent;

const ESC = "\x1b";
const PASTE_END = `${ESC}[201~`;
const MAX_SEQUENCE = 64;

const CSI_LETTERS: Record<string, string> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };
const SS3_LETTERS: Record<string, string> = {
	A: "up",
	B: "down",
	C: "right",
	D: "left",
	H: "home",
	F: "end",
	P: "f1",
	Q: "f2",
	R: "f3",
	S: "f4",
};
const TILDE_KEYS: Record<number, string> = {
	1: "home",
	2: "insert",
	3: "delete",
	4: "end",
	5: "pageup",
	6: "pagedown",
	7: "home",
	8: "end",
	11: "f1",
	12: "f2",
	13: "f3",
	14: "f4",
	15: "f5",
	17: "f6",
	18: "f7",
	19: "f8",
	20: "f9",
	21: "f10",
	23: "f11",
	24: "f12",
};

const key = (name: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): KeyEvent => ({
	type: "key",
	key: name,
	ctrl: Boolean(mods.ctrl),
	shift: Boolean(mods.shift),
	alt: Boolean(mods.alt),
});

/** xterm modifier parameter (1 + shift 1 + alt 2 + ctrl 4 [+ meta 8]). */
function modsOf(param: number): { ctrl: boolean; shift: boolean; alt: boolean } {
	const m = Math.max(0, param - 1);
	return { shift: Boolean(m & 1), alt: Boolean(m & 2) || Boolean(m & 8), ctrl: Boolean(m & 4) };
}

function charKey(ch: string, alt: boolean): KeyEvent {
	const code = ch.codePointAt(0) ?? 0;
	if (ch === "\r" || ch === "\n") return key("return", { alt });
	if (ch === "\t") return key("tab", { alt });
	if (ch === "\x7f") return key("backspace", { alt });
	if (ch === "\b") return key("backspace", { ctrl: true, alt });
	if (ch === " ") return key("space", { alt });
	if (ch === "\0") return key("space", { ctrl: true, alt });
	if (code >= 1 && code <= 26) return key(String.fromCharCode(code + 96), { ctrl: true, alt });
	if (code === 27) return key("escape", { alt });
	if (code > 26 && code < 32) return key(String.fromCharCode(code + 64), { ctrl: true, alt });
	const lower = ch.toLowerCase();
	return key(ch, { shift: ch !== lower && ch === ch.toUpperCase() && lower !== ch.toUpperCase(), alt });
}

/**
 * Kitty's keypad code points (its disambiguate flag reports keypad keys with them): the character a digit or operator
 * types, and the navigation key it is otherwise (pi-tui `driver/input/keys.ts` decodes them the same way).
 */
const KEYPAD: Record<number, { text?: string; nav?: string }> = {
	57399: { text: "0", nav: "insert" },
	57400: { text: "1", nav: "end" },
	57401: { text: "2", nav: "down" },
	57402: { text: "3", nav: "pagedown" },
	57403: { text: "4", nav: "left" },
	57404: { text: "5" },
	57405: { text: "6", nav: "right" },
	57406: { text: "7", nav: "home" },
	57407: { text: "8", nav: "up" },
	57408: { text: "9", nav: "pageup" },
	57409: { text: ".", nav: "delete" },
	57410: { text: "/" },
	57411: { text: "*" },
	57412: { text: "-" },
	57413: { text: "+" },
	57414: { nav: "return" },
	57415: { text: "=" },
	57416: { text: "," },
	57417: { nav: "left" },
	57418: { nav: "right" },
	57419: { nav: "up" },
	57420: { nav: "down" },
	57421: { nav: "pageup" },
	57422: { nav: "pagedown" },
	57423: { nav: "home" },
	57424: { nav: "end" },
	57425: { nav: "insert" },
	57426: { nav: "delete" },
};

/**
 * A key reported by code point: kitty's `CSI cp[:shifted[:base]] ; mods[:event] u` or xterm modifyOtherKeys'
 * `CSI 27 ; mods ; cp ~` (omp turns one of them on). Gives the event the legacy bytes of the same key give, or null
 * for a release or a key the legacy encoding has no name for (kitty's private-use function keys).
 */
function codeKey(code: number, shifted: number | undefined, param: number, event = 1): KeyEvent | null {
	if (event === 3 || !Number.isFinite(code)) return null;
	const mods = modsOf(param);
	const named: Record<number, string> = { 27: "escape", 13: "return", 9: "tab", 127: "backspace", 32: "space" };
	if (code === 9 && mods.shift) return key("tab", { shift: true, alt: mods.alt, ctrl: mods.ctrl });
	if (named[code]) return key(named[code] as string, { ctrl: mods.ctrl, alt: mods.alt });
	if (code === 8) return key("backspace", { ctrl: true, alt: mods.alt });
	const pad = KEYPAD[code];
	if (pad) {
		// As omp decodes them: digits and operators stay text without a modifier, else (or always) the navigation key.
		if (pad.text !== undefined && !mods.ctrl && !mods.alt && !mods.shift) return key(pad.text);
		return pad.nav ? key(pad.nav, mods) : key(pad.text as string, mods);
	}
	// Kitty reports other keys without a legacy byte (media, lone modifiers, F13 and up) in the private-use area.
	if (code < 32 || code > 0x10ffff || /\p{Co}/u.test(String.fromCodePoint(code))) return null;
	const ch = String.fromCodePoint(code);
	const lower = ch.toLowerCase();
	const letter = lower !== ch.toUpperCase();
	if (mods.ctrl) return key(lower, { ctrl: true, alt: mods.alt });
	if (letter) return key(mods.shift ? ch.toUpperCase() : lower, { shift: mods.shift, alt: mods.alt });
	const text = mods.shift && shifted !== undefined ? String.fromCodePoint(shifted) : ch;
	return key(text, { alt: mods.alt });
}

/** Incremental parser. Feed chunks; call `flush()` when a lone ESC has waited long enough (about 50 ms). */
export class InputParser {
	private buf = "";
	private decoder = new TextDecoder("utf-8");

	/** True while a partial escape sequence is buffered (the caller should arm its flush timer). */
	get pending(): boolean {
		return this.buf.length > 0;
	}

	feed(chunk: string | Uint8Array): InputEvent[] {
		this.buf += typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
		return this.drain(false);
	}

	/** Give up waiting: a buffered lone ESC becomes `escape`; a truncated sequence is discarded after it. */
	flush(): InputEvent[] {
		return this.drain(true);
	}

	private drain(final: boolean): InputEvent[] {
		const out: InputEvent[] = [];
		let s = this.buf;
		let i = 0;
		while (i < s.length) {
			const ch = s[i] as string;
			if (ch !== ESC) {
				const cp = s.codePointAt(i) as number;
				const text = String.fromCodePoint(cp);
				out.push(charKey(text, false));
				i += text.length;
				continue;
			}
			if (i + 1 >= s.length) {
				if (final) {
					out.push(key("escape"));
					i += 1;
				}
				break;
			}
			const next = s[i + 1] as string;
			if (next === "[") {
				const parsed = this.csi(s, i, out);
				if (parsed === "wait") {
					if (final) {
						out.push(key("escape"));
						i += 1;
						continue;
					}
					break;
				}
				i = parsed;
			} else if (next === "O") {
				if (i + 2 >= s.length) {
					if (final) {
						out.push(key("escape"));
						i += 1;
						continue;
					}
					break;
				}
				const name = SS3_LETTERS[s[i + 2] as string];
				if (name) out.push(key(name));
				i += 3;
			} else if (next === ESC) {
				out.push(key("escape", { alt: true }));
				i += 2;
			} else {
				const cp = s.codePointAt(i + 1) as number;
				const text = String.fromCodePoint(cp);
				out.push(charKey(text, true));
				i += 1 + text.length;
			}
		}
		this.buf = s.slice(i);
		s = this.buf;
		return out;
	}

	/** Parse one CSI sequence at `i`; returns the index after it, or "wait" when it is incomplete. */
	private csi(s: string, i: number, out: InputEvent[]): number | "wait" {
		let j = i + 2;
		while (j < s.length && j - i < MAX_SEQUENCE) {
			const c = s.charCodeAt(j);
			if (c >= 0x40 && c <= 0x7e) break;
			j++;
		}
		if (j >= s.length) return j - i >= MAX_SEQUENCE ? i + 2 : "wait";
		if (j - i >= MAX_SEQUENCE) return i + 2;
		const final = s[j] as string;
		const body = s.slice(i + 2, j);
		const end = j + 1;
		if (final === "~" && body === "200") {
			const stop = s.indexOf(PASTE_END, end);
			if (stop < 0) return "wait";
			out.push({ type: "paste", text: s.slice(end, stop) });
			return stop + PASTE_END.length;
		}
		if (body.startsWith("<") && (final === "M" || final === "m")) {
			const ev = this.mouse(body.slice(1), final === "m");
			if (ev) out.push(ev);
			return end;
		}
		if (body === "" && (final === "I" || final === "O")) {
			out.push({ type: "focus", focused: final === "I" });
			return end;
		}
		const nums = body.split(";").map(p => Number.parseInt(p, 10));
		if (final === "u" && /^[0-9:;]+$/.test(body)) {
			const [cps = "", modsPart = "1"] = body.split(";");
			const [code, shifted] = cps.split(":").map(p => (p === "" ? undefined : Number.parseInt(p, 10)));
			const [param, event] = modsPart.split(":").map(p => Number.parseInt(p, 10));
			const ev = codeKey(code ?? Number.NaN, shifted, param || 1, event || 1);
			if (ev) out.push(ev);
		} else if (final === "~" && nums[0] === 27 && nums.length === 3) {
			const ev = codeKey(nums[2] ?? Number.NaN, undefined, nums[1] ?? 1);
			if (ev) out.push(ev);
		} else if (final === "Z") {
			out.push(key("tab", { shift: true }));
		} else if (final === "~") {
			const name = TILDE_KEYS[nums[0] ?? -1];
			if (name) out.push(key(name, modsOf(nums[1] ?? 1)));
		} else if (CSI_LETTERS[final] && /^[0-9;]*$/.test(body)) {
			out.push(key(CSI_LETTERS[final] as string, modsOf(nums[1] ?? 1)));
		}
		return end;
	}

	private mouse(body: string, release: boolean): MouseEvent | null {
		const parts = body.split(";").map(p => Number.parseInt(p, 10));
		const [b, x, y] = parts;
		if (b === undefined || x === undefined || y === undefined || [b, x, y].some(Number.isNaN)) return null;
		const low = b & 3;
		const button = low === 0 ? "left" : low === 1 ? "middle" : low === 2 ? "right" : undefined;
		const mods = { shift: Boolean(b & 4), ctrl: Boolean(b & 16) };
		const cell = { x: Math.max(0, x - 1), y: Math.max(0, y - 1), ...mods };
		if (b & 64) {
			if (low > 1) return null;
			return { type: "mouse", kind: "wheel", button: undefined, by: low === 0 ? -1 : 1, ...cell };
		}
		if (release) return { type: "mouse", kind: "up", button, ...cell };
		if (b & 32) return { type: "mouse", kind: "move", button, ...cell };
		return { type: "mouse", kind: "down", button, ...cell };
	}
}
