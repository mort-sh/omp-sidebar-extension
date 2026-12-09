// opentype.js 2.0.0 ships no types: only the part scripts/extract-nerd-glyphs.ts uses.
declare module "opentype.js" {
	type BoundingBox = { x1: number; y1: number; x2: number; y2: number };
	type Path = { toPathData(decimalPlaces?: number): string };
	type Glyph = {
		index: number;
		advanceWidth?: number;
		getPath(x: number, y: number, fontSize: number): Path;
		getBoundingBox(): BoundingBox;
	};
	type Font = { unitsPerEm: number; ascender: number; descender: number; charToGlyph(ch: string): Glyph };
	const opentype: { parse(buffer: ArrayBuffer): Font };
	export default opentype;
}
