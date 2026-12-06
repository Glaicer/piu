import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startBackend } from "../src/backend.ts";
import {
	backendSubcommand,
	commandPath,
	resolveBackend,
} from "../src/backend-command.ts";
import { detectInstall } from "../src/backend-install.ts";
import { createBackendUpdate } from "../src/backend-update.ts";
import { startUpdateCheck } from "../src/backend-updates.ts";
import { installOrigin } from "../src/install-origin.ts";
import { json, piLatestUrl, releaseSources } from "./releases.ts";

test("Windows resolves pi in PATH and PATHEXT order, without choosing the sh shim", () => {
	const cwd = mkdtempSync(join(tmpdir(), "piu Windows "));
	try {
		for (const name of ["pi", "pi.bat", "pi.cmd", "pi.exe"])
			writeFileSync(join(cwd, name), "");
		const options = {
			cwd,
			env: { Path: `missing|"${cwd}"`, PATHEXT: ".BAT;.CMD;.EXE" },
			platform: "win32" as const,
			pathDelimiter: "|",
		};
		expect(commandPath("pi", options)).toBe(join(cwd, "pi.cmd"));
		expect(
			commandPath("pi", {
				...options,
				env: { ...options.env, PATHEXT: ".EXE;.CMD" },
			}),
		).toBe(join(cwd, "pi.exe"));
		expect(
			commandPath(join(cwd, "pi.cmd").replaceAll("/", "\\"), {
				...options,
				env: {},
			}),
		).toBe(join(cwd, "pi.cmd"));
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("the Backend updater reports it is unsupported on Windows", async () => {
	const notice = Promise.withResolvers<{ message: string; error?: boolean }>();
	const sources = releaseSources({});
	const options = {
		config: { command: "not-installed", args: [] },
		cwd: tmpdir(),
		home: tmpdir(),
		env: {},
		platform: "win32" as const,
		fetch: sources.fetch,
	};
	const updater = createBackendUpdate(options, {
		progress() {},
		notify(message, error) {
			notice.resolve({ message, error });
		},
		restart() {
			throw new Error("Unexpected restart");
		},
	});
	try {
		updater.run();
		expect(await notice.promise).toEqual({
			message:
				"/update is not supported on Windows; update the Backend with its package manager",
			error: true,
		});
		expect(sources.calls).toEqual([]);
	} finally {
		updater.dispose();
	}
});

const argv = ["two words", 'a"b', "%PATH%", "a^b", "a&b", ""];
const packageName = "@earendil-works/pi-coding-agent";

for (const fixture of ["pnpm", "npm", "npm10"] as const) {
	const manager = fixture === "pnpm" ? "pnpm" : "npm";
	test(`Windows uses the ${fixture} shim's Pi for RPC, --version and provenance`, async () => {
		const cwd = mkdtempSync(join(tmpdir(), "piu Windows "));
		try {
			const bin = manager === "pnpm" ? join(cwd, "bin") : cwd;
			const global = manager === "pnpm" ? join(cwd, "global") : cwd;
			const project =
				manager === "pnpm" ? join(global, "v11", "group") : global;
			const pkg = join(project, "node_modules", packageName);
			const cli = join(pkg, "dist", "bundle", "cli.js");
			mkdirSync(dirname(cli), { recursive: true });
			mkdirSync(bin, { recursive: true });
			writeFileSync(
				join(pkg, "package.json"),
				JSON.stringify({
					name: packageName,
					bin: { pi: "dist/bundle/cli.js" },
				}),
			);
			if (manager === "pnpm") {
				writeFileSync(
					join(project, "package.json"),
					JSON.stringify({ dependencies: { [packageName]: "1.5.0" } }),
				);
				writeFileSync(join(project, "pnpm-lock.yaml"), "");
			}
			writeFileSync(
				cli,
				`
const readline = require("node:readline");
const args = process.argv.slice(2);
if (args.at(-1) === "--version") {
	console.log(JSON.stringify(args.slice(0, -1)) === ${JSON.stringify(JSON.stringify(argv))} ? "1.5.0" : "bad argv");
} else {
	readline.createInterface({input: process.stdin}).on("line", line => {
		const {id, type} = JSON.parse(line);
		console.log(JSON.stringify({type: "response", id, command: type, success: true, data: args}));
	});
}
`,
			);
			const shim = join(bin, "pi.cmd");
			writeFileSync(
				shim,
				readFileSync(
					join(import.meta.dir, `fixtures/windows-${fixture}-pi.cmd`),
					"utf8",
				).replaceAll("\n", "\r\n"),
			);
			writeFileSync(join(bin, "pi"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
			const node = Bun.which("node");
			if (!node) throw new Error("Node is required for the Pi shim fixture");
			const nodeDir = manager === "npm" ? bin : join(cwd, "runtime");
			mkdirSync(nodeDir, { recursive: true });
			const nodeExe = join(nodeDir, "node.exe");
			symlinkSync(node, nodeExe);
			const options = {
				cwd,
				env: { Path: `${bin};${nodeDir}`, PATHEXT: ".EXE;.CMD" },
				platform: "win32" as const,
			};
			const config = { command: "pi", args: argv };
			expect(
				backendSubcommand(
					{ command: "node", args: [cli, "--offline"] },
					options,
					["compile"],
				),
			).toEqual([nodeExe, cli, "compile"]);
			expect(backendSubcommand(config, options, ["compile"])).toEqual([
				nodeExe,
				cli,
				"compile",
			]);
			const resolved = resolveBackend(config, options);
			expect(installOrigin(resolved)).toMatchObject({
				manager,
				root: realpathSync(global),
				file: realpathSync(shim),
			});
			const id = `pi:${realpathSync(shim)}`;
			expect(await detectInstall(config, options)).toEqual({
				family: "pi",
				version: "1.5.0",
				id,
			});
			const notice = Promise.withResolvers<string>();
			const sources = releaseSources({
				[piLatestUrl]: json({ version: "1.6.0" }),
			});
			const stopCheck = startUpdateCheck(
				{
					...options,
					config,
					home: cwd,
					fetch: sources.fetch,
				},
				{
					notify: notice.resolve,
					showChangelog() {
						throw new Error("Unexpected changelog on first start");
					},
				},
			);
			try {
				expect(await notice.promise).toBe(
					"Pi update available: 1.5.0 → 1.6.0. Update the Backend with its package manager",
				);
				expect(
					JSON.parse(readFileSync(join(cwd, "backend-versions.json"), "utf8")),
				).toEqual({ [id]: "1.5.0" });
			} finally {
				stopCheck();
			}
			const userArgs = ["arg with spaces", 'with"quotes', "%TEMP% ^ &"];
			const backend = startBackend(
				fixture === "npm10"
					? { ...config, command: shim.replaceAll("/", "\\") }
					: config,
				userArgs,
				options,
			);
			try {
				expect(
					await backend.request({ type: "prompt", message: "Hello Pi" }),
				).toMatchObject({
					success: true,
					data: [...argv, "--mode", "rpc", ...userArgs],
				});
			} finally {
				await backend.stop();
			}
			writeFileSync(shim, `@exit /b 0\r\nnode "${cli}" %*\r\n`);
			expect(await detectInstall(config, options)).toBeUndefined();
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});
}
