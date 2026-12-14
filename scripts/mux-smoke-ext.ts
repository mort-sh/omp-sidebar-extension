// Smoke-only extension for scripts/herdr-smoke.ts: the real extension, environment untouched (so it finds the pane host
// it runs in), with its settings file pointed at the scratch file named by FT_SMOKE_SETTINGS.
import { createExtension, defaultDeps } from "../src/extension";

export default createExtension({ ...defaultDeps(), settingsFile: process.env.FT_SMOKE_SETTINGS ?? "" });
