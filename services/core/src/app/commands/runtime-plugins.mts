// Original lib.rs generate_handler table: actual controller references, original wire names/order and cfg metadata.
import * as commandSource0 from "../../runtime-plugins/index.mts";
import * as commandSource1 from "../../runtime-plugins/management/commands.mts";
import * as commandSource2 from "../../runtime-plugins/native/index.mts";
import * as commandSource3 from "../../runtime-plugins/writing-projects/index.mts";
import * as commandSource4 from "../../runtime-plugins/writing-projects/citation-metadata.mts";
import * as commandSource5 from "../../runtime-plugins/writing-projects/files/commands.mts";
import * as commandSource6 from "../../runtime-plugins/writing-projects/files/bibliography/resource-import.mts";
import * as commandSource7 from "../../runtime-plugins/writing-projects/files/bibliography/project-transfer/commands.mts";
import * as commandSource8 from "../../runtime-plugins/writing-projects/files/transfer.mts";
import * as commandSource9 from "../../runtime-plugins/writing-projects/compile/export.mts";
import * as commandSource10 from "../../runtime-plugins/writing-projects/files/note-assets/commands.mts";
import * as commandSource11 from "../../runtime-plugins/writing-projects/files/bibliography.mts";
import * as commandSource12 from "../../runtime-plugins/writing-projects/files/bibliography/sync.mts";
import * as commandSource13 from "../../runtime-plugins/writing-projects/files/bibliography/rekey.mts";
import * as commandSource14 from "../../runtime-plugins/writing-projects/files/bibliography/binding.mts";
import * as commandSource15 from "../../runtime-plugins/writing-projects/files/bibliography/search.mts";
import * as commandSource16 from "../../runtime-plugins/writing-projects/files/bibliography/mutation.mts";
import * as commandSource17 from "../../runtime-plugins/writing-projects/files/bibliography/recovery.mts";
import * as commandSource18 from "../../runtime-plugins/writing-projects/files/save.mts";
import * as commandSource19 from "../../runtime-plugins/writing-projects/files/changes.mts";
import * as commandSource20 from "../../runtime-plugins/writing-projects/files/directories/commands.mts";
import * as commandSource21 from "../../runtime-plugins/writing-projects/files/deletion.mts";
import * as commandSource22 from "../../runtime-plugins/writing-projects/files/catalog-preparation.mts";
import * as commandSource23 from "../../runtime-plugins/writing-projects/files/catalog-query.mts";
import * as commandSource24 from "../../runtime-plugins/writing-projects/files/checkpoints.mts";
import * as commandSource25 from "../../runtime-plugins/writing-projects/creation.mts";
import * as commandSource26 from "../../runtime-plugins/writing-projects/status.mts";
import * as commandSource27 from "../../runtime-plugins/writing-projects/metadata.mts";
import * as commandSource28 from "../../runtime-plugins/writing-projects/recovery.mts";
import * as commandSource29 from "../../runtime-plugins/writing-projects/sessions.mts";
import * as commandSource30 from "../../runtime-plugins/writing-projects/compile/read.mts";
import * as commandSource31 from "../../runtime-plugins/writing-projects/compile/synctex.mts";
import * as commandSource32 from "../../runtime-plugins/writing-projects/compile/start.mts";
import * as commandSource33 from "../../runtime-plugins/writing-projects/compile/artifacts.mts";
import * as commandSource34 from "../../runtime-plugins/literature-catalog/commands.mts";
import * as commandSource35 from "../../runtime-plugins/literature-duplicates/commands.mts";
import * as commandSource36 from "../../runtime-plugins/literature-duplicate-undo/commands.mts";
import * as commandSource37 from "../../runtime-plugins/literature-duplicate-merge/commands.mts";
import * as commandSource38 from "../../runtime-plugins/literature-lifecycle/commands.mts";
import * as commandSource39 from "../../runtime-plugins/literature-metadata/commands.mts";
import * as commandSource40 from "../../runtime-plugins/literature-import-jobs/commands.mts";
import * as commandSource41 from "../../runtime-plugins/literature-evidence/commands.mts";
import * as commandSource42 from "../../runtime-plugins/literature-matrix/commands.mts";
import * as commandSource43 from "../../runtime-plugins/literature-claims/commands.mts";
import * as commandSource44 from "../../runtime-plugins/literature-derived-view/commands.mts";
import * as commandSource45 from "../../runtime-plugins/literature-reference-records/commands.mts";
import * as commandSource46 from "../../runtime-plugins/literature-concepts/commands.mts";
import * as commandSource47 from "../../runtime-plugins/literature-reading-units/commands.mts";
import * as commandSource48 from "../../runtime-plugins/literature-attachments/commands.mts";
import * as commandSource49 from "../../runtime-plugins/literature-pdf-import/commands.mts";
import * as commandSource50 from "../../runtime-plugins/literature-doi-commands.mts";
import * as commandSource51 from "../../runtime-plugins/literature-nal-query/commands.mts";
import * as commandSource52 from "../../runtime-plugins/literature-nal-bootstrap/commands.mts";
import * as commandSource53 from "../../runtime-plugins/literature-nal-annotation/commands.mts";
import * as commandSource54 from "../../runtime-plugins/literature-nal-mutation/commands.mts";
export const runtimePluginsCommands = [
  {order: 0, name: "list_runtime_plugin_packages", guard: null, handler: commandSource0.listRuntimePluginPackages},
  {order: 1, name: "list_managed_plugins", guard: null, handler: commandSource1.listManagedPlugins},
  {order: 2, name: "install_managed_plugin", guard: null, handler: commandSource1.installManagedPlugin},
  {order: 3, name: "set_managed_plugin_enabled", guard: null, handler: commandSource1.setManagedPluginEnabled},
  {order: 4, name: "uninstall_managed_plugin", guard: null, handler: commandSource1.uninstallManagedPlugin},
  {order: 5, name: "preview_runtime_manuscript_import", guard: null, handler: commandSource2.previewRuntimeManuscriptImport},
  {order: 6, name: "preview_runtime_writing_project_import", guard: null, handler: commandSource2.previewRuntimeWritingProjectImport},
  {order: 7, name: "list_runtime_manuscripts", guard: null, handler: commandSource3.listRuntimeManuscripts},
  {order: 8, name: "list_runtime_manuscript_citation_bindings", guard: null, handler: commandSource4.listRuntimeManuscriptCitationBindings},
  {order: 9, name: "get_runtime_manuscript_bibliography_status", guard: null, handler: commandSource4.getRuntimeManuscriptBibliographyStatus},
  {order: 10, name: "list_runtime_manuscript_files", guard: null, handler: commandSource5.listRuntimeManuscriptFiles},
  {order: 11, name: "import_runtime_manuscript_resources", guard: null, handler: commandSource6.importRuntimeManuscriptResources},
  {order: 12, name: "import_runtime_manuscript_project", guard: null, handler: commandSource7.importRuntimeManuscriptProject},
  {order: 13, name: "duplicate_runtime_manuscript", guard: null, handler: commandSource7.duplicateRuntimeManuscript},
  {order: 14, name: "export_runtime_manuscript_source", guard: null, handler: commandSource8.exportRuntimeManuscriptSource},
  {order: 15, name: "export_runtime_manuscript_pdf", guard: null, handler: commandSource9.exportRuntimeManuscriptPdf},
  {order: 16, name: "import_runtime_writing_note_asset", guard: null, handler: commandSource10.importRuntimeWritingNoteAsset},
  {order: 17, name: "read_runtime_writing_note_asset", guard: null, handler: commandSource10.readRuntimeWritingNoteAsset},
  {order: 18, name: "export_runtime_writing_note_asset", guard: null, handler: commandSource10.exportRuntimeWritingNoteAsset},
  {order: 19, name: "list_runtime_manuscript_bibliography_entries", guard: null, handler: commandSource11.listRuntimeManuscriptBibliographyEntries},
  {order: 20, name: "sync_runtime_manuscript_bibliography", guard: null, handler: commandSource12.syncRuntimeManuscriptBibliography},
  {order: 21, name: "rekey_runtime_manuscript_citations", guard: null, handler: commandSource13.rekeyRuntimeManuscriptCitations},
  {order: 22, name: "bind_runtime_manuscript_citation", guard: null, handler: commandSource14.bindRuntimeManuscriptCitation},
  {order: 23, name: "search_runtime_manuscript_citations", guard: null, handler: commandSource15.searchRuntimeManuscriptCitations},
  {order: 24, name: "update_runtime_manuscript_bibliography_entry", guard: null, handler: commandSource16.updateRuntimeManuscriptBibliographyEntry},
  {order: 25, name: "link_runtime_manuscript_bibliography_entry", guard: null, handler: commandSource16.linkRuntimeManuscriptBibliographyEntry},
  {order: 26, name: "remove_unused_runtime_imported_bibliography_entries", guard: null, handler: commandSource16.removeUnusedRuntimeImportedBibliographyEntries},
  {order: 27, name: "restore_runtime_manuscript_bibliography", guard: null, handler: commandSource17.restoreRuntimeManuscriptBibliography},
  {order: 28, name: "read_runtime_manuscript_file", guard: null, handler: commandSource5.readRuntimeManuscriptFile},
  {order: 29, name: "save_runtime_manuscript_file", guard: null, handler: commandSource5.saveRuntimeManuscriptFile},
  {order: 30, name: "create_runtime_manuscript_file", guard: null, handler: commandSource18.createRuntimeManuscriptFile},
  {order: 31, name: "rename_runtime_manuscript_file", guard: null, handler: commandSource19.renameRuntimeManuscriptFile},
  {order: 32, name: "delete_runtime_manuscript_file", guard: null, handler: commandSource19.deleteRuntimeManuscriptFile},
  {order: 33, name: "list_runtime_manuscript_directories", guard: null, handler: commandSource20.listRuntimeManuscriptDirectories},
  {order: 34, name: "create_runtime_manuscript_directory", guard: null, handler: commandSource20.createRuntimeManuscriptDirectory},
  {order: 35, name: "rename_runtime_manuscript_directory", guard: null, handler: commandSource20.renameRuntimeManuscriptDirectory},
  {order: 36, name: "delete_runtime_manuscript", guard: null, handler: commandSource21.deleteRuntimeManuscript},
  {order: 37, name: "prepare_runtime_writing_note_catalog", guard: null, handler: commandSource22.prepareRuntimeWritingNoteCatalog},
  {order: 38, name: "query_runtime_writing_note_catalog", guard: null, handler: commandSource23.queryRuntimeWritingNoteCatalog},
  {order: 39, name: "save_runtime_writing_document_checkpoint", guard: null, handler: commandSource24.saveRuntimeWritingDocumentCheckpoint},
  {order: 40, name: "list_runtime_writing_document_checkpoints", guard: null, handler: commandSource24.listRuntimeWritingDocumentCheckpoints},
  {order: 41, name: "delete_runtime_manuscript_directory", guard: null, handler: commandSource20.deleteRuntimeManuscriptDirectory},
  {order: 42, name: "create_runtime_manuscript", guard: null, handler: commandSource25.createRuntimeManuscript},
  {order: 43, name: "archive_runtime_manuscript", guard: null, handler: commandSource26.archiveRuntimeManuscript},
  {order: 44, name: "restore_runtime_manuscript", guard: null, handler: commandSource26.restoreRuntimeManuscript},
  {order: 45, name: "update_runtime_manuscript", guard: null, handler: commandSource27.updateRuntimeManuscript},
  {order: 46, name: "list_runtime_manuscript_recovery_drafts", guard: null, handler: commandSource28.listRuntimeManuscriptRecoveryDrafts},
  {order: 47, name: "save_runtime_manuscript_recovery_draft", guard: null, handler: commandSource28.saveRuntimeManuscriptRecoveryDraft},
  {order: 48, name: "clear_runtime_manuscript_recovery_draft", guard: null, handler: commandSource28.clearRuntimeManuscriptRecoveryDraft},
  {order: 49, name: "get_runtime_writing_session", guard: null, handler: commandSource29.getRuntimeWritingSession},
  {order: 50, name: "save_runtime_writing_session", guard: null, handler: commandSource29.saveRuntimeWritingSession},
  {order: 51, name: "get_runtime_manuscript", guard: null, handler: commandSource3.getRuntimeManuscript},
  {order: 52, name: "detect_runtime_latex_toolchain", guard: null, handler: commandSource30.detectRuntimeLatexToolchain},
  {order: 53, name: "forward_runtime_manuscript_synctex", guard: null, handler: commandSource31.forwardRuntimeManuscriptSynctex},
  {order: 54, name: "inverse_runtime_manuscript_synctex", guard: null, handler: commandSource31.inverseRuntimeManuscriptSynctex},
  {order: 55, name: "start_runtime_manuscript_compile", guard: null, handler: commandSource32.startRuntimeManuscriptCompile},
  {order: 56, name: "is_runtime_manuscript_compile_current", guard: null, handler: commandSource33.isRuntimeManuscriptCompileCurrent},
  {order: 57, name: "read_runtime_manuscript_compile_pdf", guard: null, handler: commandSource33.readRuntimeManuscriptCompilePdf},
  {order: 58, name: "cancel_runtime_manuscript_compile", guard: null, handler: commandSource33.cancelRuntimeManuscriptCompile},
  {order: 59, name: "get_runtime_manuscript_compile_run", guard: null, handler: commandSource30.getRuntimeManuscriptCompileRun},
  {order: 60, name: "get_latest_runtime_manuscript_compile_run", guard: null, handler: commandSource30.getLatestRuntimeManuscriptCompileRun},
  {order: 61, name: "get_latest_pdf_runtime_manuscript_compile_run", guard: null, handler: commandSource30.getLatestPdfRuntimeManuscriptCompileRun},
  {order: 62, name: "list_runtime_literature", guard: null, handler: commandSource34.listRuntimeLiterature},
  {order: 63, name: "list_runtime_trashed_literature", guard: null, handler: commandSource34.listRuntimeTrashedLiterature},
  {order: 64, name: "get_runtime_literature_item", guard: null, handler: commandSource34.getRuntimeLiteratureItem},
  {order: 65, name: "save_runtime_literature_item", guard: null, handler: commandSource34.saveRuntimeLiteratureItem},
  {order: 66, name: "list_runtime_duplicate_candidates", guard: null, handler: commandSource35.listRuntimeDuplicateCandidates},
  {order: 67, name: "list_runtime_merge_operations", guard: null, handler: commandSource35.listRuntimeMergeOperations},
  {order: 68, name: "undo_runtime_merge_operation", guard: null, handler: commandSource36.undoRuntimeMergeOperation},
  {order: 69, name: "merge_runtime_duplicate_candidate", guard: null, handler: commandSource37.mergeRuntimeDuplicateCandidate},
  {order: 70, name: "apply_runtime_literature_lifecycle", guard: null, handler: commandSource38.applyRuntimeLiteratureLifecycle},
  {order: 71, name: "apply_runtime_literature_metadata", guard: null, handler: commandSource39.applyRuntimeLiteratureMetadata},
  {order: 72, name: "apply_runtime_literature_import_jobs", guard: null, handler: commandSource40.applyRuntimeLiteratureImportJobs},
  {order: 73, name: "list_runtime_evidence_claims", guard: null, handler: commandSource41.listRuntimeEvidenceClaims},
  {order: 74, name: "list_runtime_evidence_sources", guard: null, handler: commandSource41.listRuntimeEvidenceSources},
  {order: 75, name: "list_runtime_claim_evidence", guard: null, handler: commandSource41.listRuntimeClaimEvidence},
  {order: 76, name: "list_runtime_evidence_matrices", guard: null, handler: commandSource42.listRuntimeEvidenceMatrices},
  {order: 77, name: "save_runtime_evidence_claim", guard: null, handler: commandSource43.saveRuntimeEvidenceClaim},
  {order: 78, name: "link_runtime_claim_to_anchor", guard: null, handler: commandSource43.linkRuntimeClaimToAnchor},
  {order: 79, name: "create_runtime_claim_with_evidence", guard: null, handler: commandSource43.createRuntimeClaimWithEvidence},
  {order: 80, name: "list_runtime_derived_research_views", guard: null, handler: commandSource44.listRuntimeDerivedResearchViews},
  {order: 81, name: "save_runtime_derived_research_view", guard: null, handler: commandSource44.saveRuntimeDerivedResearchView},
  {order: 82, name: "list_runtime_evidence_matrix_cells", guard: null, handler: commandSource42.listRuntimeEvidenceMatrixCells},
  {order: 83, name: "save_runtime_evidence_matrix", guard: null, handler: commandSource42.saveRuntimeEvidenceMatrix},
  {order: 84, name: "save_runtime_evidence_matrix_cell", guard: null, handler: commandSource42.saveRuntimeEvidenceMatrixCell},
  {order: 85, name: "list_runtime_reference_records", guard: null, handler: commandSource45.listRuntimeReferenceRecords},
  {order: 86, name: "save_runtime_reference_record", guard: null, handler: commandSource45.saveRuntimeReferenceRecord},
  {order: 87, name: "search_runtime_research_concepts", guard: null, handler: commandSource46.searchRuntimeResearchConcepts},
  {order: 88, name: "save_runtime_research_concept", guard: null, handler: commandSource46.saveRuntimeResearchConcept},
  {order: 89, name: "capture_runtime_research_concept_usage", guard: null, handler: commandSource46.captureRuntimeResearchConceptUsage},
  {order: 90, name: "save_runtime_structured_reading_unit", guard: null, handler: commandSource47.saveRuntimeStructuredReadingUnit},
  {order: 91, name: "list_runtime_structured_reading_units", guard: null, handler: commandSource47.listRuntimeStructuredReadingUnits},
  {order: 92, name: "attach_runtime_pdf_path", guard: null, handler: commandSource48.attachRuntimePdfPath},
  {order: 93, name: "rename_runtime_literature_attachment", guard: null, handler: commandSource48.renameRuntimeLiteratureAttachment},
  {order: 94, name: "remove_runtime_literature_attachment", guard: null, handler: commandSource48.removeRuntimeLiteratureAttachment},
  {order: 95, name: "read_runtime_attachment", guard: null, handler: commandSource48.readRuntimeAttachment},
  {order: 96, name: "reveal_runtime_attachments_in_file_manager", guard: null, handler: commandSource48.revealRuntimeAttachmentsInFileManager},
  {order: 97, name: "save_runtime_reading_state", guard: null, handler: commandSource48.saveRuntimeReadingState},
  {order: 98, name: "get_runtime_reading_state", guard: null, handler: commandSource48.getRuntimeReadingState},
  {order: 99, name: "runtime_attachment_is_indexed", guard: null, handler: commandSource48.runtimeAttachmentIsIndexed},
  {order: 100, name: "index_runtime_attachment_text", guard: null, handler: commandSource48.indexRuntimeAttachmentText},
  {order: 101, name: "start_runtime_pdf_import", guard: null, handler: commandSource49.startRuntimePdfImport},
  {order: 102, name: "preview_runtime_doi_metadata", guard: null, handler: commandSource50.previewRuntimeDoiMetadata},
  {order: 103, name: "decide_runtime_duplicate_candidate", guard: null, handler: commandSource35.decideRuntimeDuplicateCandidate},
  {order: 104, name: "read_runtime_nal_query_collections", guard: null, handler: commandSource51.readRuntimeNalQueryCollections},
  {order: 105, name: "read_runtime_nal_network", guard: null, handler: commandSource52.readRuntimeNalNetwork},
  {order: 106, name: "ensure_runtime_nal_annotation", guard: null, handler: commandSource53.ensureRuntimeNalAnnotation},
  {order: 107, name: "mutate_runtime_nal_network", guard: null, handler: commandSource54.mutateRuntimeNalNetwork},
  {order: 108, name: "save_runtime_nal_query_collections", guard: null, handler: commandSource51.saveRuntimeNalQueryCollections},
] as const;
