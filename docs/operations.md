# Operations

This document captures the MVP runbook for local production-style checks and scheduled jobs.
Formal promotion checklist lives in `docs/release-checklist.md`.
Latest executed evidence lives in `docs/release-evidence-2026-06-10.md` and `docs/qa-evidence-2026-06-10.md`.

## Local Development

Use Docker for PostgreSQL and run the app processes locally for fast feedback:

```bash
pnpm dev:db
pnpm dev:backend
pnpm dev:frontend
```

## Production-Style Image Check

Build and run the full stack when validating runtime images:

```bash
docker compose up --build
```

The backend and frontend containers are intended for image validation and deployment packaging. Normal development should keep them stopped.

## Validation Workflow

GitHub Actions builds and deploys the production backend from `main`. Release validation is still executed manually on `dev` before promotion:

- backend tests
- backend build
- frontend build
- migration verification
- Telegram webhook smoke
- bilingual QA
- Swagger/docs final pass
- confirm the deployment log completed the idempotent financial-account backfill for legacy data
- confirm the running backend image ID matches the immutable Git commit image selected by the workflow

## Immutable Backend Deployment

The backend workflow never deploys the mutable `latest` tag. GitHub Actions publishes both `latest` and an immutable tag equal to the Git commit SHA, then exports that exact SHA tag as `BACKEND_IMAGE` on Oracle. The server pulls it explicitly and recreates the API container with `--force-recreate`.

Before the workflow succeeds, it verifies all of the following:

- the running container image ID equals the image ID for the pushed commit SHA
- the selected runtime image contains the inbound worker daemon before replacing production services
- the inbound worker emits its startup signal and has zero restarts during the post-deploy validation window
- the local `/health` endpoint responds successfully
- the authenticated-route probe for `/me/account-context` returns anonymous `401` through both the container port and the real HTTPS Nginx virtual host

If any check fails, the deploy fails in GitHub Actions. Do not use `latest` or manually recreate the production container as a normal deployment path; inspect the failed workflow log instead.

## Gitflow

Use `main` as the production branch. Netlify and the Oracle backend deployment workflow deploy from `main` only.

Use `dev` as the integration branch for active development. Normal work should branch from `dev`, merge back into `dev`, and then promote to `main` through a pull request when the app is ready to deploy.

Recommended flow:

```bash
git checkout dev
git pull
git checkout -b feature/<short-name>
git push -u origin feature/<short-name>
```

Promotion flow:

```bash
git checkout main
git pull
git merge dev
git push origin main
```

## Report Worker

The report worker is a one-shot job. It sends one batch for one frequency and exits. This avoids duplicate sends from a long-running loop.

Legacy Telegram dispatches are idempotent by `(channel, frequency, period_from, period_to, user_id)` through `report_dispatches`. Monthly account emails additionally include `financial_account_id`, so each active member receives at most one PDF per account and calendar month. Re-running a job skips successful deliveries; failed sends are recorded for a later retry and make the job exit non-zero.

Local one-shot commands:

```bash
pnpm reports:docker:daily
pnpm reports:docker:weekly
pnpm reports:docker:monthly
pnpm reports:docker:yearly
```

Equivalent Docker Compose form:

```bash
docker compose run --rm -e REPORT_FREQUENCY=monthly report-worker
```

Production scheduling should trigger the one-shot command from cron, a platform scheduler, or CI/orchestration jobs.

Monthly account reports are scheduled in version control by `.github/workflows/send-monthly-account-reports.yml`: it runs at `08:15 UTC` on the first day of each month and asks the deployed image to process the newly closed month. It can also be run manually with an optional `YYYY-MM` input to retry a specific period safely:

```bash
docker compose run --rm --no-deps expenses-tracker-monthly-account-reports node dist/infrastructure/send-monthly-account-email-reports.js 2026-10
```

Push deliveries are persisted in the durable `push_deliveries` outbox before the expense response completes. The production API process activates its embedded wake-on-demand scheduler after new deliveries are enqueued; there is no always-on Push polling worker. VAPID keys must remain present in the production `.env`.

Example cron shape:

```cron
5 8 * * * cd /srv/expenses-tracker && docker compose run --rm -e REPORT_FREQUENCY=daily report-worker
10 8 * * MON cd /srv/expenses-tracker && docker compose run --rm -e REPORT_FREQUENCY=weekly report-worker
15 8 1 * * cd /srv/expenses-tracker && docker compose run --rm -e REPORT_FREQUENCY=monthly report-worker
20 8 1 1 * cd /srv/expenses-tracker && docker compose run --rm -e REPORT_FREQUENCY=yearly report-worker
```

## Secrets

Keep `backend/.env` outside Git. Production deployments need:

- `DATABASE_URL`
- `JWT_SECRET`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET_TOKEN`
- `MESSAGE_INTERPRETER_PROVIDER`
- `MESSAGE_INTERPRETER_API_KEY`
- `MESSAGE_INTERPRETER_BASE_URL`
- `MESSAGE_INTERPRETER_MODEL`
- `FRONTEND_ORIGIN`
- `RESEND_API_KEY` and `RESEND_FROM_EMAIL` for monthly PDF email reports
- `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY` for Web Push

Before a production deploy, verify that `JWT_SECRET` is not the development default, `DATABASE_URL` is not the local default, `FRONTEND_ORIGIN` contains only explicit HTTPS origins (never `*`), and `TELEGRAM_WEBHOOK_SECRET_TOKEN` is a unique value of at least 16 characters whenever `TELEGRAM_BOT_TOKEN` is configured. The backend rejects an invalid production configuration before it accepts traffic; it also omits the Telegram webhook route when no webhook secret is configured.

For OpenRouter, configure:

```text
MESSAGE_INTERPRETER_PROVIDER=openrouter
MESSAGE_INTERPRETER_API_KEY=<openrouter-api-key>
MESSAGE_INTERPRETER_BASE_URL=https://openrouter.ai/api/v1
MESSAGE_INTERPRETER_MODEL=deepseek/DeepSeek-V3-0324
```

Interpreter smoke check:

```bash
pnpm --filter @expenses-tracker/backend interpreter:smoke --allow-smoke "20.000 clases de bachata, transferencia bci"
```

This command is local-only and does not touch the webhook, database, or Telegram provider. It requires `--allow-smoke` so it cannot run accidentally from copied commands or automation.

## Smoke Checks

After starting services:

```bash
curl http://localhost:3100/health
curl http://localhost:3100/health/live
curl http://localhost:3100/health/ready
curl http://localhost:3100/api/docs
```

Frontend:

```text
http://localhost:4300/login
```

Public locale detection:

```bash
curl http://localhost:3100/public/context
```

If you need to simulate a proxied public visitor, send `X-Forwarded-For` with a known IP and verify the backend returns:

- `language: "en"` for United States IPs
- `language: "es"` for other or unknown countries

## Production Hardening Notes

## Durable inbound and push queues

Webhooks verificados se guardan en `inbound_webhook_events` antes de responder. Las entregas Push se guardan en `push_deliveries` antes de completar la creación del gasto compartido. En producción no existen contenedores `expenses-tracker-inbound-worker` ni `expenses-tracker-push-worker`: el proceso `expenses-tracker-backend` registra un scheduler wake-on-demand en memoria durante el arranque, hace un catch-up inicial de ambas colas y luego solo despierta trabajo cuando hubo actividad real, venció un retry persistente o expiró un lease.

```bash
docker compose ps expenses-tracker-backend
docker logs --tail=200 expenses-tracker-backend
```

La señal saneada de arranque es `wake_on_demand_queues_registered`. `INBOUND_EVENT_BATCH_SIZE` controla la cantidad máxima por tanda inbound (predeterminado: `25`) y `PUSH_DELIVERY_BATCH_SIZE` la cantidad máxima por tanda push (predeterminado: `100`). No existen variables de intervalo de polling porque el backend no consulta Postgres periódicamente cuando está en reposo.

La clave única por canal/evento evita duplicados inbound. Los fallos inbound reintentan hasta tres veces con backoff y luego quedan en `dead_letter`; los eventos `processing` vuelven a ser elegibles cuando su lease supera cinco minutos. Las entregas push reintentan con backoff exponencial acotado, dejan de reintentarse automáticamente después de cinco intentos y también recuperan leases `processing` expirados. Revisar conteos y errores saneados sin consultar ni registrar payloads completos.

Para drenar manualmente una sola tanda durante diagnóstico o recuperación, usar comandos one-shot que terminan al completar:

```bash
pnpm --filter @expenses-tracker/backend worker:inbound-events
pnpm --filter @expenses-tracker/backend worker:push-deliveries
```

El workflow de despliegue debe mostrar la misma imagen SHA para `expenses-tracker-backend`, comprobar que la imagen contiene `dist/infrastructure/in-process-queue-scheduler.js`, verificar el log `wake_on_demand_queues_registered` y fallar si algún worker legacy de polling sigue ejecutándose. Para recuperar producción manualmente, usar siempre el SHA inmutable y recrear solo la API:

```bash
export BACKEND_IMAGE=ghcr.io/eduardosalasg/expenses-tracker-backend:<commit-sha>
docker pull "$BACKEND_IMAGE"
docker compose config --images
docker compose up -d --force-recreate --remove-orphans --pull never expenses-tracker-backend
docker compose ps expenses-tracker-backend
docker logs --tail=100 expenses-tracker-backend
```

No recrear `expenses-tracker-inbound-worker` ni `expenses-tracker-push-worker`: esos nombres pertenecen a la topología legacy y el workflow los rechaza si quedan activos. No usar `latest` para recuperar o verificar producción.

- Use `GET /health/live` for container liveness.
- Use `GET /health/ready` for readiness; it verifies DB connectivity when PostgreSQL mode is enabled.
- Monitor the `expenses-tracker-backend` container state and its sanitized queue logs; Docker restarts it with `unless-stopped` if its process exits unexpectedly.
- For large structural features that require historical backfill, do not rely on app startup hooks. Deliver:
  - incremental schema migration scripts
  - one explicit one-time backfill script for existing production data
  - a written run order and rollback note before touching production

## Shared Accounts Runbook

Shared accounts are active in the runtime. The following runbook remains relevant only when upgrading an existing database that predates the account model.

The Oracle deployment workflow runs `db:bootstrap` before it recreates the API container. `bootstrap` runs every tracked migration and then idempotently applies the system defaults, so it is safe for both a new and an existing database. It also runs the idempotent financial-account backfill for environments upgraded from the pre-account model. After the API is healthy, it runs the best-effort category translation backfill. That task sends only a category name, optional parent name, and root/subcategory role to the configured provider; it never sends tenant, account, user, movement, or budget data. Provider failures leave the deployment healthy and retry on a later deploy.

The workflow then verifies the container route and the real HTTPS Nginx virtual host for `/me/account-context`; an anonymous request must return `401`, never `404`. It uses HTTPS deliberately because the HTTP vhost redirects to HTTPS with `301`. For a normal deployment from `main`, inspect the GitHub Actions log rather than running these commands manually.

Shared-account invitation emails use the existing Resend configuration (`RESEND_API_KEY` and `RESEND_FROM_EMAIL`). The `031_financial_account_invitation_email_delivery.sql` migration is applied by the same bootstrap. If Resend cannot deliver an email, the invitation remains pending and the owner can still share its acceptance link from Settings; inspect `email_delivery_error` before retrying manually.

Production run order:

```bash
pnpm db:migrate
pnpm db:backfill:financial-accounts
```

Validation queries after the backfill:

```sql
select count(*) from users u
left join financial_accounts fa
  on fa.created_by_user_id = u.id
 and fa.type = 'personal'
where fa.id is null;

select count(*) from expenses where financial_account_id is null;
select count(*) from incomes where financial_account_id is null;
```

Expected result in a healthy historical environment:

- every user has exactly one personal financial account
- historical expenses have `financial_account_id`, `created_by_user_id`, and `paid_by_user_id`
- historical incomes have `financial_account_id`

Rollback policy:

- take a database backup before the backfill
- if the post-run validation fails, restore from backup
- do not rely on manual row reversal in production

## Bilingual QA (es/en)

Run this checklist before promoting `dev` to `main`:

- Set user language to `es` in settings and verify:
  - OTP message in Spanish.
  - Registration greeting in Spanish.
  - Telegram expense/income save confirmations in Spanish.
  - Duplicate detection confirmation flow in Spanish.
  - Report and budget status responses in Spanish.
- Set user language to `en` and repeat the same checks in English.
- Verify frontend labels on `dashboard`, `expenses`, `incomes`, `budgets`, `categories`, and `settings` in both languages.
- Verify system category and subcategory labels switch between Spanish and English across the dashboard, expense forms/history, budgets, and category catalog; custom names must remain unchanged.
