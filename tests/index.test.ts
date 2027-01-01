import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  Editor,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { createExtension } from "../src/index.ts";

type Rect = { x: number; y: number; width: number; height: number };
const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

function layoutOf(
  lines: string[],
  options: { scrollTop?: number; viewportHeight?: number } = {},
) {
  const viewportHeight = options.viewportHeight ?? 5;
  const maxScrollTop = Math.max(0, lines.length - viewportHeight);
  let followingEnd = (options.scrollTop ?? 0) >= maxScrollTop;
  let followSuppressedAtEnd = false;
  const scrollView = {
    scrollTop: options.scrollTop ?? 0,
    viewportHeight,
    calls: [] as { row: number; options: unknown }[],
    get isFollowingEnd() {
      return followingEnd;
    },
    get followSuppressedAtEnd() {
      return followSuppressedAtEnd;
    },
    scrollTo(row: number, opts?: { disableFollow?: boolean }) {
      this.calls.push({ row, options: opts });
      const requested = Number.isFinite(row) ? Math.trunc(row) : this.scrollTop;
      const next = Math.max(0, Math.min(maxScrollTop, requested));
      const nextSuppressed =
        opts?.disableFollow === true && next === maxScrollTop;
      const nextFollowing = !nextSuppressed && next === maxScrollTop;
      if (
        next === this.scrollTop &&
        nextFollowing === followingEnd &&
        nextSuppressed === followSuppressedAtEnd
      )
        return;
      this.scrollTop = next;
      followingEnd = nextFollowing;
      followSuppressedAtEnd = nextSuppressed;
    },
  };
  const box = {
    component: {},
    rect: rect(0, 0, 40, 10),
    clip: rect(0, 0, 40, 10),
    scrollView,
    scrollContentLines: lines,
    children: [],
  };
  return {
    scrollView,
    layout: {
      root: {
        component: {},
        rect: rect(0, 0, 40, 24),
        clip: rect(0, 0, 40, 24),
        children: [box],
      },
      primaryScrollView: scrollView,
    },
  };
}

class FakeAltScreen {
  mode: "fullscreen" | "regular" = "fullscreen";
  currentLayout: unknown;
  focused: FakeEditor | object;
  overlay = false;
  renders = 0;
  immediateRenders = 0;
  showHardware = true;

  constructor(layout: unknown, focused: FakeEditor | object) {
    this.currentLayout = layout;
    this.focused = focused;
  }

  applySelection(screen: string[], _layout?: unknown): string[] {
    return screen;
  }

  getFocusedComponent() {
    return this.focused;
  }

  hasOverlay() {
    return this.overlay;
  }

  requestRender() {
    this.renders++;
  }

  requestImmediateRender() {
    this.immediateRenders++;
  }

  getShowHardwareCursor() {
    return this.showHardware;
  }

  extractCursorPosition() {
    return null;
  }
}

type FakeEditor = {
  focused: boolean;
  capturesViewportInput: boolean;
  inputs: string[];
  borderColor(text: string): string;
  renderTopBorder(width: number, hidden?: number): string;
  renderBottomBorder(width: number, hidden?: number): string;
  getText(): string;
  setText(text: string): void;
  handleInput(data: string): void;
  render(): string[];
  invalidate(): void;
  actionHandlers: Map<string, () => void>;
};

function makeEditor(): FakeEditor {
  return {
    focused: true,
    capturesViewportInput: false,
    inputs: [],
    borderColor: (text: string) => `\x1b[36m${text}\x1b[39m`,
    renderTopBorder(width: number, hidden = 0) {
      return Editor.prototype.renderTopBorder.call(
        this as never,
        width,
        hidden,
      );
    },
    renderBottomBorder(width: number, hidden = 0) {
      return Editor.prototype.renderBottomBorder.call(
        this as never,
        width,
        hidden,
      );
    },
    getText: () => "",
    setText: () => {},
    handleInput(data) {
      this.inputs.push(data);
    },
    render: () => [],
    invalidate: () => {},
    actionHandlers: new Map(),
  };
}

type HarnessOptions = {
  lines?: string[];
  mode?: "fullscreen" | "regular";
  piVersion?: string;
  indicator?: string;
  tuiSetup?: (tui: FakeAltScreen) => void;
  keybindings?: string | null;
  viewportHeight?: number;
  scrollTop?: number;
  ui?: {
    getToolsExpanded?: () => boolean;
    setToolsExpanded?: (expanded: boolean) => void;
  };
};

function harness(options: HarnessOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-vim-copy-mode-ext-"));
  if (options.keybindings !== null && options.keybindings !== undefined)
    writeFileSync(join(dir, "keybindings.json"), options.keybindings);
  const lines = options.lines ?? ["alpha", "beta"];
  const { layout, scrollView } = layoutOf(lines, {
    scrollTop: options.scrollTop ?? 0,
    viewportHeight: options.viewportHeight ?? 5,
  });
  const editor = makeEditor();
  const tui = new FakeAltScreen(layout, editor);
  tui.mode = options.mode ?? "fullscreen";
  options.tuiSetup?.(tui);

  const notes: { text: string; type?: string }[] = [];
  const statuses: { key: string; text: string | undefined }[] = [];
  const listeners = new Set<
    (data: string) => { consume?: boolean; data?: string } | undefined
  >();
  const widgets = new Map<string, unknown>();
  const copies: string[] = [];
  const renders = 0;
  let toolsExpanded = false;
  let shortcutRegistrations = 0;
  let start: ((event: unknown, ctx: unknown) => void) | undefined;
  let shutdown: ((event: unknown, ctx: unknown) => void) | undefined;
  let thinkingHidden = false;

  const ui = {
    notify(text: string, type?: string) {
      notes.push({ text, type });
    },
    onTerminalInput(handler: (data: string) => unknown) {
      listeners.add(handler as never);
      return () => listeners.delete(handler as never);
    },
    setStatus(key: string, text: string | undefined) {
      statuses.push({ key, text });
    },
    setWidget(key: string, content: unknown, _options?: unknown) {
      if (content === undefined) {
        widgets.delete(key);
        return;
      }
      if (typeof content === "function") {
        const component = content(tui, {});
        widgets.set(key, component);
      } else widgets.set(key, content);
    },
    theme: {
      fg: (_color: string, text: string) => `\x1b[35m${text}\x1b[39m`,
    },
    ...(options.ui?.getToolsExpanded
      ? {
          getToolsExpanded: options.ui.getToolsExpanded,
          setToolsExpanded: (value: boolean) => {
            options.ui?.setToolsExpanded?.(value);
          },
        }
      : {}),
  };

  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => void) {
      if (event === "session_start") start = handler;
      if (event === "session_shutdown") shutdown = handler;
    },
    getSettings: () => ({
      hideThinkingBlock: thinkingHidden,
      vimCopyMode: { indicator: options.indicator ?? "bottom-left" },
    }),
    registerShortcut() {
      shortcutRegistrations++;
    },
  } as unknown as ExtensionAPI;

  const originalApply = FakeAltScreen.prototype.applySelection;
  const extension = createExtension({
    getAgentDir: () => dir,
    copyToClipboard: async (text) => {
      copies.push(text);
    },
    getNativeClipboard: () => undefined,
    readCommands: () => [],
    ...(options.piVersion ? { piVersion: options.piVersion } : {}),
  });
  extension(pi);
  start?.({}, { mode: "tui", ui });

  const emit = (data: string) => {
    let result: { consume?: boolean; data?: string } | undefined;
    for (const listener of [...listeners]) {
      const next = listener(data);
      if (next?.consume) return next;
      if (next !== undefined && result === undefined) result = next;
    }
    return result;
  };
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    shutdown?.({ reason: "quit" }, { mode: "tui", ui });
    rmSync(dir, { recursive: true, force: true });
  };
  const border = (width = 80, hidden = 0) =>
    stripTerminalSequences(editor.renderBottomBorder(width, hidden));
  return {
    dir,
    lines,
    layout,
    scrollView,
    editor,
    tui,
    notes,
    statuses,
    listeners,
    widgets,
    copies,
    emit,
    border,
    cleanup,
    shutdown: () => shutdown?.({ reason: "quit" }, { mode: "tui", ui }),
    originalApply,
    renders: () => renders,
    shortcutRegistrations: () => shortcutRegistrations,
    setThinkingHidden: (hidden: boolean) => {
      thinkingHidden = hidden;
    },
    isThinkingHidden: () => thinkingHidden,
    toolsState: () => toolsExpanded,
    setToolsState: (value: boolean) => {
      toolsExpanded = value;
    },
  };
}

test("loads with default alt+v, decorates the transcript, copies, and cleans up", async () => {
  const h = harness();
  const originalBorder = h.editor.renderBottomBorder;
  try {
    expect(h.emit("\x1bv")).toEqual({ consume: true });
    expect(h.statuses).toEqual([]);
    expect(h.border().startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
    expect(visibleWidth(h.editor.renderBottomBorder(80, 0))).toBe(80);
    expect(h.editor.capturesViewportInput).toBe(true);
    // Cursor starts on the bottom visible line and is drawn by the patched
    // applySelection.
    const screen = [`al${CURSOR_MARKER}pha`, "beta"];
    const decorated = h.tui.applySelection(screen, h.layout);
    expect(decorated).not.toBe(screen);
    expect(decorated[0]).toBe("alpha");
    expect(decorated[1]).toBe(`${CURSOR_MARKER}beta`);

    // Visual select one character and copy.
    h.emit("v");
    h.emit("l");
    expect(h.border().startsWith("─ COPY MODE · VISUAL ─")).toBe(true);
    h.emit("y");
    await Bun.sleep(0);
    expect(h.copies).toEqual(["be"]);
    expect(h.border().startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
    expect(h.editor.capturesViewportInput).toBe(true);

    h.emit("\x1b");
    expect(h.border()).toBe("─".repeat(80));
    expect(h.editor.renderBottomBorder).toBe(originalBorder);
    expect(h.editor.capturesViewportInput).toBe(false);
    expect(h.tui.applySelection(screen, h.layout)).toBe(screen);
    expect(h.editor.inputs).toEqual([]);

    h.cleanup();
    expect(h.listeners.size).toBe(0);
    expect(h.widgets.size).toBe(0);
    expect(FakeAltScreen.prototype.applySelection).toBe(h.originalApply);
    expect(h.shortcutRegistrations()).toBe(0);
  } finally {
    h.cleanup();
  }
});

test("reads copy-mode.enter from keybindings.json and defaults only when absent", () => {
  const custom = harness({
    keybindings: JSON.stringify({ "copy-mode.enter": "alt+z" }),
  });
  try {
    expect(custom.emit("\x1bv")).toBeUndefined();
    expect(custom.statuses).toEqual([]);
    expect(custom.editor.capturesViewportInput).toBe(false);
    expect(custom.border()).not.toContain("COPY MODE");
    expect(custom.emit("\x1bz")).toEqual({ consume: true });
    expect(custom.border().startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
  } finally {
    custom.cleanup();
    rmSync(custom.dir, { recursive: true, force: true });
  }

  const disabled = harness({
    keybindings: JSON.stringify({ "copy-mode.enter": [] }),
  });
  try {
    expect(disabled.emit("\x1bv")).toBeUndefined();
    expect(disabled.statuses).toEqual([]);
    expect(disabled.border()).not.toContain("COPY MODE");
  } finally {
    disabled.cleanup();
    rmSync(disabled.dir, { recursive: true, force: true });
  }

  const bad = harness({ keybindings: "{not json" });
  try {
    expect(bad.notes.some((n) => n.text.includes("keybindings.json"))).toBe(
      true,
    );
    expect(bad.emit("\x1bv")).toEqual({ consume: true });
    expect(bad.border().startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
  } finally {
    bad.cleanup();
    rmSync(bad.dir, { recursive: true, force: true });
  }
});

test("regular mode and unsupported layouts refuse with a warning", () => {
  const regular = harness({ mode: "regular" });
  try {
    expect(regular.emit("\x1bv")).toEqual({ consume: true });
    expect(regular.statuses).toEqual([]);
    expect(regular.notes.at(-1)).toEqual({
      text: "Copy mode requires Pi's fullscreen TUI.",
      type: "warning",
    });
    expect(regular.editor.capturesViewportInput).toBe(false);
  } finally {
    regular.cleanup();
    rmSync(regular.dir, { recursive: true, force: true });
  }

  const unsupported = harness();
  try {
    unsupported.tui.currentLayout = undefined;
    expect(unsupported.emit("\x1bv")).toEqual({ consume: true });
    expect(unsupported.statuses).toEqual([]);
    expect(unsupported.notes.at(-1)?.type).toBe("warning");
    expect(unsupported.notes.at(-1)?.text).toContain(
      "incompatible with Pi 1.12.0",
    );
    expect(unsupported.notes.at(-1)?.text).toContain(
      "TuiAltScreen.currentLayout",
    );
  } finally {
    unsupported.cleanup();
    rmSync(unsupported.dir, { recursive: true, force: true });
  }
});

test("passes input to a focused overlay and resumes when the editor regains focus", () => {
  const h = harness({ viewportHeight: 2 });
  try {
    h.emit("\x1bv");
    const overlay = {};
    h.tui.focused = overlay;
    expect(h.emit("j")).toBeUndefined();
    expect(h.editor.inputs).toEqual([]);
    // Entry isn't stolen while something else has focus.
    const fresh = harness();
    try {
      fresh.tui.focused = {};
      expect(fresh.emit("\x1bv")).toBeUndefined();
      expect(fresh.statuses).toEqual([]);
    } finally {
      fresh.cleanup();
      rmSync(fresh.dir, { recursive: true, force: true });
    }
    h.tui.focused = h.editor;
    h.emit("k");
    const out = h.tui.applySelection(["alpha", "beta"], h.layout);
    expect(out[0]).toBe(`${CURSOR_MARKER}alpha`);
    expect(out[1]).toBe("beta");
  } finally {
    h.cleanup();
  }
});

test("session shutdown exits copy mode and restores all hooks", () => {
  const h = harness();
  const originalBorder = h.editor.renderBottomBorder;
  try {
    h.emit("\x1bv");
    expect(h.border().startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
    h.shutdown();
    expect(h.listeners.size).toBe(0);
    expect(h.widgets.size).toBe(0);
    expect(h.statuses).toEqual([]);
    expect(h.editor.capturesViewportInput).toBe(false);
    expect(h.editor.renderBottomBorder).toBe(originalBorder);
    expect(h.border()).toBe("─".repeat(80));
    expect(FakeAltScreen.prototype.applySelection).toBe(h.originalApply);
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("folds tool output through ctx.ui", () => {
  let expanded = false;
  const h = harness({
    ui: {
      getToolsExpanded: () => expanded,
      setToolsExpanded: (value) => {
        expanded = value;
      },
    },
  });
  try {
    h.emit("\x1bv");
    h.emit("z");
    h.emit("a");
    expect(expanded).toBe(true);
    h.emit("z");
    h.emit("c");
    expect(expanded).toBe(false);
  } finally {
    h.cleanup();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test("folds thinking blocks through the editor's app.thinking.toggle handler", () => {
  const h = harness();
  try {
    h.emit("\x1bv");
    h.editor.actionHandlers.set("app.thinking.toggle", () => {
      h.setThinkingHidden(!h.isThinkingHidden());
    });
    h.emit("z");
    h.emit("M");
    expect(h.isThinkingHidden()).toBe(true);
    h.emit("z");
    h.emit("R");
    expect(h.isThinkingHidden()).toBe(false);
  } finally {
    h.cleanup();
  }
});

test("requests immediate renders while copy mode handles keys", () => {
  const h = harness();
  try {
    h.emit("\x1bv");
    expect(h.tui.immediateRenders).toBeGreaterThan(0);
    const afterEnter = h.tui.immediateRenders;
    h.emit("w");
    expect(h.tui.immediateRenders).toBeGreaterThan(afterEnter);
  } finally {
    h.cleanup();
  }
});

test("paints the copy-mode label in the editor's bottom-left border", () => {
  const h = harness();
  const original = h.editor.renderBottomBorder;
  try {
    h.emit("\x1bv");
    expect(h.statuses).toEqual([]);
    expect(h.editor.renderBottomBorder).not.toBe(original);
    const line = h.editor.renderBottomBorder(60, 3);
    expect(visibleWidth(line)).toBe(60);
    const text = stripTerminalSequences(line);
    expect(text.startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
    expect(text).toContain("↓ 3 more");
    h.emit("v");
    expect(h.border(60).startsWith("─ COPY MODE · VISUAL ─")).toBe(true);
    h.emit("\x1b");
    expect(h.border(60).startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
    h.emit("\x1b");
    expect(h.editor.renderBottomBorder).toBe(original);
    expect(h.border(60)).toBe("─".repeat(60));
    // Narrow widths preserve the raw border without overflowing.
    h.emit("\x1bv");
    const narrow = h.editor.renderBottomBorder(12, 0);
    expect(visibleWidth(narrow)).toBe(12);
    expect(stripTerminalSequences(narrow)).not.toContain("COPY MODE");
  } finally {
    h.cleanup();
  }
});

test("falls back to the software cursor when hardware cursor is disabled", () => {
  const h = harness();
  try {
    h.tui.showHardware = false;
    h.emit("\x1bv");
    const out = h.tui.applySelection(["alpha", "beta"], h.layout);
    expect(out[1]).toContain("\x1b[7m\x1b[4m");
    expect(out[1]).not.toContain(CURSOR_MARKER);
  } finally {
    h.cleanup();
  }
});

test("warns in the UI and disables copy mode for an incompatible Pi version", () => {
  const h = harness({ piVersion: "2.0.0" });
  try {
    expect(h.notes).toContainEqual({
      text: expect.stringContaining("incompatible with Pi 2.0.0"),
      type: "warning",
    });
    expect(h.notes.some((n) => n.text.includes("Pi.version"))).toBe(true);
    expect(h.emit("\x1bv")).toBeUndefined();
    expect(h.listeners.size).toBe(0);
    expect(h.widgets.size).toBe(0);
    expect(h.border()).not.toContain("COPY MODE");
  } finally {
    h.cleanup();
  }
});

test("warns and disables copy mode when a required upstream API disappears", () => {
  const h = harness({
    tuiSetup: (tui) => {
      Object.defineProperty(tui, "getFocusedComponent", {
        value: undefined,
        configurable: true,
      });
    },
  });
  try {
    expect(h.notes).toContainEqual({
      text: expect.stringContaining("incompatible with Pi"),
      type: "warning",
    });
    expect(
      h.notes.some((n) => n.text.includes("TuiAltScreen.getFocusedComponent")),
    ).toBe(true);
    expect(h.emit("\x1bv")).toBeUndefined();
    expect(h.listeners.size).toBe(0);
    expect(h.widgets.size).toBe(0);
  } finally {
    h.cleanup();
  }
});

test("honors vimCopyMode.indicator for top-right and bottom-right", () => {
  const top = harness({ indicator: "top-right" });
  const originalTop = top.editor.renderTopBorder;
  const originalBottom = top.editor.renderBottomBorder;
  try {
    top.emit("\x1bv");
    expect(top.editor.renderTopBorder).not.toBe(originalTop);
    expect(top.editor.renderBottomBorder).toBe(originalBottom);
    const topLine = stripTerminalSequences(top.editor.renderTopBorder(60, 0));
    expect(visibleWidth(topLine)).toBe(60);
    expect(topLine.endsWith(" COPY MODE · NORMAL ─")).toBe(true);
    expect(top.border(60)).toBe("─".repeat(60));
    top.emit("\x1b");
    expect(top.editor.renderTopBorder).toBe(originalTop);
  } finally {
    top.cleanup();
  }

  const bottom = harness({ indicator: "bottom-right" });
  const bottomOriginal = bottom.editor.renderBottomBorder;
  try {
    bottom.emit("\x1bv");
    expect(bottom.editor.renderBottomBorder).not.toBe(bottomOriginal);
    expect(bottom.border(60).endsWith(" COPY MODE · NORMAL ─")).toBe(true);
    bottom.emit("\x1b");
    expect(bottom.editor.renderBottomBorder).toBe(bottomOriginal);
  } finally {
    bottom.cleanup();
  }
});

test("indicator none leaves the editor borders untouched", () => {
  const h = harness({ indicator: "none" });
  const originalTop = h.editor.renderTopBorder;
  const originalBottom = h.editor.renderBottomBorder;
  try {
    h.emit("\x1bv");
    expect(h.editor.renderTopBorder).toBe(originalTop);
    expect(h.editor.renderBottomBorder).toBe(originalBottom);
    expect(h.border(60)).toBe("─".repeat(60));
    expect(h.editor.capturesViewportInput).toBe(true);
    h.emit("\x1b");
  } finally {
    h.cleanup();
  }
});

test("scrolling to the latest row restores Pi's follow state", () => {
  const lines = Array.from({ length: 10 }, (_, i) => `line ${i}`);
  const h = harness({ lines, viewportHeight: 4, scrollTop: 6 });
  try {
    expect(h.scrollView.isFollowingEnd).toBe(true);
    h.emit("\x1bv");
    h.emit("gg");
    expect(h.scrollView.scrollTop).toBe(0);
    expect(h.scrollView.isFollowingEnd).toBe(false);
    for (let i = 0; i < 9; i++) h.emit("j");
    expect(h.scrollView.scrollTop).toBe(6);
    expect(h.scrollView.isFollowingEnd).toBe(true);
    expect(h.scrollView.followSuppressedAtEnd).toBe(false);
    h.emit("gg");
    expect(h.scrollView.isFollowingEnd).toBe(false);
    h.emit("G");
    expect(h.scrollView.scrollTop).toBe(6);
    expect(h.scrollView.isFollowingEnd).toBe(true);
    expect(h.scrollView.followSuppressedAtEnd).toBe(false);
  } finally {
    h.cleanup();
  }
});
