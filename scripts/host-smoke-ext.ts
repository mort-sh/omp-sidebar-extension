// Smoke-only extension for scripts/host-smoke.ts: the real extension with its dependencies pointed at a scratch setup.
// The pane runs in a 48x30 PTY owned by this process; every output chunk is appended to the log named by
// FT_SMOKE_LOG, followed by an "EXIT <code>" line when the pane ends. Settings come from FT_SMOKE_SETTINGS.
import { appendFileSync } from "node:fs";
import { createExtension, defaultDeps } from "../src/extension";

const log = process.env.FT_SMOKE_LOG ?? "";
const env = { ...process.env };
for (const key of ["WT_SESSION", "TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_SESSION_NAME"]) delete env[key];

export default createExtension({
	...defaultDeps(),
	env,
	settingsFile: process.env.FT_SMOKE_SETTINGS ?? "",
	async spawn(argv, cwd) {
		try {
			const paneEnv: Record<string, string | undefined> = { ...process.env, COLORTERM: "truecolor" };
			delete paneEnv.NO_COLOR;
			// The pane runs in a logged PTY, not a tmux or Zellij pane: it must not resize the developer's own pane.
			for (const key of ["TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_PANE_ID"]) delete paneEnv[key];
			const proc = Bun.spawn(argv, {
				cwd,
				env: paneEnv,
				terminal: {
					cols: 48,
					rows: 30,
					data(_t: unknown, data: Uint8Array) {
						appendFileSync(log, data);
					},
				},
			} as Parameters<typeof Bun.spawn>[1]);
			void proc.exited.then(code => appendFileSync(log, `\nEXIT ${code}\n`));
			return { ok: true };
		} catch (e) {
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
	},
});
