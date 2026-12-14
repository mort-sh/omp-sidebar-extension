import { expect, test } from "bun:test";
import { chordLabel, isChordInput, parseChord } from "../src/keys";

const chord = (text: string) => {
	const parsed = parseChord(text);
	if (!("chord" in parsed)) throw new Error(parsed.error);
	return parsed;
};

test("chords parse to omp's canonical key ids; bare typing keys and unknown words are refused", () => {
	expect(chord("Ctrl+B").id).toBe("ctrl+b");
	expect(chord("shift+ctrl+x").id).toBe("ctrl+shift+x");
	expect(chord("alt+esc").id).toBe("alt+escape");
	expect(chord("f5").id).toBe("f5");
	expect(chord("ctrl++").id).toBe("ctrl++");
	for (const bad of ["b", "enter", "ctrl+", "hyper+b", "ctrl+ctrl+b", "ctrl+f13", "ctrl+bb"])
		expect([bad, "error" in parseChord(bad)]).toEqual([bad, true]);
});

test("labels read as omp shows keys", () => {
	expect(chordLabel("ctrl+shift+x")).toBe("Ctrl+Shift+X");
	expect(chordLabel("f5")).toBe("F5");
	expect(chordLabel("ctrl++")).toBe("Ctrl++");
});

test("a chord's bytes are recognised in legacy, kitty and modifyOtherKeys forms", () => {
	const cases: [string, string[], string[]][] = [
		["ctrl+b", ["\x02", "\x1b[98;5u", "\x1b[98:66;5:1u", "\x1b[27;5;98~"], ["b", "\x1b[98;5:3u", "\x1b[98;6u"]],
		// xterm's modifyOtherKeys reports the keysym after Shift (88, "X"); kitty and fixterms the unshifted key (120).
		["alt+shift+x", ["\x1b[120;4u", "\x1b[27;4;88~", "\x1b[27;4;120~"], ["\x1bx", "\x1b[120;3u", "\x1b[27;3;88~"]],
		["f5", ["\x1b[15~"], ["\x1b[15;5~"]],
		["ctrl+f2", ["\x1b[1;5Q"], ["\x1bOQ"]],
		["ctrl+up", ["\x1b[1;5A"], ["\x1b[A"]],
		["alt+enter", ["\x1b\r", "\x1b[13;3u"], ["\r"]],
	];
	for (const [text, yes, no] of cases) {
		const { chord: c } = chord(text);
		for (const data of yes) expect([text, data, isChordInput(data, c)]).toEqual([text, data, true]);
		for (const data of no) expect([text, data, isChordInput(data, c)]).toEqual([text, data, false]);
	}
});

test("Caps Lock and Num Lock in a reported modifier do not hide the chord", () => {
	const { chord: ctrlB } = chord("ctrl+b");
	for (const data of ["\x1b[98;133u", "\x1b[98;69u", "\x1b[98;197:1u", "\x1b[27;69;98~", "\x1b[27;133;98~"])
		expect([data, isChordInput(data, ctrlB)]).toEqual([data, true]);
	expect(isChordInput("\x1b[98;21u", ctrlB)).toBe(false); // hyper is a modifier of its own
	expect(isChordInput("\x1b[15;129~", chord("f5").chord)).toBe(true);
	expect(isChordInput("\x1b[1;69Q", chord("ctrl+f2").chord)).toBe(true);
});

test("chords that would take over typing or editing are refused; F keys and non-text keys may stand alone", () => {
	for (const bad of ["shift+a", "shift+?", "shift+space", "shift+enter", "a", "?", "space", "tab", "escape"])
		expect([bad, parseChord(bad)]).toEqual([bad, { error: expect.stringContaining("needs ctrl, alt or super") }]);
	for (const bad of ["ctrl+m", "ctrl+i", "ctrl+h", "ctrl+j", "ctrl+[", "ctrl+3", "ctrl+8", "ctrl+alt+m"])
		expect([bad, parseChord(bad)]).toEqual([bad, { error: expect.stringContaining("sends the same byte as") }]);
	for (const good of ["f5", "shift+f5", "delete", "shift+pageup", "super+a", "alt+shift+a", "ctrl+shift+x", "alt+m"])
		expect([good, "id" in parseChord(good)]).toEqual([good, true]);
});
