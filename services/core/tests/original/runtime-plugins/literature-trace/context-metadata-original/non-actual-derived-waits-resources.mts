/** Exact original derived wait SQL. */
export const SQL = [
  "insert into research_projects(id,title,summary,created_at) values('other','Other synthetic project','','now')",
  "update evidence_matrices set project_id='other' where id=(select matrix_id from evidence_matrix_cells where id=?1)",
  "select count(*) from derived_research_views",
  "update derived_research_views set current_revision=2 where id=?1",
  "select count(*) from derived_research_view_revisions",
  "select count(*) from derived_research_views",
  "select count(*) from derived_research_view_revisions",
  "select count(*) from derived_research_views"
] as const;
