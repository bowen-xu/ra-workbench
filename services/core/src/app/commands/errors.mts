// One-time binding of all original lib.rs command error signatures at Workbench c54f796.
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {classErrorOwner, projectOwnedError} from '../command-errors.mts';
import {RuntimePluginError as source0} from "../../runtime-plugins/index.mts";
import {RuntimePluginErrorSerde as source1} from "../../runtime-plugins/index.wire.mts";
import {CommandError as source8} from "../../hbs-commands.mts";
import {Error as source10} from "../../agent/context-session.mts";
import {ContextConfigurationFailure as source11} from "../../data-interface/index.mts";
import {SqlImmediateFailure as source12} from "../../data-interface/index.mts";
import {SqlImmediateFailureSerde as source13} from "../../data-interface/sql-immediate/types.mts";
import {Failure as source14} from "../../agent/text-tools/decision-requests.mts";
import {AiCommandError as source15} from "../../ai/error.mts";
import {AiCommandErrorSerde as source16} from "../../ai/error.mts";
import {CatalogCommandError as source17} from "../../agent/catalog-commands.mts";
import {CatalogCommandErrorSerde as source18} from "../../agent/catalog-commands.mts";
import {CatalogMutationCommandError as source19} from "../../agent/catalog-commands.mts";
import {CatalogMutationCommandErrorSerde as source20} from "../../agent/catalog-commands.mts";
import {ExportCommandError as source21} from "../../agent/export-commands.mts";
import {ExportCommandErrorSerde as source22} from "../../agent/export-commands.mts";
import {SessionCommandError as source23} from "../../agent/session-commands.mts";
import {SessionCommandErrorSerde as source24} from "../../agent/session-commands.mts";
import {Error as source25} from "../../agent/context-session/prepare-status.mts";
import {GuardedError as source26} from "../../agent/context-session/start.mts";
import {CommandError as source27} from "../../agent/queue-contract.mts";
import {SteerError as source28} from "../../agent/steering-contract.mts";
import {Error as source29} from "../../agent/skill-catalog-commands.mts";
import {ErrorSerde as source30} from "../../agent/skill-catalog-commands.mts";
import {Error as source31} from "../../agent/skill-document-commands.mts";
import {ErrorSerde as source32} from "../../agent/skill-document-commands.mts";
import {RecoveryExportError as source33} from "../../note-recovery-export.mts";
import {RecoveryExportErrorSerde as source34} from "../../note-recovery-export.mts";
import {Error as source35} from "../../agent/resource-catalog.mts";
import {ErrorSerde as source36} from "../../agent/resource-catalog.mts";
import {SkillImportError as source37} from "../../agent/skills/import.mts";
import {Error as source38} from "../../agent/subtask-commands.mts";
import {ErrorSerde as source39} from "../../agent/subtask-commands.mts";
import {WorkspaceChildError as source40} from "../../agent/workspace-child-commands.mts";
import {ErrorSerde as source41} from "../../agent/workspace-child-commands.mts";
import {InterruptError as source42} from "../../agent/turn-commands.mts";
import {InterruptErrorSerde as source43} from "../../agent/turn-commands.mts";
import {TaskObservationError as source44} from "../../agent/turn-commands.mts";
import {TaskObservationErrorSerde as source45} from "../../agent/turn-commands.mts";
import {McpCommandError as source46} from "../../agent/mcp-commands.mts";
import {TrustCommandError as source50} from "../../agent/instruction-trust-commands.mts";
import {TrustCommandErrorSerde as source51} from "../../agent/instruction-trust-commands.mts";
import {HookConsentError as source52} from "../../agent/compaction-hook-commands.mts";
import {ErrorSerde as source53} from "../../agent/compaction-hook-commands.mts";
import {PrepareCommandError as source54} from "../../agent/workspace-submission-commands.mts";
import {PrepareCommandErrorSerde as source55} from "../../agent/workspace-submission-commands.mts";
import {WorkspaceCommandError as source56} from "../../agent/workspace-commands.mts";
import {ErrorSerde as source57} from "../../agent/workspace-commands.mts";
import {PreviewError as source58} from "../../agent/workspace-submission-commands.mts";
import {PreviewErrorSerde as source59} from "../../agent/workspace-submission-commands.mts";
import {StartError as source60} from "../../agent/workspace-start.mts";
import {StartErrorSerde as source61} from "../../agent/workspace-start.mts";
import {CompactionCommandError as source62} from "../../agent/compaction-commands.mts";
import {CompactionCommandErrorSerde as source63} from "../../agent/compaction-commands.mts";
import {Error as source66} from "../../agent/note-child-commands.mts";
import {ErrorSerde as source67} from "../../agent/note-child-commands.mts";
import {QueuePreviewError as source68} from "../../agent/workspace-queue-preview.mts";
import {QueuePreviewErrorSerde as source69} from "../../agent/workspace-queue-preview.mts";
import {QueuedCompactionError as source70} from "../../agent/workspace-queued-compaction.mts";
import {QueuedCompactionErrorSerde as source71} from "../../agent/workspace-queued-compaction.mts";
import {Error as source72} from "../../agent/child-creation/status.mts";
import {RollbackCommandError as source75} from "../../agent/rollback-commands.mts";
import {RollbackCommandErrorSerde as source76} from "../../agent/rollback-commands.mts";
import {DeleteError as source77} from "../../agent/deletion-commands.mts";
import {DeleteErrorSerde as source78} from "../../agent/deletion-commands.mts";
import {CommandError as source79} from "../../project.mts";
import {ContentCommandError as source81} from "../../content/error.mts";
import {DoclingCommandError as source82} from "../../docling/error.mts";
import {DoclingCommandErrorSerde as source83} from "../../docling/command-results.mts";
import {NotesCommandError as source84} from "../../notes/error.mts";
import {NoteContextError as source85} from "../../notes/agent-context.mts";
import {Error as source90} from "../../agent/note-queue-preview.mts";
import {ErrorSerde as source91} from "../../agent/note-queue-preview.mts";
import {Error as source92} from "../../agent/note-start.mts";
import {ErrorSerde as source93} from "../../agent/note-start.mts";
import {Error as source94} from "../../agent/note-submission.mts";
import {ErrorSerde as source95} from "../../agent/note-submission.mts";
import {Error as source96} from "../../agent/note-review.mts";
import {ErrorSerde as source97} from "../../agent/note-review.mts";
export const errorOwners = {
  error0: classErrorOwner(source0, value => writeShape(source1.shape, value.toWire())),
  error4: classErrorOwner(source8, value => projectOwnedError(value.toJSON())),
  error6: classErrorOwner(source10, value => projectOwnedError(value.toWire())),
  error7: classErrorOwner(source11, value => projectOwnedError(value.original)),
  error8: classErrorOwner(source12, value => writeShape(source13.shape, value)),
  error9: classErrorOwner(source14, value => projectOwnedError(value.toJSON())),
  error10: classErrorOwner(source15, value => writeShape(source16.shape, value)),
  error11: classErrorOwner(source17, value => writeShape(source18.shape, value)),
  error12: classErrorOwner(source19, value => writeShape(source20.shape, value)),
  error13: classErrorOwner(source21, value => writeShape(source22.shape, value)),
  error14: classErrorOwner(source23, value => writeShape(source24.shape, value)),
  error15: classErrorOwner(source25, value => projectOwnedError(value.toWire())),
  error16: classErrorOwner(source26, value => projectOwnedError(value.toWire())),
  error17: classErrorOwner(source27, value => projectOwnedError(value.toJSON())),
  error18: classErrorOwner(source28, value => projectOwnedError(value.toJSON())),
  error19: classErrorOwner(source29, value => writeShape(source30.shape, value)),
  error20: classErrorOwner(source31, value => writeShape(source32.shape, value)),
  error21: classErrorOwner(source33, value => writeShape(source34.shape, value.toJSON())),
  error22: classErrorOwner(source35, value => writeShape(source36.shape, value)),
  error23: classErrorOwner(source37, value => projectOwnedError(value.toJSON())),
  error24: classErrorOwner(source38, value => writeShape(source39.shape, value)),
  error25: classErrorOwner(source40, value => writeShape(source41.shape, value)),
  error26: classErrorOwner(source42, value => writeShape(source43.shape, value)),
  error27: classErrorOwner(source44, value => writeShape(source45.shape, value)),
  error28: classErrorOwner(source46, value => projectOwnedError(value.toJSON())),
  error32: classErrorOwner(source50, value => writeShape(source51.shape, value)),
  error33: classErrorOwner(source52, value => writeShape(source53.shape, value)),
  error34: classErrorOwner(source54, value => writeShape(source55.shape, value)),
  error35: classErrorOwner(source56, value => writeShape(source57.shape, value)),
  error36: classErrorOwner(source58, value => writeShape(source59.shape, value)),
  error37: classErrorOwner(source60, value => writeShape(source61.shape, value)),
  error38: classErrorOwner(source62, value => writeShape(source63.shape, value)),
  error40: classErrorOwner(source66, value => writeShape(source67.shape, value)),
  error41: classErrorOwner(source68, value => writeShape(source69.shape, value)),
  error42: classErrorOwner(source70, value => writeShape(source71.shape, value)),
  error43: classErrorOwner(source72, value => projectOwnedError(value.toJSON())),
  error45: classErrorOwner(source75, value => writeShape(source76.shape, value)),
  error46: classErrorOwner(source77, value => writeShape(source78.shape, value)),
  error47: classErrorOwner(source79, value => projectOwnedError(value.toJSON())),
  error49: classErrorOwner(source81, value => projectOwnedError(value.toJSON())),
  error50: classErrorOwner(source82, value => writeShape(source83.shape, value)),
  error51: classErrorOwner(source84, value => projectOwnedError(value.toJSON())),
  error52: classErrorOwner(source85, value => projectOwnedError(value.toJSON())),
  error55: classErrorOwner(source90, value => writeShape(source91.shape, value)),
  error56: classErrorOwner(source92, value => writeShape(source93.shape, value)),
  error57: classErrorOwner(source94, value => writeShape(source95.shape, value)),
  error58: classErrorOwner(source96, value => writeShape(source97.shape, value)),
} as const;
export const commandErrorEncoders = {
  "list_runtime_plugin_packages": [errorOwners.error0],
  "list_managed_plugins": [errorOwners.error0],
  "install_managed_plugin": [errorOwners.error0],
  "set_managed_plugin_enabled": [errorOwners.error0],
  "uninstall_managed_plugin": [errorOwners.error0],
  "export_managed_plugin": [errorOwners.error0],
  "hbs_read_document": [errorOwners.error4],
  "hbs_commit_document": [errorOwners.error4],
  "publish_note_draft": 'string',
  "hbs_read_preservation": [errorOwners.error4],
  "hbs_save_preservation": [errorOwners.error4],
  "application_update_status": [],
  "application_update_check": [],
  "application_update_download": [],
  "application_update_pause": [],
  "application_update_install": [],
  "agent_import_legacy_context_configurations": [errorOwners.error6],
  "agent_read_context_configuration": [errorOwners.error6],
  "agent_save_context_configuration": [errorOwners.error6],
  "agent_save_context_configuration_proven": [errorOwners.error7],
  "agent_read_context_configuration_save_status": [errorOwners.error8],
  "agent_seed_context_configuration_proven": [errorOwners.error7],
  "agent_read_context_configuration_seed_status": [errorOwners.error8],
  "agent_read_context_configuration_environment": [errorOwners.error7],
  "get_browser_connector_status": [],
  "agent_read_text_patch_proposal": 'string',
  "agent_note_text_patch_conversations": 'string',
  "agent_decide_text_patch": [errorOwners.error9],
  "agent_resolve_note_text_patch": [errorOwners.error9],
  "agent_register_note_text_editor": 'string',
  "agent_ack_note_text_editor": 'string',
  "explain_dictionary_word": [errorOwners.error10],
  "follow_up_dictionary_word": [errorOwners.error10],
  "cancel_word_explanation": [errorOwners.error10],
  "read_dictionary_asset": 'string',
  "agent_list_conversations": [errorOwners.error11],
  "agent_read_conversation_activity": [errorOwners.error11],
  "agent_set_conversation_archived": [errorOwners.error12],
  "agent_read_conversation_archive_status": [errorOwners.error12],
  "agent_read_conversation_metadata": [errorOwners.error11],
  "agent_export_conversation_snapshot": [errorOwners.error13],
  "agent_read_message_data": [errorOwners.error13],
  "agent_pin_evidence_image": 'string',
  "agent_read_evidence_image": 'string',
  "agent_release_evidence_image": 'string',
  "agent_reconcile_evidence_drafts": 'string',
  "agent_download_conversation": [errorOwners.error13],
  "agent_create_conversation": [errorOwners.error14],
  "agent_search_context_resources": [errorOwners.error6],
  "agent_search_context_catalog": [errorOwners.error6],
  "agent_recommend_context": [errorOwners.error6],
  "agent_list_context_conversations": [errorOwners.error6],
  "agent_list_context_directories": [errorOwners.error11],
  "agent_read_context_directory": [errorOwners.error11],
  "agent_set_context_directory": [errorOwners.error11],
  "agent_prepare_context_submission": [errorOwners.error6],
  "agent_prepare_context_submission_proven": [errorOwners.error15],
  "agent_read_context_submission_prepare_status": [errorOwners.error15],
  "agent_start_context_submission_guarded": [errorOwners.error16],
  "agent_read_context_start_status": [errorOwners.error16],
  "agent_read_context_input_queue": [errorOwners.error17],
  "agent_read_context_input_queue_edit_status": [errorOwners.error17],
  "agent_edit_context_input_queue": [errorOwners.error17],
  "agent_read_pending_context_queue_preview": [errorOwners.error17],
  "agent_restore_context_submission": [errorOwners.error6],
  "agent_start_context_submission": [errorOwners.error6],
  "agent_steer_context_turn": [errorOwners.error18],
  "agent_prepare_steering_handoff": [errorOwners.error8],
  "agent_finish_steering_handoff": [errorOwners.error8],
  "agent_release_steering_handoff": [errorOwners.error8],
  "agent_cancel_unregistered_steering_handoff": [errorOwners.error8],
  "agent_read_steering_handoffs": [errorOwners.error8],
  "agent_read_steering_handoff_resolution": [errorOwners.error8],
  "agent_open_conversation": [errorOwners.error14],
  "agent_read_history": [errorOwners.error14],
  "agent_wait_for_history": [errorOwners.error14],
  "agent_create_history_wait": [],
  "agent_wait_for_history_cancellable": [errorOwners.error14],
  "agent_cancel_history_wait": [],
  "agent_list_application_skills": [errorOwners.error19],
  "agent_read_skill_document": [errorOwners.error20],
  "system_documents_location": 'string',
  "text_document_export": 'string',
  "export_note_recovery_file": [errorOwners.error21],
  "note_document_export_capabilities": [],
  "begin_note_document_export": 'string',
  "cancel_note_document_export": 'string',
  "release_note_document_export": 'string',
  "run_note_document_export": 'string',
  "system_documents_list": 'string',
  "system_documents_read": 'string',
  "system_documents_write": 'string',
  "system_documents_pending": 'string',
  "system_documents_decide": 'string',
  "agent_list_host_resources": [errorOwners.error22],
  "agent_scan_skill_import": [errorOwners.error23],
  "agent_install_skill_import": [errorOwners.error23],
  "agent_remove_skill": [errorOwners.error23],
  "agent_cancel_skill_import": [errorOwners.error23],
  "agent_read_mcp_configuration": [errorOwners.error23],
  "agent_save_mcp_configuration": [errorOwners.error23],
  "agent_set_mcp_credential": [errorOwners.error23],
  "agent_list_execution_hosts": 'string',
  "agent_set_host_shell_authorization": 'string',
  "agent_set_application_skill_enabled": [errorOwners.error19],
  "agent_list_child_tasks": [errorOwners.error24],
  "agent_reconcile_child_task": [errorOwners.error24],
  "agent_interrupt_turn": [errorOwners.error26],
  "agent_observe_task": [errorOwners.error27],
  "agent_install_mcp_runtime": [errorOwners.error28],
  "agent_list_mcp_servers": [errorOwners.error28],
  "agent_revoke_mcp_server": [errorOwners.error28],
  "agent_read_workspace_instruction_trust": [errorOwners.error32],
  "agent_update_workspace_instruction_trust": [errorOwners.error32],
  "agent_review_compaction_hooks": [errorOwners.error33],
  "agent_approve_compaction_hook": [errorOwners.error33],
  "agent_revoke_compaction_hook": [errorOwners.error33],
  "agent_prepare_workspace_submission": [errorOwners.error34],
  "agent_read_workspace_submission_prepare_status": [errorOwners.error34],
  "agent_list_workspace_file_deliveries": [errorOwners.error35],
  "agent_acknowledge_workspace_file_delivery": [errorOwners.error35],
  "agent_report_workspace_file_delivery": 'string',
  "agent_report_workspace_successor": 'string',
  "agent_restore_workspace_submission": [errorOwners.error36],
  "agent_prepare_workspace": [errorOwners.error35],
  "agent_prepare_next_workspace": [errorOwners.error35],
  "agent_recover_next_workspace": [errorOwners.error35],
  "agent_restore_workspace": [errorOwners.error35],
  "agent_approve_workspace": [errorOwners.error35],
  "agent_revoke_workspace": [errorOwners.error35],
  "agent_publish_workspace_proposal": [errorOwners.error35],
  "agent_workspace_proposal_application": [errorOwners.error35],
  "agent_workspace_editor_restoration": [errorOwners.error35],
  "agent_workspace_undo_editor_restoration": [errorOwners.error35],
  "agent_workspace_proposal_undo": [errorOwners.error35],
  "agent_find_workspace_proposal_undo": [errorOwners.error35],
  "agent_list_pending_workspace_undos": [errorOwners.error35],
  "agent_list_pending_workspace_applications": [errorOwners.error35],
  "agent_find_workspace_proposal_application": [errorOwners.error35],
  "agent_latest_workspace_proposal": [errorOwners.error35],
  "agent_reject_workspace_proposal": [errorOwners.error35],
  "agent_review_workspace_proposal": [errorOwners.error35],
  "agent_review_workspace_proposal_file": [errorOwners.error35],
  "agent_review_workspace": [errorOwners.error35],
  "agent_review_workspace_binding": [errorOwners.error35],
  "agent_list_workspace_reviews": [errorOwners.error35],
  "agent_find_workspace_discard": [errorOwners.error35],
  "agent_preview_workspace_discard": [errorOwners.error35],
  "agent_discard_workspace": [errorOwners.error35],
  "agent_review_workspace_file": [errorOwners.error35],
  "agent_start_workspace_submission": [errorOwners.error37],
  "agent_read_workspace_start_status": [errorOwners.error37],
  "agent_read_workspace_compaction_start_status": [errorOwners.error38],
  "agent_resume_workspace_child": [errorOwners.error25],
  "agent_resume_note_child": [errorOwners.error40],
  "agent_resume_linked_note_child": [errorOwners.error40],
  "agent_steer_workspace_turn": [errorOwners.error18],
  "agent_read_workspace_steering_recovery": [errorOwners.error18],
  "agent_read_workspace_input_queue": [errorOwners.error17],
  "agent_read_workspace_input_queue_edit_status": [errorOwners.error17],
  "agent_list_unstarted_workspace_queue_admissions": [errorOwners.error17],
  "agent_edit_workspace_input_queue": [errorOwners.error17],
  "agent_prepare_workspace_queue_preview": [errorOwners.error41],
  "agent_read_workspace_queue_preview_prepare_status": [errorOwners.error41],
  "agent_prepare_workspace_queued_compaction": [errorOwners.error42],
  "agent_read_workspace_queued_compaction": [errorOwners.error42],
  "agent_settle_workspace_queued_compaction": [errorOwners.error42],
  "agent_read_pending_workspace_queue_preview": [errorOwners.error41],
  "agent_cancel_workspace_queue_preview": [errorOwners.error41],
  "agent_read_workspace_queue_preview_cancel_status": [errorOwners.error41],
  "agent_start_workspace_queued_submission": [errorOwners.error37],
  "agent_read_workspace_queued_start_status": [errorOwners.error37],
  "agent_rename_conversation": [errorOwners.error12],
  "agent_read_conversation_rename_status": [errorOwners.error12],
  "agent_create_bound_conversation": [errorOwners.error12],
  "agent_read_bound_conversation_creation_status": [errorOwners.error12],
  "agent_read_child_creation_status": [errorOwners.error43],
  "agent_search_conversations": [errorOwners.error11],
  "agent_fork_conversation": [errorOwners.error12],
  "agent_read_conversation_fork_status": [errorOwners.error12],
  "agent_rollback_conversation": [errorOwners.error45],
  "agent_read_rollback_authorization_status": [errorOwners.error45],
  "agent_read_conversation_fork_origin": [errorOwners.error11],
  "agent_delete_conversation": [errorOwners.error46],
  "agent_delete_conversations_batch": [errorOwners.error46],
  "agent_read_conversation_deletion_status": [errorOwners.error12],
  "list_projects": [errorOwners.error47],
  "get_content_storage_report": [errorOwners.error49],
  "get_content_gc_status": [],
  "scan_content_storage": [errorOwners.error49],
  "start_content_gc": [errorOwners.error49],
  "cancel_content_gc": [],
  "get_docling_settings": [errorOwners.error50],
  "get_docling_model_storage": [errorOwners.error50],
  "delete_docling_models": [errorOwners.error50],
  "get_docling_model_status": [],
  "check_docling_model_update": [errorOwners.error50],
  "download_docling_models": [errorOwners.error50],
  "save_docling_settings": [errorOwners.error50],
  "get_docling_service_status": [errorOwners.error50],
  "ping_docling_service": [errorOwners.error50],
  "connect_docling_service": [errorOwners.error50],
  "disconnect_docling_service": [errorOwners.error50],
  "start_docling_parse_task": [errorOwners.error50],
  "get_docling_parse_task": [errorOwners.error50],
  "cancel_docling_parse_task": [errorOwners.error50],
  "list_docling_parse_runs": [errorOwners.error50],
  "get_docling_parse_run": [errorOwners.error50],
  "get_docling_page_overlay": [errorOwners.error50],
  "get_chatgpt_account_status": [errorOwners.error10],
  "start_chatgpt_login": [errorOwners.error10],
  "cancel_chatgpt_login": [errorOwners.error10],
  "logout_chatgpt": [errorOwners.error10],
  "set_ai_credential": [errorOwners.error10],
  "delete_ai_credential": [errorOwners.error10],
  "get_llm_configuration": [errorOwners.error10],
  "save_llm_provider_config": [errorOwners.error10],
  "save_llm_model_routes": [errorOwners.error10],
  "fetch_llm_provider_models": [errorOwners.error10],
  "get_codex_catalog_versions": [errorOwners.error10],
  "select_codex_catalog_version": [errorOwners.error10],
  "preview_ai_task": [errorOwners.error10],
  "start_ai_run": [errorOwners.error10],
  "get_ai_run": [errorOwners.error10],
  "get_latest_ai_run": [errorOwners.error10],
  "cancel_ai_run": [errorOwners.error10],
  "create_project": [errorOwners.error47],
  "list_note_pages": [errorOwners.error51],
  "list_note_favorites": [errorOwners.error51],
  "reorder_note_favorites": [errorOwners.error51],
  "commit_note_navigation": [errorOwners.error51],
  "create_note_page": [errorOwners.error51],
  "update_note_page": [errorOwners.error51],
  "move_note_page": [errorOwners.error51],
  "duplicate_note_page": [errorOwners.error51],
  "set_note_page_status": [errorOwners.error51],
  "apply_note_metadata_batch": [errorOwners.error51],
  "replay_note_metadata_batch": [errorOwners.error51],
  "list_note_page_metadata": [errorOwners.error51],
  "permanently_delete_note_page": [errorOwners.error51],
  "load_note_document": [errorOwners.error51],
  "load_note_index_documents": [errorOwners.error51],
  "query_note_page_catalog": [errorOwners.error51],
  "agent_preview_note_context": [errorOwners.error52],
  "agent_prepare_note_queue_preview": [errorOwners.error55],
  "agent_read_pending_note_queue_preview": [errorOwners.error55],
  "agent_cancel_note_queue_preview": [errorOwners.error55],
  "agent_start_note_queued_submission": [errorOwners.error56],
  "agent_list_unstarted_note_queue_admissions": [errorOwners.error57],
  "agent_steer_note_turn": [errorOwners.error18],
  "agent_read_note_steering_recovery": [errorOwners.error18],
  "agent_read_note_input_queue": [errorOwners.error17],
  "agent_read_note_input_queue_edit_status": [errorOwners.error17],
  "agent_edit_note_input_queue": [errorOwners.error17],
  "agent_prepare_note_submission": [errorOwners.error57],
  "agent_restore_note_submission": [errorOwners.error57],
  "agent_list_unstarted_note_submissions": [errorOwners.error57],
  "agent_review_note_rewrite": [errorOwners.error58],
  "agent_reject_note_rewrite": [errorOwners.error58],
  "agent_note_rejection_status": [errorOwners.error58],
  "agent_accept_note_rewrite": [errorOwners.error58],
  "agent_note_application_status": [errorOwners.error58],
  "agent_undo_note_rewrite": [errorOwners.error58],
  "agent_note_undo_status": [errorOwners.error58],
  "agent_preview_reading_note_context": [errorOwners.error52],
  "agent_prepare_linked_note_submission": [errorOwners.error57],
  "agent_restore_linked_note_submission": [errorOwners.error57],
  "agent_start_linked_note_submission": [errorOwners.error56],
  "agent_list_unstarted_linked_note_submissions": [errorOwners.error57],
  "agent_start_note_submission": [errorOwners.error56],
  "agent_start_compaction": [errorOwners.error38],
  "agent_prepare_workspace_compaction": [errorOwners.error34],
  "agent_read_workspace_compaction_prepare_status": [errorOwners.error34],
  "agent_restore_workspace_compaction": [errorOwners.error36],
  "agent_read_context_usage": [errorOwners.error14],
  "agent_spawn_note_child": [errorOwners.error40],
  "agent_get_web_access_policy": 'string',
  "agent_set_global_web_access": 'string',
  "agent_set_conversation_web_access": 'string',
  "save_note_document": [errorOwners.error51],
  "resolve_note_conflict": [errorOwners.error51],
  "load_note_revision": [errorOwners.error51],
  "list_note_revisions": [errorOwners.error51],
  "set_note_revision_pinned": [errorOwners.error51],
  "restore_note_revision": [errorOwners.error51],
  "upsert_note_link": [errorOwners.error51],
  "remove_note_link": [errorOwners.error51],
  "list_note_links": [errorOwners.error51],
  "list_note_source_labels": [errorOwners.error51],
  "list_note_backlinks": [errorOwners.error51],
  "import_note_asset": [errorOwners.error51],
  "cancel_note_asset_import": [],
  "read_note_asset": [errorOwners.error51],
  "export_notes": [errorOwners.error51],
  "cancel_note_export": [],
  "list_note_tags": [errorOwners.error51],
  "ensure_note_tag": [errorOwners.error51],
  "confirm_app_quit": 'string',
} as const;
