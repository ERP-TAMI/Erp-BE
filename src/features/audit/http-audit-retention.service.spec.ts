import { gunzipSync } from 'node:zlib';
import { DataSource } from 'typeorm';
import { StorageService } from '../storage/storage.interface';
import {
  HTTP_AUDIT_ARCHIVE_PREFIX,
  HttpAuditRetentionService,
  archiveKey,
  readRetentionConfig,
} from './http-audit-retention.service';

const NOW = new Date('2026-12-09T00:00:00.000Z');

function row(id: string, occurredAt: string) {
  return { id, occurred_at: new Date(occurredAt), method: 'POST', path: '/x' };
}

describe('readRetentionConfig', () => {
  it('purges by default only in production', () => {
    expect(readRetentionConfig({ NODE_ENV: 'production' }).enabled).toBe(true);
    expect(readRetentionConfig({ NODE_ENV: 'development' }).enabled).toBe(
      false,
    );
  });

  it('lets the flag override the default', () => {
    expect(
      readRetentionConfig({
        NODE_ENV: 'development',
        HTTP_AUDIT_PURGE_ENABLED: 'true',
      }).enabled,
    ).toBe(true);
    expect(
      readRetentionConfig({
        NODE_ENV: 'production',
        HTTP_AUDIT_PURGE_ENABLED: 'false',
      }).enabled,
    ).toBe(false);
  });

  it('defaults to 180 days and refuses a retention shorter than 30 days', () => {
    expect(readRetentionConfig({}).retentionDays).toBe(180);
    expect(
      readRetentionConfig({ HTTP_AUDIT_DB_RETENTION_DAYS: '365' })
        .retentionDays,
    ).toBe(365);
    expect(
      readRetentionConfig({ HTTP_AUDIT_DB_RETENTION_DAYS: '3' }).retentionDays,
    ).toBe(180);
    expect(
      readRetentionConfig({ HTTP_AUDIT_DB_RETENTION_DAYS: 'abc' })
        .retentionDays,
    ).toBe(180);
  });
});

describe('archiveKey', () => {
  it('is deterministic and partitioned by UTC day', () => {
    const key = archiveKey({
      occurredAt: new Date('2026-03-05T10:20:30.456Z'),
      id: 'abc',
    });

    expect(key).toBe(
      `${HTTP_AUDIT_ARCHIVE_PREFIX}/2026/03/05/2026-03-05T10-20-30-456Z_abc.jsonl.gz`,
    );
  });
});

describe('HttpAuditRetentionService', () => {
  const config = { enabled: true, retentionDays: 180 };
  let query: jest.Mock;
  let runnerQuery: jest.Mock;
  let storage: jest.Mocked<Pick<StorageService, 'putObject' | 'headObject'>>;
  let service: HttpAuditRetentionService;
  let uploaded: Buffer | undefined;

  beforeEach(() => {
    uploaded = undefined;
    runnerQuery = jest
      .fn()
      .mockImplementation(async (sql: string) =>
        sql.includes('pg_try_advisory_lock') ? [{ locked: true }] : [],
      );
    query = jest.fn();
    storage = {
      putObject: jest.fn().mockImplementation(async (_key, body: Buffer) => {
        uploaded = body;
      }),
      headObject: jest.fn().mockImplementation(async () => ({
        exists: true,
        sizeBytes: uploaded?.length,
      })),
    };
    const dataSource = {
      query,
      createQueryRunner: () => ({
        connect: jest.fn().mockResolvedValue(undefined),
        query: runnerQuery,
        release: jest.fn().mockResolvedValue(undefined),
      }),
    } as unknown as DataSource;
    service = new HttpAuditRetentionService(
      dataSource,
      storage as unknown as StorageService,
    );
  });

  function script(oldestThenRows: unknown[][]) {
    const queue = [...oldestThenRows];
    query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('DELETE')) return [[], 2];
      return queue.shift() ?? [];
    });
  }

  it('does nothing when disabled', async () => {
    const result = await service.purgeOnce(NOW, { ...config, enabled: false });

    expect(result.skipped).toBe('disabled');
    expect(query).not.toHaveBeenCalled();
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('skips when another process holds the advisory lock', async () => {
    runnerQuery.mockResolvedValueOnce([{ locked: false }]);

    const result = await service.purgeOnce(NOW, config);

    expect(result.skipped).toBe('locked');
    expect(query).not.toHaveBeenCalled();
  });

  it('archives a day to S3, verifies it, then deletes exactly those rows', async () => {
    const rows = [
      row('id-1', '2026-01-01T01:00:00Z'),
      row('id-2', '2026-01-01T02:00:00Z'),
    ];
    script([
      [{ occurred_at: rows[0].occurred_at }],
      rows,
      [], // nothing older remains
    ]);

    const result = await service.purgeOnce(NOW, config);

    expect(result).toMatchObject({ parts: 1, archivedRows: 2, deletedRows: 2 });
    const [key, body, contentType, metadata] = storage.putObject.mock.calls[0];
    expect(key).toContain(`${HTTP_AUDIT_ARCHIVE_PREFIX}/2026/01/01/`);
    expect(contentType).toBe('application/gzip');
    expect(metadata).toMatchObject({ rowcount: '2' });
    const lines = gunzipSync(body).toString().trim().split('\n');
    expect(lines.map((line) => JSON.parse(line).id)).toEqual(['id-1', 'id-2']);

    const deleteCall = query.mock.calls.find(([sql]) =>
      String(sql).startsWith('DELETE'),
    );
    expect(deleteCall?.[1]).toEqual([['id-1', 'id-2']]);
    // upload and verification happen before the delete
    const order = [
      storage.putObject.mock.invocationCallOrder[0],
      storage.headObject.mock.invocationCallOrder[0],
    ];
    const deleteOrder =
      query.mock.invocationCallOrder[query.mock.calls.indexOf(deleteCall!)];
    expect(Math.max(...order)).toBeLessThan(deleteOrder);
  });

  it('never deletes when the archive fails verification', async () => {
    script([
      [{ occurred_at: new Date('2026-01-01T01:00:00Z') }],
      [row('id-1', '2026-01-01T01:00:00Z')],
    ]);
    storage.headObject.mockResolvedValue({ exists: true, sizeBytes: 1 });

    await expect(service.purgeOnce(NOW, config)).rejects.toThrow(
      /verification failed/,
    );

    expect(
      query.mock.calls.some(([sql]) => String(sql).startsWith('DELETE')),
    ).toBe(false);
  });

  it('never deletes when the upload itself fails and still releases the lock', async () => {
    script([
      [{ occurred_at: new Date('2026-01-01T01:00:00Z') }],
      [row('id-1', '2026-01-01T01:00:00Z')],
    ]);
    storage.putObject.mockRejectedValue(new Error('AccessDenied'));

    await expect(service.purgeOnce(NOW, config)).rejects.toThrow(
      'AccessDenied',
    );

    expect(
      query.mock.calls.some(([sql]) => String(sql).startsWith('DELETE')),
    ).toBe(false);
    expect(
      runnerQuery.mock.calls.some(([sql]) =>
        String(sql).includes('pg_advisory_unlock'),
      ),
    ).toBe(true);
  });

  it('only looks at rows older than the retention cutoff', async () => {
    script([[]]);

    await service.purgeOnce(NOW, config);

    const cutoff = query.mock.calls[0][1][0] as Date;
    expect(cutoff.toISOString()).toBe(
      new Date(NOW.getTime() - 180 * 86_400_000).toISOString(),
    );
  });

  it('cron handler swallows failures so the scheduler keeps running', async () => {
    jest.spyOn(service, 'purgeOnce').mockRejectedValue(new Error('boom'));

    await expect(service.handleCron()).resolves.toBeUndefined();
  });
});
