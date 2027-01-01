/**
 * Validated adapter over Pi's private fullscreen transcript surface.
 * All access to TuiAltScreen internals lives here and fails closed.
 */

import { stripTerminalSequences } from "@earendil-works/pi-tui";

export type Rect = { x: number; y: number; width: number; height: number };

export type ScrollViewLike = {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  scrollTo(row: number, options?: { disableFollow?: boolean }): void;
};

export type LayoutBoxLike = {
  readonly rect: Rect;
  readonly clip: Rect;
  readonly children?: readonly LayoutBoxLike[];
  readonly scrollView?: ScrollViewLike;
  readonly scrollContentLines?: readonly string[];
};

export type LayoutLike = {
  readonly root?: LayoutBoxLike;
  readonly primaryScrollView?: ScrollViewLike;
};

export type TranscriptBox = {
  readonly box: LayoutBoxLike;
  readonly scrollView: ScrollViewLike;
  readonly lines: readonly string[];
};

export type TranscriptView = {
  readonly styled: readonly string[];
  readonly lines: readonly string[];
  readonly scrollTop: number;
  readonly viewportHeight: number;
  scrollTo(row: number): void;
};

export type TranscriptError =
  "regular" | "unsupported" | "empty" | "unavailable";

export type TranscriptRead =
  | { view: TranscriptView; error?: undefined }
  | { error: TranscriptError; view?: undefined };

const plainCache = new WeakMap<readonly string[], readonly string[]>();

/** Strip ANSI and trailing spaces/tabs from rendered transcript rows. */
export function plainLines(styled: readonly string[]): readonly string[] {
  const cached = plainCache.get(styled);
  if (cached) return cached;
  const plain = styled.map((line) =>
    stripTerminalSequences(line).replace(/[ \t]+$/u, ""),
  );
  plainCache.set(styled, plain);
  return plain;
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRect(value: unknown): value is Rect {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.width) &&
    isFiniteNumber(value.height) &&
    value.width >= 0 &&
    value.height >= 0
  );
}

function isScrollView(value: unknown): value is ScrollViewLike {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.scrollTop) &&
    isFiniteNumber(value.viewportHeight) &&
    value.viewportHeight >= 0 &&
    typeof value.scrollTo === "function"
  );
}

function isBoxShallow(value: unknown): value is LayoutBoxLike {
  if (!isRecord(value)) return false;
  if (!isRect(value.rect) || !isRect(value.clip)) return false;
  if (value.children !== undefined && !Array.isArray(value.children))
    return false;
  if (value.scrollView !== undefined && !isScrollView(value.scrollView))
    return false;
  if (
    value.scrollContentLines !== undefined &&
    (!Array.isArray(value.scrollContentLines) ||
      !value.scrollContentLines.every((line) => typeof line === "string"))
  )
    return false;
  return true;
}

function collectBoxes(
  node: unknown,
  out: LayoutBoxLike[],
  ancestors = new Set<object>(),
): boolean {
  if (!isBoxShallow(node) || !isRecord(node)) return false;
  if (ancestors.has(node)) return false;
  out.push(node);
  ancestors.add(node);
  const children = node.children ?? [];
  for (const child of children) {
    if (!collectBoxes(child, out, ancestors)) return false;
  }
  ancestors.delete(node);
  return true;
}

/** Locate the primary transcript scroll box, or undefined if the layout is unusable. */
export function findTranscriptBox(layout: unknown): TranscriptBox | undefined {
  if (!isRecord(layout)) return undefined;
  const primaryRaw = layout.primaryScrollView;
  if (primaryRaw !== undefined && !isScrollView(primaryRaw)) return undefined;
  const root = layout.root;
  if (root === undefined) return undefined;
  const boxes: LayoutBoxLike[] = [];
  if (!collectBoxes(root, boxes)) return undefined;
  const candidates = boxes.filter(
    (
      box,
    ): box is LayoutBoxLike & {
      scrollView: ScrollViewLike;
      scrollContentLines: readonly string[];
    } =>
      isScrollView(box.scrollView) &&
      Array.isArray(box.scrollContentLines) &&
      box.scrollContentLines.every((line) => typeof line === "string"),
  );
  if (primaryRaw !== undefined) {
    const match = candidates.find((box) => box.scrollView === primaryRaw);
    if (!match) return undefined;
    return {
      box: match,
      scrollView: match.scrollView,
      lines: match.scrollContentLines,
    };
  }
  const first = candidates[0];
  if (!first) return undefined;
  return {
    box: first,
    scrollView: first.scrollView,
    lines: first.scrollContentLines,
  };
}

function viewportOf(box: LayoutBoxLike): Rect {
  const x = Math.max(box.rect.x, box.clip.x);
  const y = Math.max(box.rect.y, box.clip.y);
  return {
    x,
    y,
    width: Math.max(
      0,
      Math.min(box.rect.x + box.rect.width, box.clip.x + box.clip.width) - x,
    ),
    height: Math.max(
      0,
      Math.min(box.rect.y + box.rect.height, box.clip.y + box.clip.height) - y,
    ),
  };
}

/** Read the current fullscreen transcript, or explain why it isn't available. */
export function readTranscript(tui: unknown): TranscriptRead {
  if (!isRecord(tui)) return { error: "unsupported" };
  const mode = tui.mode;
  if (mode === "regular") return { error: "regular" };
  if (mode !== "fullscreen") return { error: "unsupported" };
  const layout = tui.currentLayout;
  const found = findTranscriptBox(layout);
  if (!found) return { error: "unsupported" };
  const viewport = viewportOf(found.box);
  if (viewport.width <= 0 || viewport.height <= 0)
    return { error: "unsupported" };
  if (found.lines.length === 0) return { error: "empty" };
  const styled = found.lines;
  const lines = plainLines(styled);
  const { scrollView } = found;
  const view: TranscriptView = {
    styled,
    lines,
    get scrollTop() {
      return scrollView.scrollTop;
    },
    get viewportHeight() {
      return scrollView.viewportHeight;
    },
    scrollTo(row) {
      scrollView.scrollTo(row, { disableFollow: true });
    },
  };
  return { view };
}
