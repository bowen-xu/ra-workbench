// Original literature_matrix/commands.rs. Preserve all four finite result-kind checks.
import type {EvidenceMatrixDraft, EvidenceMatrixCellDraft} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import type {AppStore} from '../../storage/app-store.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
function mismatch(): NativeHostError {return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_response_mismatch', '矩阵结果与本次调用不匹配。');}
export async function listRuntimeEvidenceMatrices(store: AppStore, service: LiteratureTraceService, packageKey: string, projectId: string) {const result = await service.evidenceMatrix(store.sharedAgentConnection(), packageKey, {kind: 'list', projectId}); if (result.kind !== 'matrices') throw mismatch(); return result.value;}
export async function listRuntimeEvidenceMatrixCells(store: AppStore, service: LiteratureTraceService, packageKey: string, matrixId: string) {const result = await service.evidenceMatrix(store.sharedAgentConnection(), packageKey, {kind: 'listCells', matrixId}); if (result.kind !== 'cells') throw mismatch(); return result.value;}
export async function saveRuntimeEvidenceMatrix(store: AppStore, service: LiteratureTraceService, packageKey: string, draft: EvidenceMatrixDraft) {const result = await service.evidenceMatrix(store.sharedAgentConnection(), packageKey, {kind: 'save', draft}); if (result.kind !== 'matrix') throw mismatch(); return result.value;}
export async function saveRuntimeEvidenceMatrixCell(store: AppStore, service: LiteratureTraceService, packageKey: string, draft: EvidenceMatrixCellDraft) {const result = await service.evidenceMatrix(store.sharedAgentConnection(), packageKey, {kind: 'saveCell', draft}); if (result.kind !== 'cell') throw mismatch(); return result.value;}
