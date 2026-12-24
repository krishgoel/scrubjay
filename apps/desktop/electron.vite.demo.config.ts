import { defineConfig, mergeConfig } from "electron-vite";
import app from "./electron.vite.config.ts";

// The app's build with another main entry, written somewhere the app never looks.
export default defineConfig(
	mergeConfig(app, {
		main: {
			build: {
				outDir: "out-demo/main",
				rollupOptions: { input: { main: "demo/main.ts" } },
			},
		},
		preload: { build: { outDir: "out-demo/preload" } },
		renderer: { build: { outDir: "out-demo/renderer" } },
	}),
);
