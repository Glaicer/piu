# Pi OpenTUI

A modular terminal interface for [Pi](https://github.com/earendil-works/pi), the coding agent. You can swap out, rearrange or add to any part of the screen.

> **Early development.** Things are rough, change often and will break. Look around, but don't rely on it yet.

## Why

Pi's own terminal interface is a single column of text that you drive with the keyboard. You can't click anything, and you can't rearrange the screen or replace a part you don't like.

Pi OpenTUI is a different frontend for the same agent. It runs next to the regular `pi`, not instead of it, so you can go back whenever you want. Your sessions, models, settings and Pi extensions all work as before.

## The idea

The screen is built from small, independent pieces called modules. The chat is a module, and so are the prompt input and the little label that shows the current model. Nothing is hard-wired, and the built-in pieces are made the way yours would be.

If you don't like the chat, write another one and put it in its place. The same goes for the input, the status line or any other piece. You can also add your own: a module can show a to-do list, a cost counter, a view of running subagents or a clock.

You decide where each module goes, how big it is and what happens on a narrow terminal. Rows and columns nest as deep as you like, and each area scrolls on its own.

The interface is clickable and animated, and it stays responsive while the agent is busy.

Modules travel in packages called extensions. A package can carry a Pi extension too, so a module and the agent-side tool it talks to ship together. Even the built-in features are extensions, so you can do anything the project does.

## Who it's for

People who use Pi every day and want their terminal to work the way they do, and tinkerers who would rather build their own piece than wait for someone else's. If you've ever looked at an agent's interface and thought, "I'd put that over there," that includes you.

## Customize piu

Run `piu docs extensions` for the installed guide to Layout, Placement, personal extensions and color themes. Inside piu, ask the agent to make a change in plain language, or invoke `/skill:piu-extensions` to load the guide explicitly.

## Keyboard

The prompt supports Pi's editing and navigation shortcuts. `Tab` accepts a completion (`/` commands, `@` files, or `./` paths); otherwise it moves between Panels. `Shift+Tab` keeps backward Panel navigation, so piu uses `Alt+Shift+T` to cycle reasoning instead. `Ctrl+P` and `Ctrl+Shift+P` cycle models; Pi's RPC exposes scoped cycling only in the forward direction.

Use `Ctrl+G` to edit the draft in `$VISUAL` or `$EDITOR` (`notepad.exe` on Windows, `nano` elsewhere). Use `Ctrl+Z` to suspend in a terminal that supports Unix job control (not on Windows). A prompt starting with `!` runs a shell command through Pi; `!!` shows the result without adding it to model context. Configurable shortcuts are listed in `/settings` → Hotkeys.

## Color themes

Save a JSON file such as `~/.piu/themes/ocean.json`:

```json
{
	"text": "#e6f1ff",
	"surface": "#14202e",
	"background": "#14202e",
	"accent": "#82cfff"
}
```

Open `/settings` → Global, select **Theme**, and press `Enter`, `←` or `→` to cycle between `default` and your theme names (without `.json`). Reopen Settings after adding files. Switching themes takes effect immediately and saves the selection in `config.json`. If you set `PIU_HOME`, use its `themes/` folder instead.

**Color scheme** (`colorScheme` in Config) separately chooses the base palette: `auto` follows the terminal, while `light` and `dark` are fixed. Your theme overrides any colors you list; omitted colors come from that base. See [`src/theme.ts`](src/theme.ts) for the supported keys. Values must be six-digit hex colors. Invalid files are skipped in Settings. If a selected file becomes invalid or goes missing, fix it or set `"theme": "default"` in `config.json` before restarting.

Older inline `theme` objects still load. When you change either appearance setting in the UI, the old mode moves to `colorScheme` and any inline colors move to `themeOverrides`, which applies only to the default theme.

## Status

The RPC suite runs against Pi 1.8.0. piu also attempts to start older and newer Backends without a compatibility warning or version gate; those versions are not guaranteed to work. This is separate from the existing Backend update notice.

The core works: a customizable layout, a chat, an input, model and reasoning pickers, and live cards for running subagents. The way you write modules will probably change before it settles.

If you like where this is going, watch the repository.
