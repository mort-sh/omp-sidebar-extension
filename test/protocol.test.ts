import { expect, test } from "bun:test";
import { encode, LineDecoder, type OmpMessage, type PaneMessage } from "../src/protocol";

test("encode writes one JSON object per line", () => {
	const line = encode({ t: "toast", text: "héllo\nworld" });
	expect(line.endsWith("\n")).toBe(true);
	expect(line.slice(0, -1)).not.toContain("\n");
	expect(JSON.parse(line)).toEqual({ t: "toast", text: "héllo\nworld" });
});

test("LineDecoder joins split chunks and splits merged ones", () => {
	const d = new LineDecoder<PaneMessage>();
	const a = encode({ t: "ready" });
	const b = encode({ t: "selected", path: "/a/b" });
	expect(d.feed(a.slice(0, 5))).toEqual([]);
	expect(d.feed(a.slice(5) + b.slice(0, 7))).toEqual([{ t: "ready" }]);
	expect(d.feed(b.slice(7) + a)).toEqual([{ t: "selected", path: "/a/b" }, { t: "ready" }]);
});

test("LineDecoder keeps multi-byte characters split across byte chunks", () => {
	const d = new LineDecoder<PaneMessage>();
	const bytes = new TextEncoder().encode(encode({ t: "toast", text: "日本語 🎉" }));
	const out = [...d.feed(bytes.slice(0, 11)), ...d.feed(bytes.slice(11, 13)), ...d.feed(bytes.slice(13))];
	expect(out).toEqual([{ t: "toast", text: "日本語 🎉" }]);
});

test("LineDecoder drops blank, malformed and untyped lines without throwing", () => {
	const d = new LineDecoder<OmpMessage>();
	const out = d.feed(`\n  \n{"t":"bye"}\nnot json\n{"t":\n[1,2]\n{"x":1}\n{"t":5}\n\r\n{"t":"focus"}\r\n`);
	expect(out).toEqual([{ t: "bye" }, { t: "focus" }]);
});
