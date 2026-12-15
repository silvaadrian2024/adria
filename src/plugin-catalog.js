export const CATALOG = [
  {
    id: "investigacion-web",
    name: "Investigación web",
    tagline: "Investiga con fuentes y citas",
    category: "Investigación",
    icon: "🔎",
    type: "skill",
    description: "Metodología para investigar un tema, contrastar fuentes y entregar un informe citado.",
    skill: {
      description: "Investiga un tema con fuentes, separa hechos de inferencias y entrega un informe citado.",
      body: `## Cuándo usarla
Cuando el usuario pida investigar, comparar o documentar algo.

## Pasos
1. Aclara alcance y pregunta clave; si falta contexto, asume lo razonable y decláralo.
2. Busca con \`fetch_url\` o el navegador automático (\`browser_navigate\`, \`browser_snapshot\`, \`browser_read\`).
3. Contrasta al menos 2 fuentes independientes cuando sea posible.
4. Separa **Hechos**, **Inferencias** y **Desconocido**.
5. Entrega: resumen ejecutivo, hallazgos con URL, riesgos y siguientes pasos.`,
    },
  },
  {
    id: "redaccion-seo",
    name: "Redacción SEO",
    tagline: "Contenido que posiciona",
    category: "Marketing",
    icon: "✍️",
    type: "skill",
    description: "Escribe artículos y publicaciones optimizados para búsqueda sin sonar robótico.",
    skill: {
      description: "Redacta contenido SEO claro, con intención de búsqueda, estructura y llamada a la acción.",
      body: `## Pasos
1. Define intención de búsqueda y palabra clave principal.
2. Propón 3 títulos y elige el más claro.
3. Estructura: H1, introducción con la promesa, H2/H3, FAQ y CTA.
4. Escribe párrafos cortos, ejemplos concretos y datos verificables.
5. Revisa densidad natural de la palabra clave; evita relleno.
6. Entrega título, meta descripción y slug.`,
    },
  },
  {
    id: "email-profesional",
    name: "Emails profesionales",
    tagline: "Correos claros y accionables",
    category: "Productividad",
    icon: "📧",
    type: "skill",
    description: "Redacta correos y respuestas con tono profesional, asunto claro y llamada a la acción.",
    skill: {
      description: "Redacta correos profesionales breves con asunto, contexto y siguiente paso.",
      body: `## Pasos
1. Identifica destinatario, objetivo y tono.
2. Asunto de máximo 8 palabras.
3. Estructura: saludo, contexto en 1-2 líneas, petición concreta, cierre.
4. Máximo 150 palabras salvo que pidan más detalle.
5. Ofrece una versión corta y una formal.`,
    },
  },
  {
    id: "analisis-datos",
    name: "Análisis de datos",
    tagline: "CSV y tablas con conclusiones",
    category: "Datos",
    icon: "📊",
    type: "skill",
    description: "Analiza archivos CSV/Excel, calcula métricas y explica hallazgos con claridad.",
    skill: {
      description: "Analiza datos tabulares, calcula métricas y entrega hallazgos accionables.",
      body: `## Pasos
1. Lee el archivo con \`read_document\` o \`read_file\`.
2. Revisa columnas, tipos, nulos y duplicados.
3. Ejecuta cálculos con \`run_shell\` (Node o PowerShell) cuando hagan falta.
4. Presenta tabla resumen + 3-5 hallazgos + limitaciones.
5. Si haces una gráfica, indícala en texto o genera un SVG/HTML.`,
    },
  },
  {
    id: "presentaciones",
    name: "Presentaciones",
    tagline: "Guiones de diapositivas",
    category: "Productividad",
    icon: "📽️",
    type: "skill",
    description: "Convierte un tema en una presentación con narrativa, títulos y notas por diapositiva.",
    skill: {
      description: "Crea el guion de una presentación con narrativa y notas por diapositiva.",
      body: `## Pasos
1. Define audiencia, objetivo y duración.
2. Diseña la narrativa en 3 actos: contexto, idea central, acción.
3. Por diapositiva: título, 3 bullets máximo y notas del expositor.
4. Cierra con resumen y siguiente paso.`,
    },
  },
  {
    id: "traductor",
    name: "Traductor",
    tagline: "Traducción natural",
    category: "Idiomas",
    icon: "🌐",
    type: "skill",
    description: "Traduce textos conservando tono, formato y terminología técnica.",
    skill: {
      description: "Traduce textos manteniendo tono, formato y terminología.",
      body: `## Pasos
1. Detecta idioma origen y variante regional.
2. Traduce conservando formato Markdown/código.
3. Mantén nombres propios y términos técnicos; si dudas, deja el original entre paréntesis.
4. Si hay ambigüedad, ofrece la alternativa principal y una nota breve.`,
    },
  },
  {
    id: "resumen-reuniones",
    name: "Resumen de reuniones",
    tagline: "Notas a decisiones y tareas",
    category: "Productividad",
    icon: "🗒️",
    type: "skill",
    description: "Convierte transcripciones o notas en decisiones, tareas con responsable y fechas.",
    skill: {
      description: "Resume reuniones en decisiones, tareas con responsable y riesgos.",
      body: `## Pasos
1. Lee la transcripción o notas adjuntas.
2. Extrae: asistentes, decisiones, tareas (responsable + fecha), riesgos y pendientes.
3. Si el usuario lo pide, agenda las tareas con \`agenda_add\`.
4. Entrega el resumen en menos de 300 palabras.`,
    },
  },
  {
    id: "filesystem",
    name: "Archivos (MCP)",
    tagline: "Servidor MCP de archivos",
    category: "Sistema",
    icon: "🗂️",
    type: "mcp",
    description: "Servidor MCP oficial de sistema de archivos con acceso al workspace.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "{workspace}"],
      env: {},
    },
  },
  {
    id: "memory",
    name: "Memoria MCP",
    tagline: "Grafo de conocimiento persistente",
    category: "Sistema",
    icon: "🧠",
    type: "mcp",
    description: "Servidor MCP de memoria en grafo de conocimiento.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-memory"],
      env: {},
    },
  },
  {
    id: "sequential-thinking",
    name: "Razonamiento secuencial",
    tagline: "Pasos de pensamiento estructurado",
    category: "IA",
    icon: "🪜",
    type: "mcp",
    description: "Servidor MCP para descomponer problemas en pasos revisables.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
      env: {},
    },
  },
  {
    id: "github",
    name: "GitHub (MCP)",
    tagline: "Issues, PRs y repositorios",
    category: "Desarrollo",
    icon: "🐙",
    type: "mcp",
    description: "Servidor MCP de GitHub. Requiere un token personal con permisos de lectura/escritura.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: {
        GITHUB_PERSONAL_ACCESS_TOKEN: { label: "Token personal de GitHub", required: true },
      },
    },
  },
  {
    id: "playwright",
    name: "Playwright MCP",
    tagline: "Navegador para pruebas y scraping",
    category: "Desarrollo",
    icon: "🎭",
    type: "mcp",
    description: "Servidor MCP de Playwright para automatizar y probar sitios web.",
    mcp: {
      command: "npx",
      args: ["-y", "@playwright/mcp@latest"],
      env: {},
    },
  },
  {
    id: "negociacion",
    name: "Negociación",
    tagline: "Prepara y cierra acuerdos",
    category: "Negocios",
    icon: "🤝",
    type: "skill",
    description: "Prepara una negociación: intereses, BATNA, concesiones y guion de conversación.",
    skill: {
      description: "Prepara negociaciones con intereses, alternativas, concesiones y guion.",
      body: `## Pasos
1. Aclara qué quiere cada parte y por qué (intereses, no posiciones).
2. Define tu BATNA (mejor alternativa si no hay acuerdo) y tu límite.
3. Prepara 3 concesiones de bajo costo y alto valor percibido.
4. Anticipa 5 objeciones y sus respuestas.
5. Entrega un guion breve: apertura, propuesta, manejo de objeciones y cierre.`,
    },
  },
  {
    id: "atencion-cliente",
    name: "Atención al cliente",
    tagline: "Respuestas empáticas y resolutivas",
    category: "Negocios",
    icon: "🎧",
    type: "skill",
    description: "Redacta respuestas a clientes: reconocer, explicar, resolver y cerrar.",
    skill: {
      description: "Responde a clientes con empatía, claridad y una solución concreta.",
      body: `## Pasos
1. Reconoce la situación en una frase sincera.
2. Explica la causa sin culpar ni prometer lo que no se puede cumplir.
3. Propón una solución concreta con pasos y tiempos.
4. Ofrece una alternativa si la principal no le sirve.
5. Cierra con una pregunta de confirmación. Tono cálido y profesional.`,
    },
  },
  {
    id: "finanzas-personales",
    name: "Finanzas personales",
    tagline: "Presupuesto y ahorro",
    category: "Finanzas",
    icon: "💰",
    type: "skill",
    description: "Organiza ingresos y gastos, calcula ahorro y propone un plan realista.",
    skill: {
      description: "Analiza ingresos y gastos, calcula ahorro y propone un plan mensual realista.",
      body: `## Pasos
1. Pide o lee ingresos y gastos; clasifícalos (fijos, variables, deuda).
2. Calcula flujo mensual y porcentaje de ahorro.
3. Propón un presupuesto 50/30/20 adaptado y un fondo de emergencia.
4. Señala 3 recortes concretos y su impacto mensual.
5. Aclara que es orientación general, no asesoría financiera regulada.`,
    },
  },
  {
    id: "guion-video",
    name: "Guiones de vídeo corto",
    tagline: "Ganchos para Reels/TikTok",
    category: "Marketing",
    icon: "🎬",
    type: "skill",
    description: "Escribe guiones para vídeos cortos con gancho, desarrollo y llamada a la acción.",
    skill: {
      description: "Escribe guiones para vídeos cortos con gancho en 3 segundos y CTA claro.",
      body: `## Pasos
1. Define público, objetivo y duración (15-60 s).
2. Propón 3 ganchos iniciales distintos y elige el mejor.
3. Estructura: gancho (3 s) → contexto → valor en pasos → CTA.
4. Incluye sugerencias de escena/plano y texto en pantalla.
5. Entrega el guion en tabla: tiempo, voz, visual, texto.`,
    },
  },
  {
    id: "diseno-ui",
    name: "Revisión de diseño UI",
    tagline: "Audita interfaces",
    category: "Diseño",
    icon: "🎨",
    type: "skill",
    description: "Revisa una interfaz (captura o código) y propone mejoras de jerarquía, color y usabilidad.",
    skill: {
      description: "Audita interfaces y propone mejoras concretas de jerarquía, contraste y usabilidad.",
      body: `## Pasos
1. Si te dan una captura, describe qué ves; si es código, léelo.
2. Evalúa: jerarquía visual, alineación, espaciado, contraste (WCAG AA), tipografía y estados (hover/error/vacío).
3. Lista los 5 problemas más importantes con severidad.
4. Propón cambios concretos de CSS/tokens para cada uno.
5. Sugiere una versión mejorada sin rehacer toda la identidad.`,
    },
  },
  {
    id: "profesor-idiomas",
    name: "Profesor de idiomas",
    tagline: "Practica conversando",
    category: "Idiomas",
    icon: "🗣️",
    type: "skill",
    description: "Practica un idioma con correcciones breves, ejemplos y ejercicios adaptados a tu nivel.",
    skill: {
      description: "Practica idiomas con correcciones breves, ejemplos y ejercicios según tu nivel.",
      body: `## Pasos
1. Pregunta idioma y nivel (A1-C2) si no lo sabes.
2. Conversa en el idioma objetivo con frases adecuadas al nivel.
3. Tras cada respuesta del usuario: corrige brevemente, explica por qué y da un ejemplo.
4. Cada 4-5 turnos propón un mini-ejercicio y refuerza lo acertado.`,
    },
  },
  {
    id: "brave-search",
    name: "Brave Search (MCP)",
    tagline: "Búsqueda web para el agente",
    category: "Investigación",
    icon: "🦁",
    type: "mcp",
    description: "Servidor MCP de búsqueda web de Brave. Requiere una API key de Brave Search.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-brave-search"],
      env: { BRAVE_API_KEY: { label: "Brave Search API Key", required: true } },
    },
  },
  {
    id: "slack",
    name: "Slack (MCP)",
    tagline: "Canales y mensajes",
    category: "Comunicación",
    icon: "💬",
    type: "mcp",
    description: "Servidor MCP de Slack para leer y enviar mensajes. Requiere bot token y team ID.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-slack"],
      env: {
        SLACK_BOT_TOKEN: { label: "Slack Bot Token (xoxb-…)", required: true },
        SLACK_TEAM_ID: { label: "Slack Team ID (T…)", required: true },
      },
    },
  },
  {
    id: "google-maps",
    name: "Google Maps (MCP)",
    tagline: "Lugares, rutas y geocodificación",
    category: "Datos",
    icon: "🗺️",
    type: "mcp",
    description: "Servidor MCP de Google Maps. Requiere API key con Maps habilitado.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-google-maps"],
      env: { GOOGLE_MAPS_API_KEY: { label: "Google Maps API Key", required: true } },
    },
  },
  {
    id: "gitlab",
    name: "GitLab (MCP)",
    tagline: "Repos, issues y merge requests",
    category: "Desarrollo",
    icon: "🦊",
    type: "mcp",
    description: "Servidor MCP de GitLab. Requiere token personal y opcionalmente la URL de tu instancia.",
    mcp: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-gitlab"],
      env: {
        GITLAB_PERSONAL_ACCESS_TOKEN: { label: "GitLab Personal Access Token", required: true },
        GITLAB_API_URL: { label: "GitLab API URL (opcional)", required: false },
      },
    },
  },
];
