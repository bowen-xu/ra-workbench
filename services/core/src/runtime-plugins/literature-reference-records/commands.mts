// Original reference_records/commands.rs. Results retain the original finite command kind.
import type {ReferenceRecord, ReferenceRecordDraft} from '@research-assistant/workbench-backend-sdk/reference-records';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {referenceRecords} from '../literature-trace/service/reference-records.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export async function listRuntimeReferenceRecords(store: AppStore, service: LiteratureTraceService, packageKey: string, paperId: string): Promise<readonly ReferenceRecord[]> {const result = await referenceRecords(service, store.sharedAgentConnection(), packageKey, {kind: 'list', paperId}); if (result.kind !== 'records') throw mismatch(); return result.records;}
export async function saveRuntimeReferenceRecord(store: AppStore, service: LiteratureTraceService, packageKey: string, draft: ReferenceRecordDraft): Promise<ReferenceRecord> {const result = await referenceRecords(service, store.sharedAgentConnection(), packageKey, {kind: 'save', draft}); if (result.kind !== 'record') throw mismatch(); return result.record;}
function mismatch(): NativeHostError {return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_response_mismatch', '参考记录结果与本次调用不匹配。');}
