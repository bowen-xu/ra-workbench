CREATE TABLE IF NOT EXISTS "plugin_schema_verification_state" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "core_schema_version" INTEGER NOT NULL,
  "sqlite_schema_version" INTEGER NOT NULL,
  "selection_fingerprint" TEXT NOT NULL,
  "statuses_json" TEXT NOT NULL,
  "verified_at" TEXT NOT NULL
);
