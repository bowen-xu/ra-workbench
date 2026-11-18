// Original reading_units/commands.rs. Both commands use the same Core service and exact result family.
import type {StructuredReadingUnitDraft} from '@research-assistant/workbench-backend-sdk/reading-units';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
function mismatch(): NativeHostError {return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_response_mismatch', '阅读单元结果种类与本次调用不匹配。');}
export async function listRuntimeStructuredReadingUnits(store: AppStore, service: LiteratureTraceService, packageKey: string, projectId: string | null, paperId: string | null) {const result = await service.readingUnits(store.sharedAgentConnection(), packageKey, {kind: 'list', projectId, paperId}); if (result.kind !== 'units') throw mismatch(); return result.value;}
export async function saveRuntimeStructuredReadingUnit(store: AppStore, service: LiteratureTraceService, packageKey: string, draft: StructuredReadingUnitDraft) {const result = await service.readingUnits(store.sharedAgentConnection(), packageKey, {kind: 'save', draft}); if (result.kind !== 'unit') throw mismatch(); return result.value;}
