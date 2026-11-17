import { randomUUID } from 'node:crypto';
import type { JsonValue, MutableBlock } from '../shared.mts';
export function block(kind: string, content: JsonValue, props: JsonValue): MutableBlock { return { id: randomUUID(), type: kind, props, content, children: [] }; }
export function text(value: string, styles: readonly string[]): JsonValue { return { type: 'text', text: value, styles: [...styles] }; }
export function container(items: JsonValue[]): JsonValue { return { kind: 'inline', items }; }
