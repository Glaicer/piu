import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

// shortcut: copy of Pi 1.8.0 `modes/rpc/jsonl.ts` (ADR-0001); import it instead once Pi exports it.
export function attachJsonlLineReader(
	stream: Readable,
	onLine: (line: string) => void,
): () => void {
	const decoder = new StringDecoder("utf8");
	let buffer = "";
	const emitLine = (line: string) => {
		onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
	};
	const onData = (chunk: Buffer | string) => {
		const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
		// why: scanning only the new text keeps fragmented records from taking quadratic time.
		let start = 0;
		for (
			let newlineIndex = text.indexOf("\n");
			newlineIndex !== -1;
			newlineIndex = text.indexOf("\n", start)
		) {
			const line = buffer + text.slice(start, newlineIndex);
			buffer = "";
			start = newlineIndex + 1;
			emitLine(line);
		}
		buffer += text.slice(start);
	};
	const onEnd = () => {
		const line = buffer + decoder.end();
		buffer = "";
		if (line.length > 0) emitLine(line);
	};
	stream.on("data", onData);
	stream.on("end", onEnd);
	return () => {
		stream.off("data", onData);
		stream.off("end", onEnd);
	};
}

export function serializeJsonLine(value: unknown): string {
	return `${JSON.stringify(value)}\n`;
}
