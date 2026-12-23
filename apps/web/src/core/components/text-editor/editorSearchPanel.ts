import "./EditorSearchPanel.css";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { closeSearchPanel, getSearchQuery, replaceAll, replaceNext, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorSelection } from "@codemirror/state";
import { EditorView, type Panel } from "@codemirror/view";
import { EditorSearchBar } from "../editor-search/EditorSearchBar";
import { createEditorSearchHistory, type EditorSearchHistory } from "../editor-search/editorSearchHistory";
import {
  collectSearchMatches,
  editorSearchScope,
  findIncrementalMatch,
  findSteppedMatch,
  inSearchScope,
  preserveReplacementCase,
  replacementFor,
  setSearchScope,
  type SearchRange,
} from "./editorSearchBehavior";

const histories = new WeakMap<EditorView, EditorSearchHistory>();

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
}

export function createEditorSearchPanel(view: EditorView): Panel {
  const dom = document.createElement("div");
  dom.className = "text-search-panel";
  const root = createRoot(dom);

  const history = histories.get(view) ?? createEditorSearchHistory();
  histories.set(view, history);

  const initialQuery = getSearchQuery(view.state);
  let searchText = initialQuery.search;
  let replaceText = initialQuery.replace;
  let caseSensitive = initialQuery.caseSensitive;
  let wholeWord = initialQuery.wholeWord;
  let regexp = initialQuery.regexp;
  let preserveCase = false;
  let scoped = Boolean(view.state.field(editorSearchScope, false));
  let replaceExpanded = false;
  let selected: SearchRange[] = view.state.selection.ranges
    .filter(range => !range.empty)
    .map(({ from, to }) => ({ from, to }));
  let searchInputEl: HTMLInputElement | null = null;
  let destroyed = false;
  let batchDepth = 0;
  let userEditedSearch = false;

  function focusSearchInput(selectAll: boolean): void {
    if (!dom.isConnected || !searchInputEl) return;
    searchInputEl.focus();
    if (selectAll) searchInputEl.select();
  }

  function runBatched(action: () => void): void {
    batchDepth += 1;
    try {
      action();
    } finally {
      batchDepth -= 1;
      if (batchDepth === 0) render();
    }
  }

  function commit(): void {
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({
        search: searchText,
        replace: replaceText,
        literal: true,
        caseSensitive,
        regexp,
        wholeWord,
        test: (match, state, from, to) => inSearchScope(match, state, from, to),
      })),
    });
  }

  /** Select a match in the document without disturbing the search input's caret/selection. */
  function selectSearchMatch(range: SearchRange | null): void {
    if (!range) return;
    const current = view.state.selection.main;
    if (current.from === range.from && current.to === range.to) return;
    const selection = EditorSelection.single(range.from, range.to);
    view.dispatch({
      selection,
      effects: EditorView.scrollIntoView(selection.main),
      userEvent: "select.search",
    });
  }

  function focusMatchFromAnchor(): void {
    const current = getSearchQuery(view.state);
    if (!current.valid) return;
    selectSearchMatch(findIncrementalMatch(view.state, current, view.state.selection.main.from));
  }

  function navigate(forward: boolean): void {
    const current = getSearchQuery(view.state);
    if (!current.valid) return;
    selectSearchMatch(findSteppedMatch(view.state, current, view.state.selection.main, forward));
  }

  function replaceMatches(all: boolean): void {
    if (view.state.readOnly || !getSearchQuery(view.state).valid || view.composing) return;
    if (!preserveCase) {
      (all ? replaceAll : replaceNext)(view);
      return;
    }
    const current = getSearchQuery(view.state);
    const matches = collectSearchMatches(view.state, current);
    const selection = view.state.selection.main;
    const ranges = all ? matches : matches.filter(range => range.from === selection.from && range.to === selection.to);
    if (!ranges.length) {
      if (!all) navigate(true);
      return;
    }
    const doc = view.state.doc.toString();
    const changes = ranges.map(range => {
      const expanded = replacementFor(current, doc, range);
      const insert = current.regexp && /\$(?:[1-9]|&)/.test(current.replace)
        ? expanded
        : preserveReplacementCase(expanded, doc.slice(range.from, range.to));
      return { ...range, insert };
    });
    runBatched(() => {
      view.dispatch({ changes, userEvent: "input.replace" });
      if (!all) navigate(true);
    });
  }

  dom.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const key = event.key.toLowerCase();
    const mod = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (mod && !event.altKey && !event.shiftKey && key === "f") {
      event.preventDefault();
      event.stopPropagation();
      focusSearchInput(true);
      return;
    }
    if ((mod && !event.altKey && key === "g") || (!event.metaKey && !event.ctrlKey && !event.altKey && event.key === "F3")) {
      event.preventDefault();
      event.stopPropagation();
      history.rememberBoth(searchText, replaceText);
      navigate(!event.shiftKey);
    }
  });

  function render(): void {
    if (destroyed) return;
    const current = getSearchQuery(view.state);
    searchText = current.search;
    const matches = current.valid ? collectSearchMatches(view.state, current, 10001) : [];
    const selection = view.state.selection.main;
    const index = matches.findIndex(range => range.from === selection.from && range.to === selection.to);
    const queryInvalid = Boolean(current.search && !current.valid);
    const statusText = queryInvalid
      ? "正则表达式无效"
      : matches.length > 10000
        ? "超过 10000 个匹配"
        : !matches.length
          ? "无结果"
          : `${index < 0 ? "?" : index + 1} / ${matches.length}`;

    const element = createElement(EditorSearchBar, {
      role: "search",
      ariaLabel: "当前文件查找替换",
      query: searchText,
      queryInvalid,
      searchInputName: "search",
      searchMainField: true,
      searchInputRef: (node: HTMLInputElement | null) => { searchInputEl = node; },
      onQueryChange: (value: string, options?: { readonly isComposing?: boolean }) => {
        userEditedSearch = true;
        runBatched(() => {
          searchText = value;
          commit();
          if (!options?.isComposing) focusMatchFromAnchor();
        });
      },
      caseSensitive: {
        active: caseSensitive,
        onToggle: () => {
          runBatched(() => {
            caseSensitive = !caseSensitive;
            commit();
            focusMatchFromAnchor();
          });
        },
      },
      wholeWord: {
        active: wholeWord,
        onToggle: () => {
          runBatched(() => {
            wholeWord = !wholeWord;
            commit();
            focusMatchFromAnchor();
          });
        },
      },
      regexp: {
        active: regexp,
        onToggle: () => {
          runBatched(() => {
            regexp = !regexp;
            commit();
            focusMatchFromAnchor();
          });
        },
      },
      searchInSelection: {
        active: scoped,
        disabled: !selected.length && !scoped,
        onToggle: () => {
          runBatched(() => {
            scoped = !scoped;
            view.dispatch({ effects: setSearchScope.of(scoped ? selected : null) });
            commit();
            focusMatchFromAnchor();
          });
        },
      },
      statusText,
      statusEmpty: queryInvalid || (Boolean(current.search) && matches.length === 0),
      canNavigate: matches.length > 0,
      onFindPrevious: () => navigate(false),
      onFindNext: () => navigate(true),
      onClose: () => {
        closeSearchPanel(view);
        view.focus();
      },
      replaceMode: view.state.readOnly ? "disabled" : "enabled",
      replaceExpanded: !view.state.readOnly && replaceExpanded,
      onToggleReplaceExpanded: () => {
        if (view.state.readOnly) return;
        replaceExpanded = !replaceExpanded;
        render();
      },
      replacement: replaceText,
      onReplacementChange: (value: string) => {
        runBatched(() => {
          replaceText = value;
          commit();
        });
      },
      preserveCase: {
        active: preserveCase,
        onToggle: () => {
          preserveCase = !preserveCase;
          render();
        },
      },
      canReplaceMatches: matches.length > 0 && !view.state.readOnly,
      onReplaceCurrent: () => replaceMatches(false),
      onReplaceAll: () => replaceMatches(true),
      history,
    });

    try {
      flushSync(() => { root.render(element); });
    } catch {
      root.render(element);
    }
  }

  render();

  return {
    dom,
    top: true,
    mount: () => queueMicrotask(() => {
      if (destroyed || !dom.isConnected || !searchInputEl) return;
      focusSearchInput(!userEditedSearch);
    }),
    destroy: () => {
      destroyed = true;
      history.rememberBoth(searchText, replaceText);
      queueMicrotask(() => root.unmount());
    },
    update(update) {
      if (update.docChanged) {
        selected = selected.map(range => ({
          from: update.changes.mapPos(range.from, -1),
          to: update.changes.mapPos(range.to, 1),
        }));
      } else if (update.selectionSet && view.hasFocus) {
        selected = view.state.selection.ranges
          .filter(range => !range.empty)
          .map(({ from, to }) => ({ from, to }));
      }
      if (batchDepth === 0 && (update.docChanged || update.selectionSet || update.transactions.some(transaction => transaction.effects.length))) {
        render();
      }
    },
  };
}
