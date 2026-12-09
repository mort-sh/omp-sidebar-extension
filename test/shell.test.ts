// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
import { describe, expect, test } from "bun:test";
import { chainOf, gitActions, readOnly, readTargets, segments } from "../src/shell";

describe("segments", () => {
	test("splits on separators and keeps quoted words whole", () => {
		expect(segments('a "b c" d && e | f; g')).toEqual([["a", "b c", "d"], ["e"], ["f"], ["g"]]);
	});

	test("comments and backslash escapes", () => {
		expect(segments("# note\nls")).toEqual([["ls"]]);
		expect(segments("echo a\\ b")).toEqual([["echo", "a b"]]);
	});

	test("an unterminated quote falls back to a plain split", () => {
		expect(segments('echo "abc && ls')).toEqual([["echo", '"abc'], ["ls"]]);
	});

	test("redirect ampersands are not separators", () => {
		expect(segments("ls 2>&1 | wc")).toEqual([["ls", "2>&1"], ["wc"]]);
	});
});

describe("gitActions", () => {
	test("a commit", () => {
		expect(gitActions("git commit -m x")).toMatchObject([
			{ kind: "git commit", verb: "commit", running: "committing", done: "committed", tone: "green" },
		]);
	});

	test("global -C is skipped to find the verb", () => {
		expect(gitActions("git -C dir push")).toMatchObject([{ kind: "git push", verb: "push", tone: "teal" }]);
	});

	test("env prefixes are stripped and `checkout --` is a restore that keeps the checkout kind", () => {
		expect(gitActions("env FOO=1 git checkout -- f")).toMatchObject([
			{ kind: "git checkout", verb: "restore", running: "restoring", tone: "red" },
		]);
		expect(gitActions("FOO=1 git checkout main")).toMatchObject([{ kind: "git checkout", verb: "checkout" }]);
	});

	test("git branch is read-only until it gets a name", () => {
		expect(gitActions("git branch")).toEqual([]);
		expect(gitActions("git branch -a")).toEqual([]);
		expect(gitActions("git branch foo")).toMatchObject([{ kind: "git branch", verb: "branch" }]);
	});

	test("other read-only forms", () => {
		expect(gitActions("git status && git log --oneline | head")).toEqual([]);
		expect(gitActions("git stash list")).toEqual([]);
		expect(gitActions("git stash")).toMatchObject([{ kind: "git stash" }]);
		expect(gitActions("git tag")).toEqual([]);
		expect(gitActions("git tag -l 'v*'")).toEqual([]);
		expect(gitActions("git tag v1")).toMatchObject([{ kind: "git tag" }]);
	});

	test("gh pull requests and several actions in one line", () => {
		expect(gitActions("gh pr create --fill")).toMatchObject([
			{ kind: "gh pr create", verb: "pr create", running: "opening PR", done: "opened PR" },
		]);
		expect(gitActions("gh pr list")).toEqual([]);
		expect(gitActions("git add -A && git commit -m x; git push").map(a => a.kind)).toEqual([
			"git add",
			"git commit",
			"git push",
		]);
	});

	test("init and clone are marked so the repo gets re-detected", () => {
		expect(gitActions("git init")[0]?.init).toBe(true);
		expect(gitActions("git commit -m x")[0]?.init).toBeUndefined();
	});

	test("quoted text is not a command", () => {
		expect(gitActions('echo "git push"')).toEqual([]);
	});
});

describe("chainOf", () => {
	test("counts segments and tells plain && chains apart", () => {
		expect(chainOf("git push")).toEqual({ size: 1, and: true });
		expect(chainOf("a && b")).toEqual({ size: 2, and: true });
		expect(chainOf("a && b || c")).toEqual({ size: 3, and: false });
		expect(chainOf("a; b")).toEqual({ size: 2, and: false });
		expect(chainOf("a | b")).toEqual({ size: 2, and: false });
		expect(chainOf('echo "a && b"')).toEqual({ size: 1, and: true });
	});
});

describe("readOnly", () => {
	test("readers and harmless builtins", () => {
		expect(readOnly("cat a.ts")).toBe(true);
		expect(readOnly("cd x && ls")).toBe(true);
		expect(readOnly("FOO=1 grep x f")).toBe(true);
		expect(readOnly("git log | head")).toBe(true);
		expect(readOnly("git status")).toBe(true);
	});

	test("redirects write, except to /dev/null and fd duplication", () => {
		expect(readOnly("echo hi > a.txt")).toBe(false);
		expect(readOnly("echo hi >> a.txt")).toBe(false);
		expect(readOnly("ls 2>/dev/null")).toBe(true);
		expect(readOnly("ls 2>&1")).toBe(true);
	});

	test("sed -i and find actions write", () => {
		expect(readOnly("sed s/a/b/ f")).toBe(true);
		expect(readOnly("sed -i s/a/b/ f")).toBe(false);
		expect(readOnly("find . -name x")).toBe(true);
		expect(readOnly("find . -delete")).toBe(false);
		expect(readOnly("find . -exec rm {}")).toBe(false);
	});

	test("anything else is a writer", () => {
		expect(readOnly("rm a")).toBe(false);
		expect(readOnly("git commit -m x")).toBe(false);
		expect(readOnly("ls && rm a")).toBe(false);
		expect(readOnly("git clean -fd")).toBe(false);
	});
});

describe("readTargets", () => {
	test("cd moves the base directory of later readers", () => {
		expect(readTargets("cd sub && cat a.ts", "/w", "")).toEqual(["/w/sub/a.ts"]);
	});

	test("the first argument of a search tool is a pattern, and its output lists paths", () => {
		const stdout = "src/a.ts:12:foo\nsrc/b.ts:3-bar\nREADME.md\nmy file.txt:1:x\n";
		expect(readTargets("rg pattern src", "/w", stdout)).toEqual([
			"/w/src",
			"/w/src/a.ts",
			"/w/src/b.ts",
			"/w/README.md",
		]);
	});

	test("-e supplies the pattern so the first plain argument is a path; globs and writers are skipped", () => {
		expect(readTargets("grep -n -e foo a.ts", "/w", "")).toEqual(["/w/a.ts"]);
		expect(readTargets("cat *.ts", "/w", "")).toEqual([]);
		expect(readTargets("rm a.ts", "/w", "")).toEqual([]);
		expect(readTargets("sed -i s/a/b/ a.ts", "/w", "")).toEqual([]);
	});

	test("~ expands with the home argument and absolute paths stay", () => {
		expect(readTargets("cat ~/x /etc/hosts", "/w", "", "/home/u")).toEqual(["/home/u/x", "/etc/hosts"]);
	});

	test("results are capped at 60 paths", () => {
		const stdout = Array.from({ length: 100 }, (_, i) => `f${i}.ts`).join("\n");
		const out = readTargets("find .", "/w", stdout);
		expect(out).toHaveLength(60);
		expect(out[0]).toBe("/w");
		expect(out[1]).toBe("/w/f0.ts");
	});

	test("only the first 400 output lines are read", () => {
		const stdout = Array.from({ length: 500 }, (_, i) => `g${i}.ts`).join("\n");
		const out = readTargets("rg x", "/w", stdout);
		expect(out).toHaveLength(60);
		expect(readTargets("rg x", "/w", `${"\n".repeat(400)}late.ts`)).toEqual([]);
	});
});
