# Documentación de DermicaPro

En la raíz del repositorio quedan solo [README.md](../README.md) (qué es el
proyecto y cómo levantarlo) y [CLAUDE.md](../CLAUDE.md) (resumen técnico para
Claude Code, que lo lee de la raíz). El resto está aquí.

## Negocio — qué hace el sistema y con qué reglas

- [REGLAS_DE_NEGOCIO.md](negocio/REGLAS_DE_NEGOCIO.md): las reglas de citas,
  paquetes, pagos, saldo, comisiones e inventario. Es la referencia cuando algo
  no está claro.
- [MODULO_COMISIONES.md](negocio/MODULO_COMISIONES.md): flujo y endpoints de
  comisiones.
- [FEATURES.md](negocio/FEATURES.md): funciones por rol.

## Guías para el personal

- [GUIA_INVENTARIO.md](guias/GUIA_INVENTARIO.md): compras, devoluciones,
  conteos y alertas de stock, paso a paso.

## Operación — instalar, desplegar y vigilar

- [DOCKER-README.md](operacion/DOCKER-README.md): entorno con Docker y lista
  para salir a producción.
- [DOCKER-CHEATSHEET.md](operacion/DOCKER-CHEATSHEET.md) y
  [DOCKER-BEST-PRACTICES.md](operacion/DOCKER-BEST-PRACTICES.md).
- [OBSERVABILIDAD.md](operacion/OBSERVABILIDAD.md): métricas, logs, paneles y
  alertas.
- [SECURITY-RATE-LIMITING.md](operacion/SECURITY-RATE-LIMITING.md): límites de
  peticiones de la API.

## Arquitectura — cómo está hecho por dentro

- [ANALYTICS_ARCHITECTURE.md](arquitectura/ANALYTICS_ARCHITECTURE.md): servicios
  de analytics.
- [ARQUITECTURA_FORMULARIO_CITAS.md](arquitectura/ARQUITECTURA_FORMULARIO_CITAS.md):
  hooks y patrones del formulario de citas.
- [ICONOS_SERVICIOS.md](arquitectura/ICONOS_SERVICIOS.md): íconos de los
  servicios.

El modelo de datos vigente es `backend/prisma/schema.prisma`; el estilo visual,
`frontend/src/styles/design-tokens.css` y la página `/styleguide`.

## Histórico — no usar como referencia

[historico/](historico/) guarda planes, propuestas y resúmenes de cambios
antiguos (sobre todo de diciembre de 2025 y enero de 2026). Se conservan por
contexto, pero **pueden estar desactualizados**: usan nombres viejos
(`Order`, `AppointmentService`, `Invoice`), una paleta índigo que ya no existe
o una instalación sin Docker. Si algo de ahí sigue vigente, se pasa a la
carpeta que corresponde y se actualiza.
