// Smoke-only extension for scripts/inline-turn-smoke.ts: the real extension, its settings file pointed at the scratch
// file named by FT_SMOKE_SETTINGS and no split-pane host in its environment, so the tree shows in omp's inline view.
import { createExtension, defaultDeps } from "../src/extension";

const env = { ...process.env };
for (const key of ["WT_SESSION", "TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_SESSION_NAME"]) delete env[key];

export default createExtension({ ...defaultDeps(), env, settingsFile: process.env.FT_SMOKE_SETTINGS ?? "" });
