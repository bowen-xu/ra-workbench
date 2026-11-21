import assert from 'node:assert/strict';
/** Complete original resources.rs::KnowledgeSql::for_test cfg(test) body.
 * Uses the original KnowledgeSql producer; reflective construction stays inside this owned test fixture. */
import {KnowledgeSql} from '../../../../../src/runtime-plugins/literature-knowledge-promotion/resources.mts';
export function knowledgeSqlForTest(statements: readonly (readonly [string, string])[]): KnowledgeSql {
  const owned = new Map<string, string>();
  for (const [name, sql] of statements) owned.set(name, sql);
  // Rust BTreeMap collection retains the last value for a key and iterates UTF8 key order.
  const value: unknown = Reflect.construct(KnowledgeSql, [new Map([...owned].sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right))))]);
  assert.ok(value instanceof KnowledgeSql); return value;
}
