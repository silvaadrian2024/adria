import fs from "node:fs";
import path from "node:path";

const base = path.join(process.env.USERPROFILE, "OneDrive", "Documentos", "PROYECTOS");
const files = [
  ["INGENIERIA", "PENDIENTES.md"],
  ["quinielas-web", "PENDIENTES.md"],
  ["MIRANDA KIDS", "plan/PENDIENTE-GENERAR.md"],
  ["MIRANDA KIDS", "ESTADO.md"],
  ["EDITORIAL", "ficha.md"],
  ["AINUX", "README.md"],
  ["RIFAS", "AUDITORIA-2026-10-24.md"],
];
for (const [proj, rel] of files) {
  const f = path.join(base, proj, rel);
  console.log("===== " + proj + " / " + rel);
  try {
    console.log(fs.readFileSync(f, "utf8").slice(0, 2200));
  } catch (e) {
    console.log("(no existe)");
  }
  console.log();
}
