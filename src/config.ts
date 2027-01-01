/** Keybinding configuration: one action, `copy-mode.enter`, in Pi's keybindings.json. */

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_ENTER_KEY = "alt+v";
export const ENTER_ACTION = "copy-mode.enter";

/**
 * Parse the entry keys for `action` out of an already-parsed keybindings
 * object. Returns undefined when the action is absent or its value is invalid;
 * an explicit empty array returns [] (entry disabled).
 */
export function parseEntryKeys(
  config: unknown,
  action = ENTER_ACTION,
): string[] | undefined {
  if (typeof config !== "object" || config === null || Array.isArray(config))
    return undefined;
  if (!Object.hasOwn(config, action)) return undefined;
  const value = (config as Record<string, unknown>)[action];
  if (typeof value === "string") {
    const key = value.trim();
    return key ? [key] : undefined;
  }
  if (!Array.isArray(value)) return undefined;
  if (value.length === 0) return [];
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") return undefined;
    keys.push(item.trim());
  }
  return keys;
}

export type LoadEntryKeysOptions = {
  notify?: (message: string) => void;
  /** Test seam; defaults to readFileSync(path, "utf8"). */
  readFile?: (path: string) => string;
};

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/**
 * Read `<agentDir>/keybindings.json`. Missing file or absent action means the
 * default alt+v; malformed config warns once and falls back to the default.
 */
export function loadEntryKeys(
  agentDir: string,
  options: LoadEntryKeysOptions = {},
): string[] {
  const path = join(agentDir, "keybindings.json");
  let raw: string;
  try {
    raw = (options.readFile ?? ((p) => readFileSync(p, "utf8")))(path);
  } catch (error) {
    if (isEnoent(error)) return [DEFAULT_ENTER_KEY];
    options.notify?.(
      `pi-vim-copy-mode: Couldn't read ${path}: ${error instanceof Error ? error.message : String(error)}; using ${DEFAULT_ENTER_KEY}.`,
    );
    return [DEFAULT_ENTER_KEY];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (error) {
    options.notify?.(
      `pi-vim-copy-mode: Invalid keybindings.json: ${error instanceof Error ? error.message : String(error)}; using ${DEFAULT_ENTER_KEY}.`,
    );
    return [DEFAULT_ENTER_KEY];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    options.notify?.(
      `pi-vim-copy-mode: Invalid keybindings.json: expected a JSON object; using ${DEFAULT_ENTER_KEY}.`,
    );
    return [DEFAULT_ENTER_KEY];
  }
  if (!Object.hasOwn(parsed, ENTER_ACTION)) return [DEFAULT_ENTER_KEY];
  const keys = parseEntryKeys(parsed);
  if (keys === undefined) {
    options.notify?.(
      `pi-vim-copy-mode: Invalid keybinding for ${ENTER_ACTION}; using ${DEFAULT_ENTER_KEY}.`,
    );
    return [DEFAULT_ENTER_KEY];
  }
  return keys;
}
