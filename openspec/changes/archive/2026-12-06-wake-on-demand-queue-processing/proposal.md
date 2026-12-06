## Why

La base de datos Neon de producción no puede escalar a cero porque dos contenedores daemon consultan Postgres cada segundo, aun cuando no exista actividad real de usuarios. Esto convierte el compute en un costo fijo de aproximadamente US$19/mes sin mejorar proporcionalmente la confiabilidad para una aplicación personal/familiar de bajo volumen.

## What Changes

- Reemplazar el polling continuo de eventos inbound y entregas push por procesamiento durable activado por eventos dentro del proceso backend principal.
- Mantener la persistencia previa al reconocimiento HTTP, la deduplicación, los retries acotados y la recuperación tras reinicio.
- Añadir scheduling en memoria que solo despierta trabajo cuando hubo actividad real, cuando existe un retry pendiente o durante el arranque del backend.
- Añadir leases/recuperación explícita para eventos inbound y scheduling persistente de reintentos para entregas push.
- Limitar los reintentos push fallidos con backoff y fin operativo después de 5 intentos, evitando hot loops ante errores persistentes del proveedor.
- **BREAKING** operativo: eliminar los contenedores always-on `expenses-tracker-inbound-worker` y `expenses-tracker-push-worker` del despliegue de producción y sus gates de verificación actuales.
- Actualizar documentación operativa para reflejar la topología de un solo servicio backend y la verificación posterior en Neon.

## Capabilities

### New Capabilities

- `wake-on-demand-queue-processing`: procesamiento durable de colas internas activado por eventos, con retries programados, recuperación de leases y sin polling continuo contra Postgres.

### Modified Capabilities

- `durable-inbound-messaging`: el procesamiento fuera de la solicitud HTTP deja de depender de un consumidor permanentemente activo y pasa a ejecutarse mediante activación wake-on-demand con recuperación tras reinicio.
- `production-observability`: la verificación de producción deja de exigir un consumidor separado en ejecución y pasa a validar el backend con scheduler embebido, además de la ausencia de workers legacy.

## Impact

- `backend/src/infrastructure`: scheduler en proceso, procesamiento push/inbound, stores/repositorios y entrypoint principal.
- `backend/src/interfaces/http`: disparo del drain inbound después de la admisión durable de webhooks.
- `backend/src/application/use-cases`: disparo del drain push después de encolar entregas de gastos compartidos.
- `database/migrations`: columnas e índices para leases y próximos intentos.
- `backend/compose.production.yaml` y `.github/workflows/deploy-backend-docker.yml`: eliminación de daemons always-on y nuevos gates de despliegue.
- `docs/`: runbook operativo, documentación de arquitectura/costos y handoff.
- Neon producción: el objetivo observable es permitir suspensiones orgánicas del compute durante horas sin actividad.
