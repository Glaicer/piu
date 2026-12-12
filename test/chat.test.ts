import { expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getTreeSitterClient, RGBA, TextAttributes } from "@opentui/core";
import { darkTheme, lightTheme } from "../src/theme.ts";
import { panelText, startPiu, working } from "./harness.ts";
import { eventually } from "./process.ts";

test("clicking reply links opens web URLs and files relative to the working directory", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "piu-links-"));
	const log = join(cwd, "opened");
	const saved = {
		PATH: process.env.PATH,
		FORCE_HYPERLINK: process.env.FORCE_HYPERLINK,
	};
	const web = "https://example.com/docs?view=full#start";
	const file = join(cwd, "local guide.md");
	try {
		for (const opener of ["open", "xdg-open"]) {
			writeFileSync(
				join(cwd, opener),
				`#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\n`,
				{ mode: 0o755 },
			);
		}
		writeFileSync(file, "# Guide\n");
		process.env.PATH = [cwd, saved.PATH].join(delimiter);
		process.env.FORCE_HYPERLINK = "1";
		await using piu = await startPiu({
			cwd,
			script: {
				replies: [
					`Read the [web guide](${web}) or [local guide](./local%20guide.md). See also [blocked link](ssh://example.com).`,
				],
			},
		});
		await piu.mockInput.typeText("Where are the guides?");
		piu.mockInput.pressEnter();
		const frame = await piu.waitForFrame(
			(f) => f.includes("Read the web guide or local guide.") && !working(f),
		);
		const lines = frame.split("\n");
		const y = lines.findIndex((line) => line.includes("Read the web guide"));
		const line = lines[y] ?? "";
		const opened = () =>
			existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
		const x = line.indexOf("web guide");
		await piu.mockMouse.drag(x, y, x + 4, y);
		expect(piu.copied.map((write) => write.text)).toEqual(["web g"]);
		await piu.mockMouse.click(line.indexOf("blocked link"), y);
		await piu.mockMouse.click(x + 1, y);
		await eventually(() => opened().length === 1, "web link to open", 500);
		expect(opened()).toEqual([web]);
		await piu.mockMouse.click(line.indexOf("local guide"), y);
		await eventually(() => opened().length === 2, "local link to open", 500);
		expect(opened()).toEqual([web, pathToFileURL(file).href]);
	} finally {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(cwd, { recursive: true, force: true });
	}
});

const formatted = [
	"# Release notes",
	"",
	"Some **bold** words and `inline code`.",
	"",
	"- [ ] first item",
	"- [x] second item",
	"",
	"| Name | Value |",
	"| ---- | ----- |",
	"| alpha | 1 |",
	"",
	"```ts",
	"const answer: number = 42;",
	"```",
	"",
	"## Done",
].join("\n");

function isFormatted(frame: string) {
	const panel = agentPanel(frame);
	return (
		panel.includes("Release notes") &&
		panel.includes("Some bold words and inline code.") &&
		panel.includes("☐ first item") &&
		panel.includes("☑ second item") &&
		/│\s*Name\s*│\s*Value\s*│/.test(panel) &&
		panel.includes("const answer: number = 42;") &&
		panel.includes("Done") &&
		!panel.includes("| ----") &&
		!panel.includes("# ") &&
		!panel.includes("**") &&
		!panel.includes("`")
	);
}

function numberedLines(prefix: string, count: number) {
	return Array.from(
		{ length: count },
		(_, index) => `${prefix} ${String(index).padStart(3, "0")}`,
	).join("\n\n");
}

function spyOnHighlights() {
	const client = getTreeSitterClient();
	const whole = spyOn(client, "highlightOnce");
	const append = spyOn(client, "highlightAppend");
	return {
		whole: () => whole.mock.calls.map(([text]) => text),
		appends: () =>
			append.mock.calls.map(([, offset, text]) => ({ offset, text })),
		[Symbol.dispose]: () => {
			whole.mockRestore();
			append.mockRestore();
		},
	};
}

const agentPanel = (frame: string) => panelText(frame, 10);
const sidePanel = (frame: string) => panelText(frame, 150);

test("a skill invocation separates its chip from the request and hides its instructions", async () => {
	await using piu = await startPiu({
		extraBackendArgs: [
			"--skill",
			join(import.meta.dir, "fixtures/skills/review-notes/SKILL.md"),
		],
		script: { replies: ["Finished reviewing."] },
	});

	await piu.mockInput.typeText("/skill:review-notes Review these notes");
	piu.mockInput.pressEnter();

	const frame = await piu.waitForFrame((f) =>
		f.includes("Finished reviewing."),
	);
	const lines = agentPanel(frame).split("\n");
	const request = lines.findIndex((line) =>
		line.includes("Review these notes"),
	);
	expect(request).toBeGreaterThanOrEqual(0);
	expect(lines[request + 1]).toMatch(/─{3,}/);
	expect(lines[request + 2]).toContain("review-notes");
	expect(frame).not.toContain("<skill");
	expect(frame).not.toContain("Private fixture instructions.");
	const chip = piu
		.captureSpans()
		.lines.flatMap((line) => line.spans)
		.find((span) => span.text.includes("review-notes"));
	expect(chip?.bg.equals(RGBA.fromHex(darkTheme.chip))).toBe(true);
});

test("a reply with headings, lists, a table and code renders without raw Markdown markers", async () => {
	await using piu = await startPiu({ script: { replies: [formatted] } });

	await piu.mockInput.typeText("Notes");
	piu.mockInput.pressEnter();

	await piu.waitForFrame((frame) => !working(frame) && isFormatted(frame));
});

test("a keyword in a code block is drawn in the keyword colour", async () => {
	await using piu = await startPiu({ script: { replies: [formatted] } });
	const keyword = RGBA.fromHex(darkTheme.text);

	await piu.mockInput.typeText("Notes");
	piu.mockInput.pressEnter();

	await piu.waitForFrame(() =>
		piu
			.captureSpans()
			.lines.some((line) =>
				line.spans.some(
					(span) =>
						span.text.trim() === "const" &&
						span.fg.equals(keyword) &&
						(span.attributes & TextAttributes.BOLD) !== 0,
				),
			),
	);
});

test("a fenced block inside a list appears once and keeps its syntax colours after a theme change", async () => {
	const line = "const nested = 73;";
	await using piu = await startPiu({
		terminalBackground: "dark",
		script: { replies: [`- An example\n\n  \`\`\`ts\n  ${line}\n  \`\`\``] },
	});
	await piu.mockInput.typeText("List code");
	piu.mockInput.pressEnter();

	const highlighted = (color: string) =>
		piu
			.captureSpans()
			.lines.some((row) =>
				row.spans.some(
					(span) => span.text === "73" && span.fg.equals(RGBA.fromHex(color)),
				),
			);
	for (const [mode, theme] of [
		["dark", darkTheme],
		["light", lightTheme],
	] as const) {
		piu.reportTerminalBackground(mode);
		const frame = await piu.waitForFrame(
			(frame) =>
				!working(frame) &&
				agentPanel(frame).includes("An example") &&
				agentPanel(frame).includes(line) &&
				highlighted(theme.warning),
		);
		expect(agentPanel(frame).split(line)).toHaveLength(2);
		expect(agentPanel(frame)).not.toContain("```");
	}
});

test("the final frame of a streamed reply equals the same reply loaded in one chunk from the session", async () => {
	const dir = mkdtempSync(join(tmpdir(), "piu-session-"));
	try {
		await using streamed = await startPiu({
			dir,
			persistSession: true,
			script: { replies: [formatted], tokenSize: 1 },
		});
		await streamed.mockInput.typeText("Notes");
		streamed.mockInput.pressEnter();
		await streamed.waitForFrame(
			(frame) => !working(frame) && isFormatted(frame),
		);

		await using loaded = await startPiu({
			dir,
			persistSession: true,
			script: { replies: [] },
			args: ["--model", "faux/faux-1", "-c"],
		});
		const oneChunk = await loaded.waitForFrame(isFormatted);

		await streamed.waitForFrame((frame) => frame === oneChunk);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an open fence sends only new code to Tree-sitter as it grows", async () => {
	const code = Array.from(
		{ length: 40 },
		(_, index) => `const value${index} = 'some streamed code';`,
	).join("\n");
	const reply = `\`\`\`ts\n${code}\n\`\`\`\n\nAfter the fence`;
	using highlights = spyOnHighlights();
	await using piu = await startPiu({
		script: { replies: [reply], tokenSize: 8, tokensPerSecond: 250 },
	});

	await piu.mockInput.typeText("Code");
	piu.mockInput.pressEnter();
	await piu.waitForFrame(
		(frame) => working(frame) && agentPanel(frame).includes("value24"),
	);
	const appends = highlights.appends();
	expect(appends.length).toBeGreaterThan(1);
	let sent = "";
	for (const { offset, text } of appends) {
		expect(offset).toBe(sent.length);
		sent += text;
	}
	expect(sent).toContain("const value20");
	expect(code.startsWith(sent)).toBe(true);
	expect(highlights.whole()).toEqual([]);
	await piu.waitForFrame(
		(frame) => !working(frame) && agentPanel(frame).includes("After the fence"),
	);
});

test("a finished code block is not re-highlighted while later text streams after it", async () => {
	const code = "const cached: string = 'highlight me once';";
	const reply = `\`\`\`ts\n${code}\n\`\`\`\n\n${"More prose. ".repeat(60)}\n\nStill going. ${"Further text. ".repeat(60)}Finished.`;
	using highlights = spyOnHighlights();
	await using piu = await startPiu({
		script: { replies: [reply], tokenSize: 24, tokensPerSecond: 250 },
	});

	await piu.mockInput.typeText("Code");
	piu.mockInput.pressEnter();
	await piu.waitForFrame(
		(frame) =>
			working(frame) &&
			agentPanel(frame).includes("More prose.") &&
			agentPanel(frame).includes(code),
	);
	const whole = highlights.whole();
	const appends = highlights.appends();
	expect(
		[...whole, ...appends.map(({ text }) => text)].join("").trimEnd(),
	).toBe(code);
	await piu.waitForFrame(
		(frame) => working(frame) && agentPanel(frame).includes("Still going."),
	);
	expect(highlights.whole()).toEqual(whole);
	expect(highlights.appends()).toEqual(appends);
	await piu.waitForFrame(
		(frame) => !working(frame) && agentPanel(frame).includes("Finished."),
	);
	// why: OpenTUI can ask for one final whole-block highlight when streaming ends.
	const finalHighlights = highlights.whole().slice(whole.length);
	expect(finalHighlights.length).toBeLessThanOrEqual(1);
	for (const text of finalHighlights) expect(text.trimEnd()).toBe(code);
	expect(highlights.appends()).toEqual(appends);
});

const chatTail = (frame: string) =>
	agentPanel(frame)
		.split("\n")
		.slice(-3)
		.map((line) => line.trim());

test("the agent Panel follows new output at the bottom and stays put when scrolled up", async () => {
	const wheelTicks = 5;
	const maxWheelTicks = 300;
	await using piu = await startPiu({
		script: {
			replies: [numberedLines("Line", 120), "Fresh reply", "Third reply"],
		},
		config: { placement: { side: ["chat.messages"] } },
	});

	await piu.mockInput.typeText("Lines");
	piu.mockInput.pressEnter();
	await piu.waitForFrame((frame) => agentPanel(frame).includes("Line 119"));

	for (let tick = 0; tick < wheelTicks; tick++)
		await piu.mockMouse.scroll(10, 5, "up");
	const scrolledUp = agentPanel(
		await piu.waitForFrame((frame) => !agentPanel(frame).includes("Line 119")),
	);
	await piu.mockInput.typeText("More");
	piu.mockInput.pressEnter();
	const arrived = await piu.waitForFrame((frame) =>
		sidePanel(frame).includes("Fresh reply"),
	);
	expect(agentPanel(arrived)).toEqual(scrolledUp);

	const backAtBottom = async () => {
		await piu.renderOnce();
		const [last, blank1, blank2] = chatTail(piu.captureCharFrame());
		return last === "Fresh reply" && blank1 === "" && blank2 === "";
	};
	for (let tick = 0; tick < maxWheelTicks && !(await backAtBottom()); tick++)
		await piu.mockMouse.scroll(10, 5, "down");
	expect(await backAtBottom()).toBe(true);
	await piu.mockInput.typeText("Again");
	piu.mockInput.pressEnter();
	await piu.waitForFrame((frame) => agentPanel(frame).includes("Third reply"));
});

test("visible chat rows stay put while a reply streams and follow its tail at the bottom", async () => {
	await using piu = await startPiu({
		script: {
			replies: [numberedLines("Stream row", 100)],
			tokenSize: 6,
			tokensPerSecond: 150,
		},
		config: { placement: { side: ["chat.messages"] } },
	});
	await piu.mockInput.typeText("Stream rows");
	piu.mockInput.pressEnter();
	await piu.waitForFrame(
		(frame) => working(frame) && agentPanel(frame).includes("Stream row 025"),
	);

	piu.mockInput.pressKey("HOME", { ctrl: true });
	const top = await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Stream row 000") &&
			agentPanel(frame).includes("jump to bottom"),
	);
	const later = await piu.waitForFrame(
		(frame) => working(frame) && sidePanel(frame).includes("Stream row 060"),
	);
	expect(agentPanel(later)).toEqual(agentPanel(top));

	piu.mockInput.pressKey("END", { ctrl: true });
	await piu.waitForFrame(
		(frame) =>
			working(frame) &&
			agentPanel(frame).includes("Stream row 060") &&
			!agentPanel(frame).includes("jump to bottom"),
	);
	await piu.waitForFrame((frame) => {
		const [last, gap, padding] = chatTail(frame);
		return (
			!working(frame) &&
			last === "Stream row 099" &&
			gap === "" &&
			padding === ""
		);
	});
});

test("Ctrl+Home and Ctrl+End jump through chat and show a bottom hint when scrolled up", async () => {
	await using piu = await startPiu({
		script: { replies: [numberedLines("Line", 120)] },
	});
	await piu.mockInput.typeText("Lines");
	piu.mockInput.pressEnter();
	const bottom = await piu.waitForFrame(
		(frame) => agentPanel(frame).includes("Line 119") && !working(frame),
	);
	expect(agentPanel(bottom)).not.toContain("CTRL+End: jump to bottom");
	expect(chatTail(bottom)).toEqual(["Line 119", "", ""]);

	piu.mockInput.pressKey("HOME", { ctrl: true });
	const top = await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Line 000") &&
			agentPanel(frame).includes("CTRL+End: jump to bottom"),
	);
	expect(agentPanel(top)).not.toContain("Line 119");
	const hint = piu
		.captureSpans()
		.lines.flatMap((line) => line.spans)
		.find((span) => span.text.includes("CTRL+End"));
	expect(hint?.bg.equals(RGBA.fromHex("#555555"))).toBe(true);
	expect(hint?.fg.equals(RGBA.fromHex(darkTheme.barText))).toBe(true);

	piu.mockInput.pressKey("END", { ctrl: true });
	const end = await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Line 119") &&
			!agentPanel(frame).includes("CTRL+End: jump to bottom"),
	);
	expect(agentPanel(end)).not.toContain("Line 000");
});

test("clicking the bottom hint jumps to the latest chat output without starting a selection", async () => {
	await using piu = await startPiu({
		script: { replies: [numberedLines("Line", 120)] },
	});
	await piu.mockInput.typeText("Lines");
	piu.mockInput.pressEnter();
	await piu.waitForFrame(
		(frame) => agentPanel(frame).includes("Line 119") && !working(frame),
	);

	const hint = "CTRL+End: jump to bottom";
	piu.mockInput.pressKey("HOME", { ctrl: true });
	const top = await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Line 000") &&
			agentPanel(frame).includes(hint) &&
			!agentPanel(frame).includes("Line 119"),
	);
	const rows = top.split("\n");
	const row = rows.findIndex((line) => line.includes(hint));
	const column = (rows[row] ?? "").indexOf(hint);
	await piu.mockMouse.pressDown(column, row);
	const selecting = piu.renderer.getSelection()?.isDragging ?? false;
	await piu.mockMouse.release(column, row);
	await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Line 119") &&
			!agentPanel(frame).includes(hint),
	);
	expect(selecting).toBe(false);
});

test("chat jump keys and hint follow Config", async () => {
	await using piu = await startPiu({
		script: { replies: [numberedLines("Line", 120)] },
		config: {
			keybindings: { "chat.top": "alt+u", "chat.bottom": "alt+d" },
		},
	});
	await piu.mockInput.typeText("Lines");
	piu.mockInput.pressEnter();
	await piu.waitForFrame((frame) => agentPanel(frame).includes("Line 119"));

	piu.mockInput.pressKey("HOME", { ctrl: true });
	await piu.renderOnce();
	const unchanged = agentPanel(piu.captureCharFrame());
	expect(unchanged).toContain("Line 119");
	expect(unchanged).not.toContain("Line 000");
	expect(unchanged).not.toContain("jump to bottom");

	piu.mockInput.pressKey("u", { meta: true });
	const top = await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Line 000") &&
			agentPanel(frame).includes("alt+d: jump to bottom") &&
			!agentPanel(frame).includes("Line 119"),
	);
	expect(agentPanel(top)).not.toContain("Line 119");

	piu.mockInput.pressKey("d", { meta: true });
	const end = await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Line 119") &&
			!agentPanel(frame).includes("jump to bottom") &&
			!agentPanel(frame).includes("Line 000"),
	);
	expect(agentPanel(end)).not.toContain("Line 000");
});

test("the bottom hint follows mouse scrolling", async () => {
	await using piu = await startPiu({
		script: { replies: [numberedLines("Line", 120)] },
	});
	await piu.waitForFrame(
		(frame) =>
			frame.includes("faux-1") && frame.includes("/ commands   @ files"),
	);
	await piu.mockInput.typeText("Lines");
	piu.mockInput.pressEnter();
	await piu.waitForFrame(
		(frame) => agentPanel(frame).includes("Line 119") && !working(frame),
	);
	await piu.mockMouse.scroll(10, 5, "up");
	await piu.waitForFrame((frame) =>
		agentPanel(frame).includes("CTRL+End: jump to bottom"),
	);
	await piu.mockMouse.scroll(10, 5, "down");
	await piu.waitForFrame(
		(frame) =>
			agentPanel(frame).includes("Line 119") &&
			!agentPanel(frame).includes("CTRL+End: jump to bottom"),
	);
});

test("a replaced layout keeps the chat following output in whichever Panel holds it", async () => {
	await using piu = await startPiu({
		script: { replies: [numberedLines("Row", 60)] },
		config: {
			layout: {
				kind: "container",
				id: "root",
				direction: "column",
				size: "rest",
				children: [
					{ kind: "panel", id: "talk", direction: "column", size: "rest" },
					{ kind: "panel", id: "typing", direction: "column", size: 7 },
				],
			},
			placement: { talk: ["chat.messages"], typing: ["input.prompt"] },
		},
	});

	await piu.mockInput.typeText("Rows");
	piu.mockInput.pressEnter();
	await piu.waitForFrame((frame) => frame.includes("Row 059"));
});
