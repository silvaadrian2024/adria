// Servidor MCP de prueba: implementa initialize, tools/list y tools/call.
let buffer = "";

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      continue;
    }
    if (request.method === "initialize") {
      send({
        id: request.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "echo", version: "1.0.0" },
        },
      });
    } else if (request.method === "tools/list") {
      send({
        id: request.id,
        result: {
          tools: [
            {
              name: "echo",
              description: "Devuelve el texto recibido.",
              inputSchema: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
            },
          ],
        },
      });
    } else if (request.method === "tools/call") {
      send({
        id: request.id,
        result: { content: [{ type: "text", text: String(request.params?.arguments?.text ?? "") }] },
      });
    } else if (request.id != null) {
      send({ id: request.id, result: {} });
    }
  }
});
