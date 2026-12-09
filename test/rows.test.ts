// Ported from data-goblin/claude-code-filetree v0.2.26 (MIT, Copyright (c) 2026 Kurt Buhler).
import { expect, test } from "bun:test";
import { cutRows, faint, MAX_ROWS, moreRowsText, shimmer } from "../src/rows";

test("faint pulls a colour toward #262626", () => {
	expect(faint("#6b7280")).toBe("#3b3d41");
	expect(faint("#262626")).toBe("#262626");
});

test("shimmer: the band's centre is brightest and the colour fades with distance", () => {
	const palette = ["p0", "p1", "p2", "p3"];
	expect(shimmer(2, 3.75, 5, palette)).toBe("p3");
	expect(shimmer(3, 3.75, 5, palette)).toBe("p2");
	expect(shimmer(4, 3.75, 5, palette)).toBe("p1");
	expect(shimmer(0, 0, 5, palette)).toBe("p0");
	expect(shimmer(0, 0, 5, [])).toBe("#f97316");
});

test("cutRows keeps rows until the byte budget or the row cap is hit", () => {
	expect(cutRows(new Array(10).fill(0), () => 100)).toBe(10);
	expect(cutRows(new Array(2000).fill(0), () => 1)).toBe(MAX_ROWS);
	expect(cutRows(new Array(5).fill(0), () => 30_000)).toBe(2);
	expect(moreRowsText(7)).toBe("  … 7 more rows, collapse folders or use search");
});
