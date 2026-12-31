import { once } from 'node:events';
import express from 'express';
import request from 'supertest';
import { parseTrustProxy } from './trust-proxy.util';

describe('parseTrustProxy', () => {
  it.each([undefined, '', ' ', 'false', 'FALSE', '0'])(
    'is off for %p',
    (value) => {
      expect(parseTrustProxy(value)).toBe(false);
    },
  );

  it('accepts a number of proxies', () => {
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy(' 2 ')).toBe(2);
  });

  it('accepts addresses, ranges and named ranges', () => {
    expect(
      parseTrustProxy('loopback, 10.0.0.0/8, 192.0.2.1, 2001:db8::/32'),
    ).toEqual(['loopback', '10.0.0.0/8', '192.0.2.1', '2001:db8::/32']);
  });

  it.each(['true', '11', '-1', 'proxy.example', '10.0.0.0/33', '0.0.0.0/0'])(
    'rejects %p',
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow('TRUST_PROXY');
    },
  );
});

describe('client IP behind a proxy', () => {
  const clientIp = async (setting: string, forwardedFor: string) => {
    const app = express();
    app.set('trust proxy', parseTrustProxy(setting));
    app.get('/', (req, res) => {
      res.json({ ip: req.ip });
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const response = await request(server)
        .get('/')
        .set('X-Forwarded-For', forwardedFor);
      return (response.body as { ip: string }).ip;
    } finally {
      server.close();
    }
  };

  it('ignores X-Forwarded-For by default', async () => {
    await expect(clientIp('', '198.51.100.7')).resolves.toContain('127.0.0.1');
  });

  it('uses the address reported by the one trusted proxy', async () => {
    await expect(clientIp('1', '198.51.100.7')).resolves.toBe('198.51.100.7');
  });

  it('does not believe an address the client put in front', async () => {
    await expect(clientIp('1', '203.0.113.9, 198.51.100.7')).resolves.toBe(
      '198.51.100.7',
    );
  });
});
