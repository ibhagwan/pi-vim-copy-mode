import { expect, test } from "bun:test";
import {
  checkCompatibility,
  checkEditorCompatibility,
  checkPiVersion,
  formatCompatibilityWarning,
  SUPPORTED_PI_RANGE,
} from "../src/compat.ts";

class GoodTui {
  mode = "fullscreen";
  currentLayout = {
    root: {
      rect: { x: 0, y: 0, width: 80, height: 24 },
      clip: { x: 0, y: 0, width: 80, height: 24 },
      children: [
        {
          rect: { x: 0, y: 0, width: 80, height: 20 },
          clip: { x: 0, y: 0, width: 80, height: 20 },
          children: [],
          scrollView: {
            scrollTop: 0,
            viewportHeight: 20,
            scrollTo() {},
          },
          scrollContentLines: ["hello"],
        },
      ],
    },
    get primaryScrollView() {
      return this.root.children[0].scrollView;
    },
  };
  getFocusedComponent() {
    return null;
  }
  hasOverlay() {
    return false;
  }
  getShowHardwareCursor() {
    return true;
  }
  extractCursorPosition() {
    return null;
  }
  requestImmediateRender() {}
  applySelection(screen: string[]) {
    return screen;
  }
}

const goodUi = {
  onTerminalInput() {
    return () => {};
  },
  setWidget() {},
  notify() {},
  theme: { fg: (_color: string, text: string) => text },
};

const goodEditor = {
  getText: () => "",
  setText: () => {},
  renderTopBorder: () => "",
  renderBottomBorder: () => "",
  borderColor: (text: string) => text,
  capturesViewportInput: false,
};

const input = (overrides: Record<string, unknown> = {}) => ({
  piVersion: "1.12.0",
  tui: new GoodTui(),
  ui: goodUi,
  editor: goodEditor,
  ...overrides,
});

test("accepts the supported Pi 1.x range and reports older or newer majors", () => {
  expect(SUPPORTED_PI_RANGE).toBe(">=1.8.0 <2.0.0");
  expect(checkPiVersion("1.8.0")).toBeUndefined();
  expect(checkPiVersion("1.12.0")).toBeUndefined();
  expect(checkPiVersion("1.12.0-dev.2")).toBeUndefined();
  for (const version of ["1.7.9", "2.0.0", "0.99.0"]) {
    const issue = checkPiVersion(version);
    expect(issue?.endpoint).toBe("Pi.version");
    expect(issue?.required).toBe(true);
    expect(issue?.detail).toContain(SUPPORTED_PI_RANGE);
  }
  expect(checkPiVersion("garbage")?.endpoint).toBe("Pi.version");
});

test("reports a clean compatibility result for the supported Pi surfaces", () => {
  const report = checkCompatibility(input());
  expect(report.required).toEqual([]);
  expect(report.optional).toEqual([]);
  expect(formatCompatibilityWarning(report)).toBeUndefined();
});

test("reports required TUI and UI endpoints that changed or disappeared", () => {
  const tui = new GoodTui();
  Object.defineProperty(tui, "getFocusedComponent", {
    value: undefined,
    configurable: true,
  });
  Object.defineProperty(tui, "hasOverlay", {
    value: undefined,
    configurable: true,
  });
  const proto = Object.create(Object.getPrototypeOf(tui));
  Object.defineProperty(proto, "applySelection", {
    value: undefined,
    configurable: true,
  });
  Object.setPrototypeOf(tui, proto);
  const report = checkCompatibility(
    input({
      ui: { ...goodUi, onTerminalInput: undefined, setWidget: undefined },
      tui,
    }),
  );
  const endpoints = report.required.map((issue) => issue.endpoint);
  expect(endpoints).toContain("TuiAltScreen.getFocusedComponent");
  expect(endpoints).toContain("TuiAltScreen.hasOverlay");
  expect(endpoints).toContain("TuiAltScreen.prototype.applySelection");
  expect(endpoints).toContain("ExtensionUIContext.onTerminalInput");
  expect(endpoints).toContain("ExtensionUIContext.setWidget");
  const message = formatCompatibilityWarning(report);
  expect(message).toContain("incompatible with Pi 1.12.0");
  expect(message).toContain("TuiAltScreen.getFocusedComponent");
  expect(message).toContain("Copy mode is disabled.");
});

test("reports changed transcript layout surfaces as required", () => {
  // Before the first render the layout is not available yet; don't warn early.
  const pending = new GoodTui();
  (pending as unknown as { currentLayout: unknown }).currentLayout = undefined;
  expect(checkCompatibility(input({ tui: pending })).required).toEqual([]);

  const tui = new GoodTui();
  (tui as unknown as { currentLayout: unknown }).currentLayout = {};
  const report = checkCompatibility(input({ tui }));
  expect(report.required.map((i) => i.endpoint)).toEqual([
    "TuiAltScreen.currentLayout.root",
  ]);

  const broken = new GoodTui();
  (
    broken.currentLayout.root.children[0] as unknown as Record<string, unknown>
  ).scrollContentLines = undefined;
  const brokenReport = checkCompatibility(input({ tui: broken }));
  expect(
    brokenReport.required.some(
      (i) =>
        i.endpoint.includes("currentLayout") &&
        i.detail.includes("scrollContentLines"),
    ),
  ).toBe(true);
});

test("reports optional hardware-cursor, immediate-render, and border APIs without disabling copy mode", () => {
  const tui = new GoodTui();
  for (const key of [
    "getShowHardwareCursor",
    "extractCursorPosition",
    "requestImmediateRender",
  ])
    Object.defineProperty(tui, key, { value: undefined, configurable: true });
  const editor: Record<string, unknown> = { ...goodEditor };
  delete editor.renderBottomBorder;
  delete editor.borderColor;
  const report = checkCompatibility(input({ tui, editor }));
  expect(report.required).toEqual([]);
  const endpoints = report.optional.map((issue) => issue.endpoint);
  expect(endpoints).toContain("TuiAltScreen.getShowHardwareCursor");
  expect(endpoints).toContain("TuiAltScreen.extractCursorPosition");
  expect(endpoints).toContain("TuiAltScreen.requestImmediateRender");
  expect(endpoints).toContain("Editor.renderBottomBorder");
  expect(endpoints).toContain("Editor.borderColor");
  const message = formatCompatibilityWarning(report);
  expect(message).toContain("incompatible with Pi 1.12.0");
  expect(message).toContain("TuiAltScreen.getShowHardwareCursor");
  expect(message).toContain("Affected features are disabled.");
  expect(checkEditorCompatibility(editor).map((i) => i.endpoint)).toEqual(
    expect.arrayContaining(["Editor.renderBottomBorder", "Editor.borderColor"]),
  );
});

test("regular mode does not flag fullscreen-only private APIs", () => {
  const tui = new GoodTui();
  tui.mode = "regular";
  const report = checkCompatibility(input({ tui }));
  expect(report.required).toEqual([]);
  expect(report.optional).toEqual([]);
});
