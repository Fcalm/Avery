import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ValidateRecoverySet } from '../../../apps/backend/src/modules/workspace/adapters/database-recovery-service';
import migrationManifest from '../../../migrations/business/manifest.json';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { CreateBusinessStoreClient } = require(resolve('apps/backend/dist/infra/business-store-client.js')) as typeof import('../../../apps/backend/src/infra/business-store-client');
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('工作区启动版本检查', () => {
  it.each(['metadata', 'migration'])('通过 %s 识别新版工作区，拒绝启动且保留原库', async (source) => {
    const workspacePath = mkdtempSync(join(tmpdir(), 'avery-workspace-version-'));
    directories.push(workspacePath);
    const seeded = CreateBusinessStoreClient({ workspacePath });
    try { await seeded.ready; }
    finally { try { await seeded.Close(); } finally { seeded.close(); } }

    const databasePath = join(workspacePath, 'avery.db');
    const db = new Database(databasePath, { fileMustExist: true });
    try {
      const current = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version;
      if (source === 'metadata') db.prepare("UPDATE workspace_meta SET schema_version = ? WHERE id = 'workspace'").run(current + 1);
      else db.prepare('INSERT INTO schema_migrations(version, checksum, applied_at) VALUES (?, ?, ?)').run(current + 1, 'future-release-fixture', 1);
      db.pragma('journal_mode = DELETE');
    } finally { db.close(); }
    const before = createHash('sha256').update(readFileSync(databasePath)).digest('hex');

    const blocked = CreateBusinessStoreClient({ workspacePath });
    try {
      await expect(blocked.ready).rejects.toMatchObject({ code: 'WORKSPACE_VERSION_UNSUPPORTED' });
      expect(createHash('sha256').update(readFileSync(databasePath)).digest('hex')).toEqual(before);
    } finally { blocked.close(); }
  });
});

describe('ValidateRecoverySet', () => {
  it('未知的未来 Schema 被拒绝，调用方应保持恢复只读模式', () => {
    const directory = mkdtempSync(join(tmpdir(), 'avery-recovery-'));
    directories.push(directory);
    const databasePath = join(directory, 'avery.db');
    const db = new Database(databasePath);
    db.exec(`
      CREATE TABLE workspace_meta (id TEXT PRIMARY KEY, schema_version INTEGER);
      CREATE TABLE schema_migrations (version INTEGER, checksum TEXT);
      CREATE TABLE conversations (id TEXT);
      CREATE TABLE attachments (id TEXT);
    `);
    const seeds = [
      'business-store-v1-initial', 'business-store-v1-state-bridge', 'business-store-v1-attachments',
      'business-store-v1-entity-revision', 'business-store-v1-attachment-lifecycle-7-days', 'business-store-v1-workspace-operations',
      'business-store-v1-cron-tasks-unattended', 'business-store-v1-cron-browser-task-grant',
    ];
    const insert = db.prepare('INSERT INTO schema_migrations(version, checksum) VALUES(?, ?)');
    seeds.forEach((seed, index) => insert.run(index + 1, createHash('sha256').update(seed).digest('hex')));
    // 始终使用当前清单之后的版本，避免正常新增迁移使未来版本用例失效。
    const futureVersion = Math.max(...migrationManifest.migrations.map((entry) => entry.version)) + 1;
    db.prepare("INSERT INTO workspace_meta(id, schema_version) VALUES('workspace', ?)").run(futureVersion);
    db.close();

    expect(() => ValidateRecoverySet(databasePath, join(directory, 'profile.json'))).toThrow('schema version is unsupported');
  });
});
