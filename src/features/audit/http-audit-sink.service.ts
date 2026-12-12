import { join } from 'node:path';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { destination } from 'pino';

interface LineStream {
  write(line: string): unknown;
  flushSync?(): void;
  end?(): void;
  on?(event: string, listener: (error: Error) => void): unknown;
}

export const PRODUCTION_HTTP_AUDIT_FILE = '/var/log/tami-erp/http-audit.jsonl';

export function resolveHttpAuditFile(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): string | null {
  const configured = env.HTTP_AUDIT_LOG_FILE;
  if (configured !== undefined) {
    const value = configured.trim();
    return value === '' || value.toLowerCase() === 'off' ? null : value;
  }
  return env.NODE_ENV === 'production'
    ? PRODUCTION_HTTP_AUDIT_FILE
    : join(cwd, 'logs', 'http-audit.jsonl');
}

/**
 * Ghi mỗi request ghi dữ liệu thành một dòng JSON vào file; CloudWatch agent
 * trên EC2 tail file này. Ghi bất đồng bộ nên không chặn event loop và không
 * dùng connection DB. Nếu không mở được file (thiếu thư mục/quyền), chuyển
 * sang stdout để dòng log vẫn đi vào nhóm log của container thay vì mất.
 */
@Injectable()
export class HttpAuditSink implements OnModuleDestroy {
  private readonly logger = new Logger(HttpAuditSink.name);
  private stream: LineStream | null;
  private fellBackToStdout = false;

  constructor() {
    const file = resolveHttpAuditFile();
    this.stream = file ? this.open(file) : null;
  }

  get enabled(): boolean {
    return this.stream !== null;
  }

  write(line: string): void {
    if (!this.stream) return;
    try {
      this.stream.write(`${line}\n`);
    } catch (error) {
      this.logger.error(
        `Cannot write http audit line: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  onModuleDestroy(): void {
    try {
      this.stream?.flushSync?.();
      this.stream?.end?.();
    } catch {
      // Shutting down: nothing useful left to do with a flush error.
    }
  }

  private open(file: string): LineStream {
    const stream = destination({ dest: file, mkdir: true, sync: false });
    stream.on('error', (error: Error) => {
      if (this.fellBackToStdout) return;
      this.fellBackToStdout = true;
      this.logger.error(
        `Http audit file ${file} is not writable (${error.message}); falling back to stdout`,
      );
      this.stream = process.stdout;
    });
    return stream as unknown as LineStream;
  }
}
