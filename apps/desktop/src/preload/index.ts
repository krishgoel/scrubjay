import {
	type DesktopCall,
	type DesktopEvent,
	type DesktopInput,
	type DesktopOutput,
	desktopContract,
	desktopEvents,
} from "@scrubjay/core";
import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import { CALL, eventChannel } from "../channels.ts";
import type { Reply } from "../main/bridge.ts";

const scrubjay = {
	async call<Name extends DesktopCall>(
		name: Name,
		input: DesktopInput<Name>,
	): Promise<DesktopOutput<Name>> {
		if (!Object.hasOwn(desktopContract, name)) throw new Error("Not allowed.");
		const reply: Reply = await ipcRenderer.invoke(CALL, name, input);
		if (!reply.ok) throw new Error(reply.error);
		return reply.value as DesktopOutput<Name>;
	},
	/** Returns a function that stops listening. */
	on<Name extends keyof typeof desktopEvents>(
		name: Name,
		listener: (payload: DesktopEvent<Name>) => void,
	): () => void {
		if (!Object.hasOwn(desktopEvents, name)) throw new Error("Not allowed.");
		const receive = (_: IpcRendererEvent, payload: DesktopEvent<Name>) =>
			listener(payload);
		ipcRenderer.on(eventChannel(name), receive);
		return () => {
			ipcRenderer.removeListener(eventChannel(name), receive);
		};
	},
};

export type Scrubjay = typeof scrubjay;

contextBridge.exposeInMainWorld("scrubjay", scrubjay);
