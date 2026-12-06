# Notas de release — v0.6.8

## Identificación

- Versión SemVer: `0.6.8` (PATCH).
- Tag anotado: `v0.6.8`.
- SHA inmutable de `main`: pendiente de promoción.
- Fecha y responsable: 2026-12-06, Eduardo Salas.

## Cambios incluidos

- Fixed: los eventos inbound y las entregas push se procesan con colas durables wake-on-demand dentro del backend, eliminando el polling continuo que impedía scale-to-zero en Neon.
- Fixed: los reintentos push usan backoff exponencial persistente, con máximo cinco intentos automáticos; los eventos inbound recuperan leases expirados.
- Removed: se retiran los workers always-on `expenses-tracker-inbound-worker` y `expenses-tracker-push-worker`, sus entrypoints daemon y los gates de despliegue basados en polling.

## Datos y compatibilidad

- Migraciones incluidas y versión mínima: `043_wake_on_demand_queue_scheduling.sql`, requerida desde `0.6.8`.
- Compatibilidad de API / Swagger: sin cambios de contrato público.
- Compatibilidad de datos/rollback: la migración es aditiva (`locked_at`, `next_attempt_at` e índices); el release anterior puede seguir leyendo el schema. Un rollback a `v0.6.7` restauraría workers de polling y el costo Neon asociado, pero no rompe compatibilidad de datos.
- Riesgos conocidos y mitigación: la confirmación de ahorro depende de observar Neon después del deploy y de auditar probes externos que llamen `/health/ready` con intervalos menores a 300 segundos. Como antes, un crash entre envío push exitoso y `markSent` puede producir reenvío duplicado.
- Estrategia de rollback o corrección hacia adelante: redeplegar el último tag sano si el backend no procesa correctamente; para corrección de costos, preferir corrección hacia adelante porque `v0.6.7` reintroduce polling continuo.
- Tag sano/SHA de referencia para rollback: `v0.6.7` / `28bc723e06a59119c558629452a565c27ac0ccbb`.

## Evidencia de promoción

- `pnpm run version:check`: correcto para `0.6.8`.
- Build y pruebas: `pnpm run release:verify` correcto; backend con 218 pruebas correctas y 9 integraciones omitidas en modo normal; frontend con 94 pruebas correctas. Integración PostgreSQL efímera adicional: 227 pruebas correctas, incluyendo bootstrap de `043`, backoff push y recuperación de lease inbound.
- Revisión técnica y QA funcional: contratos inbound/push, scheduler, recuperación de leases, backoff push, arranque del backend y gates de despliegue cubiertos por pruebas automatizadas; integración PostgreSQL real ejecutada en base efímera.
- GitHub Actions: pendiente.
- Netlify: pendiente.
- Health checks: pendiente.
