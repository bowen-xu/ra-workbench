import assert from 'node:assert/strict';
/** Complete original Matrix/Derived resources.rs cfg(test) for_test bodies.
 * Original ASSETS and resource classes retain ownership; reflective construction stays test-local. */
import {MatrixSql, ASSETS as MATRIX_ASSETS} from '../../../../../src/runtime-plugins/literature-matrix/resources.mts';
import {DerivedSql, ASSETS as DERIVED_ASSETS} from '../../../../../src/runtime-plugins/literature-derived-view/resources.mts';
type Assets = readonly (readonly [string, string, string])[];
type Seven = readonly [string, string, string, string, string, string, string];
type Fourteen = readonly [...Seven, ...Seven];
/** Original iterator zip + owned String + collect into BTreeMap, retaining last duplicate. */
function statements(assets: Assets, source: readonly string[]): ReadonlyMap<string, string> {const owned = new Map<string, string>(); for (let index = 0; index < Math.min(assets.length, source.length); index++) owned.set(assets[index]![0], source[index]!); return new Map([...owned].sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right))));}
export function matrixSqlForTest(source: Fourteen): MatrixSql {const value:unknown=Reflect.construct(MatrixSql,[statements(MATRIX_ASSETS,source)]);assert.ok(value instanceof MatrixSql);return value;}
export function derivedSqlForTest(source: Seven): DerivedSql {const value:unknown=Reflect.construct(DerivedSql,[statements(DERIVED_ASSETS,source)]);assert.ok(value instanceof DerivedSql);return value;}
