update browser_capture_attachments set attachment_id = null where attachment_id in
            (select id from attachments where item_id = ?1)