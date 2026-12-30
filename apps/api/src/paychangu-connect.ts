import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const API_ORIGIN = "https://api.paychangu.com";
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function encryptionKey(value: string): Buffer {
  if (/^[a-f0-9]{64}$/i.test(value)) return Buffer.from(value, "hex");
  const decoded = Buffer.from(value, "base64");
  if (!/^[A-Za-z0-9_+/-]{43}=?$/.test(value) || decoded.length !== 32) throw new Error("PayChangu token encryption is not configured with a valid 32-byte key.");
  return decoded;
}

export type EncryptedPayChanguToken = { ciphertext: string; iv: string; tag: string };
export function encryptPayChanguAccessToken(token: string, key: string): EncryptedPayChanguToken {
  if (!token || token.length < 20) throw new Error("PayChangu returned an invalid access token.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(key), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}
export function decryptPayChanguAccessToken(value: EncryptedPayChanguToken, key: string): string {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(key), Buffer.from(value.iv, "base64"));
  decipher.setAuthTag(Buffer.from(value.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(value.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

export async function createPayChanguConnectLink(input: {
  clientId: string; platformSecretKey: string; redirectUri: string; mode: "test" | "live";
  webhookUrl?: string; webhookSecret?: string; state: string; fetcher?: typeof fetch;
}): Promise<string> {
  if (!input.clientId || !input.platformSecretKey || !input.state) throw new Error("PayChangu Connect is not configured.");
  const url = new URL(`${API_ORIGIN}/connect/authorize-link`);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", "payments:write payments:read");
  url.searchParams.set("mode", input.mode);
  if (input.webhookUrl) url.searchParams.set("wh_url", input.webhookUrl);
  if (input.webhookSecret) url.searchParams.set("wh_secret", input.webhookSecret);
  url.searchParams.set("state", input.state);
  const response = await (input.fetcher ?? fetch)(url, {
    method: "POST", headers: { Accept: "application/json", Authorization: `Bearer ${input.platformSecretKey}` },
    signal: AbortSignal.timeout(15000),
  });
  const payload: unknown = await response.json().catch(() => null);
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  const candidate = data && (typeof data.url === "string" ? data.url
    : typeof data.connect_url === "string" ? data.connect_url
    : typeof data.authorization_url === "string" ? data.authorization_url : null);
  if (!response.ok || !isRecord(payload) || payload.status !== "success" || !candidate) {
    throw new Error("PayChangu could not create a Connect authorisation link.");
  }
  const parsed = new URL(candidate);
  if (parsed.protocol !== "https:" || !/(^|\\.)paychangu\\.com$/i.test(parsed.hostname)) {
    throw new Error("PayChangu returned an invalid Connect authorisation URL.");
  }
  return parsed.toString();
}

export async function getPayChanguConnectedMerchant(input: {
  accessToken: string; fetcher?: typeof fetch;
}): Promise<{ merchantId: string | null; merchantName: string | null; merchantEmail: string | null }> {
  const response = await (input.fetcher ?? fetch)(`${API_ORIGIN}/connect/user`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${input.accessToken}` },
    signal: AbortSignal.timeout(15000),
  });
  const payload: unknown = await response.json().catch(() => null);
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  if (!response.ok || !data) throw new Error("PayChangu could not verify the connected merchant account.");
  const id = data.id ?? data.user_id ?? data.merchant_id;
  const name = data.name ?? data.business_name ?? data.full_name;
  const email = data.email;
  return {
    merchantId: typeof id === "string" || typeof id === "number" ? String(id) : null,
    merchantName: typeof name === "string" ? name.slice(0, 160) : null,
    merchantEmail: typeof email === "string" ? email.slice(0, 254) : null,
  };
}
