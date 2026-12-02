# Application logging architecture

The application uses separate collections for high-volume request access records
and durable business changes.

## Current collections

- `accesslogs` records HTTP access outcomes, including reads, status codes, source,
  path, user, and a human-readable purpose. Frontends should provide action headers
  when they know the business purpose. The backend middleware supplies safe defaults
  for clients that do not provide those headers.
- `changelogs` records meaningful creates, updates, deletes, approvals, and
  rejections. Route-level logging owns resource IDs and bounded before/after diffs.
- `actionlogs` is a legacy compatibility collection still used by Safesheets and
  Payables. It must remain until those writers have been migrated and verified.

## Hub Logs in Settings

Hub Logs shows live MongoDB records and reads archived records from Azure in the
Historical Logs tab. Each log type has its own live date range. A historical
search covers up to seven inclusive UTC dates and ends before the earliest live
UTC date for that log type. The URL preserves the selected historical dates and
log type across reloads. Archived rows are streamed, verified, and served as
pages without persisting the records in MongoDB or browser storage. Historical
results also carry both collections’ live date ranges so related-log links use
MongoDB when the entry’s UTC date is still live in the destination collection.
Archive lookups for related records are limited to the entry’s UTC date when it
falls before the destination collection’s live range.

On an existing installation, use **Settings → Permissions** to add a leaf named
`hubLogs` to the `settings` tree. Then grant it to the appropriate roles or users.
For the Settings link in the main navigation, the existing `settings` permission
is also required. The Hub Logs endpoint enforces `settings.hubLogs` independently.

## Cron Jobs in Settings

The Cron Jobs page lists configured jobs, schedules, and available run history.
On an existing installation, open **Settings → Permissions**, edit the `settings`
module, add a `cronJobs` branch with children named `view` and `run`, and save
the module. In **Settings → Roles** or the applicable user permissions, grant
`settings.cronJobs.view` for the catalog and run history. Grant
`settings.cronJobs.run` to operators who can start any eligible job.
The Settings navigation also requires access to the parent `settings` module.

MongoDB stores job definitions in `cron_jobs` and tracked executions in
`cron_job_runs`. A run records its trigger, timing, outcome, and available log
events. Run now uses the existing runner for each eligible job. Operations show
their scope and inputs before queueing. Dashboard Cache Refresh queues in one
click. The API returns the run ID so the operator can follow its progress. If
the same job is queued or running, the API returns HTTP
409 and the tracked run ID when available. The scheduler publishes the catalog
on startup. The API determines manual actions from the current code registry
for jobs that are registered and tracked. Deploy the API, worker, and scheduler
from the same release when adding or changing job handlers. In development
Compose the worker and scheduler load changes when restarted.
Terminal history expires after 90 days. Jobs with tracking disabled still show
their schedule in the catalog.

## Planned ActionLog retirement

1. Move remaining Safesheet and Payables access records to `AccessLog`.
2. Move their durable mutation records to `ChangeLog`.
3. Verify that no route, queue, worker, report, or reader still imports `ActionLog`.
4. Stop the legacy `actionLogQueue` worker.
5. Preserve or archive the existing `actionlogs` collection.
6. Remove the legacy middleware, queue, model, and collection only after production
   verification.

## Azure Blob archival

The scheduled job runs at 08:00 UTC and checks `accesslogs` and `changelogs`
independently. A collection is processed only when its document count exceeds
`LOG_ARCHIVE_DOCUMENT_THRESHOLD` (default `50000`). The UTC cutoff is controlled by
`LOG_ARCHIVE_SAFE_DAYS` (default `2`). For example, a run on October 27 with two
safe days keeps October 25 onward in MongoDB and archives October 24 and earlier.

Each complete UTC day is streamed to a gzip-compressed JSON Lines blob under:

- `hub/logs/access/YYYY/MM/DD/`
- `hub/logs/change/YYYY/MM/DD/`

Each data blob has a corresponding JSON manifest containing its UTC range, record
count, byte count, SHA-256 checksum, schema version, and batch ID. Blobs are uploaded
to `LOG_ARCHIVE_TIER` (default `Cold`). The job verifies the uploaded data blob before
writing the manifest and deleting only the exact MongoDB IDs included in that file.
A failed upload or verification leaves MongoDB records untouched.

The scheduled job and manual runner require `HOST=VPS`. The scheduled job checks
both collections. The manual runner allows a temporary safety-day override and
collection selection without changing production configuration:

```bash
node manual/logArchive.js --type access --safe-days 2
node manual/logArchive.js --type change --safe-days 3
node manual/logArchive.js --type both --safe-days 2
```
