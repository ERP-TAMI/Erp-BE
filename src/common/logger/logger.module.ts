import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Global, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { destination, multistream } from 'pino';

const logsDirectory = join(process.cwd(), 'logs');
const isProduction = process.env.NODE_ENV === 'production';
if (!isProduction) mkdirSync(logsDirectory, { recursive: true });

// Counter mặc định của pino-http lặp lại sau mỗi lần restart nên không dùng để
// đối chiếu log. Nhận X-Request-Id hợp lệ từ Nginx/CloudFront, nếu không thì sinh UUID.
const REQUEST_ID_RE = /^[\w.-]{8,100}$/;
export function generateRequestId(
  req: { headers: Record<string, string | string[] | undefined> },
  res: { setHeader(name: string, value: string): unknown },
): string {
  const incoming = req.headers['x-request-id'];
  const id =
    typeof incoming === 'string' && REQUEST_ID_RE.test(incoming)
      ? incoming
      : randomUUID();
  res.setHeader('X-Request-Id', id);
  return id;
}

@Global()
@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        genReqId: generateRequestId,
        stream: isProduction
          ? process.stdout
          : multistream([
              { stream: process.stdout },
              {
                stream: destination({
                  dest: join(logsDirectory, 'app.log'),
                  mkdir: true,
                  sync: false,
                }),
              },
            ]),
        redact: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-origin-verify"]',
          'req.body.password',
          'req.body.token',
          'res.headers["set-cookie"]',
        ],
      },
    }),
  ],
  exports: [LoggerModule],
})
export class AppLoggerModule {}
