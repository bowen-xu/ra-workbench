// One-time migration of lib.rs command arguments at Workbench c54f796. State/App/Webview parameters stay host-owned.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {PageCatalogQuerySerde as codec4} from "../../notes/catalog/model.mts";
import {ConceptCaptureDraftSerde as codec23} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/capture";
import {CommitSerde as codec30} from "../../hbs-storage/index.mts";
import {DraftCommitSerde as codec31} from "../../notes/draft.mts";
import {WriteDraftSerde as codec32} from "../../structured-resources/index.mts";
import {PatchDraftSerde as codec33} from "../../structured-resources/index.mts";
import {ReviewDraftSerde as codec34} from "../../structured-resources/index.mts";
import {HistoryDraftSerde as codec35} from "../../structured-resources/index.mts";
import {AdoptionDraftSerde as codec36} from "../../structured-resources/index.mts";
import {LegacyImportDraftSerde as codec37} from "../../structured-resources/index.mts";
import {StartupImportDraftSerde as codec38} from "../../structured-resources/index.mts";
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
import {RequestSerde as codec77} from "../../agent/writing-child-commands.mts";
import {InterruptRequestSerde as codec78} from "../../agent/turn-commands.mts";
import {TaskObservationRequestSerde as codec79} from "../../agent/turn-commands.mts";
import {InstallRequestSerde as codec80} from "../../agent/mcp-commands.mts";
import {CreateVersionRequestSerde as codec81} from "../../agent/git-commands.mts";
import {ListVersionsRequestSerde as codec82} from "../../agent/git-commands.mts";
import {InitializeRequestSerde as codec83} from "../../agent/git-commands.mts";
import {BranchRequestSerde as codec84} from "../../agent/git-commands.mts";
import {DiffVersionsRequestSerde as codec85} from "../../agent/git-commands.mts";
import {RestoreVersionRequestSerde as codec86} from "../../agent/git-commands.mts";
import {RestoreScopeRequestSerde as codec87} from "../../agent/git-commands.mts";
import {CreateRequestSerde as codec88} from "../../agent/git-workspace-commands.mts";
import {ListRequestSerde as codec89} from "../../agent/git-workspace-commands.mts";
import {RemoveRequestSerde as codec90} from "../../agent/git-workspace-commands.mts";
import {ReadFileRequestSerde as codec91} from "../../agent/git-version-commands.mts";
import {ReadRequestSerde as codec92} from "../../agent/instruction-trust-commands.mts";
import {UpdateRequestSerde as codec93} from "../../agent/instruction-trust-commands.mts";
import {ScopeSerde as codec94} from "../../agent/compaction-hook-commands.mts";
import {ApproveRequestSerde as codec95} from "../../agent/compaction-hook-commands.mts";
import {RevokeRequestSerde as codec96} from "../../agent/compaction-hook-commands.mts";
import {PrepareRequestSerde as codec97} from "../../agent/writing-commands.mts";
import {RequestSerde as codec98} from "../../agent/writing-delivery-commands.mts";
import {AcknowledgeSerde as codec99} from "../../agent/writing-delivery-commands.mts";
import {ResultInputSerde as codec100} from "../../agent/writing-delivery-tool.mts";
import {SuccessorResultSerde as codec101} from "../../agent/writing-delivery-tool.mts";
import {RestoreRequestSerde as codec102} from "../../agent/writing-commands.mts";
import {PrepareRequestSerde as codec103} from "../../agent/writing-workspace-commands.mts";
import {PrepareNextRequestSerde as codec104} from "../../agent/writing-workspace-commands.mts";
import {NextIdentitySerde as codec105} from "../../agent/writing-workspace-commands.mts";
import {ScopeSerde as codec106} from "../../agent/writing-workspace-commands.mts";
import {ConfirmationSerde as codec107} from "../../agent/writing-workspace-commands.mts";
import {PublishRequestSerde as codec108} from "../../agent/writing-proposal-commands.mts";
import {RequestSerde as codec109} from "../../agent/writing-application-commands.mts";
import {RequestSerde as codec110} from "../../agent/writing-application-commands/restoration.mts";
import {RequestSerde as codec111} from "../../agent/writing-application-commands/undo-restoration.mts";
import {RequestSerde as codec112} from "../../agent/writing-application-commands/undo.mts";
import {ScopeSerde as codec113} from "../../agent/writing-application-commands.mts";
import {ListRequestSerde as codec114} from "../../agent/writing-application-commands/undo/discovery.mts";
import {ListRequestSerde as codec115} from "../../agent/writing-application-commands/discovery.mts";
import {ProposalRequestSerde as codec116} from "../../agent/writing-proposal-commands.mts";
import {ProposalFileRequestSerde as codec117} from "../../agent/writing-proposal-commands.mts";
import {HistoryRequestSerde as codec118} from "../../agent/writing-review-commands.mts";
import {DiscardConfirmationSerde as codec119} from "../../agent/writing-discard-commands.mts";
import {FileRequestSerde as codec120} from "../../agent/writing-review-commands.mts";
import {StartRequestSerde as codec121} from "../../agent/writing-start.mts";
import {StartRequestSerde as codec122} from "../../agent/compaction-commands.mts";
import {SteerRequestSerde as codec123} from "../../agent/writing-steer.mts";
import {RecoveryRequestSerde as codec124} from "../../agent/writing-steering-recovery.mts";
import {ReadRequestSerde as codec125} from "../../agent/writing-queue.mts";
import {EditRequestSerde as codec126} from "../../agent/writing-queue.mts";
import {RequestSerde as codec127} from "../../agent/writing-queue-admissions.mts";
import {QueuePreviewRequestSerde as codec128} from "../../agent/writing-queue-preview/prepare.mts";
import {PrepareSerde as codec129} from "../../agent/writing-queued-compaction.mts";
import {ReadSerde as codec130} from "../../agent/writing-queued-compaction.mts";
import {SettleSerde as codec131} from "../../agent/writing-queued-compaction.mts";
import {CancelRequestSerde as codec132} from "../../agent/writing-queue-preview/cancel.mts";
import {QueuedStartRequestSerde as codec133} from "../../agent/writing-start.mts";
import {RenameRequestSerde as codec134} from "../../agent/catalog-commands.mts";
import {CreateBoundRequestSerde as codec135} from "../../agent/catalog-commands.mts";
import {RequestSerde as codec136} from "../../agent/child-creation/status.mts";
import {RequestSerde as codec137} from "../../agent/paper-migration.mts";
import {ReadRequestSerde as codec138} from "../../agent/paper-queue.mts";
import {EditRequestSerde as codec139} from "../../agent/paper-queue.mts";
import {SteerRequestSerde as codec140} from "../../agent/paper-steer.mts";
import {SearchRequestSerde as codec141} from "../../agent/search-commands.mts";
import {ForkRequestSerde as codec142} from "../../agent/fork-commands.mts";
import {RollbackRequestSerde as codec143} from "../../agent/rollback-commands.mts";
import {AuthorizationStatusRequestSerde as codec144} from "../../agent/rollback-commands.mts";
import {OriginRequestSerde as codec145} from "../../agent/fork-origin-commands.mts";
import {DeleteRequestSerde as codec146} from "../../agent/deletion-commands.mts";
import {DoclingSettingsDraftSerde as codec148} from "../../docling/model.mts";
import {LlmProviderConfigDraftSerde as codec149} from "../../ai/model.wire.mts";
import {LlmModelRouteDraftSerde as codec150} from "../../ai/model.wire.mts";
import {AiProviderSettingsDraftSerde as codec151} from "../../ai/model.wire.mts";
import {AiTaskSpecDraftSerde as codec152} from "@research-assistant/workbench-backend-sdk/generation";
import {PaperAnalysisStartDraftSerde as codec153} from "../../ai/paper-analysis-contracts.wire.mts";
import {AiCandidateRevisionDraftSerde as codec154} from "@research-assistant/workbench-backend-sdk/candidate-review/contracts";
import {AiOverviewFieldConfirmationDraftSerde as codec155} from "@research-assistant/workbench-backend-sdk/paper-confirmation/contracts";
import {AiOverviewConfirmationUndoDraftSerde as codec156} from "@research-assistant/workbench-backend-sdk/paper-confirmation/contracts";
import {AiPaperReviewConfirmationDraftSerde as codec157} from "@research-assistant/workbench-backend-sdk/paper-confirmation/contracts";
import {AiPaperReviewConfirmationUndoDraftSerde as codec158} from "@research-assistant/workbench-backend-sdk/paper-confirmation/contracts";
import {AiReviewDecisionDraftSerde as codec159} from "@research-assistant/workbench-backend-sdk/candidate-review/contracts";
import {AiSuggestionItemDecisionDraftSerde as codec160} from "@research-assistant/workbench-backend-sdk/candidate-review/items";
import {AiCitationAssessmentDraftSerde as codec161} from "@research-assistant/workbench-backend-sdk/candidate-review/contracts";
import {AiAttentionFeedbackDraftSerde as codec162} from "../../ai/model.wire.mts";
import {AiCandidateSummaryVersionDraftSerde as codec163} from "../../ai/model.wire.mts";
import {AiCandidateSummarySelectionDraftSerde as codec164} from "../../ai/model.wire.mts";
import {AiCandidateSummaryDiscardDraftSerde as codec165} from "../../ai/model.wire.mts";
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
import {PaperContextRequestSerde as codec178} from "../../ai/paper-reading-contracts.mts";
import {PrepareRequestSerde as codec179} from "../../ai/paper-reading-contracts.mts";
import {PrepareRequestSerde as codec180} from "../../agent/reading-submission.mts";
import {StartRequestSerde as codec181} from "../../agent/reading-start.mts";
import {ReceiptSerde as codec182} from "../../agent/reading-submission.mts";
import {RequestSerde as codec183} from "../../agent/paper-recovery.mts";
import {RequestSerde as codec184} from "../../agent/reading-sources.mts";
import {RequestSerde as codec185} from "../../agent/reading-child-commands.mts";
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
import {RequestSerde as codec201} from "../../notes/reading-agent-context.mts";
import {PrepareRequestSerde as codec202} from "../../agent/reading-note-submission.mts";
import {ReceiptSerde as codec203} from "../../agent/reading-note-submission.mts";
import {StartRequestSerde as codec204} from "../../agent/reading-note-start.mts";
import {RequestSerde as codec205} from "../../agent/reading-note-recovery.mts";
import {StartRequestSerde as codec206} from "../../agent/note-start.mts";
import {WindowUsageRequestSerde as codec207} from "../../agent/context-usage-commands.mts";
import {RequestSerde as codec208} from "../../agent/note-child-commands.mts";
import {ReadingRequestSerde as codec209} from "../../agent/note-child-commands.mts";
import {NoteDocumentSaveRequestSerde as codec210} from "../../notes/model.mts";
import {RequestSerde as codec211} from "../../notes/conflict-resolution.mts";
import {ReadingNoteListQuerySerde as codec212} from "../../notes/model.mts";
import {ReadingNoteDraftSerde as codec213} from "../../notes/model.mts";
import {ReadingNoteUpdateSerde as codec214} from "../../notes/model.mts";
import {NoteLinkDraftSerde as codec215} from "../../notes/model.mts";
import {NoteSearchQuerySerde as codec216} from "../../notes/model.mts";
import {NoteAssetImportRequestSerde as codec217} from "../../notes/assets.mts";
import {NoteExportRequestSerde as codec218} from "../../notes/transfer.mts";
import {ConceptMergeDraftSerde as codec219} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/identity";
import {ConceptSplitDraftSerde as codec220} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/identity";
import {IdentityRequestV1Serde as codec221} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/identity";
import {DefinitionClaimDraftSerde as codec222} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/manual";
import {RelationAssertionDraftSerde as codec223} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/relation";
import {ConceptRetrievalPreviewDraftSerde as codec224} from "@research-assistant/workbench-backend-sdk/concept-retrieval";
import {SharedFoundationsDraftSerde as codec225} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/algorithms";
import type * as source1 from "../../runtime-plugins/management/commands.mts";
import type * as source55 from "../../hbs-commands.mts";
import type * as source56 from "../../notes/draft.mts";
import type * as source57 from "../../application-update.mts";
import type * as source58 from "../../structured-resources.mts";
import type * as source59 from "../../agent/context-session/configuration.mts";
import type * as source61 from "../../agent/text-tools/decisions.mts";
import type * as source62 from "../../agent/text-tools/note-review/index.mts";
import type * as source63 from "../../agent/text-tools/editor-barrier.mts";
import type * as source64 from "../../ai/word-explanation.mts";
import type * as source65 from "../../ai/word-explanation-repository.mts";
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
import type * as source89 from "../../agent/writing-child-commands.mts";
import type * as source90 from "../../agent/turn-commands.mts";
import type * as source91 from "../../agent/mcp-commands.mts";
import type * as source92 from "../../agent/compile-result-commands.mts";
import type * as source93 from "../../agent/git-commands.mts";
import type * as source94 from "../../agent/git-workspace-commands.mts";
import type * as source95 from "../../agent/git-version-commands.mts";
import type * as source96 from "../../agent/instruction-trust-commands.mts";
import type * as source97 from "../../agent/compaction-hook-commands.mts";
import type * as source98 from "../../agent/writing-commands.mts";
import type * as source99 from "../../agent/writing-delivery-commands.mts";
import type * as source100 from "../../agent/writing-delivery-tool.mts";
import type * as source101 from "../../agent/writing-workspace-commands.mts";
import type * as source102 from "../../agent/writing-proposal-commands.mts";
import type * as source103 from "../../agent/writing-application-commands.mts";
import type * as source104 from "../../agent/writing-application-commands/restoration.mts";
import type * as source105 from "../../agent/writing-application-commands/undo-restoration.mts";
import type * as source106 from "../../agent/writing-application-commands/undo.mts";
import type * as source107 from "../../agent/writing-application-commands/undo/discovery.mts";
import type * as source108 from "../../agent/writing-application-commands/discovery.mts";
import type * as source109 from "../../agent/writing-review-commands.mts";
import type * as source110 from "../../agent/writing-discard-commands.mts";
import type * as source111 from "../../agent/writing-discard-commands/actions.mts";
import type * as source112 from "../../agent/writing-start.mts";
import type * as source113 from "../../agent/compaction-commands.mts";
import type * as source114 from "../../agent/reading-child-commands.mts";
import type * as source115 from "../../agent/note-child-commands.mts";
import type * as source116 from "../../agent/writing-steer.mts";
import type * as source117 from "../../agent/writing-steering-recovery.mts";
import type * as source118 from "../../agent/writing-queue.mts";
import type * as source119 from "../../agent/writing-queue-admissions.mts";
import type * as source120 from "../../agent/writing-queue-preview.mts";
import type * as source121 from "../../agent/writing-queued-compaction.mts";
import type * as source122 from "../../agent/child-creation/status.mts";
import type * as source123 from "../../agent/paper-migration.mts";
import type * as source124 from "../../agent/paper-queue.mts";
import type * as source125 from "../../agent/paper-steer.mts";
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
import type * as source137 from "../model-settings.mts";
import type * as source138 from "../../ai/paper-context/prepare.mts";
import type * as source139 from "../paper-history.mts";
import type * as source140 from "../../runtime-plugins/literature-analysis/commands.mts";
import type * as source141 from "../paper-portrait-history.mts";
import type * as source142 from "../paper-confirmation.mts";
import type * as source143 from "../candidate-review.mts";
import type * as source144 from "../../notes/index.mts";
import type * as source145 from "../../notes/agent-context.mts";
import type * as source146 from "../../ai/paper-context/preview.mts";
import type * as source147 from "../../agent/reading-submission.mts";
import type * as source148 from "../../agent/reading-submission/prepare-status.mts";
import type * as source149 from "../../agent/reading-start/status.mts";
import type * as source150 from "../../agent/paper-recovery.mts";
import type * as source151 from "../../agent/reading-sources.mts";
import type * as source152 from "../../agent/reading-start.mts";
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
import type * as source163 from "../../notes/reading-agent-context.mts";
import type * as source164 from "../../agent/reading-note-submission.mts";
import type * as source165 from "../../agent/reading-note-start.mts";
import type * as source166 from "../../agent/reading-note-recovery.mts";
import type * as source167 from "../../agent/note-start.mts";
import type * as source168 from "../../agent/compaction-commands/preparation.mts";
import type * as source169 from "../../agent/context-usage-commands.mts";
import type * as source170 from "../concept-identity.mts";
import type * as source171 from "../concept-capture.mts";
import type * as source172 from "../manual-definitions.mts";
import type * as source173 from "../manual-relations.mts";
import type * as source174 from "../../runtime-plugins/literature-index/commands.mts";
import type * as source175 from "../../runtime-plugins/literature-retrieval/commands.mts";
import type * as source176 from "../concept-algorithms.mts";
export const commandArgumentCodecs = {
  "list_runtime_plugin_packages": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "list_managed_plugins": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "install_managed_plugin": defineSerde<{readonly "source": Parameters<typeof source1.installManagedPlugin>[1]; readonly "expectedRevision": Parameters<typeof source1.installManagedPlugin>[2]}>({kind: 'struct', denyUnknown: false, fields: {"source": {shape: {kind: 'string'}}, "expectedRevision": {shape: {kind: 'string'}}}}),
  "set_managed_plugin_enabled": defineSerde<{readonly "pluginId": Parameters<typeof source1.setManagedPluginEnabled>[1]; readonly "enabled": Parameters<typeof source1.setManagedPluginEnabled>[2]; readonly "expectedRevision": Parameters<typeof source1.setManagedPluginEnabled>[3]}>({kind: 'struct', denyUnknown: false, fields: {"pluginId": {shape: {kind: 'string'}}, "enabled": {shape: {kind: 'bool'}}, "expectedRevision": {shape: {kind: 'string'}}}}),
  "uninstall_managed_plugin": defineSerde<{readonly "pluginId": Parameters<typeof source1.uninstallManagedPlugin>[1]; readonly "expectedRevision": Parameters<typeof source1.uninstallManagedPlugin>[2]}>({kind: 'struct', denyUnknown: false, fields: {"pluginId": {shape: {kind: 'string'}}, "expectedRevision": {shape: {kind: 'string'}}}}),
  "hbs_read_document": defineSerde<{readonly "kind": Parameters<typeof source55.hbsReadDocument>[1]; readonly "resourceId": Parameters<typeof source55.hbsReadDocument>[2]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}}}),
  "hbs_commit_document": defineSerde<{readonly "kind": Parameters<typeof source55.hbsCommitDocument>[2]; readonly "resourceId": Parameters<typeof source55.hbsCommitDocument>[3]; readonly "request": Parameters<typeof source55.hbsCommitDocument>[4]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}, "request": {shape: {kind: 'ref', resolve: () => codec30.shape}}}}),
  "publish_note_draft": defineSerde<{readonly "resourceId": Parameters<typeof source56.publishNoteDraft>[1]; readonly "request": Parameters<typeof source56.publishNoteDraft>[2]}>({kind: 'struct', denyUnknown: false, fields: {"resourceId": {shape: {kind: 'string'}}, "request": {shape: {kind: 'ref', resolve: () => codec31.shape}}}}),
  "hbs_read_preservation": defineSerde<{readonly "kind": Parameters<typeof source55.hbsReadPreservation>[2]; readonly "resourceId": Parameters<typeof source55.hbsReadPreservation>[3]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}}}),
  "hbs_save_preservation": defineSerde<{readonly "kind": Parameters<typeof source55.hbsSavePreservation>[2]; readonly "resourceId": Parameters<typeof source55.hbsSavePreservation>[3]; readonly "checkpoint": Parameters<typeof source55.hbsSavePreservation>[4]}>({kind: 'struct', denyUnknown: false, fields: {"kind": {shape: {kind: 'string'}}, "resourceId": {shape: {kind: 'string'}}, "checkpoint": {shape: {kind: 'json'}}}}),
  "application_update_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "application_update_check": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "application_update_download": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "application_update_pause": defineSerde<{readonly "paused": Parameters<typeof source57.applicationUpdatePause>[2]}>({kind: 'struct', denyUnknown: false, fields: {"paused": {shape: {kind: 'bool'}}}}),
  "application_update_install": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "structured_list_resources": defineSerde<{readonly "paperId": Parameters<typeof source58.structuredListResources>[1]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "structured_get_resource": defineSerde<{readonly "resourceId": Parameters<typeof source58.structuredGetResource>[1]}>({kind: 'struct', denyUnknown: false, fields: {"resourceId": {shape: {kind: 'string'}}}}),
  "structured_get_resource_version": defineSerde<{readonly "resourceId": Parameters<typeof source58.structuredGetResourceVersion>[1]; readonly "revision": Parameters<typeof source58.structuredGetResourceVersion>[2]}>({kind: 'struct', denyUnknown: false, fields: {"resourceId": {shape: {kind: 'string'}}, "revision": {shape: {kind: 'i64'}}}}),
  "structured_get_resource_sources": defineSerde<{readonly "resourceId": Parameters<typeof source58.structuredGetResourceSources>[2]}>({kind: 'struct', denyUnknown: false, fields: {"resourceId": {shape: {kind: 'string'}}}}),
  "structured_create_template": defineSerde<{readonly "title": Parameters<typeof source58.structuredCreateTemplate>[1]; readonly "requestId": Parameters<typeof source58.structuredCreateTemplate>[2]; readonly "conversationId": Parameters<typeof source58.structuredCreateTemplate>[3]}>({kind: 'struct', denyUnknown: false, fields: {"title": {shape: {kind: 'string'}}, "requestId": {shape: {kind: 'string'}}, "conversationId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "structured_write_resource": defineSerde<{readonly "draft": Parameters<typeof source58.structuredWriteResource>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec32.shape}}}}),
  "structured_patch_resource": defineSerde<{readonly "draft": Parameters<typeof source58.structuredPatchResource>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec33.shape}}}}),
  "structured_review_resource": defineSerde<{readonly "draft": Parameters<typeof source58.structuredReviewResource>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec34.shape}}}}),
  "structured_restore_resource_history": defineSerde<{readonly "draft": Parameters<typeof source58.structuredRestoreResourceHistory>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec35.shape}}}}),
  "structured_bind_template": defineSerde<{readonly "draft": Parameters<typeof source58.structuredBindTemplate>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec36.shape}}}}),
  "structured_import_legacy": defineSerde<{readonly "draft": Parameters<typeof source58.structuredImportLegacy>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec37.shape}}}}),
  "structured_resource_import_startup": defineSerde<{readonly "draft": Parameters<typeof source58.structuredResourceImportStartup>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec38.shape}}}}),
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
  "save_word_explanation": defineSerde<{readonly "draft": Parameters<typeof source65.saveWordExplanation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'json'}}}}),
  "list_word_explanations": defineSerde<{readonly "attachmentId": Parameters<typeof source65.listWordExplanations>[1]; readonly "contentSha256": Parameters<typeof source65.listWordExplanations>[2]}>({kind: 'struct', denyUnknown: false, fields: {"attachmentId": {shape: {kind: 'string'}}, "contentSha256": {shape: {kind: 'string'}}}}),
  "delete_word_explanation": defineSerde<{readonly "id": Parameters<typeof source65.deleteWordExplanation>[1]; readonly "attachmentId": Parameters<typeof source65.deleteWordExplanation>[2]; readonly "contentSha256": Parameters<typeof source65.deleteWordExplanation>[3]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}, "attachmentId": {shape: {kind: 'string'}}, "contentSha256": {shape: {kind: 'string'}}}}),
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
  "agent_spawn_writing_child": defineSerde<{readonly "request": Parameters<typeof source89.agentSpawnWritingChild>[5]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec77.shape}}}}),
  "agent_interrupt_turn": defineSerde<{readonly "request": Parameters<typeof source90.agentInterruptTurn>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec78.shape}}}}),
  "agent_observe_task": defineSerde<{readonly "request": Parameters<typeof source90.agentObserveTask>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec79.shape}}}}),
  "agent_install_mcp_runtime": defineSerde<{readonly "request": Parameters<typeof source91.agentInstallMcpRuntime>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec80.shape}}}}),
  "agent_list_mcp_servers": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "agent_revoke_mcp_server": defineSerde<{readonly "serverId": Parameters<typeof source91.agentRevokeMcpServer>[2]}>({kind: 'struct', denyUnknown: false, fields: {"serverId": {shape: {kind: 'string'}}}}),
  "read_agent_compile_pdf": defineSerde<{readonly "resultId": Parameters<typeof source92.readAgentCompilePdf>[1]; readonly "conversationId": Parameters<typeof source92.readAgentCompilePdf>[2]; readonly "requestId": Parameters<typeof source92.readAgentCompilePdf>[3]; readonly "turnId": Parameters<typeof source92.readAgentCompilePdf>[4]; readonly "contextSnapshotId": Parameters<typeof source92.readAgentCompilePdf>[5]; readonly "manuscriptId": Parameters<typeof source92.readAgentCompilePdf>[6]; readonly "leaseId": Parameters<typeof source92.readAgentCompilePdf>[7]; readonly "manifestHash": Parameters<typeof source92.readAgentCompilePdf>[8]}>({kind: 'struct', denyUnknown: false, fields: {"resultId": {shape: {kind: 'string'}}, "conversationId": {shape: {kind: 'string'}}, "requestId": {shape: {kind: 'string'}}, "turnId": {shape: {kind: 'string'}}, "contextSnapshotId": {shape: {kind: 'string'}}, "manuscriptId": {shape: {kind: 'string'}}, "leaseId": {shape: {kind: 'string'}}, "manifestHash": {shape: {kind: 'string'}}}}),
  "read_agent_compile_synctex": defineSerde<{readonly "resultId": Parameters<typeof source92.readAgentCompileSynctex>[1]; readonly "conversationId": Parameters<typeof source92.readAgentCompileSynctex>[2]; readonly "requestId": Parameters<typeof source92.readAgentCompileSynctex>[3]; readonly "turnId": Parameters<typeof source92.readAgentCompileSynctex>[4]; readonly "contextSnapshotId": Parameters<typeof source92.readAgentCompileSynctex>[5]; readonly "manuscriptId": Parameters<typeof source92.readAgentCompileSynctex>[6]; readonly "leaseId": Parameters<typeof source92.readAgentCompileSynctex>[7]; readonly "manifestHash": Parameters<typeof source92.readAgentCompileSynctex>[8]}>({kind: 'struct', denyUnknown: false, fields: {"resultId": {shape: {kind: 'string'}}, "conversationId": {shape: {kind: 'string'}}, "requestId": {shape: {kind: 'string'}}, "turnId": {shape: {kind: 'string'}}, "contextSnapshotId": {shape: {kind: 'string'}}, "manuscriptId": {shape: {kind: 'string'}}, "leaseId": {shape: {kind: 'string'}}, "manifestHash": {shape: {kind: 'string'}}}}),
  "forward_agent_compile_synctex": defineSerde<{readonly "resultId": Parameters<typeof source92.forwardAgentCompileSynctex>[2]; readonly "conversationId": Parameters<typeof source92.forwardAgentCompileSynctex>[3]; readonly "requestId": Parameters<typeof source92.forwardAgentCompileSynctex>[4]; readonly "turnId": Parameters<typeof source92.forwardAgentCompileSynctex>[5]; readonly "contextSnapshotId": Parameters<typeof source92.forwardAgentCompileSynctex>[6]; readonly "manuscriptId": Parameters<typeof source92.forwardAgentCompileSynctex>[7]; readonly "leaseId": Parameters<typeof source92.forwardAgentCompileSynctex>[8]; readonly "manifestHash": Parameters<typeof source92.forwardAgentCompileSynctex>[9]; readonly "relativePath": Parameters<typeof source92.forwardAgentCompileSynctex>[10]; readonly "line": Parameters<typeof source92.forwardAgentCompileSynctex>[11]; readonly "column": Parameters<typeof source92.forwardAgentCompileSynctex>[12]}>({kind: 'struct', denyUnknown: false, fields: {"resultId": {shape: {kind: 'string'}}, "conversationId": {shape: {kind: 'string'}}, "requestId": {shape: {kind: 'string'}}, "turnId": {shape: {kind: 'string'}}, "contextSnapshotId": {shape: {kind: 'string'}}, "manuscriptId": {shape: {kind: 'string'}}, "leaseId": {shape: {kind: 'string'}}, "manifestHash": {shape: {kind: 'string'}}, "relativePath": {shape: {kind: 'string'}}, "line": {shape: {kind: 'u32'}}, "column": {shape: {kind: 'u32'}}}}),
  "inverse_agent_compile_synctex": defineSerde<{readonly "resultId": Parameters<typeof source92.inverseAgentCompileSynctex>[2]; readonly "conversationId": Parameters<typeof source92.inverseAgentCompileSynctex>[3]; readonly "requestId": Parameters<typeof source92.inverseAgentCompileSynctex>[4]; readonly "turnId": Parameters<typeof source92.inverseAgentCompileSynctex>[5]; readonly "contextSnapshotId": Parameters<typeof source92.inverseAgentCompileSynctex>[6]; readonly "manuscriptId": Parameters<typeof source92.inverseAgentCompileSynctex>[7]; readonly "leaseId": Parameters<typeof source92.inverseAgentCompileSynctex>[8]; readonly "manifestHash": Parameters<typeof source92.inverseAgentCompileSynctex>[9]; readonly "page": Parameters<typeof source92.inverseAgentCompileSynctex>[10]; readonly "x": Parameters<typeof source92.inverseAgentCompileSynctex>[11]; readonly "y": Parameters<typeof source92.inverseAgentCompileSynctex>[12]}>({kind: 'struct', denyUnknown: false, fields: {"resultId": {shape: {kind: 'string'}}, "conversationId": {shape: {kind: 'string'}}, "requestId": {shape: {kind: 'string'}}, "turnId": {shape: {kind: 'string'}}, "contextSnapshotId": {shape: {kind: 'string'}}, "manuscriptId": {shape: {kind: 'string'}}, "leaseId": {shape: {kind: 'string'}}, "manifestHash": {shape: {kind: 'string'}}, "page": {shape: {kind: 'u32'}}, "x": {shape: {kind: 'f64'}}, "y": {shape: {kind: 'f64'}}}}),
  "agent_create_manuscript_git_version": defineSerde<{readonly "request": Parameters<typeof source93.agentCreateManuscriptGitVersion>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec81.shape}}}}),
  "agent_list_manuscript_git_versions": defineSerde<{readonly "request": Parameters<typeof source93.agentListManuscriptGitVersions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec82.shape}}}}),
  "agent_initialize_manuscript_git_repository": defineSerde<{readonly "request": Parameters<typeof source93.agentInitializeManuscriptGitRepository>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec83.shape}}}}),
  "agent_list_manuscript_git_branches": defineSerde<{readonly "manuscriptId": Parameters<typeof source93.agentListManuscriptGitBranches>[1]}>({kind: 'struct', denyUnknown: false, fields: {"manuscriptId": {shape: {kind: 'uuid'}}}}),
  "agent_create_manuscript_git_branch": defineSerde<{readonly "request": Parameters<typeof source93.agentCreateManuscriptGitBranch>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec84.shape}}}}),
  "agent_delete_manuscript_git_branch": defineSerde<{readonly "request": Parameters<typeof source93.agentDeleteManuscriptGitBranch>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec84.shape}}}}),
  "agent_diff_manuscript_git_versions": defineSerde<{readonly "request": Parameters<typeof source93.agentDiffManuscriptGitVersions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec85.shape}}}}),
  "agent_restore_manuscript_git_version": defineSerde<{readonly "request": Parameters<typeof source93.agentRestoreManuscriptGitVersion>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec86.shape}}}}),
  "agent_latest_manuscript_git_restore_scope": defineSerde<{readonly "request": Parameters<typeof source93.agentLatestManuscriptGitRestoreScope>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec87.shape}}}}),
  "agent_create_git_worktree": defineSerde<{readonly "request": Parameters<typeof source94.agentCreateGitWorktree>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec88.shape}}}}),
  "agent_list_git_worktrees": defineSerde<{readonly "request": Parameters<typeof source94.agentListGitWorktrees>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec89.shape}}}}),
  "agent_remove_git_worktree": defineSerde<{readonly "request": Parameters<typeof source94.agentRemoveGitWorktree>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec90.shape}}}}),
  "agent_read_manuscript_git_version_file": defineSerde<{readonly "request": Parameters<typeof source95.agentReadManuscriptGitVersionFile>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec91.shape}}}}),
  "agent_read_manuscript_instruction_trust": defineSerde<{readonly "request": Parameters<typeof source96.agentReadManuscriptInstructionTrust>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec92.shape}}}}),
  "agent_update_manuscript_instruction_trust": defineSerde<{readonly "request": Parameters<typeof source96.agentUpdateManuscriptInstructionTrust>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec93.shape}}}}),
  "agent_review_compaction_hooks": defineSerde<{readonly "scope": Parameters<typeof source97.agentReviewCompactionHooks>[1]}>({kind: 'struct', denyUnknown: false, fields: {"scope": {shape: {kind: 'ref', resolve: () => codec94.shape}}}}),
  "agent_approve_compaction_hook": defineSerde<{readonly "request": Parameters<typeof source97.agentApproveCompactionHook>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec95.shape}}}}),
  "agent_revoke_compaction_hook": defineSerde<{readonly "request": Parameters<typeof source97.agentRevokeCompactionHook>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec96.shape}}}}),
  "agent_prepare_writing_submission": defineSerde<{readonly "request": Parameters<typeof source98.agentPrepareWritingSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}}}),
  "agent_read_writing_submission_prepare_status": defineSerde<{readonly "request": Parameters<typeof source98.agentReadWritingSubmissionPrepareStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}}}),
  "agent_list_writing_file_deliveries": defineSerde<{readonly "request": Parameters<typeof source99.agentListWritingFileDeliveries>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec98.shape}}}}),
  "agent_acknowledge_writing_file_delivery": defineSerde<{readonly "request": Parameters<typeof source99.agentAcknowledgeWritingFileDelivery>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec99.shape}}}}),
  "agent_report_writing_file_delivery": defineSerde<{readonly "result": Parameters<typeof source100.agentReportWritingFileDelivery>[1]}>({kind: 'struct', denyUnknown: false, fields: {"result": {shape: {kind: 'ref', resolve: () => codec100.shape}}}}),
  "agent_report_writing_successor_workspace": defineSerde<{readonly "result": Parameters<typeof source100.agentReportWritingSuccessorWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"result": {shape: {kind: 'ref', resolve: () => codec101.shape}}}}),
  "agent_restore_writing_submission": defineSerde<{readonly "request": Parameters<typeof source98.agentRestoreWritingSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec102.shape}}}}),
  "agent_prepare_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentPrepareWritingWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec103.shape}}}}),
  "agent_prepare_next_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentPrepareNextWritingWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec104.shape}}}}),
  "agent_recover_next_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentRecoverNextWritingWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec105.shape}}}}),
  "agent_restore_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentRestoreWritingWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_approve_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentApproveWritingWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec107.shape}}}}),
  "agent_revoke_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source101.agentRevokeWritingWorkspace>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec107.shape}}}}),
  "agent_publish_writing_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentPublishWritingProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec108.shape}}}}),
  "agent_writing_proposal_application": defineSerde<{readonly "request": Parameters<typeof source103.agentWritingProposalApplication>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec109.shape}}}}),
  "agent_writing_editor_restoration": defineSerde<{readonly "request": Parameters<typeof source104.agentWritingEditorRestoration>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec110.shape}}}}),
  "agent_writing_undo_editor_restoration": defineSerde<{readonly "request": Parameters<typeof source105.agentWritingUndoEditorRestoration>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec111.shape}}}}),
  "agent_writing_proposal_undo": defineSerde<{readonly "request": Parameters<typeof source106.agentWritingProposalUndo>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec112.shape}}}}),
  "agent_find_writing_proposal_undo": defineSerde<{readonly "scope": Parameters<typeof source106.agentFindWritingProposalUndo>[1]}>({kind: 'struct', denyUnknown: false, fields: {"scope": {shape: {kind: 'ref', resolve: () => codec113.shape}}}}),
  "agent_list_pending_writing_undos": defineSerde<{readonly "request": Parameters<typeof source107.agentListPendingWritingUndos>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec114.shape}}}}),
  "agent_list_pending_writing_applications": defineSerde<{readonly "request": Parameters<typeof source108.agentListPendingWritingApplications>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec115.shape}}}}),
  "agent_find_writing_proposal_application": defineSerde<{readonly "request": Parameters<typeof source103.agentFindWritingProposalApplication>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec116.shape}}}}),
  "agent_latest_writing_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentLatestWritingProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_reject_writing_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentRejectWritingProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec116.shape}}}}),
  "agent_review_writing_proposal": defineSerde<{readonly "request": Parameters<typeof source102.agentReviewWritingProposal>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec116.shape}}}}),
  "agent_review_writing_proposal_file": defineSerde<{readonly "request": Parameters<typeof source102.agentReviewWritingProposalFile>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec117.shape}}}}),
  "agent_review_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source109.agentReviewWritingWorkspace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_review_writing_workspace_binding": defineSerde<{readonly "request": Parameters<typeof source109.agentReviewWritingWorkspaceBinding>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec107.shape}}}}),
  "agent_list_writing_workspace_reviews": defineSerde<{readonly "request": Parameters<typeof source109.agentListWritingWorkspaceReviews>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec118.shape}}}}),
  "agent_find_writing_workspace_discard": defineSerde<{readonly "request": Parameters<typeof source110.agentFindWritingWorkspaceDiscard>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_preview_writing_workspace_discard": defineSerde<{readonly "request": Parameters<typeof source111.agentPreviewWritingWorkspaceDiscard>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec106.shape}}}}),
  "agent_discard_writing_workspace": defineSerde<{readonly "request": Parameters<typeof source111.agentDiscardWritingWorkspace>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec119.shape}}}}),
  "agent_review_writing_workspace_file": defineSerde<{readonly "request": Parameters<typeof source109.agentReviewWritingWorkspaceFile>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec120.shape}}}}),
  "agent_start_writing_submission": defineSerde<{readonly "request": Parameters<typeof source112.agentStartWritingSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec121.shape}}}}),
  "agent_read_writing_start_status": defineSerde<{readonly "request": Parameters<typeof source112.agentReadWritingStartStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec121.shape}}}}),
  "agent_read_writing_compaction_start_status": defineSerde<{readonly "request": Parameters<typeof source113.agentReadWritingCompactionStartStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec122.shape}}}}),
  "agent_resume_writing_child": defineSerde<{readonly "parentConversationId": Parameters<typeof source89.agentResumeWritingChild>[5]; readonly "childConversationId": Parameters<typeof source89.agentResumeWritingChild>[6]; readonly "manuscriptId": Parameters<typeof source89.agentResumeWritingChild>[7]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}, "manuscriptId": {shape: {kind: 'uuid'}}}}),
  "agent_resume_paper_child": defineSerde<{readonly "parentConversationId": Parameters<typeof source114.agentResumePaperChild>[4]; readonly "childConversationId": Parameters<typeof source114.agentResumePaperChild>[5]; readonly "paperId": Parameters<typeof source114.agentResumePaperChild>[6]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}, "paperId": {shape: {kind: 'string'}}}}),
  "agent_resume_note_child": defineSerde<{readonly "parentConversationId": Parameters<typeof source115.agentResumeNoteChild>[4]; readonly "childConversationId": Parameters<typeof source115.agentResumeNoteChild>[5]; readonly "pageId": Parameters<typeof source115.agentResumeNoteChild>[6]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}, "pageId": {shape: {kind: 'uuid'}}}}),
  "agent_resume_reading_note_child": defineSerde<{readonly "parentConversationId": Parameters<typeof source115.agentResumeReadingNoteChild>[4]; readonly "childConversationId": Parameters<typeof source115.agentResumeReadingNoteChild>[5]; readonly "readingNoteId": Parameters<typeof source115.agentResumeReadingNoteChild>[6]}>({kind: 'struct', denyUnknown: false, fields: {"parentConversationId": {shape: {kind: 'uuid'}}, "childConversationId": {shape: {kind: 'uuid'}}, "readingNoteId": {shape: {kind: 'uuid'}}}}),
  "agent_steer_writing_turn": defineSerde<{readonly "request": Parameters<typeof source116.agentSteerWritingTurn>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec123.shape}}}}),
  "agent_read_writing_steering_recovery": defineSerde<{readonly "request": Parameters<typeof source117.agentReadWritingSteeringRecovery>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec124.shape}}}}),
  "agent_read_writing_input_queue": defineSerde<{readonly "request": Parameters<typeof source118.agentReadWritingInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec125.shape}}}}),
  "agent_read_writing_input_queue_edit_status": defineSerde<{readonly "request": Parameters<typeof source118.agentReadWritingInputQueueEditStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec126.shape}}}}),
  "agent_list_unstarted_writing_queue_admissions": defineSerde<{readonly "request": Parameters<typeof source119.agentListUnstartedWritingQueueAdmissions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec127.shape}}}}),
  "agent_edit_writing_input_queue": defineSerde<{readonly "request": Parameters<typeof source118.agentEditWritingInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec126.shape}}}}),
  "agent_prepare_writing_queue_preview": defineSerde<{readonly "request": Parameters<typeof source120.agentPrepareWritingQueuePreview>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec128.shape}}}}),
  "agent_read_writing_queue_preview_prepare_status": defineSerde<{readonly "request": Parameters<typeof source120.agentReadWritingQueuePreviewPrepareStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec128.shape}}}}),
  "agent_prepare_writing_queued_compaction": defineSerde<{readonly "request": Parameters<typeof source121.agentPrepareWritingQueuedCompaction>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec129.shape}}}}),
  "agent_read_writing_queued_compaction": defineSerde<{readonly "request": Parameters<typeof source121.agentReadWritingQueuedCompaction>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec130.shape}}}}),
  "agent_settle_writing_queued_compaction": defineSerde<{readonly "request": Parameters<typeof source121.agentSettleWritingQueuedCompaction>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec131.shape}}}}),
  "agent_read_pending_writing_queue_preview": defineSerde<{readonly "request": Parameters<typeof source120.agentReadPendingWritingQueuePreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec125.shape}}}}),
  "agent_cancel_writing_queue_preview": defineSerde<{readonly "request": Parameters<typeof source120.agentCancelWritingQueuePreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec132.shape}}}}),
  "agent_read_writing_queue_preview_cancel_status": defineSerde<{readonly "request": Parameters<typeof source120.agentReadWritingQueuePreviewCancelStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec132.shape}}}}),
  "agent_start_writing_queued_submission": defineSerde<{readonly "request": Parameters<typeof source112.agentStartWritingQueuedSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec133.shape}}}}),
  "agent_read_writing_queued_start_status": defineSerde<{readonly "request": Parameters<typeof source112.agentReadWritingQueuedStartStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec133.shape}}}}),
  "agent_rename_conversation": defineSerde<{readonly "request": Parameters<typeof source67.agentRenameConversation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec134.shape}}}}),
  "agent_read_conversation_rename_status": defineSerde<{readonly "request": Parameters<typeof source67.agentReadConversationRenameStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec134.shape}}}}),
  "agent_create_bound_conversation": defineSerde<{readonly "request": Parameters<typeof source67.agentCreateBoundConversation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec135.shape}}}}),
  "agent_read_bound_conversation_creation_status": defineSerde<{readonly "request": Parameters<typeof source67.agentReadBoundConversationCreationStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec135.shape}}}}),
  "agent_read_child_creation_status": defineSerde<{readonly "request": Parameters<typeof source122.agentReadChildCreationStatus>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec136.shape}}}}),
  "agent_migrate_paper_reading_history": defineSerde<{readonly "request": Parameters<typeof source123.agentMigratePaperReadingHistory>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec137.shape}}}}),
  "agent_read_paper_input_queue": defineSerde<{readonly "request": Parameters<typeof source124.agentReadPaperInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec138.shape}}}}),
  "agent_read_paper_input_queue_edit_status": defineSerde<{readonly "request": Parameters<typeof source124.agentReadPaperInputQueueEditStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec139.shape}}}}),
  "agent_edit_paper_input_queue": defineSerde<{readonly "request": Parameters<typeof source124.agentEditPaperInputQueue>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec139.shape}}}}),
  "agent_steer_paper_turn": defineSerde<{readonly "request": Parameters<typeof source125.agentSteerPaperTurn>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec140.shape}}}}),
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
  "parse_attachment_with_docling": defineSerde<{readonly "itemId": Parameters<typeof source134.parseAttachmentWithDocling>[1]; readonly "attachmentId": Parameters<typeof source134.parseAttachmentWithDocling>[2]; readonly "force": Parameters<typeof source134.parseAttachmentWithDocling>[3]}>({kind: 'struct', denyUnknown: false, fields: {"itemId": {shape: {kind: 'string'}}, "attachmentId": {shape: {kind: 'string'}}, "force": {shape: {kind: 'option', item: {kind: 'bool'}}}}}),
  "start_docling_parse_task": defineSerde<{readonly "itemId": Parameters<typeof source134.startDoclingParseTask>[1]; readonly "attachmentId": Parameters<typeof source134.startDoclingParseTask>[2]; readonly "force": Parameters<typeof source134.startDoclingParseTask>[3]}>({kind: 'struct', denyUnknown: false, fields: {"itemId": {shape: {kind: 'string'}}, "attachmentId": {shape: {kind: 'string'}}, "force": {shape: {kind: 'option', item: {kind: 'bool'}}}}}),
  "get_docling_parse_task": defineSerde<{readonly "taskId": Parameters<typeof source134.getDoclingParseTask>[1]}>({kind: 'struct', denyUnknown: false, fields: {"taskId": {shape: {kind: 'string'}}}}),
  "cancel_docling_parse_task": defineSerde<{readonly "taskId": Parameters<typeof source134.cancelDoclingParseTask>[1]}>({kind: 'struct', denyUnknown: false, fields: {"taskId": {shape: {kind: 'string'}}}}),
  "list_docling_parse_runs": defineSerde<{readonly "itemId": Parameters<typeof source134.listDoclingParseRuns>[1]}>({kind: 'struct', denyUnknown: false, fields: {"itemId": {shape: {kind: 'string'}}}}),
  "get_docling_parse_run": defineSerde<{readonly "runId": Parameters<typeof source134.getDoclingParseRun>[1]}>({kind: 'struct', denyUnknown: false, fields: {"runId": {shape: {kind: 'string'}}}}),
  "get_docling_page_overlay": defineSerde<{readonly "attachmentId": Parameters<typeof source134.getDoclingPageOverlay>[1]; readonly "pageIndex": Parameters<typeof source134.getDoclingPageOverlay>[2]; readonly "parseRunId": Parameters<typeof source134.getDoclingPageOverlay>[3]}>({kind: 'struct', denyUnknown: false, fields: {"attachmentId": {shape: {kind: 'string'}}, "pageIndex": {shape: {kind: 'u32'}}, "parseRunId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "get_ai_credential_summary": defineSerde<{readonly "providerId": Parameters<typeof source135.getAiCredentialSummary>[1]}>({kind: 'struct', denyUnknown: false, fields: {"providerId": {shape: {kind: 'string'}}}}),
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
  "list_ai_provider_overviews": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "save_ai_provider_settings": defineSerde<{readonly "draft": Parameters<typeof source137.saveAiProviderSettings>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec151.shape}}}}),
  "test_ai_provider": defineSerde<{readonly "providerId": Parameters<typeof source135.testAiProvider>[3]}>({kind: 'struct', denyUnknown: false, fields: {"providerId": {shape: {kind: 'string'}}}}),
  "preview_ai_task": defineSerde<{readonly "draft": Parameters<typeof source135.previewAiTask>[2]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec152.shape}}}}),
  "start_ai_run": defineSerde<{readonly "draft": Parameters<typeof source135.startAiRun>[4]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec152.shape}}}}),
  "prepare_paper_ai_reading_context": defineSerde<{readonly "paperId": Parameters<typeof source138.preparePaperAiReadingContext>[1]; readonly "attachmentIds": Parameters<typeof source138.preparePaperAiReadingContext>[2]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'string'}}, "attachmentIds": {shape: {kind: 'array', item: {kind: 'string'}}}}}),
  "prepare_paper_reading_bootstrap": defineSerde<{readonly "paperId": Parameters<typeof source139.preparePaperReadingBootstrap>[1]; readonly "attachmentIds": Parameters<typeof source139.preparePaperReadingBootstrap>[2]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'string'}}, "attachmentIds": {shape: {kind: 'array', item: {kind: 'string'}}}}}),
  "start_paper_analysis_workflow": defineSerde<{readonly "draft": Parameters<typeof source140.startPaperAnalysisWorkflow>[5]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec153.shape}}}}),
  "cancel_paper_analysis_workflow": defineSerde<{readonly "clientRequestId": Parameters<typeof source140.cancelPaperAnalysisWorkflow>[1]}>({kind: 'struct', denyUnknown: false, fields: {"clientRequestId": {shape: {kind: 'string'}}}}),
  "get_paper_analysis_workflow": defineSerde<{readonly "workflowId": Parameters<typeof source140.getPaperAnalysisWorkflow>[2]}>({kind: 'struct', denyUnknown: false, fields: {"workflowId": {shape: {kind: 'string'}}}}),
  "get_latest_paper_analysis_workflow": defineSerde<{readonly "paperId": Parameters<typeof source140.getLatestPaperAnalysisWorkflow>[2]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'string'}}}}),
  "list_paper_ai_reading_sessions": defineSerde<{readonly "paperId": Parameters<typeof source139.listPaperAiReadingSessions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'string'}}}}),
  "get_paper_ai_reading_session": defineSerde<{readonly "sessionId": Parameters<typeof source139.getPaperAiReadingSession>[1]}>({kind: 'struct', denyUnknown: false, fields: {"sessionId": {shape: {kind: 'string'}}}}),
  "get_paper_ai_reading_turn_debug_data": defineSerde<{readonly "turnId": Parameters<typeof source139.getPaperAiReadingTurnDebugData>[1]}>({kind: 'struct', denyUnknown: false, fields: {"turnId": {shape: {kind: 'string'}}}}),
  "delete_paper_ai_reading_session": defineSerde<{readonly "sessionId": Parameters<typeof source139.deletePaperAiReadingSession>[1]}>({kind: 'struct', denyUnknown: false, fields: {"sessionId": {shape: {kind: 'string'}}}}),
  "get_ai_run": defineSerde<{readonly "runId": Parameters<typeof source135.getAiRun>[2]}>({kind: 'struct', denyUnknown: false, fields: {"runId": {shape: {kind: 'string'}}}}),
  "get_latest_paper_portrait_run": defineSerde<{readonly "paperId": Parameters<typeof source141.getLatestPaperPortraitRun>[1]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'string'}}}}),
  "list_ai_runs": defineSerde<{readonly "limit": Parameters<typeof source135.listAiRuns>[1]}>({kind: 'struct', denyUnknown: false, fields: {"limit": {shape: {kind: 'option', item: {kind: 'i64'}}}}}),
  "cancel_ai_run": defineSerde<{readonly "runId": Parameters<typeof source135.cancelAiRun>[2]}>({kind: 'struct', denyUnknown: false, fields: {"runId": {shape: {kind: 'string'}}}}),
  "list_ai_candidates": defineSerde<{readonly "projectId": Parameters<typeof source135.listAiCandidates>[1]; readonly "paperId": Parameters<typeof source135.listAiCandidates>[2]}>({kind: 'struct', denyUnknown: false, fields: {"projectId": {shape: {kind: 'option', item: {kind: 'string'}}}, "paperId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "revise_ai_candidate": defineSerde<{readonly "draft": Parameters<typeof source135.reviseAiCandidate>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec154.shape}}}}),
  "confirm_ai_overview_fields": defineSerde<{readonly "draft": Parameters<typeof source142.confirmAiOverviewFields>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec155.shape}}}}),
  "undo_ai_overview_confirmation": defineSerde<{readonly "draft": Parameters<typeof source142.undoAiOverviewConfirmation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec156.shape}}}}),
  "confirm_ai_paper_review": defineSerde<{readonly "draft": Parameters<typeof source142.confirmAiPaperReview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec157.shape}}}}),
  "undo_ai_paper_review_confirmation": defineSerde<{readonly "draft": Parameters<typeof source142.undoAiPaperReviewConfirmation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec158.shape}}}}),
  "decide_ai_candidate": defineSerde<{readonly "draft": Parameters<typeof source143.decideAiCandidate>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec159.shape}}}}),
  "decide_ai_suggestion_item": defineSerde<{readonly "draft": Parameters<typeof source143.decideAiSuggestionItem>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec160.shape}}}}),
  "decide_ai_paper_concept_item": defineSerde<{readonly "draft": Parameters<typeof source143.decideAiPaperConceptItem>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec160.shape}}}}),
  "record_ai_citation_assessment": defineSerde<{readonly "draft": Parameters<typeof source135.recordAiCitationAssessment>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec161.shape}}}}),
  "record_ai_evidence_inspection": defineSerde<{readonly "candidateId": Parameters<typeof source135.recordAiEvidenceInspection>[1]; readonly "candidateRevision": Parameters<typeof source135.recordAiEvidenceInspection>[2]; readonly "evidenceItemId": Parameters<typeof source135.recordAiEvidenceInspection>[3]}>({kind: 'struct', denyUnknown: false, fields: {"candidateId": {shape: {kind: 'string'}}, "candidateRevision": {shape: {kind: 'i64'}}, "evidenceItemId": {shape: {kind: 'string'}}}}),
  "record_ai_attention_feedback": defineSerde<{readonly "draft": Parameters<typeof source135.recordAiAttentionFeedback>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec162.shape}}}}),
  "create_ai_candidate_summary_version": defineSerde<{readonly "draft": Parameters<typeof source135.createAiCandidateSummaryVersion>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec163.shape}}}}),
  "select_ai_candidate_summary_version": defineSerde<{readonly "draft": Parameters<typeof source135.selectAiCandidateSummaryVersion>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec164.shape}}}}),
  "discard_other_ai_candidate_summary_versions": defineSerde<{readonly "draft": Parameters<typeof source135.discardOtherAiCandidateSummaryVersions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec165.shape}}}}),
  "create_project": defineSerde<{readonly "draft": Parameters<typeof source131.createProject>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec166.shape}}}}),
  "list_note_pages": defineSerde<{readonly "query": Parameters<typeof source144.listNotePages>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => codec167.shape}}}}}),
  "list_note_favorites": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "reorder_note_favorites": defineSerde<{readonly "request": Parameters<typeof source144.reorderNoteFavorites>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec168.shape}}}}),
  "commit_note_navigation": defineSerde<{readonly "request": Parameters<typeof source144.commitNoteNavigation>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec169.shape}}}}),
  "create_note_page": defineSerde<{readonly "draft": Parameters<typeof source144.createNotePage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec170.shape}}}}),
  "create_literature_note": defineSerde<{readonly "paperId": Parameters<typeof source144.createLiteratureNote>[1]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'string'}}}}),
  "list_literature_notes": defineSerde<{readonly "paperId": Parameters<typeof source144.listLiteratureNotes>[1]}>({kind: 'struct', denyUnknown: false, fields: {"paperId": {shape: {kind: 'string'}}}}),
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
  "agent_preview_paper_context": defineSerde<{readonly "request": Parameters<typeof source146.agentPreviewPaperContext>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec178.shape}}}}),
  "agent_prepare_paper_context": defineSerde<{readonly "request": Parameters<typeof source138.agentPreparePaperContext>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec179.shape}}}}),
  "agent_prepare_paper_submission": defineSerde<{readonly "request": Parameters<typeof source147.agentPreparePaperSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec180.shape}}}}),
  "agent_prepare_paper_submission_proven": defineSerde<{readonly "request": Parameters<typeof source147.agentPreparePaperSubmissionProven>[2]; readonly "expectedEpoch": Parameters<typeof source147.agentPreparePaperSubmissionProven>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec180.shape}}, "expectedEpoch": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_read_paper_submission_prepare_status": defineSerde<{readonly "request": Parameters<typeof source148.agentReadPaperSubmissionPrepareStatus>[1]; readonly "expectedEpoch": Parameters<typeof source148.agentReadPaperSubmissionPrepareStatus>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec180.shape}}, "expectedEpoch": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_read_paper_start_status": defineSerde<{readonly "request": Parameters<typeof source149.agentReadPaperStartStatus>[1]; readonly "expectedEpoch": Parameters<typeof source149.agentReadPaperStartStatus>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec181.shape}}, "expectedEpoch": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_restore_paper_submission": defineSerde<{readonly "request": Parameters<typeof source147.agentRestorePaperSubmission>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec182.shape}}}}),
  "agent_list_unstarted_paper_submissions": defineSerde<{readonly "request": Parameters<typeof source150.agentListUnstartedPaperSubmissions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec183.shape}}}}),
  "agent_read_paper_turn_sources": defineSerde<{readonly "request": Parameters<typeof source151.agentReadPaperTurnSources>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec184.shape}}}}),
  "agent_start_paper_submission": defineSerde<{readonly "request": Parameters<typeof source152.agentStartPaperSubmission>[3]; readonly "expectedEpoch": Parameters<typeof source152.agentStartPaperSubmission>[4]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec181.shape}}, "expectedEpoch": {shape: {kind: 'option', item: {kind: 'uuid'}}}}}),
  "agent_spawn_paper_child": defineSerde<{readonly "request": Parameters<typeof source114.agentSpawnPaperChild>[4]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec185.shape}}}}),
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
  "agent_preview_reading_note_context": defineSerde<{readonly "request": Parameters<typeof source163.agentPreviewReadingNoteContext>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec201.shape}}}}),
  "agent_prepare_reading_note_submission": defineSerde<{readonly "request": Parameters<typeof source164.agentPrepareReadingNoteSubmission>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec202.shape}}}}),
  "agent_restore_reading_note_submission": defineSerde<{readonly "request": Parameters<typeof source164.agentRestoreReadingNoteSubmission>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec203.shape}}}}),
  "agent_start_reading_note_submission": defineSerde<{readonly "request": Parameters<typeof source165.agentStartReadingNoteSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec204.shape}}}}),
  "agent_list_unstarted_reading_note_submissions": defineSerde<{readonly "request": Parameters<typeof source166.agentListUnstartedReadingNoteSubmissions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec205.shape}}}}),
  "agent_start_note_submission": defineSerde<{readonly "request": Parameters<typeof source167.agentStartNoteSubmission>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec206.shape}}}}),
  "agent_start_compaction": defineSerde<{readonly "request": Parameters<typeof source113.agentStartCompaction>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec122.shape}}}}),
  "agent_prepare_writing_compaction": defineSerde<{readonly "request": Parameters<typeof source168.agentPrepareWritingCompaction>[2]; readonly "expectedRevision": Parameters<typeof source168.agentPrepareWritingCompaction>[3]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}, "expectedRevision": {shape: {kind: 'u64'}}}}),
  "agent_read_writing_compaction_prepare_status": defineSerde<{readonly "request": Parameters<typeof source168.agentReadWritingCompactionPrepareStatus>[1]; readonly "expectedRevision": Parameters<typeof source168.agentReadWritingCompactionPrepareStatus>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec97.shape}}, "expectedRevision": {shape: {kind: 'u64'}}}}),
  "agent_restore_writing_compaction": defineSerde<{readonly "request": Parameters<typeof source168.agentRestoreWritingCompaction>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec102.shape}}}}),
  "agent_read_context_usage": defineSerde<{readonly "request": Parameters<typeof source169.agentReadContextUsage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec207.shape}}}}),
  "agent_spawn_note_child": defineSerde<{readonly "request": Parameters<typeof source115.agentSpawnNoteChild>[4]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec208.shape}}}}),
  "agent_spawn_reading_note_child": defineSerde<{readonly "request": Parameters<typeof source115.agentSpawnReadingNoteChild>[4]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec209.shape}}}}),
  "save_note_document": defineSerde<{readonly "request": Parameters<typeof source144.saveNoteDocument>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec210.shape}}}}),
  "resolve_note_conflict": defineSerde<{readonly "request": Parameters<typeof source144.resolveNoteConflict>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec211.shape}}}}),
  "load_note_revision": defineSerde<{readonly "pageId": Parameters<typeof source144.loadNoteRevision>[1]; readonly "revisionId": Parameters<typeof source144.loadNoteRevision>[2]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}, "revisionId": {shape: {kind: 'string'}}}}),
  "list_note_revisions": defineSerde<{readonly "pageId": Parameters<typeof source144.listNoteRevisions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}}}),
  "set_note_revision_pinned": defineSerde<{readonly "pageId": Parameters<typeof source144.setNoteRevisionPinned>[1]; readonly "revisionId": Parameters<typeof source144.setNoteRevisionPinned>[2]; readonly "isPinned": Parameters<typeof source144.setNoteRevisionPinned>[3]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}, "revisionId": {shape: {kind: 'string'}}, "isPinned": {shape: {kind: 'bool'}}}}),
  "restore_note_revision": defineSerde<{readonly "pageId": Parameters<typeof source144.restoreNoteRevision>[1]; readonly "revisionId": Parameters<typeof source144.restoreNoteRevision>[2]; readonly "expectedRevision": Parameters<typeof source144.restoreNoteRevision>[3]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}, "revisionId": {shape: {kind: 'string'}}, "expectedRevision": {shape: {kind: 'i64'}}}}),
  "list_reading_notes": defineSerde<{readonly "query": Parameters<typeof source144.listReadingNotes>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => codec212.shape}}}}}),
  "get_reading_note": defineSerde<{readonly "id": Parameters<typeof source144.getReadingNote>[1]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}}}),
  "create_reading_note": defineSerde<{readonly "draft": Parameters<typeof source144.createReadingNote>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec213.shape}}}}),
  "update_reading_note": defineSerde<{readonly "request": Parameters<typeof source144.updateReadingNote>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec214.shape}}}}),
  "set_reading_note_status": defineSerde<{readonly "request": Parameters<typeof source144.setReadingNoteStatus>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec173.shape}}}}),
  "permanently_delete_reading_note": defineSerde<{readonly "request": Parameters<typeof source144.permanentlyDeleteReadingNote>[1]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec176.shape}}}}),
  "upsert_note_link": defineSerde<{readonly "draft": Parameters<typeof source144.upsertNoteLink>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec215.shape}}}}),
  "remove_note_link": defineSerde<{readonly "id": Parameters<typeof source144.removeNoteLink>[1]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}}}),
  "list_note_links": defineSerde<{readonly "pageId": Parameters<typeof source144.listNoteLinks>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageId": {shape: {kind: 'string'}}}}),
  "list_note_source_labels": defineSerde<{readonly "pageIds": Parameters<typeof source144.listNoteSourceLabels>[1]}>({kind: 'struct', denyUnknown: false, fields: {"pageIds": {shape: {kind: 'array', item: {kind: 'string'}}}}}),
  "list_note_backlinks": defineSerde<{readonly "targetKind": Parameters<typeof source144.listNoteBacklinks>[1]; readonly "targetId": Parameters<typeof source144.listNoteBacklinks>[2]}>({kind: 'struct', denyUnknown: false, fields: {"targetKind": {shape: {kind: 'string'}}, "targetId": {shape: {kind: 'string'}}}}),
  "search_notes": defineSerde<{readonly "query": Parameters<typeof source144.searchNotes>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'ref', resolve: () => codec216.shape}}}}),
  "rebuild_note_index": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "cancel_note_index_rebuild": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "get_note_index_state": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "import_note_asset": defineSerde<{readonly "request": Parameters<typeof source144.importNoteAsset>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec217.shape}}}}),
  "cancel_note_asset_import": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "read_note_asset": defineSerde<{readonly "id": Parameters<typeof source144.readNoteAsset>[1]}>({kind: 'struct', denyUnknown: false, fields: {"id": {shape: {kind: 'string'}}}}),
  "export_notes": defineSerde<{readonly "request": Parameters<typeof source144.exportNotes>[2]}>({kind: 'struct', denyUnknown: false, fields: {"request": {shape: {kind: 'ref', resolve: () => codec218.shape}}}}),
  "cancel_note_export": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "list_note_tags": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "ensure_note_tag": defineSerde<{readonly "name": Parameters<typeof source144.ensureNoteTag>[1]}>({kind: 'struct', denyUnknown: false, fields: {"name": {shape: {kind: 'string'}}}}),
  "preview_concept_merge": defineSerde<{readonly "draft": Parameters<typeof source170.previewConceptMerge>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec219.shape}}}}),
  "merge_concepts": defineSerde<{readonly "draft": Parameters<typeof source170.mergeConcepts>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec219.shape}}}}),
  "split_concepts": defineSerde<{readonly "draft": Parameters<typeof source170.splitConcepts>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec220.shape}}}}),
  "list_concept_identity_events": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "apply_runtime_concept_identity": defineSerde<{readonly "packageKey": Parameters<typeof source170.applyRuntimeConceptIdentity>[2]; readonly "request": Parameters<typeof source170.applyRuntimeConceptIdentity>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "request": {shape: {kind: 'ref', resolve: () => codec221.shape}}}}),
  "capture_concept_usage": defineSerde<{readonly "draft": Parameters<typeof source171.captureConceptUsage>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec23.shape}}}}),
  "save_runtime_definition_claim": defineSerde<{readonly "packageKey": Parameters<typeof source172.saveRuntimeDefinitionClaim>[2]; readonly "draft": Parameters<typeof source172.saveRuntimeDefinitionClaim>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "draft": {shape: {kind: 'ref', resolve: () => codec222.shape}}}}),
  "list_runtime_definition_claims": defineSerde<{readonly "packageKey": Parameters<typeof source172.listRuntimeDefinitionClaims>[2]; readonly "conceptId": Parameters<typeof source172.listRuntimeDefinitionClaims>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "conceptId": {shape: {kind: 'string'}}}}),
  "list_runtime_research_object_revisions": defineSerde<{readonly "packageKey": Parameters<typeof source172.listRuntimeResearchObjectRevisions>[2]; readonly "objectKind": Parameters<typeof source172.listRuntimeResearchObjectRevisions>[3]; readonly "objectId": Parameters<typeof source172.listRuntimeResearchObjectRevisions>[4]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "objectKind": {shape: {kind: 'string'}}, "objectId": {shape: {kind: 'string'}}}}),
  "save_definition_claim": defineSerde<{readonly "draft": Parameters<typeof source172.saveDefinitionClaim>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec222.shape}}}}),
  "list_definition_claims": defineSerde<{readonly "conceptId": Parameters<typeof source172.listDefinitionClaims>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conceptId": {shape: {kind: 'string'}}}}),
  "search_relation_nodes": defineSerde<{readonly "query": Parameters<typeof source173.searchRelationNodes>[1]}>({kind: 'struct', denyUnknown: false, fields: {"query": {shape: {kind: 'string'}}}}),
  "search_runtime_relation_nodes": defineSerde<{readonly "packageKey": Parameters<typeof source173.searchRuntimeRelationNodes>[2]; readonly "query": Parameters<typeof source173.searchRuntimeRelationNodes>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "query": {shape: {kind: 'string'}}}}),
  "save_relation_assertion": defineSerde<{readonly "draft": Parameters<typeof source173.saveRelationAssertion>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec223.shape}}}}),
  "save_runtime_relation_assertion": defineSerde<{readonly "packageKey": Parameters<typeof source173.saveRuntimeRelationAssertion>[2]; readonly "draft": Parameters<typeof source173.saveRuntimeRelationAssertion>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "draft": {shape: {kind: 'ref', resolve: () => codec223.shape}}}}),
  "list_relation_assertions": defineSerde<{readonly "projectId": Parameters<typeof source173.listRelationAssertions>[1]}>({kind: 'struct', denyUnknown: false, fields: {"projectId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "list_runtime_relation_assertions": defineSerde<{readonly "packageKey": Parameters<typeof source173.listRuntimeRelationAssertions>[2]; readonly "projectId": Parameters<typeof source173.listRuntimeRelationAssertions>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "projectId": {shape: {kind: 'option', item: {kind: 'string'}}}}}),
  "list_research_object_revisions": defineSerde<{readonly "objectKind": Parameters<typeof source172.listResearchObjectRevisions>[1]; readonly "objectId": Parameters<typeof source172.listResearchObjectRevisions>[2]}>({kind: 'struct', denyUnknown: false, fields: {"objectKind": {shape: {kind: 'string'}}, "objectId": {shape: {kind: 'string'}}}}),
  "get_semantic_index_status": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "get_semantic_embedding_job": defineSerde<{readonly "jobId": Parameters<typeof source174.getSemanticEmbeddingJob>[1]}>({kind: 'struct', denyUnknown: false, fields: {"jobId": {shape: {kind: 'string'}}}}),
  "retry_semantic_representation": defineSerde<{readonly "representationId": Parameters<typeof source174.retrySemanticRepresentation>[3]}>({kind: 'struct', denyUnknown: false, fields: {"representationId": {shape: {kind: 'string'}}}}),
  "cancel_semantic_index_job": defineSerde<{readonly "jobId": Parameters<typeof source174.cancelSemanticIndexJob>[1]}>({kind: 'struct', denyUnknown: false, fields: {"jobId": {shape: {kind: 'string'}}}}),
  "run_semantic_index_reconciliation": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
  "rebuild_semantic_index": defineSerde<{readonly "embeddingSpaceId": Parameters<typeof source174.rebuildSemanticIndex>[1]}>({kind: 'struct', denyUnknown: false, fields: {"embeddingSpaceId": {shape: {kind: 'string'}}}}),
  "preview_concept_retrieval": defineSerde<{readonly "draft": Parameters<typeof source175.previewConceptRetrieval>[3]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec224.shape}}}}),
  "cancel_concept_retrieval_preview": defineSerde<{readonly "clientRequestId": Parameters<typeof source175.cancelConceptRetrievalPreview>[1]}>({kind: 'struct', denyUnknown: false, fields: {"clientRequestId": {shape: {kind: 'string'}}}}),
  "get_concept_retrieval_trace": defineSerde<{readonly "traceId": Parameters<typeof source175.getConceptRetrievalTrace>[1]}>({kind: 'struct', denyUnknown: false, fields: {"traceId": {shape: {kind: 'string'}}}}),
  "analyze_concept_evolution": defineSerde<{readonly "conceptId": Parameters<typeof source176.analyzeConceptEvolution>[1]}>({kind: 'struct', denyUnknown: false, fields: {"conceptId": {shape: {kind: 'string'}}}}),
  "analyze_runtime_concept_evolution": defineSerde<{readonly "packageKey": Parameters<typeof source176.analyzeRuntimeConceptEvolution>[2]; readonly "conceptId": Parameters<typeof source176.analyzeRuntimeConceptEvolution>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "conceptId": {shape: {kind: 'string'}}}}),
  "analyze_shared_foundations": defineSerde<{readonly "draft": Parameters<typeof source176.analyzeSharedFoundations>[1]}>({kind: 'struct', denyUnknown: false, fields: {"draft": {shape: {kind: 'ref', resolve: () => codec225.shape}}}}),
  "analyze_runtime_shared_foundations": defineSerde<{readonly "packageKey": Parameters<typeof source176.analyzeRuntimeSharedFoundations>[2]; readonly "draft": Parameters<typeof source176.analyzeRuntimeSharedFoundations>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "draft": {shape: {kind: 'ref', resolve: () => codec225.shape}}}}),
  "get_concept_algorithm_run": defineSerde<{readonly "runId": Parameters<typeof source176.getConceptAlgorithmRun>[1]}>({kind: 'struct', denyUnknown: false, fields: {"runId": {shape: {kind: 'string'}}}}),
  "get_runtime_concept_algorithm_run": defineSerde<{readonly "packageKey": Parameters<typeof source176.getRuntimeConceptAlgorithmRun>[2]; readonly "runId": Parameters<typeof source176.getRuntimeConceptAlgorithmRun>[3]}>({kind: 'struct', denyUnknown: false, fields: {"packageKey": {shape: {kind: 'string'}}, "runId": {shape: {kind: 'string'}}}}),
  "confirm_app_quit": defineSerde<Record<string, never>>({kind: 'struct', denyUnknown: false, fields: {}}),
} as const;
