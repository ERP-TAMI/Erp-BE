import { validateEnvironment } from './environment.validation';

describe('validateEnvironment', () => {
  it('fails fast when production SMTP configuration is incomplete', () => {
    expect(() =>
      validateEnvironment({
        NODE_ENV: 'production',
        APP_ENV: 'dev',
        MAIL_HOST: 'smtp.gmail.com',
      }),
    ).toThrow('Missing required production mail configuration');
  });

  it('accepts complete production SMTP configuration including legacy aliases', () => {
    const environment = {
      NODE_ENV: 'production',
      APP_ENV: 'dev',
      MAIL_HOST: 'smtp.gmail.com',
      MAIL_PORT: '587',
      MAIL_USER: 'sender@example.test',
      MAIL_PASS: 'secret',
      FRONTEND_URL: 'https://erp.example.test',
    };

    expect(validateEnvironment(environment)).toBe(environment);
  });

  it('allows development to boot without SMTP configuration', () => {
    const environment = { NODE_ENV: 'development' };
    expect(validateEnvironment(environment)).toBe(environment);
  });

  describe('deployment environment (APP_ENV)', () => {
    const mail = {
      NODE_ENV: 'production',
      MAIL_HOST: 'smtp.gmail.com',
      MAIL_PORT: '587',
      MAIL_USER: 'sender@example.test',
      MAIL_PASS: 'secret',
      FRONTEND_URL: 'https://erp.example.test',
    };
    const prod = {
      ...mail,
      APP_ENV: 'prod',
      JWT_SECRET: 'a-real-secret-that-is-at-least-32-chars',
    };

    it('requires APP_ENV when running as production', () => {
      expect(() => validateEnvironment(mail)).toThrow('APP_ENV must be set');
      expect(() => validateEnvironment({ ...mail, APP_ENV: 'local' })).toThrow(
        'APP_ENV must be set',
      );
    });

    it('rejects an unknown APP_ENV everywhere', () => {
      expect(() =>
        validateEnvironment({ NODE_ENV: 'development', APP_ENV: 'staging' }),
      ).toThrow('APP_ENV must be one of');
    });

    it('accepts a valid dev deployment without prod-only checks', () => {
      const environment = { ...mail, APP_ENV: 'dev', JWT_SECRET: 'x' };
      expect(validateEnvironment(environment)).toBe(environment);
    });

    it('accepts a valid prod deployment', () => {
      expect(validateEnvironment(prod)).toBe(prod);
    });

    it.each([
      ['a weak JWT secret', { JWT_SECRET: 'short' }, 'JWT_SECRET'],
      [
        'the placeholder JWT secret',
        { JWT_SECRET: 'change-me-in-local-env-change-me-in-local' },
        'JWT_SECRET',
      ],
      [
        'a non-https frontend',
        { FRONTEND_URL: 'http://erp.example.test' },
        'https',
      ],
      [
        'a local S3 emulator',
        { AWS_S3_ENDPOINT: 'http://localhost:4566' },
        'AWS_S3_ENDPOINT',
      ],
      [
        'a test account password',
        { SEED_TEST_ACCOUNT_PASSWORD: 'x' },
        'SEED_TEST_ACCOUNT_PASSWORD',
      ],
    ])('refuses prod with %s', (_label, override, message) => {
      expect(() => validateEnvironment({ ...prod, ...override })).toThrow(
        message,
      );
    });
  });
});
