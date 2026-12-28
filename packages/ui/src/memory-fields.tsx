import {
	type Memory,
	type MemoryKind,
	memoryKind,
	type Project,
} from "@scrubjay/core";

export type MemoryText = {
	statement: string;
	kind: MemoryKind;
	appliesWhen: string;
	about: string;
	project: string;
};

export const BLANK: MemoryText = {
	statement: "",
	kind: "fact",
	appliesWhen: "",
	about: "",
	project: "",
};

export const textFrom = (memory: Memory): MemoryText => ({
	statement: memory.statement,
	kind: memory.kind,
	appliesWhen: memory.applies_when ?? "",
	about: memory.about ?? "",
	project: memory.project_id ?? "",
});

/** Only the fields, to tell whether anything was typed. */
export const textOf = ({
	statement,
	kind,
	appliesWhen,
	about,
	project,
}: MemoryText) => ({ statement, kind, appliesWhen, about, project });

/** Everything about a memory that a person writes, new or edited. */
export function MemoryFields({
	value,
	projects,
	onChange,
}: {
	value: MemoryText;
	projects: Project[];
	onChange: (value: MemoryText) => void;
}) {
	const set = (part: Partial<MemoryText>) =>
		onChange({ ...textOf(value), ...part });
	return (
		<>
			<textarea
				className="field h-auto! py-2"
				aria-label="Memory"
				placeholder="One sentence to remember"
				rows={3}
				maxLength={300}
				// biome-ignore lint/a11y/noAutofocus: Add or Edit was just pressed.
				autoFocus
				value={value.statement}
				onChange={(event) => set({ statement: event.target.value })}
			/>
			<select
				className="field capitalize"
				aria-label="Kind"
				value={value.kind}
				onChange={(event) => set({ kind: event.target.value as MemoryKind })}
			>
				{memoryKind.options.map((kind) => (
					<option key={kind} value={kind}>
						{kind}
					</option>
				))}
			</select>
			<input
				className="field"
				aria-label="Applies when"
				placeholder="Applies when (optional)"
				maxLength={200}
				value={value.appliesWhen}
				onChange={(event) => set({ appliesWhen: event.target.value })}
			/>
			<input
				className="field"
				aria-label="About"
				placeholder="About (optional)"
				maxLength={100}
				value={value.about}
				onChange={(event) => set({ about: event.target.value })}
			/>
			<select
				className="field"
				aria-label="Project"
				value={value.project}
				onChange={(event) => set({ project: event.target.value })}
			>
				<option value="">No project</option>
				{projects.map((project) => (
					<option key={project.id} value={project.id}>
						{project.name}
					</option>
				))}
			</select>
		</>
	);
}
