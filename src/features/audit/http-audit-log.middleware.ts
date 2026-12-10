import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { AuditService } from './audit.service';
import {
  redactSensitiveData,
  sanitizeActorIdentifier,
} from './redact-sensitive-data.util';
import {
  classifyHttpRequest,
  shouldSkipHttpAudit,
} from './http-audit-classifier';
import { FixedWindowCap, isImportantHttpAudit } from './http-audit-importance';
import { buildHttpAuditLine, capJson } from './http-audit-line.util';
import { HttpAuditSink } from './http-audit-sink.service';
import { RequestUser } from '../auth/jwt-payload.type';

type AuditableRequest = Request & {
  user?: RequestUser;
  id?: string | number;
};

// Body của dòng giữ trong Postgres: đủ để điều tra, không phình bảng.
const DB_BODY_MAX_CHARS = 4000;
const DEFAULT_DB_MAX_PER_MINUTE = 120;

function extractErrorMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const message = (body as Record<string, unknown>).message;
  if (typeof message === 'string') return message;
  if (Array.isArray(message)) return message.join('; ');
  return null;
}

/**
 * Registered as global middleware (see AuditModule.configure) rather than an
 * interceptor: guards run after middleware but before interceptors, so an
 * interceptor would silently skip requests rejected by JwtAuthGuard/
 * PermissionGuard (401/403). Middleware sees every request that reaches the
 * HTTP server, and `res.on('finish')` fires after guards have had a chance
 * to populate `req.user`, so the actor is still captured when available.
 *
 * Mỗi request ghi dữ liệu đi vào file JSONL (CloudWatch Logs). Chỉ sự kiện
 * quan trọng (isImportantHttpAudit) mới ghi thêm vào Postgres để truy vấn.
 */
@Injectable()
export class HttpAuditLogMiddleware implements NestMiddleware {
  private readonly logger = new Logger(HttpAuditLogMiddleware.name);
  private readonly dbCap = new FixedWindowCap(
    Number(process.env.HTTP_AUDIT_DB_MAX_PER_MINUTE) > 0
      ? Number(process.env.HTTP_AUDIT_DB_MAX_PER_MINUTE)
      : DEFAULT_DB_MAX_PER_MINUTE,
  );
  private droppedFromDb = 0;

  constructor(
    private readonly auditService: AuditService,
    private readonly sink: HttpAuditSink,
  ) {}

  use(req: AuditableRequest, res: Response, next: NextFunction): void {
    // Chỉ ghi thao tác làm đổi dữ liệu — GET/refresh/presign/validate không có
    // giá trị điều tra mà chiếm phần lớn khối lượng (xem shouldSkipHttpAudit).
    if (shouldSkipHttpAudit(req.method, req.originalUrl ?? req.url)) {
      next();
      return;
    }

    const startedAt = Date.now();
    let capturedBody: unknown;
    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      capturedBody = body;
      return originalJson(body);
    };

    res.on('finish', () => {
      try {
        this.record(req, res, startedAt, capturedBody);
      } catch (error) {
        this.logger.error(
          `Failed to build http audit record for [${req.method}] ${req.originalUrl ?? req.url}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    });

    next();
  }

  private record(
    req: AuditableRequest,
    res: Response,
    startedAt: number,
    capturedBody: unknown,
  ): void {
    const durationMs = Date.now() - startedAt;
    const actorIdentifier =
      req.user?.email ??
      sanitizeActorIdentifier(
        (req.body as { email?: unknown } | undefined)?.email,
      );
    const path = req.originalUrl ?? req.url;
    const statusCode = res.statusCode ?? null;
    const classified = classifyHttpRequest(req.method, path, statusCode);
    const resourceType = classified.resource?.type ?? null;
    const resourceId = classified.resource?.id ?? null;
    const queryParams = redactSensitiveData(req.query) as Record<
      string,
      unknown
    > | null;
    const requestBody = redactSensitiveData(req.body);
    const errorMessage =
      res.statusCode >= 400 ? extractErrorMessage(capturedBody) : null;
    const requestId = req.id ? String(req.id) : null;
    const important = isImportantHttpAudit({
      action: classified.action,
      resourceType,
    });

    this.sink.write(
      buildHttpAuditLine({
        ts: new Date(startedAt).toISOString(),
        type: 'http_audit',
        method: req.method,
        path,
        statusCode,
        durationMs,
        actorUserId: req.user?.id ?? null,
        actorIdentifier,
        actorRole: req.user?.roleCode ?? null,
        ip: req.ip ?? null,
        userAgent: req.headers['user-agent'] ?? null,
        requestId,
        action: classified.action,
        resourceType,
        resourceId,
        query: queryParams,
        body: requestBody,
        error: errorMessage,
        important,
      }).line,
    );

    if (!important) return;
    if (!this.dbCap.tryAcquire()) {
      this.droppedFromDb += 1;
      if (this.droppedFromDb === 1 || this.droppedFromDb % 100 === 0) {
        this.logger.warn(
          `Http audit DB cap reached; ${this.droppedFromDb} important events kept only in the log file`,
        );
      }
      return;
    }

    void this.auditService
      .recordHttpRequest({
        occurredAt: new Date(startedAt),
        method: req.method,
        path,
        statusCode,
        action: classified.action,
        resourceType,
        resourceId,
        durationMs,
        actorUserId: req.user?.id ?? null,
        actorIdentifier,
        actorRole: req.user?.roleCode ?? null,
        ipAddress: req.ip ?? null,
        userAgent: req.headers['user-agent'] ?? null,
        requestId,
        queryParams,
        requestBody: capJson(requestBody, DB_BODY_MAX_CHARS) as Record<
          string,
          unknown
        > | null,
        errorMessage,
      })
      .catch((error: Error) => {
        this.logger.error(
          `Failed to persist http audit log for [${req.method}] ${path}`,
          error.stack,
        );
      });
  }
}
