/**
 * Modal copy-mode controller over the pure Vim engine.
 * No Pi UI imports; the host provides transcript reads, clipboard, and status.
 */

import {
  decodePrintableKey,
  isKeyRelease,
  matchesKey,
  visibleWidth,
} from "@earendil-works/pi-tui";
import {
  type Buffer,
  CTRL_B,
  CTRL_D,
  CTRL_F,
  CTRL_U,
  CTRL_V,
  clamp,
  type Effect,
  esc,
  isVisual,
  label,
  type Pos,
  press,
  type Register,
  type State,
  searchInput,
} from "./engine.js";
import type { TranscriptView } from "./transcript.js";

export type CopyModeReading =
  | { view: TranscriptView; error?: undefined }
  | { error: string; view?: undefined };

export type CopyModeHost = {
  /** Fresh plain transcript lines and viewport; called on entry and every key. */
  read(): CopyModeReading;
  /** Copy a yank to the system clipboard. */
  copy(register: Register): void;
  notify(text: string, type?: "info" | "warning" | "error"): void;
  /** Footer/status text; undefined clears it. */
  setStatus(text: string | undefined): void;
  requestRender(): void;
  /** Called when copy mode turns on/off (set input capture, install decoration). */
  onActive(active: boolean): void;
  /** Optional fold bridge; when omitted, folds warn once. */
  fold?(action: "open" | "close" | "toggle", all: boolean): void;
};

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const EMPTY_PASTES: ReadonlySet<number> = new Set();
const READ_ONLY_MESSAGE = "Copy mode is read-only; use y to yank.";

function printable(data: string): string | undefined {
  const key = decodePrintableKey(data);
  if (key !== undefined) return key;
  for (const char of data) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return undefined;
  }
  return data;
}

function isEscape(data: string): boolean {
  return matchesKey(data, "escape") || matchesKey(data, "ctrl+[");
}

const ARROW_MOTIONS = [
  ["left", "h"],
  ["down", "j"],
  ["up", "k"],
  ["right", "l"],
] as const;

function arrowMotion(data: string): string | undefined {
  for (const [key, motion] of ARROW_MOTIONS) {
    if (matchesKey(data, key)) return motion;
  }
  return undefined;
}

function isDestructive(effect: Effect): boolean {
  switch (effect.kind) {
    case "replace":
    case "clipboard":
    case "undo":
    case "redo":
    case "repeat":
    case "quit":
    case "refuse":
      return true;
    case "mode":
      return effect.mode === "insert" || effect.mode === "replace";
    default:
      return false;
  }
}

export class CopyMode {
  private activeState = false;
  private state: State = { mode: "normal", keys: [] };
  private cursor: Pos = { line: 0, col: 0 };
  private register: Register | undefined;
  private pasting = false;
  private foldWarned = false;
  private lastStatus: string | undefined;

  constructor(private readonly host: CopyModeHost) {}

  get active(): boolean {
    return this.activeState;
  }

  status(): string | undefined {
    return this.activeState ? `COPY MODE · ${label(this.state)}` : undefined;
  }

  decoration(): { state: State; cursor: Pos } | undefined {
    return this.activeState
      ? { state: this.state, cursor: { ...this.cursor } }
      : undefined;
  }

  enter(): boolean {
    if (this.activeState) return true;
    const reading = this.host.read();
    if (reading.error !== undefined || !reading.view) {
      this.host.notify(
        reading.error ?? "The transcript is unavailable.",
        "warning",
      );
      return false;
    }
    const view = reading.view;
    if (view.lines.length === 0) {
      this.host.notify("The transcript is empty.", "warning");
      return false;
    }
    this.activeState = true;
    this.state = { mode: "normal", keys: [] };
    this.pasting = false;
    const top = Math.max(0, Math.floor(view.scrollTop));
    const height = Math.max(1, Math.floor(view.viewportHeight));
    const row = Math.max(0, Math.min(view.lines.length - 1, top + height - 1));
    const wanted = { line: row, col: 0 };
    this.cursor = clamp(
      { lines: view.lines, cursor: wanted, pastes: EMPTY_PASTES },
      wanted,
    );
    this.host.onActive(true);
    this.updateStatus();
    this.host.requestRender();
    return true;
  }

  exit(): void {
    if (!this.activeState) return;
    this.activeState = false;
    this.state = { mode: "normal", keys: [] };
    this.pasting = false;
    if (this.lastStatus !== undefined) {
      this.lastStatus = undefined;
      this.host.setStatus(undefined);
    }
    this.host.onActive(false);
    this.host.requestRender();
  }

  /** Handle raw terminal input while active; returns whether it was consumed. */
  handleInput(data: string): boolean {
    if (!this.activeState) return false;
    if (isKeyRelease(data)) return true;
    if (this.pasting || data.includes(PASTE_START)) {
      if (data.includes(PASTE_START)) this.pasting = true;
      if (this.pasting && data.includes(PASTE_END)) this.pasting = false;
      return true;
    }
    const view = this.readView();
    if (!view) return true;
    this.clampCursor(view);
    const buf = this.buffer(view);

    if (this.state.query) {
      this.handleQuery(view, buf, data);
      return true;
    }
    if (isEscape(data)) {
      this.handleEscape(view, buf);
      return true;
    }
    if (matchesKey(data, "ctrl+c")) {
      this.exit();
      return true;
    }

    const arrow = arrowMotion(data);
    if (arrow !== undefined) {
      this.perform(view, arrow);
      return true;
    }

    const text = printable(data);
    if (text !== undefined && this.state.keys.length === 0 && text === ":") {
      this.host.notify("Ex commands aren't supported in copy mode.", "info");
      this.finish(view);
      return true;
    }

    const key = this.controlKey(data);
    if (key !== undefined) {
      this.perform(view, key);
      return true;
    }
    if (text === undefined) {
      this.finish(view);
      return true;
    }
    for (const segment of graphemes.segment(text)) {
      const char = segment.segment;
      if (this.state.keys.length === 0 && char === "q") {
        this.exit();
        return true;
      }
      this.perform(view, char);
    }
    return true;
  }

  private readView(): TranscriptView | undefined {
    const reading = this.host.read();
    if (reading.error !== undefined || !reading.view) {
      this.host.notify(
        reading.error ?? "The transcript is unavailable.",
        "warning",
      );
      this.exit();
      return undefined;
    }
    if (reading.view.lines.length === 0) {
      this.host.notify("The transcript is empty.", "warning");
      this.exit();
      return undefined;
    }
    return reading.view;
  }

  private clampCursor(view: TranscriptView): void {
    const line = Math.max(0, Math.min(view.lines.length - 1, this.cursor.line));
    const wanted = { line, col: Math.max(0, this.cursor.col) };
    this.cursor = clamp(
      { lines: view.lines, cursor: wanted, pastes: EMPTY_PASTES },
      wanted,
    );
  }

  private buffer(view: TranscriptView): Buffer {
    return {
      lines: view.lines,
      cursor: this.cursor,
      pastes: EMPTY_PASTES,
      measure: visibleWidth,
      view: () => ({
        top: Math.max(0, Math.floor(view.scrollTop)),
        height: Math.max(1, Math.floor(view.viewportHeight)),
      }),
    };
  }

  private controlKey(data: string): string | undefined {
    if (matchesKey(data, "ctrl+d")) return CTRL_D;
    if (matchesKey(data, "ctrl+u")) return CTRL_U;
    if (matchesKey(data, "ctrl+f")) return CTRL_F;
    if (matchesKey(data, "ctrl+b")) return CTRL_B;
    if (matchesKey(data, "ctrl+v")) return CTRL_V;
    return undefined;
  }

  private handleQuery(view: TranscriptView, buf: Buffer, data: string): void {
    let result: ReturnType<typeof searchInput>;
    if (isEscape(data)) {
      result = searchInput(this.state, "cancel", buf);
    } else if (matchesKey(data, "enter")) {
      result = searchInput(this.state, "confirm", buf);
    } else if (matchesKey(data, "backspace")) {
      result = searchInput(this.state, "backspace", buf);
    } else {
      const text = printable(data);
      if (text === undefined) {
        this.finish(view);
        return;
      }
      let state = this.state;
      const effects: Effect[] = [];
      for (const segment of graphemes.segment(text)) {
        const next = searchInput(state, { text: segment.segment }, buf);
        state = next.state;
        effects.push(...next.effects);
      }
      result = { state, effects };
    }
    this.state = result.state;
    this.applyEffects(view, result.effects);
    this.finish(view);
  }

  private handleEscape(view: TranscriptView, buf: Buffer): void {
    if (this.state.keys.length > 0) {
      this.state = { ...this.state, keys: [] };
      this.finish(view);
      return;
    }
    if (isVisual(this.state.mode)) {
      const result = esc(this.state, buf);
      this.state = result.state;
      this.applyEffects(view, result.effects);
      this.finish(view);
      return;
    }
    this.exit();
  }

  private perform(view: TranscriptView, key: string): void {
    const buf = this.buffer(view);
    const before = this.state;
    const result = press(this.state, key, buf, this.register);
    if (result.effects.some(isDestructive)) {
      this.state = { ...before, keys: [] };
      this.host.notify(READ_ONLY_MESSAGE, "info");
      this.finish(view);
      return;
    }
    this.state = result.state;
    this.applyEffects(view, result.effects);
    this.finish(view);
  }

  private applyEffects(view: TranscriptView, effects: readonly Effect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case "move":
          this.cursor = { ...effect.to };
          break;
        case "yank":
          this.register = effect.register;
          this.host.copy(effect.register);
          break;
        case "message":
          this.host.notify(effect.text, "info");
          break;
        case "scroll": {
          const height = Math.max(1, Math.floor(view.viewportHeight));
          const step =
            effect.unit === "half"
              ? Math.max(1, Math.floor(height / 2))
              : Math.max(1, height - 2);
          const line = Math.max(
            0,
            Math.min(
              view.lines.length - 1,
              this.cursor.line + effect.direction * step,
            ),
          );
          const wanted = { line, col: this.cursor.col };
          this.cursor = clamp(
            { lines: view.lines, cursor: wanted, pastes: EMPTY_PASTES },
            wanted,
          );
          break;
        }
        case "fold":
          if (this.host.fold) {
            this.host.fold(effect.action, Boolean(effect.all));
          } else if (!this.foldWarned) {
            this.foldWarned = true;
            this.host.notify("Folds aren't supported in copy mode.", "warning");
          }
          break;
        default:
          break;
      }
    }
  }

  private finish(view: TranscriptView): void {
    this.clampCursor(view);
    const top = Math.max(0, Math.floor(view.scrollTop));
    const height = Math.max(1, Math.floor(view.viewportHeight));
    let target = top;
    if (this.cursor.line < top) target = this.cursor.line;
    else if (this.cursor.line >= top + height)
      target = this.cursor.line - height + 1;
    const maxTop = Math.max(0, view.lines.length - height);
    if (target !== top || (target >= maxTop && view.isFollowing === false))
      view.scrollTo(Math.max(0, target));
    this.updateStatus();
    this.host.requestRender();
  }

  private updateStatus(): void {
    const text = this.status();
    if (text === this.lastStatus) return;
    this.lastStatus = text;
    this.host.setStatus(text);
  }
}
