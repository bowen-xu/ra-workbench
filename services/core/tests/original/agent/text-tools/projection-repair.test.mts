import {expect, it} from 'vitest';
import type {NoteDocument} from '../../../../src/notes/model.mts';
import {preserve} from '../../../../src/agent/text-tools/note-review/projection.mts';
import {field} from '../../../../src/agent/text-tools/json.mts';

it('repair_projection_preserves_application_and_inline_sidecars_without_mutating_frozen_input', () => {
  const before: NoteDocument = Object.freeze({schemaVersion: 1n, pageId: 'page', title: null, blocks: Object.freeze([
    Object.freeze({id: 'block', type: 'paragraph', props: Object.freeze({privateSidecar: 'kept'}), content: {
      kind: 'inline', privateContentSidecar: 'kept', items: [{type: 'text', text: 'old', styles: [], privateInlineSidecar: 'kept'}]
    }, children: []})
  ])});
  const edited: NoteDocument = {schemaVersion: 1n, pageId: 'page', title: null, blocks: [{id: 'block', type: 'paragraph', props: {textAlignment: 'left', textColor: 'default', backgroundColor: 'default'}, content: {kind: 'inline', items: [{type: 'text', text: 'new', styles: []}]}, children: []}]};
  const preserved = preserve(before, edited), block = preserved.blocks[0];
  expect(block?.props).toEqual({privateSidecar: 'kept'});
  expect(field(block?.content, 'privateContentSidecar')).toBe('kept');
  expect(field(block?.content, 'items')).toEqual([{type: 'text', text: 'new', styles: [], privateInlineSidecar: 'kept'}]);
  expect(field(before.blocks[0]?.content, 'items')).toEqual([{type: 'text', text: 'old', styles: [], privateInlineSidecar: 'kept'}]);
  expect(edited.blocks[0]?.props).toEqual({textAlignment: 'left', textColor: 'default', backgroundColor: 'default'});
});
it('repair_future_blocks_compare_json_values_independently_of_map_insertion_order', () => {
  const before: NoteDocument = {schemaVersion: 1n, pageId: 'page', title: null, blocks: [{id: 'future', type: 'future-type', props: {a: 1n, b: 2n}, content: {kind: 'future', x: true, y: false}, children: []}]};
  const edited: NoteDocument = {schemaVersion: 1n, pageId: 'page', title: null, blocks: [{id: 'future', type: 'future-type', props: {b: 2n, a: 1n}, content: {y: false, x: true, kind: 'future'}, children: []}]};
  expect(() => preserve(before, edited)).not.toThrow();
  const changed: NoteDocument = {...edited, blocks: edited.blocks.map(block => ({...block, props: {a: 3n, b: 2n}}))};
  expect(() => preserve(before, changed)).toThrow('future blocks must remain verbatim');
});
