import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inputArea, startPiu } from "./harness.ts";

async function withEditor(
	script: string | undefined,
	run: (piu: Awaited<ReturnType<typeof startPiu>>) => Promise<void>,
) {
	const dir = mkdtempSync(join(tmpdir(), "piu editor "));
	try {
		const editor = join(dir, "fake editor.exe");
		if (script) writeFileSync(editor, `#!/bin/sh\n${script}`, { mode: 0o700 });
		await using piu = await startPiu({
			dir,
			terminalPlatform: "win32",
			appEnv: { VISUAL: `"${editor}" --wait` },
			script: { replies: ["Model got {lastUser}"] },
		});
		// why: the frame renderer has no terminal to hand over; the process test exercises that transition.
		using _suspend = spyOn(piu.renderer, "suspend").mockResolvedValue(
			undefined,
		);
		using _resume = spyOn(piu.renderer, "resume").mockResolvedValue(undefined);
		await piu.mockInput.typeText("original draft");
		await piu.waitForFrame((frame) =>
			inputArea(frame).includes("original draft"),
		);
		piu.mockInput.pressKey("g", { ctrl: true });
		await run(piu);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("Ctrl+G returns the edited Windows draft only after the editor exits", async () => {
	await withEditor(
		`[ "$#" = 2 ] && [ "$1" = --wait ] && [ "$(cat "$2")" = "original draft" ] || exit 42
printf 'edited\r\nsecond line' > "$2"
touch ready
while [ -d "$PWD" ] && [ ! -e release ]; do sleep 0.05; done
`,
		async (piu) => {
			const ready = await piu.waitForFrame(() =>
				existsSync(join(piu.dir, "ready")),
			);
			expect(inputArea(ready)).toContain("original draft");
			writeFileSync(join(piu.dir, "release"), "");
			await piu.waitForFrame((frame) =>
				inputArea(frame).includes("second line"),
			);
			piu.mockInput.pressEnter();
			await piu.waitForFrame((frame) =>
				frame.includes('Model got "edited\\nsecond line"'),
			);
		},
	);
});

test.each([
	["when the editor cannot be started", undefined, "ENOENT"],
	[
		"when the editor exits with an error",
		'printf " discarded" >> "$2"\nexit 42\n',
		"with 42",
	],
])("Ctrl+G keeps the Windows draft %s", async (_name, script, detail) => {
	await withEditor(script, async (piu) => {
		const frame = await piu.waitForFrame(
			(current) =>
				current.includes("Could not open external editor") &&
				current.includes(detail),
		);
		expect(inputArea(frame)).toContain("original draft");
		expect(inputArea(frame)).not.toContain("discarded");
		piu.mockInput.pressEnter();
		await piu.waitForFrame((current) =>
			current.includes('Model got "original draft"'),
		);
	});
});
