import {
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { HttpExceptionFilter } from './http-exception.filter';

function run(exception: unknown) {
  const json = jest.fn();
  const response = {
    headersSent: false,
    status: jest.fn().mockReturnValue({ json }),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'POST', url: '/auth/login' }),
    }),
  } as unknown as ArgumentsHost;
  new HttpExceptionFilter().catch(exception, host);
  return { status: response.status, body: json.mock.calls[0][0] };
}

describe('HttpExceptionFilter', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  it('maps throttling to TOO_MANY_REQUESTS with a user-facing message', () => {
    const { status, body } = run(new ThrottlerException());

    expect(status).toHaveBeenCalledWith(HttpStatus.TOO_MANY_REQUESTS);
    expect(body.code).toBe('TOO_MANY_REQUESTS');
    expect(body.message).toContain('thao tác quá nhanh');
  });

  it('keeps an explicit business code and message for other statuses', () => {
    const { body } = run(
      new HttpException(
        { code: 'ACCOUNT_TEMPORARILY_LOCKED', message: 'Tài khoản bị khóa' },
        HttpStatus.FORBIDDEN,
      ),
    );

    expect(body.code).toBe('ACCOUNT_TEMPORARILY_LOCKED');
    expect(body.message).toBe('Tài khoản bị khóa');
  });
});
