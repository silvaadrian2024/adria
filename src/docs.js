import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const TEXT_EXT = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "xml", "html", "htm", "css", "js", "mjs", "cjs",
  "ts", "tsx", "jsx", "py", "java", "c", "cpp", "h", "cs", "go", "rs", "rb", "php", "sql", "sh", "ps1",
  "bat", "cmd", "yml", "yaml", "toml", "ini", "log", "env", "conf", "srt", "vtt",
]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif"]);

export function kindOf(name, mime = "") {
  const ext = String(name).split(".").pop().toLowerCase();
  if (String(mime).startsWith("image/") || IMAGE_EXT.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (["docx", "pptx", "xlsx"].includes(ext)) return "office";
  if (TEXT_EXT.has(ext) || String(mime).startsWith("text/") || /json|xml|javascript/.test(mime)) return "text";
  return "other";
}

/* ----------------------------- ZIP / Office ------------------------------ */

function readZipEntries(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count && offset + 46 <= buffer.length; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    entries.push({ name, method, data: buffer.subarray(start, start + compSize) });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function zipText(entry) {
  try {
    if (entry.method === 0) return entry.data.toString("utf8");
    if (entry.method === 8) return zlib.inflateRawSync(entry.data).toString("utf8");
  } catch {
    /* ignore */
  }
  return "";
}

function decodeXml(text) {
  return String(text)
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function extractOffice(buffer, ext) {
  const entries = readZipEntries(buffer);
  const parts = [];
  if (ext === "docx") {
    for (const entry of entries) {
      if (/^word\/(document|header\d*|footer\d*)\.xml$/.test(entry.name)) {
        const xml = zipText(entry).replace(/<\/w:p>/g, "\n").replace(/<w:tab\/>/g, "\t").replace(/<w:br\/>/g, "\n");
        parts.push(decodeXml(xml));
      }
    }
  } else if (ext === "pptx") {
    const slides = entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of slides) parts.push(decodeXml(zipText(entry).replace(/<\/a:p>/g, "\n")));
  } else if (ext === "xlsx") {
    const shared = [];
    const sharedEntry = entries.find((e) => e.name === "xl/sharedStrings.xml");
    if (sharedEntry) {
      for (const m of zipText(sharedEntry).matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(decodeXml(m[1]));
    }
    const sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
    for (const sheet of sheets) {
      const xml = zipText(sheet);
      const rows = [];
      for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const cm of rm[1].matchAll(/<c[^>]*?(?:\st="([^"]*)")?[^>]*>([\s\S]*?)<\/c>/g)) {
          const type = cm[1];
          const inner = cm[2];
          const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
          const t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? "";
          cells.push(type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? decodeXml(t) : decodeXml(v));
        }
        rows.push(cells.join("\t"));
      }
      parts.push(rows.join("\n"));
    }
  }
  return parts.join("\n\n").trim();
}

/* ---------------------------------- PDF ---------------------------------- */

function decodePdfString(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next >= "0" && next <= "7") {
      let oct = next;
      while (oct.length < 3 && raw[i + 1] >= "0" && raw[i + 1] <= "7") oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (next === "\n" || next === "\r") {
      /* continuación de línea */
    } else out += next;
  }
  return out;
}

function extractPdf(buffer) {
  const lat = buffer.toString("latin1");
  const chunks = [];
  const streamRe = /stream\r?\n/g;
  let match;
  while ((match = streamRe.exec(lat))) {
    const start = match.index + match[0].length;
    const end = lat.indexOf("endstream", start);
    if (end < 0) break;
    const raw = buffer.subarray(start, end);
    let text = "";
    try {
      text = zlib.inflateSync(raw).toString("latin1");
    } catch {
      text = raw.toString("latin1");
    }
    if (!/\bTj\b|\bTJ\b/.test(text)) {
      streamRe.lastIndex = end + 9;
      continue;
    }
    for (const bt of text.matchAll(/BT([\s\S]*?)ET/g)) {
      const block = bt[1];
      let line = "";
      for (const sm of block.matchAll(/\(((?:\\.|[^\\)])*)\)\s*(?:Tj|')|\[((?:[^\]\\]|\\.)*)\]\s*TJ/g)) {
        if (sm[1] !== undefined) {
          line += decodePdfString(sm[1]);
        } else {
          for (const part of sm[2].matchAll(/\(((?:\\.|[^\\)])*)\)|(-?\d+(?:\.\d+)?)/g)) {
            if (part[1] !== undefined) line += decodePdfString(part[1]);
            else if (Number(part[2]) < -180) line += " ";
          }
        }
      }
      if (line.trim()) chunks.push(line);
    }
    streamRe.lastIndex = end + 9;
  }
  return chunks.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ------------------------------ API pública ------------------------------ */

/** Extrae texto de un archivo local (txt/código/PDF/DOCX/PPTX/XLSX). */
export function extractDocument(filePath, name = path.basename(filePath), mime = "") {
  const ext = String(name).split(".").pop().toLowerCase();
  const kind = kindOf(name, mime);
  try {
    if (kind === "image") {
      const stat = fs.statSync(filePath);
      return { kind, text: "", note: `Imagen (${Math.round(stat.size / 1024)} KB).` };
    }
    const buffer = fs.readFileSync(filePath);
    if (kind === "pdf") {
      const text = extractPdf(buffer);
      return {
        kind,
        text: text.slice(0, 120000),
        note: text.length < 20 ? "PDF sin texto extraíble (puede ser escaneado; requiere OCR o visión)." : "",
      };
    }
    if (kind === "office") {
      const text = extractOffice(buffer, ext);
      return { kind, text: text.slice(0, 120000), note: text ? "" : "No se pudo extraer texto del documento." };
    }
    if (kind === "text") {
      return { kind, text: buffer.toString("utf8").slice(0, 120000), note: "" };
    }
    return { kind, text: "", note: "Formato binario no soportado para extracción de texto." };
  } catch (error) {
    return { kind, text: "", note: `Error leyendo ${name}: ${error.message}` };
  }
}
