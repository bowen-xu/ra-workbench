// Original derived_view/commands.rs. Reuse the selected Core service and exact result family.
import type {DerivedResearchViewDraft} from '@research-assistant/workbench-backend-sdk/derived-view';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
function mismatch(): NativeHostError {return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_response_mismatch', '派生视图结果与本次调用不匹配。');}
export async function listRuntimeDerivedResearchViews(store: AppStore, service: LiteratureTraceService, packageKey: string, projectId: string) {const result = await service.derivedViews(store.sharedAgentConnection(), packageKey, {kind: 'list', projectId}); if (result.kind !== 'views') throw mismatch(); return result.value;}
export async function saveRuntimeDerivedResearchView(store: AppStore, service: LiteratureTraceService, packageKey: string, draft: DerivedResearchViewDraft) {const result = await service.derivedViews(store.sharedAgentConnection(), packageKey, {kind: 'save', draft}); if (result.kind !== 'view') throw mismatch(); return result.value;}
