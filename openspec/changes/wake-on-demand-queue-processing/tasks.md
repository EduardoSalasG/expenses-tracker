## 1. Schema y contratos durables

- [x] 1.1 Crear `database/migrations/043_wake_on_demand_queue_scheduling.sql` con `inbound_webhook_events.locked_at`, `push_deliveries.next_attempt_at` e índices; verificar que el archivo es aditivo, idempotente y no modifica migraciones anteriores.
- [x] 1.2 Escribir primero pruebas fallidas del contrato inbound para claim con lease expirado, limpieza de lease y próxima hora de ejecución; implementar cambios en `PostgresInboundEventStore` e `InMemoryInboundEventStore` hasta que esas pruebas pasen.
- [x] 1.3 Escribir primero pruebas fallidas del contrato push para backoff con `next_attempt_at`, máximo de 5 intentos, recuperación de lease y próxima hora de ejecución; implementar cambios en repositorios Postgres/in-memory hasta que esas pruebas pasen.

## 2. Scheduler wake-on-demand

- [x] 2.1 Escribir primero pruebas fallidas del scheduler para serialización por cola, coalescing de triggers, ejecución diferida por `nextRunAt` y cancelación al cerrar; implementar `in-process-queue-scheduler` hasta que pasen.
- [x] 2.2 Integrar el scheduler al contenedor/backend con factories de drains inbound/push y verificar con pruebas que en reposo no se programa polling periódico.
- [x] 2.3 Activar catch-up inicial de ambas colas desde `main.ts` y verificar con prueba o inspección ejecutable que el arranque dispara ambas colas una sola vez sin bloquear `listen`.

## 3. Integración inbound

- [x] 3.1 Escribir primero una prueba fallida de `InboundMessagingService.enqueue` que compruebe que persiste y activa el drain sin procesar dentro de la solicitud; implementar el trigger y verificar la prueba.
- [x] 3.2 Adaptar `processPending` para devolver trabajo procesado y próximo despertar, conservando retry/dead-letter; verificar pruebas unitarias de fallos transitorios y dead-letter.
- [x] 3.3 Adaptar el comando one-shot inbound a la nueva forma de resultado y verificar que compila y registra el conteo procesado.

## 4. Integración push

- [x] 4.1 Escribir primero una prueba fallida de `QueueSharedExpensePushUseCase` que compruebe que encolar al menos una entrega invoca el callback de activación; implementarlo y verificar la prueba.
- [x] 4.2 Adaptar el procesamiento de entregas para devolver conteo y próximo despertar sin reintentos inmediatos de fallos; verificar pruebas unitarias de envío exitoso, error 410 y error transitorio.
- [x] 4.3 Adaptar el comando one-shot push a la nueva forma de resultado y verificar que compila y registra el conteo procesado.

## 5. Retiro de daemons y despliegue

- [x] 5.1 Eliminar entrypoints daemon, scripts `worker:*:daemon` y servicios `expenses-tracker-inbound-worker`/`expenses-tracker-push-worker`; verificar con búsqueda que no quedan referencias de producción al polling continuo.
- [x] 5.2 Actualizar `.github/workflows/deploy-backend-docker.yml` para desplegar solo el backend, validar el artefacto del scheduler embebido y fallar si quedan workers legacy activos; verificar las pruebas de workflow actualizadas.
- [x] 5.3 Actualizar la prueba de configuración de deploy y cualquier test que referencie daemons hasta que `pnpm --filter @expenses-tracker/backend test` pase.

## 6. Documentación y validación final

- [x] 6.1 Actualizar documentación operativa/README relevante con la topología wake-on-demand, recuperación manual one-shot y verificación Neon; verificar que no recomiendan recrear workers legacy.
- [x] 6.2 Actualizar `docs/investigacion-neon-compute-cost-2026-12-05.md` con estado de implementación y criterio de verificación posterior; verificar que distingue evidencia ya obtenida de validación pendiente.
- [x] 6.3 Ejecutar `openspec validate wake-on-demand-queue-processing --strict`, `pnpm --filter @expenses-tracker/backend test`, `pnpm --filter @expenses-tracker/backend build` y `git diff --check`; dejar evidencia exacta de resultados o limitaciones.
- [x] 6.4 Registrar handoff de sesión con presupuesto reportado (>50%), trabajo completado, bloqueos, evidencia, siguiente verificación Neon y gaps conocidos.
