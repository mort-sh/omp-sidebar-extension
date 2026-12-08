import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from "../src/settings";

const tmpFile = path.join(os.tmpdir(), `sidebar-extension-settings-${process.pid}.json`);

afterEach(async () => {
	await fs.rm(tmpFile, { force: true });
});

describe("loadSettings", () => {
	test("falls back to defaults when the file is missing", async () => {
		expect(await loadSettings(tmpFile)).toEqual(DEFAULT_SETTINGS);
	});

	test("falls back to defaults when the file is malformed JSON", async () => {
		await fs.writeFile(tmpFile, "not json", "utf8");
		expect(await loadSettings(tmpFile)).toEqual(DEFAULT_SETTINGS);
	});

	test("falls back field-by-field when values are invalid", async () => {
		await fs.writeFile(tmpFile, JSON.stringify({ runCount: "five" }), "utf8");
		expect(await loadSettings(tmpFile)).toEqual(DEFAULT_SETTINGS);
	});

	test("round-trips a saved value", async () => {
		await saveSettings({ runCount: 3 }, tmpFile);
		expect(await loadSettings(tmpFile)).toEqual({ runCount: 3 });
	});
});
