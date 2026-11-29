import { buildApp } from './app';
import { config } from './config';
import { migrate } from './migrate';
import { attachRealtime } from './realtime';
import { startJobs } from './jobs';
import { checkSecretsKey } from './lib/secrets';
import { reloadRuntimeConfig, startRuntimeConfigSync } from './lib/runtimeConfig';
import { bootstrapPlatformAdmins } from './routes/platform';

const app = await buildApp({ logger: true });
await migrate();
// platform: encrypted settings from the console, kept in sync across instances; env-listed admins.
checkSecretsKey();
await reloadRuntimeConfig();
startRuntimeConfigSync();
await bootstrapPlatformAdmins();
await attachRealtime(app.server);
startJobs(app);
await app.listen({ port: config.port, host: '0.0.0.0' });
