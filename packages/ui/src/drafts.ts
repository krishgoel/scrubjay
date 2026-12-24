/** Unsaved text outlives its page, so leaving by mistake loses nothing. */
const drafts = new Map<string, unknown>();

export const readDraft = (key: string) => drafts.get(key);

export const keepDraft = (key: string, draft: unknown) => {
	if (draft === undefined) drafts.delete(key);
	else drafts.set(key, draft);
};

/** After a save: drops what was sent, not anything typed since. */
export const dropDraft = (key: string, sent: unknown) => {
	if (drafts.get(key) === sent) drafts.delete(key);
};
