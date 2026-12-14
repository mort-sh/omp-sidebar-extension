// JSON-lines IPC contract between the omp extension (glue) and the standalone sidebar pane program.
//
// Transport: a local socket (unix socket, Windows named pipe, or `tcp://127.0.0.1:<port>`). Every message is one
// JSON object followed by "\n", UTF-8. When the pane was started with `--token <t>` it writes `<t>\n` as the very
// first line, before any message (a transport preamble, not a message). Unknown message types are ignored.
import type { ToolCall, ToolResult } from "./controller";
import type { Options } from "./host";

/** Messages the omp extension sends to the pane. */
export type OmpMessage =
	/**
	 * First message. `options.nerdHint` tells the pane the host already uses a Nerd Font. `autosize` (absent = off): the
	 * pane fits its width to the tree, at most `size` of the window and at most `max` columns (the smaller wins), at
	 * least `min` columns (default 30, never past that cap), where it can resize itself (tmux, Zellij). `stateFile`
	 * (absent = kept in memory): the JSON file the pane keeps its state in across sessions (the z list's visits).
	 */
	| {
			t: "hello";
			options: Options;
			cwd: string;
			sessionId: string;
			light: boolean;
			columns: number;
			autosize?: { size: number; min?: number; max?: number };
			stateFile?: string;
	  }
	/** A tool is about to run (`cwd` is omp's current directory). */
	| { t: "toolStart"; call: ToolCall; cwd: string }
	/** The tool with this call id finished. */
	| { t: "toolEnd"; id: string; result: ToolResult; cwd: string }
	/** The tool with this call id threw instead of returning. */
	| { t: "toolFailed"; id: string }
	/** A prompt was submitted (the pane's selected-file context is injected by the glue, see `selected`). */
	| { t: "prompt"; text: string; cwd: string }
	/** omp's working directory changed. */
	| { t: "cwd"; cwd: string }
	/** The session was cleared, resumed or forked. */
	| { t: "restart"; source: "clear" | "resume" | "fork"; cwd: string }
	/** The `/filetree [path]` command; answered with `reply` carrying the same `id`. */
	| { t: "command"; args: string; columns: number; id: number }
	/** The host's colour scheme changed. */
	| { t: "light"; light: boolean }
	/** The pane got (or should take) focus. */
	| { t: "focus" }
	/** Exit now. */
	| { t: "bye" }
	/** Inline pane (`--inline`): the size of the view omp draws its frames in. */
	| { t: "size"; columns: number; rows: number }
	/** Inline pane: raw terminal input (keys and bracketed pastes) typed into the view. */
	| { t: "input"; data: string }
	/** Inline pane: the view is shown (frames wanted) or hidden (no painting, no ticking). */
	| { t: "shown"; shown: boolean };

/** Messages the pane sends to the omp extension. */
export type PaneMessage =
	/** Sent once the pane has started its controller after `hello`. */
	| { t: "ready" }
	/** The tree's selected file changed (`null` = none). Sent on every change, never repeated. */
	| { t: "selected"; path: string | null }
	/** A short notice for the user. */
	| { t: "toast"; text: string }
	/** Answer to `command`. */
	| { t: "reply"; id: number; text: string }
	/**
	 * The pane's own column count after a resize the user made settled (never after one the pane asked for while
	 * auto-sizing, nor a window resize it fits itself to). `of` is the window's column count where the pane can read it
	 * (tmux), else omp's as last reported by `hello`/`command` (0 when never reported), so the glue can remember a ratio.
	 */
	| { t: "width"; columns: number; of: number }
	/** The right column the user stopped on (header button or `e`): omp saves it as the `column` setting. */
	| { t: "column"; column: Options["column"] }
	/** The user closed the pane. */
	| { t: "closed" }
	/**
	 * Inline pane: a finished frame, sent only when it changed. `lines` are exactly `rows` lines of exactly `columns`
	 * cells with SGR codes; `cursor` is the caret cell while the search input is focused.
	 */
	| { t: "frame"; lines: string[]; cursor: { x: number; y: number } | null };

/** One wire line for a message (JSON + "\n"). */
export function encode(msg: OmpMessage | PaneMessage): string {
	return `${JSON.stringify(msg)}\n`;
}

/** Incremental decoder: feed chunks (strings or UTF-8 bytes, split anywhere), get the complete messages. */
export class LineDecoder<T extends { t: string } = OmpMessage | PaneMessage> {
	private decoder = new TextDecoder("utf-8");
	private buf = "";

	/** Blank lines, malformed JSON and values without a string `t` are dropped silently. */
	feed(chunk: string | Uint8Array): T[] {
		this.buf += typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
		const out: T[] = [];
		let nl = this.buf.indexOf("\n");
		while (nl >= 0) {
			const line = this.buf.slice(0, nl).trim();
			this.buf = this.buf.slice(nl + 1);
			nl = this.buf.indexOf("\n");
			if (!line) continue;
			try {
				const value: unknown = JSON.parse(line);
				if (value && typeof value === "object" && typeof (value as { t?: unknown }).t === "string")
					out.push(value as T);
			} catch {}
		}
		return out;
	}
}
