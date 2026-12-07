import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import {
	inputArea,
	panelText,
	startPiu,
	statusArea,
	working,
} from "./harness.ts";
import { hooks } from "./hooks.ts";

type Piu = Awaited<ReturnType<typeof startPiu>>;
type UiArgs = Record<string, string | number | string[]>;

async function send(piu: Piu, text: string) {
	await piu.mockInput.typeText(text);
	piu.mockInput.pressEnter();
}

const agentPanel = (frame: string) => panelText(frame, 10, 0);

function raising(args: UiArgs) {
	return {
		uiTool: true,
		replies: [
			{ toolCalls: [{ name: "ui", args }] },
			"Extension got `{toolResult}`",
		],
	};
}

async function raise(args: UiArgs) {
	const piu = await startPiu({ script: raising(args) });
	await send(piu, "go");
	return piu;
}

const gotValue = (value: string) => `Extension got {"value":${value}}`;

test("Advisor searches models and sends the model and effort in one reply", async () => {
	await using piu = await raise({
		method: "editor",
		title: "piu:advisor:v1",
		prefill: JSON.stringify({
			current: 1,
			options: [
				{ label: "Use current model", levels: ["off", "high"] },
				{ label: "Disable advisor", levels: [] },
				{
					label: "test/alpha",
					levels: ["off", "high"],
					model: { provider: "test", id: "alpha", name: "Alpha" },
				},
			],
		}),
	});
	await piu.waitForFrame(
		(f) =>
			f.includes("Disable advisor") &&
			f.includes("Use current model") &&
			f.includes("Favorites"),
	);
	await piu.mockInput.typeText("alpha");
	await piu.waitForFrame(
		(f) => f.includes("Reasoning effort") && f.includes("Alpha"),
	);
	piu.mockInput.pressTab();
	piu.mockInput.pressTab();
	piu.mockInput.pressArrow("right");
	piu.mockInput.pressEnter();
	await piu.waitForFrame((f) =>
		agentPanel(f).includes(
			gotValue(JSON.stringify(JSON.stringify({ index: 2, effort: "high" }))),
		),
	);
});

test("clicking the Advisor search row returns focus after selecting a model", async () => {
	await using piu = await raise({
		method: "editor",
		title: "piu:advisor:v1",
		prefill: JSON.stringify({
			current: 0,
			options: [
				{ label: "Disable advisor", levels: [] },
				{
					label: "test/alpha",
					levels: ["minimal", "high"],
					model: { provider: "test", id: "alpha", name: "Alpha" },
				},
			],
		}),
	});
	const frame = await piu.waitForFrame(
		(f) => f.includes("search models") && f.includes("Alpha"),
	);
	const lines = frame.split("\n");
	const modelRow = lines.findIndex((line) => line.includes("Alpha"));
	const searchRow = lines.findIndex((line) => line.includes("search models"));
	await piu.mockMouse.click(lines[modelRow]?.indexOf("Alpha") ?? 0, modelRow);
	const effortFrame = await piu.waitForFrame(
		(f) => f.includes("Reasoning effort") && /\bmin\s+high\b/.test(f),
	);
	expect(effortFrame).not.toContain("minimal");
	await piu.mockMouse.click(lines[searchRow]?.indexOf("›") ?? 0, searchRow);
	await piu.mockInput.typeText("missing");
	await piu.waitForFrame((f) => f.includes("No matching models"));
});

test("a select dialog opens a Modal, and the chosen option reaches the extension", async () => {
	await using piu = await raise({
		method: "select",
		title: "Pick a fruit",
		options: ["Apple", "Banana", "Cherry"],
	});
	await piu.waitForFrame(
		(f) => f.includes("Pick a fruit") && f.includes("Cherry"),
	);

	piu.mockInput.pressArrow("down");
	piu.mockInput.pressEnter();
	const frame = await piu.waitForFrame((f) =>
		agentPanel(f).includes(gotValue('"Banana"')),
	);
	expect(frame).not.toContain("Pick a fruit");
});

test("Esc on a select dialog gives the extension its cancelled value", async () => {
	await using piu = await raise({
		method: "select",
		title: "Pick a fruit",
		options: ["Apple", "Banana"],
	});
	await piu.waitForFrame((f) => f.includes("Pick a fruit"));

	piu.mockInput.pressEscape();
	await piu.waitForFrame((f) => agentPanel(f).includes(gotValue("null")));
});

test("clicking outside a select dialog gives the extension its cancelled value", async () => {
	await using piu = await raise({
		method: "select",
		title: "Pick a fruit",
		options: ["Apple", "Banana"],
	});
	await piu.waitForFrame((f) => f.includes("Pick a fruit"));

	await piu.mockMouse.click(3, 3);
	await piu.waitForFrame((f) => agentPanel(f).includes(gotValue("null")));
});

test("a select dialog with a long multi-line title keeps its options visible", async () => {
	const command = `git add src/a.ts src/b.ts && git commit -m "${"word ".repeat(30)}end"`;
	await using piu = await raise({
		method: "select",
		title: `Run external action?\n\n${command}`,
		options: ["No", "Yes"],
	});
	const frame = await piu.waitForFrame(
		(f) => f.includes("Run external action?") && f.includes('end"'),
	);

	const { x, y } = locate(frame, "Yes");
	await piu.mockMouse.click(x, y);
	await piu.waitForFrame((f) => agentPanel(f).includes(gotValue('"Yes"')));
});

function locate(frame: string, text: string) {
	const rows = frame.split("\n");
	const row = rows.findLastIndex((line) => line.includes(text));
	if (row < 0) throw new Error(`"${text}" is not in the frame:\n${frame}`);
	return { x: (rows[row] ?? "").indexOf(text) + 1, y: row };
}

test("a confirm dialog shows its message, and Enter on Yes tells the extension it was confirmed", async () => {
	await using piu = await raise({
		method: "confirm",
		title: "Clear session?",
		message: "All messages will be lost.",
	});
	await piu.waitForFrame(
		(f) => f.includes("Clear session?") && f.includes("All messages will be"),
	);

	piu.mockInput.pressEnter();
	await piu.waitForFrame((f) => agentPanel(f).includes(gotValue("true")));
});

test("clicking No on a confirm dialog tells the extension it was declined", async () => {
	await using piu = await raise({
		method: "confirm",
		title: "Clear session?",
		message: "All messages will be lost.",
	});
	const frame = await piu.waitForFrame((f) => f.includes("Clear session?"));

	const { x, y } = locate(frame, "No");
	await piu.mockMouse.click(x, y);
	await piu.waitForFrame((f) => agentPanel(f).includes(gotValue("false")));
});

test("an input dialog hands the typed text to the extension", async () => {
	await using piu = await raise({
		method: "input",
		title: "Enter a value",
		placeholder: "type something...",
	});
	await piu.waitForFrame(
		(f) => f.includes("Enter a value") && f.includes("type something..."),
	);

	await piu.mockInput.typeText("forty two");
	piu.mockInput.pressEnter();
	await piu.waitForFrame((f) =>
		agentPanel(f).includes(gotValue('"forty two"')),
	);
});

test("an editor dialog opens with its prefill, and Shift+Enter adds a line to what the extension gets", async () => {
	await using piu = await raise({
		method: "editor",
		title: "Edit some text",
		prefill: "Line 1",
	});
	await piu.waitForFrame(
		(f) => f.includes("Edit some text") && f.includes("Line 1"),
	);

	piu.mockInput.pressEnter({ shift: true });
	await piu.mockInput.typeText("Line 2");
	piu.mockInput.pressEnter();
	await piu.waitForFrame((f) =>
		agentPanel(f).includes(gotValue('"Line 1\\nLine 2"')),
	);
});

const unhandledChannelRequests: [string, string, string][] = [
	["an Extension that is not enabled", "opentui:nobody/ask", '{"v":1}'],
	[
		"a channel its Extension does not declare",
		"opentui:ask-user-question/other",
		'{"v":1}',
	],
	["an unknown payload version", "opentui:ask-user-question/ask", '{"v":2}'],
	["a payload that is not JSON", "opentui:ask-user-question/ask", "v1"],
	[
		"a payload its Module cannot read",
		"opentui:ask-user-question/ask",
		'{"v":1}',
	],
];

for (const [what, title, prefill] of unhandledChannelRequests) {
	test(`a reserved-title editor request for ${what} is cancelled without a Modal`, async () => {
		await using piu = await raise({ method: "editor", title, prefill });

		let modalShown = false;
		await piu.waitForFrame((f) => {
			modalShown ||= f.includes(title);
			return agentPanel(f).includes(gotValue("null"));
		});
		expect(modalShown).toBe(false);
	});
}

test("Esc on an input dialog gives the extension its cancelled value", async () => {
	await using piu = await raise({ method: "input", title: "Enter a value" });
	await piu.waitForFrame((f) => f.includes("Enter a value"));

	piu.mockInput.pressEscape();
	await piu.waitForFrame((f) => agentPanel(f).includes(gotValue("null")));
});

test("notify shows a Toast that is gone after its timeout", async () => {
	await using piu = await raise({
		method: "notify",
		message: "Build finished",
	});
	await piu.waitForFrame((f) => f.includes("Build finished"));

	await piu.waitForFrame((f) => !f.includes("Build finished"), 6000);
});

const statusPanel = statusArea;

test("setStatus text appears above the input and disappears when cleared", async () => {
	await using piu = await startPiu({
		script: {
			uiTool: true,
			replies: [
				{
					toolCalls: [
						{
							name: "ui",
							args: { method: "setStatus", key: "build", text: "Building 3/5" },
						},
					],
				},
				"Status set",
				{
					toolCalls: [
						{ name: "ui", args: { method: "setStatus", key: "build" } },
					],
				},
				"Status cleared",
			],
		},
	});
	await send(piu, "set");
	await piu.waitForFrame((f) => statusPanel(f).includes("Building 3/5"));

	await send(piu, "clear");
	await piu.waitForFrame(
		(f) =>
			agentPanel(f).includes("Status cleared") &&
			!statusPanel(f).includes("Building"),
	);
});

test("setTitle sets the terminal title", async () => {
	await using piu = await startPiu({
		script: raising({ method: "setTitle", title: "Deploying" }),
	});
	const setTitle = spyOn(piu.renderer, "setTerminalTitle").mockImplementation(
		() => {},
	);
	await send(piu, "go");
	await piu.waitForFrame((f) => agentPanel(f).includes("Extension got"));

	expect(setTitle).toHaveBeenCalledWith("Deploying");
});

test("set_editor_text puts the text in the input", async () => {
	await using piu = await raise({
		method: "setEditorText",
		text: "from the extension",
	});

	await piu.waitForFrame((f) => inputArea(f).includes("from the extension"));
});

test("a dialog still open when its tool call ends closes by itself, while the run goes on", async () => {
	await using piu = await startPiu({
		script: {
			uiTool: true,
			replies: [
				{
					toolCalls: [
						{
							name: "ui",
							args: {
								method: "abandon",
								title: "Stale question",
								options: ["A", "B"],
								ms: 500,
							},
						},
					],
				},
				{ toolCalls: [{ name: "bash", args: { command: "sleep 1.5" } }] },
				"Run finished",
			],
		},
	});
	await send(piu, "go");
	await piu.waitForFrame((f) => f.includes("Stale question"));

	await piu.waitForFrame((f) => !f.includes("Stale question") && working(f));
});

test("a dialog with a timeout closes once Pi has answered it, while its tool still runs", async () => {
	await using piu = await raise({
		method: "timeout",
		title: "Quick question",
		options: ["A", "B"],
		ms: 200,
		wait: 3000,
	});
	await piu.waitForFrame((f) => f.includes("Quick question"));

	const frame = await piu.waitForFrame(
		(f) => !f.includes("Quick question"),
		1500,
	);
	expect(working(frame)).toBe(true);
});

test("a dialog raised outside any tool call outlives the tools and closes when the run ends", async () => {
	await using piu = await startPiu({
		script: {
			uiTool: true,
			replies: [
				{
					toolCalls: [
						{
							name: "ui",
							args: { method: "later", title: "Late question", options: ["A"] },
						},
					],
				},
				{ toolCalls: [{ name: "bash", args: { command: "sleep 0.3" } }] },
				{ toolCalls: [{ name: "bash", args: { command: "sleep 0.9" } }] },
				"Run finished",
			],
		},
	});
	await send(piu, "go");
	await piu.waitForFrame(
		(f) => f.includes("Late question") && f.includes("sleep 0.9"),
	);

	await piu.waitForFrame(
		(f) =>
			agentPanel(f).includes("Run finished") && !f.includes("Late question"),
	);
});

test("a dialog raised by a tool that is then aborted disappears, and the run ends", async () => {
	await using piu = await startPiu({
		script: raising({
			method: "stubborn",
			title: "Doomed question",
			options: ["A", "B"],
		}),
		config: { placement: { status: ["probe.capture"] } },
		extensions: join(import.meta.dir, "fixtures/extensions"),
	});
	await send(piu, "go");
	await piu.waitForFrame((f) => f.includes("Doomed question"));

	await hooks.probe.actions?.abort();
	await piu.waitForFrame((f) => !f.includes("Doomed question") && !working(f));
});

test("a new session drops the old session's statuses and keeps the ones its own start sets", async () => {
	await using piu = await startPiu({
		script: {
			uiTool: true,
			statusOnStart: "Booted",
			replies: [
				{
					toolCalls: [
						{
							name: "ui",
							args: { method: "setStatus", key: "build", text: "Building" },
						},
					],
				},
				"Status set",
			],
		},
	});
	await send(piu, "set");
	await piu.waitForFrame(
		(f) =>
			statusPanel(f).includes("Booted") && statusPanel(f).includes("Building"),
	);

	await send(piu, "/new");
	await piu.waitForFrame((f) => !agentPanel(f).includes("Status set"));
	const frame = await piu.waitForFrame((f) =>
		statusPanel(f).includes("Booted"),
	);
	expect(statusPanel(frame)).not.toContain("Building");
});

test("when Pi rejects a prompt, a Toast says why and the text stays in the input", async () => {
	await using piu = await startPiu({
		script: { replies: ["never sent"] },
		args: ["--model", "anthropic/claude-sonnet-4-5"],
	});
	await send(piu, "hello there");

	const frame = await piu.waitForFrame((f) =>
		f.includes("No API key found for anthropic"),
	);
	expect(inputArea(frame)).toContain("hello there");
	expect(frame).not.toContain("never sent");
});
