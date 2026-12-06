# wake-on-demand-queue-processing Specification

## Purpose
Procesa colas internas durables cuando existe trabajo real, evitando consumidores always-on que mantengan despierta la base de datos durante períodos sin actividad.

## Requirements

### Requirement: Activación por eventos sin polling continuo
El sistema SHALL activar el procesamiento de una cola durable cuando se admite nuevo trabajo, cuando vence un retry programado o cuando arranca el backend. El sistema MUST NOT consultar Postgres mediante sondeos periódicos mientras no exista trabajo pendiente conocido.

#### Scenario: Webhook admitido
- **WHEN** un webhook válido persiste al menos un evento inbound y la solicitud HTTP es reconocida
- **THEN** el procesamiento inbound se activa fuera de la solicitud HTTP sin esperar un consumidor separado

#### Scenario: Entrega push encolada
- **WHEN** se persiste una entrega push pendiente asociada a un gasto compartido
- **THEN** el procesamiento push se activa fuera de la respuesta de creación del gasto sin esperar un consumidor separado

#### Scenario: Sistema en reposo
- **WHEN** no existen eventos pendientes, entregas pendientes ni retries programados
- **THEN** el backend no ejecuta consultas periódicas de descubrimiento de trabajo contra Postgres

### Requirement: Retries programados y acotados
El sistema SHALL conservar el trabajo fallido en una cola durable con una hora de próximo intento y MUST reintentarlo con backoff acotado. Las entregas push MUST dejar de reintentarse automáticamente después de 5 intentos.

#### Scenario: Fallo transitorio inbound
- **WHEN** un evento inbound falla antes de agotar sus intentos permitidos
- **THEN** queda pendiente con una hora futura de próximo intento y el procesamiento se activa nuevamente en ese momento

#### Scenario: Fallo transitorio push
- **WHEN** una entrega push falla antes del quinto intento
- **THEN** queda registrada con backoff exponencial acotado y sin reintento inmediato en caliente

#### Scenario: Fallo push agotado
- **WHEN** una entrega push alcanza 5 intentos fallidos
- **THEN** queda marcada como fallida sin nuevos reintentos automáticos ni pérdida del diagnóstico operativo

### Requirement: Recuperación de trabajo interrumpido
El sistema SHALL recuperar trabajo pendiente o interrumpido tras reinicios del backend usando leases persistentes con expiración. El sistema MUST NOT requerir intervención manual para reanudar trabajo recuperable.

#### Scenario: Backend reiniciado con trabajo pendiente
- **WHEN** el backend arranca y existe trabajo pendiente cuya hora de ejecución ya venció
- **THEN** ejecuta un catch-up inicial sin depender de un daemon separado

#### Scenario: Procesamiento interrumpido
- **WHEN** un elemento queda en procesamiento por una interrupción y su lease supera el tiempo máximo permitido
- **THEN** vuelve a ser elegible para procesamiento sin duplicar trabajo que ya haya quedado confirmado
