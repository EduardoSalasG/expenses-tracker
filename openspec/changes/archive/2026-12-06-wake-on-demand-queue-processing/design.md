## Context

Véase `proposal.md` para la motivación. El estado actual tiene dos colas durables en Postgres (`inbound_webhook_events` y `push_deliveries`) y dos contenedores daemon que las drenan mediante polling continuo. Los webhooks ya persisten antes de responder; el backend API no procesa ese trabajo en su propio proceso. La base de producción usa un compute Neon con suspensión tras 300 segundos de inactividad, por lo que cualquier sondeo menor a ese intervalo impide scale-to-zero.

Las entregas push ya tienen `locked_at` y recuperación de leases de 5 minutos. Los eventos inbound tienen `next_attempt_at`, pero no tienen lease explícito para recuperar elementos `processing`. Además, las entregas push fallidas vuelven a ser elegibles inmediatamente, lo que hoy puede producir reintentos en caliente.

## Goals / Non-Goals

**Goals:**

- Activar el procesamiento inbound y push desde el propio backend cuando se admite trabajo nuevo.
- Evitar consultas periódicas de descubrimiento de trabajo contra Postgres cuando no exista trabajo conocido.
- Preservar deduplicación, durabilidad, retry acotado, dead-letter inbound y recuperación tras reinicio.
- Recuperar elementos interrumpidos mediante leases persistentes.
- Retirar los daemons always-on de la topología de producción y adaptar los gates de despliegue.
- Mantener rollback compatible a nivel de schema.

**Non-Goals:**

- No convertir webhooks en procesamiento síncrono inline dentro de la solicitud HTTP.
- No introducir LISTEN/NOTIFY ni conexiones persistentes contra Neon.
- No rediseñar la interpretación de mensajes, contratos HTTP, Swagger ni UI.
- No resolver en este cambio la factura o arquitectura de otros proyectos como omnidance.
- No añadir un scheduler externo, cron ni servicio administrado nuevo.

## Decisions

### Scheduler en memoria dentro del backend

Se introducirá un scheduler en proceso con una entrada por cola (`inbound`, `push`). Su contrato será activar una ejecución inmediata o diferida, serializar ejecuciones por cola, coalescer triggers concurrentes y cancelar timers al cerrar. El estado del scheduler es volátil; la fuente de verdad del trabajo sigue siendo Postgres.

Se elige esta opción porque el backend ya está always-on por otros motivos y puede ejecutar trabajo sin mantener Neon despierto mientras está ocioso. Se descartan LISTEN/NOTIFY y conexiones persistentes porque mantienen actividad contra el compute. También se descarta un cron frecuente porque recrearía el mismo problema de polling aunque viviera fuera de la API.

### Persistir primero, responder rápido, procesar después

Los controladores inbound conservarán la admisión durable actual. Una vez persistido el batch, `InboundMessagingService` activará la cola inbound sin bloquear la respuesta. En push, `QueueSharedExpensePushUseCase` aceptará un callback de activación inyectado por composición; `FinanceUseCases` no conocerá detalles de infraestructura.

Se descarta procesamiento síncrono inline porque la interpretación de mensajes y las llamadas a proveedores pueden exceder límites razonables de webhook y provocar reentregas externas.

### Drenado finito con próximo despertar explícito

Cada drain consultará trabajo elegible y devolverá también la próxima hora de interés (`nextRunAt`) calculada desde la cola durable. El scheduler programará un timer solo cuando exista una hora futura concreta. En ausencia de trabajo o retries no habrá timer ni consultas contra Postgres.

Los drains podrán continuar inmediatamente mientras existan lotes llenos de trabajo elegible. No habrá bucle infinito sobre elementos fallidos porque las entregas push fallidas tendrán `next_attempt_at` futuro y los eventos inbound ya tienen `next_attempt_at`.

### Schema de scheduling y leases

Se creará una migración aditiva, tentativamente `043_wake_on_demand_queue_scheduling.sql`:

- `inbound_webhook_events.locked_at`: registrado al reclamar y limpiado al cerrar el intento.
- `push_deliveries.next_attempt_at`: fecha de elegibilidad del próximo intento, con backfill a `now()` para trabajo existente.
- Índices orientados a trabajo elegible y próximos despertares.

El claim inbound aceptará `pending` vencido o `processing` con lease expirado. El claim push mantendrá la recuperación de leases existente y además exigirá que `next_attempt_at` esté vencido para `pending`/`failed`.

Se prefiere una migración aditiva porque permite rollback de código sin reversión destructiva: columnas nuevas no rompen la versión anterior.

### Backoff push acotado a 5 intentos

`markFailed` programará backoff exponencial con tope de 5 minutos. Después de 5 intentos, la entrega quedará `failed` sin próxima hora automática, preservando diagnóstico sin reintentos infinitos. Los errores 404/410 seguirán desactivando suscripciones.

Esta decisión modifica el comportamiento actual de reintento inmediato potencialmente infinito. Es necesaria para evitar hot loops y para que el drain sea finito; además mantiene el requisito de reintento ante fallos transitorios.

### Catch-up de arranque y cierre

`main.ts` activará una pasada inicial de ambas colas después de construir el contenedor. Esta pasada puede despertar Neon en deploys o reinicios, pero esos eventos son infrecuentes y no impiden la suspensión posterior.

Al cerrar, el scheduler cancelará timers futuros y esperará una ventana breve por ejecuciones activas. Si una ejecución no termina, el lease persistente la hará recuperable tras expiración. No se esperará indefinidamente a proveedores externos.

### Retiro de daemons y nuevos gates de despliegue

`compose.production.yaml` dejará de definir `expenses-tracker-inbound-worker` y `expenses-tracker-push-worker`. El workflow usará `--remove-orphans` y validará que esos contenedores legacy no queden ejecutándose. La prevalidación del daemon inbound será reemplazada por una comprobación de que la imagen contiene el artefacto compilado del scheduler embebido.

Los comandos one-shot existentes pueden conservarse para diagnóstico/recuperación manual porque terminan al completar una pasada. Los daemons y scripts de daemon se retirarán para evitar reintroducir polling accidentalmente.

## Risks / Trade-offs

- [El backend API muere después de encolar pero antes de procesar] → Docker lo reinicia y el catch-up de arranque recupera trabajo; leases expirados cubren elementos interrumpidos.
- [El proceso queda vivo pero una ejecución se cuelga indefinidamente] → El lease expira y el elemento vuelve a ser elegible; los triggers se coalescan para evitar concurrencia normal dentro del proceso.
- [Un push se envía y el proceso muere antes de `markSent`] → Puede existir reenvío duplicado, igual que en la arquitectura actual; no se degrada la garantía existente.
- [Un error persistente del proveedor genera retries] → Backoff exponencial y máximo de 5 intentos evitan hot loops y consumo continuo.
- [Una ejecución activa tarda más que el lease de 5 minutos] → Puede reclamarse de nuevo como en el esquema actual de push; la deduplicación de colas y auditorías de negocio reducen efectos duplicados, pero no se introduce una garantía exactly-once nueva.
- [La validación de Neon no es inmediata] → El deploy verificará topología y salud; la confirmación de `suspend_compute` orgánico quedará como verificación operativa posterior en la consola/API de Neon.
- [Coexistencia breve de backend nuevo y workers viejos durante deploy] → Ambos consumen con `SKIP LOCKED`; luego `--remove-orphans` retira los workers y el workflow exige su ausencia.

## Migration Plan

1. Implementar scheduler, triggers, stores/repositorios y migración aditiva en `dev` con TDD.
2. Actualizar compose, workflow, scripts y documentación operativa.
3. Ejecutar tests backend, build y validación estricta de OpenSpec.
4. Promover por el flujo normal. En producción, migraciones corren antes de recrear servicios; luego se despliega solo el backend y se retiran los workers legacy.
5. Verificar salud pública, logs saneados de arranque, ausencia de contenedores legacy y comportamiento básico de webhook/push.
6. Durante las horas siguientes, revisar operaciones de Neon en solo lectura: deben aparecer pares orgánicos `suspend_compute`/`start_compute` y estados `idle` en períodos sin actividad.

Rollback: desplegar el SHA de la última tag saludable mediante el workflow existente. La migración es aditiva y compatible con la versión anterior; no se requiere reversión de datos. Si el rollback restaura daemons, volverá el costo de compute, pero el servicio seguirá operativo.
