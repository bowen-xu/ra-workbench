import { useCallback, useRef, type ChangeEvent, type CompositionEvent, type FormEvent, type KeyboardEvent, type Ref } from "react";
import { ArrowDown, ArrowUp, ChevronRight, CircleAlert, ListFilter, Replace, ReplaceAll, SearchX, X } from "lucide-react";
import { ControlHint } from "../ControlHint";
import {
  createHistoryCursor,
  resetHistoryCursor,
  stepHistoryCursor,
  type EditorSearchHistory,
  type SearchHistoryField,
} from "./editorSearchHistory";
import "./EditorSearchBar.css";

export interface EditorSearchOptionProps {
  readonly active: boolean;
  readonly onToggle: () => void;
  readonly disabled?: boolean | undefined;
}

export interface EditorSearchBarProps {
  /** Omit when an outer container (e.g. Popover) already carries role="search". */
  readonly role?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly panelRef?: Ref<HTMLDivElement> | undefined;

  readonly query: string;
  readonly onQueryChange: (value: string, options?: { readonly isComposing?: boolean }) => void;
  readonly queryInvalid?: boolean | undefined;
  readonly searchInputRef?: Ref<HTMLInputElement> | undefined;
  readonly searchInputName?: string | undefined;
  readonly searchMainField?: boolean | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly searchInputAriaLabel?: string | undefined;

  readonly caseSensitive?: EditorSearchOptionProps | undefined;
  readonly wholeWord?: EditorSearchOptionProps | undefined;
  readonly regexp?: EditorSearchOptionProps | undefined;
  readonly searchInSelection?: EditorSearchOptionProps | undefined;

  readonly statusText: string;
  readonly statusEmpty?: boolean | undefined;
  readonly canNavigate: boolean;
  readonly onFindPrevious: () => void;
  readonly onFindNext: () => void;
  readonly onClose: () => void;

  /**
   * - "enabled": shows expand toggle & replace row and allows replacement
   * - "disabled": shows disabled expand toggle (e.g. read-only text editor)
   * - "hidden": omits expand toggle & replace row entirely (e.g. read-only / locked note)
   */
  readonly replaceMode?: "enabled" | "disabled" | "hidden" | undefined;
  readonly replaceExpanded?: boolean | undefined;
  readonly onToggleReplaceExpanded?: (() => void) | undefined;
  readonly replacement?: string | undefined;
  readonly onReplacementChange?: ((value: string) => void) | undefined;
  readonly replaceInputRef?: Ref<HTMLInputElement> | undefined;
  readonly preserveCase?: EditorSearchOptionProps | undefined;
  readonly canReplaceMatches?: boolean | undefined;
  readonly onReplaceCurrent?: (() => void) | undefined;
  readonly onReplaceAll?: (() => void) | undefined;

  readonly history?: EditorSearchHistory | undefined;
}

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
}

function toAriaKeyShortcuts(shortcut: string): string {
  return shortcut.replaceAll("⌥⌘", "Alt+Meta+").replaceAll("⌘", "Meta+");
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

function isComposingKeyboardEvent(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

/** Shared engine-agnostic find & replace bar used by both text-editor (CodeMirror) and block-editor (ProseMirror). */
export function EditorSearchBar({
  role,
  ariaLabel = "查找替换",
  panelRef,
  query,
  onQueryChange,
  queryInvalid = false,
  searchInputRef,
  searchInputName,
  searchMainField = false,
  searchPlaceholder,
  searchInputAriaLabel,
  caseSensitive,
  wholeWord,
  regexp,
  searchInSelection,
  statusText,
  statusEmpty = false,
  canNavigate,
  onFindPrevious,
  onFindNext,
  onClose,
  replaceMode = "hidden",
  replaceExpanded = false,
  onToggleReplaceExpanded,
  replacement = "",
  onReplacementChange,
  replaceInputRef,
  preserveCase,
  canReplaceMatches = false,
  onReplaceCurrent,
  onReplaceAll,
  history,
}: EditorSearchBarProps): React.JSX.Element {
  const internalSearchInputRef = useRef<HTMLInputElement | null>(null);
  const internalReplaceInputRef = useRef<HTMLInputElement | null>(null);
  const historyCursorRef = useRef(createHistoryCursor());
  const lastQueryRef = useRef(query);
  lastQueryRef.current = query;
  const lastReplacementRef = useRef(replacement);
  lastReplacementRef.current = replacement;

  const setSearchInput = useCallback((node: HTMLInputElement | null) => {
    internalSearchInputRef.current = node;
    assignRef(searchInputRef, node);
  }, [searchInputRef]);

  const setReplaceInput = useCallback((node: HTMLInputElement | null) => {
    internalReplaceInputRef.current = node;
    assignRef(replaceInputRef, node);
  }, [replaceInputRef]);

  const rememberHistory = useCallback(() => {
    history?.rememberBoth(lastQueryRef.current, replaceMode !== "hidden" ? lastReplacementRef.current : undefined);
  }, [history, replaceMode]);

  const handleQueryInput = useCallback((nextValue: string, isComposing: boolean) => {
    if (nextValue === lastQueryRef.current) return;
    lastQueryRef.current = nextValue;
    resetHistoryCursor(historyCursorRef.current);
    onQueryChange(nextValue, { isComposing });
  }, [onQueryChange]);

  const handleReplacementInput = useCallback((nextValue: string) => {
    if (nextValue === lastReplacementRef.current) return;
    lastReplacementRef.current = nextValue;
    resetHistoryCursor(historyCursorRef.current);
    onReplacementChange?.(nextValue);
  }, [onReplacementChange]);

  const onSearchInput = useCallback((event: FormEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as InputEvent;
    handleQueryInput(event.currentTarget.value, Boolean(native.isComposing));
  }, [handleQueryInput]);

  const onSearchChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as InputEvent;
    handleQueryInput(event.currentTarget.value, Boolean(native.isComposing));
  }, [handleQueryInput]);

  const onSearchCompositionEnd = useCallback((event: CompositionEvent<HTMLInputElement>) => {
    const nextValue = event.currentTarget.value;
    lastQueryRef.current = nextValue;
    resetHistoryCursor(historyCursorRef.current);
    onQueryChange(nextValue, { isComposing: false });
  }, [onQueryChange]);

  const onReplaceInput = useCallback((event: FormEvent<HTMLInputElement>) => {
    handleReplacementInput(event.currentTarget.value);
  }, [handleReplacementInput]);

  const onReplaceChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    handleReplacementInput(event.currentTarget.value);
  }, [handleReplacementInput]);

  const mac = isMacPlatform();
  const mod = mac ? "⌘" : "Ctrl+";
  const alt = mac ? "⌥⌘" : "Alt+";

  const hasExpand = replaceMode !== "hidden";
  const canReplace = replaceMode === "enabled";
  const showReplace = canReplace && replaceExpanded;
  const hasScope = Boolean(searchInSelection);
  const actionCount = hasScope ? 4 : 3;
  const trimmedStatusText = statusText.trim();
  const isStatusIcon = Boolean(queryInvalid || statusEmpty || (query.length > 0 && trimmedStatusText === "无结果"));
  const hasStatus = Boolean(
    trimmedStatusText
    && (isStatusIcon || query.length > 0 || trimmedStatusText !== "无结果"),
  );

  const handleFindPrevious = useCallback(() => {
    rememberHistory();
    onFindPrevious();
  }, [onFindPrevious, rememberHistory]);

  const handleFindNext = useCallback(() => {
    rememberHistory();
    onFindNext();
  }, [onFindNext, rememberHistory]);

  const handleClose = useCallback(() => {
    rememberHistory();
    onClose();
  }, [onClose, rememberHistory]);

  const handleReplaceCurrent = useCallback(() => {
    if (!canReplace || !canReplaceMatches) return;
    rememberHistory();
    onReplaceCurrent?.();
  }, [canReplace, canReplaceMatches, onReplaceCurrent, rememberHistory]);

  const handleReplaceAll = useCallback(() => {
    if (!canReplace || !canReplaceMatches) return;
    rememberHistory();
    onReplaceAll?.();
  }, [canReplace, canReplaceMatches, onReplaceAll, rememberHistory]);

  const handlePanelKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposingKeyboardEvent(event)) return;
    const key = event.key.toLowerCase();
    const altModifier = mac ? event.metaKey : true;

    if (event.altKey && altModifier) {
      const optionMap: Partial<Record<string, EditorSearchOptionProps | undefined>> = {
        c: caseSensitive,
        w: wholeWord,
        r: regexp,
        p: showReplace ? preserveCase : undefined,
        l: searchInSelection,
      };
      const option = optionMap[key];
      if (option && !option.disabled) {
        event.preventDefault();
        event.stopPropagation();
        option.onToggle();
        return;
      }
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleClose();
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      if (event.target === internalReplaceInputRef.current && !event.shiftKey) {
        if (event.metaKey || event.ctrlKey) handleReplaceAll();
        else handleReplaceCurrent();
      } else if (event.shiftKey) {
        handleFindPrevious();
      } else {
        handleFindNext();
      }
      return;
    }

    if (
      history
      && (event.key === "ArrowUp" || event.key === "ArrowDown")
      && (event.target === internalSearchInputRef.current || event.target === internalReplaceInputRef.current)
    ) {
      const field: SearchHistoryField = event.target === internalSearchInputRef.current ? "find" : "replace";
      const list = field === "find" ? history.find : history.replace;
      const currentValue = field === "find" ? lastQueryRef.current : lastReplacementRef.current;
      event.preventDefault();
      const nextValue = stepHistoryCursor(historyCursorRef.current, list, currentValue, event.key === "ArrowUp" ? "up" : "down");
      if (nextValue === null) return;
      if (field === "find") {
        lastQueryRef.current = nextValue;
        onQueryChange(nextValue, { isComposing: false });
      } else {
        lastReplacementRef.current = nextValue;
        onReplacementChange?.(nextValue);
      }
    }
  }, [
    caseSensitive,
    handleClose,
    handleFindNext,
    handleFindPrevious,
    handleReplaceAll,
    handleReplaceCurrent,
    history,
    mac,
    onQueryChange,
    onReplacementChange,
    preserveCase,
    regexp,
    searchInSelection,
    showReplace,
    wholeWord,
  ]);

  const handleFieldFocus = useCallback(() => {
    resetHistoryCursor(historyCursorRef.current);
  }, []);

  const searchInputExtras = searchMainField ? { "main-field": "true" } : {};

  return (
    <div
      ref={panelRef}
      className="editor-search-bar"
      role={role}
      aria-label={role ? ariaLabel : undefined}
      data-has-expand={hasExpand ? "true" : "false"}
      data-has-scope={hasScope ? "true" : "false"}
      data-has-status={hasStatus ? "true" : "false"}
      style={{ ["--editor-search-action-count" as string]: actionCount }}
      onKeyDown={handlePanelKeyDown}
    >
      {hasExpand && (
        <ControlHint content={showReplace ? "收起替换" : "展开替换"}>
          <button
            type="button"
            className="editor-search-expand"
            aria-label={showReplace ? "收起替换" : "展开替换"}
            aria-expanded={showReplace}
            disabled={!canReplace}
            onClick={() => { if (canReplace) onToggleReplaceExpanded?.(); }}
          >
            <span className="editor-search-icon" aria-hidden="true">
              <ChevronRight size="1em" strokeWidth={1.6} />
            </span>
          </button>
        </ControlHint>
      )}

      <div className="editor-search-find-row">
        <div className="editor-search-field">
          <input
            ref={setSearchInput}
            type="text"
            name={searchInputName}
            autoComplete="off"
            aria-label={searchInputAriaLabel ?? "查找内容"}
            aria-invalid={queryInvalid ? "true" : "false"}
            placeholder={searchPlaceholder ?? (history ? "查找（↑↓ 查看历史）" : "查找")}
            value={query}
            onInput={onSearchInput}
            onChange={onSearchChange}
            onCompositionEnd={onSearchCompositionEnd}
            onFocus={handleFieldFocus}
            {...searchInputExtras}
          />
          {caseSensitive && (
            <ControlHint content="区分大小写" shortcut={`${alt}C`}>
              <button
                type="button"
                aria-label="区分大小写"
                aria-pressed={caseSensitive.active}
                aria-keyshortcuts={toAriaKeyShortcuts(`${alt}C`)}
                disabled={caseSensitive.disabled}
                onClick={caseSensitive.onToggle}
              >
                Aa
              </button>
            </ControlHint>
          )}
          {wholeWord && (
            <ControlHint content="全词匹配" shortcut={`${alt}W`}>
              <button
                type="button"
                className="editor-search-whole-word"
                aria-label="全词匹配"
                aria-pressed={wholeWord.active}
                aria-keyshortcuts={toAriaKeyShortcuts(`${alt}W`)}
                disabled={wholeWord.disabled}
                onClick={wholeWord.onToggle}
              >
                ab
              </button>
            </ControlHint>
          )}
          {regexp && (
            <ControlHint content="正则表达式" shortcut={`${alt}R`}>
              <button
                type="button"
                aria-label="正则表达式"
                aria-pressed={regexp.active}
                aria-keyshortcuts={toAriaKeyShortcuts(`${alt}R`)}
                disabled={regexp.disabled}
                onClick={regexp.onToggle}
              >
                .*
              </button>
            </ControlHint>
          )}
        </div>

        <ControlHint content={hasStatus && isStatusIcon ? statusText : undefined}>
          <span
            className="editor-search-status"
            role="status"
            aria-live="polite"
            aria-label={hasStatus && isStatusIcon ? statusText : undefined}
            data-empty={isStatusIcon ? "true" : "false"}
            data-status-mode={isStatusIcon ? "icon" : "text"}
            hidden={!hasStatus}
          >
            {hasStatus ? (
              isStatusIcon ? (
                <span className="editor-search-icon" aria-hidden="true">
                  {queryInvalid
                    ? <CircleAlert size="1em" strokeWidth={1.6} />
                    : <SearchX size="1em" strokeWidth={1.6} />}
                </span>
              ) : statusText
            ) : null}
          </span>
        </ControlHint>

        <ControlHint content="上一项" shortcut="Shift+Enter">
          <button
            type="button"
            aria-label="上一项"
            aria-keyshortcuts="Shift+Enter"
            disabled={!canNavigate}
            onClick={handleFindPrevious}
          >
            <span className="editor-search-icon" aria-hidden="true">
              <ArrowUp size="1em" strokeWidth={1.6} />
            </span>
          </button>
        </ControlHint>

        <ControlHint content="下一项" shortcut="Enter">
          <button
            type="button"
            aria-label="下一项"
            aria-keyshortcuts="Enter"
            disabled={!canNavigate}
            onClick={handleFindNext}
          >
            <span className="editor-search-icon" aria-hidden="true">
              <ArrowDown size="1em" strokeWidth={1.6} />
            </span>
          </button>
        </ControlHint>

        {searchInSelection && (
          <ControlHint content="在选区中查找" shortcut={`${alt}L`}>
            <button
              type="button"
              aria-label="在选区中查找"
              aria-pressed={searchInSelection.active}
              aria-keyshortcuts={toAriaKeyShortcuts(`${alt}L`)}
              disabled={searchInSelection.disabled}
              onClick={searchInSelection.onToggle}
            >
              <span className="editor-search-icon" aria-hidden="true">
                <ListFilter size="1em" strokeWidth={1.6} />
              </span>
            </button>
          </ControlHint>
        )}

        <ControlHint content="关闭查找" shortcut="Escape">
          <button
            type="button"
            aria-label="关闭查找"
            aria-keyshortcuts="Escape"
            onClick={handleClose}
          >
            <span className="editor-search-icon" aria-hidden="true">
              <X size="1em" strokeWidth={1.6} />
            </span>
          </button>
        </ControlHint>
      </div>

      {hasExpand && (
        <div className="editor-search-replace-row" hidden={!showReplace}>
          <div className="editor-search-field">
            <input
              ref={setReplaceInput}
              type="text"
              autoComplete="off"
              aria-label="替换为"
              placeholder="替换为"
              value={replacement}
              onInput={onReplaceInput}
              onChange={onReplaceChange}
              onFocus={handleFieldFocus}
            />
            {preserveCase && (
              <ControlHint content="保留大小写" shortcut={`${alt}P`}>
                <button
                  type="button"
                  aria-label="保留大小写"
                  aria-pressed={preserveCase.active}
                  aria-keyshortcuts={toAriaKeyShortcuts(`${alt}P`)}
                  disabled={preserveCase.disabled}
                  onClick={preserveCase.onToggle}
                >
                  AB
                </button>
              </ControlHint>
            )}
          </div>
          <div className="editor-search-replace-actions">
            <ControlHint content="替换" shortcut="Enter">
              <button
                type="button"
                aria-label="替换"
                aria-keyshortcuts="Enter"
                disabled={!canReplace || !canReplaceMatches}
                onClick={handleReplaceCurrent}
              >
                <span className="editor-search-icon" aria-hidden="true">
                  <Replace size="1em" strokeWidth={1.6} />
                </span>
              </button>
            </ControlHint>
            <ControlHint content="全部替换" shortcut={`${mod}Enter`}>
              <button
                type="button"
                aria-label="全部替换"
                aria-keyshortcuts={toAriaKeyShortcuts(`${mod}Enter`)}
                disabled={!canReplace || !canReplaceMatches}
                onClick={handleReplaceAll}
              >
                <span className="editor-search-icon" aria-hidden="true">
                  <ReplaceAll size="1em" strokeWidth={1.6} />
                </span>
              </button>
            </ControlHint>
          </div>
        </div>
      )}
    </div>
  );
}
