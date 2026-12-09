// Scenarios shared by the render and app tests: real controller + fake host, rendered through renderPane.
import { defaultUi, type Frame, type PaneUi, renderPane, stripSgr } from "../src/pane/render";
import { view } from "../src/view";
import { makeWorld, start, tool, type World } from "./world";

export type Scene = ReturnType<typeof makeWorld>;

export const plain = (lines: string[]): string => lines.map(stripSgr).join("\n");

/** Render the controller's current state like the app does (view gets `rows - 1`; the close row is the renderer's). */
export function frameOf(
	scene: Scene,
	size: { columns: number; rows: number },
	ui: Partial<PaneUi> = {},
	color: "none" | "256" | "truecolor" = "truecolor",
): Frame {
	const v = view(scene.ctl, { columns: size.columns, rows: size.rows - 1 });
	return renderPane(v, { ...defaultUi(), ...ui }, size, { color });
}

export const NOW = 1_800_000_000_000;

/** A repo like the reference screenshot: branch with upstream, changed files, folders to open. */
export async function repoScene(options: Parameters<typeof makeWorld>[1] = {}): Promise<Scene> {
	const root = "/w/worktrunk-extension";
	const w: World = {
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: root,
		dirs: {
			[root]: [
				[".claude", "dir"],
				["src", "dir"],
				["test", "dir"],
				["AGENTS.md", "file"],
				["package.json", "file"],
			],
			[`${root}/.claude`]: [
				["agents", "dir"],
				["auto-format.sh", "file"],
			],
			[`${root}/.claude/agents`]: [["review.md", "file"]],
			[`${root}/src`]: [
				["extension.ts", "file"],
				["render.ts", "file"],
			],
		},
		mtimes: {
			[`${root}/AGENTS.md`]: NOW - 3 * 86_400_000,
			[`${root}/package.json`]: NOW - 12 * 60_000,
			[`${root}/.claude/auto-format.sh`]: NOW - 30_000,
		},
		status: "## main...origin/main [ahead 1]\0 M src/render.ts\0 M package.json\0?? notes.md\0",
		numstat: "10\t300\tsrc/render.ts\x0069\t26\tpackage.json\0",
	};
	const scene = makeWorld(w, { column: "age", ...options });
	await start(scene);
	return scene;
}

export async function press(scene: Scene, id: string): Promise<void> {
	await scene.ctl.rowsPress(id);
	await scene.clock.settle();
}

export { tool };
