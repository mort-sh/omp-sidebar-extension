import { expect, test } from "bun:test";
import { mapToolCall, mapToolResult, type ToolResultEventLike, unwrapHeader } from "../src/tool-map";

const posix = { win: false, unwrap: unwrapHeader };
const win = { win: true, unwrap: unwrapHeader };
const ev = (toolName: string, input: unknown, toolCallId = "c1") => ({ toolCallId, toolName, input });
const res = (toolName: string, input: unknown, details: unknown, extra: Partial<ToolResultEventLike> = {}) => ({
	...ev(toolName, input),
	content: [{ type: "text", text: "out" }],
	details,
	isError: false,
	...extra,
});

test("bash maps to a shell call and a result with stdout and exit code", () => {
	expect(mapToolCall(ev("bash", { command: "ls" }), "/w", posix)).toEqual([
		{ id: "c1", kind: "shell", command: "ls" },
	]);
	const started = mapToolCall(ev("bash", { command: "ls" }), "/w", posix);
	expect(mapToolResult(res("bash", { command: "ls" }, { exitCode: 2 }), "/w", started, posix)).toEqual([
		{ id: "c1", result: { isError: true, stdout: "out" } },
	]);
	expect(mapToolResult(res("bash", { command: "ls" }, undefined), "/w", started, posix)[0]?.result.isError).toBe(
		false,
	);
});

test("read strips selectors and resolves against the cwd; URLs and internal schemes are skipped", () => {
	const paths = (p: string) =>
		mapToolCall(ev("read", { path: p }), "/w", posix).flatMap(c => (c.kind === "read" ? [c.path] : []));
	expect(paths("src/a.ts:50-80")).toEqual(["/w/src/a.ts"]);
	expect(paths("src/a.ts:raw")).toEqual(["/w/src/a.ts"]);
	expect(paths("/abs/b.ts:-20")).toEqual(["/abs/b.ts"]);
	expect(paths("https://example.com/x")).toEqual([]);
	expect(paths("local://notes.md")).toEqual([]);
	expect(paths("skill://foo")).toEqual([]);
	expect(paths("a.ts;b.ts:1-3")).toEqual(["/w/a.ts", "/w/b.ts"]);
	const two = mapToolCall(ev("read", { path: "a.ts;b.ts" }), "/w", posix);
	expect(two.map(c => c.id)).toEqual(["c1#0", "c1#1"]);
});

test("Windows paths are normalised", () => {
	const calls = mapToolCall(ev("read", { path: "src\\a.ts" }), "C:\\proj", win);
	expect(calls).toEqual([{ id: "c1", kind: "read", path: "C:/proj/src/a.ts" }]);
});

test("write unwraps hashline headers", () => {
	expect(mapToolCall(ev("write", { path: "[src/a.ts#1A2B]", content: "x" }), "/w", posix)).toEqual([
		{ id: "c1", kind: "write", path: "/w/src/a.ts" },
	]);
});

test("edit: single and multi-file inputs, hashline and apply_patch headers", () => {
	const hashline = "[a.ts#AAAA]\nPUT 1:\n+x\n[b/c.ts#BBBB]\nPUT 2:\n+y\n";
	const calls = mapToolCall(ev("edit", { input: hashline }), "/w", posix);
	expect(calls).toEqual([
		{ id: "c1#0", kind: "write", path: "/w/a.ts" },
		{ id: "c1#1", kind: "write", path: "/w/b/c.ts" },
	]);
	const patch = "*** Begin Patch\n*** Update File: x.ts\n@@\n-a\n+b\n*** Add File: y.ts\n+z\n*** End Patch";
	expect(mapToolCall(ev("edit", { input: patch }), "/w", posix).map(c => (c.kind === "write" ? c.path : ""))).toEqual([
		"/w/x.ts",
		"/w/y.ts",
	]);
	expect(mapToolCall(ev("edit", { input: "[a.ts#AAAA]\nPUT 1:\n+x" }), "/w", posix)[0]?.id).toBe("c1");
});

test("edit results use the real file list from the details and mark per-file failures", () => {
	const input = { input: "[a.ts#AAAA]\nPUT 1:\n+x" };
	const started = mapToolCall(ev("edit", input), "/w", posix);
	const out = mapToolResult(
		res("edit", input, { perFileResults: [{ path: "/w/a.ts" }, { path: "/w/z.ts", isError: true }] }),
		"/w",
		started,
		posix,
	);
	expect(out).toEqual([
		{ id: "c1", result: { isError: false } },
		{ id: "c1#1", call: { id: "c1#1", kind: "write", path: "/w/z.ts" }, result: { isError: true } },
	]);
	const moved = mapToolResult(res("edit", input, { path: "/w/other.ts" }), "/w", started, posix);
	expect(moved[0]).toEqual({
		id: "c1",
		call: { id: "c1", kind: "write", path: "/w/other.ts" },
		result: { isError: false },
	});
});

test("grep, glob and find results carry the matched files", () => {
	const g = mapToolResult(res("grep", {}, { files: ["a.ts", "/abs/b.ts"], cwd: "/w/sub" }), "/w", [], posix);
	expect(g).toEqual([{ id: "c1", result: { isError: false, filenames: ["/w/sub/a.ts", "/abs/b.ts"] } }]);
	const f = mapToolResult(res("find", {}, { hits: [{ rel: "x/y.ts" }], cwd: "/w" }), "/w", [], posix);
	expect(f[0]?.result.filenames).toEqual(["/w/x/y.ts"]);
	expect(mapToolCall(ev("glob", { pattern: "*" }), "/w", posix)).toEqual([{ id: "c1", kind: "search" }]);
});

test("unknown tools map to nothing", () => {
	expect(mapToolCall(ev("todo_write", {}), "/w", posix)).toEqual([]);
	expect(mapToolResult(res("todo_write", {}, {}), "/w", [], posix)).toEqual([]);
});
