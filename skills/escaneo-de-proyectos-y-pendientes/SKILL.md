---
name: escaneo-de-proyectos-y-pendientes
description: Procedimiento repetible para responder 'qué proyectos tengo y qué dejé pendiente' sin rehacer el análisis manual.
---

# Escaneo de proyectos y pendientes

1. Listar carpetas en `C:\Users\silva\OneDrive\Documentos\PROYECTOS`.
2. Para cada proyecto obtener fecha de última modificación, presencia de README y TODOs/pendientes.
3. Clasificar en activos (últimos 3 días), en pausa y casi vacíos.
4. Extraer pendientes urgentes por proyecto.
5. Guardar resultado en memoria y reutilizar `scripts/scan-projects.mjs` y `scripts/scan-pending.mjs` para repetir el escaneo.
