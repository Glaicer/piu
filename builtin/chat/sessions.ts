import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export type SessionSummary = {
	readonly file: string;
	readonly title: string;
	readonly modified: Date;
};

type Block = { type?: string; text?: string };
type Line = {
	type?: string;
	name?: string;
	message?: { role?: string; content?: string | Block[] };
};

export function contentText(content: string | Block[] | undefined): string {
	if (typeof content === "string") return content;
	return (content ?? [])
		.map((block) => (block.type === "text" ? (block.text ?? "") : ""))
		.join("");
}

export function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

export function expandedSkill(text: string) {
	return text.match(
		/^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/,
	);
}

function summarize(file: string, modified: Date, text: string) {
	let name: string | undefined;
	let firstPrompt: string | undefined;
	for (const raw of text.split("\n")) {
		let line: Line;
		try {
			line = JSON.parse(raw);
		} catch {
			continue;
		}
		if (line.type === "session_info") name = line.name || name;
		if (line.type !== "message") continue;
		if (line.message?.role === "user" && firstPrompt === undefined) {
			const prompt = contentText(line.message.content);
			const skill = expandedSkill(prompt);
			firstPrompt = oneLine(skill ? skill[2] || skill[1] || "" : prompt);
		}
	}
	const title = name ?? firstPrompt;
	return title === undefined
		? undefined
		: { file, title: oneLine(title) || "Untitled session", modified };
}

export async function listSessions(
	currentFile: string | null,
): Promise<SessionSummary[]> {
	if (currentFile === null) return [];
	const dir = join(currentFile, "..");
	const names = await readdir(dir).catch(() => []);
	const summaries = await Promise.all(
		names
			.filter((name) => name.endsWith(".jsonl"))
			.map(async (name) => {
				const file = join(dir, name);
				try {
					const [text, info] = await Promise.all([
						readFile(file, "utf8"),
						stat(file),
					]);
					return summarize(file, info.mtime, text);
				} catch {
					return undefined;
				}
			}),
	);
	return summaries
		.filter((summary) => summary !== undefined)
		.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

function typedPrompt(text: string): string {
	const skill = expandedSkill(text);
	if (!skill) return text;
	const command = `/skill:${skill[1]}`;
	const request = skill[2] ?? "";
	// why: a skill named mid-prompt is sent with the whole original prompt as its arguments.
	return request.includes(command) ? request : `${command} ${request}`.trim();
}

function userPrompts(text: string): string[] {
	const prompts: string[] = [];
	for (const raw of text.split("\n")) {
		if (!raw.includes('"role":"user"')) continue;
		let line: Line;
		try {
			line = JSON.parse(raw);
		} catch {
			continue;
		}
		if (line.type !== "message" || line.message?.role !== "user") continue;
		const prompt = typedPrompt(contentText(line.message.content));
		if (prompt.trim()) prompts.push(prompt);
	}
	return prompts;
}

/** Prompts sent in the sessions next to `currentFile`, oldest first, ending with that session's own. */
export async function recentPrompts(
	currentFile: string,
	limit: number,
): Promise<string[]> {
	const dir = dirname(currentFile);
	const current = basename(currentFile);
	const names = await readdir(dir).catch(() => []);
	const newestFirst = names
		.filter((name) => name.endsWith(".jsonl") && name !== current)
		.sort()
		.reverse();
	// why: a forked session repeats its parent's prompts, so only the latest use of each is kept.
	const prompts = new Set<string>();
	for (const name of [current, ...newestFirst]) {
		const text = await readFile(join(dir, name), "utf8").catch(() => "");
		for (const prompt of userPrompts(text).reverse()) {
			prompts.add(prompt);
			if (prompts.size === limit) return [...prompts].reverse();
		}
	}
	return [...prompts].reverse();
}
