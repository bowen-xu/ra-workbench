// One-time migration of all original lib.rs command result signatures at Workbench c54f796.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {commandExecutors} from './execution.mts';
import {unitResultShape} from './result-shapes.mts';
import {CommandByteVectorSerde} from './byte-vector.mts';
import {RuntimePluginListingSerde as codec0} from "../../runtime-plugins/index.mts";
import {ManagedPluginListingSerde as codec1} from "../../runtime-plugins/management.mts";
import {RuntimePluginPackageSerde as codec2} from "../../runtime-plugins/index.mts";
import {ImportPreviewSerde as codec3} from "@research-assistant/workbench-backend-sdk/protocol";
import {ManuscriptSerde as codec4} from "@research-assistant/workbench-backend-sdk/writing-project";
import {CitationBindingSerde as codec5} from "@research-assistant/workbench-backend-sdk/writing-project";
import {BibliographyStatusSerde as codec6} from "@research-assistant/workbench-backend-sdk/writing-project";
import {ManuscriptFileSerde as codec7} from "@research-assistant/workbench-backend-sdk/writing-project";
import {ManuscriptResourceImportResultSerde as codec8} from "@research-assistant/workbench-backend-sdk/writing-project";
import {ManuscriptTransferResultSerde as codec9} from "@research-assistant/workbench-backend-sdk/writing-project";
import {ManuscriptExportResultSerde as codec10} from "@research-assistant/workbench-backend-sdk/writing-project";
import {NoteAssetSerde as codec11} from "@research-assistant/workbench-backend-sdk/writing-note-asset";
import {ProjectBibliographyEntrySerde as codec12} from "@research-assistant/workbench-backend-sdk/writing-bibliography";
import {MigrationSerde as codec13} from "@research-assistant/workbench-backend-sdk/writing-bibliography/rekey";
import {CitationCandidateSerde as codec14} from "@research-assistant/workbench-backend-sdk/writing-bibliography";
import {ManuscriptFileContentSerde as codec15} from "@research-assistant/workbench-backend-sdk/writing-project";
import {ManuscriptDirectorySerde as codec16} from "@research-assistant/workbench-backend-sdk/writing-project";
import {PreparationSerde as codec17} from "@research-assistant/workbench-backend-sdk/writing-catalog";
import {CatalogPageSerde as codec18} from "@research-assistant/workbench-backend-sdk/writing-catalog-query";
import {CheckpointRecordSerde as codec19} from "../../agent/writing-checkpoint-contracts.mts";
import {RecoveryDraftSerde as codec20} from "@research-assistant/workbench-backend-sdk/writing-project";
import {WritingSessionSerde as codec21} from "@research-assistant/workbench-backend-sdk/writing-project";
import {LatexToolchainInfoSerde as codec22} from "../../agent/writing-compile-contracts.mts";
import {SynctexPdfLocationSerde as codec23} from "@research-assistant/workbench-backend-sdk/writing-compile";
import {SynctexSourceLocationSerde as codec24} from "@research-assistant/workbench-backend-sdk/writing-compile";
import {CompileRunSerde as codec25} from "../../agent/writing-compile-contracts.mts";
import {CatalogItemSerde as codec26} from "@research-assistant/workbench-backend-sdk/catalog";
import {DuplicateCandidateSerde as codec27} from "@research-assistant/workbench-backend-sdk/duplicate-review";
import {MergeOperationSerde as codec28} from "@research-assistant/workbench-backend-sdk/duplicate-review";
import {MetadataResultV1Serde as codec29} from "@research-assistant/workbench-backend-sdk/metadata";
import {ImportJobsResultV1Serde as codec30} from "@research-assistant/workbench-backend-sdk/import-jobs";
import {ClaimSerde as codec31} from "@research-assistant/workbench-backend-sdk/evidence-write";
import {SourceAnchorSummarySerde as codec32} from "@research-assistant/workbench-backend-sdk/evidence-write";
import {EvidenceLinkSerde as codec33} from "@research-assistant/workbench-backend-sdk/evidence-write";
import {EvidenceMatrixSerde as codec34} from "@research-assistant/workbench-backend-sdk/evidence-matrix";
import {DerivedResearchViewSerde as codec35} from "@research-assistant/workbench-backend-sdk/derived-view";
import {EvidenceMatrixCellSerde as codec36} from "@research-assistant/workbench-backend-sdk/evidence-matrix";
import {ReferenceRecordSerde as codec37} from "@research-assistant/workbench-backend-sdk/reference-records";
import {KnowledgeConceptSerde as codec38} from "@research-assistant/workbench-backend-sdk/knowledge-snapshot";
import {ConceptCaptureResultSerde as codec39} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/capture";
import {StructuredReadingUnitSerde as codec40} from "@research-assistant/workbench-backend-sdk/reading-units";
import {CatalogAttachmentSerde as codec41} from "@research-assistant/workbench-backend-sdk/catalog";
import {AttachmentRemovalResultSerde as codec42} from "@research-assistant/workbench-backend-sdk/attachments";
import {ReadingPositionSerde as codec43} from "@research-assistant/workbench-backend-sdk/attachments";
import {ImportedJobSerde as codec44} from "@research-assistant/workbench-backend-sdk/import-jobs";
import {MetadataPreviewV1Serde as codec45} from "@research-assistant/workbench-backend-sdk/doi-metadata";
import {StoredSerde as codec46} from "@research-assistant/workbench-backend-sdk/nal-query";
import {NalStateSerde as codec47} from "@research-assistant/workbench-backend-sdk/nal-state";
import {NalAnnotationSerde as codec48} from "@research-assistant/workbench-backend-sdk/nal-annotation";
import {UpdateStatusSerde as codec49} from "../../application-update.mts";
import {ResourceSerde as codec50} from "../../structured-resources/index.mts";
import {WriteResultSerde as codec51} from "../../structured-resources/index.mts";
import {StartupImportResultSerde as codec52} from "../../structured-resources/index.mts";
import {ConfigurationSerde as codec53} from "../../agent/context-session/configuration.mts";
import {CatalogMutationProofDtoSerde as codec54} from "../../agent/catalog-commands.mts";
import {SaveStatusSerde as codec55} from "../../agent/context-session/command-results.mts";
import {ConfigurationEnvironmentSerde as codec56} from "../../agent/context-session/command-results.mts";
import {ConnectorStatusSerde as codec57} from "../../browser-connector/index.mts";
import {ReviewSerde as codec58} from "../../agent/text-tools/decisions.mts";
import {ReceiptSerde as codec59} from "../../agent/text-tools/decisions.mts";
import {ReceiptSerde as codec60} from "../../agent/text-tools/note-review/index.mts";
import {WordExplanationSerde as codec61} from "../../ai/word-explanation.wire.mts";
import {WordFollowUpReplySerde as codec62} from "../../ai/word-explanation.wire.mts";
import {ListResponseSerde as codec63} from "../../agent/catalog-commands.mts";
import {ActivityResponseSerde as codec64} from "../../agent/catalog-commands.mts";
import {CatalogMutationStatusResponseSerde as codec65} from "../../agent/catalog-commands.mts";
import {MetadataResponseSerde as codec66} from "../../agent/catalog-commands.mts";
import {ConversationExportSerde as codec67} from "@research-assistant/agent-core/conversation";
import {MessageDataSerde as codec68} from "../../agent/message-data-commands.mts";
import {EvidenceImageSerde as codec69} from "@research-assistant/workbench-backend-sdk/agent-shapes";
import {DownloadResponseSerde as codec70} from "../../agent/export-download.mts";
import {SessionResponseSerde as codec71} from "../../agent/session-commands.mts";
import {SelectionSerde as codec72} from "../../agent/context-session/sources/contracts.mts";
import {ConversationSerde as codec73} from "../../agent/context-session/index.mts";
import {DirectorySerde as codec74} from "../../agent/context-session/workspace.mts";
import {PreviewSerde as codec75} from "../../agent/context-session/index.mts";
import {PrepareStatusResponseSerde as codec76} from "../../agent/context-session/command-results.mts";
import {StartResponseSerde as codec77} from "../../agent/submission-response.mts";
import {StartStatusResponseSerde as codec78} from "../../agent/context-session/command-results.mts";
import {QueueStateSerde as codec79} from "../../agent/queue-contract.mts";
import {EditStatusResponseSerde as codec80} from "../../agent/queue-contract/status.mts";
import {SteerResponseSerde as codec81} from "../../agent/steering-contract.mts";
import {HandoffPageSerde as codec82} from "../../agent/context-session/command-results.mts";
import {HandoffResolutionSerde as codec83} from "../../agent/context-session/command-results.mts";
import {HistoryResponseSerde as codec84} from "../../agent/session-commands.mts";
import {WaitResponseSerde as codec85} from "../../agent/session-commands.mts";
import {SkillCatalogResponseSerde as codec86} from "../../agent/skill-catalog-commands.mts";
import {CapabilitiesSerde as codec87} from "../../note-export/index.mts";
import {DocumentSerde as codec88} from "../../system-documents/index.mts";
import {RequestSerde as codec89} from "../../system-documents/approvals.mts";
import {ResourceSerde as codec90} from "../../agent/resource-catalog.mts";
import {PreviewSerde as codec91} from "../../agent/skills/import.mts";
import {HostSummarySerde as codec92} from "../../agent/host-execution.mts";
import {ChildTaskSummarySerde as codec93} from "../../agent/subtask-commands.mts";
import {ResponseSerde as codec94} from "../../agent/writing-child-commands.mts";
import {InterruptResponseSerde as codec95} from "../../agent/turn-commands.mts";
import {TaskObservationResponseSerde as codec96} from "../../agent/turn-commands.mts";
import {InstallResponseSerde as codec97} from "../../agent/mcp-commands.mts";
import {ServerSummarySerde as codec98} from "../../agent/mcp-commands.mts";
import {ManuscriptVersionSerde as codec99} from "../../agent/git-commands.mts";
import {ManuscriptVersionHistorySerde as codec100} from "../../agent/git-commands.mts";
import {GitRepositoryViewSerde as codec101} from "../../agent/git-commands.mts";
import {ManuscriptGitBranchesSerde as codec102} from "../../agent/git-commands.mts";
import {ManuscriptVersionDiffSerde as codec103} from "../../agent/git-commands.mts";
import {ManuscriptGitRestoreProposalSerde as codec104} from "../../agent/git-commands.mts";
import {ManuscriptGitRestoreScopeSerde as codec105} from "../../agent/git-commands.mts";
import {WorktreeViewSerde as codec106} from "../../agent/git-workspace-commands.mts";
import {HistoricalFileSerde as codec107} from "../../agent/git-version-commands.mts";
import {TrustResponseSerde as codec108} from "../../agent/instruction-trust-commands.mts";
import {ReviewSerde as codec109} from "../../agent/compaction-hook-commands.mts";
import {DecisionSerde as codec110} from "../../agent/compaction-hook-commands.mts";
import {SubmissionPreviewSerde as codec111} from "../../agent/writing-commands.mts";
import {PrepareStatusResponseSerde as codec112} from "../../agent/writing-commands/prepare-status.mts";
import {PageSerde as codec113} from "../../agent/writing-delivery-commands.mts";
import {PreviewSerde as codec114} from "../../agent/writing-workspace-commands.mts";
import {ConfirmationSerde as codec115} from "../../agent/writing-workspace-commands.mts";
import {ProposalReviewSerde as codec116} from "../../agent/writing-proposal-commands.mts";
import {ResponseSerde as codec117} from "../../agent/writing-application-commands.mts";
import {ResponseSerde as codec118} from "../../agent/writing-application-commands/restoration.mts";
import {ResponseSerde as codec119} from "../../agent/writing-application-commands/undo-restoration.mts";
import {ResponseSerde as codec120} from "../../agent/writing-application-commands/undo.mts";
import {PageSerde as codec121} from "../../agent/writing-application-commands/undo/discovery.mts";
import {PageSerde as codec122} from "../../agent/writing-application-commands/discovery.mts";
import {ProposalFileReviewSerde as codec123} from "../../agent/writing-proposal-commands.mts";
import {ReviewSerde as codec124} from "../../agent/writing-review-commands.mts";
import {HistoryPageSerde as codec125} from "../../agent/writing-review-commands.mts";
import {RecoverySerde as codec126} from "../../agent/writing-discard-commands.mts";
import {PreviewSerde as codec127} from "../../agent/writing-discard-commands/actions.mts";
import {FileReviewSerde as codec128} from "../../agent/writing-review-commands.mts";
import {startStatusResponseSerde as codec129} from "../../agent/writing-start/status.mts";
import {StartRequestSerde as codec130} from "../../agent/writing-start.mts";
import {StartRequestSerde as codec131} from "../../agent/compaction-commands.mts";
import {ResponseSerde as codec132} from "../../agent/reading-child-commands.mts";
import {ResponseSerde as codec133} from "../../agent/note-child-commands.mts";
import {SteerResponseSerde as codec134} from "../../agent/writing-steer.mts";
import {RecoveryResponseSerde as codec135} from "../../agent/writing-steering-recovery.mts";
import {QueueResponseSerde as codec136} from "../../agent/writing-queue.mts";
import {PageSerde as codec137} from "../../agent/writing-queue-admissions.mts";
import {QueuePreviewResponseSerde as codec138} from "../../agent/writing-queue-preview.mts";
import {PrepareStatusResponseSerde as codec139} from "../../agent/writing-queue-preview/prepare.mts";
import {PreviewSerde as codec140} from "../../agent/writing-queued-compaction.mts";
import {DiscoverySerde as codec141} from "../../agent/writing-queued-compaction.mts";
import {SettledSerde as codec142} from "../../agent/writing-queued-compaction.mts";
import {CancelStatusResponseSerde as codec143} from "../../agent/writing-queue-preview/cancel.mts";
import {QueuedStartStatusResponseSerde as codec144} from "../../agent/writing-start/queued-status.mts";
import {ResponseSerde as codec145} from "../../agent/child-creation/status.mts";
import {ResponseSerde as codec146} from "../../agent/paper-migration.mts";
import {ResponseSerde as codec147} from "../../agent/paper-queue.mts";
import {SearchResponseSerde as codec148} from "../../agent/search-commands.mts";
import {ForkResponseSerde as codec149} from "../../agent/fork-commands.mts";
import {RollbackResponseSerde as codec150} from "../../agent/rollback-commands.mts";
import {AuthorizationStatusResponseSerde as codec151} from "../../agent/rollback-commands.mts";
import {OriginResponseSerde as codec152} from "../../agent/fork-origin-commands.mts";
import {DeleteResponseSerde as codec153} from "../../agent/deletion-commands.mts";
import {BatchDeleteResponseSerde as codec154} from "../../agent/deletion-commands.mts";
import {ResearchProjectSerde as codec155} from "../../project.mts";
import {ResearchExportReportSerde as codec156} from "../../runtime-plugins/literature-export/index.wire.mts";
import {ContentStorageReportSerde as codec157} from "../../content/model.mts";
import {ContentGcStatusSerde as codec158} from "../../content/model.mts";
import {ContentGcRunReportSerde as codec159} from "../../content/model.mts";
import {DoclingSettingsSerde as codec160} from "../../docling/model.mts";
import {ModelStorageReportSerde as codec161} from "../../docling/command-results.mts";
import {ModelStatusSerde as codec162} from "../../docling/command-results.mts";
import {DoclingServiceStatusSerde as codec163} from "../../docling/command-results.mts";
import {DoclingPingResultSerde as codec164} from "../../docling/command-results.mts";
import {DoclingParseRunDetailSerde as codec165} from "../../docling/command-results.mts";
import {ParseTaskStatusSerde as codec166} from "../../docling/command-results.mts";
import {DoclingParseRunSummarySerde as codec167} from "../../docling/command-results.mts";
import {DoclingPageOverlaySerde as codec168} from "../../docling/command-results.mts";
import {CredentialSummarySerde as codec169} from "../../ai/credential.mts";
import {ChatGptAccountStatusSerde as codec170} from "../../ai/model.wire.mts";
import {ChatGptLoginStartSerde as codec171} from "../../ai/model.wire.mts";
import {LlmConfigurationSerde as codec172} from "../../ai/model.wire.mts";
import {LlmProviderModelsSerde as codec173} from "../../ai/model.wire.mts";
import {CodexCatalogVersionsSerde as codec174} from "../../ai/codex-model-catalog/versions.mts";
import {AiProviderOverviewSerde as codec175} from "../../ai/model.wire.mts";
import {AiProviderSettingsSerde as codec176} from "../../ai/model.wire.mts";
import {AiProviderTestResultSerde as codec177} from "../../ai/model.wire.mts";
import {AiTaskPreviewSerde as codec178} from "../../ai/model.wire.mts";
import {AiRunSerde as codec179} from "../../ai/model.wire.mts";
import {PaperAiReadingPrepareResultSerde as codec180} from "../../ai/paper-reading-contracts.wire.mts";
import {PaperAnalysisWorkflowSerde as codec181} from "@research-assistant/workbench-backend-sdk/analysis-history/contracts";
import {AiCandidateSerde as codec182} from "@research-assistant/workbench-backend-sdk/candidate-review/contracts";
import {AiOverviewConfirmationResultSerde as codec183} from "@research-assistant/workbench-backend-sdk/paper-confirmation/contracts";
import {AiPaperReviewConfirmationResultSerde as codec184} from "@research-assistant/workbench-backend-sdk/paper-confirmation/contracts";
import {AiAttentionFeedbackSerde as codec185} from "@research-assistant/workbench-backend-sdk/candidate-review/contracts";
import {NotePageSerde as codec186} from "../../notes/model.mts";
import {NoteDocumentSnapshotSerde as codec187} from "../../notes/model.mts";
import {LiteratureNoteSummarySerde as codec188} from "../../notes/command-results.mts";
import {BatchReceiptSerde as codec189} from "../../notes/metadata-batch.mts";
import {NotePermanentDeleteReportSerde as codec190} from "../../notes/model.mts";
import {NoteIndexDocumentSerde as codec191} from "../../notes/command-results.mts";
import {PageCatalogPageSerde as codec192} from "../../notes/catalog/model.mts";
import {NoteContextPreviewSerde as codec193} from "../../notes/command-results.mts";
import {PaperContextPreviewSerde as codec194} from "../../ai/paper-reading-contracts.mts";
import {PreparationSerde as codec195} from "../../ai/paper-reading-contracts.wire.mts";
import {PreviewSerde as codec196} from "../../agent/reading-submission.mts";
import {ResponseSerde as codec197} from "../../agent/reading-submission/prepare-status.mts";
import {ResponseSerde as codec198} from "../../agent/reading-start/status.mts";
import {PageSerde as codec199} from "../../agent/paper-recovery.mts";
import {ResponseSerde as codec200} from "../../agent/reading-sources.mts";
import {PreviewSerde as codec201} from "../../agent/note-queue-preview.mts";
import {ResponseSerde as codec202} from "../../agent/note-queue.mts";
import {PageSerde as codec203} from "../../agent/note-queue-recovery.mts";
import {RecoveryResponseSerde as codec204} from "../../agent/note-steering.mts";
import {PreviewSerde as codec205} from "../../agent/note-commands.mts";
import {PageSerde as codec206} from "../../agent/note-submission/recovery.mts";
import {ReviewSerde as codec207} from "../../agent/note-review.mts";
import {ReceiptSerde as codec208} from "../../agent/note-rejection.mts";
import {ReceiptSerde as codec209} from "../../agent/note-application.mts";
import {ReceiptSerde as codec210} from "../../agent/note-undo.mts";
import {PreviewSerde as codec211} from "../../agent/reading-note-submission.mts";
import {PageSerde as codec212} from "../../agent/reading-note-recovery.mts";
import {PreviewSerde as codec213} from "../../agent/compaction-commands/preparation.mts";
import {PrepareStatusResponseSerde as codec214} from "../../agent/compaction-commands/preparation.mts";
import {WindowUsageResponseSerde as codec215} from "../../agent/context-usage.mts";
import {ReceiptSerde as codec216} from "../../notes/conflict-resolution.mts";
import {NoteDocumentSerde as codec217} from "../../notes/model.mts";
import {NoteRevisionSummarySerde as codec218} from "../../notes/model.mts";
import {ReadingNoteBlockSerde as codec219} from "../../notes/model.mts";
import {NoteLinkSerde as codec220} from "../../notes/model.mts";
import {NoteSourceLabelSerde as codec221} from "../../notes/command-results.mts";
import {NoteSearchPageSerde as codec222} from "../../notes/model.mts";
import {NoteAssetSerde as codec223} from "../../notes/assets.mts";
import {NoteExportReportSerde as codec224} from "../../notes/transfer.mts";
import {NoteTagSerde as codec225} from "../../notes/command-results.mts";
import {ConceptMergeImpactSerde as codec226} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/identity";
import {ConceptIdentityEventSerde as codec227} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/identity";
import {IdentityOutputV1Serde as codec228} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/identity";
import {DefinitionClaimSerde as codec229} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/models";
import {ResearchObjectRevisionSerde as codec230} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/manual";
import {RelationNodeSummarySerde as codec231} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/models";
import {RelationAssertionSerde as codec232} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/relation";
import {SemanticIndexStatusSerde as codec233} from "@research-assistant/workbench-backend-sdk/semantic-index";
import {EmbeddingJobSummarySerde as codec234} from "@research-assistant/workbench-backend-sdk/semantic-index";
import {ReconciliationSummarySerde as codec235} from "@research-assistant/workbench-backend-sdk/semantic-index";
import {IndexGenerationSummarySerde as codec236} from "@research-assistant/workbench-backend-sdk/semantic-index";
import {ConceptRetrievalPreviewSerde as codec237} from "@research-assistant/workbench-backend-sdk/concept-retrieval";
import {ConceptAlgorithmRunSerde as codec238} from "@research-assistant/workbench-backend-sdk/knowledge-promotion/algorithms";
type CommandResult<C extends keyof typeof commandExecutors> = Awaited<ReturnType<(typeof commandExecutors)[C]>>;
export const commandResultCodecs = {
  "list_runtime_plugin_packages": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_plugin_packages">>({kind: 'ref', resolve: () => codec0.shape})},
  "list_managed_plugins": {kind: 'json', codec: defineSerde<CommandResult<"list_managed_plugins">>({kind: 'ref', resolve: () => codec1.shape})},
  "install_managed_plugin": {kind: 'json', codec: defineSerde<CommandResult<"install_managed_plugin">>({kind: 'ref', resolve: () => codec2.shape})},
  "set_managed_plugin_enabled": {kind: 'json', codec: defineSerde<CommandResult<"set_managed_plugin_enabled">>(unitResultShape)},
  "uninstall_managed_plugin": {kind: 'json', codec: defineSerde<CommandResult<"uninstall_managed_plugin">>(unitResultShape)},
  "preview_runtime_manuscript_import": {kind: 'json', codec: defineSerde<CommandResult<"preview_runtime_manuscript_import">>({kind: 'ref', resolve: () => codec3.shape})},
  "preview_runtime_writing_project_import": {kind: 'json', codec: defineSerde<CommandResult<"preview_runtime_writing_project_import">>({kind: 'ref', resolve: () => codec3.shape})},
  "list_runtime_manuscripts": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_manuscripts">>({kind: 'array', item: {kind: 'ref', resolve: () => codec4.shape}})},
  "list_runtime_manuscript_citation_bindings": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_manuscript_citation_bindings">>({kind: 'array', item: {kind: 'ref', resolve: () => codec5.shape}})},
  "get_runtime_manuscript_bibliography_status": {kind: 'json', codec: defineSerde<CommandResult<"get_runtime_manuscript_bibliography_status">>({kind: 'ref', resolve: () => codec6.shape})},
  "list_runtime_manuscript_files": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_manuscript_files">>({kind: 'array', item: {kind: 'ref', resolve: () => codec7.shape}})},
  "import_runtime_manuscript_resources": {kind: 'json', codec: defineSerde<CommandResult<"import_runtime_manuscript_resources">>({kind: 'ref', resolve: () => codec8.shape})},
  "import_runtime_manuscript_project": {kind: 'json', codec: defineSerde<CommandResult<"import_runtime_manuscript_project">>({kind: 'ref', resolve: () => codec9.shape})},
  "duplicate_runtime_manuscript": {kind: 'json', codec: defineSerde<CommandResult<"duplicate_runtime_manuscript">>({kind: 'ref', resolve: () => codec4.shape})},
  "export_runtime_manuscript_source": {kind: 'json', codec: defineSerde<CommandResult<"export_runtime_manuscript_source">>({kind: 'ref', resolve: () => codec10.shape})},
  "export_runtime_manuscript_pdf": {kind: 'json', codec: defineSerde<CommandResult<"export_runtime_manuscript_pdf">>({kind: 'ref', resolve: () => codec10.shape})},
  "import_runtime_writing_note_asset": {kind: 'json', codec: defineSerde<CommandResult<"import_runtime_writing_note_asset">>({kind: 'ref', resolve: () => codec11.shape})},
  "read_runtime_writing_note_asset": {kind: 'json', codec: defineSerde<CommandResult<"read_runtime_writing_note_asset">>({kind: 'ref', resolve: () => CommandByteVectorSerde.shape})},
  "export_runtime_writing_note_asset": {kind: 'json', codec: defineSerde<CommandResult<"export_runtime_writing_note_asset">>({kind: 'ref', resolve: () => codec10.shape})},
  "list_runtime_manuscript_bibliography_entries": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_manuscript_bibliography_entries">>({kind: 'array', item: {kind: 'ref', resolve: () => codec12.shape}})},
  "sync_runtime_manuscript_bibliography": {kind: 'json', codec: defineSerde<CommandResult<"sync_runtime_manuscript_bibliography">>({kind: 'ref', resolve: () => codec6.shape})},
  "rekey_runtime_manuscript_citations": {kind: 'json', codec: defineSerde<CommandResult<"rekey_runtime_manuscript_citations">>({kind: 'ref', resolve: () => codec13.shape})},
  "bind_runtime_manuscript_citation": {kind: 'json', codec: defineSerde<CommandResult<"bind_runtime_manuscript_citation">>({kind: 'ref', resolve: () => codec5.shape})},
  "search_runtime_manuscript_citations": {kind: 'json', codec: defineSerde<CommandResult<"search_runtime_manuscript_citations">>({kind: 'array', item: {kind: 'ref', resolve: () => codec14.shape}})},
  "update_runtime_manuscript_bibliography_entry": {kind: 'json', codec: defineSerde<CommandResult<"update_runtime_manuscript_bibliography_entry">>(unitResultShape)},
  "link_runtime_manuscript_bibliography_entry": {kind: 'json', codec: defineSerde<CommandResult<"link_runtime_manuscript_bibliography_entry">>(unitResultShape)},
  "remove_unused_runtime_imported_bibliography_entries": {kind: 'json', codec: defineSerde<CommandResult<"remove_unused_runtime_imported_bibliography_entries">>({kind: 'usize'})},
  "restore_runtime_manuscript_bibliography": {kind: 'json', codec: defineSerde<CommandResult<"restore_runtime_manuscript_bibliography">>({kind: 'ref', resolve: () => codec6.shape})},
  "read_runtime_manuscript_file": {kind: 'json', codec: defineSerde<CommandResult<"read_runtime_manuscript_file">>({kind: 'ref', resolve: () => codec15.shape})},
  "save_runtime_manuscript_file": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_manuscript_file">>({kind: 'ref', resolve: () => codec15.shape})},
  "create_runtime_manuscript_file": {kind: 'json', codec: defineSerde<CommandResult<"create_runtime_manuscript_file">>({kind: 'ref', resolve: () => codec15.shape})},
  "rename_runtime_manuscript_file": {kind: 'json', codec: defineSerde<CommandResult<"rename_runtime_manuscript_file">>({kind: 'ref', resolve: () => codec4.shape})},
  "delete_runtime_manuscript_file": {kind: 'json', codec: defineSerde<CommandResult<"delete_runtime_manuscript_file">>(unitResultShape)},
  "list_runtime_manuscript_directories": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_manuscript_directories">>({kind: 'array', item: {kind: 'ref', resolve: () => codec16.shape}})},
  "create_runtime_manuscript_directory": {kind: 'json', codec: defineSerde<CommandResult<"create_runtime_manuscript_directory">>({kind: 'ref', resolve: () => codec16.shape})},
  "rename_runtime_manuscript_directory": {kind: 'json', codec: defineSerde<CommandResult<"rename_runtime_manuscript_directory">>({kind: 'ref', resolve: () => codec4.shape})},
  "delete_runtime_manuscript": {kind: 'json', codec: defineSerde<CommandResult<"delete_runtime_manuscript">>(unitResultShape)},
  "prepare_runtime_writing_note_catalog": {kind: 'json', codec: defineSerde<CommandResult<"prepare_runtime_writing_note_catalog">>({kind: 'ref', resolve: () => codec17.shape})},
  "query_runtime_writing_note_catalog": {kind: 'json', codec: defineSerde<CommandResult<"query_runtime_writing_note_catalog">>({kind: 'ref', resolve: () => codec18.shape})},
  "save_runtime_writing_document_checkpoint": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_writing_document_checkpoint">>({kind: 'ref', resolve: () => codec19.shape})},
  "list_runtime_writing_document_checkpoints": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_writing_document_checkpoints">>({kind: 'array', item: {kind: 'ref', resolve: () => codec19.shape}})},
  "delete_runtime_manuscript_directory": {kind: 'json', codec: defineSerde<CommandResult<"delete_runtime_manuscript_directory">>(unitResultShape)},
  "create_runtime_manuscript": {kind: 'json', codec: defineSerde<CommandResult<"create_runtime_manuscript">>({kind: 'ref', resolve: () => codec4.shape})},
  "archive_runtime_manuscript": {kind: 'json', codec: defineSerde<CommandResult<"archive_runtime_manuscript">>({kind: 'ref', resolve: () => codec4.shape})},
  "restore_runtime_manuscript": {kind: 'json', codec: defineSerde<CommandResult<"restore_runtime_manuscript">>({kind: 'ref', resolve: () => codec4.shape})},
  "update_runtime_manuscript": {kind: 'json', codec: defineSerde<CommandResult<"update_runtime_manuscript">>({kind: 'ref', resolve: () => codec4.shape})},
  "list_runtime_manuscript_recovery_drafts": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_manuscript_recovery_drafts">>({kind: 'array', item: {kind: 'ref', resolve: () => codec20.shape}})},
  "save_runtime_manuscript_recovery_draft": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_manuscript_recovery_draft">>({kind: 'ref', resolve: () => codec20.shape})},
  "clear_runtime_manuscript_recovery_draft": {kind: 'json', codec: defineSerde<CommandResult<"clear_runtime_manuscript_recovery_draft">>(unitResultShape)},
  "get_runtime_writing_session": {kind: 'json', codec: defineSerde<CommandResult<"get_runtime_writing_session">>({kind: 'option', item: {kind: 'ref', resolve: () => codec21.shape}})},
  "save_runtime_writing_session": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_writing_session">>(unitResultShape)},
  "get_runtime_manuscript": {kind: 'json', codec: defineSerde<CommandResult<"get_runtime_manuscript">>({kind: 'ref', resolve: () => codec4.shape})},
  "detect_runtime_latex_toolchain": {kind: 'json', codec: defineSerde<CommandResult<"detect_runtime_latex_toolchain">>({kind: 'ref', resolve: () => codec22.shape})},
  "forward_runtime_manuscript_synctex": {kind: 'json', codec: defineSerde<CommandResult<"forward_runtime_manuscript_synctex">>({kind: 'array', item: {kind: 'ref', resolve: () => codec23.shape}})},
  "inverse_runtime_manuscript_synctex": {kind: 'json', codec: defineSerde<CommandResult<"inverse_runtime_manuscript_synctex">>({kind: 'array', item: {kind: 'ref', resolve: () => codec24.shape}})},
  "start_runtime_manuscript_compile": {kind: 'json', codec: defineSerde<CommandResult<"start_runtime_manuscript_compile">>({kind: 'ref', resolve: () => codec25.shape})},
  "is_runtime_manuscript_compile_current": {kind: 'json', codec: defineSerde<CommandResult<"is_runtime_manuscript_compile_current">>({kind: 'bool'})},
  "read_runtime_manuscript_compile_pdf": {kind: 'json', codec: defineSerde<CommandResult<"read_runtime_manuscript_compile_pdf">>({kind: 'ref', resolve: () => CommandByteVectorSerde.shape})},
  "cancel_runtime_manuscript_compile": {kind: 'json', codec: defineSerde<CommandResult<"cancel_runtime_manuscript_compile">>(unitResultShape)},
  "get_runtime_manuscript_compile_run": {kind: 'json', codec: defineSerde<CommandResult<"get_runtime_manuscript_compile_run">>({kind: 'ref', resolve: () => codec25.shape})},
  "get_latest_runtime_manuscript_compile_run": {kind: 'json', codec: defineSerde<CommandResult<"get_latest_runtime_manuscript_compile_run">>({kind: 'option', item: {kind: 'ref', resolve: () => codec25.shape}})},
  "get_latest_pdf_runtime_manuscript_compile_run": {kind: 'json', codec: defineSerde<CommandResult<"get_latest_pdf_runtime_manuscript_compile_run">>({kind: 'option', item: {kind: 'ref', resolve: () => codec25.shape}})},
  "list_runtime_literature": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_literature">>({kind: 'array', item: {kind: 'ref', resolve: () => codec26.shape}})},
  "list_runtime_trashed_literature": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_trashed_literature">>({kind: 'array', item: {kind: 'ref', resolve: () => codec26.shape}})},
  "get_runtime_literature_item": {kind: 'json', codec: defineSerde<CommandResult<"get_runtime_literature_item">>({kind: 'ref', resolve: () => codec26.shape})},
  "save_runtime_literature_item": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_literature_item">>({kind: 'ref', resolve: () => codec26.shape})},
  "list_runtime_duplicate_candidates": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_duplicate_candidates">>({kind: 'array', item: {kind: 'ref', resolve: () => codec27.shape}})},
  "list_runtime_merge_operations": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_merge_operations">>({kind: 'array', item: {kind: 'ref', resolve: () => codec28.shape}})},
  "undo_runtime_merge_operation": {kind: 'json', codec: defineSerde<CommandResult<"undo_runtime_merge_operation">>(unitResultShape)},
  "merge_runtime_duplicate_candidate": {kind: 'json', codec: defineSerde<CommandResult<"merge_runtime_duplicate_candidate">>({kind: 'ref', resolve: () => codec28.shape})},
  "apply_runtime_literature_lifecycle": {kind: 'json', codec: defineSerde<CommandResult<"apply_runtime_literature_lifecycle">>(unitResultShape)},
  "apply_runtime_literature_metadata": {kind: 'json', codec: defineSerde<CommandResult<"apply_runtime_literature_metadata">>({kind: 'ref', resolve: () => codec29.shape})},
  "apply_runtime_literature_import_jobs": {kind: 'json', codec: defineSerde<CommandResult<"apply_runtime_literature_import_jobs">>({kind: 'ref', resolve: () => codec30.shape})},
  "list_runtime_evidence_claims": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_evidence_claims">>({kind: 'array', item: {kind: 'ref', resolve: () => codec31.shape}})},
  "list_runtime_evidence_sources": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_evidence_sources">>({kind: 'array', item: {kind: 'ref', resolve: () => codec32.shape}})},
  "list_runtime_claim_evidence": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_claim_evidence">>({kind: 'array', item: {kind: 'ref', resolve: () => codec33.shape}})},
  "list_runtime_evidence_matrices": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_evidence_matrices">>({kind: 'array', item: {kind: 'ref', resolve: () => codec34.shape}})},
  "save_runtime_evidence_claim": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_evidence_claim">>({kind: 'ref', resolve: () => codec31.shape})},
  "link_runtime_claim_to_anchor": {kind: 'json', codec: defineSerde<CommandResult<"link_runtime_claim_to_anchor">>({kind: 'ref', resolve: () => codec33.shape})},
  "create_runtime_claim_with_evidence": {kind: 'json', codec: defineSerde<CommandResult<"create_runtime_claim_with_evidence">>({kind: 'ref', resolve: () => codec31.shape})},
  "list_runtime_derived_research_views": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_derived_research_views">>({kind: 'array', item: {kind: 'ref', resolve: () => codec35.shape}})},
  "save_runtime_derived_research_view": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_derived_research_view">>({kind: 'ref', resolve: () => codec35.shape})},
  "list_runtime_evidence_matrix_cells": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_evidence_matrix_cells">>({kind: 'array', item: {kind: 'ref', resolve: () => codec36.shape}})},
  "save_runtime_evidence_matrix": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_evidence_matrix">>({kind: 'ref', resolve: () => codec34.shape})},
  "save_runtime_evidence_matrix_cell": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_evidence_matrix_cell">>({kind: 'ref', resolve: () => codec36.shape})},
  "list_runtime_reference_records": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_reference_records">>({kind: 'array', item: {kind: 'ref', resolve: () => codec37.shape}})},
  "save_runtime_reference_record": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_reference_record">>({kind: 'ref', resolve: () => codec37.shape})},
  "search_runtime_research_concepts": {kind: 'json', codec: defineSerde<CommandResult<"search_runtime_research_concepts">>({kind: 'array', item: {kind: 'ref', resolve: () => codec38.shape}})},
  "save_runtime_research_concept": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_research_concept">>({kind: 'ref', resolve: () => codec38.shape})},
  "capture_runtime_research_concept_usage": {kind: 'json', codec: defineSerde<CommandResult<"capture_runtime_research_concept_usage">>({kind: 'ref', resolve: () => codec39.shape})},
  "save_runtime_structured_reading_unit": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_structured_reading_unit">>({kind: 'ref', resolve: () => codec40.shape})},
  "list_runtime_structured_reading_units": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_structured_reading_units">>({kind: 'array', item: {kind: 'ref', resolve: () => codec40.shape}})},
  "attach_runtime_pdf_path": {kind: 'json', codec: defineSerde<CommandResult<"attach_runtime_pdf_path">>({kind: 'ref', resolve: () => codec41.shape})},
  "rename_runtime_literature_attachment": {kind: 'json', codec: defineSerde<CommandResult<"rename_runtime_literature_attachment">>(unitResultShape)},
  "remove_runtime_literature_attachment": {kind: 'json', codec: defineSerde<CommandResult<"remove_runtime_literature_attachment">>({kind: 'ref', resolve: () => codec42.shape})},
  "read_runtime_attachment": {kind: 'bytes'},
  "reveal_runtime_attachments_in_file_manager": {kind: 'json', codec: defineSerde<CommandResult<"reveal_runtime_attachments_in_file_manager">>(unitResultShape)},
  "save_runtime_reading_state": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_reading_state">>(unitResultShape)},
  "get_runtime_reading_state": {kind: 'json', codec: defineSerde<CommandResult<"get_runtime_reading_state">>({kind: 'option', item: {kind: 'ref', resolve: () => codec43.shape}})},
  "runtime_attachment_is_indexed": {kind: 'json', codec: defineSerde<CommandResult<"runtime_attachment_is_indexed">>({kind: 'bool'})},
  "index_runtime_attachment_text": {kind: 'json', codec: defineSerde<CommandResult<"index_runtime_attachment_text">>(unitResultShape)},
  "start_runtime_pdf_import": {kind: 'json', codec: defineSerde<CommandResult<"start_runtime_pdf_import">>({kind: 'ref', resolve: () => codec44.shape})},
  "preview_runtime_doi_metadata": {kind: 'json', codec: defineSerde<CommandResult<"preview_runtime_doi_metadata">>({kind: 'ref', resolve: () => codec45.shape})},
  "decide_runtime_duplicate_candidate": {kind: 'json', codec: defineSerde<CommandResult<"decide_runtime_duplicate_candidate">>(unitResultShape)},
  "read_runtime_nal_query_collections": {kind: 'json', codec: defineSerde<CommandResult<"read_runtime_nal_query_collections">>({kind: 'ref', resolve: () => codec46.shape})},
  "read_runtime_nal_network": {kind: 'json', codec: defineSerde<CommandResult<"read_runtime_nal_network">>({kind: 'ref', resolve: () => codec47.shape})},
  "ensure_runtime_nal_annotation": {kind: 'json', codec: defineSerde<CommandResult<"ensure_runtime_nal_annotation">>({kind: 'ref', resolve: () => codec48.shape})},
  "mutate_runtime_nal_network": {kind: 'json', codec: defineSerde<CommandResult<"mutate_runtime_nal_network">>({kind: 'ref', resolve: () => codec47.shape})},
  "save_runtime_nal_query_collections": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_nal_query_collections">>({kind: 'ref', resolve: () => codec46.shape})},
  "hbs_read_document": {kind: 'json', codec: defineSerde<CommandResult<"hbs_read_document">>({kind: 'json'})},
  "hbs_commit_document": {kind: 'json', codec: defineSerde<CommandResult<"hbs_commit_document">>({kind: 'json'})},
  "publish_note_draft": {kind: 'json', codec: defineSerde<CommandResult<"publish_note_draft">>({kind: 'json'})},
  "hbs_read_preservation": {kind: 'json', codec: defineSerde<CommandResult<"hbs_read_preservation">>({kind: 'json'})},
  "hbs_save_preservation": {kind: 'json', codec: defineSerde<CommandResult<"hbs_save_preservation">>({kind: 'json'})},
  "application_update_status": {kind: 'json', codec: defineSerde<CommandResult<"application_update_status">>({kind: 'ref', resolve: () => codec49.shape})},
  "application_update_check": {kind: 'json', codec: defineSerde<CommandResult<"application_update_check">>({kind: 'ref', resolve: () => codec49.shape})},
  "application_update_download": {kind: 'json', codec: defineSerde<CommandResult<"application_update_download">>({kind: 'ref', resolve: () => codec49.shape})},
  "application_update_pause": {kind: 'json', codec: defineSerde<CommandResult<"application_update_pause">>({kind: 'ref', resolve: () => codec49.shape})},
  "application_update_install": {kind: 'json', codec: defineSerde<CommandResult<"application_update_install">>({kind: 'ref', resolve: () => codec49.shape})},
  "structured_list_resources": {kind: 'json', codec: defineSerde<CommandResult<"structured_list_resources">>({kind: 'array', item: {kind: 'ref', resolve: () => codec50.shape}})},
  "structured_get_resource": {kind: 'json', codec: defineSerde<CommandResult<"structured_get_resource">>({kind: 'ref', resolve: () => codec50.shape})},
  "structured_get_resource_version": {kind: 'json', codec: defineSerde<CommandResult<"structured_get_resource_version">>({kind: 'ref', resolve: () => codec50.shape})},
  "structured_get_resource_sources": {kind: 'json', codec: defineSerde<CommandResult<"structured_get_resource_sources">>({kind: 'json'})},
  "structured_create_template": {kind: 'json', codec: defineSerde<CommandResult<"structured_create_template">>({kind: 'ref', resolve: () => codec50.shape})},
  "structured_write_resource": {kind: 'json', codec: defineSerde<CommandResult<"structured_write_resource">>({kind: 'ref', resolve: () => codec51.shape})},
  "structured_patch_resource": {kind: 'json', codec: defineSerde<CommandResult<"structured_patch_resource">>({kind: 'ref', resolve: () => codec51.shape})},
  "structured_review_resource": {kind: 'json', codec: defineSerde<CommandResult<"structured_review_resource">>({kind: 'ref', resolve: () => codec50.shape})},
  "structured_restore_resource_history": {kind: 'json', codec: defineSerde<CommandResult<"structured_restore_resource_history">>({kind: 'ref', resolve: () => codec50.shape})},
  "structured_bind_template": {kind: 'json', codec: defineSerde<CommandResult<"structured_bind_template">>({kind: 'ref', resolve: () => codec50.shape})},
  "structured_import_legacy": {kind: 'json', codec: defineSerde<CommandResult<"structured_import_legacy">>({kind: 'array', item: {kind: 'ref', resolve: () => codec50.shape}})},
  "structured_resource_import_startup": {kind: 'json', codec: defineSerde<CommandResult<"structured_resource_import_startup">>({kind: 'ref', resolve: () => codec52.shape})},
  "agent_read_context_configuration": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_configuration">>({kind: 'option', item: {kind: 'ref', resolve: () => codec53.shape}})},
  "agent_save_context_configuration": {kind: 'json', codec: defineSerde<CommandResult<"agent_save_context_configuration">>({kind: 'ref', resolve: () => codec53.shape})},
  "agent_save_context_configuration_proven": {kind: 'json', codec: defineSerde<CommandResult<"agent_save_context_configuration_proven">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_read_context_configuration_save_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_configuration_save_status">>({kind: 'ref', resolve: () => codec55.shape})},
  "agent_seed_context_configuration_proven": {kind: 'json', codec: defineSerde<CommandResult<"agent_seed_context_configuration_proven">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_read_context_configuration_seed_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_configuration_seed_status">>({kind: 'ref', resolve: () => codec55.shape})},
  "agent_read_context_configuration_environment": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_configuration_environment">>({kind: 'ref', resolve: () => codec56.shape})},
  "get_browser_connector_status": {kind: 'json', codec: defineSerde<CommandResult<"get_browser_connector_status">>({kind: 'ref', resolve: () => codec57.shape})},
  "agent_read_text_patch_proposal": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_text_patch_proposal">>({kind: 'option', item: {kind: 'ref', resolve: () => codec58.shape}})},
  "agent_note_text_patch_conversations": {kind: 'json', codec: defineSerde<CommandResult<"agent_note_text_patch_conversations">>({kind: 'array', item: {kind: 'string'}})},
  "agent_decide_text_patch": {kind: 'json', codec: defineSerde<CommandResult<"agent_decide_text_patch">>({kind: 'ref', resolve: () => codec59.shape})},
  "agent_resolve_note_text_patch": {kind: 'json', codec: defineSerde<CommandResult<"agent_resolve_note_text_patch">>({kind: 'ref', resolve: () => codec60.shape})},
  "agent_register_note_text_editor": {kind: 'json', codec: defineSerde<CommandResult<"agent_register_note_text_editor">>(unitResultShape)},
  "agent_ack_note_text_editor": {kind: 'json', codec: defineSerde<CommandResult<"agent_ack_note_text_editor">>(unitResultShape)},
  "explain_dictionary_word": {kind: 'json', codec: defineSerde<CommandResult<"explain_dictionary_word">>({kind: 'ref', resolve: () => codec61.shape})},
  "follow_up_dictionary_word": {kind: 'json', codec: defineSerde<CommandResult<"follow_up_dictionary_word">>({kind: 'ref', resolve: () => codec62.shape})},
  "save_word_explanation": {kind: 'json', codec: defineSerde<CommandResult<"save_word_explanation">>({kind: 'json'})},
  "list_word_explanations": {kind: 'json', codec: defineSerde<CommandResult<"list_word_explanations">>({kind: 'array', item: {kind: 'json'}})},
  "delete_word_explanation": {kind: 'json', codec: defineSerde<CommandResult<"delete_word_explanation">>(unitResultShape)},
  "cancel_word_explanation": {kind: 'json', codec: defineSerde<CommandResult<"cancel_word_explanation">>(unitResultShape)},
  "read_dictionary_asset": {kind: 'json', codec: defineSerde<CommandResult<"read_dictionary_asset">>({kind: 'string'})},
  "agent_list_conversations": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_conversations">>({kind: 'ref', resolve: () => codec63.shape})},
  "agent_read_conversation_activity": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_conversation_activity">>({kind: 'ref', resolve: () => codec64.shape})},
  "agent_set_conversation_archived": {kind: 'json', codec: defineSerde<CommandResult<"agent_set_conversation_archived">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_read_conversation_archive_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_conversation_archive_status">>({kind: 'ref', resolve: () => codec65.shape})},
  "agent_read_conversation_metadata": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_conversation_metadata">>({kind: 'ref', resolve: () => codec66.shape})},
  "agent_export_conversation_snapshot": {kind: 'json', codec: defineSerde<CommandResult<"agent_export_conversation_snapshot">>({kind: 'ref', resolve: () => codec67.shape})},
  "agent_read_message_data": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_message_data">>({kind: 'ref', resolve: () => codec68.shape})},
  "agent_pin_evidence_image": {kind: 'json', codec: defineSerde<CommandResult<"agent_pin_evidence_image">>({kind: 'ref', resolve: () => codec69.shape})},
  "agent_read_evidence_image": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_evidence_image">>({kind: 'ref', resolve: () => CommandByteVectorSerde.shape})},
  "agent_release_evidence_image": {kind: 'json', codec: defineSerde<CommandResult<"agent_release_evidence_image">>(unitResultShape)},
  "agent_reconcile_evidence_drafts": {kind: 'json', codec: defineSerde<CommandResult<"agent_reconcile_evidence_drafts">>(unitResultShape)},
  "agent_download_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_download_conversation">>({kind: 'ref', resolve: () => codec70.shape})},
  "agent_create_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_create_conversation">>({kind: 'ref', resolve: () => codec71.shape})},
  "agent_search_context_resources": {kind: 'json', codec: defineSerde<CommandResult<"agent_search_context_resources">>({kind: 'array', item: {kind: 'ref', resolve: () => codec72.shape}})},
  "agent_search_context_catalog": {kind: 'json', codec: defineSerde<CommandResult<"agent_search_context_catalog">>({kind: 'array', item: {kind: 'ref', resolve: () => codec72.shape}})},
  "agent_recommend_context": {kind: 'json', codec: defineSerde<CommandResult<"agent_recommend_context">>({kind: 'ref', resolve: () => codec72.shape})},
  "agent_list_context_conversations": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_context_conversations">>({kind: 'array', item: {kind: 'ref', resolve: () => codec73.shape}})},
  "agent_list_context_directories": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_context_directories">>({kind: 'array', item: {kind: 'ref', resolve: () => codec74.shape}})},
  "agent_read_context_directory": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_directory">>({kind: 'option', item: {kind: 'ref', resolve: () => codec74.shape}})},
  "agent_set_context_directory": {kind: 'json', codec: defineSerde<CommandResult<"agent_set_context_directory">>({kind: 'option', item: {kind: 'ref', resolve: () => codec74.shape}})},
  "agent_prepare_context_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_context_submission">>({kind: 'ref', resolve: () => codec75.shape})},
  "agent_prepare_context_submission_proven": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_context_submission_proven">>({kind: 'ref', resolve: () => codec76.shape})},
  "agent_read_context_submission_prepare_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_submission_prepare_status">>({kind: 'ref', resolve: () => codec76.shape})},
  "agent_start_context_submission_guarded": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_context_submission_guarded">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_read_context_start_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_start_status">>({kind: 'ref', resolve: () => codec78.shape})},
  "agent_read_context_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_input_queue">>({kind: 'ref', resolve: () => codec79.shape})},
  "agent_read_context_input_queue_edit_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_input_queue_edit_status">>({kind: 'ref', resolve: () => codec80.shape})},
  "agent_edit_context_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_edit_context_input_queue">>({kind: 'ref', resolve: () => codec79.shape})},
  "agent_read_pending_context_queue_preview": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_pending_context_queue_preview">>({kind: 'option', item: {kind: 'ref', resolve: () => codec75.shape}})},
  "agent_restore_context_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_context_submission">>({kind: 'ref', resolve: () => codec75.shape})},
  "agent_start_context_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_context_submission">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_steer_context_turn": {kind: 'json', codec: defineSerde<CommandResult<"agent_steer_context_turn">>({kind: 'ref', resolve: () => codec81.shape})},
  "agent_prepare_steering_handoff": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_steering_handoff">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_finish_steering_handoff": {kind: 'json', codec: defineSerde<CommandResult<"agent_finish_steering_handoff">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_release_steering_handoff": {kind: 'json', codec: defineSerde<CommandResult<"agent_release_steering_handoff">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_cancel_unregistered_steering_handoff": {kind: 'json', codec: defineSerde<CommandResult<"agent_cancel_unregistered_steering_handoff">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_read_steering_handoffs": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_steering_handoffs">>({kind: 'ref', resolve: () => codec82.shape})},
  "agent_read_steering_handoff_resolution": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_steering_handoff_resolution">>({kind: 'ref', resolve: () => codec83.shape})},
  "agent_open_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_open_conversation">>({kind: 'ref', resolve: () => codec71.shape})},
  "agent_read_history": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_history">>({kind: 'ref', resolve: () => codec84.shape})},
  "agent_wait_for_history": {kind: 'json', codec: defineSerde<CommandResult<"agent_wait_for_history">>({kind: 'ref', resolve: () => codec85.shape})},
  "agent_create_history_wait": {kind: 'json', codec: defineSerde<CommandResult<"agent_create_history_wait">>({kind: 'u32'})},
  "agent_wait_for_history_cancellable": {kind: 'json', codec: defineSerde<CommandResult<"agent_wait_for_history_cancellable">>({kind: 'ref', resolve: () => codec85.shape})},
  "agent_cancel_history_wait": {kind: 'json', codec: defineSerde<CommandResult<"agent_cancel_history_wait">>(unitResultShape)},
  "agent_list_application_skills": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_application_skills">>({kind: 'ref', resolve: () => codec86.shape})},
  "agent_read_skill_document": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_skill_document">>({kind: 'string'})},
  "system_documents_location": {kind: 'json', codec: defineSerde<CommandResult<"system_documents_location">>({kind: 'string'})},
  "text_document_export": {kind: 'json', codec: defineSerde<CommandResult<"text_document_export">>(unitResultShape)},
  "export_note_recovery_file": {kind: 'json', codec: defineSerde<CommandResult<"export_note_recovery_file">>(unitResultShape)},
  "note_document_export_capabilities": {kind: 'json', codec: defineSerde<CommandResult<"note_document_export_capabilities">>({kind: 'ref', resolve: () => codec87.shape})},
  "begin_note_document_export": {kind: 'json', codec: defineSerde<CommandResult<"begin_note_document_export">>(unitResultShape)},
  "cancel_note_document_export": {kind: 'json', codec: defineSerde<CommandResult<"cancel_note_document_export">>({kind: 'bool'})},
  "release_note_document_export": {kind: 'json', codec: defineSerde<CommandResult<"release_note_document_export">>(unitResultShape)},
  "run_note_document_export": {kind: 'json', codec: defineSerde<CommandResult<"run_note_document_export">>(unitResultShape)},
  "system_documents_list": {kind: 'json', codec: defineSerde<CommandResult<"system_documents_list">>({kind: 'array', item: {kind: 'ref', resolve: () => codec88.shape}})},
  "system_documents_read": {kind: 'json', codec: defineSerde<CommandResult<"system_documents_read">>({kind: 'ref', resolve: () => codec88.shape})},
  "system_documents_write": {kind: 'json', codec: defineSerde<CommandResult<"system_documents_write">>({kind: 'ref', resolve: () => codec88.shape})},
  "system_documents_pending": {kind: 'json', codec: defineSerde<CommandResult<"system_documents_pending">>({kind: 'array', item: {kind: 'ref', resolve: () => codec89.shape}})},
  "system_documents_decide": {kind: 'json', codec: defineSerde<CommandResult<"system_documents_decide">>(unitResultShape)},
  "agent_list_host_resources": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_host_resources">>({kind: 'array', item: {kind: 'ref', resolve: () => codec90.shape}})},
  "agent_scan_skill_import": {kind: 'json', codec: defineSerde<CommandResult<"agent_scan_skill_import">>({kind: 'ref', resolve: () => codec91.shape})},
  "agent_install_skill_import": {kind: 'json', codec: defineSerde<CommandResult<"agent_install_skill_import">>(unitResultShape)},
  "agent_remove_skill": {kind: 'json', codec: defineSerde<CommandResult<"agent_remove_skill">>(unitResultShape)},
  "agent_cancel_skill_import": {kind: 'json', codec: defineSerde<CommandResult<"agent_cancel_skill_import">>(unitResultShape)},
  "agent_read_mcp_configuration": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_mcp_configuration">>({kind: 'string'})},
  "agent_save_mcp_configuration": {kind: 'json', codec: defineSerde<CommandResult<"agent_save_mcp_configuration">>(unitResultShape)},
  "agent_set_mcp_credential": {kind: 'json', codec: defineSerde<CommandResult<"agent_set_mcp_credential">>(unitResultShape)},
  "agent_list_execution_hosts": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_execution_hosts">>({kind: 'array', item: {kind: 'ref', resolve: () => codec92.shape}})},
  "agent_set_host_shell_authorization": {kind: 'json', codec: defineSerde<CommandResult<"agent_set_host_shell_authorization">>(unitResultShape)},
  "agent_set_application_skill_enabled": {kind: 'json', codec: defineSerde<CommandResult<"agent_set_application_skill_enabled">>({kind: 'ref', resolve: () => codec86.shape})},
  "agent_list_child_tasks": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_child_tasks">>({kind: 'array', item: {kind: 'ref', resolve: () => codec93.shape}})},
  "agent_reconcile_child_task": {kind: 'json', codec: defineSerde<CommandResult<"agent_reconcile_child_task">>({kind: 'ref', resolve: () => codec93.shape})},
  "agent_spawn_writing_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_spawn_writing_child">>({kind: 'ref', resolve: () => codec94.shape})},
  "agent_interrupt_turn": {kind: 'json', codec: defineSerde<CommandResult<"agent_interrupt_turn">>({kind: 'ref', resolve: () => codec95.shape})},
  "agent_observe_task": {kind: 'json', codec: defineSerde<CommandResult<"agent_observe_task">>({kind: 'ref', resolve: () => codec96.shape})},
  "agent_install_mcp_runtime": {kind: 'json', codec: defineSerde<CommandResult<"agent_install_mcp_runtime">>({kind: 'ref', resolve: () => codec97.shape})},
  "agent_list_mcp_servers": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_mcp_servers">>({kind: 'array', item: {kind: 'ref', resolve: () => codec98.shape}})},
  "agent_revoke_mcp_server": {kind: 'json', codec: defineSerde<CommandResult<"agent_revoke_mcp_server">>(unitResultShape)},
  "read_agent_compile_pdf": {kind: 'json', codec: defineSerde<CommandResult<"read_agent_compile_pdf">>({kind: 'ref', resolve: () => CommandByteVectorSerde.shape})},
  "read_agent_compile_synctex": {kind: 'json', codec: defineSerde<CommandResult<"read_agent_compile_synctex">>({kind: 'ref', resolve: () => CommandByteVectorSerde.shape})},
  "forward_agent_compile_synctex": {kind: 'json', codec: defineSerde<CommandResult<"forward_agent_compile_synctex">>({kind: 'array', item: {kind: 'ref', resolve: () => codec23.shape}})},
  "inverse_agent_compile_synctex": {kind: 'json', codec: defineSerde<CommandResult<"inverse_agent_compile_synctex">>({kind: 'array', item: {kind: 'ref', resolve: () => codec24.shape}})},
  "agent_create_manuscript_git_version": {kind: 'json', codec: defineSerde<CommandResult<"agent_create_manuscript_git_version">>({kind: 'ref', resolve: () => codec99.shape})},
  "agent_list_manuscript_git_versions": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_manuscript_git_versions">>({kind: 'ref', resolve: () => codec100.shape})},
  "agent_initialize_manuscript_git_repository": {kind: 'json', codec: defineSerde<CommandResult<"agent_initialize_manuscript_git_repository">>({kind: 'ref', resolve: () => codec101.shape})},
  "agent_list_manuscript_git_branches": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_manuscript_git_branches">>({kind: 'ref', resolve: () => codec102.shape})},
  "agent_create_manuscript_git_branch": {kind: 'json', codec: defineSerde<CommandResult<"agent_create_manuscript_git_branch">>({kind: 'ref', resolve: () => codec102.shape})},
  "agent_delete_manuscript_git_branch": {kind: 'json', codec: defineSerde<CommandResult<"agent_delete_manuscript_git_branch">>({kind: 'ref', resolve: () => codec102.shape})},
  "agent_diff_manuscript_git_versions": {kind: 'json', codec: defineSerde<CommandResult<"agent_diff_manuscript_git_versions">>({kind: 'ref', resolve: () => codec103.shape})},
  "agent_restore_manuscript_git_version": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_manuscript_git_version">>({kind: 'ref', resolve: () => codec104.shape})},
  "agent_latest_manuscript_git_restore_scope": {kind: 'json', codec: defineSerde<CommandResult<"agent_latest_manuscript_git_restore_scope">>({kind: 'option', item: {kind: 'ref', resolve: () => codec105.shape}})},
  "agent_create_git_worktree": {kind: 'json', codec: defineSerde<CommandResult<"agent_create_git_worktree">>({kind: 'ref', resolve: () => codec106.shape})},
  "agent_list_git_worktrees": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_git_worktrees">>({kind: 'array', item: {kind: 'ref', resolve: () => codec106.shape}})},
  "agent_remove_git_worktree": {kind: 'json', codec: defineSerde<CommandResult<"agent_remove_git_worktree">>(unitResultShape)},
  "agent_read_manuscript_git_version_file": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_manuscript_git_version_file">>({kind: 'ref', resolve: () => codec107.shape})},
  "agent_read_manuscript_instruction_trust": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_manuscript_instruction_trust">>({kind: 'ref', resolve: () => codec108.shape})},
  "agent_update_manuscript_instruction_trust": {kind: 'json', codec: defineSerde<CommandResult<"agent_update_manuscript_instruction_trust">>({kind: 'ref', resolve: () => codec108.shape})},
  "agent_review_compaction_hooks": {kind: 'json', codec: defineSerde<CommandResult<"agent_review_compaction_hooks">>({kind: 'ref', resolve: () => codec109.shape})},
  "agent_approve_compaction_hook": {kind: 'json', codec: defineSerde<CommandResult<"agent_approve_compaction_hook">>({kind: 'ref', resolve: () => codec110.shape})},
  "agent_revoke_compaction_hook": {kind: 'json', codec: defineSerde<CommandResult<"agent_revoke_compaction_hook">>({kind: 'ref', resolve: () => codec110.shape})},
  "agent_prepare_writing_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_writing_submission">>({kind: 'ref', resolve: () => codec111.shape})},
  "agent_read_writing_submission_prepare_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_submission_prepare_status">>({kind: 'ref', resolve: () => codec112.shape})},
  "agent_list_writing_file_deliveries": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_writing_file_deliveries">>({kind: 'ref', resolve: () => codec113.shape})},
  "agent_acknowledge_writing_file_delivery": {kind: 'json', codec: defineSerde<CommandResult<"agent_acknowledge_writing_file_delivery">>(unitResultShape)},
  "agent_report_writing_file_delivery": {kind: 'json', codec: defineSerde<CommandResult<"agent_report_writing_file_delivery">>(unitResultShape)},
  "agent_report_writing_successor_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_report_writing_successor_workspace">>(unitResultShape)},
  "agent_restore_writing_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_writing_submission">>({kind: 'ref', resolve: () => codec111.shape})},
  "agent_prepare_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_writing_workspace">>({kind: 'ref', resolve: () => codec114.shape})},
  "agent_prepare_next_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_next_writing_workspace">>({kind: 'ref', resolve: () => codec115.shape})},
  "agent_recover_next_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_recover_next_writing_workspace">>({kind: 'ref', resolve: () => codec115.shape})},
  "agent_restore_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_writing_workspace">>({kind: 'ref', resolve: () => codec114.shape})},
  "agent_approve_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_approve_writing_workspace">>({kind: 'ref', resolve: () => codec114.shape})},
  "agent_revoke_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_revoke_writing_workspace">>(unitResultShape)},
  "agent_publish_writing_proposal": {kind: 'json', codec: defineSerde<CommandResult<"agent_publish_writing_proposal">>({kind: 'ref', resolve: () => codec116.shape})},
  "agent_writing_proposal_application": {kind: 'json', codec: defineSerde<CommandResult<"agent_writing_proposal_application">>({kind: 'ref', resolve: () => codec117.shape})},
  "agent_writing_editor_restoration": {kind: 'json', codec: defineSerde<CommandResult<"agent_writing_editor_restoration">>({kind: 'ref', resolve: () => codec118.shape})},
  "agent_writing_undo_editor_restoration": {kind: 'json', codec: defineSerde<CommandResult<"agent_writing_undo_editor_restoration">>({kind: 'ref', resolve: () => codec119.shape})},
  "agent_writing_proposal_undo": {kind: 'json', codec: defineSerde<CommandResult<"agent_writing_proposal_undo">>({kind: 'ref', resolve: () => codec120.shape})},
  "agent_find_writing_proposal_undo": {kind: 'json', codec: defineSerde<CommandResult<"agent_find_writing_proposal_undo">>({kind: 'option', item: {kind: 'ref', resolve: () => codec120.shape}})},
  "agent_list_pending_writing_undos": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_pending_writing_undos">>({kind: 'ref', resolve: () => codec121.shape})},
  "agent_list_pending_writing_applications": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_pending_writing_applications">>({kind: 'ref', resolve: () => codec122.shape})},
  "agent_find_writing_proposal_application": {kind: 'json', codec: defineSerde<CommandResult<"agent_find_writing_proposal_application">>({kind: 'option', item: {kind: 'ref', resolve: () => codec117.shape}})},
  "agent_latest_writing_proposal": {kind: 'json', codec: defineSerde<CommandResult<"agent_latest_writing_proposal">>({kind: 'option', item: {kind: 'ref', resolve: () => codec116.shape}})},
  "agent_reject_writing_proposal": {kind: 'json', codec: defineSerde<CommandResult<"agent_reject_writing_proposal">>({kind: 'ref', resolve: () => codec116.shape})},
  "agent_review_writing_proposal": {kind: 'json', codec: defineSerde<CommandResult<"agent_review_writing_proposal">>({kind: 'ref', resolve: () => codec116.shape})},
  "agent_review_writing_proposal_file": {kind: 'json', codec: defineSerde<CommandResult<"agent_review_writing_proposal_file">>({kind: 'ref', resolve: () => codec123.shape})},
  "agent_review_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_review_writing_workspace">>({kind: 'ref', resolve: () => codec124.shape})},
  "agent_review_writing_workspace_binding": {kind: 'json', codec: defineSerde<CommandResult<"agent_review_writing_workspace_binding">>({kind: 'ref', resolve: () => codec124.shape})},
  "agent_list_writing_workspace_reviews": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_writing_workspace_reviews">>({kind: 'ref', resolve: () => codec125.shape})},
  "agent_find_writing_workspace_discard": {kind: 'json', codec: defineSerde<CommandResult<"agent_find_writing_workspace_discard">>({kind: 'option', item: {kind: 'ref', resolve: () => codec126.shape}})},
  "agent_preview_writing_workspace_discard": {kind: 'json', codec: defineSerde<CommandResult<"agent_preview_writing_workspace_discard">>({kind: 'ref', resolve: () => codec127.shape})},
  "agent_discard_writing_workspace": {kind: 'json', codec: defineSerde<CommandResult<"agent_discard_writing_workspace">>({kind: 'ref', resolve: () => codec126.shape})},
  "agent_review_writing_workspace_file": {kind: 'json', codec: defineSerde<CommandResult<"agent_review_writing_workspace_file">>({kind: 'ref', resolve: () => codec128.shape})},
  "agent_start_writing_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_writing_submission">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_read_writing_start_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_start_status">>({kind: 'ref', resolve: () => codec129(codec130).shape})},
  "agent_read_writing_compaction_start_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_compaction_start_status">>({kind: 'ref', resolve: () => codec129(codec131).shape})},
  "agent_resume_writing_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_resume_writing_child">>({kind: 'ref', resolve: () => codec94.shape})},
  "agent_resume_paper_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_resume_paper_child">>({kind: 'ref', resolve: () => codec132.shape})},
  "agent_resume_note_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_resume_note_child">>({kind: 'ref', resolve: () => codec133.shape})},
  "agent_resume_reading_note_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_resume_reading_note_child">>({kind: 'ref', resolve: () => codec133.shape})},
  "agent_steer_writing_turn": {kind: 'json', codec: defineSerde<CommandResult<"agent_steer_writing_turn">>({kind: 'ref', resolve: () => codec134.shape})},
  "agent_read_writing_steering_recovery": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_steering_recovery">>({kind: 'ref', resolve: () => codec135.shape})},
  "agent_read_writing_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_input_queue">>({kind: 'ref', resolve: () => codec136.shape})},
  "agent_read_writing_input_queue_edit_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_input_queue_edit_status">>({kind: 'ref', resolve: () => codec80.shape})},
  "agent_list_unstarted_writing_queue_admissions": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_unstarted_writing_queue_admissions">>({kind: 'ref', resolve: () => codec137.shape})},
  "agent_edit_writing_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_edit_writing_input_queue">>({kind: 'ref', resolve: () => codec136.shape})},
  "agent_prepare_writing_queue_preview": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_writing_queue_preview">>({kind: 'ref', resolve: () => codec138.shape})},
  "agent_read_writing_queue_preview_prepare_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_queue_preview_prepare_status">>({kind: 'ref', resolve: () => codec139.shape})},
  "agent_prepare_writing_queued_compaction": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_writing_queued_compaction">>({kind: 'ref', resolve: () => codec140.shape})},
  "agent_read_writing_queued_compaction": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_queued_compaction">>({kind: 'option', item: {kind: 'ref', resolve: () => codec141.shape}})},
  "agent_settle_writing_queued_compaction": {kind: 'json', codec: defineSerde<CommandResult<"agent_settle_writing_queued_compaction">>({kind: 'ref', resolve: () => codec142.shape})},
  "agent_read_pending_writing_queue_preview": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_pending_writing_queue_preview">>({kind: 'option', item: {kind: 'ref', resolve: () => codec138.shape}})},
  "agent_cancel_writing_queue_preview": {kind: 'json', codec: defineSerde<CommandResult<"agent_cancel_writing_queue_preview">>({kind: 'ref', resolve: () => codec136.shape})},
  "agent_read_writing_queue_preview_cancel_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_queue_preview_cancel_status">>({kind: 'ref', resolve: () => codec143.shape})},
  "agent_start_writing_queued_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_writing_queued_submission">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_read_writing_queued_start_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_queued_start_status">>({kind: 'ref', resolve: () => codec144.shape})},
  "agent_rename_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_rename_conversation">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_read_conversation_rename_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_conversation_rename_status">>({kind: 'ref', resolve: () => codec65.shape})},
  "agent_create_bound_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_create_bound_conversation">>({kind: 'ref', resolve: () => codec54.shape})},
  "agent_read_bound_conversation_creation_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_bound_conversation_creation_status">>({kind: 'ref', resolve: () => codec65.shape})},
  "agent_read_child_creation_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_child_creation_status">>({kind: 'ref', resolve: () => codec145.shape})},
  "agent_migrate_paper_reading_history": {kind: 'json', codec: defineSerde<CommandResult<"agent_migrate_paper_reading_history">>({kind: 'ref', resolve: () => codec146.shape})},
  "agent_read_paper_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_paper_input_queue">>({kind: 'ref', resolve: () => codec147.shape})},
  "agent_read_paper_input_queue_edit_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_paper_input_queue_edit_status">>({kind: 'ref', resolve: () => codec80.shape})},
  "agent_edit_paper_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_edit_paper_input_queue">>({kind: 'ref', resolve: () => codec147.shape})},
  "agent_steer_paper_turn": {kind: 'json', codec: defineSerde<CommandResult<"agent_steer_paper_turn">>({kind: 'ref', resolve: () => codec81.shape})},
  "agent_search_conversations": {kind: 'json', codec: defineSerde<CommandResult<"agent_search_conversations">>({kind: 'ref', resolve: () => codec148.shape})},
  "agent_fork_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_fork_conversation">>({kind: 'ref', resolve: () => codec149.shape})},
  "agent_read_conversation_fork_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_conversation_fork_status">>({kind: 'ref', resolve: () => codec65.shape})},
  "agent_rollback_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_rollback_conversation">>({kind: 'ref', resolve: () => codec150.shape})},
  "agent_read_rollback_authorization_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_rollback_authorization_status">>({kind: 'ref', resolve: () => codec151.shape})},
  "agent_read_conversation_fork_origin": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_conversation_fork_origin">>({kind: 'ref', resolve: () => codec152.shape})},
  "agent_delete_conversation": {kind: 'json', codec: defineSerde<CommandResult<"agent_delete_conversation">>({kind: 'ref', resolve: () => codec153.shape})},
  "agent_delete_conversations_batch": {kind: 'json', codec: defineSerde<CommandResult<"agent_delete_conversations_batch">>({kind: 'ref', resolve: () => codec154.shape})},
  "agent_read_conversation_deletion_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_conversation_deletion_status">>({kind: 'ref', resolve: () => codec65.shape})},
  "list_projects": {kind: 'json', codec: defineSerde<CommandResult<"list_projects">>({kind: 'array', item: {kind: 'ref', resolve: () => codec155.shape}})},
  "export_research_knowledge": {kind: 'json', codec: defineSerde<CommandResult<"export_research_knowledge">>({kind: 'ref', resolve: () => codec156.shape})},
  "export_runtime_research_knowledge": {kind: 'json', codec: defineSerde<CommandResult<"export_runtime_research_knowledge">>({kind: 'ref', resolve: () => codec156.shape})},
  "cancel_runtime_research_export": {kind: 'json', codec: defineSerde<CommandResult<"cancel_runtime_research_export">>({kind: 'bool'})},
  "cancel_research_export": {kind: 'json', codec: defineSerde<CommandResult<"cancel_research_export">>({kind: 'bool'})},
  "get_content_storage_report": {kind: 'json', codec: defineSerde<CommandResult<"get_content_storage_report">>({kind: 'ref', resolve: () => codec157.shape})},
  "get_content_gc_status": {kind: 'json', codec: defineSerde<CommandResult<"get_content_gc_status">>({kind: 'ref', resolve: () => codec158.shape})},
  "scan_content_storage": {kind: 'json', codec: defineSerde<CommandResult<"scan_content_storage">>({kind: 'usize'})},
  "start_content_gc": {kind: 'json', codec: defineSerde<CommandResult<"start_content_gc">>({kind: 'ref', resolve: () => codec159.shape})},
  "cancel_content_gc": {kind: 'json', codec: defineSerde<CommandResult<"cancel_content_gc">>({kind: 'bool'})},
  "get_docling_settings": {kind: 'json', codec: defineSerde<CommandResult<"get_docling_settings">>({kind: 'ref', resolve: () => codec160.shape})},
  "get_docling_model_storage": {kind: 'json', codec: defineSerde<CommandResult<"get_docling_model_storage">>({kind: 'ref', resolve: () => codec161.shape})},
  "delete_docling_models": {kind: 'json', codec: defineSerde<CommandResult<"delete_docling_models">>({kind: 'ref', resolve: () => codec161.shape})},
  "get_docling_model_status": {kind: 'json', codec: defineSerde<CommandResult<"get_docling_model_status">>({kind: 'ref', resolve: () => codec162.shape})},
  "check_docling_model_update": {kind: 'json', codec: defineSerde<CommandResult<"check_docling_model_update">>({kind: 'ref', resolve: () => codec162.shape})},
  "download_docling_models": {kind: 'json', codec: defineSerde<CommandResult<"download_docling_models">>({kind: 'ref', resolve: () => codec162.shape})},
  "save_docling_settings": {kind: 'json', codec: defineSerde<CommandResult<"save_docling_settings">>({kind: 'ref', resolve: () => codec160.shape})},
  "get_docling_service_status": {kind: 'json', codec: defineSerde<CommandResult<"get_docling_service_status">>({kind: 'ref', resolve: () => codec163.shape})},
  "ping_docling_service": {kind: 'json', codec: defineSerde<CommandResult<"ping_docling_service">>({kind: 'ref', resolve: () => codec164.shape})},
  "connect_docling_service": {kind: 'json', codec: defineSerde<CommandResult<"connect_docling_service">>({kind: 'ref', resolve: () => codec163.shape})},
  "disconnect_docling_service": {kind: 'json', codec: defineSerde<CommandResult<"disconnect_docling_service">>({kind: 'ref', resolve: () => codec163.shape})},
  "parse_attachment_with_docling": {kind: 'json', codec: defineSerde<CommandResult<"parse_attachment_with_docling">>({kind: 'ref', resolve: () => codec165.shape})},
  "start_docling_parse_task": {kind: 'json', codec: defineSerde<CommandResult<"start_docling_parse_task">>({kind: 'ref', resolve: () => codec166.shape})},
  "get_docling_parse_task": {kind: 'json', codec: defineSerde<CommandResult<"get_docling_parse_task">>({kind: 'ref', resolve: () => codec166.shape})},
  "cancel_docling_parse_task": {kind: 'json', codec: defineSerde<CommandResult<"cancel_docling_parse_task">>({kind: 'ref', resolve: () => codec166.shape})},
  "list_docling_parse_runs": {kind: 'json', codec: defineSerde<CommandResult<"list_docling_parse_runs">>({kind: 'array', item: {kind: 'ref', resolve: () => codec167.shape}})},
  "get_docling_parse_run": {kind: 'json', codec: defineSerde<CommandResult<"get_docling_parse_run">>({kind: 'ref', resolve: () => codec165.shape})},
  "get_docling_page_overlay": {kind: 'json', codec: defineSerde<CommandResult<"get_docling_page_overlay">>({kind: 'ref', resolve: () => codec168.shape})},
  "get_ai_credential_summary": {kind: 'json', codec: defineSerde<CommandResult<"get_ai_credential_summary">>({kind: 'ref', resolve: () => codec169.shape})},
  "get_chatgpt_account_status": {kind: 'json', codec: defineSerde<CommandResult<"get_chatgpt_account_status">>({kind: 'ref', resolve: () => codec170.shape})},
  "start_chatgpt_login": {kind: 'json', codec: defineSerde<CommandResult<"start_chatgpt_login">>({kind: 'ref', resolve: () => codec171.shape})},
  "cancel_chatgpt_login": {kind: 'json', codec: defineSerde<CommandResult<"cancel_chatgpt_login">>({kind: 'bool'})},
  "logout_chatgpt": {kind: 'json', codec: defineSerde<CommandResult<"logout_chatgpt">>({kind: 'bool'})},
  "set_ai_credential": {kind: 'json', codec: defineSerde<CommandResult<"set_ai_credential">>({kind: 'ref', resolve: () => codec169.shape})},
  "delete_ai_credential": {kind: 'json', codec: defineSerde<CommandResult<"delete_ai_credential">>({kind: 'ref', resolve: () => codec169.shape})},
  "get_llm_configuration": {kind: 'json', codec: defineSerde<CommandResult<"get_llm_configuration">>({kind: 'ref', resolve: () => codec172.shape})},
  "save_llm_provider_config": {kind: 'json', codec: defineSerde<CommandResult<"save_llm_provider_config">>({kind: 'ref', resolve: () => codec172.shape})},
  "save_llm_model_routes": {kind: 'json', codec: defineSerde<CommandResult<"save_llm_model_routes">>({kind: 'ref', resolve: () => codec172.shape})},
  "fetch_llm_provider_models": {kind: 'json', codec: defineSerde<CommandResult<"fetch_llm_provider_models">>({kind: 'ref', resolve: () => codec173.shape})},
  "get_codex_catalog_versions": {kind: 'json', codec: defineSerde<CommandResult<"get_codex_catalog_versions">>({kind: 'ref', resolve: () => codec174.shape})},
  "select_codex_catalog_version": {kind: 'json', codec: defineSerde<CommandResult<"select_codex_catalog_version">>({kind: 'ref', resolve: () => codec174.shape})},
  "list_ai_provider_overviews": {kind: 'json', codec: defineSerde<CommandResult<"list_ai_provider_overviews">>({kind: 'array', item: {kind: 'ref', resolve: () => codec175.shape}})},
  "save_ai_provider_settings": {kind: 'json', codec: defineSerde<CommandResult<"save_ai_provider_settings">>({kind: 'ref', resolve: () => codec176.shape})},
  "test_ai_provider": {kind: 'json', codec: defineSerde<CommandResult<"test_ai_provider">>({kind: 'ref', resolve: () => codec177.shape})},
  "preview_ai_task": {kind: 'json', codec: defineSerde<CommandResult<"preview_ai_task">>({kind: 'ref', resolve: () => codec178.shape})},
  "start_ai_run": {kind: 'json', codec: defineSerde<CommandResult<"start_ai_run">>({kind: 'ref', resolve: () => codec179.shape})},
  "prepare_paper_ai_reading_context": {kind: 'json', codec: defineSerde<CommandResult<"prepare_paper_ai_reading_context">>({kind: 'ref', resolve: () => codec180.shape})},
  "prepare_paper_reading_bootstrap": {kind: 'json', codec: defineSerde<CommandResult<"prepare_paper_reading_bootstrap">>({kind: 'json'})},
  "start_paper_analysis_workflow": {kind: 'json', codec: defineSerde<CommandResult<"start_paper_analysis_workflow">>({kind: 'ref', resolve: () => codec181.shape})},
  "cancel_paper_analysis_workflow": {kind: 'json', codec: defineSerde<CommandResult<"cancel_paper_analysis_workflow">>({kind: 'bool'})},
  "get_paper_analysis_workflow": {kind: 'json', codec: defineSerde<CommandResult<"get_paper_analysis_workflow">>({kind: 'ref', resolve: () => codec181.shape})},
  "get_latest_paper_analysis_workflow": {kind: 'json', codec: defineSerde<CommandResult<"get_latest_paper_analysis_workflow">>({kind: 'option', item: {kind: 'ref', resolve: () => codec181.shape}})},
  "list_paper_ai_reading_sessions": {kind: 'json', codec: defineSerde<CommandResult<"list_paper_ai_reading_sessions">>({kind: 'json'})},
  "get_paper_ai_reading_session": {kind: 'json', codec: defineSerde<CommandResult<"get_paper_ai_reading_session">>({kind: 'json'})},
  "get_paper_ai_reading_turn_debug_data": {kind: 'json', codec: defineSerde<CommandResult<"get_paper_ai_reading_turn_debug_data">>({kind: 'json'})},
  "delete_paper_ai_reading_session": {kind: 'json', codec: defineSerde<CommandResult<"delete_paper_ai_reading_session">>({kind: 'json'})},
  "get_ai_run": {kind: 'json', codec: defineSerde<CommandResult<"get_ai_run">>({kind: 'ref', resolve: () => codec179.shape})},
  "get_latest_paper_portrait_run": {kind: 'json', codec: defineSerde<CommandResult<"get_latest_paper_portrait_run">>({kind: 'option', item: {kind: 'ref', resolve: () => codec179.shape}})},
  "list_ai_runs": {kind: 'json', codec: defineSerde<CommandResult<"list_ai_runs">>({kind: 'array', item: {kind: 'ref', resolve: () => codec179.shape}})},
  "cancel_ai_run": {kind: 'json', codec: defineSerde<CommandResult<"cancel_ai_run">>({kind: 'bool'})},
  "list_ai_candidates": {kind: 'json', codec: defineSerde<CommandResult<"list_ai_candidates">>({kind: 'array', item: {kind: 'ref', resolve: () => codec182.shape}})},
  "revise_ai_candidate": {kind: 'json', codec: defineSerde<CommandResult<"revise_ai_candidate">>({kind: 'ref', resolve: () => codec182.shape})},
  "confirm_ai_overview_fields": {kind: 'json', codec: defineSerde<CommandResult<"confirm_ai_overview_fields">>({kind: 'ref', resolve: () => codec183.shape})},
  "undo_ai_overview_confirmation": {kind: 'json', codec: defineSerde<CommandResult<"undo_ai_overview_confirmation">>({kind: 'ref', resolve: () => codec183.shape})},
  "confirm_ai_paper_review": {kind: 'json', codec: defineSerde<CommandResult<"confirm_ai_paper_review">>({kind: 'ref', resolve: () => codec184.shape})},
  "undo_ai_paper_review_confirmation": {kind: 'json', codec: defineSerde<CommandResult<"undo_ai_paper_review_confirmation">>({kind: 'ref', resolve: () => codec184.shape})},
  "decide_ai_candidate": {kind: 'json', codec: defineSerde<CommandResult<"decide_ai_candidate">>({kind: 'ref', resolve: () => codec182.shape})},
  "decide_ai_suggestion_item": {kind: 'json', codec: defineSerde<CommandResult<"decide_ai_suggestion_item">>({kind: 'ref', resolve: () => codec182.shape})},
  "decide_ai_paper_concept_item": {kind: 'json', codec: defineSerde<CommandResult<"decide_ai_paper_concept_item">>({kind: 'ref', resolve: () => codec182.shape})},
  "record_ai_citation_assessment": {kind: 'json', codec: defineSerde<CommandResult<"record_ai_citation_assessment">>({kind: 'ref', resolve: () => codec182.shape})},
  "record_ai_evidence_inspection": {kind: 'json', codec: defineSerde<CommandResult<"record_ai_evidence_inspection">>({kind: 'bool'})},
  "record_ai_attention_feedback": {kind: 'json', codec: defineSerde<CommandResult<"record_ai_attention_feedback">>({kind: 'ref', resolve: () => codec185.shape})},
  "create_ai_candidate_summary_version": {kind: 'json', codec: defineSerde<CommandResult<"create_ai_candidate_summary_version">>({kind: 'ref', resolve: () => codec182.shape})},
  "select_ai_candidate_summary_version": {kind: 'json', codec: defineSerde<CommandResult<"select_ai_candidate_summary_version">>({kind: 'ref', resolve: () => codec182.shape})},
  "discard_other_ai_candidate_summary_versions": {kind: 'json', codec: defineSerde<CommandResult<"discard_other_ai_candidate_summary_versions">>({kind: 'ref', resolve: () => codec182.shape})},
  "create_project": {kind: 'json', codec: defineSerde<CommandResult<"create_project">>({kind: 'ref', resolve: () => codec155.shape})},
  "list_note_pages": {kind: 'json', codec: defineSerde<CommandResult<"list_note_pages">>({kind: 'array', item: {kind: 'ref', resolve: () => codec186.shape}})},
  "list_note_favorites": {kind: 'json', codec: defineSerde<CommandResult<"list_note_favorites">>({kind: 'array', item: {kind: 'string'}})},
  "reorder_note_favorites": {kind: 'json', codec: defineSerde<CommandResult<"reorder_note_favorites">>(unitResultShape)},
  "commit_note_navigation": {kind: 'json', codec: defineSerde<CommandResult<"commit_note_navigation">>({kind: 'array', item: {kind: 'ref', resolve: () => codec187.shape}})},
  "create_note_page": {kind: 'json', codec: defineSerde<CommandResult<"create_note_page">>({kind: 'ref', resolve: () => codec187.shape})},
  "create_literature_note": {kind: 'json', codec: defineSerde<CommandResult<"create_literature_note">>({kind: 'ref', resolve: () => codec187.shape})},
  "list_literature_notes": {kind: 'json', codec: defineSerde<CommandResult<"list_literature_notes">>({kind: 'array', item: {kind: 'ref', resolve: () => codec188.shape}})},
  "update_note_page": {kind: 'json', codec: defineSerde<CommandResult<"update_note_page">>({kind: 'ref', resolve: () => codec186.shape})},
  "move_note_page": {kind: 'json', codec: defineSerde<CommandResult<"move_note_page">>({kind: 'ref', resolve: () => codec186.shape})},
  "duplicate_note_page": {kind: 'json', codec: defineSerde<CommandResult<"duplicate_note_page">>({kind: 'ref', resolve: () => codec187.shape})},
  "set_note_page_status": {kind: 'json', codec: defineSerde<CommandResult<"set_note_page_status">>({kind: 'ref', resolve: () => codec186.shape})},
  "apply_note_metadata_batch": {kind: 'json', codec: defineSerde<CommandResult<"apply_note_metadata_batch">>({kind: 'ref', resolve: () => codec189.shape})},
  "replay_note_metadata_batch": {kind: 'json', codec: defineSerde<CommandResult<"replay_note_metadata_batch">>({kind: 'ref', resolve: () => codec189.shape})},
  "list_note_page_metadata": {kind: 'json', codec: defineSerde<CommandResult<"list_note_page_metadata">>({kind: 'array', item: {kind: 'ref', resolve: () => codec186.shape}})},
  "permanently_delete_note_page": {kind: 'json', codec: defineSerde<CommandResult<"permanently_delete_note_page">>({kind: 'ref', resolve: () => codec190.shape})},
  "load_note_document": {kind: 'json', codec: defineSerde<CommandResult<"load_note_document">>({kind: 'ref', resolve: () => codec187.shape})},
  "load_note_index_documents": {kind: 'json', codec: defineSerde<CommandResult<"load_note_index_documents">>({kind: 'array', item: {kind: 'ref', resolve: () => codec191.shape}})},
  "query_note_page_catalog": {kind: 'json', codec: defineSerde<CommandResult<"query_note_page_catalog">>({kind: 'ref', resolve: () => codec192.shape})},
  "agent_preview_note_context": {kind: 'json', codec: defineSerde<CommandResult<"agent_preview_note_context">>({kind: 'ref', resolve: () => codec193.shape})},
  "agent_preview_paper_context": {kind: 'json', codec: defineSerde<CommandResult<"agent_preview_paper_context">>({kind: 'ref', resolve: () => codec194.shape})},
  "agent_prepare_paper_context": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_paper_context">>({kind: 'ref', resolve: () => codec195.shape})},
  "agent_prepare_paper_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_paper_submission">>({kind: 'ref', resolve: () => codec196.shape})},
  "agent_prepare_paper_submission_proven": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_paper_submission_proven">>({kind: 'ref', resolve: () => codec197.shape})},
  "agent_read_paper_submission_prepare_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_paper_submission_prepare_status">>({kind: 'ref', resolve: () => codec197.shape})},
  "agent_read_paper_start_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_paper_start_status">>({kind: 'ref', resolve: () => codec198.shape})},
  "agent_restore_paper_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_paper_submission">>({kind: 'ref', resolve: () => codec196.shape})},
  "agent_list_unstarted_paper_submissions": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_unstarted_paper_submissions">>({kind: 'ref', resolve: () => codec199.shape})},
  "agent_read_paper_turn_sources": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_paper_turn_sources">>({kind: 'ref', resolve: () => codec200.shape})},
  "agent_start_paper_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_paper_submission">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_spawn_paper_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_spawn_paper_child">>({kind: 'ref', resolve: () => codec132.shape})},
  "agent_prepare_note_queue_preview": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_note_queue_preview">>({kind: 'ref', resolve: () => codec201.shape})},
  "agent_read_pending_note_queue_preview": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_pending_note_queue_preview">>({kind: 'option', item: {kind: 'ref', resolve: () => codec201.shape}})},
  "agent_cancel_note_queue_preview": {kind: 'json', codec: defineSerde<CommandResult<"agent_cancel_note_queue_preview">>({kind: 'ref', resolve: () => codec202.shape})},
  "agent_start_note_queued_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_note_queued_submission">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_list_unstarted_note_queue_admissions": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_unstarted_note_queue_admissions">>({kind: 'ref', resolve: () => codec203.shape})},
  "agent_steer_note_turn": {kind: 'json', codec: defineSerde<CommandResult<"agent_steer_note_turn">>({kind: 'ref', resolve: () => codec81.shape})},
  "agent_read_note_steering_recovery": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_note_steering_recovery">>({kind: 'ref', resolve: () => codec204.shape})},
  "agent_read_note_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_note_input_queue">>({kind: 'ref', resolve: () => codec202.shape})},
  "agent_read_note_input_queue_edit_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_note_input_queue_edit_status">>({kind: 'ref', resolve: () => codec80.shape})},
  "agent_edit_note_input_queue": {kind: 'json', codec: defineSerde<CommandResult<"agent_edit_note_input_queue">>({kind: 'ref', resolve: () => codec202.shape})},
  "agent_prepare_note_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_note_submission">>({kind: 'ref', resolve: () => codec205.shape})},
  "agent_restore_note_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_note_submission">>({kind: 'ref', resolve: () => codec205.shape})},
  "agent_list_unstarted_note_submissions": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_unstarted_note_submissions">>({kind: 'ref', resolve: () => codec206.shape})},
  "agent_review_note_rewrite": {kind: 'json', codec: defineSerde<CommandResult<"agent_review_note_rewrite">>({kind: 'ref', resolve: () => codec207.shape})},
  "agent_reject_note_rewrite": {kind: 'json', codec: defineSerde<CommandResult<"agent_reject_note_rewrite">>({kind: 'ref', resolve: () => codec208.shape})},
  "agent_note_rejection_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_note_rejection_status">>({kind: 'option', item: {kind: 'ref', resolve: () => codec208.shape}})},
  "agent_accept_note_rewrite": {kind: 'json', codec: defineSerde<CommandResult<"agent_accept_note_rewrite">>({kind: 'ref', resolve: () => codec209.shape})},
  "agent_note_application_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_note_application_status">>({kind: 'option', item: {kind: 'ref', resolve: () => codec209.shape}})},
  "agent_undo_note_rewrite": {kind: 'json', codec: defineSerde<CommandResult<"agent_undo_note_rewrite">>({kind: 'ref', resolve: () => codec210.shape})},
  "agent_note_undo_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_note_undo_status">>({kind: 'option', item: {kind: 'ref', resolve: () => codec210.shape}})},
  "agent_preview_reading_note_context": {kind: 'json', codec: defineSerde<CommandResult<"agent_preview_reading_note_context">>({kind: 'ref', resolve: () => codec193.shape})},
  "agent_prepare_reading_note_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_reading_note_submission">>({kind: 'ref', resolve: () => codec211.shape})},
  "agent_restore_reading_note_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_reading_note_submission">>({kind: 'ref', resolve: () => codec211.shape})},
  "agent_start_reading_note_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_reading_note_submission">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_list_unstarted_reading_note_submissions": {kind: 'json', codec: defineSerde<CommandResult<"agent_list_unstarted_reading_note_submissions">>({kind: 'ref', resolve: () => codec212.shape})},
  "agent_start_note_submission": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_note_submission">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_start_compaction": {kind: 'json', codec: defineSerde<CommandResult<"agent_start_compaction">>({kind: 'ref', resolve: () => codec77.shape})},
  "agent_prepare_writing_compaction": {kind: 'json', codec: defineSerde<CommandResult<"agent_prepare_writing_compaction">>({kind: 'ref', resolve: () => codec213.shape})},
  "agent_read_writing_compaction_prepare_status": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_writing_compaction_prepare_status">>({kind: 'ref', resolve: () => codec214.shape})},
  "agent_restore_writing_compaction": {kind: 'json', codec: defineSerde<CommandResult<"agent_restore_writing_compaction">>({kind: 'ref', resolve: () => codec213.shape})},
  "agent_read_context_usage": {kind: 'json', codec: defineSerde<CommandResult<"agent_read_context_usage">>({kind: 'ref', resolve: () => codec215.shape})},
  "agent_spawn_note_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_spawn_note_child">>({kind: 'ref', resolve: () => codec133.shape})},
  "agent_spawn_reading_note_child": {kind: 'json', codec: defineSerde<CommandResult<"agent_spawn_reading_note_child">>({kind: 'ref', resolve: () => codec133.shape})},
  "save_note_document": {kind: 'json', codec: defineSerde<CommandResult<"save_note_document">>({kind: 'ref', resolve: () => codec187.shape})},
  "resolve_note_conflict": {kind: 'json', codec: defineSerde<CommandResult<"resolve_note_conflict">>({kind: 'ref', resolve: () => codec216.shape})},
  "load_note_revision": {kind: 'json', codec: defineSerde<CommandResult<"load_note_revision">>({kind: 'ref', resolve: () => codec217.shape})},
  "list_note_revisions": {kind: 'json', codec: defineSerde<CommandResult<"list_note_revisions">>({kind: 'array', item: {kind: 'ref', resolve: () => codec218.shape}})},
  "set_note_revision_pinned": {kind: 'json', codec: defineSerde<CommandResult<"set_note_revision_pinned">>({kind: 'ref', resolve: () => codec218.shape})},
  "restore_note_revision": {kind: 'json', codec: defineSerde<CommandResult<"restore_note_revision">>({kind: 'ref', resolve: () => codec187.shape})},
  "list_reading_notes": {kind: 'json', codec: defineSerde<CommandResult<"list_reading_notes">>({kind: 'array', item: {kind: 'ref', resolve: () => codec219.shape}})},
  "get_reading_note": {kind: 'json', codec: defineSerde<CommandResult<"get_reading_note">>({kind: 'ref', resolve: () => codec219.shape})},
  "create_reading_note": {kind: 'json', codec: defineSerde<CommandResult<"create_reading_note">>({kind: 'ref', resolve: () => codec219.shape})},
  "update_reading_note": {kind: 'json', codec: defineSerde<CommandResult<"update_reading_note">>({kind: 'ref', resolve: () => codec219.shape})},
  "set_reading_note_status": {kind: 'json', codec: defineSerde<CommandResult<"set_reading_note_status">>({kind: 'ref', resolve: () => codec219.shape})},
  "permanently_delete_reading_note": {kind: 'json', codec: defineSerde<CommandResult<"permanently_delete_reading_note">>({kind: 'ref', resolve: () => codec190.shape})},
  "upsert_note_link": {kind: 'json', codec: defineSerde<CommandResult<"upsert_note_link">>({kind: 'ref', resolve: () => codec220.shape})},
  "remove_note_link": {kind: 'json', codec: defineSerde<CommandResult<"remove_note_link">>(unitResultShape)},
  "list_note_links": {kind: 'json', codec: defineSerde<CommandResult<"list_note_links">>({kind: 'array', item: {kind: 'ref', resolve: () => codec220.shape}})},
  "list_note_source_labels": {kind: 'json', codec: defineSerde<CommandResult<"list_note_source_labels">>({kind: 'array', item: {kind: 'ref', resolve: () => codec221.shape}})},
  "list_note_backlinks": {kind: 'json', codec: defineSerde<CommandResult<"list_note_backlinks">>({kind: 'array', item: {kind: 'ref', resolve: () => codec220.shape}})},
  "search_notes": {kind: 'json', codec: defineSerde<CommandResult<"search_notes">>({kind: 'ref', resolve: () => codec222.shape})},
  "rebuild_note_index": {kind: 'json', codec: defineSerde<CommandResult<"rebuild_note_index">>(unitResultShape)},
  "cancel_note_index_rebuild": {kind: 'json', codec: defineSerde<CommandResult<"cancel_note_index_rebuild">>({kind: 'bool'})},
  "get_note_index_state": {kind: 'json', codec: defineSerde<CommandResult<"get_note_index_state">>({kind: 'string'})},
  "import_note_asset": {kind: 'json', codec: defineSerde<CommandResult<"import_note_asset">>({kind: 'ref', resolve: () => codec223.shape})},
  "cancel_note_asset_import": {kind: 'json', codec: defineSerde<CommandResult<"cancel_note_asset_import">>({kind: 'bool'})},
  "read_note_asset": {kind: 'json', codec: defineSerde<CommandResult<"read_note_asset">>({kind: 'ref', resolve: () => CommandByteVectorSerde.shape})},
  "export_notes": {kind: 'json', codec: defineSerde<CommandResult<"export_notes">>({kind: 'ref', resolve: () => codec224.shape})},
  "cancel_note_export": {kind: 'json', codec: defineSerde<CommandResult<"cancel_note_export">>({kind: 'bool'})},
  "list_note_tags": {kind: 'json', codec: defineSerde<CommandResult<"list_note_tags">>({kind: 'array', item: {kind: 'ref', resolve: () => codec225.shape}})},
  "ensure_note_tag": {kind: 'json', codec: defineSerde<CommandResult<"ensure_note_tag">>({kind: 'ref', resolve: () => codec225.shape})},
  "preview_concept_merge": {kind: 'json', codec: defineSerde<CommandResult<"preview_concept_merge">>({kind: 'ref', resolve: () => codec226.shape})},
  "merge_concepts": {kind: 'json', codec: defineSerde<CommandResult<"merge_concepts">>({kind: 'ref', resolve: () => codec227.shape})},
  "split_concepts": {kind: 'json', codec: defineSerde<CommandResult<"split_concepts">>({kind: 'ref', resolve: () => codec227.shape})},
  "list_concept_identity_events": {kind: 'json', codec: defineSerde<CommandResult<"list_concept_identity_events">>({kind: 'array', item: {kind: 'ref', resolve: () => codec227.shape}})},
  "apply_runtime_concept_identity": {kind: 'json', codec: defineSerde<CommandResult<"apply_runtime_concept_identity">>({kind: 'ref', resolve: () => codec228.shape})},
  "capture_concept_usage": {kind: 'json', codec: defineSerde<CommandResult<"capture_concept_usage">>({kind: 'ref', resolve: () => codec39.shape})},
  "save_runtime_definition_claim": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_definition_claim">>({kind: 'ref', resolve: () => codec229.shape})},
  "list_runtime_definition_claims": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_definition_claims">>({kind: 'array', item: {kind: 'ref', resolve: () => codec229.shape}})},
  "list_runtime_research_object_revisions": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_research_object_revisions">>({kind: 'array', item: {kind: 'ref', resolve: () => codec230.shape}})},
  "save_definition_claim": {kind: 'json', codec: defineSerde<CommandResult<"save_definition_claim">>({kind: 'ref', resolve: () => codec229.shape})},
  "list_definition_claims": {kind: 'json', codec: defineSerde<CommandResult<"list_definition_claims">>({kind: 'array', item: {kind: 'ref', resolve: () => codec229.shape}})},
  "search_relation_nodes": {kind: 'json', codec: defineSerde<CommandResult<"search_relation_nodes">>({kind: 'array', item: {kind: 'ref', resolve: () => codec231.shape}})},
  "search_runtime_relation_nodes": {kind: 'json', codec: defineSerde<CommandResult<"search_runtime_relation_nodes">>({kind: 'array', item: {kind: 'ref', resolve: () => codec231.shape}})},
  "save_relation_assertion": {kind: 'json', codec: defineSerde<CommandResult<"save_relation_assertion">>({kind: 'ref', resolve: () => codec232.shape})},
  "save_runtime_relation_assertion": {kind: 'json', codec: defineSerde<CommandResult<"save_runtime_relation_assertion">>({kind: 'ref', resolve: () => codec232.shape})},
  "list_relation_assertions": {kind: 'json', codec: defineSerde<CommandResult<"list_relation_assertions">>({kind: 'array', item: {kind: 'ref', resolve: () => codec232.shape}})},
  "list_runtime_relation_assertions": {kind: 'json', codec: defineSerde<CommandResult<"list_runtime_relation_assertions">>({kind: 'array', item: {kind: 'ref', resolve: () => codec232.shape}})},
  "list_research_object_revisions": {kind: 'json', codec: defineSerde<CommandResult<"list_research_object_revisions">>({kind: 'array', item: {kind: 'ref', resolve: () => codec230.shape}})},
  "get_semantic_index_status": {kind: 'json', codec: defineSerde<CommandResult<"get_semantic_index_status">>({kind: 'ref', resolve: () => codec233.shape})},
  "get_semantic_embedding_job": {kind: 'json', codec: defineSerde<CommandResult<"get_semantic_embedding_job">>({kind: 'ref', resolve: () => codec234.shape})},
  "retry_semantic_representation": {kind: 'json', codec: defineSerde<CommandResult<"retry_semantic_representation">>({kind: 'ref', resolve: () => codec234.shape})},
  "cancel_semantic_index_job": {kind: 'json', codec: defineSerde<CommandResult<"cancel_semantic_index_job">>({kind: 'bool'})},
  "run_semantic_index_reconciliation": {kind: 'json', codec: defineSerde<CommandResult<"run_semantic_index_reconciliation">>({kind: 'ref', resolve: () => codec235.shape})},
  "rebuild_semantic_index": {kind: 'json', codec: defineSerde<CommandResult<"rebuild_semantic_index">>({kind: 'ref', resolve: () => codec236.shape})},
  "preview_concept_retrieval": {kind: 'json', codec: defineSerde<CommandResult<"preview_concept_retrieval">>({kind: 'ref', resolve: () => codec237.shape})},
  "cancel_concept_retrieval_preview": {kind: 'json', codec: defineSerde<CommandResult<"cancel_concept_retrieval_preview">>({kind: 'bool'})},
  "get_concept_retrieval_trace": {kind: 'json', codec: defineSerde<CommandResult<"get_concept_retrieval_trace">>({kind: 'ref', resolve: () => codec237.shape})},
  "analyze_concept_evolution": {kind: 'json', codec: defineSerde<CommandResult<"analyze_concept_evolution">>({kind: 'ref', resolve: () => codec238.shape})},
  "analyze_runtime_concept_evolution": {kind: 'json', codec: defineSerde<CommandResult<"analyze_runtime_concept_evolution">>({kind: 'ref', resolve: () => codec238.shape})},
  "analyze_shared_foundations": {kind: 'json', codec: defineSerde<CommandResult<"analyze_shared_foundations">>({kind: 'ref', resolve: () => codec238.shape})},
  "analyze_runtime_shared_foundations": {kind: 'json', codec: defineSerde<CommandResult<"analyze_runtime_shared_foundations">>({kind: 'ref', resolve: () => codec238.shape})},
  "get_concept_algorithm_run": {kind: 'json', codec: defineSerde<CommandResult<"get_concept_algorithm_run">>({kind: 'ref', resolve: () => codec238.shape})},
  "get_runtime_concept_algorithm_run": {kind: 'json', codec: defineSerde<CommandResult<"get_runtime_concept_algorithm_run">>({kind: 'ref', resolve: () => codec238.shape})},
  "confirm_app_quit": {kind: 'json', codec: defineSerde<CommandResult<"confirm_app_quit">>(unitResultShape)},
} as const;
