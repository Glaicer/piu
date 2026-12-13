import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
	type FauxContentBlock,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
	getCurrentSystemMessage,
	getCurrentTools,
	type Message,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { FauxScript, FauxStep } from "../harness.ts";

export default function (pi: ExtensionAPI) {
	const scriptPath = process.env.PIU_FAUX_SCRIPT;
	if (!scriptPath) throw new Error("PIU_FAUX_SCRIPT is not set");
	const script: FauxScript = JSON.parse(readFileSync(scriptPath, "utf8"));
	const faux = fauxProvider({
		provider: "faux",
		models: [
			{
				id: "faux-1",
				name: script.emptyModelName ? "" : undefined,
				contextWindow: script.contextWindow,
			},
			{
				id: "faux-2",
				name: script.longModelName
					? "A very long model name that stretches well beyond the width of the model picker"
					: script.namedModel
						? "Faux Reasoner"
						: undefined,
				reasoning: true,
				contextWindow: script.contextWindow,
			},
			...(script.manyModels
				? Array.from({ length: 25 }, (_, index) => ({
						id: `extra-${String(index).padStart(2, "0")}`,
					}))
				: []),
			...(script.colonModel ? [{ id: "faux-2:free", reasoning: true }] : []),
			...(script.altReasoningModel ? [{ id: "faux-3", reasoning: true }] : []),
		],
		tokensPerSecond: script.tokensPerSecond,
		tokenSize: script.tokenSize
			? { min: script.tokenSize, max: script.tokenSize }
			: undefined,
	});
	const lastUser = (context: { messages: Message[] }) => {
		const message = context.messages.findLast((m) => m.role === "user");
		const content = message?.content ?? "";
		return JSON.stringify(
			typeof content === "string"
				? content
				: content
						.map((block) => (block.type === "text" ? block.text : ""))
						.join(""),
		);
	};
	const lastToolResult = (context: { messages: Message[] }) => {
		const message = context.messages.findLast((m) => m.role === "toolResult");
		return (message?.content ?? [])
			.map((block) => (block.type === "text" ? block.text : ""))
			.join("");
	};
	const substitute = (
		text: string,
		context: { messages: Message[] },
		modelId: string,
		reasoning: string,
	) =>
		text
			.replaceAll("{model}", modelId)
			.replaceAll("{reasoning}", reasoning)
			.replaceAll("{lastUser}", lastUser(context))
			.replaceAll("{toolResult}", lastToolResult(context))
			.replaceAll(
				"{skillLocations}",
				Array.from(
					(
						getCurrentSystemMessage(context.messages)?.sections?.skills ?? ""
					).matchAll(/<location>([^<]+)<\/location>/g),
					(match) => match[1],
				).join(" "),
			)
			.replaceAll(
				"{modeInstructions}",
				getCurrentSystemMessage(context.messages)?.sections?.mode ?? "",
			)
			.replaceAll(
				"{tools}",
				getCurrentTools(context.messages)
					.map((tool) => tool.name)
					.sort()
					.join(","),
			)
			.replaceAll(
				"{messages}",
				String(
					context.messages.filter(
						(message) =>
							message.role === "user" || message.role === "assistant",
					).length,
				),
			);
	if (script.limitedReasoning) {
		const model = faux.getModel("faux-2");
		if (model) model.thinkingLevelMap = { xhigh: null, max: null };
	}
	faux.setResponses(
		script.replies.map((reply) => (context, options, _state, model) => {
			const step: FauxStep =
				typeof reply === "string" ? { text: reply } : reply;
			const blocks: FauxContentBlock[] = [];
			if (step.thinking) blocks.push(fauxThinking(step.thinking));
			if (step.text)
				blocks.push(
					fauxText(
						substitute(
							step.text,
							context,
							model.id,
							options?.reasoning ?? "off",
						),
					),
				);
			for (const call of step.toolCalls ?? [])
				blocks.push(fauxToolCall(call.name, call.args));
			return step.error
				? fauxAssistantMessage(blocks, {
						stopReason: "error",
						errorMessage: step.error,
					})
				: fauxAssistantMessage(blocks);
		}),
	);
	// why: without a provider Pi falls back to its `unknown` model, so a side request fails at the provider and a test can check that the window shows an error rather than nothing.
	if (!script.noModels) pi.registerProvider(faux.provider);
	if (script.sameIdProvider) {
		const other = fauxProvider({
			provider: "other",
			api: "other-faux",
			models: [{ id: "faux-1" }],
		});
		pi.registerProvider(
			script.denyOtherOnFile
				? {
						...other.provider,
						auth: {
							apiKey: {
								name: "Faux",
								resolve: async () =>
									existsSync(`${scriptPath}.deny`) ? undefined : { auth: {} },
							},
						},
					}
				: other.provider,
		);
	}
	const pidLog = process.env.PIU_PID_LOG;
	if (pidLog) {
		const note = (event: string) =>
			appendFileSync(
				pidLog,
				`${JSON.stringify({ event, pid: process.pid, ppid: process.ppid })}\n`,
			);
		note("start");
		pi.on("session_shutdown", () => note("shutdown"));
		pi.on("session_start", (event) => note(`session_start:${event.reason}`));
	}
	if (script.uiTool) registerUiTool(pi);
	if (script.statusOnStart) {
		const text = script.statusOnStart;
		pi.on("session_start", async (_event, ctx) =>
			ctx.ui.setStatus("boot", text),
		);
	}
	if (script.failingHook) {
		pi.on("turn_start", () => {
			throw new Error("hook exploded");
		});
	}
	if (script.switchCommands) {
		pi.registerCommand("level-high", {
			handler: async () => pi.setThinkingLevel("high"),
		});
		pi.registerCommand("to-faux-2", {
			handler: async (_args, ctx) => {
				const model = ctx.modelRegistry.find("faux", "faux-2");
				if (model) await pi.setModel(model);
			},
		});
	}
	if (script.freshSessionCommand) {
		pi.registerCommand("fresh", {
			handler: async (_args, ctx) => {
				await ctx.newSession();
			},
		});
	}
	if (script.echoCompactInstructions) {
		pi.on("session_before_compact", (event, ctx) => {
			ctx.ui.notify(`instructions: ${event.customInstructions}`, "info");
		});
	}
	if (script.compactCommand) {
		pi.registerCommand("compact-now", {
			handler: async (_args, ctx) => {
				ctx.compact();
			},
		});
	}
	if (script.branchBackCommand) {
		// why: Pi's RPC has no way to branch inside one session; only an extension can navigate the tree back to the first reply, and sending the next prompt from the same handler keeps the test free of timing.
		pi.registerCommand("branch-back", {
			handler: async (args, ctx) => {
				await ctx.waitForIdle();
				const reply = ctx.sessionManager
					.getEntries()
					.find(
						(entry) =>
							entry.type === "message" && entry.message.role === "assistant",
					);
				if (reply) await ctx.navigateTree(reply.id);
				if (args) pi.sendUserMessage(args);
			},
		});
	}
	for (const name of script.extensionCommands ?? []) {
		pi.registerCommand(name, {
			description: `Extension command ${name}`,
			handler: async () => {},
		});
	}
	if (script.crash) {
		const { code, stderr } = script.crash;
		pi.registerCommand("crash", {
			handler: async () => {
				process.stderr.write(stderr);
				process.exit(code);
			},
		});
	}
}

type UiParams = {
	method: string;
	title?: string;
	options?: string[];
	message?: string;
	placeholder?: string;
	prefill?: string;
	text?: string;
	key?: string;
	ms?: number;
	wait?: number;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// why: one tool lets a script drive every extension UI method after startup, so a test can spy on the renderer first and no `/command` list gets in the way.
function registerUiTool(pi: ExtensionAPI) {
	let armed: { title: string; options: string[] } | undefined;
	pi.on("turn_start", async (_event, ctx) => {
		if (!armed) return;
		const { title, options } = armed;
		armed = undefined;
		void ctx.ui.select(title, options);
	});
	pi.registerTool({
		name: "ui",
		label: "UI",
		description: "Raises an extension UI request",
		parameters: {
			type: "object",
			properties: {
				method: { type: "string" },
				title: { type: "string" },
				options: { type: "array", items: { type: "string" } },
				message: { type: "string" },
				placeholder: { type: "string" },
				prefill: { type: "string" },
				text: { type: "string" },
				key: { type: "string" },
				ms: { type: "number" },
				wait: { type: "number" },
			},
			required: ["method"],
		},
		async execute(_id, args, signal, _onUpdate, ctx) {
			const params = args as UiParams;
			const { ui } = ctx;
			const title = params.title ?? "";
			const done = (value: unknown) => ({
				content: [{ type: "text" as const, text: JSON.stringify({ value }) }],
				details: {},
			});
			switch (params.method) {
				case "select":
					return done(
						(await ui.select(title, params.options ?? [], { signal })) ?? null,
					);
				case "confirm":
					return done(
						await ui.confirm(title, params.message ?? "", { signal }),
					);
				case "input":
					return done(
						(await ui.input(title, params.placeholder, { signal })) ?? null,
					);
				case "editor":
					return done((await ui.editor(title, params.prefill)) ?? null);
				case "stubborn":
					return done((await ui.select(title, params.options ?? [])) ?? null);
				case "abandon":
					await Promise.race([
						ui.select(title, params.options ?? []),
						sleep(params.ms ?? 100),
					]);
					return done("abandoned");
				case "timeout": {
					const value = await ui.select(title, params.options ?? [], {
						timeout: params.ms,
					});
					await sleep(params.wait ?? 0);
					return done(value ?? null);
				}
				case "later":
					armed = { title, options: params.options ?? [] };
					return done("armed");
				case "notify":
					ui.notify(params.message ?? "", "info");
					break;
				case "setStatus":
					ui.setStatus(params.key ?? "", params.text);
					break;
				case "setTitle":
					ui.setTitle(title);
					break;
				case "setEditorText":
					ui.setEditorText(params.text ?? "");
					break;
			}
			return done("ok");
		},
	});
}
