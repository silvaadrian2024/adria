import fs from "node:fs";
import path from "node:path";

const base = path.join(process.env.USERPROFILE, "OneDrive", "Documentos", "PROYECTOS");
const names = ["PENDIENTES.md", "PENDIENTE-GENERAR.md", "ESTADO.md", "STATUS.md", "PROGRESS.md", "progress.md", "activeContext.md", "FALTANTES.md", "RESUMEN.md", "ficha.md", "README.md"];

for (const proj of fs.readdirSync(base)) {
  const d = path.join(base, proj);
  if (!fs.statSync(d).isDirectory()) continue;
  for (const n of names) {
    const f = path.join(d, n);
    if (!fs.existsSync(f)) continue;
    const txt = fs.readFileSync(f, "utf8");
    const lines = txt.split(/\r?\n/);
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^\s*#{1,4}\s.*(pendiente|falta|por hacer|bloqueante|pr[oó]xim|siguiente)/i.test(l)) {
        hits.push(l.trim());
        for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
          if (/^\s*#{1,4}\s/.test(lines[j])) break;
          if (lines[j].trim()) hits.push("   " + lines[j].trim().slice(0, 160));
        }
      }
    }
    if (hits.length) {
      console.log("### " + proj + " / " + n);
      console.log(hits.slice(0, 25).join("\n"));
      console.log();
    }
  }
}
