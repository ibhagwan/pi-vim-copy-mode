/** Prompt-editor border label, matching pi-vim-editor's placement rules. */

import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { Editor, visibleWidth } from "@earendil-works/pi-tui";

export const INDICATOR_POSITIONS = [
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
  "none",
] as const;

export type IndicatorPosition = (typeof INDICATOR_POSITIONS)[number];

export type BorderEditor = {
  borderColor?: (text: string) => string;
  renderTopBorder?: (width: number, hidden: number) => string;
  renderBottomBorder?: (width: number, hidden: number) => string;
};

export type BorderSide = "top" | "bottom";
export type BorderAlign = "left" | "right";

/** `vimCopyMode.indicator` from Pi's settings, or the default bottom-right. */
export function indicatorPosition(settings: unknown): IndicatorPosition {
  const value = (settings as { vimCopyMode?: { indicator?: unknown } })
    ?.vimCopyMode?.indicator;
  return (
    INDICATOR_POSITIONS.find((position) => position === value) ?? "bottom-right"
  );
}

/** Split an indicator position into the border side and alignment. */
export function indicatorPlacement(
  position: Exclude<IndicatorPosition, "none">,
): {
  side: BorderSide;
  align: BorderAlign;
} {
  return {
    side: position.startsWith("top") ? "top" : "bottom",
    align: position.endsWith("left") ? "left" : "right",
  };
}

function rawBorder(
  editor: BorderEditor,
  side: BorderSide,
  width: number,
  hidden: number,
): string | undefined {
  try {
    const method =
      side === "top"
        ? (Reflect.get(CustomEditor.prototype, "renderTopBorder") ??
          Reflect.get(Editor.prototype, "renderTopBorder"))
        : Reflect.get(Editor.prototype, "renderBottomBorder");
    if (typeof method !== "function") return undefined;
    return Reflect.apply(method, editor, [width, hidden]) as string;
  } catch {
    return undefined;
  }
}

/**
 * Insert `label` into a rendered border line the same way pi-vim-editor does:
 * after the first dash on the left, or before the last dash on the right.
 */
function labeled(
  line: string,
  color: (text: string) => string,
  label: string,
  align: BorderAlign,
): string {
  const parts = color("\0").split("\0");
  if (parts.length < 2) return line;
  const [open, close] = parts;
  const size = visibleWidth(label);
  const left = align === "left";
  const suffix = `${"─".repeat(left ? size : size + 1)}${close}`;
  if (!line.endsWith(suffix) || visibleWidth(line) < size + 4) return line;
  const rest = line.slice(0, line.length - suffix.length);
  if (!left) return `${rest}${close}${label}${color("─")}`;
  if (!rest.startsWith(`${open}─`)) return line;
  return `${color("─")}${label}${open}${rest.slice(open.length + 1)}${close}`;
}

/** Render a raw top/bottom border with `label` inserted at the chosen corner. */
export function borderWithLabel(
  editor: BorderEditor,
  side: BorderSide,
  align: BorderAlign,
  width: number,
  hidden: number,
  label: string,
): string | undefined {
  const color = editor.borderColor;
  if (typeof color !== "function") return undefined;
  const line = rawBorder(editor, side, width, hidden);
  if (line === undefined) return undefined;
  return labeled(line, color, label, align);
}
