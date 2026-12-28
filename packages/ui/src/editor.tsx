import { useState } from "react";
import { dropDraft, keepDraft, readDraft } from "./drafts.ts";

export function useDraft<T>(key: string) {
	const [draft, setDraft] = useState(() => readDraft(key) as T | undefined);
	// Once a form has closed, focus goes back to the button that opened it.
	const [used, setUsed] = useState(false);
	const keep = (next: T | undefined) => {
		keepDraft(key, next);
		setDraft(next);
		setUsed(true);
	};
	/** Closes the form once what it sent is saved. */
	const saved = (sent: T) => {
		dropDraft(key, sent);
		setDraft((now) => (now === sent ? undefined : now));
		setUsed(true);
	};
	return [draft, keep, used, saved] as const;
}

/**
 * Escape would leave the page. In a form it closes an untouched one, or any where
 * the screen says Escape is Cancel.
 */
export function escapeForm(
	event: { stopPropagation(): void; nativeEvent: { isComposing: boolean } },
	{
		changed,
		escapeCancels,
	}: { changed: boolean; escapeCancels?: boolean | undefined },
	onCancel: () => void,
) {
	event.stopPropagation();
	if (event.nativeEvent.isComposing) return;
	if (escapeCancels || !changed) onCancel();
}

/** Fields with Save and Cancel. ⌘Return saves from any field. */
export function EditForm({
	busy,
	error,
	ready,
	changed,
	escapeCancels,
	onSave,
	onCancel,
	children,
}: {
	escapeCancels?: boolean;
	busy: boolean;
	/** Why the last save was refused, in the app's own words. */
	error: string | undefined;
	ready: boolean;
	changed: boolean;
	onSave: () => void;
	onCancel: () => void;
	children: React.ReactNode;
}) {
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (ready && !busy) onSave();
			}}
			onKeyDown={(event) => {
				if (event.key === "Enter" && event.metaKey) {
					event.preventDefault();
					event.currentTarget.requestSubmit();
				}
				if (event.key === "Escape")
					escapeForm(event, { changed, escapeCancels }, onCancel);
			}}
		>
			<fieldset disabled={busy} className="flex flex-col gap-2">
				{children}
				<div className="flex gap-2">
					<button
						type="submit"
						className="button button-primary"
						disabled={!ready}
					>
						Save
					</button>
					<button type="button" className="button" onClick={onCancel}>
						Cancel
					</button>
				</div>
			</fieldset>
			{error !== undefined && (
				<p role="alert" className="pt-2 text-danger-text">
					{error} Your text is still here.
				</p>
			)}
		</form>
	);
}
