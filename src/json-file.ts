import { readFileSync } from "node:fs";
import { writeText } from "./atomic-write.ts";

type ReadJson = {
	value?: unknown;
	error?: string;
};

export function readJson(file: string): ReadJson {
	try {
		return { value: JSON.parse(readFileSync(file, "utf8")) };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		return { error: String(error) };
	}
}

export function writeJson(file: string, value: unknown, indent?: number) {
	const json = JSON.stringify(value, null, indent);
	writeText(file, indent ? `${json}\n` : json);
}
