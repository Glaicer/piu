import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import guide from "../skills/piu-extensions/SKILL.md" with { type: "text" };
import { writeText } from "./atomic-write.ts";

export function bundledSkillArgs(
	home: string,
	args: readonly string[],
	notice?: (message: string) => void,
): string[] {
	if (args.includes("--no-skills") || args.includes("-ns")) return [];
	// why: Pi runs in another process and can't read Markdown embedded in piu's executable.
	const file = resolve(home, ".bundled", "piu-extensions", "SKILL.md");
	try {
		if (!existsSync(file) || readFileSync(file, "utf8") !== guide)
			writeText(file, guide);
		return ["--skill", file];
	} catch (error) {
		notice?.(
			`Could not load the bundled skill: ${String(error)}. Run 'piu docs extensions' to read it.`,
		);
		return [];
	}
}
