/** Original public project reads used by compile admission; byte preserving. */
export const statements:Readonly<Record<string,string>>={
  "project-list.v1.sql": "select id, project_id, title, root_path, status, created_at, updated_at\n         from manuscripts\n         order by case status when 'active' then 0 else 1 end, updated_at desc, id desc\n",
  "project-get.v1.sql": "select id, project_id, title, root_path, status, created_at, updated_at\n             from manuscripts where id = ?1\n"
};
