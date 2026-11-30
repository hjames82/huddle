/**
 * scale: copy files from local disk (UPLOAD_DIR, plus DATAIO_DIR) to the S3-compatible bucket set in
 * Platform admin → Integrations → File storage (or S3_* in the .env), then switch new files to it.
 *
 *   ./scripts/migrate-storage.sh [--dry-run] [--switch] [--concurrency 8]
 *   docker compose exec server node_modules/.bin/tsx apps/server/src/cli/migrate-storage.ts --switch
 *
 * Idempotent: a key already in the bucket with the same size is skipped, so it can be re-run after
 * an interruption (or once more after switching, to pick up anything uploaded meanwhile — files not
 * yet in the bucket keep being served from disk until then). Local files are never deleted.
 */
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { pool } from '../db';
import { config } from '../config';
import { migrate } from '../migrate';
import { reloadRuntimeConfig, saveSettings } from '../lib/runtimeConfig';
import { LocalDriver, type StorageDriver } from '../lib/scale/drivers';
import { storageRuntime } from '../lib/scale/storageConfig';
import { s3DriverFor } from '../lib/storage';
import { dataioConfig } from '../lib/dataio/core';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const doSwitch = args.includes('--switch');
const conc = Math.max(1, Math.min(32, Number(args[args.indexOf('--concurrency') + 1]) || 4));

const fmt = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

interface Source {
  label: string;
  local: LocalDriver;
  remote: StorageDriver;
  skip?: (key: string) => boolean;
}

async function run() {
  await migrate();
  await reloadRuntimeConfig();
  const rt = storageRuntime();
  if (!rt.s3Configured) {
    console.error('Set up the bucket first: Platform admin → Integrations → File storage (bucket, access key ID, secret), or S3_* in .env.');
    process.exitCode = 2;
    return;
  }
  const uploads = path.resolve(config.uploadDir);
  const dataio = dataioConfig.dir;
  const dataioInside = dataio.startsWith(uploads + path.sep);
  const sources: Source[] = [
    // Uploads (attachments, avatars, banners, emoji, canvas files, clips). With the default DATAIO_DIR
    // (<UPLOAD_DIR>/dataio) import/export ZIPs are under "dataio/…" here too, which is where the bucket keeps them.
    { label: 'uploads', local: new LocalDriver(uploads), remote: s3DriverFor(rt.s3) },
  ];
  if (!dataioInside) sources.push({ label: 'imports/exports', local: new LocalDriver(dataio), remote: s3DriverFor(rt.s3, 'dataio/') });

  console.log(`${dryRun ? '[dry run] ' : ''}Copying files to ${rt.s3.endpoint || 'AWS S3'} bucket "${rt.s3.bucket}"${rt.s3.prefix ? ` (prefix ${rt.s3.prefix})` : ''}`);
  let failed = 0;
  for (const src of sources) {
    const all: { key: string; size: number }[] = [];
    for await (const f of src.local.list()) if (!f.key.startsWith('.') && !src.skip?.(f.key)) all.push(f);
    const total = all.reduce((s, f) => s + f.size, 0);
    console.log(`${src.label}: ${all.length} file(s), ${fmt(total)} in ${src.local.root}`);
    let i = 0;
    let copied = 0;
    let skipped = 0;
    let bytes = 0;
    let last = 0;
    const report = (force = false) => {
      if (!force && Date.now() - last < 1000) return;
      last = Date.now();
      const done = copied + skipped + failed;
      console.log(`  [${done}/${all.length}] ${Math.round((done / Math.max(1, all.length)) * 100)}% · ${dryRun ? 'would copy' : 'copied'} ${copied} (${fmt(bytes)}) · already there ${skipped} · failed ${failed}`);
    };
    const worker = async () => {
      for (;;) {
        const f = all[i++];
        if (!f) return;
        try {
          const there = await src.remote.head(f.key);
          if (there && there.size === f.size) skipped++;
          else if (!dryRun) {
            await src.remote.put(f.key, createReadStream(src.local.pathFor(f.key)));
            copied++;
            bytes += f.size;
          } else {
            copied++;
            bytes += f.size;
          }
        } catch (e: any) {
          failed++;
          console.error(`  ! ${f.key}: ${e?.message ?? e}`);
        }
        report();
      }
    };
    await Promise.all(Array.from({ length: conc }, worker));
    report(true);
  }
  if (failed) {
    console.error(`${failed} file(s) failed to copy. Fix the cause and run this again (copied files are skipped).`);
    process.exitCode = 1;
    return;
  }
  if (doSwitch && !dryRun) {
    await saveSettings({ 'storage.driver': 's3' }, null);
    console.log('Switched: new files now go to the bucket (Platform admin → Integrations → File storage shows "S3").');
    console.log('Run this once more in a few minutes to copy anything uploaded during the switch. Local files were kept; remove them when you’re happy.');
  } else if (!dryRun) console.log('Done. Run again with --switch to send new files to the bucket (or switch the driver in the platform console).');
}

try {
  await run();
} finally {
  await pool.end();
}
