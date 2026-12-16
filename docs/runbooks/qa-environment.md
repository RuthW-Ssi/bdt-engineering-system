# QA environment — separate database for testing (2026-12-16)

## Environments

| Branch | Database (Supabase) | Backend (Cloud Run) | Web |
|---|---|---|---|
| your machine | Docker Postgres (`docker compose up -d postgres`, then `bash backend/scripts/migrate-fresh-db.sh`, see `fresh-local-db.md`) | `pnpm start:dev` | `pnpm dev` |
| `dev` | **bdt-qa** (`bnvqgszvwywugbicsxhs`, free plan) | `qa-bdt-engineering-service` | Vercel branch URL `bdt-engineering-system-git-dev-building-technology.vercel.app` |
| `staging` | **bdt-engineer-system** (`eebubyfkzeqhzwzqrqfz`) — PRODUCTION | `staging-bdt-engineering-service` | `bdt-engineering-system.vercel.app` (live) |

`staging` is production in practice: the live web app deploys from it and calls the backend it deploys.
The names are historical and are kept so nothing in production moves.

What QA does **not** share with production: database, JWT secret, admin seed password, GCS bucket, APS buckets.
What it shares: APS and GCS *credentials* (same accounts, different buckets) and the cutting-plan parser
(stateless). The **scheduler is off in QA** (`SCHEDULER_API_URL` unset → "Scheduler service is not configured"):
`bdt-scheduler-service` reads and writes the production database, so a QA backend must never call it.

QA free-plan limits: 500 MB, and Supabase pauses the project after 1 week without activity
(restore it from the dashboard). Production data is never copied into QA; QA is built from migrations + seed.

## One-time setup (in this order)

Until step 5, pushes to `dev` skip the QA jobs, so merging the workflow change is safe at any time.
PR #316 (`migrate-fresh-db.sh`) must be merged into `dev` before step 5.

1. **Supabase → bdt-qa → Project Settings → Database → Reset database password.** Then **Connect** and copy:
   - Transaction pooler URI (port 6543), add `?pgbouncer=true&connection_limit=5` → the *pooler URL*
   - Session pooler URI (port 5432) → the *direct URL*
2. **GitHub → repo Settings → Secrets and variables → Actions → New repository secret:**
   `SUPABASE_QA_DIRECT_URL` = the direct URL.
3. **GCP Secret Manager** (project `building-technology-493907`), new secrets:
   `supabase-qa-pooler-url`, `supabase-qa-direct-url`, `qa-bdt-engineering-jwt-secret` (new random value),
   `qa-bdt-engineering-admin-seed-password` (new value). Grant the Cloud Run runtime service account
   (`489818756412-compute@developer.gserviceaccount.com`) **Secret Manager Secret Accessor** on each.
4. **GCS:** create bucket `bdt-file-storage-qa` (same region/settings as `bdt-file-storage-staging`) and give the
   service account in `staging-bdt-engineering-gcs-credentials` the same role it has on the staging bucket.
5. **GitHub → Actions → Variables → New repository variable:** `QA_ENABLED` = `true`.
6. Push anything under `backend/prisma/migrations/**` or re-run *Prisma Migrate Deploy* on `dev` →
   builds the QA schema; then push `backend/**` to `dev` → creates `qa-bdt-engineering-service`.
7. Seed QA once from your machine: `DATABASE_URL=<direct URL> DIRECT_URL=<direct URL> pnpm prisma:seed` in `backend/`.
8. Open the Vercel dev-branch URL and log in with the QA admin password.

## Safety rails in the workflows

- The database is picked by branch in shell; an empty QA secret fails the job, it never falls back to production.
- The QA migration job refuses a URL that contains the production project ref.
- Each branch has its own concurrency group, so a QA run never queues behind (or blocks) a production run.
