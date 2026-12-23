CREATE TABLE IF NOT EXISTS "user_dictionary_words" (
  "word_normalized" TEXT PRIMARY KEY NOT NULL,
  "word_display" TEXT NOT NULL,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
