const $ = (selector) => document.querySelector(selector);

function getConfig() {
  return new Promise((resolve) =>
    chrome.storage.local.get({ server: "https://silva.tailf0deff.ts.net:8443", token: "" }, resolve),
  );
}

function setStatus(text) {
  $("#status").textContent = text;
}

async function saveConfig() {
  const server = $("#server").value.trim().replace(/\/+$/, "");
  const token = $("#token").value.trim();
  await chrome.storage.local.set({ server, token });
  setStatus("Guardado.");
}

async function askPage() {
  const { server, token } = await getConfig();
  if (!server || !token) {
    setStatus("Configura servidor y token primero.");
    return;
  }
  setStatus("Leyendo la página…");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let pageText = "";
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => (document.body ? document.body.innerText.slice(0, 12000) : ""),
    });
    pageText = result?.result ?? "";
  } catch {
    setStatus("No se pudo leer esta página.");
    return;
  }
  const prompt = $("#prompt").value.trim() || "Resume esta página.";
  setStatus("Adria está pensando…");
  try {
    const response = await fetch(`${server}/v1/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-adria-token": token },
      body: JSON.stringify({
        message: `${prompt}\n\nPágina: ${tab.title} (${tab.url})\n\nContenido:\n${pageText}`,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    const reply = $("#reply");
    reply.style.display = "block";
    reply.textContent = data.reply || "(sin respuesta)";
    setStatus("Listo.");
  } catch (error) {
    setStatus(`Error: ${error.message}`);
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const config = await getConfig();
  $("#server").value = config.server;
  $("#token").value = config.token;
  $("#save").addEventListener("click", saveConfig);
  $("#send").addEventListener("click", askPage);
  $("#open").addEventListener("click", async () => {
    const { server } = await getConfig();
    chrome.tabs.create({ url: server });
  });
});
