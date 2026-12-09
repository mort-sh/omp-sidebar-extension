// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
import { afterEach, describe, expect, test } from "bun:test";
import { dirname, drivesOn, inside, isAbsolute, join, posix, relative, resolve, tidy, useDrives } from "../src/paths";
import { readTargets } from "../src/shell";

afterEach(() => useDrives(false));

describe("posix paths", () => {
	test("join does not double a trailing slash", () => {
		expect(join("/", "a")).toBe("/a");
		expect(join("/r", "a")).toBe("/r/a");
	});

	test("dirname stops at the root", () => {
		expect(dirname("/a/b")).toBe("/a");
		expect(dirname("/a")).toBe("/");
		expect(dirname("a")).toBe("/");
	});

	test("inside is a path-segment test, not a string prefix test", () => {
		expect(inside("/r", "/r")).toBe(true);
		expect(inside("/r", "/r/x")).toBe(true);
		expect(inside("/r", "/rx")).toBe(false);
		expect(inside("/", "/x")).toBe(true);
	});

	test("relative", () => {
		expect(relative("/r", "/r/a/b")).toBe("a/b");
		expect(relative("/r", "/r")).toBe("");
		expect(relative("/", "/a")).toBe("a");
	});

	test("resolve collapses dot segments, never climbs above the root and expands ~", () => {
		expect(resolve("/a/b", "../c")).toBe("/a/c");
		expect(resolve("/a", "./x/./y")).toBe("/a/x/y");
		expect(resolve("/a", "/b/../c")).toBe("/c");
		expect(resolve("/a", "..")).toBe("/");
		expect(resolve("/a", "../../..")).toBe("/");
		expect(resolve("/a", "~/f", "/home/u")).toBe("/home/u/f");
		expect(resolve("/a", "~", "/home/u")).toBe("/home/u");
		expect(resolve("/a", "~/f")).toBe("/a/~/f");
		expect(resolve("/home/k", "/home/k/proj/./src/..")).toBe("/home/k/proj");
	});

	test("posix leaves paths alone and drives are off by default", () => {
		expect(drivesOn()).toBe(false);
		expect(posix("a\\b")).toBe("a\\b");
		expect(isAbsolute("C:/x")).toBe(false);
	});
});

describe("Windows drive handling", () => {
	test("posix converts backslashes and MSYS drive prefixes", () => {
		useDrives(true);
		expect(drivesOn()).toBe(true);
		expect(posix("C:\\Users\\k\\proj")).toBe("C:/Users/k/proj");
		expect(posix("/c/Users/k")).toBe("C:/Users/k");
		expect(posix("/c")).toBe("C:/");
		expect(posix("/home/k")).toBe("/home/k");
	});

	test("dirname keeps the drive root", () => {
		useDrives(true);
		expect(dirname("C:/Users/k")).toBe("C:/Users");
		expect(dirname("C:/Users")).toBe("C:/");
		expect(dirname("C:/")).toBe("C:/");
	});

	test("isAbsolute accepts drive paths", () => {
		useDrives(true);
		expect(isAbsolute("C:/x")).toBe(true);
		expect(isAbsolute("x/y")).toBe(false);
	});

	test("resolve works across drives and stops at the drive root", () => {
		useDrives(true);
		expect(resolve("C:/Users/k", "..")).toBe("C:/Users");
		expect(resolve("C:/Users", "..")).toBe("C:/");
		expect(resolve("C:/Users", "../..")).toBe("C:/");
		expect(resolve("C:/a", "D:\\x\\y")).toBe("D:/x/y");
		expect(resolve("C:/Users/k", "/c/tmp")).toBe("C:/tmp");
		expect(resolve("C:/w", "~/f", "C:/Users/k")).toBe("C:/Users/k/f");
		expect(tidy("C:")).toBe("C:/");
	});

	test("readTargets keeps drive letters when pulling paths out of grep-style output", () => {
		useDrives(true);
		expect(readTargets("rg foo", "C:/w", "C:/x/y.ts:12:foo\n")).toEqual(["C:/x/y.ts"]);
		expect(readTargets("cat C:/x/y.ts", "C:/w", "")).toEqual(["C:/x/y.ts"]);
	});
});
