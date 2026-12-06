import { spawn } from "node:child_process";
import type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
} from "@earendil-works/pi-coding-agent";
import {
	type CommandOptions,
	isWindows,
	resolveBackend,
} from "./backend-command.ts";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.ts";

export type BackendConfig = { command: string; args: string[] };
export type ExtensionErrorRecord = {
	type: "extension_error";
	extensionPath: string;
	event: string;
	error: string;
};
export type BackendRecord =
	| JsonAgentSessionEvent
	| RpcExtensionUIRequest
	| ExtensionErrorRecord;
export type BackendHealth =
	| { status: "running" }
	| { status: "not-found"; command: string }
	| {
			status: "exited";
			code: number | null;
			signal: NodeJS.Signals | null;
			stderrTail: string;
	  };
export type Backend = ReturnType<typeof startBackend>;

const STDERR_TAIL_CHARS = 64 * 1024;
const STOP_GRACE_MS = 5000;

export function startBackend(
	config: BackendConfig,
	userArgs: string[],
	options: CommandOptions,
) {
	const windows = isWindows(options);
	const invocation = windows
		? resolveBackend(config, options)?.invocation
		: config;
	const child =
		invocation &&
		spawn(
			invocation.command,
			[...invocation.args, "--mode", "rpc", ...userArgs],
			{
				stdio: ["pipe", "pipe", "pipe"],
				cwd: options.cwd,
				env: {
					...(windows ? options.env : process.env),
					PIU_ADVISOR_DIALOG: "1",
				},
			},
		);
	const listeners = new Set<(record: BackendRecord) => void>();
	const healthListeners = new Set<(health: BackendHealth) => void>();
	const pending = new Map<
		string,
		{ resolve: (response: RpcResponse) => void; reject: (error: Error) => void }
	>();
	let nextId = 0;
	let stderr = "";
	let failure: Error | undefined;
	let health: BackendHealth = { status: "running" };
	let stopping: Promise<void> | undefined;

	const settle = (next: BackendHealth) => {
		if (health.status !== "running") return;
		health = next;
		for (const listener of healthListeners) listener(next);
	};

	const fail = (error: Error) => {
		failure ??= error;
		for (const request of pending.values()) request.reject(failure);
		pending.clear();
	};
	const keepStderr = (text: string) => {
		stderr = (stderr + text).slice(-STDERR_TAIL_CHARS);
	};
	const notFound = () =>
		settle({ status: "not-found", command: config.command });
	if (!child)
		queueMicrotask(() => {
			fail(new Error(`Cannot find or launch Backend: ${config.command}`));
			notFound();
		});
	child?.on("error", (error: NodeJS.ErrnoException) => {
		fail(error);
		if (error.code === "ENOENT") {
			notFound();
		} else {
			keepStderr(`${error.message}\n`);
		}
	});
	child?.on("exit", (code, signal) =>
		fail(new Error(`Backend exited (code ${code}, signal ${signal})`)),
	);
	// why: "close" fires after the stdio streams end, so the stderr tail is complete; a failed spawn emits "error" before "close", and the first terminal state wins.
	child?.on("close", (code, signal) =>
		settle({ status: "exited", code, signal, stderrTail: stderr }),
	);
	child?.stdin.on("error", fail);
	child?.stderr.setEncoding("utf8").on("data", keepStderr);

	if (child)
		attachJsonlLineReader(child.stdout, (line) => {
			let record: RpcResponse | BackendRecord;
			try {
				record = JSON.parse(line);
			} catch {
				return;
			}
			if (record.type === "response") {
				const request = record.id ? pending.get(record.id) : undefined;
				if (!request || !record.id) return;
				pending.delete(record.id);
				request.resolve(record);
				return;
			}
			for (const listener of listeners) listener(record);
		});

	const send = (record: RpcCommand | RpcExtensionUIResponse) => {
		child?.stdin.write(serializeJsonLine(record));
	};

	return {
		send,
		request(command: RpcCommand): Promise<RpcResponse> {
			if (failure) return Promise.reject(failure);
			const id = `piu-${++nextId}`;
			return new Promise((resolve, reject) => {
				pending.set(id, { resolve, reject });
				send({ ...command, id });
			});
		},
		onRecord(listener: (record: BackendRecord) => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		onHealth(listener: (health: BackendHealth) => void): () => void {
			healthListeners.add(listener);
			return () => healthListeners.delete(listener);
		},
		// why: Pi shuts down and runs its extensions' cleanup when its stdin ends; SIGTERM and SIGKILL go to this one child only, after a grace period, so a Backend that hangs cannot keep piu open.
		stop(): Promise<void> {
			stopping ??= new Promise<void>((resolve) => {
				if (!child || health.status !== "running") return resolve();
				const timers = [
					setTimeout(() => child.kill("SIGTERM"), STOP_GRACE_MS),
					setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS * 2),
				];
				healthListeners.add(() => {
					for (const timer of timers) clearTimeout(timer);
					resolve();
				});
				child.stdin.end();
			});
			return stopping;
		},
	};
}
