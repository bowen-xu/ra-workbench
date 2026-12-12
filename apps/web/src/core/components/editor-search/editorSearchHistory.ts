const MAX_HISTORY_ENTRIES = 50;

export type SearchHistoryField = "find" | "replace";

export interface EditorSearchHistory {
  readonly find: string[];
  readonly replace: string[];
  remember(field: SearchHistoryField, value: string): void;
  rememberBoth(findValue: string, replaceValue?: string): void;
}

function pushHistoryValue(list: string[], value: string): void {
  if (!value) return;
  const existingIndex = list.indexOf(value);
  if (existingIndex >= 0) list.splice(existingIndex, 1);
  list.unshift(value);
  if (list.length > MAX_HISTORY_ENTRIES) list.splice(MAX_HISTORY_ENTRIES);
}

/** Per-editor find/replace input history with deduplication and bounded length. */
export function createEditorSearchHistory(): EditorSearchHistory {
  const find: string[] = [];
  const replace: string[] = [];
  return {
    find,
    replace,
    remember(field, value) {
      pushHistoryValue(field === "find" ? find : replace, value);
    },
    rememberBoth(findValue, replaceValue) {
      pushHistoryValue(find, findValue);
      if (replaceValue !== undefined) pushHistoryValue(replace, replaceValue);
    },
  };
}

export interface HistoryCursorState {
  index: number;
  draft: string;
}

export function createHistoryCursor(): HistoryCursorState {
  return { index: -1, draft: "" };
}

export function resetHistoryCursor(cursor: HistoryCursorState): void {
  cursor.index = -1;
}

/** Step through a history list with ArrowUp (+1, older) or ArrowDown (-1, newer / draft). */
export function stepHistoryCursor(
  cursor: HistoryCursorState,
  list: readonly string[],
  currentValue: string,
  direction: "up" | "down",
): string | null {
  if (list.length === 0 && cursor.index === -1) return null;
  if (cursor.index === -1) cursor.draft = currentValue;
  const nextIndex = Math.max(-1, Math.min(list.length - 1, cursor.index + (direction === "up" ? 1 : -1)));
  if (nextIndex === cursor.index) return null;
  cursor.index = nextIndex;
  return nextIndex === -1 ? cursor.draft : (list[nextIndex] ?? "");
}
