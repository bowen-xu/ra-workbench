import {expect, it} from 'vitest';
import {greedy} from '../../src/engine/assembly/overlap.mts';
import type {Region} from '../../src/engine/layout/types.mts';

const region = (label: Region['label'], score: number): Region => ({
  label, score, l: 10, t: 20, r: 110, b: 40,
});

it('keeps heading semantics inside a small coincident confidence jitter', () => {
  expect(greedy([region('text', 0.71), region('section_header', 0.68)]).map(value => value.label))
    .toEqual(['section_header']);
});

it('keeps a materially more confident regular text region', () => {
  expect(greedy([region('text', 0.80), region('section_header', 0.70)]).map(value => value.label))
    .toEqual(['text']);
});
