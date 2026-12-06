## Purpose

Hace observable el ciclo de vida inbound sin almacenar secretos ni cuerpos sensibles.

## Requirements

### Requirement: Trazabilidad segura de eventos
El sistema SHALL registrar correlación, estado e intentos de cada evento inbound y MUST excluir secretos y cuerpos completos de webhook. El despliegue de producción MUST verificar de manera inequívoca que el proceso API usa la imagen versionada esperada, que el artefacto contiene el scheduler embebido de colas y que no permanecen workers legacy de polling en ejecución.

#### Scenario: Diagnóstico de fallo
- **WHEN** el procesamiento en segundo plano falla al procesar un evento
- **THEN** el registro identifica el evento y el estado saneado sin datos sensibles

#### Scenario: Verificación posterior al despliegue
- **WHEN** finaliza un despliegue de producción
- **THEN** la automatización falla si la API no fue creada desde la imagen versionada esperada, si el artefacto del scheduler embebido está ausente o si un worker legacy de polling permanece ejecutándose
