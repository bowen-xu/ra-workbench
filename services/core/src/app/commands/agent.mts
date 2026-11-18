// Original lib.rs generate_handler table: actual controller references, original wire names/order and cfg metadata.
import * as commandSource0 from "../../agent/context-session/configuration.mts";
import * as commandSource1 from "../../agent/text-tools/decisions.mts";
import * as commandSource2 from "../../agent/text-tools/note-review/index.mts";
import * as commandSource3 from "../../agent/text-tools/editor-barrier.mts";
import * as commandSource4 from "../../agent/catalog-commands.mts";
import * as commandSource5 from "../../agent/export-commands.mts";
import * as commandSource6 from "../../agent/message-data-commands.mts";
import * as commandSource7 from "../../agent/evidence-images.mts";
import * as commandSource8 from "../../agent/export-download.mts";
import * as commandSource9 from "../../agent/session-commands.mts";
import * as commandSource10 from "../../agent/context-session.mts";
import * as commandSource11 from "../../agent/context-session/workspace.mts";
import * as commandSource12 from "../../agent/context-session/prepare-status.mts";
import * as commandSource13 from "../../agent/context-session/start.mts";
import * as commandSource14 from "../../agent/context-session/queue.mts";
import * as commandSource15 from "../../agent/context-session/steering.mts";
import * as commandSource16 from "../../agent/history-wait-commands.mts";
import * as commandSource17 from "../../agent/skill-catalog-commands.mts";
import * as commandSource18 from "../../agent/skill-document-commands.mts";
import * as commandSource19 from "../../agent/resource-catalog.mts";
import * as commandSource20 from "../../agent/resource-management.mts";
import * as commandSource21 from "../../agent/host-execution.mts";
import * as commandSource22 from "../../agent/subtask-commands.mts";
import * as commandSource23 from "../../agent/writing-child-commands.mts";
import * as commandSource24 from "../../agent/turn-commands.mts";
import * as commandSource25 from "../../agent/mcp-commands.mts";
import * as commandSource26 from "../../agent/compile-result-commands.mts";
import * as commandSource27 from "../../agent/git-commands.mts";
import * as commandSource28 from "../../agent/git-workspace-commands.mts";
import * as commandSource29 from "../../agent/git-version-commands.mts";
import * as commandSource30 from "../../agent/instruction-trust-commands.mts";
import * as commandSource31 from "../../agent/compaction-hook-commands.mts";
import * as commandSource32 from "../../agent/writing-commands.mts";
import * as commandSource33 from "../../agent/writing-delivery-commands.mts";
import * as commandSource34 from "../../agent/writing-delivery-tool.mts";
import * as commandSource35 from "../../agent/writing-workspace-commands.mts";
import * as commandSource36 from "../../agent/writing-proposal-commands.mts";
import * as commandSource37 from "../../agent/writing-application-commands.mts";
import * as commandSource38 from "../../agent/writing-application-commands/restoration.mts";
import * as commandSource39 from "../../agent/writing-application-commands/undo-restoration.mts";
import * as commandSource40 from "../../agent/writing-application-commands/undo.mts";
import * as commandSource41 from "../../agent/writing-application-commands/undo/discovery.mts";
import * as commandSource42 from "../../agent/writing-application-commands/discovery.mts";
import * as commandSource43 from "../../agent/writing-review-commands.mts";
import * as commandSource44 from "../../agent/writing-discard-commands.mts";
import * as commandSource45 from "../../agent/writing-discard-commands/actions.mts";
import * as commandSource46 from "../../agent/writing-start.mts";
import * as commandSource47 from "../../agent/compaction-commands.mts";
import * as commandSource48 from "../../agent/reading-child-commands.mts";
import * as commandSource49 from "../../agent/note-child-commands.mts";
import * as commandSource50 from "../../agent/writing-steer.mts";
import * as commandSource51 from "../../agent/writing-steering-recovery.mts";
import * as commandSource52 from "../../agent/writing-queue.mts";
import * as commandSource53 from "../../agent/writing-queue-admissions.mts";
import * as commandSource54 from "../../agent/writing-queue-preview.mts";
import * as commandSource55 from "../../agent/writing-queued-compaction.mts";
import * as commandSource56 from "../../agent/child-creation/status.mts";
import * as commandSource57 from "../../agent/paper-migration.mts";
import * as commandSource58 from "../../agent/paper-queue.mts";
import * as commandSource59 from "../../agent/paper-steer.mts";
import * as commandSource60 from "../../agent/search-commands.mts";
import * as commandSource61 from "../../agent/fork-commands.mts";
import * as commandSource62 from "../../agent/rollback-commands.mts";
import * as commandSource63 from "../../agent/fork-origin-commands.mts";
import * as commandSource64 from "../../agent/deletion-commands.mts";
import * as commandSource65 from "../../agent/reading-submission.mts";
import * as commandSource66 from "../../agent/reading-submission/prepare-status.mts";
import * as commandSource67 from "../../agent/reading-start/status.mts";
import * as commandSource68 from "../../agent/paper-recovery.mts";
import * as commandSource69 from "../../agent/reading-sources.mts";
import * as commandSource70 from "../../agent/reading-start.mts";
import * as commandSource71 from "../../agent/note-queue-preview.mts";
import * as commandSource72 from "../../agent/note-queue-start.mts";
import * as commandSource73 from "../../agent/note-queue-recovery.mts";
import * as commandSource74 from "../../agent/note-steering.mts";
import * as commandSource75 from "../../agent/note-queue.mts";
import * as commandSource76 from "../../agent/note-commands.mts";
import * as commandSource77 from "../../agent/note-review.mts";
import * as commandSource78 from "../../agent/note-rejection.mts";
import * as commandSource79 from "../../agent/note-application.mts";
import * as commandSource80 from "../../agent/note-undo.mts";
import * as commandSource81 from "../../agent/reading-note-submission.mts";
import * as commandSource82 from "../../agent/reading-note-start.mts";
import * as commandSource83 from "../../agent/reading-note-recovery.mts";
import * as commandSource84 from "../../agent/note-start.mts";
import * as commandSource85 from "../../agent/compaction-commands/preparation.mts";
import * as commandSource86 from "../../agent/context-usage-commands.mts";
export const agentCommands = [
  {order: 131, name: "agent_read_context_configuration", guard: null, handler: commandSource0.agentReadContextConfiguration},
  {order: 132, name: "agent_save_context_configuration", guard: null, handler: commandSource0.agentSaveContextConfiguration},
  {order: 133, name: "agent_save_context_configuration_proven", guard: null, handler: commandSource0.agentSaveContextConfigurationProven},
  {order: 134, name: "agent_read_context_configuration_save_status", guard: null, handler: commandSource0.agentReadContextConfigurationSaveStatus},
  {order: 135, name: "agent_seed_context_configuration_proven", guard: null, handler: commandSource0.agentSeedContextConfigurationProven},
  {order: 136, name: "agent_read_context_configuration_seed_status", guard: null, handler: commandSource0.agentReadContextConfigurationSeedStatus},
  {order: 137, name: "agent_read_context_configuration_environment", guard: null, handler: commandSource0.agentReadContextConfigurationEnvironment},
  {order: 139, name: "agent_read_text_patch_proposal", guard: null, handler: commandSource1.agentReadTextPatchProposal},
  {order: 140, name: "agent_note_text_patch_conversations", guard: null, handler: commandSource1.agentNoteTextPatchConversations},
  {order: 141, name: "agent_decide_text_patch", guard: null, handler: commandSource1.agentDecideTextPatch},
  {order: 142, name: "agent_resolve_note_text_patch", guard: null, handler: commandSource2.agentResolveNoteTextPatch},
  {order: 143, name: "agent_register_note_text_editor", guard: null, handler: commandSource3.agentRegisterNoteTextEditor},
  {order: 144, name: "agent_ack_note_text_editor", guard: null, handler: commandSource3.agentAckNoteTextEditor},
  {order: 152, name: "agent_list_conversations", guard: null, handler: commandSource4.agentListConversations},
  {order: 153, name: "agent_read_conversation_activity", guard: null, handler: commandSource4.agentReadConversationActivity},
  {order: 154, name: "agent_set_conversation_archived", guard: null, handler: commandSource4.agentSetConversationArchived},
  {order: 155, name: "agent_read_conversation_archive_status", guard: null, handler: commandSource4.agentReadConversationArchiveStatus},
  {order: 156, name: "agent_read_conversation_metadata", guard: null, handler: commandSource4.agentReadConversationMetadata},
  {order: 157, name: "agent_export_conversation_snapshot", guard: null, handler: commandSource5.agentExportConversationSnapshot},
  {order: 158, name: "agent_read_message_data", guard: null, handler: commandSource6.agentReadMessageData},
  {order: 159, name: "agent_pin_evidence_image", guard: null, handler: commandSource7.agentPinEvidenceImage},
  {order: 160, name: "agent_read_evidence_image", guard: null, handler: commandSource7.agentReadEvidenceImage},
  {order: 161, name: "agent_release_evidence_image", guard: null, handler: commandSource7.agentReleaseEvidenceImage},
  {order: 162, name: "agent_reconcile_evidence_drafts", guard: null, handler: commandSource7.agentReconcileEvidenceDrafts},
  {order: 163, name: "agent_download_conversation", guard: null, handler: commandSource8.agentDownloadConversation},
  {order: 164, name: "agent_create_conversation", guard: null, handler: commandSource9.agentCreateConversation},
  {order: 165, name: "agent_search_context_resources", guard: null, handler: commandSource10.agentSearchContextResources},
  {order: 166, name: "agent_search_context_catalog", guard: null, handler: commandSource10.agentSearchContextCatalog},
  {order: 167, name: "agent_recommend_context", guard: null, handler: commandSource10.agentRecommendContext},
  {order: 168, name: "agent_list_context_conversations", guard: null, handler: commandSource10.agentListContextConversations},
  {order: 169, name: "agent_list_context_directories", guard: null, handler: commandSource11.agentListContextDirectories},
  {order: 170, name: "agent_read_context_directory", guard: null, handler: commandSource11.agentReadContextDirectory},
  {order: 171, name: "agent_set_context_directory", guard: null, handler: commandSource11.agentSetContextDirectory},
  {order: 172, name: "agent_prepare_context_submission", guard: null, handler: commandSource10.agentPrepareContextSubmission},
  {order: 173, name: "agent_prepare_context_submission_proven", guard: null, handler: commandSource12.agentPrepareContextSubmissionProven},
  {order: 174, name: "agent_read_context_submission_prepare_status", guard: null, handler: commandSource12.agentReadContextSubmissionPrepareStatus},
  {order: 175, name: "agent_start_context_submission_guarded", guard: null, handler: commandSource13.agentStartContextSubmissionGuarded},
  {order: 176, name: "agent_read_context_start_status", guard: null, handler: commandSource13.agentReadContextStartStatus},
  {order: 177, name: "agent_read_context_input_queue", guard: null, handler: commandSource14.agentReadContextInputQueue},
  {order: 178, name: "agent_read_context_input_queue_edit_status", guard: null, handler: commandSource14.agentReadContextInputQueueEditStatus},
  {order: 179, name: "agent_edit_context_input_queue", guard: null, handler: commandSource14.agentEditContextInputQueue},
  {order: 180, name: "agent_read_pending_context_queue_preview", guard: null, handler: commandSource14.agentReadPendingContextQueuePreview},
  {order: 181, name: "agent_restore_context_submission", guard: null, handler: commandSource10.agentRestoreContextSubmission},
  {order: 182, name: "agent_start_context_submission", guard: null, handler: commandSource13.agentStartContextSubmission},
  {order: 183, name: "agent_steer_context_turn", guard: null, handler: commandSource15.agentSteerContextTurn},
  {order: 184, name: "agent_prepare_steering_handoff", guard: null, handler: commandSource15.agentPrepareSteeringHandoff},
  {order: 185, name: "agent_finish_steering_handoff", guard: null, handler: commandSource15.agentFinishSteeringHandoff},
  {order: 186, name: "agent_release_steering_handoff", guard: null, handler: commandSource15.agentReleaseSteeringHandoff},
  {order: 187, name: "agent_cancel_unregistered_steering_handoff", guard: null, handler: commandSource15.agentCancelUnregisteredSteeringHandoff},
  {order: 188, name: "agent_read_steering_handoffs", guard: null, handler: commandSource15.agentReadSteeringHandoffs},
  {order: 189, name: "agent_read_steering_handoff_resolution", guard: null, handler: commandSource15.agentReadSteeringHandoffResolution},
  {order: 190, name: "agent_open_conversation", guard: null, handler: commandSource9.agentOpenConversation},
  {order: 191, name: "agent_read_history", guard: null, handler: commandSource9.agentReadHistory},
  {order: 192, name: "agent_wait_for_history", guard: null, handler: commandSource9.agentWaitForHistory},
  {order: 193, name: "agent_create_history_wait", guard: null, handler: commandSource16.agentCreateHistoryWait},
  {order: 194, name: "agent_wait_for_history_cancellable", guard: null, handler: commandSource16.agentWaitForHistoryCancellable},
  {order: 195, name: "agent_cancel_history_wait", guard: null, handler: commandSource16.agentCancelHistoryWait},
  {order: 196, name: "agent_list_application_skills", guard: null, handler: commandSource17.agentListApplicationSkills},
  {order: 197, name: "agent_read_skill_document", guard: null, handler: commandSource18.agentReadSkillDocument},
  {order: 211, name: "agent_list_host_resources", guard: null, handler: commandSource19.agentListHostResources},
  {order: 212, name: "agent_scan_skill_import", guard: null, handler: commandSource20.agentScanSkillImport},
  {order: 213, name: "agent_install_skill_import", guard: null, handler: commandSource20.agentInstallSkillImport},
  {order: 214, name: "agent_remove_skill", guard: null, handler: commandSource20.agentRemoveSkill},
  {order: 215, name: "agent_cancel_skill_import", guard: null, handler: commandSource20.agentCancelSkillImport},
  {order: 216, name: "agent_read_mcp_configuration", guard: null, handler: commandSource20.agentReadMcpConfiguration},
  {order: 217, name: "agent_save_mcp_configuration", guard: null, handler: commandSource20.agentSaveMcpConfiguration},
  {order: 218, name: "agent_set_mcp_credential", guard: null, handler: commandSource20.agentSetMcpCredential},
  {order: 219, name: "agent_list_execution_hosts", guard: null, handler: commandSource21.agentListExecutionHosts},
  {order: 220, name: "agent_set_host_shell_authorization", guard: null, handler: commandSource21.agentSetHostShellAuthorization},
  {order: 221, name: "agent_set_application_skill_enabled", guard: null, handler: commandSource17.agentSetApplicationSkillEnabled},
  {order: 222, name: "agent_list_child_tasks", guard: null, handler: commandSource22.agentListChildTasks},
  {order: 223, name: "agent_reconcile_child_task", guard: null, handler: commandSource22.agentReconcileChildTask},
  {order: 224, name: "agent_spawn_writing_child", guard: null, handler: commandSource23.agentSpawnWritingChild},
  {order: 225, name: "agent_interrupt_turn", guard: null, handler: commandSource24.agentInterruptTurn},
  {order: 226, name: "agent_observe_task", guard: null, handler: commandSource24.agentObserveTask},
  {order: 227, name: "agent_install_mcp_runtime", guard: "unix", handler: commandSource25.agentInstallMcpRuntime},
  {order: 228, name: "agent_list_mcp_servers", guard: null, handler: commandSource25.agentListMcpServers},
  {order: 229, name: "agent_revoke_mcp_server", guard: null, handler: commandSource25.agentRevokeMcpServer},
  {order: 230, name: "read_agent_compile_pdf", guard: null, handler: commandSource26.readAgentCompilePdf},
  {order: 231, name: "read_agent_compile_synctex", guard: null, handler: commandSource26.readAgentCompileSynctex},
  {order: 232, name: "forward_agent_compile_synctex", guard: null, handler: commandSource26.forwardAgentCompileSynctex},
  {order: 233, name: "inverse_agent_compile_synctex", guard: null, handler: commandSource26.inverseAgentCompileSynctex},
  {order: 234, name: "agent_create_manuscript_git_version", guard: null, handler: commandSource27.agentCreateManuscriptGitVersion},
  {order: 235, name: "agent_list_manuscript_git_versions", guard: null, handler: commandSource27.agentListManuscriptGitVersions},
  {order: 236, name: "agent_initialize_manuscript_git_repository", guard: null, handler: commandSource27.agentInitializeManuscriptGitRepository},
  {order: 237, name: "agent_list_manuscript_git_branches", guard: null, handler: commandSource27.agentListManuscriptGitBranches},
  {order: 238, name: "agent_create_manuscript_git_branch", guard: null, handler: commandSource27.agentCreateManuscriptGitBranch},
  {order: 239, name: "agent_delete_manuscript_git_branch", guard: null, handler: commandSource27.agentDeleteManuscriptGitBranch},
  {order: 240, name: "agent_diff_manuscript_git_versions", guard: null, handler: commandSource27.agentDiffManuscriptGitVersions},
  {order: 241, name: "agent_restore_manuscript_git_version", guard: null, handler: commandSource27.agentRestoreManuscriptGitVersion},
  {order: 242, name: "agent_latest_manuscript_git_restore_scope", guard: null, handler: commandSource27.agentLatestManuscriptGitRestoreScope},
  {order: 243, name: "agent_create_git_worktree", guard: null, handler: commandSource28.agentCreateGitWorktree},
  {order: 244, name: "agent_list_git_worktrees", guard: null, handler: commandSource28.agentListGitWorktrees},
  {order: 245, name: "agent_remove_git_worktree", guard: null, handler: commandSource28.agentRemoveGitWorktree},
  {order: 246, name: "agent_read_manuscript_git_version_file", guard: null, handler: commandSource29.agentReadManuscriptGitVersionFile},
  {order: 247, name: "agent_read_manuscript_instruction_trust", guard: null, handler: commandSource30.agentReadManuscriptInstructionTrust},
  {order: 248, name: "agent_update_manuscript_instruction_trust", guard: null, handler: commandSource30.agentUpdateManuscriptInstructionTrust},
  {order: 249, name: "agent_review_compaction_hooks", guard: "unix", handler: commandSource31.agentReviewCompactionHooks},
  {order: 250, name: "agent_approve_compaction_hook", guard: "unix", handler: commandSource31.agentApproveCompactionHook},
  {order: 251, name: "agent_revoke_compaction_hook", guard: "unix", handler: commandSource31.agentRevokeCompactionHook},
  {order: 252, name: "agent_prepare_writing_submission", guard: null, handler: commandSource32.agentPrepareWritingSubmission},
  {order: 253, name: "agent_read_writing_submission_prepare_status", guard: null, handler: commandSource32.agentReadWritingSubmissionPrepareStatus},
  {order: 254, name: "agent_list_writing_file_deliveries", guard: null, handler: commandSource33.agentListWritingFileDeliveries},
  {order: 255, name: "agent_acknowledge_writing_file_delivery", guard: null, handler: commandSource33.agentAcknowledgeWritingFileDelivery},
  {order: 256, name: "agent_report_writing_file_delivery", guard: null, handler: commandSource34.agentReportWritingFileDelivery},
  {order: 257, name: "agent_report_writing_successor_workspace", guard: null, handler: commandSource34.agentReportWritingSuccessorWorkspace},
  {order: 258, name: "agent_restore_writing_submission", guard: null, handler: commandSource32.agentRestoreWritingSubmission},
  {order: 259, name: "agent_prepare_writing_workspace", guard: null, handler: commandSource35.agentPrepareWritingWorkspace},
  {order: 260, name: "agent_prepare_next_writing_workspace", guard: null, handler: commandSource35.agentPrepareNextWritingWorkspace},
  {order: 261, name: "agent_recover_next_writing_workspace", guard: null, handler: commandSource35.agentRecoverNextWritingWorkspace},
  {order: 262, name: "agent_restore_writing_workspace", guard: null, handler: commandSource35.agentRestoreWritingWorkspace},
  {order: 263, name: "agent_approve_writing_workspace", guard: null, handler: commandSource35.agentApproveWritingWorkspace},
  {order: 264, name: "agent_revoke_writing_workspace", guard: null, handler: commandSource35.agentRevokeWritingWorkspace},
  {order: 265, name: "agent_publish_writing_proposal", guard: null, handler: commandSource36.agentPublishWritingProposal},
  {order: 266, name: "agent_writing_proposal_application", guard: null, handler: commandSource37.agentWritingProposalApplication},
  {order: 267, name: "agent_writing_editor_restoration", guard: null, handler: commandSource38.agentWritingEditorRestoration},
  {order: 268, name: "agent_writing_undo_editor_restoration", guard: null, handler: commandSource39.agentWritingUndoEditorRestoration},
  {order: 269, name: "agent_writing_proposal_undo", guard: null, handler: commandSource40.agentWritingProposalUndo},
  {order: 270, name: "agent_find_writing_proposal_undo", guard: null, handler: commandSource40.agentFindWritingProposalUndo},
  {order: 271, name: "agent_list_pending_writing_undos", guard: null, handler: commandSource41.agentListPendingWritingUndos},
  {order: 272, name: "agent_list_pending_writing_applications", guard: null, handler: commandSource42.agentListPendingWritingApplications},
  {order: 273, name: "agent_find_writing_proposal_application", guard: null, handler: commandSource37.agentFindWritingProposalApplication},
  {order: 274, name: "agent_latest_writing_proposal", guard: null, handler: commandSource36.agentLatestWritingProposal},
  {order: 275, name: "agent_reject_writing_proposal", guard: null, handler: commandSource36.agentRejectWritingProposal},
  {order: 276, name: "agent_review_writing_proposal", guard: null, handler: commandSource36.agentReviewWritingProposal},
  {order: 277, name: "agent_review_writing_proposal_file", guard: null, handler: commandSource36.agentReviewWritingProposalFile},
  {order: 278, name: "agent_review_writing_workspace", guard: null, handler: commandSource43.agentReviewWritingWorkspace},
  {order: 279, name: "agent_review_writing_workspace_binding", guard: null, handler: commandSource43.agentReviewWritingWorkspaceBinding},
  {order: 280, name: "agent_list_writing_workspace_reviews", guard: null, handler: commandSource43.agentListWritingWorkspaceReviews},
  {order: 281, name: "agent_find_writing_workspace_discard", guard: null, handler: commandSource44.agentFindWritingWorkspaceDiscard},
  {order: 282, name: "agent_preview_writing_workspace_discard", guard: null, handler: commandSource45.agentPreviewWritingWorkspaceDiscard},
  {order: 283, name: "agent_discard_writing_workspace", guard: null, handler: commandSource45.agentDiscardWritingWorkspace},
  {order: 284, name: "agent_review_writing_workspace_file", guard: null, handler: commandSource43.agentReviewWritingWorkspaceFile},
  {order: 285, name: "agent_start_writing_submission", guard: null, handler: commandSource46.agentStartWritingSubmission},
  {order: 286, name: "agent_read_writing_start_status", guard: null, handler: commandSource46.agentReadWritingStartStatus},
  {order: 287, name: "agent_read_writing_compaction_start_status", guard: null, handler: commandSource47.agentReadWritingCompactionStartStatus},
  {order: 288, name: "agent_resume_writing_child", guard: null, handler: commandSource23.agentResumeWritingChild},
  {order: 289, name: "agent_resume_paper_child", guard: null, handler: commandSource48.agentResumePaperChild},
  {order: 290, name: "agent_resume_note_child", guard: null, handler: commandSource49.agentResumeNoteChild},
  {order: 291, name: "agent_resume_reading_note_child", guard: null, handler: commandSource49.agentResumeReadingNoteChild},
  {order: 292, name: "agent_steer_writing_turn", guard: null, handler: commandSource50.agentSteerWritingTurn},
  {order: 293, name: "agent_read_writing_steering_recovery", guard: null, handler: commandSource51.agentReadWritingSteeringRecovery},
  {order: 294, name: "agent_read_writing_input_queue", guard: null, handler: commandSource52.agentReadWritingInputQueue},
  {order: 295, name: "agent_read_writing_input_queue_edit_status", guard: null, handler: commandSource52.agentReadWritingInputQueueEditStatus},
  {order: 296, name: "agent_list_unstarted_writing_queue_admissions", guard: null, handler: commandSource53.agentListUnstartedWritingQueueAdmissions},
  {order: 297, name: "agent_edit_writing_input_queue", guard: null, handler: commandSource52.agentEditWritingInputQueue},
  {order: 298, name: "agent_prepare_writing_queue_preview", guard: null, handler: commandSource54.agentPrepareWritingQueuePreview},
  {order: 299, name: "agent_read_writing_queue_preview_prepare_status", guard: null, handler: commandSource54.agentReadWritingQueuePreviewPrepareStatus},
  {order: 300, name: "agent_prepare_writing_queued_compaction", guard: null, handler: commandSource55.agentPrepareWritingQueuedCompaction},
  {order: 301, name: "agent_read_writing_queued_compaction", guard: null, handler: commandSource55.agentReadWritingQueuedCompaction},
  {order: 302, name: "agent_settle_writing_queued_compaction", guard: null, handler: commandSource55.agentSettleWritingQueuedCompaction},
  {order: 303, name: "agent_read_pending_writing_queue_preview", guard: null, handler: commandSource54.agentReadPendingWritingQueuePreview},
  {order: 304, name: "agent_cancel_writing_queue_preview", guard: null, handler: commandSource54.agentCancelWritingQueuePreview},
  {order: 305, name: "agent_read_writing_queue_preview_cancel_status", guard: null, handler: commandSource54.agentReadWritingQueuePreviewCancelStatus},
  {order: 306, name: "agent_start_writing_queued_submission", guard: null, handler: commandSource46.agentStartWritingQueuedSubmission},
  {order: 307, name: "agent_read_writing_queued_start_status", guard: null, handler: commandSource46.agentReadWritingQueuedStartStatus},
  {order: 308, name: "agent_rename_conversation", guard: null, handler: commandSource4.agentRenameConversation},
  {order: 309, name: "agent_read_conversation_rename_status", guard: null, handler: commandSource4.agentReadConversationRenameStatus},
  {order: 310, name: "agent_create_bound_conversation", guard: null, handler: commandSource4.agentCreateBoundConversation},
  {order: 311, name: "agent_read_bound_conversation_creation_status", guard: null, handler: commandSource4.agentReadBoundConversationCreationStatus},
  {order: 312, name: "agent_read_child_creation_status", guard: null, handler: commandSource56.agentReadChildCreationStatus},
  {order: 313, name: "agent_migrate_paper_reading_history", guard: null, handler: commandSource57.agentMigratePaperReadingHistory},
  {order: 314, name: "agent_read_paper_input_queue", guard: null, handler: commandSource58.agentReadPaperInputQueue},
  {order: 315, name: "agent_read_paper_input_queue_edit_status", guard: null, handler: commandSource58.agentReadPaperInputQueueEditStatus},
  {order: 316, name: "agent_edit_paper_input_queue", guard: null, handler: commandSource58.agentEditPaperInputQueue},
  {order: 317, name: "agent_steer_paper_turn", guard: null, handler: commandSource59.agentSteerPaperTurn},
  {order: 318, name: "agent_search_conversations", guard: null, handler: commandSource60.agentSearchConversations},
  {order: 319, name: "agent_fork_conversation", guard: null, handler: commandSource61.agentForkConversation},
  {order: 320, name: "agent_read_conversation_fork_status", guard: null, handler: commandSource61.agentReadConversationForkStatus},
  {order: 321, name: "agent_rollback_conversation", guard: null, handler: commandSource62.agentRollbackConversation},
  {order: 322, name: "agent_read_rollback_authorization_status", guard: null, handler: commandSource62.agentReadRollbackAuthorizationStatus},
  {order: 323, name: "agent_read_conversation_fork_origin", guard: null, handler: commandSource63.agentReadConversationForkOrigin},
  {order: 324, name: "agent_delete_conversation", guard: null, handler: commandSource64.agentDeleteConversation},
  {order: 325, name: "agent_delete_conversations_batch", guard: null, handler: commandSource64.agentDeleteConversationsBatch},
  {order: 326, name: "agent_read_conversation_deletion_status", guard: null, handler: commandSource64.agentReadConversationDeletionStatus},
  {order: 424, name: "agent_prepare_paper_submission", guard: null, handler: commandSource65.agentPreparePaperSubmission},
  {order: 425, name: "agent_prepare_paper_submission_proven", guard: null, handler: commandSource65.agentPreparePaperSubmissionProven},
  {order: 426, name: "agent_read_paper_submission_prepare_status", guard: null, handler: commandSource66.agentReadPaperSubmissionPrepareStatus},
  {order: 427, name: "agent_read_paper_start_status", guard: null, handler: commandSource67.agentReadPaperStartStatus},
  {order: 428, name: "agent_restore_paper_submission", guard: null, handler: commandSource65.agentRestorePaperSubmission},
  {order: 429, name: "agent_list_unstarted_paper_submissions", guard: null, handler: commandSource68.agentListUnstartedPaperSubmissions},
  {order: 430, name: "agent_read_paper_turn_sources", guard: null, handler: commandSource69.agentReadPaperTurnSources},
  {order: 431, name: "agent_start_paper_submission", guard: null, handler: commandSource70.agentStartPaperSubmission},
  {order: 432, name: "agent_spawn_paper_child", guard: null, handler: commandSource48.agentSpawnPaperChild},
  {order: 433, name: "agent_prepare_note_queue_preview", guard: null, handler: commandSource71.agentPrepareNoteQueuePreview},
  {order: 434, name: "agent_read_pending_note_queue_preview", guard: null, handler: commandSource71.agentReadPendingNoteQueuePreview},
  {order: 435, name: "agent_cancel_note_queue_preview", guard: null, handler: commandSource71.agentCancelNoteQueuePreview},
  {order: 436, name: "agent_start_note_queued_submission", guard: null, handler: commandSource72.agentStartNoteQueuedSubmission},
  {order: 437, name: "agent_list_unstarted_note_queue_admissions", guard: null, handler: commandSource73.agentListUnstartedNoteQueueAdmissions},
  {order: 438, name: "agent_steer_note_turn", guard: null, handler: commandSource74.agentSteerNoteTurn},
  {order: 439, name: "agent_read_note_steering_recovery", guard: null, handler: commandSource74.agentReadNoteSteeringRecovery},
  {order: 440, name: "agent_read_note_input_queue", guard: null, handler: commandSource75.agentReadNoteInputQueue},
  {order: 441, name: "agent_read_note_input_queue_edit_status", guard: null, handler: commandSource75.agentReadNoteInputQueueEditStatus},
  {order: 442, name: "agent_edit_note_input_queue", guard: null, handler: commandSource75.agentEditNoteInputQueue},
  {order: 443, name: "agent_prepare_note_submission", guard: null, handler: commandSource76.agentPrepareNoteSubmission},
  {order: 444, name: "agent_restore_note_submission", guard: null, handler: commandSource76.agentRestoreNoteSubmission},
  {order: 445, name: "agent_list_unstarted_note_submissions", guard: null, handler: commandSource76.agentListUnstartedNoteSubmissions},
  {order: 446, name: "agent_review_note_rewrite", guard: null, handler: commandSource77.agentReviewNoteRewrite},
  {order: 447, name: "agent_reject_note_rewrite", guard: null, handler: commandSource78.agentRejectNoteRewrite},
  {order: 448, name: "agent_note_rejection_status", guard: null, handler: commandSource78.agentNoteRejectionStatus},
  {order: 449, name: "agent_accept_note_rewrite", guard: null, handler: commandSource79.agentAcceptNoteRewrite},
  {order: 450, name: "agent_note_application_status", guard: null, handler: commandSource79.agentNoteApplicationStatus},
  {order: 451, name: "agent_undo_note_rewrite", guard: null, handler: commandSource80.agentUndoNoteRewrite},
  {order: 452, name: "agent_note_undo_status", guard: null, handler: commandSource80.agentNoteUndoStatus},
  {order: 454, name: "agent_prepare_reading_note_submission", guard: null, handler: commandSource81.agentPrepareReadingNoteSubmission},
  {order: 455, name: "agent_restore_reading_note_submission", guard: null, handler: commandSource81.agentRestoreReadingNoteSubmission},
  {order: 456, name: "agent_start_reading_note_submission", guard: null, handler: commandSource82.agentStartReadingNoteSubmission},
  {order: 457, name: "agent_list_unstarted_reading_note_submissions", guard: null, handler: commandSource83.agentListUnstartedReadingNoteSubmissions},
  {order: 458, name: "agent_start_note_submission", guard: null, handler: commandSource84.agentStartNoteSubmission},
  {order: 459, name: "agent_start_compaction", guard: null, handler: commandSource47.agentStartCompaction},
  {order: 460, name: "agent_prepare_writing_compaction", guard: null, handler: commandSource85.agentPrepareWritingCompaction},
  {order: 461, name: "agent_read_writing_compaction_prepare_status", guard: null, handler: commandSource85.agentReadWritingCompactionPrepareStatus},
  {order: 462, name: "agent_restore_writing_compaction", guard: null, handler: commandSource85.agentRestoreWritingCompaction},
  {order: 463, name: "agent_read_context_usage", guard: null, handler: commandSource86.agentReadContextUsage},
  {order: 464, name: "agent_spawn_note_child", guard: null, handler: commandSource49.agentSpawnNoteChild},
  {order: 465, name: "agent_spawn_reading_note_child", guard: null, handler: commandSource49.agentSpawnReadingNoteChild},
] as const;
