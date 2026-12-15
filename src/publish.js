import crypto from "node:crypto";

function enc(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

/** Firma OAuth 1.0a (HMAC-SHA1) para la API de X. */
export function oauth1Header({ method, url, credentials, extra = {} }) {
  const oauth = {
    oauth_consumer_key: credentials.apiKey,
    oauth_nonce: crypto.randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: credentials.accessToken,
    oauth_version: "1.0",
  };
  const params = { ...oauth, ...extra };
  const paramString = Object.keys(params)
    .sort()
    .map((key) => `${enc(key)}=${enc(params[key])}`)
    .join("&");
  const base = `${method.toUpperCase()}&${enc(url)}&${enc(paramString)}`;
  const key = `${enc(credentials.apiSecret)}&${enc(credentials.accessTokenSecret)}`;
  const signature = crypto.createHmac("sha1", key).update(base).digest("base64");
  const header = Object.entries({ ...oauth, oauth_signature: signature })
    .map(([k, v]) => `${enc(k)}="${enc(v)}"`)
    .join(", ");
  return `OAuth ${header}`;
}

async function readResponse(response) {
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  if (!response.ok) {
    const message = data?.error?.message ?? data?.title ?? data?.message ?? text.slice(0, 300);
    throw new Error(`HTTP ${response.status}: ${message}`);
  }
  return data;
}

async function postJson(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return readResponse(response);
}

async function postForm(url, fields) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  return readResponse(response);
}

/**
 * Publica una publicación en la red configurada.
 * Requiere credenciales en config.social.accounts.<canal>.
 * Si no hay credenciales para el canal, usa accounts.webhook si existe.
 */
export async function publishPost(config, post) {
  const accounts = config.social?.accounts ?? {};
  const channel = String(post.channel).toLowerCase();
  const account = accounts[channel] ?? {};

  if (channel === "facebook" || account.kind === "facebook") {
    const { pageId, accessToken } = account;
    if (!pageId || !accessToken) {
      throw new Error("Facebook no configurado: añade social.accounts.facebook {pageId, accessToken}.");
    }
    const data = await postForm(`https://graph.facebook.com/v21.0/${pageId}/feed`, {
      message: post.content,
      ...(post.media && /^https?:\/\//.test(post.media) ? { link: post.media } : {}),
      access_token: accessToken,
    });
    return { ok: true, channel, id: data.id, response: data };
  }

  if (channel === "instagram" || account.kind === "instagram") {
    const { igUserId, accessToken } = account;
    if (!igUserId || !accessToken) {
      throw new Error("Instagram no configurado: añade social.accounts.instagram {igUserId, accessToken}.");
    }
    if (!post.media || !/^https?:\/\//.test(post.media)) {
      throw new Error("Instagram requiere media con URL pública (imagen o vídeo).");
    }
    const container = await postForm(`https://graph.facebook.com/v21.0/${igUserId}/media`, {
      image_url: post.media,
      caption: post.content,
      access_token: accessToken,
    });
    const published = await postForm(`https://graph.facebook.com/v21.0/${igUserId}/media_publish`, {
      creation_id: container.id,
      access_token: accessToken,
    });
    return { ok: true, channel, id: published.id, creationId: container.id, response: published };
  }

  if (channel === "whatsapp" || account.kind === "whatsapp") {
    const { phoneNumberId, to, accessToken } = account;
    if (!phoneNumberId || !to || !accessToken) {
      throw new Error("WhatsApp no configurado: añade social.accounts.whatsapp {phoneNumberId, to, accessToken}.");
    }
    const data = await postJson(
      `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
      {
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: { body: post.content },
      },
      { authorization: `Bearer ${accessToken}` },
    );
    return { ok: true, channel, id: data.messages?.[0]?.id, response: data };
  }

  if (channel === "x" || channel === "twitter" || account.kind === "x") {
    const { apiKey, apiSecret, accessToken, accessTokenSecret } = account;
    if (!apiKey || !apiSecret || !accessToken || !accessTokenSecret) {
      throw new Error("X no configurado: añade social.accounts.x {apiKey, apiSecret, accessToken, accessTokenSecret}.");
    }
    const url = "https://api.x.com/2/tweets";
    const authorization = oauth1Header({
      method: "POST",
      url,
      credentials: { apiKey, apiSecret, accessToken, accessTokenSecret },
    });
    const data = await postJson(url, { text: post.content }, { authorization });
    return { ok: true, channel, id: data.data?.id, response: data };
  }

  const webhook = account.webhook ?? accounts.webhook;
  if (webhook?.url) {
    const data = await postJson(
      webhook.url,
      { channel, content: post.content, media: post.media, postId: post.id },
      webhook.secret ? { "x-adria-secret": webhook.secret } : {},
    );
    return { ok: true, channel, id: data.id ?? null, response: data };
  }

  throw new Error(
    `Canal "${channel}" sin credenciales. Configura social.accounts.${channel} en adria.config.json ` +
      `(facebook, instagram, whatsapp, x o un webhook).`,
  );
}
