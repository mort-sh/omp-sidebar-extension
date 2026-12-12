import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	DEFAULT_SETTINGS,
	loadSettings,
	normalizeSettings,
	saveSettings,
	setSetting,
	toOptions,
} from "../src/settings";

const dirs: string[] = [];
const tmp = async () => {
	const d = await fs.mkdtemp(path.join(os.tmpdir(), "ft-settings-"));
	dirs.push(d);
	return path.join(d, "nested", "sidebar-extension.json");
};
afterEach(async () => {
	for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

test("round trip writes tab-indented JSON and reads it back", async () => {
	const file = await tmp();
	const s = {
		...DEFAULT_SETTINGS,
		glyphs: "plain" as const,
		size: 0.4,
		launch: "wezterm cli split-pane -- {command}",
	};
	await saveSettings(s, file);
	const text = await fs.readFile(file, "utf8");
	expect(text).toContain('\n\t"glyphs": "plain"');
	expect(text.endsWith("}\n")).toBe(true);
	expect(await loadSettings(file)).toEqual(s);
});

test("missing or corrupt files fall back to defaults; bad fields fall back one by one", async () => {
	const file = await tmp();
	expect(await loadSettings(file)).toEqual(DEFAULT_SETTINGS);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, "{nope");
	expect(await loadSettings(file)).toEqual(DEFAULT_SETTINGS);
	const mixed = normalizeSettings({ glyphs: "nerd", follow: "maybe", size: "big", launch: 3, column: "age" });
	expect(mixed).toEqual({ ...DEFAULT_SETTINGS, glyphs: "nerd", column: "age" });
});

test("a settings file from before the newer keys keeps its values and gets the new keys at their defaults", async () => {
	const file = await tmp();
	await fs.mkdir(path.dirname(file), { recursive: true });
	const old = {
		activity: "reads and writes",
		glyphs: "auto",
		follow: "on",
		start: "on",
		column: "date",
		hints: "on",
		open: "",
		edit: "",
		size: 0.3,
		launch: "",
	};
	await fs.writeFile(file, JSON.stringify(old));
	const loaded = await loadSettings(file);
	expect(loaded).toEqual({ ...DEFAULT_SETTINGS, start: "on", column: "date", size: 0.3 });
	expect(DEFAULT_SETTINGS).toMatchObject({ column: "age", headers: "on", collapse: "off" });
});

test("size is clamped to 0.1-0.6", () => {
	expect(normalizeSettings({ size: 5 }).size).toBe(0.6);
	expect(normalizeSettings({ size: 0.01 }).size).toBe(0.1);
	expect(normalizeSettings({ size: Number.NaN }).size).toBe(0.25);
	const r = setSetting(DEFAULT_SETTINGS, "size", "0.9");
	expect(r.ok && r.settings.size).toBe(0.6);
});

test("setSetting validates keys and values", () => {
	expect(setSetting(DEFAULT_SETTINGS, "glyphs", "bogus").ok).toBe(false);
	expect(setSetting(DEFAULT_SETTINGS, "nope", "x").ok).toBe(false);
	expect(setSetting(DEFAULT_SETTINGS, "size", "wide").ok).toBe(false);
	const ok = setSetting(DEFAULT_SETTINGS, "open", " editor ");
	expect(ok.ok && ok.settings.open).toBe("editor");
});

test("a value of \"\" or '' clears open, edit and launch, and the cleared value is saved empty", async () => {
	const file = await tmp();
	let s = { ...DEFAULT_SETTINGS, open: "code {path}", edit: "vim {path}", launch: "wezterm -- {command}" };
	for (const [key, raw] of [
		["launch", '""'],
		["open", "''"],
		["edit", '""'],
	] as const) {
		const r = setSetting(s, key, raw);
		if (!r.ok) throw new Error(r.error);
		s = r.settings;
	}
	await saveSettings(s, file);
	const saved = await loadSettings(file);
	expect([saved.launch, saved.open, saved.edit]).toEqual(["", "", ""]);
	const quoted = setSetting(DEFAULT_SETTINGS, "open", '"my editor" {path}');
	expect(quoted.ok && quoted.settings.open).toBe('"my editor" {path}');
});

test("pane options carry the host's nerd hint", () => {
	expect(toOptions(DEFAULT_SETTINGS, true).nerdHint).toBe(true);
	expect("size" in toOptions(DEFAULT_SETTINGS, false)).toBe(false);
});
