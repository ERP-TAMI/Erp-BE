import { assertScriptAllowed, resolveAppEnvironment } from './app-environment';

describe('resolveAppEnvironment', () => {
  it('uses APP_ENV when valid', () => {
    expect(resolveAppEnvironment({ APP_ENV: 'dev' })).toBe('dev');
    expect(resolveAppEnvironment({ APP_ENV: ' prod ' })).toBe('prod');
  });

  it('rejects an unknown value', () => {
    expect(() => resolveAppEnvironment({ APP_ENV: 'qa' })).toThrow(
      'APP_ENV must be one of',
    );
  });

  it('defaults to local, and to prod (fail-safe) when NODE_ENV=production', () => {
    expect(resolveAppEnvironment({})).toBe('local');
    expect(resolveAppEnvironment({ NODE_ENV: 'development' })).toBe('local');
    expect(resolveAppEnvironment({ NODE_ENV: 'production' })).toBe('prod');
  });
});

describe('assertScriptAllowed', () => {
  it.each(['local', 'dev'])('allows sample-data scripts on %s', (appEnv) => {
    expect(() =>
      assertScriptAllowed('seed:po-demo', { APP_ENV: appEnv }),
    ).not.toThrow();
  });

  it('blocks them on prod, including an unset APP_ENV with NODE_ENV=production', () => {
    expect(() =>
      assertScriptAllowed('seed:po-demo', { APP_ENV: 'prod' }),
    ).toThrow('blocked in the prod environment');
    expect(() =>
      assertScriptAllowed('seed:po-demo', { NODE_ENV: 'production' }),
    ).toThrow('blocked');
  });

  it('allows a prod run only when the exact script is named', () => {
    const env = { APP_ENV: 'prod', ALLOW_PROD_SCRIPT: 'seed:po-demo' };

    expect(() => assertScriptAllowed('seed:po-demo', env)).not.toThrow();
    expect(() => assertScriptAllowed('seed:auth', env)).toThrow('blocked');
  });
});
