export const APP_ENVIRONMENTS = ['local', 'dev', 'prod'] as const;
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

type Env = Record<string, unknown>;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Môi trường triển khai (local/dev/prod) tách biệt với NODE_ENV: cả dev và prod
 * đều chạy NODE_ENV=production, nên chỉ APP_ENV mới cho biết đang ở đâu.
 * Không đặt APP_ENV thì máy local là "local", còn NODE_ENV=production bị coi là
 * "prod" để các script nguy hiểm chặn theo hướng an toàn.
 */
export function resolveAppEnvironment(env: Env = process.env): AppEnvironment {
  const configured = text(env.APP_ENV);
  if (configured) {
    if (!(APP_ENVIRONMENTS as readonly string[]).includes(configured)) {
      throw new Error(
        `APP_ENV must be one of ${APP_ENVIRONMENTS.join(', ')}; got "${configured}".`,
      );
    }
    return configured as AppEnvironment;
  }
  return text(env.NODE_ENV) === 'production' ? 'prod' : 'local';
}

/**
 * Script ghi dữ liệu mẫu/demo không được chạy trên prod. Ngoại lệ phải nêu đích
 * danh bằng ALLOW_PROD_SCRIPT=<tên script> cho đúng một lần chạy.
 */
export function assertScriptAllowed(
  scriptName: string,
  env: Env = process.env,
): void {
  if (resolveAppEnvironment(env) !== 'prod') return;
  if (text(env.ALLOW_PROD_SCRIPT) === scriptName) return;
  throw new Error(
    `${scriptName} is blocked in the prod environment. It writes sample or test data. ` +
      `If this is truly intended, rerun once with ALLOW_PROD_SCRIPT=${scriptName}.`,
  );
}
