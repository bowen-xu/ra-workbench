import "./EditorSearchPanel.css";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorView, type Panel } from "@codemirror/view";
import { EditorSearchBar } from "../editor-search/EditorSearchBar";
import { createEditorSearchHistory, type EditorSearchHistory } from "../editor-search/editorSearchHistory";
import { editorSearchScope, inSearchScope, preserveReplacementCase, replacementFor, setSearchScope, type SearchRange } from "./editorSearchBehavior";

const histories = new WeakMap<EditorView, EditorSearchHistory>();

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

  function collectMatches(query: SearchQuery, limit = Infinity): SearchRange[] {
    const matches: SearchRange[] = [];
    const cursor = query.getCursor(view.state);
    for (let match = cursor.next(); !match.done && matches.length < limit; match = cursor.next()) {
      matches.push(match.value);
    }
    return matches;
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

  function focusNearestIfNeeded(): void {
    const current = getSearchQuery(view.state);
    const selection = view.state.selection.main;
    const matches = current.valid ? collectMatches(current, 10001) : [];
    if (matches.length && !matches.some(range => range.from === selection.from && range.to === selection.to)) {
      findNext(view);
    }
  }

  function navigate(forward: boolean): void {
    (forward ? findNext : findPrevious)(view);
  }

  function replaceMatches(all: boolean): void {
    if (view.state.readOnly || !getSearchQuery(view.state).valid || view.composing) return;
    if (!preserveCase) {
      (all ? replaceAll : replaceNext)(view);
      return;
    }
    const current = getSearchQuery(view.state);
    const matches = collectMatches(current);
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
    view.dispatch({ changes, userEvent: "input.replace" });
    if (!all) navigate(true);
  }

  function render(): void {
    if (destroyed) return;
    const current = getSearchQuery(view.state);
    searchText = current.search;
    const matches = current.valid ? collectMatches(current, 10001) : [];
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
        searchText = value;
        commit();
        if (!options?.isComposing && getSearchQuery(view.state).valid) findNext(view);
        render();
      },
      caseSensitive: {
        active: caseSensitive,
        onToggle: () => {
          caseSensitive = !caseSensitive;
          commit();
          focusNearestIfNeeded();
          render();
        },
      },
      wholeWord: {
        active: wholeWord,
        onToggle: () => {
          wholeWord = !wholeWord;
          commit();
          focusNearestIfNeeded();
          render();
        },
      },
      regexp: {
        active: regexp,
        onToggle: () => {
          regexp = !regexp;
          commit();
          focusNearestIfNeeded();
          render();
        },
      },
      searchInSelection: {
        active: scoped,
        disabled: !selected.length && !scoped,
        onToggle: () => {
          scoped = !scoped;
          view.dispatch({ effects: setSearchScope.of(scoped ? selected : null) });
          commit();
          focusNearestIfNeeded();
          render();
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
        replaceText = value;
        commit();
        render();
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
      if (dom.isConnected) searchInputEl?.focus();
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
      if (update.docChanged || update.selectionSet || update.transactions.some(transaction => transaction.effects.length)) {
        render();
      }
    },
  };
}
