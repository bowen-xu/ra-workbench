/** Exact original matrix/evidence wait SQL. */
export const SQL = {
  "matrix_waits.rs": [
    "update evidence_matrices set title='Concurrent title' where id=?1",
    "select count(*) from evidence_matrix_cells",
    "delete from source_anchors where id='matrix-first-anchor'",
    "select count(*) from evidence_matrix_cells",
    "select count(*) from evidence_matrices",
    "select count(*) from evidence_matrix_revisions",
    "select count(*) from evidence_matrices"
  ],
  "evidence_write_waits.rs": [
    "select (select count(*) from claims),(select count(*) from research_object_revisions where object_kind='claim'),(select count(*) from evidence_links)",
    "select statement from claims",
    "create temp trigger synthetic_link_failure before insert on evidence_links begin select raise(abort,'private-evidence'); end;"
  ]
} as const;
