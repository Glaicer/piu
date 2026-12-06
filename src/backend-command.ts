import {
	accessSync,
	constants,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import {
	basename,
	delimiter,
	dirname,
	extname,
	isAbsolute,
	join,
	resolve,
	sep,
	win32,
} from "node:path";
import { fileURLToPath } from "node:url";
import type { BackendConfig } from "./backend.ts";

function isExecutable(path: string, windows: boolean) {
	try {
		if (!statSync(path).isFile()) return false;
		if (!windows) accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export type CommandOptions = {
	cwd: string;
	env: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	pathDelimiter?: string;
};

export function isWindows({
	platform = process.platform,
}: {
	platform?: NodeJS.Platform;
} = {}) {
	return platform === "win32";
}

function windowsEnv(env: NodeJS.ProcessEnv, key: string) {
	return (
		env[key] ??
		Object.entries(env).find(([name]) => name.toUpperCase() === key)?.[1]
	);
}

const windowsExtensions = [".com", ".exe", ".cmd"];
const windowsPath = (path: string) => path.replaceAll("\\", sep);

export function commandPath(command: string, options: CommandOptions) {
	const { cwd, env } = options;
	const windows = isWindows(options);
	const pathVar = windows ? windowsEnv(env, "PATH") : env.PATH;
	const pathDelimiter =
		options.pathDelimiter ?? (windows ? win32.delimiter : delimiter);
	const explicit = windows
		? /[/\\]|^[a-z]:/i.test(command)
		: command.includes("/");
	const name = windows ? windowsPath(command) : command;
	const candidates = explicit
		? [resolve(cwd, name)]
		: (pathVar ?? "")
				.split(pathDelimiter)
				.filter(Boolean)
				.map((dir) =>
					resolve(
						cwd,
						windows ? windowsPath(dir.replace(/^"(.*)"$/, "$1")) : dir,
						name,
					),
				);
	const canRun = (file: string) => isExecutable(file, windows);
	if (!windows || windowsExtensions.includes(extname(name).toLowerCase()))
		return candidates.find(canRun);
	const extensions = (windowsEnv(env, "PATHEXT") ?? windowsExtensions.join(";"))
		.split(";")
		.map((entry) => entry.trim().toLowerCase())
		.filter((entry) => windowsExtensions.includes(entry));
	return candidates
		.flatMap((path) => extensions.map((ext) => path + ext))
		.find(canRun);
}

export function resolveCommand(command: string, options: CommandOptions) {
	const file = commandPath(command, options);
	return file && realpathSync(file);
}

function shimPath(value: string, dir: string) {
	const relative = /^(?:%~dp0|%dp0%)[\\/]+([^%]+)$/i.exec(value)?.[1];
	if (relative) return resolve(dir, windowsPath(relative));
	const path = windowsPath(value);
	if (isAbsolute(path) && !path.includes("%")) return path;
}

const npmShimHeader = String.raw`@echo off
goto start
:find_dp0
set dp0=%~dp0
exit /b
:start
setlocal
call :find_dp0
if exist "%dp0%\node.exe" (
set "_prog=%dp0%\node.exe"
) else (
set "_prog=node"`;
const batchPathExt = "set pathext=%pathext:;.js;=;%";
const npmShimLaunch =
	"endlocal & goto #_undefined_# 2>nul || title %comspec% & ";
const pnpmLocalNode = String.raw`"%~dp0\node.exe"`;
const nodeLaunch = /^@?(node(?:\.exe)?|"[^"]+")\s+"([^"]+\.[cm]?js)"\s+%\*$/i;

function shimLaunch(lines: string[]) {
	const launch = lines.at(-1) ?? "";
	const header = lines.slice(0, -1).join("\n").toLowerCase();
	const npmOld = header === `${npmShimHeader}\n${batchPathExt}\n)`;
	if (npmOld || header === `${npmShimHeader}\n)`) {
		const prefix = `${npmShimLaunch}${npmOld ? "" : `${batchPathExt} & `}"%_prog%"`;
		if (!launch.toLowerCase().startsWith(prefix)) return undefined;
		const target = /^\s+"([^"]+\.[cm]?js)"\s+%\*$/i.exec(
			launch.slice(prefix.length),
		)?.[1];
		return target ? { target, localNode: true } : undefined;
	}
	if (header === "@setlocal") {
		const [, runtime, target] = nodeLaunch.exec(launch) ?? [];
		if (runtime && target) return { target, runtime };
	}
	if (lines.length !== 7) return undefined;
	const [start, exists, local = "", otherwise, pathExt, fallback = "", end] =
		lines;
	const [, localRuntime, localTarget] = nodeLaunch.exec(local) ?? [];
	const [, runtime, target] = nodeLaunch.exec(fallback) ?? [];
	if (
		start?.toLowerCase() === "@setlocal" &&
		exists?.toLowerCase() === `@if exist ${pnpmLocalNode} (` &&
		localRuntime?.toLowerCase() === pnpmLocalNode &&
		otherwise?.toLowerCase() === ") else (" &&
		pathExt?.toLowerCase() === `@${batchPathExt}` &&
		runtime?.toLowerCase() === "node" &&
		target &&
		target === localTarget &&
		end === ")"
	)
		return { target, localNode: true };
}

// why: accept package-manager Node launchers, not arbitrary batch code that could alter the command or reinterpret its arguments.
function windowsShim(file: string, options: CommandOptions) {
	try {
		if (statSync(file).size > 65536) return undefined;
		const lines = readFileSync(file, "utf8")
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);
		const launch = shimLaunch(lines);
		if (!launch) return undefined;
		const dir = dirname(file);
		const target = shimPath(launch.target, dir);
		if (!target || !isExecutable(target, true)) return undefined;
		if (launch.runtime?.startsWith('"')) {
			const node = shimPath(launch.runtime.slice(1, -1), dir);
			if (!node || basename(node).toLowerCase() !== "node.exe")
				return undefined;
			const command = commandPath(node, options);
			return command ? { command, target } : undefined;
		}
		const command =
			(launch.localNode
				? commandPath(join(dir, "node.exe"), options)
				: undefined) ?? commandPath("node.exe", options);
		return command ? { command, target } : undefined;
	} catch {
		return undefined;
	}
}

export function resolveBackend(config: BackendConfig, options: CommandOptions) {
	const selected = commandPath(config.command, options);
	if (!selected) return undefined;
	const file = realpathSync(selected);
	const windows = isWindows(options);
	const ext = extname(selected).toLowerCase();
	if (windows && ext === ".cmd") {
		const shim = windowsShim(selected, options);
		if (!shim) return undefined;
		return {
			file,
			selected,
			invocation: {
				command: shim.command,
				args: [shim.target, ...config.args],
			},
			shimTarget: shim.target,
		};
	}
	if (windows && ext !== ".exe" && ext !== ".com") return undefined;
	return {
		file,
		selected,
		invocation: windows ? { ...config, command: selected } : config,
	};
}

// why: Pi takes `remove` or `compile` only as its first argument, so the configured RPC arguments are dropped; an `env` wrapper's assignments go to the environment instead, and a `node`/`bun` launcher keeps its script.
export function backendSubcommand(
	config: BackendConfig,
	options: CommandOptions,
	subcommand: readonly string[],
) {
	const { command, args } = config;
	const withEnv = basename(command) === "env";
	const launcher = withEnv
		? args.findIndex((arg) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg))
		: -1;
	const executable = withEnv ? args[launcher] : command;
	if (!executable) throw new Error("Backend command is missing after env");
	const windows = isWindows(options);
	let entrypoint = executable;
	if (windows) {
		const backend = resolveBackend({ command: executable, args: [] }, options);
		if (!backend)
			throw new Error(`Cannot find or launch Backend: ${executable}`);
		entrypoint = backend.invocation.command;
		if (backend.shimTarget)
			return [entrypoint, backend.shimTarget, ...subcommand];
	} else {
		entrypoint = commandPath(executable, options) ?? executable;
	}
	const name = basename(entrypoint);
	const runtime = windows ? name.toLowerCase().replace(/\.exe$/, "") : name;
	const script = ["node", "bun"].includes(runtime)
		? args[launcher + 1]
		: undefined;
	return [
		entrypoint,
		...(script && !script.startsWith("-")
			? [resolve(options.cwd, windows ? windowsPath(script) : script)]
			: []),
		...subcommand,
	];
}

// why: a Backend whose command line starts with `NAME=value` assignments (an `env` wrapper or a launcher) reads settings from a different environment than piu.
export function backendEnvironment(
	config: BackendConfig,
	env: NodeJS.ProcessEnv,
) {
	const merged = { ...env };
	for (const arg of config.args) {
		const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(arg);
		if (!match?.[1]) break;
		merged[match[1]] = match[2] ?? "";
	}
	return merged;
}

// why: Pi resolves a leading `~` and a `file:` URL against the home of the process that reads the path, which for the Backend is the one its command line sets; it trims a resource path from settings but not the agent dir in its environment.
export function expandPath(value: string, home: string, trim = false) {
	const path = trim ? value.trim() : value;
	if (path.startsWith("file://")) return fileURLToPath(path);
	if (path === "~") return home;
	if (path.startsWith("~/")) return join(home, path.slice(2));
	return path;
}

// why: the agent dir Pi reads its settings from follows the Backend's own environment, so `PI_CODING_AGENT_DIR` and `HOME` come from its command line rather than from piu's.
export function backendAgentDir(cwd: string, env: NodeJS.ProcessEnv) {
	const home = env.HOME ?? homedir();
	return resolve(
		cwd,
		expandPath(env.PI_CODING_AGENT_DIR || join(home, ".pi/agent"), home),
	);
}
