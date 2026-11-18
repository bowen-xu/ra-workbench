/** Exact original actual-controlled-package test SQL, never executed in source transfer. */
export const SQL = [
  "update bibliographic_items set abstract_text=?1,volume='',language='zh',issued_year=2026 where id='paper'",
  "insert into identifiers(id,item_id,kind,display_value,normalized_value) values('doi','paper','doi','10.0000/Ω','10.0000/ω')"
] as const;
