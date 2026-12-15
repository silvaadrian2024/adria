/**
 * Diff unificado mínimo (LCS) sin dependencias.
 * Devuelve un texto tipo:
 *   @@ -1,3 +1,3 @@
 *    contexto
 *   -viejo
 *   +nuevo
 */
export function unifiedDiff(oldText, newText, { context = 3, maxCells = 400_000 } = {}) {
  const a = String(oldText ?? "").split(/\r?\n/);
  const b = String(newText ?? "").split(/\r?\n/);
  if (a.length === 1 && a[0] === "" && b.length === 1 && b[0] === "") return "";
  if (a.length * b.length > maxCells) {
    return `(diff omitido: ${a.length} → ${b.length} líneas)`;
  }

  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: " ", text: a[i], ai: i, bi: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "-", text: a[i], ai: i, bi: j });
      i++;
    } else {
      ops.push({ type: "+", text: b[j], ai: i, bi: j });
      j++;
    }
  }
  while (i < n) ops.push({ type: "-", text: a[i], ai: i++, bi: j });
  while (j < m) ops.push({ type: "+", text: b[j], ai: i, bi: j++ });

  const changed = ops
    .map((op, index) => (op.type === " " ? -1 : index))
    .filter((index) => index >= 0);
  if (!changed.length) return "";

  // Agrupa cambios cercanos en hunks.
  const hunks = [];
  for (const index of changed) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length - 1, index + context);
    const last = hunks[hunks.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else hunks.push({ start, end });
  }

  const out = [];
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1);
    const aStart = slice.find((op) => op.type !== "+")?.ai ?? slice[0].ai;
    const bStart = slice.find((op) => op.type !== "-")?.bi ?? slice[0].bi;
    const aCount = slice.filter((op) => op.type !== "+").length;
    const bCount = slice.filter((op) => op.type !== "-").length;
    out.push(`@@ -${aStart + 1},${aCount} +${bStart + 1},${bCount} @@`);
    for (const op of slice) out.push(`${op.type}${op.text}`);
  }
  return out.join("\n");
}
