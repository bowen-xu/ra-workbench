import type {CommandName} from '../../app/command-arguments.mts';

/** Finite operations of each literature capability. The command's own owner
 * still checks the selected package; this table only routes. */
const operations = {
  'literature.catalog-read': ['list_runtime_literature', 'get_runtime_literature_item'],
  'literature.catalog-save': ['save_runtime_literature_item'],
  'literature.metadata': ['apply_runtime_literature_metadata'],
  'literature.import-jobs': ['apply_runtime_literature_import_jobs'],
  'literature.pdf-import': ['start_runtime_pdf_import'],
  'literature.attachments': ['attach_runtime_pdf_path', 'rename_runtime_literature_attachment', 'remove_runtime_literature_attachment',
    'read_runtime_attachment', 'reveal_runtime_attachments_in_file_manager', 'save_runtime_reading_state', 'get_runtime_reading_state',
    'runtime_attachment_is_indexed', 'index_runtime_attachment_text'],
  'literature.duplicate-review': ['list_runtime_duplicate_candidates', 'list_runtime_merge_operations', 'decide_runtime_duplicate_candidate'],
  'literature.duplicate-merge': ['merge_runtime_duplicate_candidate'],
  'literature.duplicate-undo': ['undo_runtime_merge_operation'],
  'literature.lifecycle': ['apply_runtime_literature_lifecycle'],
  'literature.doi-preview': ['preview_runtime_doi_metadata'],
  'literature.evidence-write': ['save_runtime_evidence_claim', 'link_runtime_claim_to_anchor', 'create_runtime_claim_with_evidence'],
  'literature.evidence-read': ['list_runtime_evidence_claims', 'list_runtime_evidence_sources', 'list_runtime_claim_evidence'],
  'literature.derived-views': ['list_runtime_derived_research_views', 'save_runtime_derived_research_view'],
  'literature.evidence-matrix': ['list_runtime_evidence_matrices', 'save_runtime_evidence_matrix', 'list_runtime_evidence_matrix_cells', 'save_runtime_evidence_matrix_cell'],
  'literature.reference-records': ['list_runtime_reference_records', 'save_runtime_reference_record'],
  'literature.nal-bootstrap': ['read_runtime_nal_network'],
  'literature.nal-mutation': ['mutate_runtime_nal_network'],
  'literature.nal-annotation': ['ensure_runtime_nal_annotation'],
  'literature.nal-query-collections': ['read_runtime_nal_query_collections', 'save_runtime_nal_query_collections'],
  'literature.concepts': ['analyze_runtime_shared_foundations', 'analyze_runtime_concept_evolution', 'get_runtime_concept_algorithm_run',
    'apply_runtime_concept_identity', 'search_runtime_research_concepts', 'save_runtime_research_concept', 'capture_runtime_research_concept_usage',
    'save_runtime_definition_claim', 'list_runtime_definition_claims', 'search_runtime_relation_nodes', 'save_runtime_relation_assertion',
    'list_runtime_relation_assertions', 'list_runtime_research_object_revisions'],
  'literature.reading-units': ['list_runtime_structured_reading_units', 'save_runtime_structured_reading_unit'],
  'literature.research-export': ['export_runtime_research_knowledge', 'cancel_runtime_research_export'],
} as const satisfies Readonly<Record<string, readonly CommandName[]>>;

export const literatureOperations: readonly (readonly [operation: CommandName, capabilities: readonly string[]])[] = [
  ...Object.entries(operations).flatMap(([capability, names]) => names.map(name => [name, [capability]] as const)),
  // This read first runs the original expiry cleanup, so it needs both.
  ['list_runtime_trashed_literature', ['literature.catalog-read', 'literature.trash-cleanup']],
];
