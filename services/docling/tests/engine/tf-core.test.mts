/** Original tf_core.rs tests, lines 678–775 (MIT © 2026 Artem Kustikov). */
import {expect, it} from 'vitest';
import {
  argmax, BboxBook, buildTableCells, correct, CHED, ECEL, EMBED_DIM,
  END, FCEL, LCEL, MAX_ROW_TAGS, MAX_STEPS, NL, XCEL,
} from '../../src/engine/tf-core.mts';

it('corrections', () => {
  expect(correct(XCEL, false)).toBe(LCEL);
  expect(correct(LCEL, true)).toBe(FCEL);
  expect(correct(XCEL, true)).toBe(FCEL);
  expect(correct(FCEL, false)).toBe(FCEL);
  expect(correct(LCEL, false)).toBe(LCEL);
});

it('argmax_behaviour', () => {
  expect(argmax([0.1, 0.9, 0.3])).toBe(1);
  expect(argmax([0.5, 0.5])).toBe(1);
  expect(argmax([])).toBe(0);
});

it('book_skips_first_and_collects_hiddens', () => {
  const book = BboxBook.new();
  const hidden = new Float32Array(EMBED_DIM).fill(1);
  expect(book.step(FCEL, hidden)).toBe(true);
  expect(book.step(FCEL, hidden)).toBe(true);
  expect(book.step(NL, hidden)).toBe(true);
  expect(book.step(END, hidden)).toBe(false);
  expect(book.otsl).toEqual([FCEL, FCEL, NL]);
  expect(book.n).toBe(2);
  expect(book.hiddens).toHaveLength(2 * EMBED_DIM);
  expect(book.merge.size).toBe(0);
});

it('book_merges_horizontal_span', () => {
  const book = BboxBook.new();
  const hidden = new Float32Array(EMBED_DIM);
  book.step(FCEL, hidden);
  book.step(FCEL, hidden);
  book.step(LCEL, hidden);
  expect(book.merge.get(1)).toBe(-1n);
});

it('book_stops_runaway_row', () => {
  const book = BboxBook.new();
  const hidden = new Float32Array(EMBED_DIM);
  expect(book.step(CHED, hidden)).toBe(true);
  expect(book.step(CHED, hidden)).toBe(true);
  while (book.step(LCEL, hidden)) {
    expect(book.otsl.length).toBeLessThan(MAX_STEPS);
  }
  expect(book.otsl).toHaveLength(MAX_ROW_TAGS);
  expect(book.runaway()).toBe(true);
});

it('book_long_table_is_not_runaway', () => {
  const hidden = new Float32Array(EMBED_DIM);
  const longBook = BboxBook.new();
  for (let index = 0; index < MAX_STEPS; index++) {
    expect(longBook.step(index % 22 === 21 ? NL : FCEL, hidden)).toBe(true);
  }
  expect(longBook.runaway()).toBe(false);
  const endedBook = BboxBook.new();
  for (const tag of [FCEL, LCEL, NL, FCEL, FCEL, NL]) {
    expect(endedBook.step(tag, hidden)).toBe(true);
  }
  expect(endedBook.step(END, hidden)).toBe(false);
  expect(endedBook.runaway()).toBe(false);
});

it('build_cells_spans', () => {
  const cells = buildTableCells(
    [FCEL, LCEL, NL, FCEL, ECEL],
    [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
    [2n, 2n, 2n],
  );
  expect(cells).toHaveLength(3);
  const [first, second] = cells;
  if (first === undefined || second === undefined) throw new Error('original three-cell assertion');
  expect([first.colspan, first.rowspan]).toEqual([2, 1]);
  expect([first.row, first.col]).toEqual([0, 0]);
  expect([second.row, second.col]).toEqual([1, 0]);
});
