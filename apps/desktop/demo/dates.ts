// Puts the sample data, written around one day in March, around the owner's today.
import type { sample } from "@scrubjay/core/sample";

const WRITTEN = "2026-03-06";
const DAY = 86_400_000;
/** A start for each sample record in turn, so a list reads like a few days. */
const STARTS = [
	...["10:00", "15:20", "09:15", "11:40", "17:05", "10:30"],
	...["13:15", "16:45", "08:50", "07:30", "09:10", "11:25"],
];
const later = (clock: string, minutes: number) =>
	new Date(Date.parse(`${WRITTEN}T${clock}Z`) + minutes * 60_000)
		.toISOString()
		.slice(11, 16);

/** The sample records, each at its own time of day. */
const spread = (records: (typeof sample)["records"]) =>
	records.map((record, i) => {
		const start = STARTS[i % STARTS.length] as string;
		return JSON.parse(
			JSON.stringify(record)
				.replaceAll("T09:00", `T${start}`)
				.replaceAll("T09:30", `T${later(start, 30)}`),
		);
	});

/**
 * Returns a copy with its days counted from the owner's local today, and its
 * clock times read as local ones. Only for sample data, never for what is typed.
 */
export const around =
	(now: Date) =>
	<T>(value: T): T => {
		const local = (day: string, hours = 12, minutes = 0) => {
			const back = (Date.parse(day) - Date.parse(WRITTEN)) / DAY;
			return new Date(
				now.getFullYear(),
				now.getMonth(),
				now.getDate() + back,
				hours,
				minutes,
			);
		};
		const two = (n: number) => String(n).padStart(2, "0");
		const records = (value as { records?: (typeof sample)["records"] }).records;
		return JSON.parse(
			JSON.stringify(records ? { ...value, records: spread(records) } : value),
			(key, text) => {
				if (
					key === "lastSyncedAt" ||
					key === "lastCallAt" ||
					key === "connectedAt"
				)
					return new Date(now.getTime() - 12 * 60_000).toISOString();
				if (typeof text !== "string") return text;
				// The daily note is titled with its day.
				if (text === "6 March")
					return now.toLocaleDateString("en-GB", {
						day: "numeric",
						month: "long",
					});
				const [, day, hours, minutes] =
					/^(2026-\d\d-\d\d)(?:T(\d\d):(\d\d):\d\dZ)?$/.exec(text) ?? [];
				if (!day) return text;
				if (!hours) {
					const at = local(day);
					return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
				}
				const at = local(day, Number(hours), Number(minutes)).getTime();
				if (day !== WRITTEN) return new Date(at).toISOString();
				// Opened early in the day, today's times are squeezed into what has
				// passed, so none is in the future and they keep their order.
				const midnight = local(day, 0).getTime();
				const share = (Number(hours) * 60 + Number(minutes)) / (12 * 60);
				const squeezed = midnight + (now.getTime() - midnight) * share;
				return new Date(Math.min(at, squeezed)).toISOString();
			},
		);
	};
