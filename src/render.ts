/**
 * Pure render helpers, kept separate from src/extension.ts so they can be unit tested without
 * any ExtensionAPI wiring. Replace with whatever this extension actually needs to display.
 */
import type { Theme } from "@oh-my-pi/pi-coding-agent";

export function renderGreeting(name: string, runCount: number, theme: Theme): string {
	const label = theme.fg("accent", "sidebar-extension");
	return `${label}: hello, ${name} (run #${runCount})`;
}
