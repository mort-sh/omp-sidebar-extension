import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { glyphFile, outline, puaCodepoints } from "../scripts/nerd-glyphs";

describe("nerd-glyphs", () => {
	test("outline returns the path of a known icon and throws for an absent one", () => {
		expect(outline(0xf47c).d).toMatch(/^M-?\d/);
		expect(() => outline(0xe000)).toThrow(/U\+E000.*bun run nerd-glyphs/);
	});

	test("every Nerd Font codepoint used in src/ has a committed outline (else run `bun run nerd-glyphs`)", () => {
		const src = join(import.meta.dir, "..", "src");
		const used = new Set<number>();
		for (const f of readdirSync(src, { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".ts")))
			for (const cp of puaCodepoints(readFileSync(join(src, f), "utf8"))) used.add(cp);
		expect(used.size).toBeGreaterThan(0);
		const missing = [...used].filter(cp => !glyphFile().glyphs[cp.toString(16)]).map(cp => cp.toString(16));
		expect(missing).toEqual([]);
	});
});
