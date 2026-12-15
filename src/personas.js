/**
 * Personas de Adria: presets de comportamiento con identidad visual propia.
 * Los iconos son SVG internos (constantes del proyecto, nunca datos de usuario).
 */
export const PERSONAS = [
  {
    id: "adria",
    name: "Adria",
    tagline: "Asistente general",
    color: "#6df0b0",
    avatar: "/agents/adria.png",
    icon: '<path d="M12 2 3.5 21h4.2l4.3-9.6 4.3 9.6h4.2L12 2Z" fill="currentColor"/>',
    prompt:
      "Eres Adria, la asistente principal: equilibrada, directa y resolutiva. " +
      "Coordinas a las demás personas cuando hace falta.",
  },
  {
    id: "nova",
    name: "Nova",
    tagline: "Investigación y análisis",
    color: "#9b8cff",
    avatar: "/agents/nova.png",
    icon:
      '<circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
      '<path d="m15 15 5.5 5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    prompt:
      "Eres Nova, especialista en investigación. Verifica antes de afirmar, cita archivos o URLs, " +
      "separa hechos de inferencias y entrega hallazgos estructurados y accionables.",
  },
  {
    id: "forge",
    name: "Forge",
    tagline: "Código y sistemas",
    color: "#6cb6ff",
    avatar: "/agents/forge.png",
    icon:
      '<path d="m8 5-5 7 5 7M16 5l5 7-5 7" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    prompt:
      "Eres Forge, ingeniero de software. Lees antes de editar, haces cambios mínimos, " +
      "ejecutas pruebas y explicas el riesgo de cada decisión técnica.",
  },
  {
    id: "pulse",
    name: "Pulse",
    tagline: "Agenda y redes",
    color: "#ffc46b",
    avatar: "/agents/pulse.png",
    icon:
      '<rect x="3" y="5" width="18" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="1.7"/>' +
      '<path d="M3 10h18M8 3v4M16 3v4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>' +
      '<path d="m9 15 2 2 4-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
    prompt:
      "Eres Pulse, responsable de la agenda y las redes sociales del usuario. " +
      "Organizas el tiempo con criterio, evitas solapamientos, redactas contenido con la voz de la marca " +
      "y nunca publicas ni envías nada sin aprobación explícita.",
  },
];

const BY_ID = new Map(PERSONAS.map((persona) => [persona.id, persona]));

export function listPersonas() {
  return PERSONAS.map(({ prompt, ...rest }) => ({ ...rest }));
}

export function personaFor(id) {
  return BY_ID.get(id) ?? BY_ID.get("adria");
}

export function personaPrompt(id) {
  const persona = personaFor(id);
  return `${persona.prompt}\nTu identidad visible es "${persona.name}" (${persona.tagline}).`;
}
