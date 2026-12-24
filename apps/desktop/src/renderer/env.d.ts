import type { Scrubjay } from "../preload/index.ts";

declare global {
	interface Window {
		scrubjay: Scrubjay;
	}
}
