/** Complete original Claims/Evidence/Matrix/Derived resources.rs cfg(test) for_test bodies.
 * Original ASSETS and resource classes retain ownership; private test access is assembled later. */
import {ClaimsSql, ASSETS as CLAIM_ASSETS} from '../../../../../src/runtime-plugins/literature-claims/resources.mts';
import {EvidenceReadSql, ASSETS as EVIDENCE_ASSETS} from '../../../../../src/runtime-plugins/literature-evidence/resources.mts';
import {MatrixSql, ASSETS as MATRIX_ASSETS} from '../../../../../src/runtime-plugins/literature-matrix/resources.mts';
import {DerivedSql, ASSETS as DERIVED_ASSETS} from '../../../../../src/runtime-plugins/literature-derived-view/resources.mts';
type Assets = readonly (readonly [string, string, string])[];
type Four = readonly [string, string, string, string];
type Seven = readonly [string, string, string, string, string, string, string];
type Fourteen = readonly [...Seven, ...Seven];
/** Original iterator zip + owned String + collect into BTreeMap, retaining last duplicate. */
function statements(assets: Assets, source: readonly string[]): ReadonlyMap<string, string> {const owned = new Map<string, string>(); for (let index = 0; index < Math.min(assets.length, source.length); index++) owned.set(assets[index]![0], source[index]!); return new Map([...owned].sort(([left], [right]) => Buffer.compare(Buffer.from(left), Buffer.from(right))));}
export function claimsSqlForTest(source: Seven, reads: EvidenceReadSql): ClaimsSql {return new ClaimsSql(statements(CLAIM_ASSETS, source), reads);}
export function evidenceReadSqlForTest(source: Four): EvidenceReadSql {return new EvidenceReadSql(statements(EVIDENCE_ASSETS, source));}
export function matrixSqlForTest(source: Fourteen): MatrixSql {return new MatrixSql(statements(MATRIX_ASSETS, source));}
export function derivedSqlForTest(source: Seven): DerivedSql {return new DerivedSql(statements(DERIVED_ASSETS, source));}
