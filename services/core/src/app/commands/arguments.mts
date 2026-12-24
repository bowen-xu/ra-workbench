// One-time migration of lib.rs command arguments at Workbench c54f796. State/App/Webview parameters stay host-owned.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {PageCatalogQuerySerde as codec4} from "../../notes/catalog/model.mts";
import {CommitSerde as codec30} from "../../hbs-storage/index.mts";
import {DraftCommitSerde as codec31} from "../../notes/draft.mts";
import {LegacyContextEntrySerde as codec38} from "../../agent/context-session/configuration.mts";
import {SaveRequestSerde as codec39} from "../../agent/context-session/configuration.mts";
import {ContextConfigurationIntentSerde as codec40} from "../../data-interface/sql-immediate/context-configuration.wire.mts";
import {ContextConfigurationSeedIntentSerde as codec41} from "../../data-interface/sql-immediate/context-configuration.wire.mts";
import {ContextConfigurationEnvironmentRequestSerde as codec42} from "../../data-interface/sql-immediate/context-configuration.wire.mts";
import {DecisionSerde as codec43} from "../../agent/text-tools/decisions.mts";
import {RequestSerde as codec44} from "../../agent/text-tools/note-review/index.mts";
import {WordExplanationRequestSerde as codec45} from "../../ai/word-explanation.wire.mts";
import {WordFollowUpRequestSerde as codec46} from "../../ai/word-explanation.wire.mts";
import {ListRequestSerde as codec47} from "../../agent/catalog-commands.mts";
import {ActivityRequestSerde as codec48} from "../../agent/catalog-commands.mts";
import {ArchiveRequestSerde as codec49} from "../../agent/catalog-commands.mts";
import {ReadRequestSerde as codec50} from "../../agent/catalog-commands.mts";
import {ExportRequestSerde as codec51} from "../../agent/export-commands.mts";
import {MessageDataRequestSerde as codec52} from "../../agent/message-data-commands.mts";
import {PinRequestSerde as codec53} from "../../agent/evidence-images.mts";
import {EvidenceImageSerde as codec54} from "@research-assistant/workbench-backend-sdk/agent-shapes";
import {SessionRequestSerde as codec55} from "../../agent/session-commands.mts";
import {SelectionSerde as codec56} from "../../agent/context-session/sources/contracts.mts";
import {ChangeSerde as codec57} from "../../agent/context-session/workspace.mts";
import {PrepareRequestSerde as codec58} from "../../agent/context-session/index.mts";
import {RequestSerde as codec59} from "../../agent/context-session/start.mts";
import {ScopeSerde as codec60} from "../../agent/context-session/queue.mts";
import {EditRequestSerde as codec61} from "../../agent/context-session/queue.mts";
import {ReceiptSerde as codec62} from "../../agent/context-session/index.mts";
import {RequestSerde as codec63} from "../../agent/context-session/steering.mts";
import {SteeringHandoffIntentSerde as codec64} from "../../data-interface/sql-immediate/steering-handoff.mts";
import {FinishSteeringHandoffSerde as codec65} from "../../data-interface/sql-immediate/steering-handoff-finish.mts";
import {HandoffScopeSerde as codec66} from "../../agent/context-session/steering.mts";
import {HistoryRequestSerde as codec67} from "../../agent/session-commands.mts";
import {WaitRequestSerde as codec68} from "../../agent/session-commands.mts";
import {SkillIdentitySerde as codec69} from "@research-assistant/agent-core/skills";
import {RequestSerde as codec70} from "../../agent/resource-catalog.mts";
import {FormatSerde as codec71} from "../../note-export/index.mts";
import {ExportInputSerde as codec72} from "../../note-export/index.mts";
import {WriteSerde as codec73} from "../../system-documents/commands.mts";
import {SourceSerde as codec74} from "../../agent/skills/import.mts";
import {SelectionSerde as codec75} from "../../agent/skills/import.mts";
import {SetSkillEnabledRequestSerde as codec76} from "../../agent/skill-catalog-commands.mts";
import {InterruptRequestSerde as codec78} from "../../agent/turn-commands.mts";
import {TaskObservationRequestSerde as codec79} from "../../agent/turn-commands.mts";
import {InstallRequestSerde as codec80} from "../../agent/mcp-commands.mts";
import {ReadRequestSerde as codec92} from "../../agent/instruction-trust-commands.mts";
import {UpdateRequestSerde as codec93} from "../../agent/instruction-trust-commands.mts";
import {ScopeSerde as codec94} from "../../agent/compaction-hook-commands.mts";
import {ApproveRequestSerde as codec95} from "../../agent/compaction-hook-commands.mts";
import {RevokeRequestSerde as codec96} from "../../agent/compaction-hook-commands.mts";
import {PrepareRequestSerde as codec97} from "../../agent/workspace-submission-commands.mts";
import {RequestSerde as codec98} from "../../agent/workspace-delivery-commands.mts";
import {AcknowledgeSerde as codec99} from "../../agent/workspace-delivery-commands.mts";
import {ResultInputSerde as codec100} from "../../agent/workspace-delivery-tool.mts";
import {SuccessorResultSerde as codec101} from "../../agent/workspace-delivery-tool.mts";
import {RestoreRequestSerde as codec102} from "../../agent/workspace-submission-commands.mts";
import {PrepareRequestSerde as codec103} from "../../agent/workspace-commands.mts";
import {PrepareNextRequestSerde as codec104} from "../../agent/workspace-commands.mts";
import {NextIdentitySerde as codec105} from "../../agent/workspace-commands.mts";
import {ScopeSerde as codec106} from "../../agent/workspace-commands.mts";
import {ConfirmationSerde as codec107} from "../../agent/workspace-commands.mts";
import {PublishRequestSerde as codec108} from "../../agent/workspace-proposal-commands.mts";
import {RequestSerde as codec109} from "../../agent/workspace-application-commands.mts";
import {RequestSerde as codec110} from "../../agent/workspace-application-commands/restoration.mts";
import {RequestSerde as codec111} from "../../agent/workspace-application-commands/undo-restoration.mts";
import {RequestSerde as codec112} from "../../agent/workspace-application-commands/undo.mts";
import {ScopeSerde as codec113} from "../../agent/workspace-application-commands.mts";
import {ListRequestSerde as codec114} from "../../agent/workspace-application-commands/undo/discovery.mts";
import {ListRequestSerde as codec115} from "../../agent/workspace-application-commands/discovery.mts";
import {ProposalRequestSerde as codec116} from "../../agent/workspace-proposal-commands.mts";
import {ProposalFileRequestSerde as codec117} from "../../agent/workspace-proposal-commands.mts";
import {HistoryRequestSerde as codec118} from "../../agent/workspace-review-commands.mts";
import {DiscardConfirmationSerde as codec119} from "../../agent/workspace-discard-commands.mts";
import {FileRequestSerde as codec120} from "../../agent/workspace-review-commands.mts";
import {StartRequestSerde as codec121} from "../../agent/workspace-start.mts";
import {StartRequestSerde as codec122} from "../../agent/compaction-commands.mts";
import {SteerRequestSerde as codec123} from "../../agent/workspace-steer.mts";
import {RecoveryRequestSerde as codec124} from "../../agent/workspace-steering-recovery.mts";
import {ReadRequestSerde as codec125} from "../../agent/workspace-queue.mts";
import {EditRequestSerde as codec126} from "../../agent/workspace-queue.mts";
import {RequestSerde as codec127} from "../../agent/workspace-queue-admissions.mts";
import {QueuePreviewRequestSerde as codec128} from "../../agent/workspace-queue-preview/prepare.mts";
import {PrepareSerde as codec129} from "../../agent/workspace-queued-compaction.mts";
import {ReadSerde as codec130} from "../../agent/workspace-queued-compaction.mts";
import {SettleSerde as codec131} from "../../agent/workspace-queued-compaction.mts";
import {CancelRequestSerde as codec132} from "../../agent/workspace-queue-preview/cancel.mts";
import {QueuedStartRequestSerde as codec133} from "../../agent/workspace-start.mts";
import {RenameRequestSerde as codec134} from "../../agent/catalog-commands.mts";
import {CreateBoundRequestSerde as codec135} from "../../agent/catalog-commands.mts";
import {RequestSerde as codec136} from "../../agent/child-creation/status.mts";
import {SearchRequestSerde as codec141} from "../../agent/search-commands.mts";
import {ForkRequestSerde as codec142} from "../../agent/fork-commands.mts";
import {RollbackRequestSerde as codec143} from "../../agent/rollback-commands.mts";
import {AuthorizationStatusRequestSerde as codec144} from "../../agent/rollback-commands.mts";
import {OriginRequestSerde as codec145} from "../../agent/fork-origin-commands.mts";
import {DeleteRequestSerde as codec146} from "../../agent/deletion-commands.mts";
import {DoclingSettingsDraftSerde as codec148} from "../../docling/model.mts";
import {LlmProviderConfigDraftSerde as codec149} from "../../ai/model.wire.mts";
import {LlmModelRouteDraftSerde as codec150} from "../../ai/model.wire.mts";
import {AiTaskSpecDraftSerde as codec152} from "@research-assistant/workbench-backend-sdk/generation";
import {ProjectDraftSerde as codec166} from "../../project.mts";
import {NoteListQuerySerde as codec167} from "../../notes/model.mts";
import {ReorderFavoritesSerde as codec168} from "../../notes/favorites.mts";
import {NavigationCommitSerde as codec169} from "../../notes/navigation.mts";
import {NotePageDraftSerde as codec170} from "../../notes/model.mts";
import {NotePageMetadataUpdateSerde as codec171} from "../../notes/model.mts";
import {NotePageMoveRequestSerde as codec172} from "../../notes/model.mts";
import {NoteStatusUpdateSerde as codec173} from "../../notes/model.mts";
import {BatchRequestSerde as codec174} from "../../notes/metadata-batch.mts";
import {ReplayRequestSerde as codec175} from "../../notes/metadata-history.mts";
import {NotePermanentDeleteRequestSerde as codec176} from "../../notes/model.mts";
import {NoteContextRequestSerde as codec177} from "../../notes/agent-context.mts";
import {PrepareRequestSerde as codec186} from "../../agent/note-queue-preview.mts";
import {ReadRequestSerde as codec187} from "../../agent/note-queue.mts";
import {CancelRequestSerde as codec188} from "../../agent/note-queue-preview.mts";
import {StartRequestSerde as codec189} from "../../agent/note-queue-start.mts";
import {RequestSerde as codec190} from "../../agent/note-queue-recovery.mts";
import {SteerRequestSerde as codec191} from "../../agent/note-steering.mts";
import {RecoveryRequestSerde as codec192} from "../../agent/note-steering.mts";
import {EditRequestSerde as codec193} from "../../agent/note-queue.mts";
import {PrepareRequestSerde as codec194} from "../../agent/note-submission.mts";
import {ReceiptSerde as codec195} from "../../agent/note-submission.mts";
import {RequestSerde as codec196} from "../../agent/note-submission/recovery.mts";
import {ScopeSerde as codec197} from "../../agent/note-review.mts";
import {RequestSerde as codec198} from "../../agent/note-rejection.mts";
import {RequestSerde as codec199} from "../../agent/note-application.mts";
import {RequestSerde as codec200} from "../../agent/note-undo.mts";
import {RequestSerde as codec201} from "../../notes/linked-agent-context.mts";
import {PrepareRequestSerde as codec202} from "../../agent/linked-note-submission.mts";
import {ReceiptSerde as codec203} from "../../agent/linked-note-submission.mts";
import {StartRequestSerde as codec204} from "../../agent/linked-note-start.mts";
import {RequestSerde as codec205} from "../../agent/linked-note-recovery.mts";
import {StartRequestSerde as codec206} from "../../agent/note-start.mts";
import {WindowUsageRequestSerde as codec207} from "../../agent/context-usage-commands.mts";
import {RequestSerde as codec208} from "../../agent/note-child-commands.mts";
import {NoteDocumentSaveRequestSerde as codec210} from "../../notes/model.mts";
import {RequestSerde as codec211} from "../../notes/conflict-resolution.mts";
import {NoteLinkDraftSerde as codec215} from "../../notes/model.mts";
import {NoteAssetImportRequestSerde as codec217} from "../../notes/assets.mts";
import {NoteExportRequestSerde as codec218} from "../../notes/transfer.mts";
import type * as source1 from "../../runtime-plugins/management/commands.mts";
import type * as source55 from "../../hbs-commands.mts";
import type * as source56 from "../../notes/draft.mts";
import type * as source57 from "../../application-update.mts";
import type * as source59 from "../../agent/context-session/configuration.mts";
import type * as source61 from "../../agent/text-tools/decisions.mts";
import type * as source62 from "../../agent/text-tools/note-review/index.mts";
import type * as source63 from "../../agent/text-tools/editor-barrier.mts";
import type * as source64 from "../../ai/word-explanation.mts";
import type * as source66 from "../../dictionary.mts";
import type * as source67 from "../../agent/catalog-commands.mts";
import type * as source68 from "../../agent/export-commands.mts";
import type * as source69 from "../../agent/message-data-commands.mts";
import type * as source70 from "../../agent/evidence-images.mts";
import type * as source71 from "../../agent/export-download.mts";
import type * as source72 from "../../agent/session-commands.mts";
import type * as source73 from "../../agent/context-session.mts";
import type * as source74 from "../../agent/context-session/workspace.mts";
import type * as source75 from "../../agent/context-session/prepare-status.mts";
import type * as source76 from "../../agent/context-session/start.mts";
import type * as source77 from "../../agent/context-session/queue.mts";
import type * as source78 from "../../agent/context-session/steering.mts";
import type * as source79 from "../../agent/history-wait-commands.mts";
import type * as source80 from "../../agent/skill-catalog-commands.mts";
import type * as source81 from "../../agent/skill-document-commands.mts";
import type * as source82 from "../../system-documents/commands.mts";
import type * as source83 from "../../note-recovery-export.mts";
import type * as source84 from "../../note-export/index.mts";
import type * as source85 from "../../agent/resource-catalog.mts";
import type * as source86 from "../../agent/resource-management.mts";
import type * as source87 from "../../agent/host-execution.mts";
import type * as source88 from "../../agent/subtask-commands.mts";
import type * as source89 from "../../agent/workspace-child-commands.mts";
import type * as source90 from "../../agent/turn-commands.mts";
import type * as source91 from "../../agent/mcp-commands.mts";
import type * as source96 from "../../agent/instruction-trust-commands.mts";
import type * as source97 from "../../agent/compaction-hook-commands.mts";
import type * as source98 from "../../agent/workspace-submission-commands.mts";
import type * as source99 from "../../agent/workspace-delivery-commands.mts";
import type * as source100 from "../../agent/workspace-delivery-tool.mts";
import type * as source101 from "../../agent/workspace-commands.mts";
import type * as source102 from "../../agent/workspace-proposal-commands.mts";
import type * as source103 from "../../agent/workspace-application-commands.mts";
import type * as source104 from "../../agent/workspace-application-commands/restoration.mts";
import type * as source105 from "../../agent/workspace-application-commands/undo-restoration.mts";
import type * as source106 from "../../agent/workspace-application-commands/undo.mts";
import type * as source107 from "../../agent/workspace-application-commands/undo/discovery.mts";
import type * as source108 from "../../agent/workspace-application-commands/discovery.mts";
import type * as source109 from "../../agent/workspace-review-commands.mts";
import type * as source110 from "../../agent/workspace-discard-commands.mts";
import type * as source111 from "../../agent/workspace-discard-commands/actions.mts";
import type * as source112 from "../../agent/workspace-start.mts";
import type * as source113 from "../../agent/compaction-commands.mts";
import type * as source115 from "../../agent/note-child-commands.mts";
import type * as source116 from "../../agent/workspace-steer.mts";
import type * as source117 from "../../agent/workspace-steering-recovery.mts";
import type * as source118 from "../../agent/workspace-queue.mts";
import type * as source119 from "../../agent/workspace-queue-admissions.mts";
import type * as source120 from "../../agent/workspace-queue-preview.mts";
import type * as source121 from "../../agent/workspace-queued-compaction.mts";
import type * as source122 from "../../agent/child-creation/status.mts";
import type * as source126 from "../../agent/search-commands.mts";
import type * as source127 from "../../agent/fork-commands.mts";
import type * as source128 from "../../agent/rollback-commands.mts";
import type * as source129 from "../../agent/fork-origin-commands.mts";
import type * as source130 from "../../agent/deletion-commands.mts";
import type * as source131 from "../../project.mts";
import type * as source133 from "../../content/index.mts";
import type * as source134 from "../../docling/index.mts";
import type * as source135 from "../../ai/index.mts";
import type * as source136 from "../../ai/codex-model-catalog/commands.mts";
import type * as source144 from "../../notes/index.mts";
import type * as source145 from "../../notes/agent-context.mts";
import type * as source153 from "../../agent/note-queue-preview.mts";
import type * as source154 from "../../agent/note-queue-start.mts";
import type * as source155 from "../../agent/note-queue-recovery.mts";
import type * as source156 from "../../agent/note-steering.mts";
import type * as source157 from "../../agent/note-queue.mts";
import type * as source158 from "../../agent/note-commands.mts";
import type * as source159 from "../../agent/note-review.mts";
import type * as source160 from "../../agent/note-rejection.mts";
import type * as source161 from "../../agent/note-application.mts";
import type * as source162 from "../../agent/note-undo.mts";
import type * as source163 from "../../notes/linked-agent-context.mts";
import type * as source164 from "../../agent/linked-note-submission.mts";
import type * as source165 from "../../agent/linked-note-start.mts";
import type * as source166 from "../../agent/linked-note-recovery.mts";
import type * as source167 from "../../agent/note-start.mts";
import type * as source168 from "../../agent/compaction-commands/preparation.mts";
import type * as source169 from "../../agent/context-usage-commands.mts";
import type * as source170 from "../../agent/web-access-policy.mts";
import {ConversationWebAccessModeSerde as codec219} from "../../agent/web-access-policy.mts";
import type * as source171 from "../../agent/plugin-tool-approvals.mts";
import {PluginToolApprovalDecisionSerde as codec220Arg} from "../../agent/plugin-tool-approvals.mts";
import type * as source172 from "../../agent/goal-state.mts";
import {SetConversationGoalRequestSerde as codec221Arg} from "../../agent/goal-state.mts";
import type * as source173 from "../../fonts/service.mts";
import type * as source174 from "../../agent/conversation-bootstrap.mts";
import type * as source175 from "../../agent/history-window.mts";
import type * as source176 from "../../user-dictionary.mts";
import {HistoryWindowRequestSerde as codec223Arg} from "../../agent/history-window.mts";
import {FontFaceCssModeSerde as codec222Arg} from "../../fonts/types.mts";
export const commandArgumentCodecs = {
  "list_runtime_plugin_packages": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "list_managed_plugins": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "install_managed_plugin": defineSerde<{readonly "source": Parameters<typeof source1.installManagedPlugin>[1]; readonly "expectedRevision": Parameters<typeof source1.installManagedPlugin>[2]}>({kind: 'struct', denyUnknown: false, fields: {"source": {shape: {kind: 'string'}}, "expectedRevision": {shape: {kind: 'string'}}}}),
  "set_managed_plugin_enabled": defineSerde<{readonly "pluginId": Parameters<typeof source1.setManagedPluginEnabled>[1]; readonly "enabled": Parameters<typeof source1.setManagedPluginEnabled>[2]; readonly "expectedRevision": Parameters<typeof source1.setManagedPluginEnabled>[3]}>({kind: 'struct', denyUnknown: false, fields: {"pluginId": {shape: {kind: 'string'}}, "enabled": {shape: {kind: 'bool'}}, "expectedRevision": {shape: {kind: 'string'}}}}),
  "uninstall_managed_plugin": defineSerde<{readonly "pluginId": Parameters<typeof source1.uninstallManagedPlugin>[1]; readonly "expectedRevision": Parameters<typeof source1.uninstallManagedPlugin>[2]}>({kind: 'struct', denyUnknown: false, fields: {"pluginId": {shape: {kind: 'string'}}, "expectedRevision": {shape: {kind: 'string'}}}}),
  "export_managed_plugin": defineSerde<{readonly "pluginId": Parameters<typeof source1.exportManagedPlugin>[1]; readonly "destination": Parameters<typeof source1.exportManagedPlugin>[2]}>({kind: 'struct', denyUnknown: false, fields: {"pluginId": {shape: {kind: 'string'}}, "destination": {shape: {kind: 'string'}}}}),
  "hbs_read_document": defineSerde<{readonly "kind": Parameters<typeof source55.hbsReadDocument>[1]; readonly "resourceId": Parameters<typeof source55.hbsReadDocument>[2]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}}}),
  "hbs_commit_document": defineSerde<{readonly "kind": Parameters<typeof source55.hbsCommitDocument>[1]; readonly "resourceId": Parameters<typeof source55.hbsCommitDocument>[2]; readonly "request": Parameters<typeof source55.hbsCommitDocument>[3]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}, "request": {shape: {kind: 'ref', resolve: () => codec30.shape}}}}),
  "publish_note_draft": defineSerde<{readonly "resourceId": Parameters<typeof source56.publishNoteDraft>[1]; readonly "request": Parameters<typeof source56.publishNoteDraft>[2]}>({kind: 'struct', denyUnknown: false, fields: {"resourceId": {shape: {kind: 'string'}}, "request": {shape: {kind: 'ref', resolve: () => codec31.shape}}}}),
  "hbs_read_preservation": defineSerde<{readonly "kind": Parameters<typeof source55.hbsReadPreservation>[1]; readonly "resourceId": Parameters<typeof source55.hbsReadPreservation>[2]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}}}),
  "hbs_save_preservation": defineSerde<{readonly "kind": Parameters<typeof source55.hbsSavePreservation>[1]; readonly "resourceId": Parameters<typeof source55.hbsSavePreservation>[2]; readonly "checkpoint": Parameters<typeof source55.hbsSavePreservation>[3]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}, "checkpoint": {shape: {kind: 'json'}}}}),
  "application_update_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "application_update_check": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "application_update_download": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "application_update_pause": defineSerde<{readonly "paused": Parameters<typeof source57.applicationUpdatePause>[2]}>({kind: 'struct', denyUnknown: false, fields: {"paused": {shape: {kind: 'bool'}}}}),
  "application_update_install": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_import_legacy_context_configurations": defineSerde<{readonly "contexts": Parameters<typeof source59.agentImportLegacyContextConfigurations>[1]}>({kind: 'struct', denyUnknown: false, fields: {"contexts": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => codec38.shape}}}}}),
  "agent_read_context_configuration": defineSerde<{readonly "conversationId": Parameters<typeof source59.agentReadContextConfiguration>[1]; readonly "initializeInternal": Parameters<typeof source59.agentReadContextConfiguration>[2]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}, "initializeInternal": {shape: {kind: 'option', item: {kind: 'bool'}}}}}),
  "agent_save_context_configuration": defineSerde<{readonly "request": Parameters<typeof source59.agentSaveContextConfiguration>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec39.shape}}}}),
  "agent_save_context_configuration_proven": defineSerde<{readonly "request": Parameters<typeof source59.agentSaveContextConfigurationProven>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec40.shape}}}}),
  "agent_read_context_configuration_save_status": defineSerde<{readonly "request": Parameters<typeof source59.agentReadContextConfigurationSaveStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec40.shape}}}}),
  "agent_seed_context_configuration_proven": defineSerde<{readonly "request": Parameters<typeof source59.agentSeedContextConfigurationProven>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec41.shape}}}}),
  "agent_read_context_configuration_seed_status": defineSerde<{readonly "request": Parameters<typeof source59.agentReadContextConfigurationSeedStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec41.shape}}}}),
  "agent_read_context_configuration_environment": defineSerde<{readonly "request": Parameters<typeof source59.agentReadContextConfigurationEnvironment>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec42.shape}}}}),
  "get_browser_connector_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_read_text_patch_proposal": defineSerde<{readonly "conversationId": Parameters<typeof source61.agentReadTextPatchProposal>[1]; readonly "proposalId": Parameters<typeof source61.agentReadTextPatchProposal>[2]; readonly "generation": Parameters<typeof source61.agentReadTextPatchProposal>[3]; readonly "pageId": Parameters<typeof source61.agentReadTextPatchProposal>[4]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}, "proposalId": {shape: {kind: 'option', item: {kind: 'string'}}}, "generation": {shape: {kind: 'option', item: {kind: 'i64'}}}, "pageId": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_note_text_patch_conversations": defineSerde<{readonly "pageId": Parameters<typeof source61.agentNoteTextPatchConversations>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'uuid'}}}}),
  "agent_decide_text_patch": defineSerde<{readonly "request": Parameters<typeof source61.agentDecideTextPatch>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec43.shape}}}}),
  "agent_resolve_note_text_patch": defineSerde<{readonly "request": Parameters<typeof source62.agentResolveNoteTextPatch>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec44.shape}}}}),
  "agent_register_note_text_editor": defineSerde<{readonly "sessionId": Parameters<typeof source63.agentRegisterNoteTextEditor>[1]; readonly "pageId": Parameters<typeof source63.agentRegisterNoteTextEditor>[2]}>({kind: 'struct', denyUnknown: false, fields: {"sessionId": {shape: {kind: 'uuid'}}, "pageId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "agent_ack_note_text_editor": defineSerde<{readonly "requestId": Parameters<typeof source63.agentAckNoteTextEditor>[1]; readonly "sessionId": Parameters<typeof source63.agentAckNoteTextEditor>[2]; readonly "error": Parameters<typeof source63.agentAckNoteTextEditor>[3]}>({kind: 'struct', denyUnknown: false, fields: {"requestId": {shape: {kind: 'uuid'}}, "sessionId": {shape: {kind: 'uuid'}}, "error": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "explain_dictionary_word": defineSerde<{readonly "requestId": Parameters<typeof source64.explainDictionaryWord>[2]; readonly "request": Parameters<typeof source64.explainDictionaryWord>[3]}>({kind: 'struct', denyUnknown: false, fields: {"requestId": {shape: {kind: 'uuid'}}, "request": {shape: {kind: 'ref', resolve: () => codec45.shape}}}}),
  "follow_up_dictionary_word": defineSerde<{readonly "requestId": Parameters<typeof source64.followUpDictionaryWord>[2]; readonly "request": Parameters<typeof source64.followUpDictionaryWord>[3]}>({kind: 'struct', denyUnknown: false, fields: {"requestId": {shape: {kind: 'uuid'}}, "request": {shape: {kind: 'ref', resolve: () => codec46.shape}}}}),
  "cancel_word_explanation": defineSerde<{readonly "requestId": Parameters<typeof source64.cancelWordExplanation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"requestId": {shape: {kind: 'uuid'}}}}),
  "read_dictionary_asset": defineSerde<{readonly "name": Parameters<typeof source66.readDictionaryAsset>[1]}>({kind: 'struct', denyUnknown: false, fields: {"name": {shape: {kind: 'string'}}}}),
  "agent_list_conversations": defineSerde<{readonly "request": Parameters<typeof source67.agentListConversations>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec47.shape}}}}),
  "agent_read_conversation_activity": defineSerde<{readonly "request": Parameters<typeof source67.agentReadConversationActivity>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec48.shape}}}}),
  "agent_set_conversation_archived": defineSerde<{readonly "request": Parameters<typeof source67.agentSetConversationArchived>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec49.shape}}}}),
  "agent_read_conversation_archive_status": defineSerde<{readonly "request": Parameters<typeof source67.agentReadConversationArchiveStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec49.shape}}}}),
  "agent_read_conversation_metadata": defineSerde<{readonly "request": Parameters<typeof source67.agentReadConversationMetadata>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec50.shape}}}}),
  "agent_export_conversation_snapshot": defineSerde<{readonly "request": Parameters<typeof source68.agentExportConversationSnapshot>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec51.shape}}}}),
  "agent_read_message_data": defineSerde<{readonly "request": Parameters<typeof source69.agentReadMessageData>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec52.shape}}}}),
  "agent_pin_evidence_image": defineSerde<{readonly "request": Parameters<typeof source70.agentPinEvidenceImage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec53.shape}}}}),
  "agent_read_evidence_image": defineSerde<{readonly "request": Parameters<typeof source70.agentReadEvidenceImage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec54.shape}}}}),
  "agent_release_evidence_image": defineSerde<{readonly "captureId": Parameters<typeof source70.agentReleaseEvidenceImage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"captureId": {shape: {kind: 'uuid'}}}}),
  "agent_reconcile_evidence_drafts": defineSerde<{readonly "captureIds": Parameters<typeof source70.agentReconcileEvidenceDrafts>[1]}>({kind: 'struct', denyUnknown: false, fields: {"captureIds": {shape: {kind: 'array', item: {kind: 'uuid'}}}}}),
  "agent_download_conversation": defineSerde<{readonly "request": Parameters<typeof source71.agentDownloadConversation>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec51.shape}}}}),
  "agent_create_conversation": defineSerde<{readonly "request": Parameters<typeof source72.agentCreateConversation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec55.shape}}}}),
  "agent_search_context_resources": defineSerde<{readonly "query": Parameters<typeof source73.agentSearchContextResources>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'string'}}}}),
  "agent_search_context_catalog": defineSerde<{readonly "query": Parameters<typeof source73.agentSearchContextCatalog>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'string'}}}}),
  "agent_recommend_context": defineSerde<{readonly "candidate": Parameters<typeof source73.agentRecommendContext>[1]}>({kind: 'struct', denyUnknown: false, fields: {"candidate": {shape: {kind: 'ref', resolve: () => codec56.shape}}}}),
  "agent_list_context_conversations": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_list_context_directories": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_read_context_directory": defineSerde<{readonly "conversationId": Parameters<typeof source74.agentReadContextDirectory>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}}}),
  "agent_set_context_directory": defineSerde<{readonly "request": Parameters<typeof source74.agentSetContextDirectory>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec57.shape}}}}),
  "agent_prepare_context_submission": defineSerde<{readonly "request": Parameters<typeof source73.agentPrepareContextSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec58.shape}}}}),
  "agent_prepare_context_submission_proven": defineSerde<{readonly "request": Parameters<typeof source75.agentPrepareContextSubmissionProven>[2]; readonly "expectedEpoch": Parameters<typeof source75.agentPrepareContextSubmissionProven>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec58.shape}}, "expectedEpoch": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_read_context_submission_prepare_status": defineSerde<{readonly "request": Parameters<typeof source75.agentReadContextSubmissionPrepareStatus>[1]; readonly "expectedEpoch": Parameters<typeof source75.agentReadContextSubmissionPrepareStatus>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec58.shape}}, "expectedEpoch": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_start_context_submission_guarded": defineSerde<{readonly "request": Parameters<typeof source76.agentStartContextSubmissionGuarded>[3]; readonly "expectedEpoch": Parameters<typeof source76.agentStartContextSubmissionGuarded>[4]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec59.shape}}, "expectedEpoch": {shape: {kind: 'uuid'}}}}),
  "agent_read_context_start_status": defineSerde<{readonly "request": Parameters<typeof source76.agentReadContextStartStatus>[2]; readonly "expectedEpoch": Parameters<typeof source76.agentReadContextStartStatus>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec59.shape}}, "expectedEpoch": {shape: {kind: 'uuid'}}}}),
  "agent_read_context_input_queue": defineSerde<{readonly "request": Parameters<typeof source77.agentReadContextInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec60.shape}}}}),
  "agent_read_context_input_queue_edit_status": defineSerde<{readonly "request": Parameters<typeof source77.agentReadContextInputQueueEditStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec61.shape}}}}),
  "agent_edit_context_input_queue": defineSerde<{readonly "request": Parameters<typeof source77.agentEditContextInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec61.shape}}}}),
  "agent_read_pending_context_queue_preview": defineSerde<{readonly "request": Parameters<typeof source77.agentReadPendingContextQueuePreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec60.shape}}}}),
  "agent_restore_context_submission": defineSerde<{readonly "request": Parameters<typeof source73.agentRestoreContextSubmission>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec62.shape}}}}),
  "agent_start_context_submission": defineSerde<{readonly "request": Parameters<typeof source76.agentStartContextSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec59.shape}}}}),
  "agent_steer_context_turn": defineSerde<{readonly "request": Parameters<typeof source78.agentSteerContextTurn>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec63.shape}}}}),
  "agent_prepare_steering_handoff": defineSerde<{readonly "request": Parameters<typeof source78.agentPrepareSteeringHandoff>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec64.shape}}}}),
  "agent_finish_steering_handoff": defineSerde<{readonly "request": Parameters<typeof source78.agentFinishSteeringHandoff>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec65.shape}}}}),
  "agent_release_steering_handoff": defineSerde<{readonly "request": Parameters<typeof source78.agentReleaseSteeringHandoff>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec65.shape}}}}),
  "agent_cancel_unregistered_steering_handoff": defineSerde<{readonly "request": Parameters<typeof source78.agentCancelUnregisteredSteeringHandoff>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec65.shape}}}}),
  "agent_read_steering_handoffs": defineSerde<{readonly "request": Parameters<typeof source78.agentReadSteeringHandoffs>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec66.shape}}}}),
  "agent_read_steering_handoff_resolution": defineSerde<{readonly "request": Parameters<typeof source78.agentReadSteeringHandoffResolution>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec65.shape}}}}),
  "agent_open_conversation": defineSerde<{readonly "request": Parameters<typeof source72.agentOpenConversation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec55.shape}}}}),
  "agent_read_history": defineSerde<{readonly "request": Parameters<typeof source72.agentReadHistory>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec67.shape}}}}),
  "agent_wait_for_history": defineSerde<{readonly "request": Parameters<typeof source72.agentWaitForHistory>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec68.shape}}}}),
  "agent_create_history_wait": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_wait_for_history_cancellable": defineSerde<{readonly "request": Parameters<typeof source79.agentWaitForHistoryCancellable>[2]; readonly "resourceId": Parameters<typeof source79.agentWaitForHistoryCancellable>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec68.shape}}, "resourceId": {shape: {kind: 'u32'}}}}),
  "agent_cancel_history_wait": defineSerde<{readonly "resourceId": Parameters<typeof source79.agentCancelHistoryWait>[1]}>({kind: 'struct', denyUnknown: false, fields: {"resourceId": {shape: {kind: 'u32'}}}}),
  "agent_list_application_skills": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_read_skill_document": defineSerde<{readonly "identity": Parameters<typeof source81.agentReadSkillDocument>[1]; readonly "scope": Parameters<typeof source81.agentReadSkillDocument>[2]}>({kind: 'struct', denyUnknown: false, fields: {"identity": {shape: {kind: 'ref', resolve: () => codec69.shape}}, "scope": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => codec70.shape}}}}}),
  "system_documents_location": defineSerde<{readonly "id": Parameters<typeof source82.systemDocumentsLocation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}}}),
  "text_document_export": defineSerde<{readonly "destination": Parameters<typeof source82.textDocumentExport>[0]; readonly "content": Parameters<typeof source82.textDocumentExport>[1]}>({kind: 'struct', denyUnknown: false, fields: {"destination": {shape: {kind: 'string'}}, "content": {shape: {kind: 'string'}}}}),
  "export_note_recovery_file": defineSerde<{readonly "destination": Parameters<typeof source83.exportNoteRecoveryFile>[0]; readonly "content": Parameters<typeof source83.exportNoteRecoveryFile>[1]}>({kind: 'struct', denyUnknown: false, fields: {"destination": {shape: {kind: 'string'}}, "content": {shape: {kind: 'string'}}}}),
  "note_document_export_capabilities": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "begin_note_document_export": defineSerde<{readonly "jobId": Parameters<typeof source84.beginNoteDocumentExport>[1]}>({kind: 'struct', denyUnknown: false, fields: {"jobId": {shape: {kind: 'string'}}}}),
  "cancel_note_document_export": defineSerde<{readonly "jobId": Parameters<typeof source84.cancelNoteDocumentExport>[1]}>({kind: 'struct', denyUnknown: false, fields: {"jobId": {shape: {kind: 'string'}}}}),
  "release_note_document_export": defineSerde<{readonly "jobId": Parameters<typeof source84.releaseNoteDocumentExport>[1]}>({kind: 'struct', denyUnknown: false, fields: {"jobId": {shape: {kind: 'string'}}}}),
  "run_note_document_export": defineSerde<{readonly "jobId": Parameters<typeof source84.runNoteDocumentExport>[3]; readonly "destination": Parameters<typeof source84.runNoteDocumentExport>[4]; readonly "format": Parameters<typeof source84.runNoteDocumentExport>[5]; readonly "input": Parameters<typeof source84.runNoteDocumentExport>[6]}>({kind: 'struct', denyUnknown: false, fields: {"jobId": {shape: {kind: 'string'}}, "destination": {shape: {kind: 'string'}}, "format": {shape: {kind: 'ref', resolve: () => codec71.shape}}, "input": {shape: {kind: 'ref', resolve: () => codec72.shape}}}}),
  "system_documents_list": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "system_documents_read": defineSerde<{readonly "id": Parameters<typeof source82.systemDocumentsRead>[1]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}}}),
  "system_documents_write": defineSerde<{readonly "input": Parameters<typeof source82.systemDocumentsWrite>[1]}>({kind: 'struct', denyUnknown: false, fields: {"input": {shape: {kind: 'ref', resolve: () => codec73.shape}}}}),
  "system_documents_pending": defineSerde<{readonly "conversationId": Parameters<typeof source82.systemDocumentsPending>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}}}),
  "system_documents_decide": defineSerde<{readonly "conversationId": Parameters<typeof source82.systemDocumentsDecide>[1]; readonly "requestId": Parameters<typeof source82.systemDocumentsDecide>[2]; readonly "allow": Parameters<typeof source82.systemDocumentsDecide>[3]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}, "requestId": {shape: {kind: 'uuid'}}, "allow": {shape: {kind: 'bool'}}}}),
  "agent_list_host_resources": defineSerde<{readonly "request": Parameters<typeof source85.agentListHostResources>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec70.shape}}}}),
  "agent_scan_skill_import": defineSerde<{readonly "source": Parameters<typeof source86.agentScanSkillImport>[1]}>({kind: 'struct', denyUnknown: false, fields: {"source": {shape: {kind: 'ref', resolve: () => codec74.shape}}}}),
  "agent_install_skill_import": defineSerde<{readonly "importId": Parameters<typeof source86.agentInstallSkillImport>[1]; readonly "selections": Parameters<typeof source86.agentInstallSkillImport>[2]}>({kind: 'struct', denyUnknown: false, fields: {"importId": {shape: {kind: 'uuid'}}, "selections": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => codec75.shape}}}}}),
  "agent_remove_skill": defineSerde<{readonly "sourceId": Parameters<typeof source86.agentRemoveSkill>[1]; readonly "revision": Parameters<typeof source86.agentRemoveSkill>[2]}>({kind: 'struct', denyUnknown: false, fields: {"sourceId": {shape: {kind: 'string'}}, "revision": {shape: {kind: 'string'}}}}),
  "agent_cancel_skill_import": defineSerde<{readonly "importId": Parameters<typeof source86.agentCancelSkillImport>[0]}>({kind: 'struct', denyUnknown: false, fields: {"importId": {shape: {kind: 'uuid'}}}}),
  "agent_read_mcp_configuration": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_save_mcp_configuration": defineSerde<{readonly "text": Parameters<typeof source86.agentSaveMcpConfiguration>[2]; readonly "expectedText": Parameters<typeof source86.agentSaveMcpConfiguration>[3]}>({kind: 'struct', denyUnknown: false, fields: {"text": {shape: {kind: 'string'}}, "expectedText": {shape: {kind: 'string'}}}}),
  "agent_set_mcp_credential": defineSerde<{readonly "handle": Parameters<typeof source86.agentSetMcpCredential>[1]; readonly "secret": Parameters<typeof source86.agentSetMcpCredential>[2]}>({kind: 'struct', denyUnknown: false, fields: {"handle": {shape: {kind: 'string'}}, "secret": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "agent_list_execution_hosts": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_set_host_shell_authorization": defineSerde<{readonly "conversationId": Parameters<typeof source87.agentSetHostShellAuthorization>[1]; readonly "approved": Parameters<typeof source87.agentSetHostShellAuthorization>[2]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}, "approved": {shape: {kind: 'bool'}}}}),
  "agent_set_application_skill_enabled": defineSerde<{readonly "request": Parameters<typeof source80.agentSetApplicationSkillEnabled>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec76.shape}}}}),
  "agent_list_child_tasks": defineSerde<{readonly "parentConversationId": Parameters<typeof source88.agentListChildTasks>[1]; readonly "limit": Parameters<typeof source88.agentListChildTasks>[2]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "limit": {shape: {kind: 'option', item: {kind: 'u16'}}}}}),
  "agent_reconcile_child_task": defineSerde<{readonly "parentConversationId": Parameters<typeof source88.agentReconcileChildTask>[1]; readonly "childConversationId": Parameters<typeof source88.agentReconcileChildTask>[2]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}}}),
  "agent_interrupt_turn": defineSerde<{readonly "request": Parameters<typeof source90.agentInterruptTurn>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec78.shape}}}}),
  "agent_observe_task": defineSerde<{readonly "request": Parameters<typeof source90.agentObserveTask>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec79.shape}}}}),
  "agent_install_mcp_runtime": defineSerde<{readonly "request": Parameters<typeof source91.agentInstallMcpRuntime>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec80.shape}}}}),
  "agent_list_mcp_servers": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_revoke_mcp_server": defineSerde<{readonly "serverId": Parameters<typeof source91.agentRevokeMcpServer>[2]}>({kind: 'struct', denyUnknown: false, fields: {"serverId": {shape: {kind: 'string'}}}}),
  "agent_read_workspace_instruction_trust": defineSerde<{readonly "request": Parameters<typeof source96.agentReadWorkspaceInstructionTrust>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec92.shape}}}}),
  "agent_update_workspace_instruction_trust": defineSerde<{readonly "request": Parameters<typeof source96.agentUpdateWorkspaceInstructionTrust>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec93.shape}}}}),
  "agent_review_compaction_hooks": defineSerde<{readonly "scope": Parameters<typeof source97.agentReviewCompactionHooks>[1]}>({kind: 'struct', denyUnknown: false, fields: {"scope": {shape: {kind: 'ref', resolve: () => codec94.shape}}}}),
  "agent_approve_compaction_hook": defineSerde<{readonly "request": Parameters<typeof source97.agentApproveCompactionHook>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec95.shape}}}}),
  "agent_revoke_compaction_hook": defineSerde<{readonly "request": Parameters<typeof source97.agentRevokeCompactionHook>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec96.shape}}}}),
  "agent_prepare_workspace_submission": defineSerde<{readonly "request": Parameters<typeof source98.agentPrepareWorkspaceSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}}}),
  "agent_read_workspace_submission_prepare_status": defineSerde<{readonly "request": Parameters<typeof source98.agentReadWorkspaceSubmissionPrepareStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}}}),
  "agent_list_workspace_file_deliveries": defineSerde<{readonly "request": Parameters<typeof source99.agentListWorkspaceFileDeliveries>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec98.shape}}}}),
  "agent_acknowledge_workspace_file_delivery": defineSerde<{readonly "request": Parameters<typeof source99.agentAcknowledgeWorkspaceFileDelivery>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec99.shape}}}}),
  "agent_report_workspace_file_delivery": defineSerde<{readonly "result": Parameters<typeof source100.agentReportWorkspaceFileDelivery>[1]}>({kind: 'struct', denyUnknown: false, fields: {"result": {shape: {kind: 'ref', resolve: () => codec100.shape}}}}),
  "agent_report_workspace_successor": defineSerde<{readonly "result": Parameters<typeof source100.agentReportWorkspaceSuccessor>[1]}>({kind: 'struct', denyUnknown: false, fields: {"result": {shape: {kind: 'ref', resolve: () => codec101.shape}}}}),
  "agent_restore_workspace_submission": defineSerde<{readonly "request": Parameters<typeof source98.agentRestoreWorkspaceSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec102.shape}}}}),
  "agent_prepare_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentPrepareWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec103.shape}}}}),
  "agent_prepare_next_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentPrepareNextWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec104.shape}}}}),
  "agent_recover_next_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentRecoverNextWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec105.shape}}}}),
  "agent_restore_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentRestoreWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_approve_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentApproveWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec107.shape}}}}),
  "agent_revoke_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentRevokeWorkspace>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec107.shape}}}}),
  "agent_publish_workspace_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentPublishWorkspaceProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec108.shape}}}}),
  "agent_workspace_proposal_application": defineSerde<{readonly "request": Parameters<typeof source103.agentWorkspaceProposalApplication>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec109.shape}}}}),
  "agent_workspace_editor_restoration": defineSerde<{readonly "request": Parameters<typeof source104.agentWorkspaceEditorRestoration>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec110.shape}}}}),
  "agent_workspace_undo_editor_restoration": defineSerde<{readonly "request": Parameters<typeof source105.agentWorkspaceUndoEditorRestoration>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec111.shape}}}}),
  "agent_workspace_proposal_undo": defineSerde<{readonly "request": Parameters<typeof source106.agentWorkspaceProposalUndo>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec112.shape}}}}),
  "agent_find_workspace_proposal_undo": defineSerde<{readonly "scope": Parameters<typeof source106.agentFindWorkspaceProposalUndo>[1]}>({kind: 'struct', denyUnknown: false, fields: {"scope": {shape: {kind: 'ref', resolve: () => codec113.shape}}}}),
  "agent_list_pending_workspace_undos": defineSerde<{readonly "request": Parameters<typeof source107.agentListPendingWorkspaceUndos>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec114.shape}}}}),
  "agent_list_pending_workspace_applications": defineSerde<{readonly "request": Parameters<typeof source108.agentListPendingWorkspaceApplications>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec115.shape}}}}),
  "agent_find_workspace_proposal_application": defineSerde<{readonly "request": Parameters<typeof source103.agentFindWorkspaceProposalApplication>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec116.shape}}}}),
  "agent_latest_workspace_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentLatestWorkspaceProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_reject_workspace_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentRejectWorkspaceProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec116.shape}}}}),
  "agent_review_workspace_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentReviewWorkspaceProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec116.shape}}}}),
  "agent_review_workspace_proposal_file": defineSerde<{readonly "request": Parameters<typeof source102.agentReviewWorkspaceProposalFile>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec117.shape}}}}),
  "agent_review_workspace": defineSerde<{readonly "request": Parameters<typeof source109.agentReviewWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_review_workspace_binding": defineSerde<{readonly "request": Parameters<typeof source109.agentReviewWorkspaceBinding>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec107.shape}}}}),
  "agent_list_workspace_reviews": defineSerde<{readonly "request": Parameters<typeof source109.agentListWorkspaceReviews>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec118.shape}}}}),
  "agent_find_workspace_discard": defineSerde<{readonly "request": Parameters<typeof source110.agentFindWorkspaceDiscard>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_preview_workspace_discard": defineSerde<{readonly "request": Parameters<typeof source111.agentPreviewWorkspaceDiscard>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_discard_workspace": defineSerde<{readonly "request": Parameters<typeof source111.agentDiscardWorkspace>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec119.shape}}}}),
  "agent_review_workspace_file": defineSerde<{readonly "request": Parameters<typeof source109.agentReviewWorkspaceFile>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec120.shape}}}}),
  "agent_start_workspace_submission": defineSerde<{readonly "request": Parameters<typeof source112.agentStartWorkspaceSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec121.shape}}}}),
  "agent_read_workspace_start_status": defineSerde<{readonly "request": Parameters<typeof source112.agentReadWorkspaceStartStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec121.shape}}}}),
  "agent_read_workspace_compaction_start_status": defineSerde<{readonly "request": Parameters<typeof source113.agentReadWorkspaceCompactionStartStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec122.shape}}}}),
  "agent_resume_workspace_child": defineSerde<{readonly "parentConversationId": Parameters<typeof source89.agentResumeWorkspaceChild>[5]; readonly "childConversationId": Parameters<typeof source89.agentResumeWorkspaceChild>[6]; readonly "resourceId": Parameters<typeof source89.agentResumeWorkspaceChild>[7]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}, "resourceId": {shape: {kind: 'uuid'}}}}),
  "agent_resume_note_child": defineSerde<{readonly "parentConversationId": Parameters<typeof source115.agentResumeNoteChild>[4]; readonly "childConversationId": Parameters<typeof source115.agentResumeNoteChild>[5]; readonly "pageId": Parameters<typeof source115.agentResumeNoteChild>[6]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}, "pageId": {shape: {kind: 'uuid'}}}}),
  "agent_resume_linked_note_child": defineSerde<{readonly "parentConversationId": Parameters<typeof source115.agentResumeLinkedNoteChild>[4]; readonly "childConversationId": Parameters<typeof source115.agentResumeLinkedNoteChild>[5]; readonly "readingNoteId": Parameters<typeof source115.agentResumeLinkedNoteChild>[6]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}, "readingNoteId": {shape: {kind: 'uuid'}}}}),
  "agent_steer_workspace_turn": defineSerde<{readonly "request": Parameters<typeof source116.agentSteerWorkspaceTurn>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec123.shape}}}}),
  "agent_read_workspace_steering_recovery": defineSerde<{readonly "request": Parameters<typeof source117.agentReadWorkspaceSteeringRecovery>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec124.shape}}}}),
  "agent_read_workspace_input_queue": defineSerde<{readonly "request": Parameters<typeof source118.agentReadWorkspaceInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec125.shape}}}}),
  "agent_read_workspace_input_queue_edit_status": defineSerde<{readonly "request": Parameters<typeof source118.agentReadWorkspaceInputQueueEditStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec126.shape}}}}),
  "agent_list_unstarted_workspace_queue_admissions": defineSerde<{readonly "request": Parameters<typeof source119.agentListUnstartedWorkspaceQueueAdmissions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec127.shape}}}}),
  "agent_edit_workspace_input_queue": defineSerde<{readonly "request": Parameters<typeof source118.agentEditWorkspaceInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec126.shape}}}}),
  "agent_prepare_workspace_queue_preview": defineSerde<{readonly "request": Parameters<typeof source120.agentPrepareWorkspaceQueuePreview>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec128.shape}}}}),
  "agent_read_workspace_queue_preview_prepare_status": defineSerde<{readonly "request": Parameters<typeof source120.agentReadWorkspaceQueuePreviewPrepareStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec128.shape}}}}),
  "agent_prepare_workspace_queued_compaction": defineSerde<{readonly "request": Parameters<typeof source121.agentPrepareWorkspaceQueuedCompaction>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec129.shape}}}}),
  "agent_read_workspace_queued_compaction": defineSerde<{readonly "request": Parameters<typeof source121.agentReadWorkspaceQueuedCompaction>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec130.shape}}}}),
  "agent_settle_workspace_queued_compaction": defineSerde<{readonly "request": Parameters<typeof source121.agentSettleWorkspaceQueuedCompaction>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec131.shape}}}}),
  "agent_read_pending_workspace_queue_preview": defineSerde<{readonly "request": Parameters<typeof source120.agentReadPendingWorkspaceQueuePreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec125.shape}}}}),
  "agent_cancel_workspace_queue_preview": defineSerde<{readonly "request": Parameters<typeof source120.agentCancelWorkspaceQueuePreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec132.shape}}}}),
  "agent_read_workspace_queue_preview_cancel_status": defineSerde<{readonly "request": Parameters<typeof source120.agentReadWorkspaceQueuePreviewCancelStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec132.shape}}}}),
  "agent_start_workspace_queued_submission": defineSerde<{readonly "request": Parameters<typeof source112.agentStartWorkspaceQueuedSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec133.shape}}}}),
  "agent_read_workspace_queued_start_status": defineSerde<{readonly "request": Parameters<typeof source112.agentReadWorkspaceQueuedStartStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec133.shape}}}}),
  "agent_rename_conversation": defineSerde<{readonly "request": Parameters<typeof source67.agentRenameConversation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec134.shape}}}}),
  "agent_read_conversation_rename_status": defineSerde<{readonly "request": Parameters<typeof source67.agentReadConversationRenameStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec134.shape}}}}),
  "agent_create_bound_conversation": defineSerde<{readonly "request": Parameters<typeof source67.agentCreateBoundConversation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec135.shape}}}}),
  "agent_read_bound_conversation_creation_status": defineSerde<{readonly "request": Parameters<typeof source67.agentReadBoundConversationCreationStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec135.shape}}}}),
  "agent_read_child_creation_status": defineSerde<{readonly "request": Parameters<typeof source122.agentReadChildCreationStatus>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec136.shape}}}}),
  "agent_search_conversations": defineSerde<{readonly "request": Parameters<typeof source126.agentSearchConversations>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec141.shape}}}}),
  "agent_fork_conversation": defineSerde<{readonly "request": Parameters<typeof source127.agentForkConversation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec142.shape}}}}),
  "agent_read_conversation_fork_status": defineSerde<{readonly "request": Parameters<typeof source127.agentReadConversationForkStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec142.shape}}}}),
  "agent_rollback_conversation": defineSerde<{readonly "request": Parameters<typeof source128.agentRollbackConversation>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec143.shape}}}}),
  "agent_read_rollback_authorization_status": defineSerde<{readonly "request": Parameters<typeof source128.agentReadRollbackAuthorizationStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec144.shape}}}}),
  "agent_read_conversation_fork_origin": defineSerde<{readonly "request": Parameters<typeof source129.agentReadConversationForkOrigin>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec145.shape}}}}),
  "agent_delete_conversation": defineSerde<{readonly "request": Parameters<typeof source130.agentDeleteConversation>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec146.shape}}}}),
  "agent_delete_conversations_batch": defineSerde<{readonly "requests": Parameters<typeof source130.agentDeleteConversationsBatch>[2]}>({kind: 'struct', denyUnknown: false, fields: {"requests": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => codec146.shape}}}}}),
  "agent_read_conversation_deletion_status": defineSerde<{readonly "request": Parameters<typeof source130.agentReadConversationDeletionStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec146.shape}}}}),
  "list_projects": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "get_content_storage_report": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "get_content_gc_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "scan_content_storage": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "start_content_gc": defineSerde<{readonly "includeGracePeriod": Parameters<typeof source133.startContentGc>[2]}>({kind: 'struct', denyUnknown: false, fields: {"includeGracePeriod": {shape: {kind: 'bool'}}}}),
  "cancel_content_gc": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "get_docling_settings": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "get_docling_model_storage": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "delete_docling_models": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "get_docling_model_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "check_docling_model_update": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "download_docling_models": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "save_docling_settings": defineSerde<{readonly "draft": Parameters<typeof source134.saveDoclingSettings>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec148.shape}}}}),
  "get_docling_service_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "ping_docling_service": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "connect_docling_service": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "disconnect_docling_service": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "start_docling_parse_task": defineSerde<{readonly "itemId": Parameters<typeof source134.startDoclingParseTask>[1]; readonly "attachmentId": Parameters<typeof source134.startDoclingParseTask>[2]; readonly "force": Parameters<typeof source134.startDoclingParseTask>[3]}>({kind: 'struct', denyUnknown: false, fields: {"itemId": {shape: {kind: 'string'}}, "attachmentId": {shape: {kind: 'string'}}, "force": {shape: {kind: 'option', item: {kind: 'bool'}}}}}),
  "get_docling_parse_task": defineSerde<{readonly "taskId": Parameters<typeof source134.getDoclingParseTask>[1]}>({kind: 'struct', denyUnknown: false, fields: {"taskId": {shape: {kind: 'string'}}}}),
  "cancel_docling_parse_task": defineSerde<{readonly "taskId": Parameters<typeof source134.cancelDoclingParseTask>[1]}>({kind: 'struct', denyUnknown: false, fields: {"taskId": {shape: {kind: 'string'}}}}),
  "list_docling_parse_runs": defineSerde<{readonly "itemId": Parameters<typeof source134.listDoclingParseRuns>[1]}>({kind: 'struct', denyUnknown: false, fields: {"itemId": {shape: {kind: 'string'}}}}),
  "get_docling_parse_run": defineSerde<{readonly "runId": Parameters<typeof source134.getDoclingParseRun>[1]}>({kind: 'struct', denyUnknown: false, fields: {"runId": {shape: {kind: 'string'}}}}),
  "get_docling_page_overlay": defineSerde<{readonly "attachmentId": Parameters<typeof source134.getDoclingPageOverlay>[1]; readonly "pageIndex": Parameters<typeof source134.getDoclingPageOverlay>[2]; readonly "parseRunId": Parameters<typeof source134.getDoclingPageOverlay>[3]}>({kind: 'struct', denyUnknown: false, fields: {"attachmentId": {shape: {kind: 'string'}}, "pageIndex": {shape: {kind: 'u32'}}, "parseRunId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "get_chatgpt_account_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "start_chatgpt_login": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "cancel_chatgpt_login": defineSerde<{readonly "loginId": Parameters<typeof source135.cancelChatgptLogin>[1]}>({kind: 'struct', denyUnknown: false, fields: {"loginId": {shape: {kind: 'string'}}}}),
  "logout_chatgpt": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "set_ai_credential": defineSerde<{readonly "providerId": Parameters<typeof source135.setAiCredential>[1]; readonly "apiKey": Parameters<typeof source135.setAiCredential>[2]}>({kind: 'struct', denyUnknown: false, fields: {"providerId": {shape: {kind: 'string'}}, "apiKey": {shape: {kind: 'string'}}}}),
  "delete_ai_credential": defineSerde<{readonly "providerId": Parameters<typeof source135.deleteAiCredential>[1]}>({kind: 'struct', denyUnknown: false, fields: {"providerId": {shape: {kind: 'string'}}}}),
  "get_llm_configuration": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "save_llm_provider_config": defineSerde<{readonly "draft": Parameters<typeof source135.saveLlmProviderConfig>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec149.shape}}}}),
  "save_llm_model_routes": defineSerde<{readonly "drafts": Parameters<typeof source135.saveLlmModelRoutes>[2]}>({kind: 'struct', denyUnknown: false, fields: {"drafts": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => codec150.shape}}}}}),
  "fetch_llm_provider_models": defineSerde<{readonly "providerId": Parameters<typeof source135.fetchLlmProviderModels>[3]; readonly "refresh": Parameters<typeof source135.fetchLlmProviderModels>[5]}>({kind: 'struct', denyUnknown: false, fields: {"providerId": {shape: {kind: 'string'}}, "refresh": {shape: {kind: 'option', item: {kind: 'bool'}}}}}),
  "get_codex_catalog_versions": defineSerde<{readonly "refresh": Parameters<typeof source136.getCodexCatalogVersions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"refresh": {shape: {kind: 'option', item: {kind: 'bool'}}}}}),
  "select_codex_catalog_version": defineSerde<{readonly "version": Parameters<typeof source136.selectCodexCatalogVersion>[1]}>({kind: 'struct', denyUnknown: false, fields: {"version": {shape: {kind: 'string'}}}}),
  "preview_ai_task": defineSerde<{readonly "draft": Parameters<typeof source135.previewAiTask>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec152.shape}}}}),
  "start_ai_run": defineSerde<{readonly "draft": Parameters<typeof source135.startAiRun>[4]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec152.shape}}}}),
  "get_ai_run": defineSerde<{readonly "runId": Parameters<typeof source135.getAiRun>[2]}>({kind: 'struct', denyUnknown: false, fields: {"runId": {shape: {kind: 'string'}}}}),
  "get_latest_ai_run": defineSerde<{readonly "taskKind": Parameters<typeof source135.getLatestAiRun>[1]; readonly "scopeObjectId": Parameters<typeof source135.getLatestAiRun>[2]}>({kind: 'struct', denyUnknown: false, fields: {"taskKind": {shape: {kind: 'string'}}, "scopeObjectId": {shape: {kind: 'string'}}}}),
  "cancel_ai_run": defineSerde<{readonly "runId": Parameters<typeof source135.cancelAiRun>[2]}>({kind: 'struct', denyUnknown: false, fields: {"runId": {shape: {kind: 'string'}}}}),
  "create_project": defineSerde<{readonly "draft": Parameters<typeof source131.createProject>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec166.shape}}}}),
  "list_note_pages": defineSerde<{readonly "query": Parameters<typeof source144.listNotePages>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => codec167.shape}}}}}),
  "list_note_favorites": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "reorder_note_favorites": defineSerde<{readonly "request": Parameters<typeof source144.reorderNoteFavorites>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec168.shape}}}}),
  "commit_note_navigation": defineSerde<{readonly "request": Parameters<typeof source144.commitNoteNavigation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec169.shape}}}}),
  "create_note_page": defineSerde<{readonly "draft": Parameters<typeof source144.createNotePage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec170.shape}}}}),
  "update_note_page": defineSerde<{readonly "request": Parameters<typeof source144.updateNotePage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec171.shape}}}}),
  "move_note_page": defineSerde<{readonly "request": Parameters<typeof source144.moveNotePage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec172.shape}}}}),
  "duplicate_note_page": defineSerde<{readonly "pageId": Parameters<typeof source144.duplicateNotePage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}}}),
  "set_note_page_status": defineSerde<{readonly "request": Parameters<typeof source144.setNotePageStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec173.shape}}}}),
  "apply_note_metadata_batch": defineSerde<{readonly "request": Parameters<typeof source144.applyNoteMetadataBatch>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec174.shape}}}}),
  "replay_note_metadata_batch": defineSerde<{readonly "request": Parameters<typeof source144.replayNoteMetadataBatch>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec175.shape}}}}),
  "list_note_page_metadata": defineSerde<{readonly "ids": Parameters<typeof source144.listNotePageMetadata>[1]}>({kind: 'struct', denyUnknown: false, fields: {"ids": {shape: {kind: 'array', item: {kind: 'string'}}}}}),
  "permanently_delete_note_page": defineSerde<{readonly "request": Parameters<typeof source144.permanentlyDeleteNotePage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec176.shape}}}}),
  "load_note_document": defineSerde<{readonly "pageId": Parameters<typeof source144.loadNoteDocument>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}}}),
  "load_note_index_documents": defineSerde<{readonly "pageIds": Parameters<typeof source144.loadNoteIndexDocuments>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageIds": {shape: {kind: 'array', item: {kind: 'string'}}}}}),
  "query_note_page_catalog": defineSerde<{readonly "query": Parameters<typeof source144.queryNotePageCatalog>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'ref', resolve: () => codec4.shape}}}}),
  "agent_preview_note_context": defineSerde<{readonly "request": Parameters<typeof source145.agentPreviewNoteContext>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec177.shape}}}}),
  "agent_prepare_note_queue_preview": defineSerde<{readonly "request": Parameters<typeof source153.agentPrepareNoteQueuePreview>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec186.shape}}}}),
  "agent_read_pending_note_queue_preview": defineSerde<{readonly "request": Parameters<typeof source153.agentReadPendingNoteQueuePreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec187.shape}}}}),
  "agent_cancel_note_queue_preview": defineSerde<{readonly "request": Parameters<typeof source153.agentCancelNoteQueuePreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec188.shape}}}}),
  "agent_start_note_queued_submission": defineSerde<{readonly "request": Parameters<typeof source154.agentStartNoteQueuedSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec189.shape}}}}),
  "agent_list_unstarted_note_queue_admissions": defineSerde<{readonly "request": Parameters<typeof source155.agentListUnstartedNoteQueueAdmissions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec190.shape}}}}),
  "agent_steer_note_turn": defineSerde<{readonly "request": Parameters<typeof source156.agentSteerNoteTurn>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec191.shape}}}}),
  "agent_read_note_steering_recovery": defineSerde<{readonly "request": Parameters<typeof source156.agentReadNoteSteeringRecovery>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec192.shape}}}}),
  "agent_read_note_input_queue": defineSerde<{readonly "request": Parameters<typeof source157.agentReadNoteInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec187.shape}}}}),
  "agent_read_note_input_queue_edit_status": defineSerde<{readonly "request": Parameters<typeof source157.agentReadNoteInputQueueEditStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec193.shape}}}}),
  "agent_edit_note_input_queue": defineSerde<{readonly "request": Parameters<typeof source157.agentEditNoteInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec193.shape}}}}),
  "agent_prepare_note_submission": defineSerde<{readonly "request": Parameters<typeof source158.agentPrepareNoteSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec194.shape}}}}),
  "agent_restore_note_submission": defineSerde<{readonly "request": Parameters<typeof source158.agentRestoreNoteSubmission>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec195.shape}}}}),
  "agent_list_unstarted_note_submissions": defineSerde<{readonly "request": Parameters<typeof source158.agentListUnstartedNoteSubmissions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec196.shape}}}}),
  "agent_review_note_rewrite": defineSerde<{readonly "request": Parameters<typeof source159.agentReviewNoteRewrite>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec197.shape}}}}),
  "agent_reject_note_rewrite": defineSerde<{readonly "request": Parameters<typeof source160.agentRejectNoteRewrite>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec198.shape}}}}),
  "agent_note_rejection_status": defineSerde<{readonly "request": Parameters<typeof source160.agentNoteRejectionStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec197.shape}}}}),
  "agent_accept_note_rewrite": defineSerde<{readonly "request": Parameters<typeof source161.agentAcceptNoteRewrite>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec199.shape}}}}),
  "agent_note_application_status": defineSerde<{readonly "request": Parameters<typeof source161.agentNoteApplicationStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec197.shape}}}}),
  "agent_undo_note_rewrite": defineSerde<{readonly "request": Parameters<typeof source162.agentUndoNoteRewrite>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec200.shape}}}}),
  "agent_note_undo_status": defineSerde<{readonly "request": Parameters<typeof source162.agentNoteUndoStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec197.shape}}}}),
  "agent_preview_reading_note_context": defineSerde<{readonly "request": Parameters<typeof source163.agentPreviewLinkedNoteContext>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec201.shape}}}}),
  "agent_prepare_linked_note_submission": defineSerde<{readonly "request": Parameters<typeof source164.agentPrepareLinkedNoteSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec202.shape}}}}),
  "agent_restore_linked_note_submission": defineSerde<{readonly "request": Parameters<typeof source164.agentRestoreLinkedNoteSubmission>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec203.shape}}}}),
  "agent_start_linked_note_submission": defineSerde<{readonly "request": Parameters<typeof source165.agentStartLinkedNoteSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec204.shape}}}}),
  "agent_list_unstarted_linked_note_submissions": defineSerde<{readonly "request": Parameters<typeof source166.agentListUnstartedLinkedNoteSubmissions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec205.shape}}}}),
  "agent_start_note_submission": defineSerde<{readonly "request": Parameters<typeof source167.agentStartNoteSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec206.shape}}}}),
  "agent_start_compaction": defineSerde<{readonly "request": Parameters<typeof source113.agentStartCompaction>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec122.shape}}}}),
  "agent_prepare_workspace_compaction": defineSerde<{readonly "request": Parameters<typeof source168.agentPrepareWorkspaceCompaction>[2]; readonly "expectedRevision": Parameters<typeof source168.agentPrepareWorkspaceCompaction>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}, "expectedRevision": {shape: {kind: 'u64'}}}}),
  "agent_read_workspace_compaction_prepare_status": defineSerde<{readonly "request": Parameters<typeof source168.agentReadWorkspaceCompactionPrepareStatus>[1]; readonly "expectedRevision": Parameters<typeof source168.agentReadWorkspaceCompactionPrepareStatus>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}, "expectedRevision": {shape: {kind: 'u64'}}}}),
  "agent_restore_workspace_compaction": defineSerde<{readonly "request": Parameters<typeof source168.agentRestoreWorkspaceCompaction>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec102.shape}}}}),
  "agent_read_context_usage": defineSerde<{readonly "request": Parameters<typeof source169.agentReadContextUsage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec207.shape}}}}),
  "agent_spawn_note_child": defineSerde<{readonly "request": Parameters<typeof source115.agentSpawnNoteChild>[4]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec208.shape}}}}),
  "agent_get_web_access_policy": defineSerde<{readonly "conversationId": Parameters<typeof source170.agentGetWebAccessPolicy>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_set_global_web_access": defineSerde<{readonly "enabled": Parameters<typeof source170.agentSetGlobalWebAccess>[1]}>({kind: 'struct', denyUnknown: false, fields: {"enabled": {shape: {kind: 'bool'}}}}),
  "agent_set_conversation_web_access": defineSerde<{readonly "conversationId": Parameters<typeof source170.agentSetConversationWebAccess>[1]; readonly "mode": Parameters<typeof source170.agentSetConversationWebAccess>[2]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}, "mode": {shape: {kind: 'ref', resolve: () => codec219.shape}}}}),
  "save_note_document": defineSerde<{readonly "request": Parameters<typeof source144.saveNoteDocument>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec210.shape}}}}),
  "resolve_note_conflict": defineSerde<{readonly "request": Parameters<typeof source144.resolveNoteConflict>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec211.shape}}}}),
  "load_note_revision": defineSerde<{readonly "pageId": Parameters<typeof source144.loadNoteRevision>[1]; readonly "revisionId": Parameters<typeof source144.loadNoteRevision>[2]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}, "revisionId": {shape: {kind: 'string'}}}}),
  "list_note_revisions": defineSerde<{readonly "pageId": Parameters<typeof source144.listNoteRevisions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}}}),
  "set_note_revision_pinned": defineSerde<{readonly "pageId": Parameters<typeof source144.setNoteRevisionPinned>[1]; readonly "revisionId": Parameters<typeof source144.setNoteRevisionPinned>[2]; readonly "isPinned": Parameters<typeof source144.setNoteRevisionPinned>[3]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}, "revisionId": {shape: {kind: 'string'}}, "isPinned": {shape: {kind: 'bool'}}}}),
  "restore_note_revision": defineSerde<{readonly "pageId": Parameters<typeof source144.restoreNoteRevision>[1]; readonly "revisionId": Parameters<typeof source144.restoreNoteRevision>[2]; readonly "expectedRevision": Parameters<typeof source144.restoreNoteRevision>[3]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}, "revisionId": {shape: {kind: 'string'}}, "expectedRevision": {shape: {kind: 'i64'}}}}),
  "upsert_note_link": defineSerde<{readonly "draft": Parameters<typeof source144.upsertNoteLink>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec215.shape}}}}),
  "remove_note_link": defineSerde<{readonly "id": Parameters<typeof source144.removeNoteLink>[1]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}}}),
  "list_note_links": defineSerde<{readonly "pageId": Parameters<typeof source144.listNoteLinks>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}}}),
  "list_note_source_labels": defineSerde<{readonly "pageIds": Parameters<typeof source144.listNoteSourceLabels>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageIds": {shape: {kind: 'array', item: {kind: 'string'}}}}}),
  "list_note_backlinks": defineSerde<{readonly "targetKind": Parameters<typeof source144.listNoteBacklinks>[1]; readonly "targetId": Parameters<typeof source144.listNoteBacklinks>[2]}>({kind: 'struct', denyUnknown: false, fields: {"targetKind": {shape: {kind: 'string'}}, "targetId": {shape: {kind: 'string'}}}}),
  "import_note_asset": defineSerde<{readonly "request": Parameters<typeof source144.importNoteAsset>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec217.shape}}}}),
  "cancel_note_asset_import": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "read_note_asset": defineSerde<{readonly "id": Parameters<typeof source144.readNoteAsset>[1]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}}}),
  "export_notes": defineSerde<{readonly "request": Parameters<typeof source144.exportNotes>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec218.shape}}}}),
  "cancel_note_export": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "list_note_tags": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "ensure_note_tag": defineSerde<{readonly "name": Parameters<typeof source144.ensureNoteTag>[1]}>({kind: 'struct', denyUnknown: false, fields: {"name": {shape: {kind: 'string'}}}}),
  "confirm_app_quit": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_plugin_tools_pending": defineSerde<{readonly "conversationId": Parameters<typeof source171.agentPluginToolsPending>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}}}),
  "agent_plugin_tools_decide": defineSerde<{readonly "conversationId": Parameters<typeof source171.agentPluginToolsDecide>[1]; readonly "requestId": Parameters<typeof source171.agentPluginToolsDecide>[2]; readonly "decision": Parameters<typeof source171.agentPluginToolsDecide>[3]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}, "requestId": {shape: {kind: 'uuid'}}, "decision": {shape: {kind: 'ref', resolve: () => codec220Arg.shape}}}}),
  "agent_get_conversation_goal": defineSerde<{readonly "conversationId": Parameters<typeof source172.agentGetConversationGoal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'option', item: {kind: 'uuid'}}, default: null}}}),
  "agent_set_conversation_goal": defineSerde<{readonly "request": Parameters<typeof source172.agentSetConversationGoal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec221Arg.shape}}}}),
  "agent_get_conversation_goal_policy": defineSerde<{readonly "conversationId": Parameters<typeof source172.agentGetConversationGoalPolicy>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'option', item: {kind: 'uuid'}}, default: null}}}),
  "agent_set_conversation_goal_policy": defineSerde<{readonly "conversationId": Parameters<typeof source172.agentSetConversationGoalPolicy>[1]; readonly "allowed": Parameters<typeof source172.agentSetConversationGoalPolicy>[2]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}, "allowed": {shape: {kind: 'bool'}}}}),
  "agent_list_conversation_goal_history": defineSerde<{readonly "conversationId": Parameters<typeof source172.agentListConversationGoalHistory>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'option', item: {kind: 'uuid'}}, default: null}}}),
  "core_list_fonts": defineSerde<{readonly "includeSystem": Parameters<typeof source173.coreListFonts>[1]; readonly "refresh": Parameters<typeof source173.coreListFonts>[2]}>({kind: 'struct', denyUnknown: false, fields: {"includeSystem": {shape: {kind: 'option', item: {kind: 'bool'}}, default: null}, "refresh": {shape: {kind: 'option', item: {kind: 'bool'}}, default: null}}}),
  "core_font_face_css": defineSerde<{readonly "families": Parameters<typeof source173.coreFontFaceCss>[1]; readonly "mode": Parameters<typeof source173.coreFontFaceCss>[2]}>({kind: 'struct', denyUnknown: false, fields: {"families": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}, default: null}, "mode": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => codec222Arg.shape}}, default: null}}}),
  "core_embed_svg_fonts": defineSerde<{readonly "svg": Parameters<typeof source173.coreEmbedSvgFonts>[1]; readonly "families": Parameters<typeof source173.coreEmbedSvgFonts>[2]}>({kind: 'struct', denyUnknown: false, fields: {"svg": {shape: {kind: 'string'}}, "families": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}, default: null}}}),
  "agent_read_conversation_bootstrap": defineSerde<{readonly "conversationId": Parameters<typeof source174.agentReadConversationBootstrap>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conversationId": {shape: {kind: 'uuid'}}}}),
  "agent_read_history_window": defineSerde<{readonly "request": Parameters<typeof source175.agentReadHistoryWindow>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec223Arg.shape}}}}),
  "check_dictionary_words": defineSerde<{readonly "words": Parameters<typeof source66.checkDictionaryWords>[1]}>({kind: 'struct', denyUnknown: false, fields: {"words": {shape: {kind: 'array', item: {kind: 'string'}}}}}),
  "suggest_dictionary_word": defineSerde<{readonly "word": Parameters<typeof source66.suggestDictionaryWord>[1]; readonly "limit": Parameters<typeof source66.suggestDictionaryWord>[2]}>({kind: 'struct', denyUnknown: false, fields: {"word": {shape: {kind: 'string'}}, "limit": {shape: {kind: 'option', item: {kind: 'u32'}}, default: null}}}),
  "list_user_dictionary_words": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "add_user_dictionary_word": defineSerde<{readonly "word": Parameters<typeof source176.addUserDictionaryWord>[1]}>({kind: 'struct', denyUnknown: false, fields: {"word": {shape: {kind: 'string'}}}}),
  "remove_user_dictionary_word": defineSerde<{readonly "word": Parameters<typeof source176.removeUserDictionaryWord>[1]}>({kind: 'struct', denyUnknown: false, fields: {"word": {shape: {kind: 'string'}}}}),
  "get_dictionary_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "download_dictionary": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "cancel_dictionary_download": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "delete_dictionary_assets": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "lookup_dictionary_word": defineSerde<{readonly "word": Parameters<typeof source66.lookupDictionaryWord>[1]}>({kind: 'struct', denyUnknown: false, fields: {"word": {shape: {kind: 'string'}}}}),
} as const;
