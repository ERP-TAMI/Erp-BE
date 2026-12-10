import {
  redactSensitiveData,
  sanitizeActorIdentifier,
} from './redact-sensitive-data.util';

describe('redactSensitiveData', () => {
  it('redacts known sensitive keys regardless of casing', () => {
    const result = redactSensitiveData({
      email: 'user@example.com',
      password: 'secret',
      Token: 'jwt-value',
      nested: { refreshToken: 'refresh-value', keep: 'kept' },
    });

    expect(result).toEqual({
      email: 'user@example.com',
      password: '[REDACTED]',
      Token: '[REDACTED]',
      nested: { refreshToken: '[REDACTED]', keep: 'kept' },
    });
  });

  it('redacts sensitive keys inside arrays', () => {
    const result = redactSensitiveData([{ password: 'secret' }, { id: 1 }]);

    expect(result).toEqual([{ password: '[REDACTED]' }, { id: 1 }]);
  });

  it('strips the signed query string from presigned S3 URLs anywhere in the payload', () => {
    const signed =
      'https://bucket.s3.amazonaws.com/styles/a/img.png?X-Amz-Credential=AKIA_FAKE&X-Amz-Signature=deadbeef';
    const result = redactSensitiveData({
      section1ImageUrl: signed,
      sizeData: [{ imageUrl: signed }],
    });

    expect(result).toEqual({
      section1ImageUrl: 'https://bucket.s3.amazonaws.com/styles/a/img.png',
      sizeData: [
        { imageUrl: 'https://bucket.s3.amazonaws.com/styles/a/img.png' },
      ],
    });
  });

  it('passes through primitives and null/undefined untouched', () => {
    expect(redactSensitiveData(null)).toBeNull();
    expect(redactSensitiveData(undefined)).toBeUndefined();
    expect(redactSensitiveData('plain')).toBe('plain');
    expect(redactSensitiveData(42)).toBe(42);
  });
});

describe('redactSensitiveData keyword matching', () => {
  it.each([
    'resetToken',
    'setupToken',
    'clientSecret',
    'apiKey',
    'api_key',
    'X-Amz-Signature',
    'cookie',
    'passwd',
    'otp',
    'privateKey',
    'Authorization',
  ])('redacts %s', (key) => {
    expect(redactSensitiveData({ [key]: 'value' })).toEqual({
      [key]: '[REDACTED]',
    });
  });

  it.each(['email', 'styleName', 'passThrough', 'footprint', 'description'])(
    'keeps %s',
    (key) => {
      expect(redactSensitiveData({ [key]: 'value' })).toEqual({
        [key]: 'value',
      });
    },
  );
});

describe('sanitizeActorIdentifier', () => {
  it('keeps an email-looking value', () => {
    expect(sanitizeActorIdentifier('sa@tami.test')).toBe('sa@tami.test');
  });

  it('hides a password typed into the email field', () => {
    expect(sanitizeActorIdentifier('MyP@ssw0rd!')).toBe('[REDACTED]');
    expect(sanitizeActorIdentifier('has space@x.com')).toBe('[REDACTED]');
  });

  it('returns null for missing or non-string values', () => {
    expect(sanitizeActorIdentifier(undefined)).toBeNull();
    expect(sanitizeActorIdentifier('')).toBeNull();
    expect(sanitizeActorIdentifier({ a: 1 })).toBeNull();
  });
});
