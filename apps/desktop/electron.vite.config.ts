import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// Everything is bundled, so the built app carries no node_modules.
export default defineConfig({
	main: { build: { externalizeDeps: false } },
	preload: {
		build: {
			externalizeDeps: false,
			// A sandboxed preload must be CommonJS.
			rollupOptions: {
				output: { format: "cjs", entryFileNames: "[name].cjs" },
			},
		},
	},
	renderer: { plugins: [react(), tailwindcss()] },
});
