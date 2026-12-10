import { resolveAppEnvironment } from './app-environment';

type Environment = Record<string, unknown>;

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

const MIN_PROD_JWT_SECRET_LENGTH = 32;

function assertProdSafety(environment: Environment): void {
  const secret = String(environment.JWT_SECRET ?? '');
  if (
    secret.length < MIN_PROD_JWT_SECRET_LENGTH ||
    secret.startsWith('change-me')
  ) {
    throw new Error(
      `JWT_SECRET must be a real secret of at least ${MIN_PROD_JWT_SECRET_LENGTH} characters in prod.`,
    );
  }
  if (!String(environment.FRONTEND_URL).startsWith('https://')) {
    throw new Error('FRONTEND_URL must use https:// in prod.');
  }
  if (hasText(environment.AWS_S3_ENDPOINT)) {
    throw new Error(
      'AWS_S3_ENDPOINT (a local S3 emulator) must not be set in prod.',
    );
  }
  if (hasText(environment.SEED_TEST_ACCOUNT_PASSWORD)) {
    throw new Error(
      'SEED_TEST_ACCOUNT_PASSWORD must not be set in prod: test accounts are never seeded there.',
    );
  }
}

export function validateEnvironment(environment: Environment): Environment {
  // Giá trị APP_ENV sai bị từ chối ở mọi môi trường.
  const appEnvironment = hasText(environment.APP_ENV)
    ? resolveAppEnvironment(environment)
    : null;
  if (environment.NODE_ENV !== 'production') return environment;

  if (appEnvironment !== 'dev' && appEnvironment !== 'prod') {
    throw new Error(
      'APP_ENV must be set to "dev" or "prod" when NODE_ENV=production.',
    );
  }

  const missing: string[] = [];
  if (!hasText(environment.MAIL_HOST)) missing.push('MAIL_HOST');
  if (!hasText(environment.MAIL_PORT)) missing.push('MAIL_PORT');
  if (!hasText(environment.MAIL_USERNAME) && !hasText(environment.MAIL_USER)) {
    missing.push('MAIL_USERNAME or MAIL_USER');
  }
  if (!hasText(environment.MAIL_PASSWORD) && !hasText(environment.MAIL_PASS)) {
    missing.push('MAIL_PASSWORD or MAIL_PASS');
  }
  if (!hasText(environment.FRONTEND_URL)) missing.push('FRONTEND_URL');

  const port = Number(environment.MAIL_PORT);
  if (
    hasText(environment.MAIL_PORT) &&
    (!Number.isInteger(port) || port <= 0)
  ) {
    throw new Error('MAIL_PORT must be a positive integer in production.');
  }
  if (hasText(environment.FRONTEND_URL)) {
    try {
      new URL(String(environment.FRONTEND_URL));
    } catch {
      throw new Error(
        'FRONTEND_URL must be a valid absolute URL in production.',
      );
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required production mail configuration: ${missing.join(', ')}`,
    );
  }
  if (appEnvironment === 'prod') assertProdSafety(environment);
  return environment;
}
