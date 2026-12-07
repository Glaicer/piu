import {
	type BoxRenderable,
	type KeyEvent,
	type Renderable,
	RGBA,
} from "@opentui/core";
import { useKeyboard, usePaste, useRenderer } from "@opentui/solid";
import { createSignal, For, onCleanup } from "solid-js";
import { contains, keepFocus } from "./focus.ts";
import {
	type SharedContext,
	type Size,
	type Slot,
	SlotView,
} from "./layout.tsx";
import type { Module, PlacedModule } from "./module.ts";

type Cells = Exclude<Size, "rest" | "content">;

export const modalIdPrefix = "modal:";

export type DismissReason = "escape" | "outside";

export type ModalRequest = {
	slot: Slot;
	panels: ReadonlyMap<string, readonly PlacedModule[]>;
	width: Cells;
	height: Cells;
	left?: number;
	top?: number;
	onKey?(event: KeyEvent): void;
	onDismiss?(reason: DismissReason): boolean | undefined;
};

export function moduleModal(
	module: Module,
	size: { width: Cells; height: Cells; left?: number; top?: number },
	...companions: Module[]
): ModalRequest {
	const id = `modal-${module.id}`;
	return {
		slot: { kind: "panel", id, direction: "column", size: "rest" },
		panels: new Map([
			[
				id,
				[module, ...companions].map((part) => ({
					id: part.id,
					module: part,
					settings: {},
				})),
			],
		]),
		...size,
	};
}

type Entry = {
	request: ModalRequest;
	element?: BoxRenderable;
	close(): void;
};

export function createModals() {
	const [stack, setStack] = createSignal<readonly Entry[]>([]);
	return {
		stack,
		open(request: ModalRequest) {
			const entry: Entry = {
				request,
				close() {
					setStack((entries) => entries.filter((e) => e !== entry));
				},
			};
			setStack((entries) => [...entries, entry]);
			return entry.close;
		},
		dismiss(entry: Entry, reason: DismissReason) {
			if (!stack().includes(entry)) return;
			// why: false means the Module only used the dismissal to stop an action, so the Modal stays open.
			if (entry.request.onDismiss?.(reason) === false) return;
			entry.close();
		},
	};
}

export type Modals = ReturnType<typeof createModals>;

export function ModalLayer(props: { modals: Modals; context: SharedContext }) {
	const renderer = useRenderer();
	const trap = (event: { preventDefault(): void }) => {
		const top = props.modals.stack().at(-1);
		if (!top?.element) return;
		if (!contains(top.element, renderer.currentFocusedRenderable)) {
			event.preventDefault();
		}
	};
	useKeyboard((event) => {
		const top = props.modals.stack().at(-1);
		if (top && event.name === "escape") {
			event.preventDefault();
			props.modals.dismiss(top, "escape");
			return;
		}
		if (!event.defaultPrevented) top?.request.onKey?.(event);
		trap(event);
	});
	usePaste(trap);
	return (
		<For each={props.modals.stack()}>
			{(entry, index) => (
				<ModalView
					entry={entry}
					index={index()}
					modals={props.modals}
					context={props.context}
				/>
			)}
		</For>
	);
}

function disableSelection(renderable: Renderable) {
	if (renderable.selectable) renderable.selectable = false;
	for (const child of renderable.getChildren()) disableSelection(child);
}

function ModalView(props: {
	entry: Entry;
	index: number;
	modals: Modals;
	context: SharedContext;
}) {
	const renderer = useRenderer();
	const request = props.entry.request;
	const previous = renderer.currentFocusedRenderable;
	renderer.clearSelection();
	let restored = false;
	const restoreFocus = () => {
		if (restored) return;
		restored = true;
		if (previous && !previous.isDestroyed) previous.focus();
	};
	onCleanup(restoreFocus);
	const placed =
		request.left === undefined && request.top === undefined
			? {}
			: { position: "absolute" as const, left: request.left, top: request.top };
	return (
		<box
			position="absolute"
			left={0}
			top={0}
			width="100%"
			height="100%"
			zIndex={100 + props.index}
			alignItems="center"
			justifyContent="center"
			backgroundColor={RGBA.fromInts(0, 0, 0, 100)}
			onMouseDown={(event) => {
				event.preventDefault();
				props.modals.dismiss(props.entry, "outside");
			}}
		>
			<box
				id={`${modalIdPrefix}${props.index}`}
				ref={(element: BoxRenderable) => {
					props.entry.element = element;
					// why: selection starts before mouse handlers, and Modal contents can change after mounting.
					element.onLifecyclePass = () => disableSelection(element);
				}}
				{...placed}
				width={request.width}
				height={request.height}
				onMouseDown={(event) => {
					keepFocus(event);
					event.stopPropagation();
				}}
			>
				<SlotView
					modal
					onModalEscape={() => props.modals.dismiss(props.entry, "escape")}
					slot={request.slot}
					parentDirection="column"
					panels={request.panels}
					context={{ ...props.context, focus: undefined }}
				/>
			</box>
		</box>
	);
}
