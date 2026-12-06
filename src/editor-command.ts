import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
	type CommandOptions,
	commandPath,
	isWindows,
} from "./backend-command.ts";

type EditorCommand = {
	command: string;
	args: string[];
	env?: NodeJS.ProcessEnv;
};

function parseWindowsCommandLine(line: string) {
	const words: string[] = [];
	let word = "";
	let started = false;
	let quoted = false;
	for (let index = 0; index < line.length; index++) {
		let char = line[index];
		if (!quoted && (char === " " || char === "\t")) {
			if (started) words.push(word);
			word = "";
			started = false;
			continue;
		}
		started = true;
		// why: the Windows C runtime treats backslashes in argv[0] literally, even inside quotes.
		if (char === "\\" && words.length > 0) {
			let end = index + 1;
			while (line[end] === "\\") end++;
			const count = end - index;
			if (line[end] !== '"') {
				word += "\\".repeat(count);
				index = end - 1;
				continue;
			}
			word += "\\".repeat(Math.floor(count / 2));
			index = end;
			if (count % 2) {
				word += '"';
				continue;
			}
			char = line[index];
		}
		if (char === '"') {
			if (quoted && words.length > 0 && line[index + 1] === '"') {
				word += '"';
				index++;
			} else quoted = !quoted;
		} else word += char;
	}
	if (started) words.push(word);
	return words;
}

export function editorCommand(
	file: string,
	options: CommandOptions,
): EditorCommand {
	const { env } = options;
	const editor = env.VISUAL?.trim() || env.EDITOR?.trim();
	if (isWindows(options)) {
		if (!editor) {
			// why: Windows 11 can start Notepad through a short-lived launcher; wait for its process tree.
			return {
				command: "powershell.exe",
				args: [
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`$editor = Start-Process -FilePath notepad.exe -Wait -PassThru -NoNewWindow -ErrorAction Stop -ArgumentList ('"' + $env:PIU_EDITOR_FILE + '"'); exit $editor.ExitCode`,
				],
				env: { ...env, PIU_EDITOR_FILE: file },
			};
		}
		const [command, ...args] = parseWindowsCommandLine(editor);
		if (!command)
			throw new Error("Missing editor executable in VISUAL or EDITOR");
		const path = commandPath(command, options) ?? command;
		if (basename(path).toLowerCase() === "code.cmd") {
			// why: the VS Code launcher runs this same CLI; bypass cmd.exe so it cannot reinterpret the draft path.
			const root = resolve(dirname(path), "..");
			const executable = resolve(root, "Code.exe");
			const cli = resolve(root, "resources/app/out/cli.js");
			if (existsSync(executable) && existsSync(cli)) {
				const { VSCODE_DEV: _, ...childEnv } = env;
				return {
					command: executable,
					args: [cli, ...args, file],
					env: { ...childEnv, ELECTRON_RUN_AS_NODE: "1" },
				};
			}
		}
		if (/\.(cmd|bat)$/i.test(path)) {
			throw new Error(
				`Cannot launch ${path} as an editor; set VISUAL or EDITOR to an executable`,
			);
		}
		return { command: path, args: [...args, file] };
	}
	return {
		command: "/bin/sh",
		args: ["-c", `exec ${editor || "nano"} "$1"`, "piu-editor", file],
	};
}
