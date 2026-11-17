// Original text_view/tests.rs fixture helpers, using the canonical public DTO.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import { NoteDocumentSerde } from '../../../../src/notes/model.mts';
import type { NoteDocument } from '../../../../src/notes/model.mts';
import type { JsonValue, MutableBlock, MutableDocument } from '../../../../src/notes/text-view/shared.mts';
export { assert, test };
export { array, get, object, string } from '../../../../src/notes/text-view/shared.mts';
export { candidate, mappedCandidate, parse, render } from '../../../../src/notes/text-view/index.mts';
export type { JsonValue, MutableBlock, MutableDocument, NoteDocument };
export function block(kind: string, content: JsonValue): MutableBlock { return { id: randomUUID(), type: kind, props: {}, content, children: [] }; }
export function text(value: string): JsonValue { return { kind: 'inline', items: [{ type: 'text', text: value, styles: [] }] }; }
export function document(blocks: MutableBlock[]): MutableDocument { return { title: null, schemaVersion: 1n, pageId: randomUUID(), blocks }; }
export function equals(left: NoteDocument, right: NoteDocument): void { assert.deepEqual(writeShape(NoteDocumentSerde.shape, left), writeShape(NoteDocumentSerde.shape, right)); }
