import { describe, expect, test } from "bun:test";
import { renderGreeting } from "../src/render";

const fakeTheme = { fg: (_color: string, text: string) => text } as Parameters<typeof renderGreeting>[2];

describe("renderGreeting", () => {
	test("includes the name and run count", () => {
		expect(renderGreeting("Ada", 2, fakeTheme)).toBe("sidebar-extension: hello, Ada (run #2)");
	});
});
