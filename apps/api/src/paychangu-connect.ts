import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const API_ORIGIN = "https://api.paychangu.com";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findPayChanguUrl(value: unknown, depth = 0): string | null {
  if (depth > 6) return null;
  if (typeof value === "string") {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.hash
        && /(^|\\.)paychangu\\.com$/i.test(url.hostname) ? url.toString() : null;
    } catch { return null; }
  }
  if (Array.isArray(value)) {
    for (const item of value) { const found = findPayChanguUrl(item, depth + 1); if (found) return found; }
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (/url|link|redirect|authorize/i.test(key)) {
        const found = findPayChanguUrl(item, depth + 1);
        if (found) return found;
      }
    }
    for (const item of Object.values(value)) {
      const found = findPayChanguUrl(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

export async function createPayChanguConnectLink(input: {
  clientId: string;
  secretKey: string;
  redirectUri: string;
  mode: "test" | "live";
  webhookUrl: string;
  webhookSecret: string;
  fetcher?: typeof fetch;
}): Promise<string> {
  if (!input.clientId.trim() || !input.secretKey.trim() || !input.webhookSecret.trim()) {
    throw new Error("PayChangu Connect credentials are not configured.");
  }
  for (const [field, value] of [["redirectUri", input.redirectUri], ["webhookUrl", input.webhookUrl]] as const) {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error(`${field} must be a valid HTTPS URL.`); }
    if (url.protocol !== "https:" || url.username || url.password || url.hash) {
      throw new Error(`${field} must be a public HTTPS URL.`);
    }
  }
  const query = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: "payments:write payments:read",
    mode: input.mode,
    wh_url: input.webhookUrl,
    wh_secret: input.webhookSecret,
  });
  const response = await (input.fetcher ?? fetch)(`${API_ORIGIN}/connect/authorize-link?${query.toString()}`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${input.secretKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  const link = findPayChanguUrl(payload);
  const providerStatus = isRecord(payload) && typeof payload.status === "string" ? payload.status.toLowerCase() : null;
  if (!response.ok || (providerStatus !== null && providerStatus !== "success") || !link) {
    throw new Error("PayChangu could not create a Connect authorization link.");
  }
  return link;
}

export async function verifyPayChanguConnectedAccount(input: {
  accessToken: string;
  fetcher?: typeof fetch;
}): Promise<{ accountId?: string; accountName?: string }> {
  if (!input.accessToken || input.accessToken.trim() !== input.accessToken || input.accessToken.length < 20) {
    throw new Error("PayChangu Connect access token is invalid.");
  }
  const response = await (input.fetcher ?? fetch)(`${API_ORIGIN}/connect/user`, {
    method: "GET",
    headers: { Accept: "application/json", Authorization: `Bearer ${input.accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  const providerStatus = isRecord(payload) && typeof payload.status === "string" ? payload.status.toLowerCase() : null;
  if (!response.ok || !isRecord(payload) || (providerStatus !== null && providerStatus !== "success")) {
    throw new Error("PayChangu could not verify the connected account.");
  }
  const data = isRecord(payload.data) ? payload.data : payload;
  if (Object.keys(data).length === 0) throw new Error("PayChangu returned an empty connected account profile.");
  const accountId = [data.id, data.account_id, data.merchant_id, data.user_id]
    .find(value => typeof value === "string" && value.trim());
  const accountName = [data.business_name, data.name, data.account_name]
    .find(value => typeof value === "string" && value.trim());
  return {
    ...(typeof accountId === "string" ? { accountId: accountId.slice(0, 160) } : {}),
    ...(typeof accountName === "string" ? { accountName: accountName.slice(0, 160) } : {}),
  };
}

function encryptionKey(value: string): Buffer {
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error("PAYCHANGU_TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters.");
  return Buffer.from(value, "hex");
}

export function encryptPayChanguAccessToken(token: string, key: string): {
  ciphertext: string; iv: string; tag: string;
} {
  if (!token || token.trim() !== token) throw new Error("PayChangu access token is invalid.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(key), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

export function decryptPayChanguAccessToken(input: {
  ciphertext: string; iv: string; tag: string; key: string;
}): string {
  const iv = Buffer.from(input.iv, "base64");
  const tag = Buffer.from(input.tag, "base64");
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Stored PayChangu token encryption metadata is invalid.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(input.key), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(input.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
