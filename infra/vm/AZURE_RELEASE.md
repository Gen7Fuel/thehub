# Azure releases for Hub and Desk

## Build an immutable release

Run each Azure VM workflow manually from `main` with **build_only** selected to
publish Linux amd64 app images and download its `gen7-hub-release` or
`gen7-desk-release` manifest. This works before setting the deployment target and
does not contact the VM. Desk needs the reviewed VM Compose overlay on `main`.
Hub's VM auth image includes the shared models and helper at the same revision.

After activation, a main push affecting app source or VM Compose files builds the
full desired release. The VM promotes only components whose source fingerprints
changed. The active manifest records the actual digests retained for unchanged
components. The workflow checks `main` before dispatch. The host rejects requests
older than the active release so an old rerun cannot roll it back.

## Stage the host with production approval

1. Verify the managed disk and install its [Docker mount guard](README.md). Use
   project names `gen7-hub` and `gen7-desk`. Put Hub's `compose.yaml`,
   `compose.vm.yaml` and `infra/vm/Caddyfile` under `/etc/gen7-deploy/hub`. Put
   Desk's `compose.yaml`, `compose.vm.yaml` and `Caddyfile` under
   `/etc/gen7-deploy/desk`. Their hashes must match the approved release. Stage
   and verify infrastructure changes separately from app image updates.
2. Store each Compose environment at `/etc/gen7-deploy/<app>/runtime.env` with
   root-only permissions. Set `DESK_VM_ENV_FILE` to the protected Desk API
   environment path. Preserve approved data locations, CDN and mail settings.
   Give the host Docker client pull access to the exact GHCR packages. Keep app
   and registry credentials on the host.
3. Run `sudo install -o root -g root -m 0755 infra/vm/deploy-compose.py /usr/local/libexec/gen7-deploy-compose`.
   Create root-owned mode `0700` directories `/var/lib/gen7-deploy`,
   `/var/lib/gen7-deploy/hub` and `/var/lib/gen7-deploy/desk`.
4. Start authorized runtimes using the build-only manifest and the cutover
   procedure. Confirm every service runs once at its recorded digest with the
   expected data ownership. Copy the matching manifest to
   `/var/lib/gen7-deploy/<app>/active.json` with mode `0600`. Afterward use the
   active manifest's image values with `runtime.env` for manual Compose recovery.

## Email relay

The relay is pinned by digest in `compose.vm.yaml`, so it is not a release role and
the dispatcher neither promotes nor restarts it (it uses `--no-deps`). Changing the
relay image or its settings changes the reviewed configuration hash. Stage the new
`compose.yaml`, `compose.vm.yaml` and Caddyfile, publish a fresh release whose
`config` matches, and start or replace `email-service` as part of the cutover or a
maintenance window. Drain the `emailQueue` first, then reconcile any job that was
in flight before replaying it, because a send that the SMTP server accepted but that
was not acknowledged is delivered again on a repeat request.

## Direct shift SFTP on the Canadian Hub VM

Ask Sentex to register the VM's dedicated SSH **public key** on the read-only
report account, allow the VM's static outbound IP on TCP 24, and supply the SFTP
server's SHA-256 SSH host-key fingerprint through an authenticated channel.
Keep the private key on the VM. Give root sole access to the key and its
directory. The Hub backend, scheduler and worker receive the key as a read-only
file. The worker uses it when an operator runs a shift import or Cash Summary job.

Provision the private key at `/etc/gen7-deploy/hub/secrets/shift_sftp_key`
(root-owned, mode `0600`) and set these values in the root-only
`/etc/gen7-deploy/hub/runtime.env`. Use the existing bridge's `SFTP_HOST`
value and the account confirmed by Sentex. `PORT=5000` is the office
bridge's HTTP listener and has no role in the direct connection.

```dotenv
SHIFT_SFTP_MODE=bridge
SFTP_HOST=<Sentex SFTP host>
SFTP_PORT=24
SFTP_USERNAME=<report account name>
SFTP_HOST_KEY_SHA256=SHA256:<Sentex server host-key fingerprint>
SHIFT_SFTP_KEY_SOURCE=/etc/gen7-deploy/hub/secrets/shift_sftp_key
```

Stage the reviewed VM Compose files and deploy the SFTP-capable image with
`SHIFT_SFTP_MODE=bridge` first. Identify the running backend, scheduler and worker
containers in the `gen7-hub` Compose project. Substitute those IDs below and
pick an existing site and numbered SFT report.

```sh
docker exec "<backend container>" node manual/checkShiftSftp.js "<site>" "<shift>"
docker exec -e SHIFT_SFTP_MODE=direct "<backend container>" node manual/checkShiftSftp.js "<site>" "<shift>"
docker exec -e SHIFT_SFTP_MODE=direct "<scheduler container>" node manual/checkShiftSftp.js "<site>" "<shift>"
docker exec -e SHIFT_SFTP_MODE=direct "<worker container>" node manual/checkShiftSftp.js "<site>" "<shift>"
```

These probes list, check and read the report and print only the byte count and
SHA-256 digest. Require matching results across the checks. In the
approved cutover window, set `SHIFT_SFTP_MODE=direct` and recreate the backend,
scheduler and worker with the approved image digests and Compose configuration.
Follow the queue drain and scheduler handover procedure used for a Hub backend
release.
Check the SFTP report view and the next normal Bulloch import and Cash Summary
PDF job. Keep the bridge service available during the rollback window.

To roll back SFTP transport, set `SHIFT_SFTP_MODE=bridge` and recreate those
three services again. A direct connection error stays visible as an error until
the operator changes the mode. The standard VPS Compose file continues to use
the bridge for failback.

## Enable automatic deployment after writer handover

Create `hub-azure-production` and `desk-azure-production` GitHub environments
with protected `main` restrictions and the approved review policy. Configure one
Entra federated identity per environment. Verify each repository's current OIDC
subject. Set `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` and
`AZURE_VM_ID` as environment variables. Scope VM read and Action Run Command
permissions to the selected VM. Run Command executes as guest root across the
shared VM, so grant it only to trusted deployment environments.
[Azure OIDC](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect) ·
[Azure Compute permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/compute)

Merge the VPS guards and fence old runs before setting repository-level
`HUB_RUNTIME_TARGET` or `DESK_RUNTIME_TARGET` to `azure`. Once the authorized
Azure writers are active, create root-owned `/etc/gen7-deploy/<app>/enabled`.
Remove that marker before a handover and wait for the shared
`/var/lib/gen7-deploy/deploy.lock` to clear before stopping writers. Azure allows
one Action Run Command at a time on the VM. If deployments conflict, verify
which release is active before rerunning a current main release.

## Release failure and recovery

Hub backend updates pause queues and drain active jobs before replacing the
worker and scheduler. The existing API continues serving and can enqueue jobs
during the drain. Compose replaces the API at cutover, so a single-replica
update can still have a brief interruption. The dispatcher then starts the
worker and scheduler, verifies health, and restores the original pause flags. Pure queue additions use the
candidate image's queue helper for both phases, including after a rollback.
Removing, renaming or reordering existing queues requires a coordinated release.
Desk updates only `api` and
`caddy`. The existing VPS owns the CDN backup during migration. The dispatcher
uses `--no-deps` for application deploys.

### Online PostgreSQL migrations

Add a new, transactional migration to `backend/pg/online-migrations.json` in
the same review when the change can run concurrently with the active API,
worker and scheduler and the previous images can still run after it commits.
Review table lock duration and data compatibility, including writes made by
the candidate before an image rollback. Use a coordinated release for edits,
removals, backfills that cannot finish within the online timeouts, and changes
that require old processes to stop first.

The dispatcher validates the migration files and runs the candidate's migration
helper under the deployment lock before pausing queues. The helper verifies
Knex's pending migration list and uses short PostgreSQL lock and statement
timeouts. On an unconfirmed migration the active services keep running.
Before clearing `pending.json` or retrying, verify that the named
`gen7-hub-migrate-<generation>-<attempt>` helper has exited and reconcile
Knex's migration history with the journal. If a migration commits and the
candidate fails health checks, the dispatcher rolls back the images and keeps
the compatible schema. A subsequent release recognizes migrations already
recorded by Knex.

### Stage the dispatcher update

Merging dispatcher source triggers the workflow, which calls the installed
dispatcher. Install the reviewed dispatcher on the VM before retrying a release
that needs its online migration support.

Copy the reviewed `infra/vm/deploy-compose.py` to
`~/gen7-deploy-compose.reviewed.py` on the VM and compare its SHA-256 with the
reviewed file. Then install it under the deployment lock. These commands only
replace the dispatcher file. The next workflow run performs the rollout.

```sh
sha256sum "$HOME/gen7-deploy-compose.reviewed.py"
sudo flock -n /var/lib/gen7-deploy/deploy.lock sh -ec '
  dst=/usr/local/libexec/gen7-deploy-compose
  cp -p "$dst" "$dst.previous"
  install -o root -g root -m 0755 "$1" "$dst.new"
  mv -f "$dst.new" "$dst"
' sh "$HOME/gen7-deploy-compose.reviewed.py"
```

If the lock is held, wait for the active deployment to finish before staging.
Do not start another workflow while inspecting an unfinished release.

On a candidate health failure the dispatcher attempts to restore the previous
digests and original pause flags. If recovery is inconclusive, retain
`pending.json` and the Hub queue checkpoint in the app state directory. Hold
automation while checking running services and recorded queue state. Check for
the exact `gen7-hub-queues-<generation>-<attempt>-<phase>` helper on the VM.
Verify that it has stopped before manually resuming queues. Clear
the journal only after reconciling and verifying `active.json`. If GitHub times
out or the success marker is missing, inspect the VM before rerunning. Azure
cannot cancel an Action Run Command already executing in the VM.
[Azure Action Run Command](https://learn.microsoft.com/en-us/azure/virtual-machines/linux/run-command)
