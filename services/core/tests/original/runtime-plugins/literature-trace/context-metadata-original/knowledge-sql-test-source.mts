/** Complete original resources.rs::KnowledgeSql::for_test cfg(test) body.
 * Uses the original KnowledgeSql producer; its private constructor test access is a later assembly gate. */
import {KnowledgeSql} from '../../../../../src/runtime-plugins/literature-knowledge-promotion/resources.mts';
export function knowledgeSqlForTest(statements: readonly (readonly [string, string])[]): KnowledgeSql {
  const owned = new Map<string, string>();
  for (const [name, sql] of statements) owned.set(name, sql);
  // Rust BTreeMap collection retains the last value for a key and iterates UTF8 key order.
  return new KnowledgeSql(new Map([...owned].sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right)))));
}
