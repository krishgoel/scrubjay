export const connectorName = "Scrubjay";
export const connectorDescription =
	"Search your Scrubjay meetings, AI conversations, and notes. Save useful context back to your library.";

// ChatGPT setup, as documented in OpenAI’s custom MCP guide.
export const chatgptSetup = {
	checkedOn: "2026-12-31",
	url: "https://chatgpt.com/plugins",
	docs: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt",
	start:
		"In ChatGPT on the web, open Plugins, choose Add custom MCP server, and paste these details.",
	approve:
		"Choose OAuth, create the plugin, and install it. Approve the request in Scrubjay.",
	unavailable:
		"If you don’t see Add custom MCP server, check whether your plan supports it or ask your workspace admin.",
} as const;

// Scrubjay app icon, resized to 32 × 32 for MCP clients.
export const connectorIcon =
	"data:image/png;base64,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" +
	"yBQfPXC1gAAAAASUVORK5CYII=";
