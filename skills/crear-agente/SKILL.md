---
name: crear-agente
description: Crea un agente ayudante especializado y le delega trabajo cuando el usuario pide un asistente para una tarea.
---

# Crear un agente ayudante

Úsala cuando el usuario pida «crea un agente que…», «un ayudante para…», «alguien que se encargue de…».

1. Define con claridad: **nombre**, **rol**, **instrucciones** (qué hace, cómo y con qué formato responde) y **persona** base (adria, nova, forge o pulse).
2. Créalo con `agent_create`.
3. Delégale la primera tarea con `delegate` (puedes indicar un `channel` para publicar el resultado en el canal del equipo).
4. Si va a repetir un proceso, crea también un workflow con la pestaña Flujos o pide al usuario guardarlo.
5. Confirma al usuario: nombre del agente, para qué sirve y cómo pedirle trabajo.
