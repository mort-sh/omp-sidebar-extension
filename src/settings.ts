/**
 * Example persisted settings: how many times the example command has been run. Stored as
 * JSON in omp's agent dir so they survive across sessions. Replace `Settings` with whatever
 * this extension actually needs to remember.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAgentDir } from "@oh-my-pi/pi-coding-agent";

export interface Settings {
	runCount: number;
}

export const DEFAULT_SETTINGS: Settings = { runCount: 0 };

export function defaultSettingsPath(): string {
	return path.join(getAgentDir(), "sidebar-extension.json");
}

/** Missing, unreadable, or malformed files fall back to defaults field by field. */
export async function loadSettings(file = defaultSettingsPath()): Promise<Settings> {
	let raw: unknown;
	try {
		raw = JSON.parse(await fs.readFile(file, "utf8"));
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
	const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	return {
		runCount:
			typeof data.runCount === "number" && Number.isFinite(data.runCount)
				? data.runCount
				: DEFAULT_SETTINGS.runCount,
	};
}

export async function saveSettings(settings: Settings, file = defaultSettingsPath()): Promise<void> {
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, `${JSON.stringify(settings, null, "\t")}\n`, "utf8");
}
