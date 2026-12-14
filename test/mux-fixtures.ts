// CLI output recorded from real runs (2026-12-14, macOS arm64): Herdr 0.9.5 in a private session and Orca 1.4.306's
// headless runtime (orcad) in a temp profile (docs/omp19-findings.md). cmux was not installed: its reply is the shape
// omp's cmux backend parses (`cmux.ts`), and its ids are UUIDs as cmux's own reports show them
// (manaflow-ai/cmux#17375), not a recording.
import { rmSync } from "node:fs";
import * as path from "node:path";
import type { TerminalLaunchCliRunner } from "@oh-my-pi/pi-coding-agent/subprocess/terminal-launch/types";

/** `herdr pane split w1:p1 --direction right --cwd <cwd> --no-focus`. */
export const HERDR_SPLIT = `${JSON.stringify({
	id: "cli:pane:split",
	result: {
		pane: {
			agent_status: "unknown",
			cwd: "/private/tmp/hds-MdHKyA/demo",
			focused: false,
			foreground_cwd: "/private/tmp/hds-MdHKyA/demo",
			pane_id: "w1:p2",
			revision: 0,
			scroll: { max_offset_from_bottom: 0, offset_from_bottom: 0, viewport_rows: 37 },
			tab_id: "w1:t1",
			terminal_id: "term_6629f3a9569a42",
			workspace_id: "w1",
		},
		type: "pane_info",
	},
})}\n`;

/** `herdr pane layout --pane w1:p2` right after that split: 134 columns, split in half. */
export const HERDR_LAYOUT = JSON.stringify({
	id: "cli:pane:layout",
	result: {
		layout: {
			area: { height: 39, width: 134, x: 0, y: 0 },
			focused_pane_id: "w1:p1",
			panes: [
				{ focused: true, pane_id: "w1:p1", rect: { height: 39, width: 67, x: 0, y: 0 } },
				{ focused: false, pane_id: "w1:p2", rect: { height: 39, width: 67, x: 67, y: 0 } },
			],
			splits: [{ direction: "right", id: "split_0_root", ratio: 0.5, rect: { height: 39, width: 134, x: 0, y: 0 } }],
			tab_id: "w1:t1",
			workspace_id: "w1",
			zoomed: false,
		},
		type: "pane_layout",
	},
});

/** `herdr pane layout --pane w1:p4`: p1 split again beside an existing pane p3 on the right. */
export const HERDR_LAYOUT_NESTED = JSON.stringify({
	id: "cli:pane:layout",
	result: {
		layout: {
			area: { height: 39, width: 134, x: 0, y: 0 },
			focused_pane_id: "w1:p1",
			panes: [
				{ focused: true, pane_id: "w1:p1", rect: { height: 39, width: 61, x: 0, y: 0 } },
				{ focused: false, pane_id: "w1:p4", rect: { height: 39, width: 60, x: 61, y: 0 } },
				{ focused: false, pane_id: "w1:p3", rect: { height: 39, width: 13, x: 121, y: 0 } },
			],
			splits: [
				{ direction: "right", id: "split_0_root", ratio: 0.9, rect: { height: 39, width: 134, x: 0, y: 0 } },
				{ direction: "right", id: "split_1_0", ratio: 0.5, rect: { height: 39, width: 121, x: 0, y: 0 } },
			],
			tab_id: "w1:t1",
			workspace_id: "w1",
			zoomed: false,
		},
		type: "pane_layout",
	},
});

export const ORCA_WORKTREE = "88d3f0bd-5702-4877-b753-2cf1837761a2::/private/tmp/ors-Ll8h/proj";
export const ORCA_PANE_KEY = "3198cc37-793b-4c2b-9528-2631ec25c541:3693a64d-dbd8-4ca4-9cb2-cd150b8087f6";
export const ORCA_OWN = "term_145ae6a6-4743-4832-94fe-0d7014d5514f";
export const ORCA_NEW = "term_b8befd48-c6e9-47b5-8297-9e835f196e34";

/** `orca terminal list --worktree=id:<worktree> --json` with omp's terminal alone. */
export const ORCA_LIST = JSON.stringify({
	id: "03a6c81e-f651-49df-82a4-dadbb75da17e",
	ok: true,
	result: {
		terminals: [
			{
				handle: ORCA_OWN,
				ptyId: `${ORCA_WORKTREE}@@72b58ec4`,
				incarnationId: "f44869ea-c398-40f6-923f-b127cf44a2bb",
				orphaned: false,
				worktreeId: ORCA_WORKTREE,
				worktreePath: "/private/tmp/ors-Ll8h/proj",
				branch: "",
				tabId: "3198cc37-793b-4c2b-9528-2631ec25c541",
				leafId: "3693a64d-dbd8-4ca4-9cb2-cd150b8087f6",
				title: null,
				connected: true,
				writable: true,
				lastOutputAt: null,
				preview: "K44FQ9741R-ML:proj jackipw1$",
				executionHostId: "local",
			},
		],
		hostScope: { hostIds: ["local"], omittedHostIds: [] },
		topologyRevisions: { [ORCA_WORKTREE]: 1 },
		totalCount: 1,
		truncated: false,
	},
	_meta: { runtimeId: "14edbf3a-aa76-45ac-82d4-21163ff357d1" },
});

/** `orca terminal split --terminal=<own> --direction=horizontal --command=<text> --json`. */
export const ORCA_SPLIT = JSON.stringify({
	id: "9b998d3a-abcb-4cb6-bacc-118ba99fde7e",
	ok: true,
	result: {
		split: {
			handle: ORCA_NEW,
			tabId: "3198cc37-793b-4c2b-9528-2631ec25c541",
			paneRuntimeId: -1,
			leafId: "ee4dd113-7357-4c90-97fe-33ecbcf6742b",
		},
	},
	_meta: { runtimeId: "14edbf3a-aa76-45ac-82d4-21163ff357d1" },
});

/** The environment of omp's pane in each host, as the runs above showed it (cmux: from its docs). */
export const HERDR_ENV = { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_TAB_ID: "w1:t1", HERDR_WORKSPACE_ID: "w1" };
export const ORCA_ENV = {
	ORCA_PANE_KEY,
	ORCA_WORKTREE_ID: ORCA_WORKTREE,
	ORCA_TERMINAL_HANDLE: ORCA_OWN,
	ORCA_CLI_COMMAND: "/tmp/ors-Ll8h/ud/cli/bin/orca",
};
export const CMUX_WORKSPACE = "5d0e3c2a-8b1f-4e6d-9a7c-2f4b6e8d1a3c";
export const CMUX_SURFACE = "b7e4a1d9-3c62-4f85-8e0b-9d1c7a5f2e46";
export const CMUX_PANE = "e2a9c4f7-6b13-4d08-a5e1-3f7b9c2d8a64";
export const CMUX_ENV = { CMUX_WORKSPACE_ID: CMUX_WORKSPACE, CMUX_SURFACE_ID: CMUX_SURFACE };

/**
 * A CLI runner for omp's launcher that answers from the recordings and keeps every argv it was given. On Herdr's
 * `pane run` it deletes the script omp wrote (`<tmp>/omp-herdr-*`), which would delete itself had it run.
 */
export function recordedCli(calls: string[][]): TerminalLaunchCliRunner {
	return async argv => {
		calls.push([...argv]);
		const words = argv.join(" ");
		if (words.includes(" pane split ")) return { stdout: HERDR_SPLIT, exitCode: 0 };
		if (words.includes(" pane run ")) {
			const script = argv.at(-1)?.replace(/^\/bin\/sh /, "") ?? "";
			if (/\/omp-herdr-[^/]+\/launch$/.test(script)) rmSync(path.dirname(script), { recursive: true, force: true });
			return { stdout: "", exitCode: 0 };
		}
		if (words.includes(" terminal list ")) return { stdout: ORCA_LIST, exitCode: 0 };
		if (words.includes(" terminal split ")) return { stdout: ORCA_SPLIT, exitCode: 0 };
		if (argv[0] === "cmux")
			return { stdout: JSON.stringify({ ok: true, data: { pane_id: CMUX_PANE } }), exitCode: 0 };
		return { stdout: "", exitCode: 1 };
	};
}
