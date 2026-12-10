// Lookup over scripts/nerd-glyphs.json, the committed outlines of the Nerd Font icons src/ uses
// (regenerate with `bun run nerd-glyphs`). Pure and offline, so `bun run screenshots` stays deterministic.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPua } from "./term-svg";

export type GlyphOutline = {
	/** SVG path data in font units, y down, baseline at 0. */
	d: string;
	advance: number;
	bbox: [number, number, number, number];
};
export type GlyphFile = {
	source: { release: string; asset: string; font: string; sha256: string };
	unitsPerEm: number;
	ascender: number;
	descender: number;
	/** Keyed by lower-case hex codepoint, ascending. */
	glyphs: Record<string, GlyphOutline>;
};

export const GLYPHS_FILE = join(import.meta.dir, "nerd-glyphs.json");

/** Every PUA codepoint in TypeScript source: literal characters, `\u{…}` / `\uXXXX` escapes and `0x…` numbers
 * (src/icons.ts and src/view.ts list icons as `String.fromCodePoint` arguments). */
export function puaCodepoints(source: string): Set<number> {
	const out = new Set<number>();
	for (const ch of source) {
		const cp = ch.codePointAt(0) ?? 0;
		if (isPua(cp)) out.add(cp);
	}
	for (const m of source.matchAll(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\b0x([0-9a-fA-F]{4,5})\b/g)) {
		const cp = Number.parseInt(m[1] ?? m[2] ?? m[3] ?? "", 16);
		if (isPua(cp)) out.add(cp);
	}
	return out;
}

let cached: GlyphFile | undefined;
export const glyphFile = (): GlyphFile => {
	cached ??= JSON.parse(readFileSync(GLYPHS_FILE, "utf8")) as GlyphFile;
	return cached;
};
