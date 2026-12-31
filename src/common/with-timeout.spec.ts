import { withTimeout } from './with-timeout';

describe('withTimeout', () => {
  it('passes the result or the error on', async () => {
    await expect(withTimeout(Promise.resolve(1), 50)).resolves.toBe(1);
    await expect(
      withTimeout(Promise.reject(new Error('failed')), 50),
    ).rejects.toThrow('failed');
  });

  it('rejects when the work takes too long, also if it fails later', async () => {
    let fail = (error: Error) => void error;
    const work = new Promise<never>((_, reject) => (fail = reject));
    await expect(withTimeout(work, 10)).rejects.toThrow('No answer within');
    fail(new Error('too late'));
    await new Promise((done) => setTimeout(done, 10));
  });

  it('leaves no timer behind when it is given a plain value', async () => {
    const clear = jest.spyOn(global, 'clearTimeout');
    await expect(
      withTimeout(undefined as unknown as Promise<void>, 60_000),
    ).resolves.toBeUndefined();
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
  });
});
