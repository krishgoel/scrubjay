import { defineConfig } from "electron-vite";
import app from "./electron.vite.config.ts";

// The app's build with one other main entry, written where the app never looks.
// Spread, not merged: merging would keep the app's own entries beside this one.
export default defineConfig({
	main: {
		build: {
			...app.main?.build,
			outDir: "out-demo/main",
			rollupOptions: { input: { main: "demo/main.ts" } },
		},
	},
	preload: { build: { ...app.preload?.build, outDir: "out-demo/preload" } },
	renderer: { ...app.renderer, build: { outDir: "out-demo/renderer" } },
});
