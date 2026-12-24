import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef } from "react";
import { arrowKeys } from "./parts.tsx";

/** Only the rows near the screen are in the page, however long the list is. */
export function VirtualList<T>({
	label,
	items,
	itemKey,
	estimate,
	render,
	onEnd,
}: {
	label: string;
	items: readonly T[];
	itemKey: (item: T) => string;
	estimate: number;
	render: (item: T) => React.ReactNode;
	/** Called when the last rows come near. */
	onEnd?: (() => void) | undefined;
}) {
	const scroller = useRef<HTMLDivElement>(null);
	const list = useVirtualizer({
		count: items.length,
		getScrollElement: () => scroller.current,
		getItemKey: (index) => itemKey(items[index] as T),
		estimateSize: () => estimate,
		overscan: 10,
	});
	const rows = list.getVirtualItems();
	const last = rows.at(-1)?.index ?? 0;
	useEffect(() => {
		if (last >= items.length - 20) onEnd?.();
	}, [last, items.length, onEnd]);

	return (
		<div
			ref={scroller}
			className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 [scrollbar-gutter:stable_both-edges]"
		>
			<ul
				aria-label={label}
				className="relative mx-auto max-w-[712px]"
				style={{ height: list.getTotalSize() }}
				onKeyDown={arrowKeys}
			>
				{rows.map((row) => (
					<li
						key={row.key}
						ref={list.measureElement}
						data-index={row.index}
						aria-setsize={items.length}
						aria-posinset={row.index + 1}
						className="absolute inset-x-0 top-0"
						style={{ transform: `translateY(${row.start}px)` }}
					>
						{render(items[row.index] as T)}
					</li>
				))}
			</ul>
		</div>
	);
}
