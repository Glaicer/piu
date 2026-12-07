import type { ClipboardReadResult, KeyEvent, Renderable } from "@opentui/core";
import type { JSX } from "@opentui/solid";
import type { Accessor } from "solid-js";
import type { Animate } from "./animate.ts";
import type { Channel } from "./channel.ts";
import type { ResolvedKeybindings } from "./keybindings.ts";
import type { ModalRequest } from "./modal.tsx";
import type { ModelFavorites } from "./model-favorites.ts";
import type { PiActions, PiState } from "./pi-state.ts";
import type { Theme } from "./theme.ts";
import type { ToastKind } from "./toast.tsx";

export type Presence = "hidden" | "shown" | "exclusive";

export type ModuleSettings = Readonly<Record<string, unknown>>;

export type BuiltinSettingsTab = "global" | "hotkeys";

export type UiActions = {
	openModal(request: ModalRequest): () => void;
	showToast(message: string, kind?: ToastKind): void;
	quit(): void;
	restart(): void;
	updateBackend(): void;
	openSettings(tab?: BuiltinSettingsTab): void;
	readClipboard(): Promise<ClipboardReadResult>;
	editExternally(text: string): Promise<string | undefined>;
};

export type CommandContext = {
	readonly pi: PiState;
	readonly modelFavorites: ModelFavorites;
	readonly actions: PiActions & UiActions;
	readonly theme: Theme;
};

export type Command = {
	readonly name: string;
	readonly description?: string;
	readonly takesArguments?: boolean;
	run(
		context: CommandContext,
		args: string,
		source?: "prompt" | "shortcut",
	): void;
};

export type BoundCommand = Omit<Command, "run"> & {
	readonly aliases?: readonly string[];
	run(args?: string): void;
};

export type ModuleContext = CommandContext & {
	readonly cwd: string;
	readonly commands: readonly BoundCommand[];
	readonly settings: ModuleSettings;
	readonly channel: Channel;
	readonly keybindings: Accessor<ResolvedKeybindings>;
	readonly animate: Animate;
	readonly animateReveal: Animate;
	readonly bar: boolean;
	readonly chatDisplay: {
		readonly tools: Accessor<boolean | undefined>;
		readonly thinking: Accessor<boolean | undefined>;
	};
	pageChat(direction: 1 | -1): boolean;
	onCleanup(cleanup: () => void): void;
	onKey(handler: (event: KeyEvent) => void): void;
	holdFocusKeys(active: Accessor<boolean>): void;
	registerFocusedAction(
		id: string,
		target: () => Renderable | undefined,
		run: () => void,
	): () => void;
	resetScroll(): void;
	reportPresence(presence: Accessor<Presence>): void;
};

export type Module = {
	readonly id: string;
	readonly title?: string;
	readonly minHeight?: number;
	readonly footer?: boolean;
	readonly header?: boolean;
	readonly followsOutput?: boolean;
	readonly grow?: boolean;
	render(context: ModuleContext): JSX.Element;
};

export type ExtensionKeybindingAction = {
	readonly name: string;
	readonly description: string;
	readonly defaultBindings: readonly string[];
	run(context: CommandContext): void;
};

export type Extension = {
	readonly modules: readonly Module[];
	readonly commands?: readonly Command[];
	readonly keybindingActions?: readonly ExtensionKeybindingAction[];
	readonly settingsTabs?: readonly SettingsTab[];
	readonly channels?: readonly string[];
};

export type SettingsTab = {
	readonly title: string;
	render(context: CommandContext): JSX.Element;
};

export type PlacedModule = {
	readonly id: string;
	readonly module: Module;
	readonly settings: ModuleSettings;
};
