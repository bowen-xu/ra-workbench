select exists(
            select 1 from ai_evidence_items
            where anchor_id in (select id from source_anchors where attachment_id = ?1)
        )