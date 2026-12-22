-- 每个任务保留独立的筛选快照。同一岗位跨任务保留原始证据，池内按来源身份去重。
CREATE TABLE job_candidates (
  task_id TEXT NOT NULL,
  identity TEXT NOT NULL,
  job_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  url TEXT NOT NULL,
  deadline INTEGER,
  validity TEXT NOT NULL CHECK (validity IN ('verified_open', 'uncertain')),
  payload_json TEXT NOT NULL,
  PRIMARY KEY(task_id, identity)
);
CREATE INDEX idx_candidates_identity ON job_candidates(identity);
CREATE INDEX idx_candidates_deadline ON job_candidates(deadline) WHERE deadline IS NOT NULL;
CREATE INDEX idx_candidates_job ON job_candidates(job_id);
