import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { brevoMailer, parseFrom } from '../src/lib/mailer';

let server: http.Server;
let url = '';
const received: { headers: http.IncomingHttpHeaders; body: any }[] = [];
let status = 201;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: JSON.parse(data) });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status < 300 ? '{"messageId":"<abc@brevo>"}' : '{"code":"unauthorized","message":"Key not found"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v3/smtp/email`;
});
afterAll(() => server.close());

describe('Brevo mailer', () => {
  it('parses MAIL_FROM', () => {
    expect(parseFrom('Broken <no-reply@acme.com>')).toEqual({ name: 'Broken', email: 'no-reply@acme.com' });
    expect(parseFrom('"Acme Chat" <hi@acme.com>')).toEqual({ name: 'Acme Chat', email: 'hi@acme.com' });
    expect(parseFrom('hi@acme.com')).toEqual({ email: 'hi@acme.com' });
  });

  it('sends the documented Brevo request', async () => {
    const m = brevoMailer('test-key', 'Broken <no-reply@acme.com>', url);
    await m.send({ to: 'ada@acme.com', subject: 'Hello', text: 'plain', html: '<p>html</p>' });
    const r = received.at(-1)!;
    expect(r.headers['api-key']).toBe('test-key');
    expect(r.headers['content-type']).toBe('application/json');
    expect(r.body).toEqual({
      sender: { name: 'Broken', email: 'no-reply@acme.com' },
      to: [{ email: 'ada@acme.com' }],
      subject: 'Hello',
      textContent: 'plain',
      htmlContent: '<p>html</p>',
    });
  });

  it('surfaces Brevo errors without leaking the key', async () => {
    status = 401;
    const m = brevoMailer('secret-key-123', 'no-reply@acme.com', url);
    const err = await m.send({ to: 'a@b.co', subject: 's', text: 't' }).catch((e) => e);
    expect(err.message).toMatch(/HTTP 401/);
    expect(err.message).not.toMatch(/secret-key-123/);
    status = 201;
  });
});
