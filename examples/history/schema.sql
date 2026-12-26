CREATE TABLE IF NOT EXISTS runroster_history_v1 (
  stream text NOT NULL,
  run_id text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  audit_ok boolean NOT NULL,
  planned integer NOT NULL CHECK (planned > 0),
  reported integer NOT NULL CHECK (reported >= 0),
  runner_errors integer NOT NULL CHECK (runner_errors >= 0),
  counts jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object'),
  issues jsonb NOT NULL CHECK (jsonb_typeof(issues) = 'array'),
  PRIMARY KEY (stream, run_id)
);
CREATE INDEX IF NOT EXISTS runroster_history_v1_stream_time
  ON runroster_history_v1 (stream, recorded_at DESC, run_id);

-- Preserve legacy aggregate-only records: NULL explicitly means no per-test data.
ALTER TABLE runroster_history_v1
  ADD COLUMN IF NOT EXISTS test_outcomes jsonb CHECK (jsonb_typeof(test_outcomes) = 'array'),
  ADD COLUMN IF NOT EXISTS commit_sha text;
