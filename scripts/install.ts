#!/usr/bin/env bun
/**
 * Registers this extension in omp's user config (`~/.omp/agent/config.yml`, top-level
 * `extensions:` array), so it's auto-discovered by every session (not just ones started
 * with `-e <path>`). omp resolves a directory entry via its `package.json`'s `omp.extensions`
 * field.
 *
 * Idempotent: safe to run repeatedly; every other key in the file is preserved untouched.
 *
 * `--dry-run` prints what would change without writing. `OMP_CONFIG_PATH` overrides the
 * target file (used for testing without touching the real config).
 */
import * as os from "node:os";
import * as path from "node:path";
import { parseDocument } from "yaml";

const repoDir = path.resolve(import.meta.dir, "..");
const configPath = process.env.OMP_CONFIG_PATH ?? path.join(os.homedir(), ".omp", "agent", "config.yml");
const dryRun = process.argv.includes("--dry-run");

const file = Bun.file(configPath);
const raw = (await file.exists()) ? await file.text() : "";
const doc = parseDocument(raw, { keepSourceTokens: true });

const existing = (doc.get("extensions") as { toJSON(): unknown[] } | undefined)?.toJSON() ?? [];
if (existing.includes(repoDir)) {
	console.log(`Already installed: ${configPath} already lists ${repoDir}`);
} else if (dryRun) {
	console.log(`[dry-run] would add ${repoDir} to extensions in ${configPath}`);
} else {
	doc.set("extensions", [...existing, repoDir]);
	await Bun.write(configPath, doc.toString());
	console.log(`Installed sidebar-extension into ${configPath}`);
}
