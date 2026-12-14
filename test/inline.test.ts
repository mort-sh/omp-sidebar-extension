import { expect, test } from "bun:test";
import { frameRows, inlineColumns, inlineHint, inlineRows, isHideKey, markCell } from "../src/inline";
import { parseChord } from "../src/keys";

test("Ctrl+B always hides the view, and so does a configured toggle key, in their legacy, kitty and modifyOtherKeys forms", () => {
	for (const key of ["\x02", "\x1b[98;5u", "\x1b[98;5:1u", "\x1b[98:66;5u", "\x1b[27;5;98~"])
		expect([key, isHideKey(key)]).toEqual([key, true]);
	for (const key of ["b", "\x1b[98;5:3u", "\x1b[98;6u", "\x1b[99;5u", "\x1b[200~\x02\x1b[201~"])
		expect([key, isHideKey(key)]).toEqual([key, false]);
});

test("the view takes about 60 % of the rows, leaves the transcript some, and never goes below 4 frame rows", () => {
	expect(inlineRows(40)).toBe(23);
	expect(inlineRows(24)).toBe(13);
	expect(inlineRows(60)).toBe(35);
	expect(inlineRows(10)).toBe(4);
	expect(inlineColumns(80)).toBe(80);
	expect(inlineColumns(300)).toBe(140);
});

test("the caret cell is drawn inverse, across SGR codes and wide characters", () => {
	expect(markCell("\x1b[1mab\x1b[0mcd", 2)).toBe("\x1b[1mab\x1b[0m\x1b[7mc\x1b[27md");
	expect(markCell("界x", 2)).toBe("界\x1b[7mx\x1b[27m");
	expect(markCell("ab", 2)).toBe("ab\x1b[7m \x1b[27m");
	expect(markCell("ab", 5)).toBe("ab");
});

test("frame rows are cut or padded to the view, with a notice before the first frame", () => {
	expect(frameRows(null, 2)).toEqual(["  starting the file tree…", ""]);
	expect(frameRows({ lines: ["a", "b", "c"], cursor: { x: 0, y: 1 } }, 2)).toEqual(["a", "\x1b[7mb\x1b[27m"]);
	expect(frameRows({ lines: ["a"], cursor: null }, 3)).toEqual(["a", "", ""]);
});

test("a configured toggle key also hides the view, and the hint names it", () => {
	const parsed = parseChord("alt+t");
	if (!("chord" in parsed)) throw new Error(parsed.error);
	for (const key of ["\x1bt", "\x1b[116;3u", "\x1b[27;3;116~", "\x02"])
		expect([key, isHideKey(key, parsed.chord)]).toEqual([key, true]);
	expect(isHideKey("t", parsed.chord)).toBe(false);
	expect(inlineHint("alt+t")).toBe("Alt+T or Ctrl+B back to the prompt · Ctrl+C close the tree");
	expect(inlineHint("off")).toBe(inlineHint("ctrl+b"));
});

test("Ctrl+B still hides the view with Caps Lock or Num Lock on (kitty and Ghostty report them)", () => {
	for (const key of ["\x1b[98;133u", "\x1b[98;69u", "\x1b[27;133;98~"])
		expect([key, isHideKey(key)]).toEqual([key, true]);
});
