---
name: crear-app-web
description: Construye una aplicación o página web completa de forma autónoma, la ejecuta y la verifica en el navegador.
---

# Construir una aplicación o página web

Úsala cuando el usuario pida «haz una página web», «crea una app», «una landing», «un panel», etc.

1. **Plan**: usa `todo_write` con 4-6 pasos (estructura, diseño, lógica, prueba, entrega).
2. **Estructura**: crea la carpeta del proyecto dentro del workspace con los archivos mínimos:
   - Web estática: `index.html`, `styles.css`, `app.js`.
   - App con backend: `package.json` (ESM, sin dependencias si se puede), `server.js`, `public/`.
   - Si el usuario indica carpeta o nombre, respétalo.
3. **Diseño**: interfaz completa, responsive, accesible, con estados vacíos y de error; nada de placeholders sin terminar.
4. **Funcionalidad**: implementa TODAS las funciones pedidas y guarda datos en `localStorage` o SQLite/JSON según el caso.
5. **Prueba**:
   - Estática: abre con `browser_navigate` usando `file:///…` o levanta un servidor local.
   - Servidor: arráncalo en segundo plano (`Start-Process node server.js -WindowStyle Hidden` en Windows) y verifica con `browser_navigate` a `http://127.0.0.1:PUERTO`.
   - Usa `browser_snapshot` y `browser_screenshot` para comprobar que se ve y funciona; corrige lo que falle.
6. **Entrega**: indica la ruta de los archivos, cómo abrirla/ejecutarla y un resumen breve de lo hecho.
