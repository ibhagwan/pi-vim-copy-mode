# ⌨️ pi-vim-copy-mode

Browse, select, and copy from Pi's fullscreen transcript with Vim motions —
without leaving Pi, opening an external editor, or touching the prompt. Enter
copy mode with one configurable key (**default `alt+v`**), navigate the live
rendered transcript using the same Vim engine as
[`pi-vim-editor`](https://github.com/mavam/pi-vim-editor), select with
global Visual modes, and yank with `y`.

`pi-vim-editor` adds modal editing to the prompt; `pi-vim-copy-mode` adds a
read-only transcript copy mode next to it. The transcript is never modified:
edits are refused, selections use reverse video, the cursor is Pi's real
hardware cursor, and `COPY MODE · …` replaces the prompt editor's mode label
while active (position controlled by `vimCopyMode.indicator`, default
`bottom-right`).

## 🚀 Installation

Requires Pi with the interactive **fullscreen** TUI (the default; regular/
main-screen mode is not supported). Works alongside `pi-vim-editor`; there is
no runtime dependency on it.

Install from npm:

```bash
pi install npm:pi-vim-copy-mode
```

Or add it to your agent profile (`~/.pi/agent/settings.json`):

```json
{
  "packages": ["npm:pi-vim-copy-mode"]
}
```

For a local checkout, point `packages` at that directory instead, for example
`"~/dev/pi-vim-copy-mode"`.

Then run `/reload` in Pi, or start a new session. Only profiles that list the
package load the extension.

## ✨ Usage

Press `alt+v` (or your configured key) with the prompt focused to enter copy
mode. The cursor starts at the bottom visible transcript row, column 0. While
copy mode is active, the configured label position (`vimCopyMode.indicator`,
default `bottom-right`; see Configuration below) replaces the `pi-vim-editor`
label with `COPY MODE · <mode or pending keys>`; exiting copy mode restores
the original label. With `indicator: "none"`, no label is shown.

Visual selections use reverse video. The transcript cursor is Pi's real
hardware cursor positioned on the transcript cell (using the prompt editor's
cursor configuration); a software underline fallback is used only when
`showHardwareCursor` is disabled.

**Compatibility safety checks**

Copy mode depends on Pi internals that are not a stable public API today
(`TuiAltScreen.currentLayout`, `applySelection`, cursor markers,
`Editor.renderTopBorder`/`Editor.renderBottomBorder`, and related hooks). At
session start the extension checks:

- Pi version: supported range `>=1.8.0 <2.0.0`.
- Required endpoints: `TuiAltScreen` / `TuiAltScreen.getFocusedComponent` /
  `TuiAltScreen.hasOverlay` / `TuiAltScreen.prototype.applySelection`,
  transcript layout (`currentLayout` → primary scroll view →
  `scrollContentLines`), and `ExtensionUIContext.onTerminalInput`/`setWidget`.
- Optional endpoints: hardware cursor (`getShowHardwareCursor`,
  `extractCursorPosition`), `requestImmediateRender`, and editor border APIs.

If a required endpoint is missing or changed, a warning naming the Pi version
and changed endpoint(s) is shown and copy mode is disabled. If only optional
endpoints changed, a warning is shown and the affected feature degrades (for
example software cursor instead of hardware cursor) while copy mode remains
usable. The same check runs again if a transcript-layout change is only
discovered when entering copy mode.

**How it works / limitations**

- Pi has no public keyboard-cursor API for the transcript. The extension reads
  the fullscreen `TuiAltScreen`'s primary `ScrollView` (`currentLayout`) and
  decorates its rendered rows by wrapping `applySelection`. All private access
  is validated in `src/transcript.ts` and fails closed: if Pi changes its
  internals, copy mode reports that it can't read the transcript instead of
  throwing or touching the prompt.
- Regular (main-screen) mode is unsupported and warns.
- The transcript is re-read on every key; streaming/fold changes clamp the
  cursor and keep it visible.
- Selection decoration maps UTF-16 engine positions to terminal display
  columns, handling wide characters, emoji grapheme clusters, and ANSI resets.
- Copy mode only runs while the prompt editor is focused; an overlay/dialog
  receives input normally and copy mode resumes when focus returns.
- The border label position is configurable with `vimCopyMode.indicator`
  (default `bottom-right`; set it to `bottom-left` to match
  `vimEditor.indicator`).

## ⌨️ Key bindings

All keys **inside** copy mode are the normal `pi-vim-editor` Vim keys and are
not remapped through `keybindings.json`; the entry key is configured under
**Entry keybinding** in Configuration below.

**Modes and Esc**

| Key | Action |
| --- | --- |
| `v` | Visual character |
| `V` | Visual line |
| `Ctrl-V` | Visual block |
| `gv` | Reselect the last Visual area |
| `Esc` / `Ctrl-[` | Cancel query/pending/Visual; from NORMAL, exits copy mode |
| `q` | Exit copy mode when no command is pending |
| `Ctrl-C` | Exit copy mode |

**Motions and text objects**

The full `pi-vim-editor` engine is used: `h j k l`, counts, `w b e W B E`,
`ge gE`, `0 ^ $`, `gg G {n}G`, `H M L`, `f F t T ; ,`, `%`, `( )`, `{ }`,
`/ ? n N * #`, and objects like `iw aw is as ip ap i( a( i" a"`, plus
backtick-quoted objects `` i` a` `` (and operators `y` with
motions/objects/counts).

Because the buffer is the rendered transcript, one engine line is one
visible screen row (soft wraps are row boundaries). Screen-row `gj/gk` are
therefore equivalent to `j/k`.

**Copying**

| Key | Action |
| --- | --- |
| `y` | Yank the operator/Visual selection and copy to the system clipboard |
| `yy` / `Y` | Yank the current line(s), linewise |
| `yw`, `yiw`, `yip`, `y)`, `y2w`, ... | Yank with motions, objects, and counts |
| `v...y`, `V...y`, `Ctrl-V...y` | Character, line, and block selections |

Copy mode stays active after yanking: Visual ends and returns to NORMAL.
Yanks use Pi's `copyToClipboard` path (with `pi-vim-editor`'s fallbacks). Text
copied from styled rows has ANSI sequences stripped and trailing spaces/tabs
trimmed; linewise yanks include a trailing newline through the clipboard.

**Scrolling**

| Key | Action |
| --- | --- |
| `Ctrl-D` / `Ctrl-U` | Move cursor down/up half a page |
| `Ctrl-F` / `Ctrl-B` | Move cursor down/up a page |
| `H` / `M` / `L` | Move to the top/middle/bottom visible row |

The transcript scrolls to keep the cursor visible. While copy mode is active
it sets `capturesViewportInput` on the prompt editor so Pi's viewport keys
defer to copy mode.

**Folds**

`zo`, `zc`, `za`, `zR`, and `zM` fold tool output and (for `all`) thinking
blocks through Pi's existing `getToolsExpanded`/`setToolsExpanded` and
`app.thinking.toggle` hooks when available. Unsupported folds warn once.

**Read-only rules**

Edit commands (`d`, `c`, `x`, `s`, `r`, `i`, `a`, `o`, `R`, `>`, `<`, `p`,
`u`, `Ctrl-R`, `.`, `gq`, `gw`, ...) and quit commands (`ZZ`, `ZQ`) are
refused with `Copy mode is read-only; use y to yank.` The cursor, mode, and
Visual selection are kept. Ex commands (`:`) are refused with a notice.

Pasted input is swallowed; key releases are ignored; unknown special keys are
consumed.

## 🆚 Comparison

How `pi-vim-copy-mode` compares with the existing
[`pi-copy-mode`](https://www.npmjs.com/package/pi-copy-mode) extension for Pi,
based on its documented features as of 2027-01-01. `pi-copy-mode` combines
transcript selection with annotations and reactions; `pi-vim-copy-mode` focuses
on a read-only Vim engine for the transcript.

| | **pi‑vim‑copy‑mode** | [pi‑copy‑mode](https://www.npmjs.com/package/pi-copy-mode) |
| --- | --- | --- |
| Focus | Read-only Vim transcript copy mode | Selection, copying, annotations, reactions |
| Entry | `copy-mode.enter`, default `alt+v`, standalone | Configurable action, no default key; global shortcut requires `@luan.sh/pi-xsettings`, mouse selection otherwise |
| Motions | Built-in Vim keys from the `pi-vim-editor` engine | Configurable action IDs with no default keys |
| Visual modes | `v` `V` `Ctrl-V`, `gv` | Character, line, and column selections |
| Operators and text objects | `y` operator with motions, text objects, and counts | Copy selection or character; text objects not documented |
| Counts | ✅ | ✅ capped at 9999 |
| Character find (`f` `F` `t` `T` `;` `,`) | ✅ | ✅ configurable actions |
| Literal search (`/` `?` `n` `N` `*` `#`) | ✅ | ❌ |
| Folds | `zo` `zc` `za` `zR` `zM` through Pi's tool/thinking hooks | Configurable fold actions through the shared folding registry |
| Annotations and reactions | ❌ | ✅ |
| Clipboard | Pi clipboard with OSC 52 fallback | Pi clipboard with OSC 52 fallback |
| Extra extensions | None (`pi-vim-editor` engine vendored) | `@luan.sh/pi-libtui` bundled; `@luan.sh/pi-xsettings` needed for global entry |
| Cursor and selection paint | Native Pi hardware cursor; reverse-video selection | Painted screen decoration for cursor and selection |
| Settings and remapping | Entry key and `vimCopyMode.indicator`; copy-mode keys fixed Vim | Per-action keybindings and `reactions`/`copyOnSelect` settings |

## ⚙️ Configuration

**Entry keybinding**

Copy mode registers exactly one keybinding action, read from
`<agent-dir>/keybindings.json` (normally `~/.pi/agent/keybindings.json`):

```json
{
  "copy-mode.enter": "alt+v"
}
```

- Absent entry: defaults to `alt+v`.
- String or array of strings is accepted; the first matching key enters.
- An explicit empty array (`"copy-mode.enter": []`) disables entry.
- Invalid JSON or an invalid value warns once and falls back to `alt+v`.
- The file is read on `session_start`; run `/reload` after editing it.

All keys **inside** copy mode are fixed `pi-vim-editor` Vim keys and are not
remapped through `keybindings.json`.

**Indicator position**

`vimCopyMode.indicator` in Pi's `settings.json` controls where the
`COPY MODE · …` label appears. It accepts the same values and has the same
default as `pi-vim-editor`'s `vimEditor.indicator`:

| Value | Position |
| --- | --- |
| `bottom-right` | Bottom-right corner (default) |
| `bottom-left` | Bottom-left corner |
| `top-right` | Top-right corner |
| `top-left` | Top-left corner |
| `none` | Hide the copy-mode label |

Invalid values fall back to `bottom-right`. The setting is read at session
start; run `/reload` after editing it. To keep both labels in the same corner,
set both sections to the same value:

```json
{
  "vimEditor": { "indicator": "top-right" },
  "vimCopyMode": { "indicator": "top-right" }
}
```

The top border preserves Pi's embedded working indicator; the label is inserted
the same way as `pi-vim-editor` (after the first dash on the left, before the
last dash on the right).

## 🙏 Credits

This project borrows the pure Vim engine, clipboard helpers, and engine tests
from [`pi-vim-editor`](https://github.com/mavam/pi-vim-editor) v0.12.1 by
Matthias Vallentin. Thanks to Matthias for building that engine in TypeScript
from Vim's documented behavior and black-box comparisons with Vim.

Vendored or adapted files:

- `src/engine.ts`, `sentence.ts`, `paragraph.ts`, `reflow.ts`, `screen.ts`,
  `text.ts`, `clipboard.ts`
- `tests/engine.test.ts`, `tests/search.test.ts`, `tests/clipboard.test.ts`

`pi-vim-copy-mode` uses the same MIT license as `pi-vim-editor`; see
[`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

For development, run `bun install`, `bun test`, `bun run typecheck`, and
`bun run format:check` when `@biomejs/biome` is available. The test suite covers
the vendored engine, keybinding config, transcript surface validation,
ANSI/wide-cell decoration, the modal controller, and Pi extension
wiring/cleanup.
