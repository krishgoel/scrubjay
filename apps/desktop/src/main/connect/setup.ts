// How to connect each AI, as data for the window. Vendors move their menus: check the pages in `docs` again
// before changing a step, and update the date for that guide.
import {
	chatgptSetup,
	connectorDescription,
	connectorName,
} from "@scrubjay/core";
import { ROUTINE_PROMPT } from "./routine.ts";

// Default date for guides without a newer verification date.
const DEFAULT_GUIDE_DATE = "2026-12-24";

export const TEST_PROMPT =
	"Call Scrubjay's get_context, then tell me what it says about me.";

export type Step = { text: string; copy?: string };

export type SetupGuide = {
	id: "claude_code" | "codex" | "claude" | "chatgpt" | "grok";
	name: string;
	checkedOn: string;
	/** Which plans can do this, as the vendor states it. */
	plans: string;
	connect: Step[];
	/** How to run the routine daily, or null where Scrubjay has none for this AI. */
	routine: Step[] | null;
	docs: string[];
};

const paste = { text: "Paste this as the instructions.", copy: ROUTINE_PROMPT };

/** `serverUrl` comes from the app's own build configuration, never from the window. */
export const setupGuides = (serverUrl: string): SetupGuide[] => [
	{
		id: "claude_code",
		name: "Claude Code",
		checkedOn: DEFAULT_GUIDE_DATE,
		plans: "Anthropic states no plan limit for adding a server.",
		connect: [
			{
				text: "Add the server.",
				copy: `claude mcp add --transport http --scope user scrubjay ${serverUrl}`,
			},
			{ text: "Sign in.", copy: "claude mcp login scrubjay" },
		],
		routine: [
			{
				text: "In the Claude desktop app, open the Code tab, click Scheduled, then New task.",
			},
			paste,
			{
				text: "Under Advanced settings turn on Only on this computer, pick a folder, and choose Daily.",
			},
			{
				text: "Click Run now once and always allow Scrubjay's tools. It runs only while the app is open and the Mac is awake.",
			},
		],
		docs: [
			"https://code.claude.com/docs/en/mcp",
			"https://code.claude.com/docs/en/desktop-scheduled-tasks",
		],
	},
	{
		id: "codex",
		name: "Codex",
		checkedOn: DEFAULT_GUIDE_DATE,
		plans: "OpenAI states no plan limit. A workspace admin can restrict tools.",
		connect: [
			{
				text: "Add the server.",
				copy: `codex mcp add scrubjay --url ${serverUrl}`,
			},
			{ text: "Sign in.", copy: "codex mcp login scrubjay" },
		],
		routine: [
			{
				text: "In the ChatGPT desktop app, ask a Codex chat to create a daily scheduled task.",
			},
			paste,
			{
				text: "Keep the Mac on and the app running. OpenAI does not say whether scheduled tasks can use this server, so run it once and check.",
			},
		],
		docs: [
			"https://learn.chatgpt.com/docs/extend/mcp",
			"https://learn.chatgpt.com/docs/automations",
		],
	},
	{
		id: "claude",
		name: "Claude",
		checkedOn: DEFAULT_GUIDE_DATE,
		plans:
			"All plans. Free allows one custom connector. On Team and Enterprise an owner adds it first.",
		connect: [
			{
				text: "Open claude.ai/customize/connectors, click Add, then Add custom connector.",
			},
			{ text: "Paste the address and click Continue.", copy: serverUrl },
			{ text: "Choose OAuth as the sign-in method, click Add and sign in." },
		],
		routine: [
			{
				text: "Open claude.ai/code/routines and click New task. This needs Pro, Max, Ultra, Team or Enterprise.",
			},
			paste,
			{
				text: "Choose a daily schedule, add no repository, and check that Scrubjay is among the connectors.",
			},
		],
		docs: [
			"https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp",
			"https://code.claude.com/docs/en/routines",
		],
	},
	{
		id: "chatgpt",
		name: "ChatGPT",
		checkedOn: chatgptSetup.checkedOn,
		plans: chatgptSetup.unavailable,
		connect: [
			{ text: chatgptSetup.start },
			{ text: "Name", copy: connectorName },
			{ text: "Description", copy: connectorDescription },
			{ text: "Server URL", copy: serverUrl },
			{ text: chatgptSetup.approve },
		],
		routine: null,
		docs: [chatgptSetup.docs],
	},
	{
		id: "grok",
		name: "Grok",
		checkedOn: DEFAULT_GUIDE_DATE,
		plans:
			"xAI says connectors are open to all users. On Business and Enterprise an admin adds it first.",
		connect: [
			{ text: "Open grok.com/connectors, click New Connector, then Custom." },
			{ text: "Paste the address and sign in.", copy: serverUrl },
		],
		routine: null,
		docs: ["https://docs.grok.com/grok/connectors"],
	},
];
