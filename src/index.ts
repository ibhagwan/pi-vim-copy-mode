/**
 * Pi extension entry: configurable entry keybinding, raw input ownership,
 * transcript decoration bridge, clipboard, and fold forwarding.
 */

import {
  copyToClipboard,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  getNativeClipboard,
  isKeyRelease,
  type KeyId,
  matchesKey,
  type NativeClipboard,
  type TUI,
} from "@earendil-works/pi-tui";
import {
  type BorderEditor,
  borderWithLabel,
  indicatorPlacement,
  indicatorPosition,
} from "./border.js";
import { createClipboard, readCommands } from "./clipboard.js";
import {
  type CompatibilityIssue,
  checkCompatibility,
  checkEditorCompatibility,
  formatCompatibilityWarning,
  SUPPORTED_PI_RANGE,
} from "./compat.js";
import { loadEntryKeys } from "./config.js";
import { CopyMode, type CopyModeHost } from "./copy-mode.js";
import { decorateScreen } from "./decorate.js";
import { readTranscript, transcriptCompatibilityIssue } from "./transcript.js";

export type ExtensionDeps = {
  getAgentDir(): string;
  copyToClipboard(text: string): Promise<void>;
  getNativeClipboard(): NativeClipboard | undefined;
  readCommands(): [string, string[]][];
  piVersion: string;
};

const DEFAULT_DEPS: ExtensionDeps = {
  getAgentDir,
  getNativeClipboard: () => getNativeClipboard(),
  copyToClipboard,
  readCommands: () => readCommands(),
  piVersion: VERSION,
};

const WIDGET_KEY = "pi-vim-copy-mode.surface";

function focusedComponent(tui: TUI | undefined): Component | null {
  const candidate = tui as unknown as
    | { getFocusedComponent?: () => Component | null | undefined }
    | undefined;
  return candidate?.getFocusedComponent?.() ?? null;
}

function isEditor(
  component: Component | null | undefined,
): component is Component {
  if (!component) return false;
  const candidate = component as unknown as {
    getText?: unknown;
    setText?: unknown;
  };
  return (
    typeof candidate.getText === "function" &&
    typeof candidate.setText === "function"
  );
}

export function createExtension(
  overrides: Partial<ExtensionDeps> = {},
): (pi: ExtensionAPI) => void {
  const deps: ExtensionDeps = { ...DEFAULT_DEPS, ...overrides };
  return (pi) => {
    let cleanup: (() => void) | undefined;
    pi.on("session_start", (_event, ctx) => {
      cleanup?.();
      cleanup = undefined;
      if (ctx.mode !== "tui") return;
      cleanup = startSession(pi, ctx, deps);
    });
    pi.on("session_shutdown", () => {
      cleanup?.();
      cleanup = undefined;
    });
  };
}

function startSession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  deps: ExtensionDeps,
): () => void {
  const ui = ctx.ui;
  const entryKeys = loadEntryKeys(deps.getAgentDir(), {
    notify: (message) => ui.notify(message, "warning"),
  });
  const clipboard = createClipboard({
    copy: deps.copyToClipboard,
    native: deps.getNativeClipboard,
    commands: () => deps.readCommands(),
  });
  const indicator = indicatorPosition(pi.getSettings?.());

  let tui: TUI | undefined;
  let activeEditor: Component | undefined;
  let capturePrevious: PropertyDescriptor | undefined;
  let borderEditor: BorderEditor | undefined;
  let borderMethod: "renderTopBorder" | "renderBottomBorder" | undefined;
  let borderPrevious: PropertyDescriptor | undefined;
  let borderInstalled = false;
  let decorationDispose: (() => void) | undefined;
  let toolsWarned = false;
  let thinkingWarned = false;

  const seenIssues = new Set<string>();
  const issueKey = (issue: CompatibilityIssue) =>
    `${issue.required ? "required" : "optional"}:${issue.endpoint}`;

  function notifyWarning(message: string): void {
    const notify = (ui as unknown as { notify?: unknown }).notify;
    if (typeof notify === "function") {
      try {
        (notify as (text: string, type: string) => void).call(
          ui,
          message,
          "warning",
        );
        return;
      } catch {
        // Fall back to stderr only when Pi's notify API itself is unusable.
      }
    }
    try {
      console.warn(`[pi-vim-copy-mode] ${message}`);
    } catch {
      // No warning channel is available.
    }
  }

  function reportIssues(
    required: CompatibilityIssue[],
    optional: CompatibilityIssue[],
  ): void {
    const freshRequired = required.filter(
      (issue) => !seenIssues.has(issueKey(issue)),
    );
    const freshOptional = optional.filter(
      (issue) => !seenIssues.has(issueKey(issue)),
    );
    if (freshRequired.length === 0 && freshOptional.length === 0) return;
    for (const issue of [...freshRequired, ...freshOptional])
      seenIssues.add(issueKey(issue));
    const message = formatCompatibilityWarning({
      piVersion: deps.piVersion,
      supportedRange: SUPPORTED_PI_RANGE,
      required: freshRequired,
      optional: freshOptional,
    });
    if (message) notifyWarning(message);
  }

  function reportUnavailable(
    endpoint: string,
    detail: string,
    required = true,
  ): void {
    const issue: CompatibilityIssue = { endpoint, detail, required };
    reportIssues(required ? [issue] : [], required ? [] : [issue]);
  }

  let widgetInstalled = false;
  const setWidgetHook = (ui as unknown as { setWidget?: unknown }).setWidget;
  if (typeof setWidgetHook === "function") {
    try {
      (setWidgetHook as (...args: unknown[]) => void).call(
        ui,
        WIDGET_KEY,
        (capturedTui: TUI) => {
          tui = capturedTui;
          return { render: () => [], invalidate() {} };
        },
      );
      widgetInstalled = true;
    } catch {
      // Compatibility check below reports the missing capture surface.
    }
  }
  const startupEditor = focusedComponent(tui);
  const startupReport = checkCompatibility({
    piVersion: deps.piVersion,
    tui,
    ui,
    editor: isEditor(startupEditor) ? startupEditor : undefined,
  });
  reportIssues(startupReport.required, startupReport.optional);
  if (startupReport.required.length > 0) {
    if (widgetInstalled) {
      try {
        (setWidgetHook as (...args: unknown[]) => void).call(
          ui,
          WIDGET_KEY,
          undefined,
        );
      } catch {
        // UI is already going away.
      }
    }
    return () => {};
  }

  function foldTranscript(
    action: "open" | "close" | "toggle",
    all: boolean,
  ): void {
    const toolsUi = ui as unknown as {
      getToolsExpanded?: () => boolean;
      setToolsExpanded?: (expanded: boolean) => void;
    };
    if (
      typeof toolsUi.getToolsExpanded === "function" &&
      typeof toolsUi.setToolsExpanded === "function"
    ) {
      const current = toolsUi.getToolsExpanded();
      const want = action === "toggle" ? !current : action === "open";
      if (want !== current) toolsUi.setToolsExpanded(want);
    } else if (!toolsWarned) {
      toolsWarned = true;
      ui.notify(
        "pi-vim-copy-mode can't fold tool output in this Pi version.",
        "warning",
      );
    }
    if (!all) return;

    const focused = focusedComponent(tui) ?? activeEditor;
    const handlers =
      focused && "actionHandlers" in focused
        ? (focused as unknown as { actionHandlers?: unknown }).actionHandlers
        : undefined;
    const toggle =
      handlers instanceof Map ? handlers.get("app.thinking.toggle") : undefined;
    const settings = pi.getSettings?.() as
      | { hideThinkingBlock?: unknown }
      | undefined;
    const hidden =
      typeof settings?.hideThinkingBlock === "boolean"
        ? settings.hideThinkingBlock
        : undefined;
    if (typeof toggle !== "function" || hidden === undefined) {
      if (!thinkingWarned) {
        thinkingWarned = true;
        ui.notify(
          "pi-vim-copy-mode can't fold thinking blocks in this Pi version.",
          "warning",
        );
      }
      return;
    }
    const wantHidden = action === "toggle" ? !hidden : action === "close";
    if (wantHidden === hidden) return;
    (toggle as () => void)();
    const after = (
      pi.getSettings?.() as { hideThinkingBlock?: unknown } | undefined
    )?.hideThinkingBlock;
    if (after !== wantHidden && !thinkingWarned) {
      thinkingWarned = true;
      ui.notify(
        "zR and zM now leave thinking blocks alone: Pi's hideThinkingBlock setting doesn't follow the toggle here.",
        "warning",
      );
    }
  }

  function captureViewport(editor: Component): void {
    try {
      const previous = Object.getOwnPropertyDescriptor(
        editor,
        "capturesViewportInput",
      );
      Object.defineProperty(editor, "capturesViewportInput", {
        configurable: true,
        enumerable: previous?.enumerable ?? false,
        get: () => true,
      });
      activeEditor = editor;
      capturePrevious = previous;
    } catch {
      activeEditor = undefined;
      capturePrevious = undefined;
      reportUnavailable(
        "Editor.capturesViewportInput",
        "could not capture raw input from the prompt editor",
        false,
      );
    }
  }

  function releaseViewport(): void {
    const editor = activeEditor;
    const previous = capturePrevious;
    activeEditor = undefined;
    capturePrevious = undefined;
    if (!editor) return;
    try {
      if (previous)
        Object.defineProperty(editor, "capturesViewportInput", previous);
      else Reflect.deleteProperty(editor, "capturesViewportInput");
    } catch {
      // The editor may already be disposed; nothing left to restore.
    }
  }

  function paintLabel(label: string): string {
    const theme = ui.theme as unknown as
      | { fg?: (color: string, text: string) => string }
      | undefined;
    const text = ` ${label} `;
    return typeof theme?.fg === "function" ? theme.fg("accent", text) : text;
  }

  function installBorderLabel(editor: Component): void {
    releaseBorderLabel();
    if (indicator === "none") return;
    const { side, align } = indicatorPlacement(indicator);
    const method = side === "top" ? "renderTopBorder" : "renderBottomBorder";
    const target = editor as unknown as BorderEditor;
    const original = target[method];
    if (typeof original !== "function") {
      reportUnavailable(
        `Editor.${method}`,
        `${side}-border label disabled`,
        false,
      );
      return;
    }
    const previous = Object.getOwnPropertyDescriptor(editor, method);
    const patched = function (
      this: BorderEditor,
      width: number,
      hidden: number,
    ): string {
      const label = copyMode.status();
      if (!label) return original.call(this, width, hidden);
      return (
        borderWithLabel(this, side, align, width, hidden, paintLabel(label)) ??
        original.call(this, width, hidden)
      );
    };
    try {
      Object.defineProperty(editor, method, {
        ...(previous ?? { configurable: true, writable: true }),
        value: patched,
      });
      borderEditor = target;
      borderMethod = method;
      borderPrevious = previous;
      borderInstalled = true;
    } catch {
      borderInstalled = false;
      reportUnavailable(
        `Editor.${method}`,
        `could not patch the ${side} border`,
        false,
      );
    }
  }

  function releaseBorderLabel(): void {
    if (!borderInstalled) return;
    const editor = borderEditor;
    const method = borderMethod;
    const previous = borderPrevious;
    borderInstalled = false;
    borderEditor = undefined;
    borderMethod = undefined;
    borderPrevious = undefined;
    if (!editor || !method) return;
    try {
      if (previous) Object.defineProperty(editor, method, previous);
      else Reflect.deleteProperty(editor, method);
    } catch {
      // The editor may already be disposed; nothing left to restore.
    }
  }

  const copyMode = new CopyMode({
    read() {
      const reading = readTranscript(tui);
      if ("error" in reading) {
        switch (reading.error) {
          case "regular":
            return { error: "Copy mode requires Pi's fullscreen TUI." };
          case "empty":
            return { error: "The transcript is empty." };
          default: {
            const issue = transcriptCompatibilityIssue(tui);
            if (!issue)
              return {
                error:
                  "pi-vim-copy-mode can't read the transcript in this Pi version.",
              };
            const message = formatCompatibilityWarning({
              piVersion: deps.piVersion,
              supportedRange: SUPPORTED_PI_RANGE,
              required: [{ ...issue, required: true }],
              optional: [],
            });
            return {
              error:
                message ??
                "pi-vim-copy-mode can't read the transcript in this Pi version.",
            };
          }
        }
      }
      return { view: reading.view };
    },
    copy(register) {
      clipboard.write(register);
    },
    notify(text, type) {
      ui.notify(text, type);
    },
    setStatus() {
      // Copy mode's label lives in the prompt editor's bottom border.
    },
    requestRender() {
      const candidate = tui as unknown as
        | { requestImmediateRender?: () => void; requestRender?: () => void }
        | undefined;
      if (typeof candidate?.requestImmediateRender === "function")
        candidate.requestImmediateRender();
      else candidate?.requestRender?.();
    },
    fold(action, all) {
      foldTranscript(action, all);
    },
    onActive(active) {
      if (!active) {
        releaseBorderLabel();
        releaseViewport();
        return;
      }
      installDecoration();
      const focused = focusedComponent(tui);
      if (focused && isEditor(focused)) {
        reportIssues([], checkEditorCompatibility(focused));
        captureViewport(focused);
        installBorderLabel(focused);
      }
    },
  } satisfies CopyModeHost);

  function installDecoration(): void {
    if (decorationDispose || !tui || tui.mode !== "fullscreen") return;
    const proto = Object.getPrototypeOf(tui) as object | null;
    if (!proto) return;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "applySelection");
    const original = descriptor?.value ?? Reflect.get(proto, "applySelection");
    if (typeof original !== "function") {
      reportUnavailable(
        "TuiAltScreen.prototype.applySelection",
        "transcript decoration hook is missing",
      );
      return;
    }
    const patched = function (
      this: object,
      screen: string[],
      layout?: unknown,
    ): string[] {
      const nextLayout = layout ?? Reflect.get(this, "currentLayout");
      const base = original.call(this, screen, nextLayout) as string[];
      const decoration = copyMode.decoration();
      if (!decoration) return base;
      const target = this as {
        getShowHardwareCursor?: () => boolean;
        extractCursorPosition?: unknown;
      };
      let hardwareCursor = false;
      try {
        hardwareCursor =
          typeof target.getShowHardwareCursor === "function" &&
          typeof target.extractCursorPosition === "function" &&
          target.getShowHardwareCursor() === true;
      } catch {
        hardwareCursor = false;
      }
      return decorateScreen(base, nextLayout, decoration, { hardwareCursor });
    };
    try {
      Object.defineProperty(proto, "applySelection", {
        ...(descriptor ?? { configurable: true, writable: true }),
        value: patched,
      });
    } catch {
      reportUnavailable(
        "TuiAltScreen.prototype.applySelection",
        "could not install the transcript decoration hook",
      );
      return;
    }
    const installedProto = proto;
    decorationDispose = () => {
      const current = Object.getOwnPropertyDescriptor(
        installedProto,
        "applySelection",
      );
      if (current?.value !== patched) return;
      if (descriptor)
        Object.defineProperty(installedProto, "applySelection", descriptor);
      else Reflect.deleteProperty(installedProto, "applySelection");
    };
  }

  const removeListener = ui.onTerminalInput((data) => {
    if (!tui) return undefined;

    if (!copyMode.active) {
      if (isKeyRelease(data)) return undefined;
      if (!entryKeys.some((key) => matchesKey(data, key as KeyId)))
        return undefined;
      if (tui.mode !== "fullscreen") {
        copyMode.enter();
        return { consume: true };
      }
      if (tui.hasOverlay()) return undefined;
      const focused = focusedComponent(tui);
      if (!isEditor(focused)) return undefined;
      copyMode.enter();
      return { consume: true };
    }

    if (tui.mode !== "fullscreen") {
      copyMode.exit();
      return { consume: true };
    }
    if (focusedComponent(tui) !== activeEditor) return undefined;
    copyMode.handleInput(data);
    return { consume: true };
  });

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    removeListener();
    if (copyMode.active) copyMode.exit();
    releaseBorderLabel();
    releaseViewport();
    decorationDispose?.();
    decorationDispose = undefined;
    try {
      ui.setWidget(WIDGET_KEY, undefined);
    } catch {
      // The UI may already be torn down.
    }
    tui = undefined;
  };
}

export default createExtension();
