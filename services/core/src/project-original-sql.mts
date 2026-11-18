// Three exact original core/project.rs production SQL literals.
export const SQL_0 = "select p.id, p.title, p.summary, p.created_at,\n                (select count(*) from project_items pi join bibliographic_items b on b.id = pi.item_id\n                 where pi.project_id = p.id and b.archived_at is null),\n                (select count(*) from evidence_links e join claims c on c.id = e.claim_id\n                 where c.project_id = p.id)\n         from research_projects p order by p.created_at desc, p.id desc";
export const SQL_1 = "insert into research_projects (id, title, summary, created_at)\n         values (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";
export const SQL_2 = "select id, title, summary, created_at, 0, 0\n             from research_projects where id = ?1";
