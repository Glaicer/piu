import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { panelText, startPiu, working } from "./harness.ts";

function cli(...args: string[]) {
	const home = mkdtempSync(join(tmpdir(), "piu-docs-"));
	try {
		writeFileSync(join(home, "config.json"), "invalid JSON");
		const result = Bun.spawnSync(
			[process.execPath, join(import.meta.dir, "../bin/piu.ts"), ...args],
			{ cwd: home, env: { ...process.env, PIU_HOME: home }, timeout: 5000 },
		);
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
		return result.stdout.toString();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

test("piu --help points to the installed guide without loading the Config", () => {
	const help = cli("--help");
	expect(help).toContain("Usage: piu");
	expect(help).toContain("piu docs extensions");
});

test("piu docs extensions prints the Markdown guide without loading the Config", () => {
	const guide = cli("docs", "extensions");
	for (const heading of [
		"## Layout and Placement",
		"## Create an Extension",
		"## Create a theme",
	]) {
		expect(guide).toContain(heading);
	}
	expect(guide).toContain("~/.piu/themes/*.json");
});

async function advertisedSkills(...args: string[]) {
	await using piu = await startPiu({
		discoverSkills: true,
		args: ["--model", "faux/faux-1", ...args],
		script: { replies: ["Available guides: {skillLocations}"] },
	});
	await piu.mockInput.typeText("Add a clock to my sidebar");
	piu.mockInput.pressEnter();
	const frame = await piu.waitForFrame(
		(f) => !working(f) && panelText(f, 10, 0).includes("Available guides:"),
	);
	const path = /Available guides:(.*)/
		.exec(panelText(frame, 10, 0))?.[1]
		?.trim();
	if (!path) return undefined;
	return { path, guide: readFileSync(path, "utf8") };
}

test("a model in piu receives a readable pointer to the same guide shown by the CLI", async () => {
	const skill = await advertisedSkills();
	if (!skill) throw new Error("The model received no skill location");
	expect(isAbsolute(skill.path)).toBe(true);
	expect(skill.guide).toBe(cli("docs", "extensions"));
});

test("--no-skills keeps the bundled guide out of the model context", async () => {
	expect(await advertisedSkills("--no-skills")).toBeUndefined();
});
