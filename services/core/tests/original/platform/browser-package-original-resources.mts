/** Exact original browser actual-package test SQL, PDF and special-text bytes. Not executed. */
export const SQL = [
  "select raw_json from browser_capture_items where item_id=?1",
  "select count(*) from item_tags where item_id=?1",
  "select display_value from identifiers where item_id=?1 and kind='isbn'",
  "update bibliographic_items set title='Manual correction' where id=?1",
  "select title from bibliographic_items where id=?1",
  "create trigger synthetic_capture_receipt_failure before update of receipt_json on browser_capture_sessions begin select raise(abort,'synthetic capture failure'); end;",
  "select count(*) from bibliographic_items",
  "drop trigger synthetic_capture_receipt_failure",
  "update bibliographic_items set archived_at='now' where id=?1",
  "update bibliographic_items set archived_at=null where id=?1",
  "create trigger synthetic_capture_pdf_failure before insert on browser_capture_attachments begin select raise(abort,'synthetic capture failure'); end;",
  "select count(*) from attachments",
  "drop trigger synthetic_capture_pdf_failure",
  "select count(*) from browser_capture_sessions",
  "create trigger synthetic_capture_insert_failure before insert on bibliographic_items begin select raise(abort,'private fixture cause'); end;",
  "drop trigger synthetic_capture_insert_failure",
  "select count(*) from browser_capture_sessions"
] as const;
export const PDF = Buffer.from("%PDF-1.7\n% Synthetic capture\n%%EOF\n");
export const EXTRA_TEXT = "Ω\\\n";
