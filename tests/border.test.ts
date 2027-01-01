import { expect, test } from "bun:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import {
  borderWithLabel,
  INDICATOR_POSITIONS,
  indicatorPlacement,
  indicatorPosition,
} from "../src/border.ts";

const color = (text: string) => `\x1b[36m${text}\x1b[39m`;
const editor = { borderColor: color };
const label = " COPY MODE · NORMAL ";

test("reads vimCopyMode.indicator with pi-vim-editor's values and default", () => {
  expect(INDICATOR_POSITIONS).toEqual([
    "bottom-right",
    "bottom-left",
    "top-right",
    "top-left",
    "none",
  ]);
  expect(indicatorPosition(undefined)).toBe("bottom-right");
  expect(indicatorPosition({})).toBe("bottom-right");
  expect(indicatorPosition({ vimEditor: { indicator: "top-left" } })).toBe(
    "bottom-right",
  );
  for (const position of INDICATOR_POSITIONS)
    expect(indicatorPosition({ vimCopyMode: { indicator: position } })).toBe(
      position,
    );
  expect(indicatorPosition({ vimCopyMode: { indicator: "nowhere" } })).toBe(
    "bottom-right",
  );
});

test("splits indicator positions into border side and alignment", () => {
  expect(indicatorPlacement("bottom-right")).toEqual({
    side: "bottom",
    align: "right",
  });
  expect(indicatorPlacement("bottom-left")).toEqual({
    side: "bottom",
    align: "left",
  });
  expect(indicatorPlacement("top-right")).toEqual({
    side: "top",
    align: "right",
  });
  expect(indicatorPlacement("top-left")).toEqual({
    side: "top",
    align: "left",
  });
});

test("places the label in every corner while preserving width and scroll indicator", () => {
  for (const [side, align] of [
    ["bottom", "left"],
    ["bottom", "right"],
    ["top", "left"],
    ["top", "right"],
  ] as const) {
    const line = borderWithLabel(editor, side, align, 60, 0, label);
    if (!line) throw new Error("expected a labeled border");
    const plain = stripTerminalSequences(line);
    expect(visibleWidth(line)).toBe(60);
    if (align === "left") {
      expect(plain.startsWith("─ COPY MODE · NORMAL ─")).toBe(true);
    } else {
      expect(plain.endsWith(" COPY MODE · NORMAL ─")).toBe(true);
    }
  }
  const withScroll = borderWithLabel(editor, "top", "right", 60, 3, label);
  if (!withScroll) throw new Error("expected a labeled scroll border");
  const scrollPlain = stripTerminalSequences(withScroll);
  expect(visibleWidth(withScroll)).toBe(60);
  expect(scrollPlain).toContain("↑ 3 more");
  expect(scrollPlain.endsWith(" COPY MODE · NORMAL ─")).toBe(true);
});

test("falls back to the raw border when the label cannot fit", () => {
  const narrow = borderWithLabel(editor, "bottom", "left", 12, 0, label);
  if (!narrow) throw new Error("expected a border line");
  expect(visibleWidth(narrow)).toBe(12);
  expect(stripTerminalSequences(narrow)).not.toContain("COPY MODE");
});
