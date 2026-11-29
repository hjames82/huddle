import { buildApp } from './app';
import { config } from './config';
import { migrate } from './migrate';
import { attachRealtime } from './realtime';
import { startJobs } from './jobs';

const app = await buildApp({ logger: true });
await migrate();
await attachRealtime(app.server);
startJobs(app);
await app.listen({ port: config.port, host: '0.0.0.0' });
