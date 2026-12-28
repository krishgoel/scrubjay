import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// Everything is bundled, so the built app carries no node_modules.
export default defineConfig({
	main: {
		// A public build reads no MAIN_VITE_ value at all, from .env or anywhere.
		envPrefix: process.env.SCRUBJAY_PUBLIC ? "NO_PROJECT_" : "MAIN_VITE_",
		build: {
			externalizeDeps: false,
			rollupOptions: {
				// The second entry is the utility process that reads files.
				input: {
					index: "src/main/index.ts",
					reader: "src/main/sync/worker.ts",
				},
			},
		},
	},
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
