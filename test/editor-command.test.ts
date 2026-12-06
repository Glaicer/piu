import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { editorCommand } from "../src/editor-command.ts";

const file = String.raw`C:\Users\Jane Doe\AppData\Local\Temp\piu-editor\prompt.md`;
const windows = { cwd: process.cwd(), platform: "win32" } as const;

test("Windows defaults to Notepad and waits for its process tree", () => {
	const { command, args, env } = editorCommand(file, { ...windows, env: {} });
	expect(command).toBe("powershell.exe");
	expect(args.at(-1)).toContain("Start-Process -FilePath notepad.exe -Wait");
	expect(args.at(-1)).toContain(
		`-ArgumentList ('"' + $env:PIU_EDITOR_FILE + '"')`,
	);
	expect(args.at(-1)).not.toContain(file);
	expect(env?.PIU_EDITOR_FILE).toBe(file);
});

test.each<[NodeJS.ProcessEnv, string, string[]]>([
	[{ EDITOR: "code --wait" }, "code", ["--wait", file]],
	[
		{
			VISUAL: String.raw`  "C:\Program Files\Notepad++\notepad++.exe" -multiInst -nosession  `,
			EDITOR: "ignored.exe",
		},
		String.raw`C:\Program Files\Notepad++\notepad++.exe`,
		["-multiInst", "-nosession", file],
	],
	[
		{
			VISUAL: "  ",
			EDITOR: String.raw`editor.exe "C:\my settings\\" "" a"b"" c" "a\"b" ^&%x%`,
		},
		"editor.exe",
		["C:\\my settings\\", "", 'ab" c', 'a"b', "^&%x%", file],
	],
])("Windows parses editor settings %j", (env, command, args) => {
	expect(editorCommand(file, { ...windows, env })).toEqual({ command, args });
});

test("code --wait uses the installed VS Code CLI without running code.cmd", () => {
	const dir = mkdtempSync(join(tmpdir(), "VS Code "));
	try {
		const cli = join(dir, "resources", "app", "out", "cli.js");
		const executable = join(dir, "Code.exe");
		const bin = join(dir, "bin");
		mkdirSync(dirname(cli), { recursive: true });
		mkdirSync(bin);
		writeFileSync(executable, "");
		writeFileSync(cli, "");
		writeFileSync(
			join(bin, "code.cmd"),
			'"%~dp0..\\Code.exe" "%~dp0..\\resources\\app\\out\\cli.js" %*',
		);
		const env = { Path: bin, EDITOR: "code --wait", VSCODE_DEV: "1" };
		expect(editorCommand(file, { ...windows, env })).toEqual({
			command: executable,
			args: [cli, "--wait", file],
			env: { Path: bin, EDITOR: "code --wait", ELECTRON_RUN_AS_NODE: "1" },
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test.each(["linux", "darwin"] as const)(
	"%s keeps the shell editor syntax and nano default",
	(platform) => {
		const options = { cwd: process.cwd(), platform };
		expect(editorCommand(file, { ...options, env: {} })).toEqual({
			command: "/bin/sh",
			args: ["-c", 'exec nano "$1"', "piu-editor", file],
		});
		expect(
			editorCommand(file, {
				...options,
				env: { VISUAL: " '/some path/editor' --option ", EDITOR: "nano" },
			}),
		).toEqual({
			command: "/bin/sh",
			args: [
				"-c",
				`exec '/some path/editor' --option "$1"`,
				"piu-editor",
				file,
			],
		});
	},
);
