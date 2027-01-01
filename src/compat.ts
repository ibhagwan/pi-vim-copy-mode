/** Compatibility checks for the upstream Pi APIs copy mode depends on. */

import { Editor } from "@earendil-works/pi-tui";
import { transcriptCompatibilityIssue } from "./transcript.js";

export const SUPPORTED_PI_RANGE = ">=1.8.0 <2.0.0";

export type CompatibilityIssue = {
  endpoint: string;
  detail: string;
  required: boolean;
};

export type CompatibilityReport = {
  piVersion: string;
  supportedRange: string;
  required: CompatibilityIssue[];
  optional: CompatibilityIssue[];
};

export type CompatibilityInput = {
  piVersion: string;
  tui?: unknown;
  ui?: unknown;
  editor?: unknown;
};

const isRecord = (value: unknown): value is Record<PropertyKey, unknown> =>
  typeof value === "object" && value !== null;

const hasMethod = (value: unknown, key: PropertyKey): boolean =>
  isRecord(value) && typeof value[key] === "function";

export function checkPiVersion(
  piVersion: string,
): CompatibilityIssue | undefined {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(piVersion.trim());
  if (!match) {
    return {
      endpoint: "Pi.version",
      detail: `unrecognized version "${piVersion}" (supported ${SUPPORTED_PI_RANGE})`,
      required: true,
    };
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 1 && minor >= 8) return undefined;
  return {
    endpoint: "Pi.version",
    detail: `Pi ${piVersion} is outside ${SUPPORTED_PI_RANGE}`,
    required: true,
  };
}

export function checkEditorCompatibility(
  editor: unknown,
): CompatibilityIssue[] {
  if (!isRecord(editor)) return [];
  const issues: CompatibilityIssue[] = [];
  if (!hasMethod(editor, "renderTopBorder"))
    issues.push({
      endpoint: "Editor.renderTopBorder",
      detail: "border label disabled",
      required: false,
    });
  if (!hasMethod(editor, "renderBottomBorder"))
    issues.push({
      endpoint: "Editor.renderBottomBorder",
      detail: "border label disabled",
      required: false,
    });
  if (!hasMethod(editor, "borderColor"))
    issues.push({
      endpoint: "Editor.borderColor",
      detail: "border label disabled",
      required: false,
    });
  if (typeof Reflect.get(Editor.prototype, "renderBottomBorder") !== "function")
    issues.push({
      endpoint: "Editor.prototype.renderBottomBorder",
      detail: "border label disabled",
      required: false,
    });
  if (!Object.isExtensible(editor))
    issues.push({
      endpoint: "Editor.capturesViewportInput",
      detail: "viewport key capture unavailable",
      required: false,
    });
  return issues;
}

export function checkCompatibility(
  input: CompatibilityInput,
): CompatibilityReport {
  const required: CompatibilityIssue[] = [];
  const optional: CompatibilityIssue[] = [];
  const require = (endpoint: string, detail: string) =>
    required.push({ endpoint, detail, required: true });
  const optionally = (endpoint: string, detail: string) =>
    optional.push({ endpoint, detail, required: false });

  const versionIssue = checkPiVersion(input.piVersion);
  if (versionIssue) required.push(versionIssue);

  if (!isRecord(input.ui))
    require("ExtensionUIContext", "UI context is missing");
  else {
    if (!hasMethod(input.ui, "onTerminalInput"))
      require("ExtensionUIContext.onTerminalInput", "raw terminal input API is missing");
    if (!hasMethod(input.ui, "setWidget"))
      require("ExtensionUIContext.setWidget", "TUI capture API is missing");
  }

  if (!isRecord(input.tui)) require("TuiAltScreen", "TUI reference is missing");
  else {
    const tui = input.tui;
    if (typeof tui.mode !== "string")
      require("TuiAltScreen.mode", "TUI mode property is missing");
    else if (tui.mode === "fullscreen") {
      if (!hasMethod(tui, "getFocusedComponent"))
        require("TuiAltScreen.getFocusedComponent", "focused component lookup API is missing");
      if (!hasMethod(tui, "hasOverlay"))
        require("TuiAltScreen.hasOverlay", "overlay inspection API is missing");
      const proto = Object.getPrototypeOf(tui) as object | null;
      if (!proto || typeof Reflect.get(proto, "applySelection") !== "function")
        require("TuiAltScreen.prototype.applySelection", "transcript decoration hook is missing");
      if (!hasMethod(tui, "getShowHardwareCursor"))
        optionally(
          "TuiAltScreen.getShowHardwareCursor",
          "hardware cursor disabled (using software cursor)",
        );
      if (!hasMethod(tui, "extractCursorPosition"))
        optionally(
          "TuiAltScreen.extractCursorPosition",
          "hardware cursor disabled (using software cursor)",
        );
      if (!hasMethod(tui, "requestImmediateRender"))
        optionally(
          "TuiAltScreen.requestImmediateRender",
          "falling back to throttled requestRender",
        );
      if ("currentLayout" in tui && tui.currentLayout !== undefined) {
        const issue = transcriptCompatibilityIssue(tui);
        if (issue) require(issue.endpoint, issue.detail);
      }
    }
  }

  optional.push(...checkEditorCompatibility(input.editor));

  return {
    piVersion: input.piVersion,
    supportedRange: SUPPORTED_PI_RANGE,
    required,
    optional,
  };
}

export function formatCompatibilityWarning(
  report: CompatibilityReport,
): string | undefined {
  if (report.required.length === 0 && report.optional.length === 0)
    return undefined;
  const names = (issues: CompatibilityIssue[]) =>
    [...new Set(issues.map((issue) => issue.endpoint))].join(", ");
  if (report.required.length > 0) {
    const extra =
      report.optional.length > 0
        ? `; optional APIs also changed (${names(report.optional)})`
        : "";
    return `pi-vim-copy-mode is incompatible with Pi ${report.piVersion} (supported ${report.supportedRange}): upstream API changed or is missing (${names(report.required)}${extra}). Copy mode is disabled.`;
  }
  return `pi-vim-copy-mode is incompatible with Pi ${report.piVersion} (supported ${report.supportedRange}): upstream API changed or is missing (${names(report.optional)}). Affected features are disabled.`;
}
