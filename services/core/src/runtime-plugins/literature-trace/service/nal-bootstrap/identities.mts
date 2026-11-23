// Original nal_bootstrap/identities.rs. Closed-input physical bounds, no relation filtering.
import {bootstrapProblem} from '../../../native/domain-diagnostics.mts';
import {traceError} from '../../service-error.mts';
import {randomUUID} from 'node:crypto';
import type {BootstrapSourceV1, BootstrapProbePreparationV1, BootstrapIdentitiesV1, ConceptIdentitySlotsV1, SourceProbe} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {BootstrapProblem} from '../../../literature-nal-bootstrap/index.mts';
import type {LiteratureTraceService} from '../../service.mts';
import type {NativeHostError} from '../../../native/diagnostics.mts';
export function allocate(source: BootstrapSourceV1, probes: BootstrapProbePreparationV1): BootstrapIdentitiesV1 {
  const invalid = () => traceError('plugin_host_response_mismatch', '关系网络准备的身份数量不符合本次输入。');
  const statements = len(source.relations) * 2n + len(source.collections) + len(source.memberships) + len(source.assignments), concepts = 5n + len(source.collections) + len(source.relationTypes);
  if (statements > 18446744073709551615n || concepts > 18446744073709551615n || probes.statementCount > statements || BigInt(probes.concepts.length) > concepts) throw invalid();
  let slots: ConceptIdentitySlotsV1[]; try {slots = new Array(probes.concepts.length);} catch (cause) {throw allocation(cause);}
  for (let index = 0; index < probes.concepts.length; index++) {const concept = probes.concepts[index]!; slots[index] = {key: structuredClone(concept.key), termId: id(), termRevisionId: id(), conceptId: id(), conceptRevisionId: id(), representationId: id(), recordId: id(), jobId: id()};}
  let statementIds: string[]; try {statementIds = new Array(Number(probes.statementCount));} catch (cause) {throw allocation(cause);} for (let i = 0; i < statementIds.length; i++) statementIds[i] = id();
  return {concepts: slots, generationId: id(), statementIds};
}
function len<T>(value: SourceProbe<readonly T[]>): bigint {return value.state === 'available' ? BigInt(value.value.length) : 0n;}
function allocation(cause: unknown): NativeHostError {const error = traceError('storage_error', `关系网络身份内存分配失败：${cause}`); error.bootstrapProblem = bootstrapProblem(new BootstrapProblem('legacyHeader', 'network', {kind: 'owner', diagnostic: 'identity_slot_allocation_failed'})); return error;}
function id(): string {return randomUUID();}
