import { EditorState } from "@codemirror/state";
import { SearchQuery } from "@codemirror/search";
import { expect, it } from "vitest";
import {
  editorSearchScope,
  findIncrementalMatch,
  findSteppedMatch,
  inSearchScope,
  preserveReplacementCase,
  setSearchScope,
} from "./editorSearchBehavior";

it.each([
  ["ABC", "Def", "DEF"], ["abc", "Def", "def"], ["AbC", "DeF", "DeF"],
  ["aBc", "DeF", "deF"], ["Foo-Bar", "newfoo-newbar", "Newfoo-Newbar"],
  ["foo-BAR", "newfoo-newbar", "newfoo-NEWBAR"], ["Foo_Bar", "newfoo_newbar", "Newfoo_Newbar"],
  ["", "DeF", "DeF"], ["中文", "中文", "中文"],
])("preserves case for %s", (before, replacement, expected) => {
  expect(preserveReplacementCase(replacement, before)).toBe(expected);
});

it("finds incremental matches from anchor without jumping and wraps around document start", () => {
  const state = EditorState.create({ doc: "cat dog cat cats" });
  const q1 = new SearchQuery({ search: "c", literal: true });
  const q2 = new SearchQuery({ search: "ca", literal: true });
  const q3 = new SearchQuery({ search: "cats", literal: true });

  expect(findIncrementalMatch(state, q1, 0)).toMatchObject({ from: 0, to: 1 });
  expect(findIncrementalMatch(state, q2, 0)).toMatchObject({ from: 0, to: 2 });
  expect(findIncrementalMatch(state, q3, 0)).toMatchObject({ from: 12, to: 16 });
  expect(findIncrementalMatch(state, q2, 5)).toMatchObject({ from: 8, to: 10 });
  expect(findIncrementalMatch(state, q2, 14)).toMatchObject({ from: 0, to: 2 });
});

it("respects line-start regex anchors and search scope in incremental and stepped search", () => {
  const base = EditorState.create({ doc: "foo bar\nfoo baz\nfoo qux", extensions: [editorSearchScope] });
  const regexQuery = new SearchQuery({ search: "^foo", regexp: true, literal: true });
  expect(findIncrementalMatch(base, regexQuery, 4)).toMatchObject({ from: 8, to: 11 });
  expect(findSteppedMatch(base, regexQuery, { from: 8, to: 11 }, true)).toMatchObject({ from: 16, to: 19 });
  expect(findSteppedMatch(base, regexQuery, { from: 16, to: 19 }, true)).toMatchObject({ from: 0, to: 3 });
  expect(findSteppedMatch(base, regexQuery, { from: 0, to: 3 }, false)).toMatchObject({ from: 16, to: 19 });
  expect(findSteppedMatch(base, regexQuery, { from: 16, to: 19 }, false)).toMatchObject({ from: 8, to: 11 });

  const scopedState = base.update({ effects: setSearchScope.of([{ from: 8, to: 15 }]) }).state;
  const scopedQuery = new SearchQuery({
    search: "foo",
    literal: true,
    test: (match, st, from, to) => inSearchScope(match, st, from, to),
  });
  expect(findIncrementalMatch(scopedState, scopedQuery, 0)).toMatchObject({ from: 8, to: 11 });
  expect(findSteppedMatch(scopedState, scopedQuery, { from: 8, to: 11 }, true)).toBeNull();
  expect(findSteppedMatch(scopedState, scopedQuery, { from: 8, to: 11 }, false)).toBeNull();
});

it("advances zero-length regex matches in both directions without getting stuck", () => {
  const state = EditorState.create({ doc: "a\nb" });
  const zeroWidth = new SearchQuery({ search: "^", regexp: true, literal: true });
  expect(findSteppedMatch(state, zeroWidth, { from: 0, to: 0 }, true)).toMatchObject({ from: 2, to: 2 });
  expect(findSteppedMatch(state, zeroWidth, { from: 2, to: 2 }, false)).toMatchObject({ from: 0, to: 0 });
});
