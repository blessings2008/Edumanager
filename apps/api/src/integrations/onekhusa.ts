export type OneKhusaEnvironment = "sandbox" | "production";
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface OneKhusaMerchantCredentials {
  apiKey: string;
  apiSecret: string;
  organisationId: string;
  merchantAccountNumber: number;
}

export interface OneKhusaClientConfig {
  environment: OneKhusaEnvironment;
  credentials: OneKhusaMerchantCredentials;
  fetcher?: FetchLike;
  now?: () => number;
}

export interface OneKhusaRequestToPayInput {
  amount: number;
  description: string;
  referenceNumber: string;
  capturedBy: string;
  idempotencyKey: string;
}

export interface OneKhusaRequestToPayResult {
  merchantAccountNumber: number;
  timedAccountNumber: string;
  expiryDate: string;
  expiryInMinutes: number;
}

const SANDBOX_URL = "https://api.onekhusa.com/sandbox/v1";
const PRODUCTION_URL = "https://api.onekhusa.com/live/v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateCredentials(credentials: OneKhusaMerchantCredentials): void {
  if (!credentials.apiKey.trim() || !credentials.apiSecret.trim()
    || !credentials.organisationId.trim()
    || !Number.isInteger(credentials.merchantAccountNumber)
    || credentials.merchantAccountNumber < 10_000_000
    || credentials.merchantAccountNumber > 99_999_999) {
    throw new Error("OneKhusa merchant credentials are incomplete or invalid.");
  }
}

function validateRequest(input: OneKhusaRequestToPayInput): void {
  if (!Number.isFinite(input.amount) || input.amount <= 0
    || Math.round(input.amount * 100) !== input.amount * 100
    || input.amount > 100_000_000_000
    || typeof input.description !== "string" || input.description.trim().length < 2 || input.description.length > 160
    || !/^[A-Za-z0-9]{5,25}$/.test(input.referenceNumber)
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.capturedBy)
    || !/^[A-Za-z0-9-]{15,80}$/.test(input.idempotencyKey)) {
    throw new Error("OneKhusa request-to-pay details are invalid.");
  }
}

/**
 * A client instance is bound to exactly one merchant account. Do not share
 * instances or cached OAuth tokens across schools/merchant accounts.
 */
export function createOneKhusaClient(config: OneKhusaClientConfig) {
  validateCredentials(config.credentials);
  const baseUrl = config.environment === "sandbox" ? SANDBOX_URL : PRODUCTION_URL;
  const fetcher = config.fetcher ?? fetch;
  const now = config.now ?? Date.now;
  let cachedToken: { value: string; expiresAt: number } | null = null;

  async function getAccessToken(): Promise<string> {
    if (cachedToken && cachedToken.expiresAt > now() + 30_000) return cachedToken.value;

    const response = await fetcher(new URL("account/getAccessToken", `${baseUrl}/`), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        apiKey: config.credentials.apiKey,
        apiSecret: config.credentials.apiSecret,
        organisationId: config.credentials.organisationId,
        merchantAccountNumber: config.credentials.merchantAccountNumber,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error("OneKhusa authentication failed.");
    const payload: unknown = await response.json();
    if (!isRecord(payload) || typeof payload.accessToken !== "string" || !payload.accessToken
      || typeof payload.expiresOn !== "string" || !Number.isFinite(Date.parse(payload.expiresOn))) {
      throw new Error("OneKhusa returned an invalid authentication response.");
    }
    cachedToken = { value: payload.accessToken, expiresAt: Date.parse(payload.expiresOn) };
    return cachedToken.value;
  }

  async function requestToPay(input: OneKhusaRequestToPayInput): Promise<OneKhusaRequestToPayResult> {
    validateRequest(input);
    const accessToken = await getAccessToken();
    const response = await fetcher(new URL("collections/requestToPay/initiate", `${baseUrl}/`), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "Accept-Language": "en",
        "X-Idempotency-Key": input.idempotencyKey,
        Accept: "application/json",
      },
      body: JSON.stringify({
        merchantAccountNumber: config.credentials.merchantAccountNumber,
        transactionAmount: input.amount,
        transactionDescription: input.description.trim(),
        referenceNumber: input.referenceNumber,
        capturedBy: input.capturedBy,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error("OneKhusa could not initiate the collection request.");
    const payload: unknown = await response.json();
    if (!isRecord(payload)
      || payload.merchantAccountNumber !== config.credentials.merchantAccountNumber
      || typeof payload.timedAccountNumber !== "string" || !/^1\d{5,}$/.test(payload.timedAccountNumber)
      || typeof payload.expiryDate !== "string" || !Number.isFinite(Date.parse(payload.expiryDate))
      || typeof payload.expiryInMinutes !== "number" || !Number.isInteger(payload.expiryInMinutes)
      || payload.expiryInMinutes < 1 || payload.expiryInMinutes > 30) {
      throw new Error("OneKhusa returned an invalid collection instruction.");
    }
    return {
      merchantAccountNumber: payload.merchantAccountNumber,
      timedAccountNumber: payload.timedAccountNumber,
      expiryDate: payload.expiryDate,
      expiryInMinutes: payload.expiryInMinutes,
    };
  }

  return { requestToPay };
}
