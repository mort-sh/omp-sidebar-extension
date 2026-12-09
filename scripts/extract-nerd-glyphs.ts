#!/usr/bin/env bun
// Rewrites scripts/nerd-glyphs.json: the outline of every Nerd Font icon that src/ uses, taken from the pinned
// Symbols Nerd Font Mono, so `bun run screenshots` can draw the icons as vector paths (GitHub shows README SVGs
// without web fonts, and Nerd Font codepoints are Private Use Area glyphs that need the font).
//
//   bun run nerd-glyphs                  download the pinned release asset, verify it, extract
//   bun run nerd-glyphs --font <ttf>     use a local copy of SymbolsNerdFontMono-Regular.ttf (still verified)
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import opentype from "opentype.js";
import { GLYPHS_FILE, type GlyphFile, type GlyphOutline, puaCodepoints } from "./nerd-glyphs";

const RELEASE = "v3.5.1";
const ASSET = "NerdFontsSymbolsOnly.tar.xz";
const FONT_FILE = "SymbolsNerdFontMono-Regular.ttf";
const SHA256 = "fe471e538392f51910faab985fa8e192a39dd3426125edd15b71b3680df0e749";
const URL = `https://github.com/ryanoasis/nerd-fonts/releases/download/${RELEASE}/${ASSET}`;

/** Throws, so `finally` blocks (the download's temp dir) still run; the top level reports it and exits 1. */
const fail = (message: string): never => {
	throw new Error(message);
};

/** Every PUA codepoint written in src/**\/*.ts, as a literal character or a `\u` escape. */
function usedCodepoints(dir: string): number[] {
	const found = new Set<number>();
	const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".ts"));
	for (const file of files) for (const cp of puaCodepoints(readFileSync(join(dir, file), "utf8"))) found.add(cp);
	return [...found].sort((a, b) => a - b);
}

async function fontBytes(): Promise<Buffer> {
	const i = process.argv.indexOf("--font");
	if (i >= 0) {
		const path = process.argv[i + 1] ?? fail("--font needs a path");
		return readFileSync(path);
	}
	const dir = mkdtempSync(join(tmpdir(), "nerd-glyphs-"));
	try {
		console.log(`downloading ${URL}`);
		const res = await fetch(URL);
		if (!res.ok) fail(`download failed: HTTP ${res.status}`);
		writeFileSync(join(dir, ASSET), Buffer.from(await res.arrayBuffer()));
		const tar = Bun.spawnSync(["tar", "-xJf", ASSET, FONT_FILE], { cwd: dir, stderr: "pipe" });
		if (tar.exitCode !== 0) fail(`tar failed: ${tar.stderr.toString()}`);
		return readFileSync(join(dir, FONT_FILE));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function main(): Promise<void> {
	const bytes = await fontBytes();
	const sha = createHash("sha256").update(bytes).digest("hex");
	if (sha !== SHA256) fail(`font sha256 ${sha} is not the pinned ${SHA256} (${FONT_FILE} from ${RELEASE})`);
	const font = opentype.parse(new Uint8Array(bytes).buffer);

	const used = usedCodepoints(join(import.meta.dir, "..", "src"));
	const glyphs: Record<string, GlyphOutline> = {};
	const missing: string[] = [];
	for (const cp of used) {
		const key = cp.toString(16);
		const glyph = font.charToGlyph(String.fromCodePoint(cp));
		if (!glyph || glyph.index === 0) {
			missing.push(`U+${key.toUpperCase()}`);
			continue;
		}
		// y grows downwards with the baseline at 0, as SVG draws it; integer font units keep the file byte-stable.
		const d = glyph.getPath(0, 0, font.unitsPerEm).toPathData(0);
		const b = glyph.getBoundingBox();
		glyphs[key] = { d, advance: glyph.advanceWidth ?? font.unitsPerEm, bbox: [b.x1, b.y1, b.x2, b.y2] };
	}
	if (missing.length) fail(`${FONT_FILE} ${RELEASE} has no glyph for ${missing.join(", ")}`);

	const out: GlyphFile = {
		source: { release: RELEASE, asset: ASSET, font: FONT_FILE, sha256: SHA256 },
		unitsPerEm: font.unitsPerEm,
		ascender: font.ascender,
		descender: font.descender,
		glyphs,
	};
	writeFileSync(GLYPHS_FILE, `${JSON.stringify(out, null, "\t")}\n`);
	console.log(`wrote scripts/nerd-glyphs.json: ${used.length} glyphs`);
}

try {
	await main();
} catch (e) {
	console.error(`nerd-glyphs: ${e instanceof Error ? e.message : String(e)}`);
	process.exit(1);
}
