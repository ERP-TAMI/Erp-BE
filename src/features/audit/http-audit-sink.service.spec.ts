import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HttpAuditSink,
  PRODUCTION_HTTP_AUDIT_FILE,
  resolveHttpAuditFile,
} from './http-audit-sink.service';

describe('resolveHttpAuditFile', () => {
  it('uses the shipped path in production', () => {
    expect(resolveHttpAuditFile({ NODE_ENV: 'production' }, '/app')).toBe(
      PRODUCTION_HTTP_AUDIT_FILE,
    );
  });

  it('writes under ./logs outside production', () => {
    expect(resolveHttpAuditFile({ NODE_ENV: 'development' }, '/app')).toMatch(
      /logs[\\/]http-audit\.jsonl$/,
    );
  });

  it('honours an explicit path and lets it be switched off', () => {
    expect(resolveHttpAuditFile({ HTTP_AUDIT_LOG_FILE: '/x/a.jsonl' })).toBe(
      '/x/a.jsonl',
    );
    expect(resolveHttpAuditFile({ HTTP_AUDIT_LOG_FILE: 'off' })).toBeNull();
    expect(resolveHttpAuditFile({ HTTP_AUDIT_LOG_FILE: '' })).toBeNull();
  });
});

describe('HttpAuditSink', () => {
  const previous = process.env.HTTP_AUDIT_LOG_FILE;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'http-audit-'));
  });

  afterEach(async () => {
    // let the stream release its file handle (Windows cannot delete an open file)
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (previous === undefined) delete process.env.HTTP_AUDIT_LOG_FILE;
    else process.env.HTTP_AUDIT_LOG_FILE = previous;
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  it('appends one JSON line per write and flushes on shutdown', async () => {
    const file = join(dir, 'nested', 'audit.jsonl');
    process.env.HTTP_AUDIT_LOG_FILE = file;
    const sink = new HttpAuditSink();

    sink.write(JSON.stringify({ n: 1 }));
    sink.write(JSON.stringify({ n: 2 }));
    // pino's destination opens the file asynchronously
    await new Promise((resolve) => setTimeout(resolve, 300));
    sink.onModuleDestroy();

    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.map((line) => JSON.parse(line).n)).toEqual([1, 2]);
  });

  it('is a no-op when switched off', () => {
    process.env.HTTP_AUDIT_LOG_FILE = 'off';
    const sink = new HttpAuditSink();

    expect(sink.enabled).toBe(false);
    expect(() => sink.write('{}')).not.toThrow();
  });
});
