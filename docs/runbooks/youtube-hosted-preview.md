# YouTube hosted staging and Vercel Preview

This service is separate from the TikTok application and its PM2 configuration. The hosted entry point accepts only the `hosted-staging` mode. It has no production activation path. Keep the existing TikTok deployment, database, and scheduler settings in place.

## Target and database

1. Use a dedicated staging VPS and a dedicated PostgreSQL database named `youtube_staging_<name>`. Configure PostgreSQL TLS with a certificate trusted by the Node.js service. Use distinct, non-owner login roles named `youtube_preview_reader` and `youtube_preview_worker`, without role creation, replication, database creation, or superuser privileges.
2. On the dedicated database, apply the repository's base PostgreSQL migrations as the schema owner. Apply [youtube-hosted-target.sql](../../backend/staging/youtube-hosted-target.sql) with stop-on-error in a transaction. Run neither operation against the TikTok database.
3. Create a workspace in Asia/Bangkok and bind one verified YouTube account using its actual channel ID and handle. Create a separate yt-dlp source policy with access basis `youtube_hosted_staging`, authorized `sync` and `display` operations, approved retention of at most 90 days, and an expiry. Record the actual review reference. Insert a singleton into `analytics_v2.youtube_hosted_target` linking that workspace, account, and policy to a random target UUID and the environment `hosted-staging`.
4. Give both login roles usage of `analytics_v2` and read access to the marker, workspace, accounts, policy, legacy mapping, writer ownership, publications, and observations. The worker also needs access to schedule progress and ingestion runs, insert/update on ingestion runs, schedule days, publications and account observations, insert on publication observations, and update on the bound account. Keep marker and policy writes with the schema owner. The reader uses read-only repeatable-read transactions and needs no write permissions. Neither runtime role needs privileges on legacy public tables.

API responses exclude expired observations and metadata. Include storage cleanup and an authorized backup retention policy in the release review before production activation.

## Backend

Build from the candidate source with `npm ci` and `npm run build` in `backend`. Install the official yt-dlp executable on the staging host and use its absolute path. Inject the following settings through an operator-managed environment file or secret store. Do not copy a production `.env`.

| Setting | Process |
| --- | --- |
| `YOUTUBE_SERVICE_MODE=hosted-staging` and `YOUTUBE_TARGET_ID` | Both processes |
| `YOUTUBE_READER_DATABASE_URL` and `YOUTUBE_PREVIEW_API_TOKEN` | API |
| `YOUTUBE_PREVIEW_API_PORT` (default 5058) | API |
| `YOUTUBE_WORKER_DATABASE_URL` and `YOUTUBE_YTDLP_EXECUTABLE` | Worker |

Database URLs use the `postgresql://` scheme with no query or fragment options. The TLS connection checks the actual database, current login role, and target marker before any collection or report. The API token must be a random URL-safe value of 40–160 characters.

- Run one API process with `node dist/youtubeService.js api`. Terminate HTTPS on a staging-specific reverse proxy and forward only the YouTube API routes to `127.0.0.1:5058`, preserving Authorization. A valid bearer is required for reports.
- Before starting the scheduled worker, run `node dist/youtubeService.js once` twice. Record successful account/video writes on the first run and zero extra writes on the second. An explicit denial or verification challenge stops collection for the account. Do not change access methods to work around it.
- Run one supervised worker with `node dist/youtubeService.js worker`. Use a distinct PM2 process name, fork mode, and a single instance. Daily discovery and snapshots run at 00:05 Asia/Bangkok. Old clips rotate at 00:25 with a limit of 10. Record RSS and run duration during live staging collection, including after a worker restart, before approving a 1 GB deployment.

## Vercel Preview

Link the existing project from an isolated checkout. Use a non-production deployment and keep deployment protection enabled. Scope these server-only variables to the Preview branch or deployment.

- `YOUTUBE_HOSTED_PREVIEW_ENABLED=true`
- `YOUTUBE_PREVIEW_API_ORIGIN` as the HTTPS origin of the dedicated staging proxy
- `YOUTUBE_PREVIEW_API_TOKEN` as the same private bearer used on the staging API

Enable Vercel system variables and open `/youtube-preview` using the exact generated deployment hostname. Keep `NEXT_PUBLIC_API_URL` scoped away from production in this Preview. Production and local staging continue to use their existing routes and variables. [Vercel system environment variables](https://vercel.com/docs/environment-variables/system-environment-variables) · [Vercel Preview environments](https://vercel.com/docs/deployments/environments)

Verify the account, subscribers, a discovered public video or Short, per-video statistics, and the report from the Preview. Record the staging database target UUID, preview URL, both replay counts, memory measurements, and the first real scheduled results. Leave the production workflow disabled for this feature until its runtime, data permissions, retention, and rollback gates have been reviewed.
