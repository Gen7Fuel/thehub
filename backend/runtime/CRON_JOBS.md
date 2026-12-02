# Adding a backend cron job

The scheduler automatically inserts or updates `cron_jobs` in MongoDB when it starts. Add the schedule and its metadata in code, then restart the scheduler to publish it to **Settings → Cron Jobs**.

The MongoDB `_id` is the stable job key. The expression, time zone, and next expected run come from the registered schedule. Keep the key when renaming or rescheduling a job so its run history stays together. A job removed from startup is marked unregistered. Completed runs remain in `cron_job_runs` for 90 days.

## Register the job

1. Create `backend/cron_jobs/<moduleName>.js`. Register its callback through [`runtime/scheduler.js`](scheduler.js) with `forModule('<moduleName>')` and `cron.schedule(expression, callback, { timezone })`. Set the intended IANA time zone explicitly, such as `America/Toronto` or `UTC`.
2. Add `<moduleName>` to `CRON_MODULES` in [`runtime/background.js`](background.js), without the `.js` extension. If the job needs a runtime dependency such as `io`, call its initializer from `startBackground` inside the scheduler block, as the weekly cycle-count job does.
3. Add the metadata tuple to `jobsByModule` in [`runtime/cronRegistry.js`](cronRegistry.js). Use the same module name as in `forModule` and scheduler startup. Choose a unique, stable lowercase job key with hyphens, a name for Settings, and a one-sentence description.

   ```js
   exampleReportCron: [
     'example-report',
     'Example report',
     'Generate a daily report for eligible sites.',
   ],
   ```

Use one module-level `forModule()` call. The current registry describes the **first** `schedule()` call per module. If two schedules perform different work and need separate history, give them separate modules and keys, or extend the registry to describe both before adding the second timer. A timer can fire even when its registry entry is missing, so verify the job appears in the catalog. Keep archived jobs and intentionally inactive schedules in their existing state.

## Log the work and its outcome

Return or await the complete job, including any async work started by the callback. Otherwise the scheduler can record a finish time while work is still running. Within a tracked run, `cronLog.info`, `cronLog.warn`, and `cronLog.error` write to that run. A direct call from a CLI or route needs its own tracking wrapper to create a run. Use brief messages and flat context with safe values such as site identifiers, dates, and counts. Keep credentials, personal data, raw source rows, and raw errors out of the run log.

The following example would live in `backend/cron_jobs/exampleReportCron.js`. Replace the example service with the job's real implementation.

```js
const cron = require('../runtime/scheduler').forModule('exampleReportCron');
const { cronLog } = require('../runtime/cronRunContext');
const { generateDailyReport } = require('../services/exampleReportService');

cron.schedule('0 8 * * *', async () => {
  const { generated, failed } = await generateDailyReport();
  cronLog.info('Daily report totals', { generated, failed });

  if (failed > 0 && generated > 0) cronLog.partial('some_sites_failed');
  else if (failed > 0) cronLog.fail('report_generation_failed');
  else if (generated === 0) cronLog.skip('no_eligible_sites');
}, { timezone: 'America/Toronto' });
```

A callback that completes normally defaults to `succeeded`. `cronLog.error()` writes a log entry. If the callback catches an error, call `cronLog.partial()` when some work succeeded or `cronLog.fail()` when the run failed. Use `cronLog.skip()` for an intentional skip such as an environment guard or no eligible work. Use short, stable reason codes.

Describe queue acceptance as queued work. If the worker performs the actual scheduled job, wire the job into the deferred path in [`cronRuns.js`](cronRuns.js), pass `cronLog.runId()` in the queue payload, and have the worker call `executeQueuedRun` to record start, finish, and outcome. GVM Card Sync is the current example. [Scheduler callback](../cron_jobs/gvmCardSyncCron.js) · [Worker](../queues/gvmQueue.js)

## Check the registration

- Start the development scheduler with `npm run start:scheduler` from `backend/`, or use the scheduler service in Compose. Check the job name, schedule, and time zone in **Settings → Cron Jobs**. The first tracked execution writes its timings, status, and logs to `cron_job_runs`.
- Run `node --test backend/scripts/runtime-checks.cjs` from the repository root. If the change adds or removes a timer, update the expected schedule count in the [VPS deployment check](../../infra/vps/deploy-backend-roles.py), [runtime rehearsal](../../infra/vps/rehearse-runtime.py), and [deployment test fixture](../../infra/vps/test_deploy_backend_roles.py).
- A registry entry adds a scheduled job and its history. To expose an existing manual runner, add its scope and typed fields to `cronManualActions.js` and wire its handler in `cronManualQueue.js` or `cronManualHandlers/`. The Cron Jobs API enforces `settings.cronJobs.run` for every manual action. Preserve the runner's defaults and scope. [Manual action metadata](cronManualActions.js) · [Settings permissions](../../docs/logging-architecture.md#cron-jobs-in-settings)
