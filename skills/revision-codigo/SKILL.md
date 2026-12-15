---
name: revision-codigo
description: Revisa un cambio o archivo buscando bugs, seguridad y rendimiento, y entrega hallazgos priorizados.
---

# Revisión de código

Cuando el usuario pida "revisa este código" o similar:

1. Identifica el alcance: archivos cambiados o el módulo indicado.
2. Lee el código completo, no solo el diff: usa `read_file` y `grep`.
3. Busca en este orden:
   - **Corrección**: condiciones de borde, errores silenciados, tipos.
   - **Seguridad**: inyección, rutas fuera del workspace, secretos, permisos.
   - **Rendimiento**: bucles sobre IO, lecturas completas innecesarias.
   - **Mantenibilidad**: duplicación evidente, nombres engañosos.
4. Verifica cada hallazgo con evidencia (archivo:línea). No inventes.
5. Entrega una tabla priorizada: severidad, archivo:línea, problema, arreglo sugerido.
6. Si no hay hallazgos, dilo y explica qué revisaste.

No apliques cambios sin permiso: primero reporta.
