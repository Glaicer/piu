import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function writeText(file: string, text: string) {
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${crypto.randomUUID()}.tmp`;
	try {
		writeFileSync(temp, text);
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}
