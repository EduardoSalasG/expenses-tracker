# Next Session Handoff — v0.6.8 wake-on-demand queue processing

Fecha: 2026-12-06
Rama: `dev`
Presupuesto informado por el usuario al abrir el slice de implementación: **>50%** de la ventana de 5 horas. Al abrir promoción se pidió nuevamente el presupuesto restante; el usuario respondió “continúa” sin porcentaje explícito.

## Estado

Release `v0.6.8` promovido y desplegado en producción.

- Commit de implementación: `1a0a978` (`feat: process queues wake-on-demand`).
- Commit de release en `dev`: `b6bdde9` (`chore(release): v0.6.8`).
- Commit inmutable promovido en `main`: `5a18c1d3c30a920c922296b3045ebdc65b130762` (`chore(release): promote v0.6.8`).
- Tag anotado: `v0.6.8`; `git rev-parse 'v0.6.8^{}'` resuelve al SHA inmutable anterior.
- `main` fue sincronizado de vuelta a `dev` con merge rastreable.
- No hay cambios funcionales pendientes en el workspace al momento de escribir este handoff, salvo el commit documental que lo contiene.

## Trabajo completado

- Se eliminó el polling continuo de colas que impedía scale-to-zero en Neon.
- Inbound y push ahora usan colas durables wake-on-demand dentro del backend:
  - persistencia primero en Postgres;
  - respuesta rápida al proveedor/cliente;
  - scheduler serializado en memoria dentro del proceso API;
  - catch-up único al arrancar;
  - sin timers ni queries periódicas cuando no hay trabajo.
- Migración productiva aplicada: `database/migrations/043_wake_on_demand_queue_scheduling.sql`.
- Push ahora usa backoff exponencial durable y máximo cinco intentos automáticos.
- Inbound recupera leases `processing` expirados.
- Se retiraron de producción los contenedores `expenses-tracker-inbound-worker` y `expenses-tracker-push-worker`.
- OpenSpec archivado en `openspec/changes/archive/2026-12-06-wake-on-demand-queue-processing/`; specs principales actualizadas.
- Documentación viva actualizada: `docs/operations.md`, `docs/release-checklist.md`, `backend/README.md`, `database/query-analysis.md`, `CHANGELOG.md` y `docs/release-notes-0.6.8.md`.

## Evidencia de verificación local

- `pnpm run release:verify` — correcto para `0.6.8` (version check + backend/frontend build).
- Backend tests — **218 passed, 9 skipped** en modo normal.
- Frontend tests — **94/94 SUCCESS**.
- Integración PostgreSQL Docker efímera — **227 passed**, incluyendo bootstrap real de `043`, backoff push y recuperación de lease inbound.
- `openspec validate wake-on-demand-queue-processing --strict` — valid antes de archivar.
- `git diff --check` — clean antes del commit de release.

## Evidencia de promoción y producción

- GitHub Actions: [Deploy expenses-tracker backend #47681209328](https://github.com/EduardoSalasG/expenses-tracker/actions/runs/47681209328) terminó `success` para `5a18c1d3c30a920c922296b3045ebdc65b130762` en 2m54s.
- El deploy ejecutó tests/build, publicó imagen, copió compose, desplegó en Oracle VM, recargó Nginx y verificó contratos públicos de expenses/push.
- Logs del deploy confirman:
  - ejecución de `database/migrations/043_wake_on_demand_queue_scheduling.sql`;
  - presencia del artefacto `dist/infrastructure/in-process-queue-scheduler.js`;
  - gate de arranque `wake_on_demand_queues_registered`;
  - detención y eliminación de `expenses-tracker-inbound-worker` y `expenses-tracker-push-worker`.
- Netlify: `https://expenses-tracker-easg.netlify.app/` devuelve HTTP 200 y el bundle público `main-7MHMYZUZ.js` contiene `0.6.8` y no `0.6.7`.
- API pública:
  - `https://api.expenses-tracker.eduardosalasg.dev/health/live` → `{"status":"ok"}`;
  - `https://api.expenses-tracker.eduardosalasg.dev/health/ready` → `{"status":"ok","checks":{"database":"ok"}}`;
  - `https://api.expenses-tracker.eduardosalasg.dev/api/docs` con redirect resuelto → HTTP 200.
- Neon: primera validación scale-to-zero exitosa. El endpoint `ep-square-wave-acyo6u16` registró `suspend_compute` orgánico `finished` a las 2026-12-06 17:55:45–17:55:46 UTC (`total_duration_ms: 945`); la lectura posterior mostró `current_state: idle`, `last_active: 2026-12-06T17:49:01Z` y `started_at` vacío.

## Riesgos/gaps conocidos

1. **Observación Neon continua**: la primera suspensión orgánica ya quedó confirmada, pero el ahorro real debe medirse durante días normales observando pares `start_compute`/`suspend_compute` del proyecto `still-forest-47628555`, endpoint `ep-square-wave-acyo6u16`, región `aws-sa-east-1`.
2. Probes externos: `/health/ready` consulta Postgres. Si un monitor externo la llama con intervalo menor a 300 segundos, puede mantener Neon despierto aunque las colas ya no hagan polling. `/health/live` es la sonda que no debería consultar DB.
3. Como antes, un crash entre envío push exitoso y `markSent` puede producir reenvío duplicado; esta garantía no empeora, pero tampoco se resolvió.
4. Los comandos one-shot `worker:inbound-events` y `worker:push-deliveries` siguen disponibles solo para recuperación manual; no deben convertirse en daemons ni reintroducirse como contenedores always-on.

## Siguiente slice recomendado

1. Revisar operaciones/estado Neon después de varios días de uso normal para cuantificar el ahorro y confirmar ciclos orgánicos `start_compute`/`suspend_compute`.
2. Si Neon vuelve a permanecer `active` durante horas muertas, auditar probes externos antes de tocar código:
   - quién llama `/health/ready` y con qué intervalo;
   - si Nginx/uptime monitors pueden cambiarse a `/health/live`;
   - cualquier cron externo o integración que consulte la API/DB.
3. Si aparecen errores de colas en producción, usar los comandos one-shot solo como diagnóstico/recuperación puntual y revisar logs `inbound_events_batch_completed`, `push_delivery_batch_completed`, `queue_drain_failed` y `wake_on_demand_queues_registered`.
4. No iniciar nuevas refactorizaciones de colas hasta tener evidencia Neon suficiente para cerrar o ajustar la hipótesis de costo.

## Archivos clave

- `backend/src/infrastructure/in-process-queue-scheduler.ts`
- `backend/src/infrastructure/wake-on-demand-queues.ts`
- `backend/src/infrastructure/start-wake-on-demand-queues.ts`
- `backend/src/infrastructure/postgres-inbound-event.store.ts`
- `backend/src/infrastructure/repositories/postgres.ts`
- `database/migrations/043_wake_on_demand_queue_scheduling.sql`
- `.github/workflows/deploy-backend-docker.yml`
- `docs/investigacion-neon-compute-cost-2026-12-05.md`
- `docs/release-notes-0.6.8.md`
- `openspec/changes/archive/2026-12-06-wake-on-demand-queue-processing/`
