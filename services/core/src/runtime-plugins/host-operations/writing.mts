import type {CommandName} from '../../app/command-arguments.mts';

/** Native writing operations are routed by the declared capability. The
 * operation vocabulary belongs to the writing package; this table only binds
 * each public operation to the existing Core command owner. */
const projectOperations = {
  import_writing_note_asset: 'import_runtime_writing_note_asset',
  read_writing_note_asset: 'read_runtime_writing_note_asset',
  export_writing_note_asset: 'export_runtime_writing_note_asset',
  import_manuscript_project: 'import_runtime_manuscript_project',
  duplicate_manuscript: 'duplicate_runtime_manuscript',
  export_manuscript_source: 'export_runtime_manuscript_source',
  export_manuscript_pdf: 'export_runtime_manuscript_pdf',
  import_manuscript_resources: 'import_runtime_manuscript_resources',
  forward_manuscript_synctex: 'forward_runtime_manuscript_synctex',
  inverse_manuscript_synctex: 'inverse_runtime_manuscript_synctex',
  detect_latex_toolchain: 'detect_runtime_latex_toolchain',
  start_manuscript_compile: 'start_runtime_manuscript_compile',
  is_manuscript_compile_current: 'is_runtime_manuscript_compile_current',
  read_manuscript_compile_pdf: 'read_runtime_manuscript_compile_pdf',
  cancel_manuscript_compile: 'cancel_runtime_manuscript_compile',
  get_manuscript_compile_run: 'get_runtime_manuscript_compile_run',
  get_latest_manuscript_compile_run: 'get_latest_runtime_manuscript_compile_run',
  get_latest_pdf_manuscript_compile_run: 'get_latest_pdf_runtime_manuscript_compile_run',
  list_manuscripts: 'list_runtime_manuscripts',
  create_manuscript: 'create_runtime_manuscript',
  archive_manuscript: 'archive_runtime_manuscript',
  restore_manuscript: 'restore_runtime_manuscript',
  delete_manuscript: 'delete_runtime_manuscript',
  update_manuscript: 'update_runtime_manuscript',
  list_manuscript_files: 'list_runtime_manuscript_files',
  regenerate_manuscript_bibliography: 'restore_runtime_manuscript_bibliography',
  preserve_manuscript_bibliography_edits: 'restore_runtime_manuscript_bibliography',
  list_manuscript_bibliography_entries: 'list_runtime_manuscript_bibliography_entries',
  sync_manuscript_bibliography: 'sync_runtime_manuscript_bibliography',
  rekey_manuscript_citations: 'rekey_runtime_manuscript_citations',
  bind_manuscript_citation: 'bind_runtime_manuscript_citation',
  search_manuscript_citations: 'search_runtime_manuscript_citations',
  update_manuscript_bibliography_entry: 'update_runtime_manuscript_bibliography_entry',
  link_manuscript_bibliography_entry: 'link_runtime_manuscript_bibliography_entry',
  remove_unused_imported_bibliography_entries: 'remove_unused_runtime_imported_bibliography_entries',
  list_manuscript_citation_bindings: 'list_runtime_manuscript_citation_bindings',
  get_manuscript_bibliography_status: 'get_runtime_manuscript_bibliography_status',
  read_manuscript_file: 'read_runtime_manuscript_file',
  save_manuscript_file: 'save_runtime_manuscript_file',
  create_manuscript_file: 'create_runtime_manuscript_file',
  rename_manuscript_file: 'rename_runtime_manuscript_file',
  delete_manuscript_file: 'delete_runtime_manuscript_file',
  list_manuscript_directories: 'list_runtime_manuscript_directories',
  create_manuscript_directory: 'create_runtime_manuscript_directory',
  rename_manuscript_directory: 'rename_runtime_manuscript_directory',
  delete_manuscript_directory: 'delete_runtime_manuscript_directory',
  get_writing_session: 'get_runtime_writing_session',
  save_writing_session: 'save_runtime_writing_session',
  list_manuscript_recovery_drafts: 'list_runtime_manuscript_recovery_drafts',
  save_manuscript_recovery_draft: 'save_runtime_manuscript_recovery_draft',
  clear_manuscript_recovery_draft: 'clear_runtime_manuscript_recovery_draft',
  query_writing_note_catalog: 'query_runtime_writing_note_catalog',
  prepare_writing_note_catalog: 'prepare_runtime_writing_note_catalog',
  save_writing_document_checkpoint: 'save_runtime_writing_document_checkpoint',
  list_writing_document_checkpoints: 'list_runtime_writing_document_checkpoints',
} as const satisfies Readonly<Record<string, CommandName>>;

export const writingOperations: readonly {
  readonly operation: string;
  readonly command: CommandName;
  readonly capabilities: readonly string[];
}[] = [
  ...Object.entries(projectOperations).map(([operation, command]) => ({operation, command, capabilities: ['writing.project-files']})),
  {operation: 'preview_import', command: 'preview_runtime_writing_project_import', capabilities: ['writing.import-preview']},
];
