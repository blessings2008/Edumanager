import { isIP } from "node:net";

export type ApiConfig = {
  port: number;
  host: string;
  webOrigins: string[];
  trustedProxies: string[];
  supabaseUrl?: string;
  supabasePublishableKey?: string;
  supabaseSecretKey?: string;
  tumasendApiKey?: string;
  tumasendSmsSenderId?: string;
  tumasendWebhookSecret?: string;
  paychanguSecretKey?: string;
  paychanguWebhookSecret?: string;
  paychanguConnectClientId?: string;
  paychanguConnectWebhookSecret?: string;
  paychanguTokenEncryptionKey?: string;
  paychanguMode?: "test" | "live";
  apiPublicUrl?: string;
};

type Environment = Record<string, string | undefined>;

function isValidIpOrCidr(value: string): boolean {
  const [address, prefix, ...extra] = value.split("/");
  if (extra.length > 0 || !address) return false;
  const version = isIP(address);
  if (version === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  const bits = Number(prefix);
  return Number.isInteger(bits) && bits >= 0 && bits <= (version === 4 ? 32 : 128);
}

export function readConfig(env: Environment = process.env): ApiConfig {
  // Render supplies PORT for web services. Keep API_PORT as a local/custom fallback.
  const rawPort = env.PORT ?? env.API_PORT ?? "4000";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT or API_PORT must be an integer between 1 and 65535.");
  }

  const webOrigins = (env.WEB_ORIGIN ?? "http://localhost:5173")
    .split(",").map((origin) => origin.trim()).filter(Boolean);
  if (webOrigins.length === 0) throw new Error("WEB_ORIGIN must contain at least one allowed origin.");
  for (const origin of webOrigins) {
    try {
      const parsed = new URL(origin);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin
        || parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/"
        || parsed.search !== "" || parsed.hash !== "") throw new Error();
    } catch {
      throw new Error(`WEB_ORIGIN must contain only HTTP(S) origins without paths or credentials: ${origin}`);
    }
  }

  const trustedProxies = (env.TRUSTED_PROXIES ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  for (const proxy of trustedProxies) {
    if (!isValidIpOrCidr(proxy)) throw new Error(`TRUSTED_PROXIES contains an invalid IP address or CIDR range: ${proxy}`);
  }

  const supabaseUrl = env.SUPABASE_URL?.trim();
  const supabasePublishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  const supabaseSecretKey = env.SUPABASE_SECRET_KEY?.trim();
  const tumasendApiKey = env.TUMASEND_API_KEY?.trim();
  const tumasendSmsSenderId = env.TUMASEND_SMS_SENDER_ID?.trim();
  const tumasendWebhookSecret = env.TUMASEND_WEBHOOK_SECRET?.trim();
  const paychanguSecretKey = env.PAYCHANGU_SECRET_KEY?.trim();
  const paychanguWebhookSecret = env.PAYCHANGU_WEBHOOK_SECRET?.trim();
  const paychanguConnectClientId = env.PAYCHANGU_CONNECT_CLIENT_ID?.trim();
  const paychanguConnectWebhookSecret = env.PAYCHANGU_CONNECT_WEBHOOK_SECRET?.trim();
  const paychanguTokenEncryptionKey = env.PAYCHANGU_TOKEN_ENCRYPTION_KEY?.trim();
  const paychanguMode = (env.PAYCHANGU_MODE ?? "test").trim().toLowerCase();
  const apiPublicUrl = env.API_PUBLIC_URL?.trim();
  if (apiPublicUrl) {
    try {
      const parsed = new URL(apiPublicUrl);
      if (parsed.protocol !== "https:" || parsed.origin !== apiPublicUrl || parsed.pathname !== "/"
        || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error();
    } catch { throw new Error("API_PUBLIC_URL must be a public HTTPS origin without a path."); }
  }
  if (paychanguMode !== "test" && paychanguMode !== "live") throw new Error("PAYCHANGU_MODE must be test or live.");
  if (paychanguSecretKey && (paychanguSecretKey.length < 20 || /\s/.test(paychanguSecretKey) || /replace_with|placeholder|change_me/i.test(paychanguSecretKey))) throw new Error("PAYCHANGU_SECRET_KEY must be a valid server-side API key.");
  if (paychanguWebhookSecret && (paychanguWebhookSecret.length < 24 || /replace_with|placeholder|change_me/i.test(paychanguWebhookSecret))) throw new Error("PAYCHANGU_WEBHOOK_SECRET must contain at least 24 characters.");
  if (paychanguConnectWebhookSecret && (paychanguConnectWebhookSecret.length < 32 || /replace_with|placeholder|change_me/i.test(paychanguConnectWebhookSecret))) throw new Error("PAYCHANGU_CONNECT_WEBHOOK_SECRET must contain at least 32 characters.");
  if (paychanguTokenEncryptionKey && !/^[a-f0-9]{64}$/i.test(paychanguTokenEncryptionKey)) throw new Error("PAYCHANGU_TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters.");
  if (paychanguConnectClientId && (!paychanguSecretKey || !paychanguConnectWebhookSecret || !paychanguTokenEncryptionKey || !apiPublicUrl)) {
    throw new Error("PayChangu Connect requires PAYCHANGU_SECRET_KEY, PAYCHANGU_CONNECT_WEBHOOK_SECRET, PAYCHANGU_TOKEN_ENCRYPTION_KEY and API_PUBLIC_URL.");
  }
  if (!paychanguConnectClientId && (paychanguConnectWebhookSecret || paychanguTokenEncryptionKey)) {
    throw new Error("PayChangu Connect webhook and encryption settings require PAYCHANGU_CONNECT_CLIENT_ID.");
  }
  if (tumasendWebhookSecret && tumasendWebhookSecret.length < 24) {
    throw new Error("TUMASEND_WEBHOOK_SECRET must contain at least 24 characters.");
  }
  if (Boolean(tumasendApiKey) !== Boolean(tumasendSmsSenderId)) {
    throw new Error("TUMASEND_API_KEY and TUMASEND_SMS_SENDER_ID must be configured together.");
  }
  // TumaSend keys identify their environment by prefix (ts_test_ / ts_live_).
  // The school-notice dispatcher enforces ts_test_ until KYC and sender approval.
  if (tumasendApiKey && (tumasendApiKey.length < 16 || /\s/.test(tumasendApiKey))) {
    throw new Error("TUMASEND_API_KEY must be at least 16 characters and contain no whitespace.");
  }
  if (tumasendSmsSenderId && !/^[A-Za-z0-9 _-]{3,20}$/.test(tumasendSmsSenderId)) {
    throw new Error("TUMASEND_SMS_SENDER_ID must be a valid configured TumaSend sender ID.");
  }
  if (Boolean(supabaseUrl) !== Boolean(supabasePublishableKey)) {
    throw new Error("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be configured together.");
  }
  if (supabaseSecretKey && !supabaseUrl) {
    throw new Error("SUPABASE_SECRET_KEY requires the Supabase URL and publishable key.");
  }
  if (supabaseUrl) {
    try {
      const parsed = new URL(supabaseUrl);
      const isHosted = parsed.protocol === "https:" && parsed.hostname.endsWith(".supabase.co");
      const isLocal = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
      if ((!isHosted && !isLocal) || parsed.origin !== supabaseUrl || parsed.pathname !== "/"
        || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error();
    } catch {
      throw new Error("SUPABASE_URL must be a valid Supabase project origin.");
    }
    if (supabaseSecretKey && !/^sb_secret_[A-Za-z0-9_-]+$/.test(supabaseSecretKey)) {
      throw new Error("SUPABASE_SECRET_KEY must be a server-side Supabase secret key.");
    }
    if (!supabasePublishableKey || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(supabasePublishableKey)) {
      throw new Error("SUPABASE_PUBLISHABLE_KEY must be a Supabase publishable key, not a secret or service-role key.");
    }
  }

  return {
    port,
    host: env.API_HOST ?? "0.0.0.0",
    webOrigins,
    trustedProxies,
    ...(supabaseUrl && supabasePublishableKey ? { supabaseUrl, supabasePublishableKey } : {}),
    ...(supabaseSecretKey ? { supabaseSecretKey } : {}),
    ...(tumasendApiKey && tumasendSmsSenderId ? { tumasendApiKey, tumasendSmsSenderId } : {}),
    ...(tumasendWebhookSecret ? { tumasendWebhookSecret } : {}),
    ...(paychanguSecretKey ? { paychanguSecretKey } : {}),
    ...(paychanguWebhookSecret ? { paychanguWebhookSecret } : {}),
    ...(paychanguConnectClientId ? { paychanguConnectClientId } : {}),
    ...(paychanguConnectWebhookSecret ? { paychanguConnectWebhookSecret } : {}),
    ...(paychanguTokenEncryptionKey ? { paychanguTokenEncryptionKey } : {}),
    paychanguMode: paychanguMode as "test" | "live",
    ...(apiPublicUrl ? { apiPublicUrl } : {}),
  };
}
