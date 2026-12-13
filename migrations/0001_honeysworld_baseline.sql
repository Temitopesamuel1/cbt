-- Honeysworld School CBT: baseline PostgreSQL schema.
-- Safe to run more than once. This migration does not delete or overwrite records.
BEGIN;

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ca_records (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  student_name TEXT NOT NULL DEFAULT 'Student',
  admission_number TEXT NOT NULL DEFAULT '',
  class_grade TEXT NOT NULL DEFAULT '',
  subject_id TEXT NOT NULL DEFAULT '',
  subject_name TEXT NOT NULL DEFAULT '',
  academic_session TEXT NOT NULL DEFAULT '',
  term TEXT NOT NULL DEFAULT '',
  assignment_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  first_ca_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  second_ca_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  exam_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  grade TEXT NOT NULL DEFAULT '',
  remark TEXT NOT NULL DEFAULT '',
  class_average DOUBLE PRECISION,
  teacher_signature TEXT NOT NULL DEFAULT 'Signed',
  teacher_comment TEXT NOT NULL DEFAULT '',
  cbt_submission_id TEXT,
  is_auto_synced BOOLEAN NOT NULL DEFAULT FALSE,
  explicitly_saved BOOLEAN NOT NULL DEFAULT FALSE,
  manual_score_edit BOOLEAN NOT NULL DEFAULT FALSE,
  payload JSONB NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS term_reports (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  admission_number TEXT NOT NULL DEFAULT '',
  class_grade TEXT NOT NULL DEFAULT '',
  academic_session TEXT NOT NULL DEFAULT '',
  term TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS portal_entities (
  collection TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (collection, entity_id)
);

CREATE TABLE IF NOT EXISTS exam_questions (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  question_number INTEGER NOT NULL DEFAULT 1,
  payload JSONB NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_attempts (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress',
  payload JSONB NOT NULL,
  last_heartbeat_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ca_records_student ON ca_records (student_id);
CREATE INDEX IF NOT EXISTS idx_ca_records_admission ON ca_records (admission_number);
CREATE INDEX IF NOT EXISTS idx_ca_records_class_session_term ON ca_records (class_grade, academic_session, term);
CREATE INDEX IF NOT EXISTS idx_ca_records_active ON ca_records (deleted) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_term_reports_student ON term_reports (student_id);
CREATE INDEX IF NOT EXISTS idx_term_reports_class_session_term ON term_reports (class_grade, academic_session, term);
CREATE INDEX IF NOT EXISTS idx_portal_entities_collection_active ON portal_entities (collection, deleted) WHERE deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_ca_records_deleted_student ON ca_records (deleted, student_id);
CREATE INDEX IF NOT EXISTS idx_ca_records_deleted_class ON ca_records (deleted, class_grade);
CREATE INDEX IF NOT EXISTS idx_ca_records_deleted_adm ON ca_records (deleted, admission_number);
CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_del ON exam_questions (exam_id, deleted, question_number);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_student ON exam_attempts (student_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam ON exam_attempts (exam_id);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO schema_migrations (version)
VALUES ('0001_honeysworld_baseline')
ON CONFLICT (version) DO NOTHING;

COMMIT;
