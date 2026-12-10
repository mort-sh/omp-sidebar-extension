import { expect, test } from "bun:test";
import { join } from "node:path";

test("the README pictures match what the pane draws now (else run `bun run screenshots`)", () => {
	const run = Bun.spawnSync(["bun", join(import.meta.dir, "..", "scripts", "screenshots.ts"), "--check"], {
		stderr: "pipe",
		stdout: "pipe",
	});
	expect(run.stderr.toString()).toBe("");
	expect(run.exitCode).toBe(0);
}, 20_000);
