# Investigación: costo de compute en Neon por polling de workers

Fecha: 2026-12-05
Estado: implementación wake-on-demand desplegada en producción como `v0.6.8`; primera validación operativa de Neon exitosa (`suspend_compute` orgánico y `current_state: idle`). La evidencia de las secciones siguientes describe el estado histórico antes del fix.
Origen: análisis de costos de infraestructura encargado por el usuario tras observar que expenses-tracker consumía casi tanto Neon como omnidance (factura total noviembre ~US$38 por los tres proyectos: omnidance-prd, expenses-tracker-prd, video-repo-prd).

## Resumen ejecutivo

La base de datos `expenses-tracker-prd` en Neon **nunca escala a cero** porque dos daemons always-on la consultan con intervalos de 1 segundo, 24/7. El costo resultante no depende del uso real de la app: es el piso de un compute permanentemente despierto, ~180 CU-horas/mes a 0.25 CU, unos US$19/mes al precio Launch de US$0.106 por CU-hora. video-repo-prd, que no tiene daemons de polling, escala a cero correctamente y cuesta casi nada. La diferencia de factura entre proyectos no es intensidad de uso: es arquitectura de los workers.

## Estado de implementación al 2026-12-06

La opción C quedó implementada en la rama `wake-on-demand-queue-processing` como arquitectura wake-on-demand dentro del proceso API:

- `inbound_webhook_events` conserva persistencia antes de responder y ahora tiene leases recuperables (`locked_at`).
- `push_deliveries` ahora tiene `next_attempt_at`, backoff exponencial acotado y máximo cinco reintentos automáticos.
- El backend registra drains `inbound`/`push` en `InProcessQueueScheduler`, hace catch-up al arrancar y solo crea timers cuando existe trabajo real, retry futuro o lease por expirar. En reposo no hay polling periódico a Postgres.
- Los contenedores `expenses-tracker-inbound-worker` y `expenses-tracker-push-worker` fueron retirados del compose de producción y el workflow de deploy falla si siguen activos.
- Los comandos `worker:inbound-events` y `worker:push-deliveries` quedan como recuperación manual one-shot, no como daemons.

Evidencia local obtenida: migración `043` aplicada por bootstrap contra PostgreSQL real efímero; suite de integración PostgreSQL **227/227 passed** incluyendo backoff push y recuperación de lease inbound; suite unitaria backend **218 passed, 8 skipped**; build y lint backend en verde; OpenSpec strict válido.

Primera validación productiva: tras el deploy de `v0.6.8`, Neon registró `suspend_compute` orgánico `finished` a las 2026-12-06 17:55:45–17:55:46 UTC (`total_duration_ms: 945`) para `ep-square-wave-acyo6u16`; la lectura posterior mostró `current_state: idle`, `last_active: 2026-12-06T17:49:01Z` y `started_at` vacío. Esto confirma que el compute pudo entrar en scale-to-zero después del retiro del polling. Aun así conviene observar ciclos posteriores de `start_compute`/`suspend_compute` durante días normales y confirmar que ningún probe externo llame periódicamente `/health/ready`, porque esa ruta consulta la base y podría mantener despierto el compute.

## Evidencia histórica previa al fix

### 1. Los daemons pollean cada 1 segundo (piso 250ms)

`backend/src/infrastructure/process-push-deliveries-daemon.ts`: loop `while` infinito que llama `processPushDeliveryBatch` contra Postgres; si procesó 0 entregas duerme `pollIntervalMs` y vuelve a consultar.

`backend/src/infrastructure/push-delivery-worker.ts` línea 2:

```
export const DEFAULT_PUSH_DELIVERY_POLL_INTERVAL_MS = 1000;
```

con piso de 250ms (`Math.max(250, ...)`).

`backend/src/infrastructure/inbound-event-worker.ts` línea 2:

```
export const DEFAULT_INBOUND_EVENT_POLL_INTERVAL_MS = 1000;
```

mismo piso de 250ms.

`backend/compose.production.yaml`: ambos workers corren como contenedores separados always-on en la VM de producción (`expenses-tracker-inbound-worker`, `expenses-tracker-push-worker`, ambos `restart: unless-stopped`).

Consecuencia aritmética: ~86.400 queries/día por worker, ~172.800/día entre ambos, solo para preguntar "¿hay algo pendiente?", incluyendo las madrugadas de días sin actividad de usuarios.

### 2. Neon no puede suspender el compute (prueba operativa)

Lectura de solo lectura vía Neon API el 2026-12-05 (`/projects/still-forest-47628555/operations`):

- Entre el 2026-11-13 y el 2026-12-01 **no existe ni un solo `suspend_compute` orgánico** en expenses-tracker-prd. Los únicos pares suspend/start del historial son eventos de mantenimiento de plataforma (asociados a `promote_replica`/`prewarm_replica`, duración de segundos).
- El compute lleva **más de 22 días despierto ininterrumpidamente** al momento de la lectura y figuraba `current_state: active` con `last_active` del mismo minuto de la consulta.
- Configuración del endpoint: `autoscaling_limit_min_cu = max_cu = 0.25`, `suspend_timeout_seconds = 300`.

Contraste con video-repo-prd (misma cuenta, sin workers de polling): patrón sano de scale-to-zero, por ejemplo start 2026-12-02 20:41:41 → suspend 20:47:01 (6 minutos de uso), start 2026-12-04 14:51:07 → suspend 14:56:32.

El mecanismo es estructural: Neon suspende tras 300s de inactividad, pero los polls ocurren a intervalos de 1s. El timer de suspensión nunca llega a cumplirse. Ninguna configuración de intervalo de polling menor a 300s puede arreglar esto.

### 3. Modelo de costo

```
0.25 CU (fijo, sin autoscaling) × 24h × 30d = 180 CU-horas/mes
180 × US$0.106/CU-hora ≈ US$19/mes por proyecto siempre despierto
```

La factura de noviembre (~US$38 total) se descompone aproximadamente en: omnidance-prd ~US$19 (mismo problema, tick de jobs cada 60s), expenses-tracker-prd ~US$19, video-repo-prd casi cero, más storage (menor). La paridad omnidance/expenses que observaba el usuario es exactamente la paridad de dos computes que nunca duermen.

## Por qué el diseño actual existe (no es un bug, es un tradeoff heredado)

- Los workers dan latencia baja a dos flujos sensibles: respuestas de WhatsApp (inbound) y notificaciones push de confirmación/gastos compartidos.
- La separación en daemons sigue un patrón razonable para apps de mayor escala, pero expenses-tracker es una app de uso personal/familiar: el volumen real no justifica workers dedicados ni latencia de 1 segundo.

## Opciones (con tradeoffs)

### Opción A: procesar in-band en el backend y eliminar los daemons

El backend API encola y procesa en el mismo proceso (async in-process), los workers dejan de existir. En horas muertas la DB escala a cero.

- A favor: elimina el costo de raíz (~US$19/mes potenciales), simplifica la topología (3 contenedores menos), latencia incluso mejor que con polling.
- En contra: trabajo de refactor; los jobs deben ser idempotentes ante crash del proceso (ya lo son en espíritu por ser event-sourced); el catch-up tras downtime depende de un barrido al arrancar o periódico espaciado.
- Nota: un barrido cada N minutos con N < 300s sigue impidiendo la suspensión. El barrido de recuperación debe ser al bootstrap o a intervalo mayor que el timeout de suspensión si se quiere permitir scale-to-zero, o aceptar que durante el día la DB esté despierta y solo dormir de madrugada.

### Opción B: consolidar databases en un solo proyecto Neon

Mover la database de expenses-tracker como una database adicional **dentro del proyecto omnidance-prd** (o al revés). Las databases de un mismo proyecto comparten compute: el costo marginal del segundo proyecto es ~$0 porque omnidance ya paga el always-on.

- A favor: ahorro inmediato ~US$19/mes sin tocar código; reversible.
- En contra: acopla dos productos independientes (blast radius de performance, restauración instantánea a nivel branch arrastra ambas); no arregla el desperdicio, lo comparte.
- Variante: mover expenses-tracker a Postgres en la propia VM (el docker-compose de dev ya corre Postgres en contenedor). Costo $0, pero se pierde backup gestionado y restore instantáneo; exigiría pg_dump cron y disciplina de restauración. Para una app personal puede ser aceptable; es una decisión del usuario, no del agente.

### Opción C: wake-on-demand en vez de polling continuo

Rediseñar para que la actividad despierte el trabajo en vez de sondearlo: por ejemplo, el webhook de WhatsApp procesa inline; las push se envían en el mismo request que encola; el daemon queda solo como barrido de recuperación con intervalo largo (>5 minutos para permitir suspensión) o eliminado.

- A favor: mantiene la robustez de la cola persistente sin el costo del polling; compatible con scale-to-zero parcial (noches).
- En contra: es el rediseño más grande de los tres.

### Opción D (descartada de antemano): subir el intervalo de polling

No resuelve nada mientras el intervalo sea menor a los 300s del suspend timeout: la DB igual nunca duerme. Intervalos mayores degradan la latencia de WhatsApp/push a niveles que rompen el propósito de los workers. Solo tiene sentido como parte de las opciones A o C.

## Recomendación

1. Corto plazo, decisión de negocio del usuario: opción B variante VM o consolidación, si se quiere ahorro este mes sin refactor.
2. Mediano plazo, decisión de arquitectura: opción A o C en este repo, con OpenSpec. El ahorro potencial combinado (expenses + omnidance resolviendo su propio tick) es del orden de US$20-30/mes.
3. En cualquier caso: validar contra el consumo real del mes siguiente en la consola de Neon (la API de consumption history requiere plan Scale, no está disponible para medición programática en Launch).

## Datos útiles para el agente que aborde esto

- El usuario exige Neon en **solo lectura** para agentes; cualquier cambio de configuración lo ejecuta él o se negocia explícito.
- El endpoint de producción es `ep-square-wave-acyo6u16` en `aws-sa-east-1`, proyecto `still-forest-47628555`.
- Verificación post-fix: `/projects/still-forest-47628555/operations` debería empezar a mostrar pares `suspend_compute`/`start_compute` orgánicos diarios, y `current_state: idle` en horas muertas.
- omnidance tiene el mismo problema con otro mecanismo (tick de jobs cada 60s desde `jobs.runner.ts` en su repo) y se aborda en paralelo en ese proyecto.
- La investigación madre y el análisis de infraestructura completo viven en el repo omni-dance (`docs/next-session-handoff-research-release-analytics-2026-12-04.md` y conversación de escalamiento del 2026-12-05).
