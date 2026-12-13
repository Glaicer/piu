import { existsSync } from "node:fs";
import type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcResponse,
	RpcSessionState,
	SessionTreeNode,
} from "@earendil-works/pi-coding-agent";
import { stripAnsiSequences } from "@opentui/core";
import { batch } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { SESSION_TREE_STATUS_KEY } from "../builtin/chat/session-tree.ts";
import { BUILD_MODE, MODE_STATUS_KEY } from "../builtin/modes/protocol.ts";
import type { Backend, BackendHealth, BackendRecord } from "./backend.ts";
import {
	BACKGROUND_STATUS_KEY,
	type BackgroundJob,
	parseJobs,
} from "./background.ts";
import { BTW_STATUS_KEY, type BtwThread, parseBtwThread } from "./btw.ts";
import { type ChannelPayload, parseChannelRequest } from "./channel.ts";
import {
	explicitSession,
	explicitThinking,
	maybeSession,
	modelOverride,
	optionValue,
} from "./cli-args.ts";
import {
	CONTEXT_INJECTIONS_STATUS_KEY,
	CONTEXT_USAGE_COMMAND,
	CONTEXT_USAGE_STATUS_KEY,
	type ContextInjections,
	type ContextUsageView,
	parseContextInjections,
	parseContextUsage,
} from "./context-usage.ts";
import { sameModel } from "./model.ts";
import {
	type createModelSelection,
	isThinkingLevel,
	thinkingLevels,
} from "./model-selection.ts";
import {
	parseLog,
	parseRoster,
	SUBAGENTS_STATUS_KEY,
	type Subagent,
	type SubagentEntry,
	subagentIdOfLogKey,
} from "./subagents.ts";
import type { ToastKind } from "./toast.tsx";

export type PiMessage = Extract<
	JsonAgentSessionEvent,
	{ type: "message_start" }
>["message"];
type AssistantUpdate = Extract<
	JsonAgentSessionEvent,
	{ type: "message_update" }
>["assistantMessageEvent"];

export type ServiceRow = {
	readonly kind: "compaction" | "retry" | "interruption" | "bash";
	readonly position: number;
	readonly status: "active" | "ok" | "failed";
	readonly text: string;
};

export type PendingMessage = {
	readonly id: number;
	readonly text: string;
	readonly mode: "prompt" | "steer" | "followUp";
	readonly images?: PromptImage[];
};

export type ThinkingLevel = RpcSessionState["thinkingLevel"];
export type PromptImage = NonNullable<
	Extract<RpcCommand, { type: "prompt" }>["images"]
>[number];
export type RestoredPrompt = Pick<PendingMessage, "text" | "images">;

export type ModelInfo = {
	readonly provider: string;
	readonly id: string;
	readonly name: string;
};

type AvailableModel = ModelInfo & {
	readonly thinkingLevels: readonly ThinkingLevel[];
};

type CommandsResponse = Extract<
	RpcResponse,
	{ command: "get_commands"; success: true }
>;
export type BackendCommand = Readonly<
	Pick<
		CommandsResponse["data"]["commands"][number],
		"name" | "description" | "source"
	>
>;

export type SessionTree = {
	readonly tree: readonly SessionTreeNode[];
	readonly leafId: string | null;
};

export type Dialog = {
	readonly id: string;
	readonly title: string;
} & (
	| { readonly method: "select"; readonly options: readonly string[] }
	| { readonly method: "confirm"; readonly message: string }
	| { readonly method: "input"; readonly placeholder?: string }
	| { readonly method: "editor"; readonly prefill?: string }
	| {
			readonly method: "channel";
			readonly extension: string;
			readonly channel: string;
			readonly payload: ChannelPayload;
	  }
);

export type DialogAnswer =
	| { readonly value: string }
	| { readonly confirmed: boolean }
	| { readonly cancelled: true };

export type EditorText = { readonly seq: number; readonly text: string };

export type ContextFill = {
	readonly tokens: number | null;
	readonly window: number;
};

export type PiState = {
	readonly sessionFile: string | null;
	readonly commands: readonly BackendCommand[];
	readonly model: ModelInfo | null;
	readonly modelRestoring: boolean;
	readonly models: readonly AvailableModel[];
	readonly thinkingLevel: ThinkingLevel;
	readonly thinkingLevels: readonly ThinkingLevel[];
	readonly messages: readonly PiMessage[];
	readonly serviceRows: readonly ServiceRow[];
	readonly pending: readonly PendingMessage[];
	readonly streamingMessage: PiMessage | null;
	readonly working: boolean;
	readonly backendHealth: BackendHealth;
	readonly dialogs: readonly Dialog[];
	readonly statuses: Readonly<Record<string, string>>;
	readonly agentMode: string;
	readonly backgroundJobs: readonly BackgroundJob[];
	readonly subagents: readonly Subagent[];
	readonly subagentLogs: Readonly<Record<string, readonly SubagentEntry[]>>;
	readonly btw: BtwThread | null;
	readonly contextUsage: ContextUsageView | null;
	readonly contextInjections: ContextInjections | null;
	readonly contextFill: ContextFill | null;
	readonly title: string | null;
	readonly editorText: EditorText;
};

export type PiActions = {
	prompt(text: string, images?: PromptImage[]): Promise<boolean>;
	steer(text: string, images?: PromptImage[]): Promise<boolean>;
	followUp(text: string, images?: PromptImage[]): Promise<boolean>;
	answerDialog(id: string, answer: DialogAnswer): void;
	abort(): Promise<readonly RestoredPrompt[]>;
	dequeue(): Promise<readonly RestoredPrompt[]>;
	bash(command: string, excludeFromContext: boolean): Promise<boolean>;
	abortBash(): boolean;
	cycleModel(step: 1 | -1): Promise<void>;
	cycleThinking(): Promise<void>;
	setModel(model: ModelInfo, level?: ThinkingLevel): Promise<void>;
	setThinkingLevel(level: ThinkingLevel): Promise<void>;
	newSession(): Promise<void>;
	switchSession(sessionFile: string): Promise<void>;
	fork(entryId: string): Promise<void>;
	compact(instructions?: string): Promise<void>;
	sessionTree(): Promise<SessionTree>;
	restartBackend(): void;
};

const ignoreDeadBackend = () => {};
const SESSION_FILE_TIMEOUT_MS = 2000;
const MODEL_RESTORE_RETRY_MS = 250;
const MODEL_RESTORE_TIMEOUT_MS = 10_000;

export function createPiState(options: {
	launch: (extraArgs: string[]) => Backend;
	notify: (message: string, kind: ToastKind) => void;
	channelTitles: ReadonlySet<string>;
	selection: ReturnType<typeof createModelSelection>;
	args: readonly string[];
}) {
	const { launch, notify, channelTitles, selection, args } = options;
	const [state, setState] = createStore<{
		sessionFile: string | null;
		commands: BackendCommand[];
		model: ModelInfo | null;
		modelRestoring: boolean;
		models: AvailableModel[];
		thinkingLevel: ThinkingLevel;
		thinkingLevels: ThinkingLevel[];
		messages: PiMessage[];
		serviceRows: ServiceRow[];
		pending: PendingMessage[];
		streamingMessage: PiMessage | null;
		working: boolean;
		backendHealth: BackendHealth;
		dialogs: Dialog[];
		statuses: Record<string, string>;
		agentMode: string;
		backgroundJobs: BackgroundJob[];
		subagents: Subagent[];
		subagentLogs: Record<string, SubagentEntry[]>;
		btw: BtwThread | null;
		contextUsage: ContextUsageView | null;
		contextInjections: ContextInjections | null;
		contextFill: ContextFill | null;
		title: string | null;
		editorText: EditorText;
	}>({
		sessionFile: null,
		commands: [],
		model: null,
		modelRestoring: false,
		models: [],
		thinkingLevel: "off",
		thinkingLevels: ["off"],
		messages: [],
		serviceRows: [],
		pending: [],
		streamingMessage: null,
		working: false,
		backendHealth: { status: "running" },
		dialogs: [],
		statuses: {},
		agentMode: BUILD_MODE,
		backgroundJobs: [],
		subagents: [],
		subagentLogs: {},
		btw: null,
		contextUsage: null,
		contextInjections: null,
		contextFill: null,
		title: null,
		editorText: { seq: 0, text: "" },
	});

	let backend!: Backend;
	let detach = () => {};
	let sessionEpoch = 0;
	let sessionTransition: Promise<void> = Promise.resolve();
	const runningTools = new Set<string>();
	// why: the protocol never says which tool call raised a dialog, so a dialog belongs to the tool calls running when it arrived and closes once all of them have ended; one raised with no tool running lasts until the run ends.
	const dialogOwners = new Map<string, ReadonlySet<string>>();
	// why: Pi answers a dialog with its default value once its timeout passes and never tells the client.
	const dialogTimers = new Map<string, Timer>();

	function clearRun(pendingThrough = Infinity) {
		setState("streamingMessage", null);
		setState("working", false);
		setState("serviceRows", []);
		clearPending(({ id }) => id <= pendingThrough);
	}

	let lastPendingId = 0;
	let shellRun: { epoch: number; label: string; output: string } | undefined;
	// why: Pi answers a send only after it has queued it, and the message can start before that answer is read, so the end of a run drops only the entries whose answer has arrived.
	const unconfirmed = new Set<number>();
	const inFlight = new Set<Promise<boolean>>();

	function clearPending(shouldClear: (entry: PendingMessage) => boolean) {
		const cleared = new Set(
			state.pending.filter(shouldClear).map(({ id }) => id),
		);
		if (cleared.size === 0) return;
		for (const id of cleared) unconfirmed.delete(id);
		setState("pending", (pending) =>
			pending.filter(({ id }) => !cleared.has(id)),
		);
	}

	// why: Pi removes a queued message when it starts and queues the expanded text of a skill or prompt template, so an exact text match comes first and the oldest entry stands in when the text differs.
	function startPending(text: string) {
		const started =
			state.pending.find((entry) => entry.text === text) ?? state.pending[0];
		if (started) clearPending(({ id }) => id === started.id);
	}

	function clearSubagents() {
		setState("subagents", []);
		setState("subagentLogs", reconcile({}));
	}

	function clearExtensionUi() {
		runningTools.clear();
		closeDialogs(() => true);
		setState("statuses", reconcile({}));
		setState("agentMode", BUILD_MODE);
		setState("backgroundJobs", []);
		setState("btw", null);
		setState("contextUsage", null);
		setState("contextInjections", null);
		clearSubagents();
	}

	function closeDialogs(shouldClose: (id: string) => boolean) {
		const closing = state.dialogs.filter((dialog) => shouldClose(dialog.id));
		if (closing.length === 0) return;
		const ids = new Set(closing.map((dialog) => dialog.id));
		for (const id of ids) {
			dialogOwners.delete(id);
			clearTimeout(dialogTimers.get(id));
			dialogTimers.delete(id);
		}
		setState("dialogs", (dialogs) =>
			dialogs.filter((dialog) => !ids.has(dialog.id)),
		);
	}

	function answerDialog(id: string, answer: DialogAnswer) {
		if (!state.dialogs.some((dialog) => dialog.id === id)) return;
		closeDialogs((dialogId) => dialogId === id);
		backend.send({ type: "extension_ui_response", id, ...answer });
	}

	function attach(extraArgs: string[]) {
		sessionEpoch += 1;
		detach();
		backend = launch(extraArgs);
		const offRecords = backend.onRecord(applyRecord);
		const offHealth = backend.onHealth((health) => {
			setState("backendHealth", reconcile(health));
			setState("working", false);
			setState("backgroundJobs", []);
			clearSubagents();
			clearPending(() => true);
			// why: a dead Backend can never refresh its context snapshot, so stale numbers must not stay behind a restart's new window.
			if (health.status !== "running") {
				setState("contextUsage", null);
				setState("contextInjections", null);
				setState("contextFill", null);
				setState("agentMode", BUILD_MODE);
			}
		});
		detach = () => {
			offRecords();
			offHealth();
		};
		clearRun();
		clearExtensionUi();
		setState("backendHealth", reconcile({ status: "running" }));
		void loadMessages();
		backend
			.request({ type: "get_available_models" })
			.then((response) => {
				if (response.command === "get_available_models" && response.success) {
					setState(
						"models",
						reconcile(
							response.data.models.map((model) => ({
								...toModelInfo(model),
								thinkingLevels: modelThinkingLevels(model),
							})),
						),
					);
				}
			})
			.catch(ignoreDeadBackend);
		void loadCommands();
		void refreshSession();
	}

	async function loadMessages(options?: { unlessStreaming?: boolean }) {
		const session = backend;
		try {
			const response = await session.request({ type: "get_messages" });
			if (session !== backend) return false;
			if (options?.unlessStreaming && state.streamingMessage) return false;
			if (response.command === "get_messages" && response.success) {
				setState("messages", reconcile(response.data.messages));
				return true;
			}
		} catch {
			ignoreDeadBackend();
		}
		return false;
	}

	// why: a reply to get_messages cannot say whether a stream began before it was made, and replacing messages mid-stream would make message_end overwrite the wrong entry, so a reload that meets a stream waits for the run to settle.
	let historyStale = false;
	async function syncHistory() {
		historyStale = true;
		if (await loadMessages({ unlessStreaming: true })) {
			historyStale = false;
			reanchorRows();
		}
	}

	async function loadCommands() {
		const session = backend;
		try {
			const response = await session.request({ type: "get_commands" });
			if (session !== backend) return;
			if (response.command === "get_commands" && response.success) {
				setState(
					"commands",
					reconcile(
						response.data.commands
							.filter(({ name }) => name !== CONTEXT_USAGE_COMMAND)
							.map(({ name, description, source }) => ({
								name,
								description,
								source,
							})),
					),
				);
			}
		} catch {
			ignoreDeadBackend();
		}
	}

	let contextFillRequest = 0;
	async function refreshContextFill() {
		const session = backend;
		const request = ++contextFillRequest;
		const response = await session
			.request({ type: "get_session_stats" })
			.catch(ignoreDeadBackend);
		if (!response || session !== backend || request !== contextFillRequest)
			return;
		if (response.command !== "get_session_stats" || !response.success) return;
		const usage = response.data.contextUsage;
		setState(
			"contextFill",
			reconcile(
				usage ? { tokens: usage.tokens, window: usage.contextWindow } : null,
			),
		);
	}

	async function refreshSession() {
		void refreshContextFill();
		const session = backend;
		try {
			const [stateResponse, levelsResponse] = await Promise.all([
				session.request({ type: "get_state" }),
				session.request({ type: "get_available_thinking_levels" }),
			]);
			if (session !== backend) return;
			if (stateResponse.command === "get_state" && stateResponse.success) {
				const { model, thinkingLevel, sessionFile } = stateResponse.data;
				setState("sessionFile", sessionFile ?? null);
				setState("model", reconcile(model ? toModelInfo(model) : null));
				setState("thinkingLevel", thinkingLevel);
			}
			if (
				levelsResponse.command === "get_available_thinking_levels" &&
				levelsResponse.success
			) {
				setState("thinkingLevels", reconcile(levelsResponse.data.levels));
			}
		} catch {
			ignoreDeadBackend();
		}
	}

	function applyRecord(record: BackendRecord) {
		switch (record.type) {
			case "bash_execution_update":
				if (shellRun?.epoch === sessionEpoch) {
					shellRun.output = (shellRun.output + record.delta).slice(-16_384);
					startRow("bash", shellOutput(shellRun.label, shellRun.output));
				}
				break;
			case "agent_start":
				setState("working", true);
				break;
			case "agent_settled":
				setState("working", false);
				clearPending(({ id }) => !unconfirmed.has(id));
				if (historyStale) void syncHistory();
				break;
			case "thinking_level_changed":
				setState("thinkingLevel", record.level);
				break;
			case "extension_error":
				notify(
					`${extensionName(record.extensionPath)}: ${record.error}`,
					"error",
				);
				break;
			case "message_start":
				batch(() => {
					if (record.message.role === "user") {
						startPending(userText(record.message.content));
					}
					setState("messages", state.messages.length, record.message);
					setState("streamingMessage", record.message);
				});
				break;
			case "message_update":
				setState(
					produce((draft) =>
						applyUpdate(draft.messages.at(-1), record.assistantMessageEvent),
					),
				);
				break;
			case "message_end":
				setState(
					"messages",
					state.messages.length - 1,
					reconcile(record.message),
				);
				setState("streamingMessage", null);
				if (record.message.role === "assistant") void refreshContextFill();
				break;
			case "tool_execution_start":
				runningTools.add(record.toolCallId);
				break;
			case "tool_execution_end":
				runningTools.delete(record.toolCallId);
				closeDialogs((id) => {
					const owners = dialogOwners.get(id);
					return (
						owners !== undefined &&
						owners.size > 0 &&
						[...owners].every((toolCallId) => !runningTools.has(toolCallId))
					);
				});
				break;
			case "agent_end":
				runningTools.clear();
				closeDialogs(() => true);
				break;
			case "extension_ui_request":
				applyUiRequest(record);
				break;
			case "compaction_start":
				startRow("compaction", `Compacting context (${record.reason})…`);
				break;
			case "compaction_end":
				finishRow("compaction", compactionOutcome(record));
				void refreshContextFill();
				if (record.result) void syncHistory();
				break;
			case "auto_retry_start":
				startRow(
					"retry",
					`Retrying (${record.attempt}/${record.maxAttempts}) in ${record.delayMs}ms: ${record.errorMessage}`,
				);
				break;
			case "auto_retry_end":
				finishRow(
					"retry",
					record.success
						? {
								status: "ok",
								text: `Retry succeeded (attempt ${record.attempt})`,
							}
						: {
								status: "failed",
								text: `Retry failed: ${record.finalError ?? "unknown error"}`,
							},
				);
				break;
		}
	}

	function applyUiRequest(
		record: Extract<BackendRecord, { type: "extension_ui_request" }>,
	) {
		switch (record.method) {
			case "select":
				openDialog(
					{
						id: record.id,
						method: "select",
						title: record.title,
						options: record.options,
					},
					record.timeout,
				);
				break;
			case "confirm":
				openDialog(
					{
						id: record.id,
						method: "confirm",
						title: record.title,
						message: record.message,
					},
					record.timeout,
				);
				break;
			case "input":
				openDialog(
					{
						id: record.id,
						method: "input",
						title: record.title,
						placeholder: record.placeholder,
					},
					record.timeout,
				);
				break;
			case "editor": {
				const request = parseChannelRequest(
					record.title,
					record.prefill,
					channelTitles,
				);
				if (request.kind === "invalid") {
					backend.send({
						type: "extension_ui_response",
						id: record.id,
						cancelled: true,
					});
				} else if (request.kind === "channel") {
					const { extension, channel, payload } = request;
					openDialog({
						id: record.id,
						method: "channel",
						title: record.title,
						extension,
						channel,
						payload,
					});
				} else {
					openDialog({
						id: record.id,
						method: "editor",
						title: record.title,
						prefill: record.prefill,
					});
				}
				break;
			}
			case "notify":
				notify(record.message, record.notifyType ?? "info");
				break;
			case "setStatus": {
				if (record.statusKey === SESSION_TREE_STATUS_KEY) {
					setState("serviceRows", []);
					void syncHistory();
					break;
				}
				if (record.statusKey === MODE_STATUS_KEY) {
					setState("agentMode", record.statusText || BUILD_MODE);
					break;
				}
				if (record.statusKey === CONTEXT_USAGE_STATUS_KEY) {
					setState(
						"contextUsage",
						reconcile(parseContextUsage(record.statusText)),
					);
					break;
				}
				if (record.statusKey === CONTEXT_INJECTIONS_STATUS_KEY) {
					setState(
						"contextInjections",
						reconcile(parseContextInjections(record.statusText)),
					);
					break;
				}
				if (record.statusKey === BACKGROUND_STATUS_KEY) {
					setState("backgroundJobs", reconcile(parseJobs(record.statusText)));
					break;
				}
				if (record.statusKey === SUBAGENTS_STATUS_KEY) {
					setState("subagents", reconcile(parseRoster(record.statusText)));
					break;
				}
				if (record.statusKey === BTW_STATUS_KEY) {
					setState(
						"btw",
						reconcile(parseBtwThread(record.statusText), { key: "n" }),
					);
					break;
				}
				const logOf = subagentIdOfLogKey(record.statusKey);
				if (logOf !== undefined) {
					setState(
						"subagentLogs",
						logOf,
						reconcile(parseLog(record.statusText), { key: "n" }),
					);
					break;
				}
				setState(
					"statuses",
					produce((statuses) => {
						if (record.statusText)
							statuses[record.statusKey] = record.statusText;
						else delete statuses[record.statusKey];
					}),
				);
				break;
			}
			case "setTitle":
				setState("title", record.title);
				break;
			case "set_editor_text":
				setEditorText(record.text);
				break;
		}
	}

	function openDialog(dialog: Dialog, timeout?: number) {
		dialogOwners.set(dialog.id, new Set(runningTools));
		setState("dialogs", state.dialogs.length, dialog);
		if (!timeout) return;
		const timer = setTimeout(
			() => closeDialogs((id) => id === dialog.id),
			timeout,
		);
		dialogTimers.set(dialog.id, timer);
	}

	function setEditorText(text: string) {
		setState("editorText", { seq: state.editorText.seq + 1, text });
	}

	function startRow(kind: ServiceRow["kind"], text: string) {
		const active = state.serviceRows.findIndex(
			(row) => row.kind === kind && row.status === "active",
		);
		if (active >= 0) {
			setState("serviceRows", active, { text });
			return;
		}
		setState("serviceRows", state.serviceRows.length, {
			kind,
			position: state.messages.length,
			status: "active",
			text,
		});
	}

	function finishRow(
		kind: ServiceRow["kind"],
		outcome: { status: "ok" | "failed"; text: string },
	) {
		const active = state.serviceRows.findIndex(
			(row) => row.kind === kind && row.status === "active",
		);
		if (active >= 0) setState("serviceRows", active, outcome);
	}

	async function replaceSession(
		command: Extract<
			RpcCommand,
			{ type: "new_session" | "switch_session" | "fork" }
		>,
		pendingThrough = Infinity,
	) {
		// why: a session switch during startup restoration would otherwise resume its own model and stop being the choice that wins.
		await ready;
		if (command.type === "new_session") await refreshSession();
		const model = state.model && {
			provider: state.model.provider,
			id: state.model.id,
		};
		const thinkingLevel = state.thinkingLevel;
		clearExtensionUi();
		const response = await backend.request(command).catch(ignoreDeadBackend);
		if (!response) return;
		if (!response.success) {
			notify(response.error, "error");
			return;
		}
		if (
			(response.command === "new_session" ||
				response.command === "switch_session" ||
				response.command === "fork") &&
			response.data.cancelled
		) {
			return;
		}
		sessionEpoch += 1;
		clearRun(pendingThrough);
		// why: Pi rebuilds its runtime on a new session and reapplies the startup model and reasoning.
		if (command.type === "new_session" && model) {
			const restored = await refuseToToast({
				type: "set_model",
				provider: model.provider,
				modelId: model.id,
			});
			if (restored)
				await refuseToToast({
					type: "set_thinking_level",
					level: thinkingLevel,
				});
		}
		await Promise.all([loadMessages(), loadCommands(), refreshSession()]);
		return response;
	}

	// why: Pi drops compacted messages from get_messages, so rows anchored past the new end would never render; the finished compaction row moves to the end, where the compaction happened.
	function reanchorRows() {
		const end = state.messages.length;
		for (const [index, row] of state.serviceRows.entries()) {
			if (row.position > end) setState("serviceRows", index, { position: end });
		}
		const compaction = state.serviceRows.findLastIndex(
			(row) => row.kind === "compaction",
		);
		if (state.serviceRows[compaction]?.status === "ok") {
			setState("serviceRows", compaction, { position: end });
		}
	}

	attach([]);
	const loaded = selection.read();
	const saved = loaded.selection;
	if (loaded.error)
		notify(`Could not read model selection: ${loaded.error}`, "error");
	const sessionOverride = explicitSession(args);
	const maybeSessionFile = maybeSession(args);
	if (saved && !sessionOverride) setState("modelRestoring", true);
	const selectionOverride = modelOverride(args);
	const cliThinking = optionValue(args, "--thinking");
	const ready = (async () => {
		if (!saved || sessionOverride) return;
		const epoch = sessionEpoch;
		await refreshSession();
		if (epoch !== sessionEpoch) return;
		// why: Pi assigns a path to a new session before writing it; -c and --session-id can either resume a file or create a fresh session.
		if (maybeSessionFile && state.sessionFile && existsSync(state.sessionFile))
			return;
		if (!selectionOverride) {
			const startModel = state.model;
			const deadline = Date.now() + MODEL_RESTORE_TIMEOUT_MS;
			// why: a Pi extension's provider can still be fetching its model list at startup, and `set_model` answers "Model not found" until it lands, so retry that one error until the deadline; stop if the user picked another model meanwhile.
			const restore = () =>
				backend
					.request({
						type: "set_model",
						provider: saved.model.provider,
						modelId: saved.model.id,
					})
					.catch(ignoreDeadBackend);
			let response = await restore();
			while (
				response &&
				!response.success &&
				response.error.startsWith("Model not found") &&
				Date.now() < deadline
			) {
				await new Promise((resolve) =>
					setTimeout(resolve, MODEL_RESTORE_RETRY_MS),
				);
				if (
					epoch !== sessionEpoch ||
					state.model?.provider !== startModel?.provider ||
					state.model?.id !== startModel?.id
				)
					return;
				response = await restore();
			}
			if (epoch !== sessionEpoch) return;
			if (!response?.success) {
				if (response)
					notify(`Could not restore model: ${response.error}`, "error");
				return;
			}
		}
		const thinkingOverride = explicitThinking(args);
		const requestedLevel = !thinkingOverride
			? saved.thinkingLevel
			: !selectionOverride && isThinkingLevel(cliThinking)
				? cliThinking
				: undefined;
		if (requestedLevel)
			await backend
				.request({ type: "set_thinking_level", level: requestedLevel })
				.catch(ignoreDeadBackend);
		if (epoch !== sessionEpoch) return;
		await refreshSession();
	})().finally(() => setState("modelRestoring", false));

	function saveSelection() {
		if (!state.model) return;
		try {
			selection.write({
				model: { provider: state.model.provider, id: state.model.id },
				thinkingLevel: state.thinkingLevel,
			});
		} catch (error) {
			notify(`Could not save model selection: ${String(error)}`, "error");
		}
	}

	function inlineSkillPrompt(text: string) {
		// why: Pi returns already-expanded skill blocks when the user restores queued input.
		if (text.startsWith("/") || text.startsWith('<skill name="')) return text;

		// why: Pi expands only a leading /skill command; keep the original request as its arguments.
		for (const [, name] of text.matchAll(/(?:^|\s)\/(skill:\S+)/g)) {
			if (
				state.commands.find((command) => command.name === name)?.source ===
				"skill"
			) {
				return `/${name} ${text}`;
			}
		}
		return text;
	}

	// why: `prompt` with streamingBehavior starts a run when Pi is idle and queues otherwise, so a message sent in the gap before `agent_start` arrives is not lost; the `steer` and `follow_up` commands would be refused there.
	function send(
		text: string,
		mode: PendingMessage["mode"],
		images?: PromptImage[],
	): Promise<boolean> {
		const entry: PendingMessage = { id: ++lastPendingId, text, mode, images };
		unconfirmed.add(entry.id);
		setState("pending", state.pending.length, entry);
		const drop = () => clearPending(({ id }) => id === entry.id);
		const transition = sessionTransition;
		const sent = Promise.all([ready, transition])
			.then(() =>
				backend.request({
					type: "prompt",
					message: inlineSkillPrompt(text),
					images,
					streamingBehavior: mode === "prompt" ? undefined : mode,
				}),
			)
			.then((response) => {
				unconfirmed.delete(entry.id);
				if (!response.success) {
					drop();
					notify(response.error, "error");
					return false;
				}
				if (
					response.command === "prompt" &&
					response.data?.disposition === "handled"
				) {
					drop();
					// why: Pi has no model-change event, and a Pi extension command that switches the model has finished by the time its prompt is answered "handled".
					void refreshSession();
				}
				return true;
			})
			// why: a dead Backend is already shown by the error card, so only Pi's own refusal hands the text back to the input.
			.catch(() => {
				drop();
				return true;
			});
		inFlight.add(sent);
		void sent.finally(() => inFlight.delete(sent));
		return sent;
	}

	async function refuseToToast(command: RpcCommand) {
		const response = await backend.request(command).catch(ignoreDeadBackend);
		if (response && !response.success) notify(response.error, "error");
		return response?.success === true;
	}

	async function dequeue() {
		// why: clear_queue must not overtake a prompt still being accepted by Pi.
		await Promise.all(inFlight);
		const cleared = await backend
			.request({ type: "clear_queue" })
			.catch(ignoreDeadBackend);
		if (!cleared?.success || cleared.command !== "clear_queue") return [];
		const restore = (mode: "steer" | "followUp", texts: string[]) => {
			const pending = state.pending.filter((entry) => entry.mode === mode);
			return texts.map((text) => {
				const at = pending.findIndex((entry) => entry.text === text);
				const [entry] = at >= 0 ? pending.splice(at, 1) : [];
				return { text, images: entry?.images };
			});
		};
		const restored = [
			...restore("steer", cleared.data.steering),
			...restore("followUp", cleared.data.followUp),
		];
		clearPending(({ id, mode }) => mode !== "prompt" && !unconfirmed.has(id));
		return restored;
	}

	function shellOutput(label: string, output: string) {
		return [label, stripAnsiSequences(output).trimEnd()]
			.filter(Boolean)
			.join("\n");
	}

	const actions: PiActions = {
		prompt: (text, images) => send(text, "prompt", images),
		steer: (text, images) => send(text, "steer", images),
		followUp: (text, images) => send(text, "followUp", images),
		answerDialog,
		dequeue,
		async bash(command, excludeFromContext) {
			if (shellRun?.epoch === sessionEpoch) {
				notify("A shell command is already running", "warning");
				return false;
			}
			const label = `${excludeFromContext ? "!!" : "!"}${command}`;
			const run = { epoch: sessionEpoch, label, output: "" };
			shellRun = run;
			startRow("bash", label);
			try {
				await ready;
				if (run.epoch !== sessionEpoch) return false;
				const response = await backend.request({
					type: "bash",
					command,
					excludeFromContext,
				});
				if (run.epoch !== sessionEpoch) return false;
				if (!response.success) {
					finishRow("bash", {
						status: "failed",
						text: `${label}\n${response.error}`,
					});
					return false;
				}
				if (response.command !== "bash") return false;
				const { output, exitCode, cancelled, fullOutputPath, fullOutputError } =
					response.data;
				const status = cancelled
					? "cancelled"
					: exitCode
						? `exit ${exitCode}`
						: "";
				finishRow("bash", {
					status: status ? "failed" : "ok",
					text: [
						shellOutput(label, output),
						status,
						fullOutputPath,
						fullOutputError &&
							`Output truncated. Could not save the full output: ${fullOutputError}`,
					]
						.filter(Boolean)
						.join("\n"),
				});
				return true;
			} catch {
				if (run.epoch === sessionEpoch)
					finishRow("bash", { status: "failed", text: label });
				return false;
			} finally {
				if (shellRun === run) shellRun = undefined;
			}
		},
		abortBash() {
			if (!shellRun || shellRun.epoch !== sessionEpoch) return false;
			void refuseToToast({ type: "abort_bash" });
			return true;
		},
		async abort() {
			const wasWorking = state.working;
			for (const { id } of state.dialogs) answerDialog(id, { cancelled: true });
			// why: Pi continues queued messages after an abort, so the queue is emptied first and its text goes back to the caller.
			const cleared = await dequeue();
			const aborted = await backend
				.request({ type: "abort" })
				.catch(ignoreDeadBackend);
			if (wasWorking && aborted?.success) {
				setState("serviceRows", state.serviceRows.length, {
					kind: "interruption",
					position: state.messages.length,
					status: "failed",
					text: "request interrupted",
				});
			}
			return cleared;
		},
		async cycleModel(step) {
			sessionTransition = sessionTransition.then(async () => {
				await ready;
				if (step === 1) {
					if (await refuseToToast({ type: "cycle_model" })) {
						await refreshSession();
						saveSelection();
					}
					return;
				}
				// why: Pi's cycle_model RPC has no direction argument.
				const { models, model } = state;
				if (models.length < 2) return;
				const current = models.findIndex((entry) => sameModel(entry, model));
				const next =
					models[(Math.max(current, 0) - 1 + models.length) % models.length];
				if (
					next &&
					(await refuseToToast({
						type: "set_model",
						provider: next.provider,
						modelId: next.id,
					}))
				) {
					await refreshSession();
					saveSelection();
				}
			});
			await sessionTransition;
		},
		async cycleThinking() {
			sessionTransition = sessionTransition.then(async () => {
				await ready;
				const { thinkingLevels, thinkingLevel } = state;
				const level =
					thinkingLevels[
						(thinkingLevels.indexOf(thinkingLevel) + 1) % thinkingLevels.length
					];
				if (level !== undefined) await actions.setThinkingLevel(level);
			});
			await sessionTransition;
		},
		async setModel(model, level) {
			// why: Pi switches the model and level in separate RPCs; a prompt must wait for both.
			sessionTransition = sessionTransition.then(async () => {
				await ready;
				const epoch = sessionEpoch;
				const switched =
					(level !== undefined && sameModel(model, state.model)) ||
					(await refuseToToast({
						type: "set_model",
						provider: model.provider,
						modelId: model.id,
					}));
				if (epoch !== sessionEpoch) return;
				const applied =
					switched &&
					(level === undefined ||
						(await refuseToToast({ type: "set_thinking_level", level })));
				if (epoch !== sessionEpoch) return;
				await refreshSession();
				if (applied && epoch === sessionEpoch) saveSelection();
			});
			await sessionTransition;
		},
		async setThinkingLevel(level) {
			await ready;
			const success = await refuseToToast({
				type: "set_thinking_level",
				level,
			});
			await refreshSession();
			if (success) saveSelection();
		},
		async newSession() {
			const pendingThrough = lastPendingId;
			sessionTransition = sessionTransition.then(async () => {
				await replaceSession({ type: "new_session" }, pendingThrough);
			});
			await sessionTransition;
		},
		async switchSession(sessionFile) {
			await replaceSession({
				type: "switch_session",
				sessionPath: sessionFile,
			});
		},
		async fork(entryId) {
			const response = await replaceSession({ type: "fork", entryId });
			if (response?.command === "fork") setEditorText(response.data.text);
		},
		async compact(instructions) {
			await backend
				.request({ type: "compact", customInstructions: instructions })
				.catch(ignoreDeadBackend);
		},
		async sessionTree() {
			const response = await backend
				.request({ type: "get_tree" })
				.catch(ignoreDeadBackend);
			if (response?.command === "get_tree" && response.success) {
				return response.data;
			}
			return { tree: [], leafId: null };
		},
		restartBackend() {
			if (state.backendHealth.status !== "exited") return;
			attach(["-c"]);
		},
	};

	// why: Pi has no event for a session change an extension makes on its own, so the session a restart continues is asked from the live Backend; a dead or silent one leaves the last file the app saw.
	async function currentSessionFile() {
		if (state.backendHealth.status !== "running") return state.sessionFile;
		let timer: Timer | undefined;
		const silent = new Promise<undefined>((resolve) => {
			timer = setTimeout(resolve, SESSION_FILE_TIMEOUT_MS);
		});
		const response = await Promise.race([
			backend.request({ type: "get_state" }).catch(ignoreDeadBackend),
			silent,
		]);
		clearTimeout(timer);
		return response?.command === "get_state" && response.success
			? (response.data.sessionFile ?? null)
			: state.sessionFile;
	}

	function dispose() {
		closeDialogs(() => true);
		detach();
		return backend.stop();
	}

	const readonlyState: PiState = state;
	return { state: readonlyState, actions, currentSessionFile, dispose };
}

function userText(content: Extract<PiMessage, { role: "user" }>["content"]) {
	if (typeof content === "string") return content;
	return content
		.map((block) => (block.type === "text" ? block.text : ""))
		.join("");
}

function extensionName(path: string) {
	const parts = path.split("/").filter(Boolean);
	const file = (parts.pop() ?? path).replace(/\.[cm]?[jt]sx?$/, "");
	return file === "index" ? (parts.pop() ?? file) : file;
}

function toModelInfo(model: {
	provider: string;
	id: string;
	name?: string | null;
}): ModelInfo {
	return {
		provider: model.provider,
		id: model.id,
		name: model.name || model.id,
	};
}

function modelThinkingLevels(model: NonNullable<RpcSessionState["model"]>) {
	// why: Pi's level RPC only describes the active model; preview the others from their model definitions.
	if (!model.reasoning) return ["off"] satisfies ThinkingLevel[];
	return thinkingLevels.filter((level) => {
		const mapped = model.thinkingLevelMap?.[level];
		return (
			mapped !== null &&
			(mapped !== undefined || (level !== "xhigh" && level !== "max"))
		);
	});
}

function compactionOutcome(
	record: Extract<BackendRecord, { type: "compaction_end" }>,
): { status: "ok" | "failed"; text: string } {
	if (record.aborted) return { status: "failed", text: "Compaction aborted" };
	if (!record.result) {
		return {
			status: "failed",
			text: record.errorMessage ?? "Compaction failed",
		};
	}
	const { tokensBefore, estimatedTokensAfter } = record.result;
	const after =
		estimatedTokensAfter === undefined ? "?" : `~${estimatedTokensAfter}`;
	return {
		status: "ok",
		text: `Compacted context (${tokensBefore} → ${after} tokens)`,
	};
}

function applyUpdate(message: PiMessage | undefined, update: AssistantUpdate) {
	if (message?.role !== "assistant") return;
	switch (update.type) {
		case "text_start":
			message.content[update.contentIndex] = { type: "text", text: "" };
			break;
		case "text_delta": {
			const block = message.content[update.contentIndex];
			if (block?.type === "text") block.text += update.delta;
			break;
		}
		case "text_end":
			message.content[update.contentIndex] = {
				type: "text",
				text: update.content,
			};
			break;
		case "thinking_start":
			message.content[update.contentIndex] = { type: "thinking", thinking: "" };
			break;
		case "thinking_delta": {
			const block = message.content[update.contentIndex];
			if (block?.type === "thinking") block.thinking += update.delta;
			break;
		}
		case "thinking_end":
			message.content[update.contentIndex] = {
				type: "thinking",
				thinking: update.content,
			};
			break;
		case "toolcall_start":
			message.content[update.contentIndex] = {
				type: "toolCall",
				id: update.id,
				name: update.toolName,
				arguments: {},
			};
			break;
		case "toolcall_end":
			message.content[update.contentIndex] = update.toolCall;
			break;
	}
}
