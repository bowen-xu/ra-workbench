import type {JsonValue as ExactJson} from '@research-assistant/workbench-backend-sdk/json-wire';

export type ScenarioJson = null | boolean | number | string | readonly ScenarioJson[] | {readonly [key: string]: ScenarioJson};
/** Restricted tags are interpreted only for explicitly exact payloads and
 * expectations. Callers validate paths before expanding temporary placeholders. */
export function exactScenarioValue(value: ScenarioJson): ExactJson {
  if (typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value)))
    throw new Error('Exact scenario integer must use the $integer tag');
  if (Array.isArray(value)) return value.map(exactScenarioValue);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (Object.hasOwn(value, '$integer') || Object.hasOwn(value, '$real')) {
      if (entries.length !== 1) throw new Error('Invalid exact tag');
      const [tag, text] = entries[0]!;
      if (tag === '$integer') {
        if (typeof text !== 'string' || text.length > 20 || !/^(?:0|-[1-9][0-9]*|[1-9][0-9]*)$/u.test(text)) throw new Error('Invalid exact integer');
        const number = BigInt(text);
        if (number < -(1n << 63n) || number > (1n << 64n) - 1n) throw new Error('Exact integer out of range');
        return number;
      }
      if (text !== '-0') throw new Error('Invalid exact real');
      return -0;
    }
    return Object.fromEntries(entries.map(([key, item]) => [key, exactScenarioValue(item)]));
  }
  return value;
}
