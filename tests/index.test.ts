import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
  const scrollView = {
    scrollTop: options.scrollTop ?? 0,
    viewportHeight: options.viewportHeight ?? 5,
    calls: [] as { row: number; options: unknown }[],
    scrollTo(row: number, opts?: { disableFollow?: boolean }) {
      this.calls.push({ row, options: opts });
      this.scrollTop = row;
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
}

type FakeEditor = {
  focused: boolean;
  capturesViewportInput: boolean;
  inputs: string[];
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
    theme: {},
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
    getSettings: () => ({ hideThinkingBlock: thinkingHidden }),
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
  try {
    expect(h.emit("\x1bv")).toEqual({ consume: true });
    expect(h.statuses.at(-1)).toEqual({
      key: "pi-vim-copy-mode",
      text: "COPY MODE · NORMAL",
    });
    expect(h.editor.capturesViewportInput).toBe(true);
    // Cursor starts on the bottom visible line and is drawn by the patched
    // applySelection.
    const screen = ["alpha", "beta"];
    const decorated = h.tui.applySelection(screen, h.layout);
    expect(decorated).not.toBe(screen);
    expect(decorated[1]).toContain("\x1b[7m\x1b[4m");
    expect(decorated[0]).toBe("alpha");

    // Visual select one character and copy.
    h.emit("v");
    h.emit("l");
    expect(h.statuses.at(-1)?.text).toBe("COPY MODE · VISUAL");
    h.emit("y");
    await Bun.sleep(0);
    expect(h.copies).toEqual(["be"]);
    expect(h.statuses.at(-1)?.text).toBe("COPY MODE · NORMAL");
    expect(h.editor.capturesViewportInput).toBe(true);

    h.emit("\x1b");
    expect(h.statuses.at(-1)?.text).toBeUndefined();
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
    expect(custom.emit("\x1bz")).toEqual({ consume: true });
    expect(custom.statuses.at(-1)?.text).toBe("COPY MODE · NORMAL");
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
    expect(unsupported.notes.at(-1)).toEqual({
      text: "pi-vim-copy-mode can't read the transcript in this Pi version.",
      type: "warning",
    });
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
    expect(out[0]).toContain("\x1b[7m\x1b[4m");
    expect(out[1]).not.toContain("\x1b[7m");
  } finally {
    h.cleanup();
  }
});

test("session shutdown exits copy mode and restores all hooks", () => {
  const h = harness();
  try {
    h.emit("\x1bv");
    expect(h.statuses.at(-1)?.text).toBe("COPY MODE · NORMAL");
    h.shutdown();
    expect(h.listeners.size).toBe(0);
    expect(h.widgets.size).toBe(0);
    expect(h.statuses.at(-1)?.text).toBeUndefined();
    expect(h.editor.capturesViewportInput).toBe(false);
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
