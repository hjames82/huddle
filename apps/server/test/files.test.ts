import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { pool } from '../src/db';
import { setup, signup, workspaceWith } from './helpers';

let app: FastifyInstance;
beforeAll(async () => { app = await setup(); });
afterAll(async () => { await app.close(); await pool.end(); });

function multipart(name: string, type: string, content: string) {
  const boundary = '----huddletest';
  const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

describe('files', () => {
  it('uploads, attaches, and enforces access + size limits', async () => {
    const a = await signup(app, 'a@f.test');
    const b = await signup(app, 'b@f.test');
    const out = await signup(app, 'o@f.test');
    const w = await workspaceWith(app, a, [b]);
    await workspaceWith(app, out);
    const mp = multipart('note.txt', 'text/plain', 'hello file');
    const up = await app.inject({ method: 'POST', url: `/api/w/${w}/files`, ...mp, headers: { ...mp.headers, authorization: `Bearer ${a.token}` } });
    expect(up.statusCode).toBe(200);
    const att = up.json().attachment;
    // b can't fetch an unattached upload
    expect((await app.inject({ url: `${att.url}`, headers: { authorization: `Bearer ${b.token}` } })).statusCode).toBe(404);
    const gen = (await a.ok('GET', `/w/${w}/channels`)).channels.find((c: any) => c.name === 'general');
    // b can't attach a's upload
    expect((await b.req('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'x', attachmentIds: [att.id] })).status).toBe(400);
    const { message } = await a.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: '', attachmentIds: [att.id] });
    expect(message.attachments[0].filename).toBe('note.txt');
    const dl = await app.inject({ url: `${att.url}`, headers: { authorization: `Bearer ${b.token}` } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe('hello file');
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect((await app.inject({ url: `${att.url}`, headers: { authorization: `Bearer ${out.token}` } })).statusCode).toBe(404);

    await a.ok('PATCH', `/w/${w}`, { settings: { maxFileSizeMb: 1 } });
    const big = multipart('big.bin', 'application/octet-stream', 'x'.repeat(1024 * 1024 + 10));
    const r = await app.inject({ method: 'POST', url: `/api/w/${w}/files`, ...big, headers: { ...big.headers, authorization: `Bearer ${a.token}` } });
    expect(r.statusCode).toBe(400);
    await a.ok('PATCH', `/w/${w}`, { settings: { features: { fileUploads: false } } });
    const r2 = await app.inject({ method: 'POST', url: `/api/w/${w}/files`, ...mp, headers: { ...mp.headers, authorization: `Bearer ${a.token}` } });
    expect(r2.statusCode).toBe(403);
  });
});
