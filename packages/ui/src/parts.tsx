import { BackIcon } from "./icons.tsx";

/** A screen's loading, empty or error state, in plain words. */
export function Notice({
	children,
	onRetry,
}: {
	children: React.ReactNode;
	onRetry?: (() => void) | undefined;
}) {
	return (
		<div role={onRetry ? "alert" : "status"} className="px-3 py-6 text-center">
			<p className="text-secondary">{children}</p>
			{onRetry && (
				<button type="button" className="button mt-3" onClick={onRetry}>
					Try again
				</button>
			)}
		</div>
	);
}

/** One quiet line: what it is on the left, where it came from on the right. */
export function Row({
	lead,
	title,
	detail,
	onClick,
}: {
	lead?: string;
	title: string;
	detail?: string;
	onClick: () => void;
}) {
	return (
		<button type="button" className="row" onClick={onClick}>
			{lead !== undefined && (
				<span className="w-18 shrink-0 text-secondary tabular-nums">
					{lead}
				</span>
			)}
			<span
				className={`min-w-0 flex-1 truncate ${lead === undefined ? "" : "font-semibold"}`}
			>
				{title || "Untitled"}
			</span>
			<span className="shrink-0 text-tertiary tabular-nums">{detail}</span>
		</button>
	);
}

/** Up and down arrows move between the rows inside. */
export function arrowKeys(event: React.KeyboardEvent<HTMLElement>) {
	const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
	if (!step) return;
	const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".row")];
	const at = rows.indexOf(document.activeElement as HTMLElement);
	const next = rows[at < 0 ? 0 : at + step];
	if (next) {
		event.preventDefault();
		next.focus();
	}
}

/** A scrolling page with a way back. */
export function Page({
	onBack,
	children,
}: {
	onBack: () => void;
	children: React.ReactNode;
}) {
	return (
		<div className="page-gutter h-full overflow-y-auto py-3">
			<div className="mx-auto max-w-[712px] px-3 pb-6">
				<button
					type="button"
					className="button button-ghost -ml-2.5 mb-2"
					// biome-ignore lint/a11y/noAutofocus: keyboard users land inside the page they opened.
					autoFocus
					onClick={onBack}
				>
					<BackIcon />
					Back
				</button>
				{children}
			</div>
		</div>
	);
}
