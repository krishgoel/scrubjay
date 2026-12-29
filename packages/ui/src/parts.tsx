import { useId } from "react";
import { MoreIcon } from "./icons.tsx";

/** A screen's loading, empty or error state, in plain words. */
export function Notice({
	children,
	onRetry,
	onAdd,
}: {
	children: React.ReactNode;
	onRetry?: (() => void) | undefined;
	onAdd?: () => void;
}) {
	return (
		<div role={onRetry ? "alert" : "status"} className="notice py-6">
			<p className="text-secondary">{children}</p>
			{onRetry && (
				<button type="button" className="button mt-3" onClick={onRetry}>
					Try again
				</button>
			)}
			{onAdd && (
				<button type="button" className="button mt-3" onClick={onAdd}>
					Add
				</button>
			)}
		</div>
	);
}

/** A notice in place of a list, on the same edge as the page title. */
export function ListNotice(props: React.ComponentProps<typeof Notice>) {
	return (
		<div className="page-gutter shrink-0 overflow-hidden">
			<div className="column">
				<Notice {...props} />
			</div>
		</div>
	);
}

/** One quiet line: what it is on the left, where it came from on the right. */
export function Row({
	lead,
	title,
	detail,
	marked,
	onClick,
}: {
	lead?: string;
	title: string;
	detail?: string;
	/** The detail has to be read, such as a memory's state. */
	marked?: boolean;
	onClick: () => void;
}) {
	return (
		<button type="button" className="row" onClick={onClick}>
			{lead !== undefined && (
				<span className="w-16 shrink-0 text-secondary tabular-nums">
					{lead}
				</span>
			)}
			<span className="min-w-0 flex-1 truncate">{title || "Untitled"}</span>
			<span
				className={`shrink-0 tabular-nums ${marked ? "text-secondary" : "text-tertiary"}`}
			>
				{detail}
			</span>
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

/** A page that opens over a list. The way back is in the title bar. */
export function Page({ children }: { children: React.ReactNode }) {
	return (
		<div className="page-gutter h-full overflow-y-auto pt-2">
			<div className="column px-3 pb-12">{children}</div>
		</div>
	);
}

/** The actions that don't earn a button of their own. */
export function Menu({
	label,
	disabled,
	items,
	children,
	buttonRef,
	icon,
}: {
	/** In place of the three dots. */
	icon?: React.ReactNode;
	/** What the button says; without it, an icon. */
	children?: React.ReactNode;
	buttonRef?: React.Ref<HTMLButtonElement>;
	label: string;
	disabled?: boolean;
	items: { label: string; danger?: boolean; onSelect: () => void }[];
}) {
	const id = useId();
	return (
		<div>
			<button
				type="button"
				ref={buttonRef}
				className={children ? "button" : "button button-ghost icon-button"}
				aria-label={children ? undefined : label}
				popoverTarget={id}
				disabled={disabled}
			>
				{children ?? icon ?? <MoreIcon />}
			</button>
			<div id={id} popover="auto" className="menu panel">
				{items.map((item) => (
					<button
						key={item.label}
						type="button"
						className={`menu-item ${item.danger ? "text-danger-text" : ""}`}
						popoverTarget={id}
						popoverTargetAction="hide"
						onClick={item.onSelect}
					>
						{item.label}
					</button>
				))}
			</div>
		</div>
	);
}
