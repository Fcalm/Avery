-- 同任务重试不能重复写库。补采时仅跳过原文及来源状态均未改变的无效岗位。
CREATE TABLE job_decisions (
  task_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  identity TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  decision_json TEXT NOT NULL,
  valid INTEGER NOT NULL CHECK(valid IN (0,1)),
  decided_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, job_id)
);
CREATE INDEX idx_job_decisions_exclusions ON job_decisions(identity, fingerprint) WHERE valid = 0;
