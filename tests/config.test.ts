import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_ENTER_KEY,
  ENTER_ACTION,
  loadEntryKeys,
  parseEntryKeys,
} from "../src/config.ts";

test("defaults to alt+v when the action is absent", () => {
  expect(DEFAULT_ENTER_KEY).toBe("alt+v");
  expect(ENTER_ACTION).toBe("copy-mode.enter");
  expect(parseEntryKeys({})).toBeUndefined();
  expect(loadEntryKeys("/no/such/agent-dir")).toEqual(["alt+v"]);
});

test("reads one key or an array for copy-mode.enter", () => {
  expect(parseEntryKeys({ [ENTER_ACTION]: "ctrl+shift+v" })).toEqual([
    "ctrl+shift+v",
  ]);
  expect(parseEntryKeys({ [ENTER_ACTION]: ["alt+v", "ctrl+shift+v"] })).toEqual(
    ["alt+v", "ctrl+shift+v"],
  );
  expect(parseEntryKeys({ "other.action": "ctrl+x" })).toBeUndefined();
});

test("an explicit empty array disables the action", () => {
  expect(parseEntryKeys({ [ENTER_ACTION]: [] })).toEqual([]);
});

test.each([
  [null],
  [[]],
  ["nope"],
  [{ [ENTER_ACTION]: "" }],
  [{ [ENTER_ACTION]: "  " }],
  [{ [ENTER_ACTION]: 42 }],
  [{ [ENTER_ACTION]: ["alt+v", 3] }],
  [{ [ENTER_ACTION]: ["alt+v", ""] }],
])("invalid config or binding value returns undefined: %j", (config) => {
  expect(parseEntryKeys(config)).toBeUndefined();
});

test("loads from <agent-dir>/keybindings.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-vim-copy-mode-"));
  try {
    writeFileSync(
      join(dir, "keybindings.json"),
      JSON.stringify({ [ENTER_ACTION]: "ctrl+alt+v" }),
    );
    expect(loadEntryKeys(dir)).toEqual(["ctrl+alt+v"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing file uses the default quietly", () => {
  const notes: string[] = [];
  expect(
    loadEntryKeys("/definitely/missing/agent-dir", {
      notify: (message) => notes.push(message),
    }),
  ).toEqual(["alt+v"]);
  expect(notes).toEqual([]);
});

test("malformed JSON warns and falls back to default", () => {
  const notes: string[] = [];
  expect(
    loadEntryKeys("/virtual", {
      readFile: () => "{not json",
      notify: (message) => notes.push(message),
    }),
  ).toEqual(["alt+v"]);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain("pi-vim-copy-mode");
  expect(notes[0]).toContain("keybindings.json");
});

test("non-object JSON warns and falls back", () => {
  const notes: string[] = [];
  expect(
    loadEntryKeys("/virtual", {
      readFile: () => "[]",
      notify: (message) => notes.push(message),
    }),
  ).toEqual(["alt+v"]);
  expect(notes[0]).toContain("expected a JSON object");
});

test("invalid action value warns and falls back to default", () => {
  const notes: string[] = [];
  expect(
    loadEntryKeys("/virtual", {
      readFile: () => JSON.stringify({ [ENTER_ACTION]: 3 }),
      notify: (message) => notes.push(message),
    }),
  ).toEqual(["alt+v"]);
  expect(notes[0]).toContain(ENTER_ACTION);
});

test("explicit empty array disables without warnings", () => {
  const notes: string[] = [];
  expect(
    loadEntryKeys("/virtual", {
      readFile: () => JSON.stringify({ [ENTER_ACTION]: [] }),
      notify: (message) => notes.push(message),
    }),
  ).toEqual([]);
  expect(notes).toEqual([]);
});

test("reads the path passed in, stripping a UTF-8 BOM", () => {
  let seen = "";
  expect(
    loadEntryKeys("/some/agent", {
      readFile: (path) => {
        seen = path;
        return `\uFEFF${JSON.stringify({ [ENTER_ACTION]: "alt+z" })}`;
      },
    }),
  ).toEqual(["alt+z"]);
  expect(seen).toBe("/some/agent/keybindings.json");
});
