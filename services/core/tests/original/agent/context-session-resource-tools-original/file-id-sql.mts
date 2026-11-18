// Exact original file_id.rs synthetic SQL literal values.
export const SQL=[
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,'not-exported.pdf','application/pdf',1,'now')",
  "insert into attachments(id,item_id,content_sha256,display_name,created_at) values ('file','paper',?1,'paper.pdf','now')",
  "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values ('parse0','paper','file',?1,'fixture','success','success',?2,'{}','now','now')",
  "insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at) values ('parse1','paper','file',?1,'fixture','success','success',?2,'{}','now','now')",
  "select count(*) from docling_parse_runs",
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values (?1,'changed.pdf','application/pdf',1,'now')",
  "update attachments set content_sha256=?1 where id='file'"
] as const;
