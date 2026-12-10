select workspace_id, relative_path, file_kind, byte_size, sha256, modified_at
         from sample_workspace_files where workspace_id = ?1 order by relative_path collate nocase
