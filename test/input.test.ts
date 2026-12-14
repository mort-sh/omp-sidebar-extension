import { describe, expect, test } from "bun:test";
import { type InputEvent, InputParser } from "../src/pane/input";

const parse = (s: string) => new InputParser().feed(s);
const k = (key: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): InputEvent => ({
	type: "key",
	key,
	ctrl: Boolean(m.ctrl),
	shift: Boolean(m.shift),
	alt: Boolean(m.alt),
});

describe("keys", () => {
	test("named keys from CSI and SS3 sequences", () => {
		expect(parse("\x1b[A\x1b[B\x1b[C\x1b[D")).toEqual([k("up"), k("down"), k("right"), k("left")]);
		expect(parse("\x1bOA\x1bOB\x1bOC\x1bOD")).toEqual([k("up"), k("down"), k("right"), k("left")]);
		expect(parse("\x1b[H\x1b[F\x1b[1~\x1b[4~\x1b[7~\x1b[8~")).toEqual([
			k("home"),
			k("end"),
			k("home"),
			k("end"),
			k("home"),
			k("end"),
		]);
		expect(parse("\x1b[5~\x1b[6~\x1b[3~\x1b[2~")).toEqual([k("pageup"), k("pagedown"), k("delete"), k("insert")]);
		expect(parse("\x1bOP\x1b[15~")).toEqual([k("f1"), k("f5")]);
	});

	test("return, tab, backspace, space and escape-less control keys", () => {
		expect(parse("\r\t \x7f")).toEqual([k("return"), k("tab"), k("space"), k("backspace")]);
		expect(parse("\x1b[Z")).toEqual([k("tab", { shift: true })]);
		expect(parse("\x03\x01\x1a")).toEqual([k("c", { ctrl: true }), k("a", { ctrl: true }), k("z", { ctrl: true })]);
	});

	test("printable characters; uppercase letters carry shift", () => {
		expect(parse("jY/é日🎉")).toEqual([k("j"), k("Y", { shift: true }), k("/"), k("é"), k("日"), k("🎉")]);
		expect(parse("5@")).toEqual([k("5"), k("@")]);
	});

	test("modifiers on CSI keys and alt+char", () => {
		expect(parse("\x1b[1;5A")).toEqual([k("up", { ctrl: true })]);
		expect(parse("\x1b[1;2D")).toEqual([k("left", { shift: true })]);
		expect(parse("\x1b[3;3~")).toEqual([k("delete", { alt: true })]);
		expect(parse("\x1bx")).toEqual([k("x", { alt: true })]);
		expect(parse("\x1b\x1b")).toEqual([k("escape", { alt: true })]);
	});

	test("several sequences in one chunk keep their order", () => {
		expect(parse("a\x1b[Bb\x1b[<0;5;6Mc")).toEqual([
			k("a"),
			k("down"),
			k("b"),
			{ type: "mouse", kind: "down", button: "left", x: 4, y: 5, ctrl: false, shift: false },
			k("c"),
		]);
	});
});

describe("escape handling across chunks", () => {
	test("a lone ESC waits and becomes escape on flush", () => {
		const p = new InputParser();
		expect(p.feed("\x1b")).toEqual([]);
		expect(p.pending).toBe(true);
		expect(p.flush()).toEqual([k("escape")]);
		expect(p.pending).toBe(false);
		expect(p.flush()).toEqual([]);
	});

	test("a sequence split across chunks is joined", () => {
		const p = new InputParser();
		expect(p.feed("\x1b")).toEqual([]);
		expect(p.feed("[")).toEqual([]);
		expect(p.feed("1;5")).toEqual([]);
		expect(p.feed("B")).toEqual([k("down", { ctrl: true })]);
		expect(p.feed("\x1b[<0;1")).toEqual([]);
		expect(p.feed("2;3M")).toEqual([
			{ type: "mouse", kind: "down", button: "left", x: 11, y: 2, ctrl: false, shift: false },
		]);
	});

	test("ESC followed by a typed key after a flush is two events", () => {
		const p = new InputParser();
		p.feed("\x1b");
		expect(p.flush()).toEqual([k("escape")]);
		expect(p.feed("j")).toEqual([k("j")]);
	});

	test("flush of a truncated sequence yields escape and the rest as text", () => {
		const p = new InputParser();
		expect(p.feed("\x1b[1;")).toEqual([]);
		expect(p.flush()).toEqual([k("escape"), k("["), k("1"), k(";")]);
	});

	test("UTF-8 bytes split in the middle of a character", () => {
		const p = new InputParser();
		const bytes = new TextEncoder().encode("日");
		expect(p.feed(bytes.slice(0, 1))).toEqual([]);
		expect(p.feed(bytes.slice(1))).toEqual([k("日")]);
	});
});

describe("paste and focus", () => {
	test("bracketed paste keeps control characters and newlines as text", () => {
		expect(parse("\x1b[200~line1\nline\t2 \x1b[A\x1b[201~z")).toEqual([
			{ type: "paste", text: "line1\nline\t2 \x1b[A" },
			k("z"),
		]);
	});

	test("a paste split over chunks is delivered once it ends", () => {
		const p = new InputParser();
		expect(p.feed("\x1b[200~ab")).toEqual([]);
		expect(p.feed("cd\x1b[20")).toEqual([]);
		expect(p.feed("1~")).toEqual([{ type: "paste", text: "abcd" }]);
	});

	test("focus in and out", () => {
		expect(parse("\x1b[I\x1b[O")).toEqual([
			{ type: "focus", focused: true },
			{ type: "focus", focused: false },
		]);
	});
});

describe("SGR mouse", () => {
	const m = (
		kind: "down" | "up" | "move" | "wheel",
		button: "left" | "middle" | "right" | undefined,
		x: number,
		y: number,
		extra = {},
	) => ({
		type: "mouse" as const,
		kind,
		button,
		x,
		y,
		ctrl: false,
		shift: false,
		...extra,
	});

	test("press, release and the three buttons with 0-based coordinates", () => {
		expect(parse("\x1b[<0;1;1M\x1b[<0;1;1m")).toEqual([m("down", "left", 0, 0), m("up", "left", 0, 0)]);
		expect(parse("\x1b[<1;10;20M")).toEqual([m("down", "middle", 9, 19)]);
		expect(parse("\x1b[<2;10;20M\x1b[<2;10;20m")).toEqual([m("down", "right", 9, 19), m("up", "right", 9, 19)]);
	});

	test("motion with and without a button held", () => {
		expect(parse("\x1b[<35;7;8M")).toEqual([m("move", undefined, 6, 7)]);
		expect(parse("\x1b[<32;7;8M")).toEqual([m("move", "left", 6, 7)]);
	});

	test("wheel up and down", () => {
		expect(parse("\x1b[<64;3;4M")).toEqual([m("wheel", undefined, 2, 3, { by: -1 })]);
		expect(parse("\x1b[<65;3;4M")).toEqual([m("wheel", undefined, 2, 3, { by: 1 })]);
	});

	test("modifier bits: shift 4, ctrl 16", () => {
		expect(parse("\x1b[<4;2;2M")).toEqual([m("down", "left", 1, 1, { shift: true })]);
		expect(parse("\x1b[<16;2;2M")).toEqual([m("down", "left", 1, 1, { ctrl: true })]);
		expect(parse("\x1b[<84;2;2M")).toEqual([m("wheel", undefined, 1, 1, { by: -1, shift: true, ctrl: true })]);
	});
});

test("garbage is tolerated", () => {
	expect(parse("\x1b[999;;;q\x1b[<;;M\x1b[?1;2c\x1bOZ")).toEqual([]);
	expect(parse(`\x1b[${"9".repeat(80)}j`).at(-1)).toEqual(k("j"));
	expect(parse("a\x1b[Zb")).toEqual([k("a"), k("tab", { shift: true }), k("b")]);
});

test("kitty CSI-u and modifyOtherKeys keys equal their legacy bytes", () => {
	const legacy = (s: string) => {
		const p = new InputParser();
		return [...p.feed(s), ...p.flush()];
	};
	const cases: [string, string[]][] = [
		["\x1b", ["\x1b[27u", "\x1b[27;1u", "\x1b[27;1:1u", "\x1b[27;1;27~"]],
		["\x03", ["\x1b[99;5u", "\x1b[27;5;99~"]],
		["\x02", ["\x1b[98;5u", "\x1b[98;5:1u", "\x1b[27;5;98~"]],
		["\x15", ["\x1b[117;5u", "\x1b[27;5;117~"]],
		["A", ["\x1b[97;2u", "\x1b[97:65;2u", "\x1b[27;2;65~"]],
		["\r", ["\x1b[13u"]],
		["\x1b[Z", ["\x1b[9;2u"]],
	];
	for (const [bytes, forms] of cases) {
		for (const form of forms) expect([form, parse(form)]).toEqual([form, legacy(bytes)]);
	}
	// Key releases (event type 3) and kitty's private-use function keys give nothing.
	expect(parse("\x1b[98;5:3u")).toEqual([]);
	expect(parse("\x1b[57441;2u")).toEqual([]);
});

test("a bracketed paste as omp hands it to the view is one paste event", () => {
	expect(new InputParser().feed("\x1b[200~src/a b.ts\x1b[201~")).toEqual([{ type: "paste", text: "src/a b.ts" }]);
});

test("Caps Lock and Num Lock in a kitty or modifyOtherKeys modifier change nothing", () => {
	const ctrlB = parse("\x02");
	for (const form of ["\x1b[98;133u", "\x1b[98;69u", "\x1b[27;133;98~"])
		expect([form, parse(form)]).toEqual([form, ctrlB]);
	expect(parse("\x1b[1;133A")).toEqual(parse("\x1b[1;5A"));
});

test("kitty keypad keys decode like the keys they stand for", () => {
	const cases: [string, InputEvent[]][] = [
		["\x1b[57414u", parse("\r")],
		["\x1b[57417u", parse("\x1b[D")],
		["\x1b[57419u", parse("\x1b[A")],
		["\x1b[57421u", parse("\x1b[5~")],
		["\x1b[57422u", parse("\x1b[6~")],
		["\x1b[57423u", parse("\x1b[H")],
		["\x1b[57424;129u", parse("\x1b[F")],
		["\x1b[57399u", parse("0")],
		["\x1b[57399;129u", parse("0")],
		["\x1b[57411u", parse("*")],
		["\x1b[57406;5u", [k("home", { ctrl: true })]],
	];
	for (const [form, want] of cases) expect([form, parse(form)]).toEqual([form, want]);
});

test("modifyOtherKeys Shift+letter in xterm's form (the shifted keysym) and the unshifted form", () => {
	expect(parse("\x1b[27;2;72~")).toEqual(parse("H"));
	expect(parse("\x1b[27;2;104~")).toEqual(parse("H"));
});
