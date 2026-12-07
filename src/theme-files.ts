import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "./json-file.ts";
import { StartupError } from "./startup-error.ts";
import { isThemeToken, type ThemeOverrides, themeTokens } from "./theme.ts";

export const defaultThemeName = "default";

export type NamedTheme = { name: string; colors: ThemeOverrides };

export function isThemeName(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value === value.trim() &&
		value !== "." &&
		value !== ".." &&
		!/[\\/:\p{Cc}]/u.test(value)
	);
}

export function parseThemeColors(value: unknown, path: string): ThemeOverrides {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new StartupError(`Invalid theme colors: ${path}: expected an object`);

	return Object.fromEntries(
		Object.entries(value).map(([name, color]) => {
			const field = `${path}.${name}`;
			if (!isThemeToken(name))
				throw new StartupError(
					`Invalid theme colors: ${field}: expected one of ${themeTokens.join(", ")}`,
				);
			if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color))
				throw new StartupError(
					`Invalid theme colors: ${field}: expected a color like "#7aa2f7", got ${JSON.stringify(color)}`,
				);
			return [name, color];
		}),
	);
}

export function readTheme(directory: string, name: string): ThemeOverrides {
	const file = join(directory, `${name}.json`);
	let info: ReturnType<typeof statSync>;
	try {
		info = statSync(file, { throwIfNoEntry: false });
	} catch (error) {
		throw new StartupError(`Could not read theme ${file}: ${String(error)}`);
	}
	if (!info) throw new StartupError(`Theme ${file}: file not found`);
	if (!info.isFile()) throw new StartupError(`Not a theme file: ${file}`);
	const { value, error } = readJson(file);
	if (error || value === undefined)
		throw new StartupError(
			`Could not read theme ${file}: ${error ?? "file not found"}`,
		);
	return parseThemeColors(value, file);
}

export function readThemes(directory: string): readonly NamedTheme[] {
	const themes: NamedTheme[] = [];
	if (!existsSync(directory)) return themes;
	for (const file of readdirSync(directory).sort()) {
		if (!file.endsWith(".json")) continue;
		const name = file.slice(0, -".json".length);
		if (!isThemeName(name) || name === defaultThemeName) continue;
		try {
			themes.push({ name, colors: readTheme(directory, name) });
		} catch (error) {
			if (!(error instanceof StartupError)) throw error;
		}
	}
	return themes;
}
