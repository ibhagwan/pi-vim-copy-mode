/** Bottom-left prompt-editor border label, matching pi-vim-editor's placement. */

import { Editor, visibleWidth } from "@earendil-works/pi-tui";

export type BorderEditor = {
  borderColor?: (text: string) => string;
  renderBottomBorder?: (width: number, hidden: number) => string;
};

/** Render Pi's raw bottom border with `label` inserted after the first dash. */
export function bottomBorderWithLabel(
  editor: BorderEditor,
  width: number,
  hidden: number,
  label: string,
): string | undefined {
  const color = editor.borderColor;
  if (typeof color !== "function") return undefined;
  let line: string;
  try {
    const raw = Reflect.get(Editor.prototype, "renderBottomBorder");
    if (typeof raw !== "function") return undefined;
    line = Reflect.apply(raw, editor, [width, hidden]) as string;
  } catch {
    return undefined;
  }
  const parts = color("\0").split("\0");
  if (parts.length < 2) return line;
  const [open, close] = parts;
  const size = visibleWidth(label);
  const suffix = `${"─".repeat(size)}${close}`;
  if (!line.endsWith(suffix) || visibleWidth(line) < size + 4) return line;
  const rest = line.slice(0, line.length - suffix.length);
  if (!rest.startsWith(`${open}─`)) return line;
  return `${color("─")}${label}${open}${rest.slice(open.length + 1)}${close}`;
}
