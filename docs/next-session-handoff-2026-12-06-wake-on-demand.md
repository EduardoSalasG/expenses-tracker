# Next Session Handoff — wake-on-demand queue processing

Fecha: 2026-12-06
Rama: `wake-on-demand-queue-processing`
Presupuesto informado por el usuario al abrir el slice: **>50%** de la ventana de 5 horas.

## Estado

Implementación completada y verificada localmente del cambio OpenSpec `wake-on-demand-queue-processing`. El objetivo es eliminar el polling continuo que impedía scale-to-zero en Neon (`docs/investigacion-neon-compute-cost-2026-12-05.md`).

La rama está creada desde `dev`. No se desplegó producción ni se validó todavía el comportamiento real de Neon.

## Trabajo completado

- Migración `database/migrations/043_wake_on_demand_queue_scheduling.sql`:
  - `inbound_webhook_events.locked_at` para leases recuperables.
  - `push_deliveries.next_attempt_at` con default `now()` y backfill aditivo.
  - índices de claim/wake para inbound y push.
  - filas push legacy con `failed` y 5+ intentos quedan sin reintento automático.
- Nuevo `InProcessQueueScheduler` en proceso:
  - una entrada por cola (`inbound`, `push`);
  - serialización y coalescing por cola;
  - timers solo cuando hay trabajo, retry futuro o lease por expirar;
  - sin polling periódico en reposo;
  - cierre/cancelación controlada.
- `main.ts` registra drains y lanza catch-up inicial exactamente una vez mediante `startWakeOnDemandQueues`.
- Inbound:
  - los webhooks persisten primero en `inbound_webhook_events` y activan el drain después;
  - `processPending` devuelve `{ processed, nextRunAt }`;
  - events `processing` vuelven a ser elegibles cuando expira el lease de 5 minutos;
  - retry/dead-letter existente conservado (3 intentos máximo).
- Push:
  - `QueueSharedExpensePushUseCase` activa el drain tras encolar entregas;
  - `processPushDeliveryBatch` devuelve `{ processed, nextRunAt }`;
  - fallos transitorios usan backoff exponencial durable;
  - máximo 5 reintentos automáticos;
  - 404/410 siguen desactivando suscripciones.
- Retiro operativo:
  - eliminados servicios always-on `expenses-tracker-inbound-worker` y `expenses-tracker-push-worker` de `backend/compose.production.yaml`;
  - eliminados scripts daemon y entrypoints de polling;
  - eliminado `scripts/verify-inbound-worker-deploy.mjs` legacy;
  - workflow de deploy ahora valida artefacto scheduler, recrea solo backend, espera `wake_on_demand_queues_registered` y falla si queda un worker legacy activo.
- Documentación viva actualizada: `docs/operations.md`, `backend/README.md`, `docs/release-checklist.md`, `database/query-analysis.md` y la investigación Neon.
- Artefactos OpenSpec completos en `openspec/changes/wake-on-demand-queue-processing/`.

## Evidencia de verificación

Ejecutado localmente en esta sesión:

- `pnpm --filter @expenses-tracker/backend build` — passed.
- `pnpm --filter @expenses-tracker/backend lint` — passed.
- `pnpm --filter @expenses-tracker/backend test` — **218 passed, 8 skipped**.
- `pnpm test:db:integration` contra PostgreSQL Docker local efímero — **227 passed**, incluyendo bootstrap real de migraciones, backoff push y recuperación de lease inbound.
- `openspec validate wake-on-demand-queue-processing --strict` — valid.
- `git diff --check` — clean.
- Búsqueda operativa sin referencias restantes a entrypoints daemon, scripts daemon, variables de polling ni gates legacy en backend/workflow.

La base Docker local `database` se detuvo después de la integración para restaurar el estado previo.

## Decisiones y notas técnicas

- No se usa `LISTEN/NOTIFY` ni conexiones persistentes: también impedirían suspensión de Neon.
- El catch-up inicial consulta la base una vez al arrancar el backend; esto es aceptable porque arranques son eventos operativos, no un loop continuo.
- Los comandos one-shot `worker:inbound-events` y `worker:push-deliveries` permanecen para diagnóstico/recuperación manual.
- La corrección push cambia comportamiento heredado: antes un fallo transitorio volvía a ser elegible inmediatamente; ahora respeta backoff durable y termina tras 5 intentos.
- `docs/superpowers/plans/2026-09-22-run-inbound-webhook-worker.md` conserva referencias legacy porque es histórico de planificación, no documentación operativa viva.

## Riesgos/gaps conocidos

1. **No desplegado**: la reducción de costo aún no está confirmada en Neon.
2. Validación Neon requerida después del deploy: observar horas sin actividad y confirmar pares orgánicos `suspend_compute`/`start_compute` y `current_state: idle` en `still-forest-47628555` / `ep-square-wave-acyo6u16`.
3. Revisar probes externos: `/health/ready` consulta Postgres; si un monitor externo la consulta con intervalo menor a 300s, seguirá impidiendo scale-to-zero aunque las colas ya no lo hagan. `/health/live` no debería consultar DB.
4. Como antes, un crash entre envío push exitoso y `markSent` puede producir reenvío duplicado; esta garantía no empeora, pero tampoco se resolvió.

## Siguiente slice recomendado

1. Revisar diff/commit de esta rama y fusionar primero a `dev` siguiendo el flujo trunk-based del repo.
2. Ejecutar release gate normal; no promover a `main` sin revisión/QA.
3. Desplegar y observar:
   - imagen SHA correcta en `expenses-tracker-backend`;
   - log `wake_on_demand_queues_registered`;
   - ausencia de contenedores legacy;
   - procesamiento real de un webhook y una push;
   - operaciones Neon durante varias horas sin uso.
4. Si Neon sigue `active`, auditar probes externos/health checks antes de asumir fallo del scheduler.

## Archivos clave

- `backend/src/infrastructure/in-process-queue-scheduler.ts`
- `backend/src/infrastructure/wake-on-demand-queues.ts`
- `backend/src/infrastructure/start-wake-on-demand-queues.ts`
- `backend/src/infrastructure/postgres-inbound-event.store.ts`
- `backend/src/infrastructure/repositories/postgres.ts` (`PostgresPushDeliveryRepository`)
- `database/migrations/043_wake_on_demand_queue_scheduling.sql`
- `backend/compose.production.yaml`
- `.github/workflows/deploy-backend-docker.yml`
- `docs/investigacion-neon-compute-cost-2026-12-05.md`
- `openspec/changes/wake-on-demand-queue-processing/`
