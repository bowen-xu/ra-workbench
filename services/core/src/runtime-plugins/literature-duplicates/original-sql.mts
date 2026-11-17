// Original Core duplicate-service production SQL literal bytes, c54f796.
export const DUPLICATE_SQL={
  "literature_duplicate_merge/execute/inner.rs:nal": [
    "insert-policy-row"
  ],
  "literature_duplicate_merge/resources/outer.rs:load": [
    "insert-project",
    "insert-tag",
    "insert-provenance"
  ],
  "literature_duplicate_undo/resources.rs:load": [
    "delete-statement",
    "delete-annotation",
    "delete-assignment",
    "delete-membership",
    "delete-project",
    "delete-tag",
    "delete-provenance"
  ]
} as const;
