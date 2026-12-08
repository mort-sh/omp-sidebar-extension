/**
 * Sidebar Extension — example extension; replace the example tool/command/hook below with
 * real behavior.
 *
 * Registers:
 * - `greet` tool — same greeting, callable by the LLM
 * - `/greet` slash command — send a greeting into the conversation
 * - `session_start` hook — notify once per session and bump the persisted run count
 */
import type { Static } from "@oh-my-pi/pi-ai";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { renderGreeting } from "./render";
import { loadSettings, type Settings, saveSettings } from "./settings";

export default function sidebarExtension(pi: ExtensionAPI): void {
	pi.setLabel("Sidebar Extension");
	const z = pi.zod;

	let settings: Settings = { runCount: 0 };

	pi.on("session_start", async (_event, ctx) => {
		settings = await loadSettings();
		ctx.ui.notify(`sidebar-extension loaded (run #${settings.runCount})`, "info");
	});

	const greetParams = z.object({ name: z.string().describe("Who to greet") });

	pi.registerTool({
		name: "greet",
		label: "Greet",
		description: "Return a greeting for the given name.",
		parameters: greetParams,
		loadMode: "discoverable",
		approval: "read",
		async execute(_toolCallId, params: Static<typeof greetParams>, _signal, _onUpdate, _ctx) {
			settings = { runCount: settings.runCount + 1 };
			await saveSettings(settings);
			return {
				content: [{ type: "text", text: `Hello, ${params.name}! (run #${settings.runCount})` }],
				details: { name: params.name, runCount: settings.runCount },
			};
		},
	});

	pi.registerCommand("greet", {
		description: "Send a greeting into the conversation",
		handler: async (args, ctx) => {
			const name = args.trim() || "there";
			settings = { runCount: settings.runCount + 1 };
			await saveSettings(settings);
			pi.sendMessage(
				{
					customType: "sidebar-extension",
					content: `Hello, ${name}! (run #${settings.runCount})`,
					display: true,
					attribution: "user",
				},
				{ triggerTurn: false },
			);
			ctx.ui.notify(renderGreeting(name, settings.runCount, ctx.ui.theme), "info");
		},
	});
}
