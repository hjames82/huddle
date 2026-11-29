import { kickWorkflows, processDueRuns, settleWorkflows } from './engine';
import { fireDueSchedules } from './triggers';

/** Background job (jobs.ts, every 15 s): fire due schedules, then work the run queue (delays, retries, stale leases). */
export async function runWorkflowJobs(): Promise<number> {
  const fired = await fireDueSchedules();
  let n = 0;
  for (let i = 0; i < 10; i++) {
    const c = await processDueRuns();
    n += c;
    if (c < 20) break;
  }
  return fired + n;
}

export { kickWorkflows, settleWorkflows };
