ALTER TABLE ApplicationSession
  ADD COLUMN IF NOT EXISTS version Nullable(String),
  ADD COLUMN IF NOT EXISTS sdkVersion Nullable(String);
