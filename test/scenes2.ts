import { frameOf, NOW, press, repoScene, type Scene, tool } from "./scenes";
import { makeWorld, start } from "./world";

export const ROOT = "/w/worktrunk-extension";

export async function openedRepo(options: Parameters<typeof makeWorld>[1] = {}): Promise<Scene> {
	const s = await repoScene(options);
	await press(s, `${ROOT}/.claude`);
	await press(s, `${ROOT}/.claude/agents`);
	await press(s, `${ROOT}/src`);
	return s;
}

export async function bigScene(count = 30): Promise<Scene> {
	const names = Array.from(
		{ length: count },
		(_, i) => [`file${String(i).padStart(2, "0")}.txt`, "file"] as [string, "file"],
	);
	const s = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: "/w/big",
			top: "",
			dirs: { "/w/big": names },
			status: "",
			numstat: "",
		},
		{ column: "age" },
	);
	await start(s);
	return s;
}

export async function cjkScene(): Promise<Scene> {
	const s = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: "/w/c",
			top: "",
			dirs: {
				"/w/c": [
					["日本語のファイル名がとても長い.txt", "file"],
					["🎉party.md", "file"],
					["e\u0301a.ts", "file"],
					["a日b.ts", "file"],
				],
			},
			status: "",
			numstat: "",
			mtimes: { "/w/c/🎉party.md": NOW - 30_000 },
		},
		{ column: "age" },
	);
	await start(s);
	return s;
}

export async function previewScene(): Promise<Scene> {
	const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}\tcol`).join("\n");
	const s = makeWorld(
		{
			os: "linux",
			env: { HOME: "/home/k" },
			cwd: "/w/p",
			top: "",
			dirs: { "/w/p": [["a.ts", "file"]] },
			files: { "/w/p/a.ts": body },
			status: "",
			numstat: "",
		},
		{ open: "preview" },
	);
	await start(s);
	await press(s, "/w/p/a.ts");
	await press(s, "/w/p/a.ts");
	return s;
}

export type Built = {
	scene: Scene;
	size: { columns: number; rows: number };
	ui?: Partial<import("../src/pane/render").PaneUi>;
};

/** The scenes whose plain-text grids are pinned in `grids.ts`. */
export const SCENES: Record<string, () => Promise<Built>> = {
	repo: async () => {
		const scene = await openedRepo();
		await press(scene, `${ROOT}/src/render.ts`);
		await tool(scene, { tool: "Bash", command: "git branch feat; echo" });
		await scene.clock.settle();
		return { scene, size: { columns: 48, rows: 30 } };
	},
	narrow: async () => ({ scene: await openedRepo(), size: { columns: 24, rows: 14 } }),
	scrollbar: async () => {
		const scene = await bigScene();
		frameOf(scene, { columns: 30, rows: 12 });
		scene.ctl.rowsScrollTo(0.5);
		return { scene, size: { columns: 30, rows: 12 } };
	},
	nohint: async () => ({ scene: await bigScene(), size: { columns: 40, rows: 8 } }),
	search: async () => {
		const scene = await bigScene();
		await scene.ctl.searchInput("file1");
		await scene.clock.settle();
		return { scene, size: { columns: 30, rows: 12 }, ui: { focus: "search", caret: 3 } };
	},
	hover: async () => {
		const scene = await bigScene();
		scene.ctl.headerHover("refresh", true);
		return { scene, size: { columns: 40, rows: 6 } };
	},
	cjk: async () => ({ scene: await cjkScene(), size: { columns: 28, rows: 10 } }),
	preview: async () => ({ scene: await previewScene(), size: { columns: 40, rows: 10 } }),
};
