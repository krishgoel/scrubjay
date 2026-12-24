import { z } from "zod";

const id = <Brand extends string>(prefix: string) =>
	z
		.string()
		.regex(new RegExp(`^${prefix}_[0-9a-f]{12}$`))
		.brand<Brand>();

export const recordId = id<"RecordId">("rec");
export const noteId = id<"NoteId">("note");
export const memoryId = id<"MemoryId">("mem");
export const runId = id<"RunId">("run");
export const projectId = id<"ProjectId">("proj");
export const sourceId = id<"SourceId">("src");
export const partId = z
	.string()
	.regex(/^part_[1-9][0-9]{0,14}$/)
	.brand<"PartId">();

export type RecordId = z.infer<typeof recordId>;
export type NoteId = z.infer<typeof noteId>;
export type MemoryId = z.infer<typeof memoryId>;
export type RunId = z.infer<typeof runId>;
export type ProjectId = z.infer<typeof projectId>;
export type SourceId = z.infer<typeof sourceId>;
export type PartId = z.infer<typeof partId>;

/** `value` is the database's number for the part. */
export const formatPartId = (value: number): PartId =>
	partId.parse(`part_${value}`);

export const parsePartId = (value: string): number =>
	Number(partId.parse(value).slice("part_".length));
