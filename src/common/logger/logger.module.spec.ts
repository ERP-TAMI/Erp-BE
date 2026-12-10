import { generateRequestId } from './logger.module';

describe('generateRequestId', () => {
  const res = () => ({ setHeader: jest.fn() });

  it('generates a UUID when the proxy sent none, and echoes it back', () => {
    const response = res();

    const id = generateRequestId({ headers: {} }, response);

    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.setHeader).toHaveBeenCalledWith('X-Request-Id', id);
  });

  it('keeps a well-formed incoming X-Request-Id', () => {
    expect(
      generateRequestId(
        { headers: { 'x-request-id': 'abc-12345.def' } },
        res(),
      ),
    ).toBe('abc-12345.def');
  });

  it('ignores a malformed or oversized X-Request-Id', () => {
    expect(
      generateRequestId({ headers: { 'x-request-id': 'bad id!\n' } }, res()),
    ).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      generateRequestId(
        { headers: { 'x-request-id': 'a'.repeat(200) } },
        res(),
      ),
    ).toMatch(/^[0-9a-f-]{36}$/);
  });
});
