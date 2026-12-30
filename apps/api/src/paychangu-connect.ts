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

// Provider messages are useful for diagnosis, but must never allow credentials,
// tokens, URLs or arbitrary long values into application logs.
function safeProviderMessage(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.trim()
    .replace(/https?:\/\/\S+/gi, "[URL]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(token|secret|password|authorization|api[_ -]?key)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
    .replace(/[A-Za-z0-9_+/=-]{40,}/g, "[REDACTED]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 240);
}

// Report only response structure. Never log arbitrary provider values, URLs,
// tokens, credentials, or the raw response body.
function safePayloadShape(value: unknown): string {
  if (!isRecord(value)) return `payload_type=${Array.isArray(value) ? "array" : typeof value}`;
  const keys = Object.keys(value).slice(0, 20).sort();
  const data = isRecord(value.data) ? value.data : null;
  const dataKeys = data ? Object.keys(data).slice(0, 20).sort() : [];
  const params = isRecord(value.params) ? value.params : null;
  const paramsKeys = params ? Object.keys(params).slice(0, 20).sort() : [];
  const urlFields = ["url", "connect_url", "authorization_url"];
  const urlFieldTypes = urlFields
    .filter((key) => Object.prototype.hasOwnProperty.call(data ?? {}, key))
    .map((key) => `${key}:${typeof data?.[key]}`);
  return [
    `payload_keys=${keys.join(",") || "none"}`,
    `data_type=${value.data === undefined ? "missing" : Array.isArray(value.data) ? "array" : typeof value.data}`,
    `data_keys=${dataKeys.join(",") || "none"}`,
    `url_field_types=${urlFieldTypes.join(",") || "none"}`,
    `top_level_url_type=${value.url === undefined ? "missing" : typeof value.url}`,
    `params_type=${value.params === undefined ? "missing" : Array.isArray(value.params) ? "array" : typeof value.params}`,
    `params_keys=${paramsKeys.join(",") || "none"}`,
  ].join("; ");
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
  webhookUrl?: string; webhookSecret?: string; fetcher?: typeof fetch;
}): Promise<string> {
  if (!input.clientId || !input.platformSecretKey) throw new Error("PayChangu Connect is not configured.");
  const url = new URL(`${API_ORIGIN}/connect/authorize-link`);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", "payments:write payments:read");
  url.searchParams.set("mode", input.mode);
  if (input.webhookUrl) url.searchParams.set("wh_url", input.webhookUrl);
  if (input.webhookSecret) url.searchParams.set("wh_secret", input.webhookSecret);

  let response: Response;
  try {
    response = await (input.fetcher ?? fetch)(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.platformSecretKey}`,
      },
      // PayChangu's API introduction requires JSON content type for API
      // requests. Send an explicit empty JSON object for this query-driven POST.
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network_error";
    throw new Error(`PayChangu Connect request failed before receiving a response (${reason}).`);
  }

  const payload: unknown = await response.json().catch(() => null);
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  const dataCandidate = data && (typeof data.url === "string" ? data.url
    : typeof data.connect_url === "string" ? data.connect_url
    : typeof data.authorization_url === "string" ? data.authorization_url : null);
  // PayChangu Connect returns its generated link at the top level alongside
  // params, unlike the standard checkout response envelope.
  const topLevelCandidate = isRecord(payload) && typeof payload.url === "string" ? payload.url : null;
  const candidate = dataCandidate ?? topLevelCandidate;
  const statusAccepted = isRecord(payload) && (
    payload.status === "success" || (topLevelCandidate !== null && payload.status === undefined)
  );
  if (!response.ok || !isRecord(payload) || !statusAccepted || !candidate) {
    const providerStatus = isRecord(payload) ? safeProviderMessage(payload.status) ?? "unavailable" : "unavailable";
    const providerMessage = isRecord(payload)
      ? safeProviderMessage(payload.message ?? payload.error_description ?? payload.error)
      : null;
    const shape = safePayloadShape(payload);
    throw new Error(
      `PayChangu Connect rejected the authorisation-link request (http_status=${response.status}; provider_status=${providerStatus}; provider_message=${providerMessage ?? "unavailable"}; ${shape}).`,
    );
  }
  let parsed: URL;
  try { parsed = new URL(candidate); }
  catch { throw new Error("PayChangu returned a malformed Connect authorisation URL."); }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    (parsed.port && parsed.port !== "443") ||
    !/(^|\.)paychangu\.com$/i.test(parsed.hostname)
  ) {
    throw new Error(`PayChangu returned an invalid Connect authorisation URL. (${safePayloadShape(payload)})`);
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
  if (!response.ok || !data) {
    throw new Error(`PayChangu could not verify the connected merchant account (http_status=${response.status}; ${safePayloadShape(payload)}).`);
  }

  // The public Connect docs do not define the /connect/user response schema.
  // Inspect only known structural containers and safe field types; never values.
  const nested = ["user", "merchant", "account", "business"]
    .map((key) => [key, isRecord(data[key]) ? data[key] as Record<string, unknown> : null] as const)
    .filter((entry): entry is readonly [string, Record<string, unknown>] => entry[1] !== null);
  const idKeys = ["id", "user_id", "merchant_id", "account_id", "business_id"];
  const business = isRecord(data.business) ? data.business : null;
  const candidates: Array<{ source: string; value: unknown }> = [
    ...idKeys.map((key) => ({ source: `data.${key}`, value: data[key] })),
    ...nested.flatMap(([container, record]) =>
      idKeys.map((key) => ({ source: `data.${container}.${key}`, value: record[key] }))),
    // PayChangu's /connect/user response identifies the connected merchant
    // through data.business.reference rather than a conventional id field.
    { source: "data.business.reference", value: business?.reference },
  ];
  const selected = candidates.find(({ value }) =>
    (typeof value === "string" && value.trim().length > 0) ||
    (typeof value === "number" && Number.isFinite(value)));
  if (!selected) {
    const nestedShape = nested.map(([key, record]) =>
      `${key}_keys=${Object.keys(record).filter((item) => /^[a-zA-Z0-9_-]{1,40}$/.test(item)).slice(0, 20).sort().join(",") || "none"}`);
    const idTypes = candidates
      .filter(({ value }) => value !== undefined)
      .map(({ source, value }) => `${source}:${value === null ? "null" : typeof value}`);
    throw new Error(
      `PayChangu did not return a merchant account identifier (http_status=${response.status}; payload_keys=${isRecord(payload) ? Object.keys(payload).filter((key) => /^[a-zA-Z0-9_-]{1,40}$/.test(key)).slice(0, 20).sort().join(",") : "unavailable"}; data_keys=${Object.keys(data).filter((key) => /^[a-zA-Z0-9_-]{1,40}$/.test(key)).slice(0, 30).sort().join(",") || "none"}; nested=${nestedShape.join(";") || "none"}; id_field_types=${idTypes.join(",") || "none"}).`,
    );
  }
  const user = isRecord(data.user) ? data.user : null;
  const name = business?.name ?? data.business_name ?? data.name ?? data.full_name ?? user?.name;
  const email = user?.email ?? data.email;
  return {
    merchantId: String(selected.value).trim(),
    merchantName: typeof name === "string" ? name.slice(0, 160) : null,
    merchantEmail: typeof email === "string" ? email.slice(0, 254) : null,
  };
}
