---

name: piu-extensions
description: Customize the piu interface. Use when asked to add an Extension or put something in a Panel (such as a clock in the sidebar), rearrange the Layout, or create or change a color theme.
---

# Customize piu

Use the installed interface and personal files; no piu checkout is needed. The personal directory is `PIU_HOME` when set and nonempty, otherwise `~/.piu`. Paths below use the default. Read the existing `config.json` before changing it, and keep unrelated settings intact. If the sandbox blocks writes there, ask for access to the specific files.

## Layout and Placement

**Layout** (`config.json` → `layout`) is the tree of screen areas, called **Slots**. A **Container** arranges child Slots; a **Panel** displays Modules. **Placement** (`placement`) maps each Panel ID to its ordered list of Modules. A **Module** is one piece of interface. An **Extension** supplies one or more Modules; the address of a Module is `<extension folder>.<module id>`, such as `clock.now`.

- Every Slot has `kind` (`container` or `panel`), `id`, `direction` (`row` or `column`), and `size`. Containers have `children`; Panels have unique IDs. The parent's direction determines whether a child's size is a width or height; a Panel's own direction orders its Modules.
- `size` is a positive whole number of cells, a percentage string such as `"33%"`, `"rest"` for remaining space, or `"content"` to fit the content. `minSize` sets a minimum in cells; `hideBelow` hides a Slot below that many terminal columns. `title` changes the Panel label (`""` hides it); `bar: true` makes a Panel a frameless strip.
- Leave `layout` alone to add or move a Module between existing Panels. A custom `layout` replaces the entire tree. `placement` merges by Panel ID, but each array replaces that Panel's list. Append to the existing list to keep its Modules; remove a moved Module from its old list to avoid displaying it twice. Use only Panel IDs from the resulting Layout.
- The default `side` Panel is empty and hidden below 120 columns. Empty Panels stay hidden. If a custom Layout has no `side`, identify the intended Panel before editing it.

Default Placement (used for these Panel IDs unless a personal array replaces it):

| Panel    | Modules, in order                                                     |
| -------- | --------------------------------------------------------------------- |
| `agent`  | `chat.messages`                                                       |
| `pinned` | `background.processes`                                                |
| `input`  | `ask-user-question.card`, `btw.side`, `context.host`, `input.prompt`  |
| `status` | `status.line`, `modes.bridge`                                         |
| `side`   | none                                                                  |
| `bottom` | `model.current`, `input.dir`, `status.working`, `context-meter.gauge` |

To add a Panel, put a `panel` Slot in a Container's `children` and assign Module addresses under `placement`, not `children`. When replacing the Layout, keep `chat.messages` and `input.prompt` placed so the user can still read and send messages.

## Create an Extension

1. Make `~/.piu/extensions/<name>/index.tsx`. Choose a dot-free folder name distinct from the Builtin extensions. Default-export `{ modules: [...] }`; each entry has an `id` and a `render(context)` that returns OpenTUI Solid JSX. Here is `~/.piu/extensions/clock/index.tsx`:

   ```tsx
   import { createSignal } from "solid-js";

   export default {
     modules: [
       {
         id: "now",
         render({ theme, onCleanup }) {
           const [now, setNow] = createSignal(new Date());
           const timer = setInterval(() => setNow(new Date()), 1_000);
           onCleanup(() => clearInterval(timer));
           return <text fg={theme.text}>{now().toLocaleString()}</text>;
         },
       },
     ],
   };
   ```

2. Add `clock.now` to the target Panel's array under `placement`. For an empty default sidebar, merge this into `config.json`:

   ```json
   {
     "placement": {
       "side": ["clock.now"]
     }
   }
   ```

   Put per-Module options under `modules["clock.now"]` and read them from `context.settings`. Set options only for placed Modules. A discovered Extension is listed in `/settings` → Extensions → **External extensions**, but its code loads only if a Module is placed and the Extension is not disabled (`extensions.<name>.enabled: false`).

3. Ask the user to run `/restart` when the agent is idle, or restart only if requested. Check that the Module appears in the target Panel and behaves as requested. For the clock, use a terminal wide enough to show `side` and check that the time updates. If you cannot see the restarted interface, say what the user must check.

The runtime supplies `solid-js`, `solid-js/store`, and `@opentui/*`; put any other dependencies in the Extension's own folder. Use the Module context rather than importing piu internals, which are not available in a compiled install. Read theme colors in JSX so they react to changes; register timers and subscriptions with `context.onCleanup`.

An Extension can also declare `commands: [{ name, description, takesArguments, run(context, args) }]`, `keybindingActions: [{ name, description, defaultBindings, run(context) }]`, or `settingsTabs: [{ title, render(context) }]`. These are available only while the Extension is loaded. A sibling `pi-extension.ts` is optional and runs inside the Pi Backend, not the interface. A display-only Module such as the clock needs no Pi extension.

## Create a theme

1. Save a flat JSON object as `~/.piu/themes/<name>.json`. The theme picker scans `~/.piu/themes/*.json`; `default` is reserved. Use six-digit `#RRGGBB` strings and known color keys. For example, `ocean.json` could contain:

   ```json
   {
     "text": "#EAF2FF",
     "surface": "#14202E",
     "background": "#101923",
     "accent": "#8DC9FF"
   }
   ```

2. To use it, reopen `/settings` → Global and select `ocean` under **Theme**, or set `"theme": "ocean"` in `config.json` and restart. Use the filename without `.json`. Selecting a theme in Settings applies it immediately and saves the name. Leave the active theme alone if the user only asked to create a file.
3. Check that the theme appears in Settings and, if selected, that the text and selection remain readable. An invalid file is skipped by the picker and causes a startup error if named in the Config.

Omitted colors come from the base palette: `colorScheme` is `"auto"` (follows the terminal), `"light"`, or `"dark"`. A named theme does not change that setting. `themeOverrides` applies to the `default` theme, not to a named file.

Theme keys: `text`, `muted`, `accent`, `success`, `warning`, `error`, `surface`, `raised`, `background`, `selection`, `secondary`, `border`, `signal`, `faint`, `code`, `codeBlock`, `tertiary`, `bar`, `barText`, `barMuted`, `chip`, `jump`, `agentMode`.
