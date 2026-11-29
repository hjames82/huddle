import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config';

/**
 * File storage. Local disk by default; swap this module for S3/GCS in production
 * (keys are already namespaced per workspace).
 */
export const storage = {
  async put(workspaceId: string, data: Buffer): Promise<string> {
    const key = `${workspaceId}/${randomUUID()}`;
    const p = path.join(config.uploadDir, key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, data);
    return key;
  },
  stream(key: string) {
    return createReadStream(path.join(config.uploadDir, key));
  },
  read(key: string) {
    return readFile(path.join(config.uploadDir, key));
  },
  async remove(key: string) {
    await rm(path.join(config.uploadDir, key), { force: true });
  },
};
