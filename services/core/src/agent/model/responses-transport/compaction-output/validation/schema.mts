// Unique private schema helpers shared by original retained/discarded validation; no parent-barrel cycle.
import type { Shape } from '@research-assistant/workbench-backend-sdk/serde';

export const string: Shape = { kind: 'string' };
export const json: Shape = { kind: 'json' };
export const optional = (item: Shape): Shape => ({ kind: 'option', item });
export const array = (item: Shape): Shape => ({ kind: 'array', item });
export const structure = (fields: Record<string, Shape>): Shape => ({
  kind: 'struct',
  denyUnknown: false,
  fields: Object.fromEntries(Object.entries(fields).map(([key, shape]) => [key, { shape }])),
});
export const enumeration = (names: readonly string[]): Shape => ({ kind: 'enum', variants: names.map(name => ({
    name,
    unit: true,
    shape: { kind: 'unit' },
  })) });
export const tagged = (variants: Record<string, Shape>): Shape => ({
  kind: 'enum',
  tag: 'type',
  variants: Object.entries(variants).map(([name, shape]) => ({ name, shape })),
});
export const ImageDetail = enumeration(['auto', 'low', 'high', 'original']);
