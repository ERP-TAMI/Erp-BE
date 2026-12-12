import { EventEmitter } from 'node:events';
import { HttpAuditLogMiddleware } from './http-audit-log.middleware';
import { AuditService } from './audit.service';
import { HttpAuditSink } from './http-audit-sink.service';

function buildResponse(statusCode: number) {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    statusCode,
    json: jest.fn((body: unknown) => body),
  }) as unknown as import('express').Response;
}

function buildRequest(overrides: Record<string, unknown> = {}) {
  return {
    method: 'PATCH',
    originalUrl: '/styles/style-1',
    url: '/styles/style-1',
    query: {},
    body: { styleName: 'Áo mới' },
    headers: { 'user-agent': 'jest' },
    ip: '127.0.0.1',
    id: 'req-1',
    user: { id: 'user-1', email: 'sa@tami.test', roleCode: 'SA' },
    ...overrides,
  };
}

async function finish(
  middleware: HttpAuditLogMiddleware,
  request: unknown,
  response: import('express').Response,
  jsonBody?: unknown,
) {
  const next = jest.fn();
  middleware.use(request as any, response, next);
  expect(next).toHaveBeenCalled();
  if (jsonBody !== undefined) {
    (response as unknown as { json: (b: unknown) => unknown }).json(jsonBody);
  }
  response.emit('finish');
  await Promise.resolve();
  await Promise.resolve();
}

describe('HttpAuditLogMiddleware', () => {
  let auditService: jest.Mocked<AuditService>;
  let sink: { write: jest.Mock };
  let middleware: HttpAuditLogMiddleware;

  const lines = () =>
    sink.write.mock.calls.map(([line]) => JSON.parse(line as string));

  beforeEach(() => {
    auditService = {
      recordHttpRequest: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<AuditService>;
    sink = { write: jest.fn() };
    middleware = new HttpAuditLogMiddleware(
      auditService,
      sink as unknown as HttpAuditSink,
    );
  });

  it('logs an ordinary business change to the file only, not Postgres', async () => {
    await finish(middleware, buildRequest(), buildResponse(200));

    expect(auditService.recordHttpRequest).not.toHaveBeenCalled();
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({
      type: 'http_audit',
      method: 'PATCH',
      path: '/styles/style-1',
      statusCode: 200,
      actorUserId: 'user-1',
      actorRole: 'SA',
      action: 'update',
      requestId: 'req-1',
      important: false,
      error: null,
    });
  });

  it('also keeps an important event in Postgres', async () => {
    const request = buildRequest({
      method: 'PATCH',
      originalUrl: '/users/22222222-2222-4222-8222-222222222222/account-status',
      url: '/users/22222222-2222-4222-8222-222222222222/account-status',
      body: { accountStatus: 'locked' },
    });

    await finish(middleware, request, buildResponse(200));

    expect(lines()[0]).toMatchObject({
      important: true,
      resourceType: 'users',
    });
    expect(auditService.recordHttpRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PATCH',
        statusCode: 200,
        actorUserId: 'user-1',
        resourceType: 'users',
      }),
    );
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])(
    'does not record a %s request — read-only traffic dwarfs mutations and adds no investigative value',
    async (method) => {
      const request = buildRequest({
        method,
        originalUrl: '/styles?page=1',
        url: '/styles?page=1',
        query: { page: '1' },
      });

      await finish(middleware, request, buildResponse(200));

      expect(sink.write).not.toHaveBeenCalled();
      expect(auditService.recordHttpRequest).not.toHaveBeenCalled();
    },
  );

  it('captures the error message and redacts the password on a failed login', async () => {
    const request = buildRequest({
      method: 'POST',
      originalUrl: '/auth/login',
      url: '/auth/login',
      body: { email: 'sa@tami.test', password: 'secret' },
      headers: {},
      id: 'req-2',
      user: undefined,
    });

    await finish(middleware, request, buildResponse(401), {
      code: 'INVALID_CREDENTIALS',
      message: 'Email hoặc mật khẩu không đúng.',
    });

    expect(auditService.recordHttpRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/auth/login',
        statusCode: 401,
        actorUserId: null,
        actorIdentifier: 'sa@tami.test',
        requestBody: expect.objectContaining({ password: '[REDACTED]' }),
        errorMessage: 'Email hoặc mật khẩu không đúng.',
      }),
    );
    expect(lines()[0]).toMatchObject({
      action: 'login_failed',
      important: true,
      body: { email: 'sa@tami.test', password: '[REDACTED]' },
      error: 'Email hoặc mật khẩu không đúng.',
    });
    expect(sink.write.mock.calls[0][0]).not.toContain('secret');
  });

  it('does not let a password typed into the email field reach any log', async () => {
    const request = buildRequest({
      method: 'POST',
      originalUrl: '/auth/login',
      url: '/auth/login',
      body: { email: 'Hunter2-not-an-email', password: 'x' },
      user: undefined,
    });

    await finish(middleware, request, buildResponse(401));

    expect(lines()[0].actorIdentifier).toBe('[REDACTED]');
    expect(auditService.recordHttpRequest).toHaveBeenCalledWith(
      expect.objectContaining({ actorIdentifier: '[REDACTED]' }),
    );
  });

  it('keeps important events in the file when the Postgres cap is reached', async () => {
    process.env.HTTP_AUDIT_DB_MAX_PER_MINUTE = '1';
    const capped = new HttpAuditLogMiddleware(
      auditService,
      sink as unknown as HttpAuditSink,
    );
    delete process.env.HTTP_AUDIT_DB_MAX_PER_MINUTE;
    const login = () =>
      buildRequest({
        method: 'POST',
        originalUrl: '/auth/login',
        url: '/auth/login',
        body: { email: 'a@b.co', password: 'x' },
        user: undefined,
      });

    await finish(capped, login(), buildResponse(401));
    await finish(capped, login(), buildResponse(401));

    expect(sink.write).toHaveBeenCalledTimes(2);
    expect(auditService.recordHttpRequest).toHaveBeenCalledTimes(1);
  });

  it('survives a failing Postgres write without throwing', async () => {
    auditService.recordHttpRequest.mockRejectedValue(new Error('pool timeout'));
    const request = buildRequest({
      method: 'POST',
      originalUrl: '/auth/logout',
      url: '/auth/logout',
    });

    await expect(
      finish(middleware, request, buildResponse(200)),
    ).resolves.toBeUndefined();
    await Promise.resolve();

    expect(sink.write).toHaveBeenCalledTimes(1);
  });
});
