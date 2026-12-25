import type { MemoryId, NoteId, Project } from "@scrubjay/core";
import type { Client } from "./client.ts";
import { EditForm, type useDraft } from "./editor.tsx";
import { memoryInput } from "./edits.ts";
import { BLANK, MemoryFields, type MemoryText } from "./memory-fields.tsx";
import { Page } from "./parts.tsx";
import { useAction } from "./use-action.ts";

export type NoteText = { title: string; body: string };

export function NewMemory({
	client,
	projects,
	draft: [draft, setDraft, , saved],
	onClose,
	onMade,
}: {
	client: Client;
	projects: Project[];
	draft: ReturnType<typeof useDraft<MemoryText>>;
	onClose: () => void;
	onMade: (id: MemoryId) => void;
}) {
	const action = useAction();
	if (!draft) return null;
	return (
		<Page>
			<EditForm
				busy={action.busy}
				error={action.error}
				ready={draft.statement.trim() !== ""}
				changed={JSON.stringify(draft) !== JSON.stringify(BLANK)}
				onSave={() =>
					action.run(async () => {
						const { memory } = await client.call(
							"memories.save",
							memoryInput(draft),
						);
						saved(draft);
						onMade(memory.id);
					})
				}
				onCancel={() => {
					setDraft(undefined);
					onClose();
				}}
			>
				<MemoryFields value={draft} projects={projects} onChange={setDraft} />
			</EditForm>
		</Page>
	);
}

export function NewNote({
	client,
	draft: [draft, setDraft, , saved],
	onClose,
	onMade,
}: {
	client: Client;
	draft: ReturnType<typeof useDraft<NoteText>>;
	onClose: () => void;
	onMade: (id: NoteId) => void;
}) {
	const action = useAction();
	if (!draft) return null;
	return (
		<Page>
			<EditForm
				busy={action.busy}
				error={action.error}
				ready={draft.title.trim() !== ""}
				changed={draft.title !== "" || draft.body !== ""}
				onSave={() =>
					action.run(async () => {
						const { note } = await client.call("notes.save", {
							kind: "note",
							title: draft.title.trim(),
							body: draft.body,
						});
						saved(draft);
						onMade(note.id);
					})
				}
				onCancel={() => {
					setDraft(undefined);
					onClose();
				}}
			>
				<input
					className="field"
					aria-label="Title"
					placeholder="Title"
					maxLength={300}
					// biome-ignore lint/a11y/noAutofocus: Add was just pressed.
					autoFocus
					value={draft.title}
					onChange={(event) =>
						setDraft({ ...draft, title: event.target.value })
					}
				/>
				<textarea
					className="field reading h-auto! py-2"
					aria-label="Text"
					rows={14}
					maxLength={20_000}
					value={draft.body}
					onChange={(event) => setDraft({ ...draft, body: event.target.value })}
				/>
			</EditForm>
		</Page>
	);
}
