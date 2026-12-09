import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.interface';

export const HTTP_AUDIT_ARCHIVE_PREFIX = 'audit-archive/http_audit_logs';
export const DEFAULT_HTTP_AUDIT_RETENTION_DAYS = 180;
export const MIN_HTTP_AUDIT_RETENTION_DAYS = 30;
const PART_ROWS = 20_000;
const DELETE_CHUNK = 1000;
const MAX_PARTS_PER_RUN = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
// Khoá advisory của Postgres: chỉ một tiến trình được dọn tại một thời điểm.
const ADVISORY_LOCK_KEY = 7_340_129;

export interface PurgeResult {
  skipped?: 'disabled' | 'locked';
  parts: number;
  archivedRows: number;
  deletedRows: number;
  cutoff?: string;
}

export interface RetentionConfig {
  enabled: boolean;
  retentionDays: number;
}

export function readRetentionConfig(
  env: NodeJS.ProcessEnv = process.env,
): RetentionConfig {
  const days = Number(env.HTTP_AUDIT_DB_RETENTION_DAYS);
  const retentionDays =
    Number.isInteger(days) && days >= MIN_HTTP_AUDIT_RETENTION_DAYS
      ? days
      : DEFAULT_HTTP_AUDIT_RETENTION_DAYS;
  const flag = env.HTTP_AUDIT_PURGE_ENABLED?.trim().toLowerCase();
  const enabled =
    flag === undefined || flag === ''
      ? env.NODE_ENV === 'production'
      : flag === 'true';
  return { enabled, retentionDays };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function archiveKey(first: { occurredAt: Date; id: string }): string {
  const d = first.occurredAt;
  const day = `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}`;
  const stamp = d.toISOString().replace(/[:.]/g, '-');
  return `${HTTP_AUDIT_ARCHIVE_PREFIX}/${day}/${stamp}_${first.id}.jsonl.gz`;
}

/**
 * Dọn bảng http_audit_logs theo thời hạn giữ. Quy tắc an toàn: một lô dòng chỉ
 * bị xoá sau khi đã được lưu thành file gzip JSONL trên S3 và đã kiểm tra lại
 * kích thước. Lỗi ở bất kỳ bước nào thì dừng, không xoá gì thêm, và lần chạy
 * sau thử lại đúng lô đó (cùng khoá đối tượng, ghi đè an toàn vì bucket có
 * versioning).
 */
@Injectable()
export class HttpAuditRetentionService {
  private readonly logger = new Logger(HttpAuditRetentionService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  @Cron('15 3 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  async handleCron(): Promise<void> {
    try {
      await this.purgeOnce();
    } catch (error) {
      this.logger.error(
        `Http audit purge failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  async purgeOnce(
    now = new Date(),
    config = readRetentionConfig(),
  ): Promise<PurgeResult> {
    if (!config.enabled) {
      return { skipped: 'disabled', parts: 0, archivedRows: 0, deletedRows: 0 };
    }
    const cutoff = new Date(now.getTime() - config.retentionDays * DAY_MS);
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const [lock] = await runner.query(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [ADVISORY_LOCK_KEY],
      );
      if (!lock?.locked) {
        return { skipped: 'locked', parts: 0, archivedRows: 0, deletedRows: 0 };
      }
      try {
        const result = await this.purgeBefore(cutoff);
        this.logger.log(
          JSON.stringify({ event: 'http_audit_purge', ...result }),
        );
        return result;
      } finally {
        await runner
          .query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY])
          .catch(() => undefined);
      }
    } finally {
      await runner.release();
    }
  }

  private async purgeBefore(cutoff: Date): Promise<PurgeResult> {
    const result: PurgeResult = {
      parts: 0,
      archivedRows: 0,
      deletedRows: 0,
      cutoff: cutoff.toISOString(),
    };
    while (result.parts < MAX_PARTS_PER_RUN) {
      const oldest = await this.dataSource.query(
        `SELECT occurred_at FROM http_audit_logs
          WHERE occurred_at < $1
          ORDER BY occurred_at ASC, id ASC LIMIT 1`,
        [cutoff],
      );
      if (oldest.length === 0) break;

      const first = new Date(oldest[0].occurred_at);
      const dayStart = Date.UTC(
        first.getUTCFullYear(),
        first.getUTCMonth(),
        first.getUTCDate(),
      );
      const windowEnd = new Date(Math.min(dayStart + DAY_MS, cutoff.getTime()));
      const rows: Array<Record<string, unknown> & { id: string }> =
        await this.dataSource.query(
          `SELECT * FROM http_audit_logs
            WHERE occurred_at >= $1 AND occurred_at < $2
            ORDER BY occurred_at ASC, id ASC LIMIT $3`,
          [new Date(dayStart), windowEnd, PART_ROWS],
        );
      if (rows.length === 0) break;

      await this.archive(rows);
      const deleted = await this.deleteRows(rows.map((row) => row.id));
      result.parts += 1;
      result.archivedRows += rows.length;
      result.deletedRows += deleted;
    }
    return result;
  }

  private async archive(
    rows: Array<Record<string, unknown> & { id: string }>,
  ): Promise<void> {
    const body = gzipSync(
      Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n') + '\n'),
    );
    const firstRow = rows[0];
    const lastRow = rows[rows.length - 1];
    const key = archiveKey({
      occurredAt: new Date(firstRow.occurred_at as string | Date),
      id: firstRow.id,
    });
    await this.storage.putObject(key, body, 'application/gzip', {
      rowcount: String(rows.length),
      sha256: createHash('sha256').update(body).digest('hex'),
      minoccurredat: new Date(
        firstRow.occurred_at as string | Date,
      ).toISOString(),
      maxoccurredat: new Date(
        lastRow.occurred_at as string | Date,
      ).toISOString(),
    });
    const head = await this.storage.headObject(key);
    if (!head.exists || head.sizeBytes !== body.length) {
      throw new Error(
        `Archive verification failed for ${key}: expected ${body.length} bytes, got ${head.exists ? head.sizeBytes : 'missing'}`,
      );
    }
  }

  private async deleteRows(ids: string[]): Promise<number> {
    let deleted = 0;
    for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
      const chunk = ids.slice(i, i + DELETE_CHUNK);
      const outcome = await this.dataSource.query(
        'DELETE FROM http_audit_logs WHERE id = ANY($1::uuid[])',
        [chunk],
      );
      deleted += Array.isArray(outcome)
        ? (outcome[1] ?? chunk.length)
        : chunk.length;
    }
    return deleted;
  }
}
