// Original responses_native/reasoning.rs, c54f796. Unknown arrays stay native in full; readable subsets never manufacture positions.
import { ModelError, type ReasoningSummary } from '@research-assistant/agent-core/model';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import { record, object, sliceUtf8, type Template } from '../responses-native.mts';

export function capture(template: Template, itemId: string): ReasoningSummary {
  const value = record(template.item);
  const parts = value.summary;
  const result: {
    itemId: string;
    text: string;
    parts: {
      index: string;
      startByte: bigint;
      lenByte: bigint;
    }[];
  } = {
    itemId,
    text: '',
    parts: [],
  };
  if (!Array.isArray(parts) || !parts.every(part => object(part) && part.type === 'summary_text' && typeof part.text === 'string')) {
    return result;
  }
  template.summary_from_common = true;
  for (const [index, part] of parts.entries()) {
    if (BigInt(index) > 0x7fffffffffffffffn)
      throw new ModelError('BudgetExceeded');
    const value = record(part), text = value.text;
    if (typeof text !== 'string')
      throw new ModelError('InvalidStream');
    delete value.text;
    result.parts.push({
      index: String(index),
      startByte: utf8Length(result.text),
      lenByte: utf8Length(text),
    });
    result.text += text;
  }
  return result;
}

export function render(template: Template, summary: ReasoningSummary): void {
  if (template.namespace_from_common || template.text_bindings.length !== 0) {
    throw new ModelError('InvalidStream');
  }
  if (!template.summary_from_common) {
    if (summary.text !== '' || summary.parts.length !== 0) {
      throw new ModelError('InvalidStream');
    }
    return;
  }
  const parts = record(template.item).summary;
  if (!Array.isArray(parts) || parts.length !== summary.parts.length) {
    throw new ModelError('InvalidStream');
  }
  for (const [index, part] of parts.entries()) {
    const value = record(part), binding = summary.parts[index];
    if (binding === undefined || value.type !== 'summary_text' || Object.hasOwn(value, 'text') || binding.index !== String(index)) {
      throw new ModelError('InvalidStream');
    }
    const end = binding.startByte + binding.lenByte;
    if (end > (1n << 64n) - 1n)
      throw new ModelError('InvalidStream');
    value.text = sliceUtf8(summary.text, binding.startByte, end);
  }
}
