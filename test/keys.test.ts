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
		["alt+shift+x", ["\x1b[120;4u", "\x1b[27;4;120~"], ["\x1bx", "\x1b[120;3u"]],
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
