import { createHmac, timingSafeEqual } from "node:crypto";

const API_ORIGIN = "https://api.paychangu.com";

export type PayChanguCheckoutInput = {
  secretKey: string;
  amount: number;
  currency: "MWK";
  expectedMode?: "test" | "live";
  txRef: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  callbackUrl: string;
  returnUrl: string;
  title: string;
  description: string;
  fetcher?: typeof fetch;
};

export type PayChanguVerifiedPayment = {
  txRef: string;
  status: "success";
  currency: "MWK";
  amount: number;
  providerReference: string;
  mode?: string;
  channel?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertPublicHttpsUrl(value: string, field: string): void {
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error(`${field} must be a valid HTTPS URL.`); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) {
    throw new Error(`${field} must be a public HTTPS URL without credentials or fragments.`);
  }
}

export async function createPayChanguCheckout(input: PayChanguCheckoutInput): Promise<{ checkoutUrl: string; txRef: string }> {
  if (!input.secretKey || input.secretKey.trim() !== input.secretKey) throw new Error("PayChangu secret key is not configured.");
  if (!Number.isSafeInteger(input.amount) || input.amount < 1) throw new Error("Payment amount must be a positive whole MWK amount.");
  if (!/^[A-Za-z0-9_-]{12,100}$/.test(input.txRef)) throw new Error("Transaction reference is invalid.");
  assertPublicHttpsUrl(input.callbackUrl, "callbackUrl");
  assertPublicHttpsUrl(input.returnUrl, "returnUrl");
  const response = await (input.fetcher ?? fetch)(`${API_ORIGIN}/payment`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.secretKey}`,
    },
    body: JSON.stringify({
      amount: String(input.amount),
      currency: input.currency,
      tx_ref: input.txRef,
      ...(input.email ? { email: input.email } : {}),
      ...(input.firstName ? { first_name: input.firstName } : {}),
      ...(input.lastName ? { last_name: input.lastName } : {}),
      callback_url: input.callbackUrl,
      return_url: input.returnUrl,
      customization: { title: input.title, description: input.description },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  const checkoutData = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  const nestedData = checkoutData && isRecord(checkoutData.data) ? checkoutData.data : null;
  const checkoutUrlValue = checkoutData && typeof checkoutData.checkout_url === "string"
    ? checkoutData.checkout_url : null;
  const returnedTxRef = nestedData && typeof nestedData.tx_ref === "string"
    ? nestedData.tx_ref : checkoutData && typeof checkoutData.tx_ref === "string" ? checkoutData.tx_ref : null;
  const returnedMode = nestedData && typeof nestedData.mode === "string" ? nestedData.mode.toLowerCase() : "";
  const returnedAmount = nestedData && (typeof nestedData.amount === "number" || typeof nestedData.amount === "string")
    ? Number(nestedData.amount) : NaN;
  if (!response.ok || !isRecord(payload) || payload.status !== "success"
    || !checkoutUrlValue || returnedTxRef !== input.txRef
    || !nestedData || nestedData.currency !== input.currency || returnedAmount !== input.amount
    || input.expectedMode === "test" && !["test", "sandbox"].includes(returnedMode)
    || input.expectedMode === "live" && returnedMode !== "live") {
    throw new Error("PayChangu could not create a checkout session.");
  }
  const checkoutUrl = new URL(checkoutUrlValue);
  if (checkoutUrl.protocol !== "https:" || !/(^|\.)paychangu\.com$/i.test(checkoutUrl.hostname)) {
    throw new Error("PayChangu returned an invalid checkout URL.");
  }
  return { checkoutUrl: checkoutUrl.toString(), txRef: input.txRef };
}

export async function verifyPayChanguPayment(input: {
  secretKey: string; txRef: string; expectedAmount: number; expectedCurrency: "MWK"; expectedMode?: "test" | "live"; fetcher?: typeof fetch;
}): Promise<PayChanguVerifiedPayment> {
  if (!input.secretKey) throw new Error("PayChangu secret key is not configured.");
  if (!/^[A-Za-z0-9_-]{12,100}$/.test(input.txRef)) throw new Error("Transaction reference is invalid.");
  const response = await (input.fetcher ?? fetch)(
    `${API_ORIGIN}/verify-payment/${encodeURIComponent(input.txRef)}`,
    { headers: { Accept: "application/json", Authorization: `Bearer ${input.secretKey}` }, signal: AbortSignal.timeout(15_000) },
  );
  const payload: unknown = await response.json().catch(() => null);
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  if (!response.ok || !data || payload && isRecord(payload) && payload.status !== "success"
    || data.tx_ref !== input.txRef || data.status !== "success" || data.currency !== input.expectedCurrency
    || typeof data.amount !== "number" && typeof data.amount !== "string"
    || !Number.isFinite(Number(data.amount)) || Number(data.amount) < input.expectedAmount
    || typeof data.reference !== "string" || !data.reference.trim()
    || input.expectedMode === "test" && !["test", "sandbox"].includes(String(data.mode ?? "").toLowerCase())
    || input.expectedMode === "live" && String(data.mode ?? "").toLowerCase() !== "live") {
    throw new Error("PayChangu payment has not been verified against the expected reference, amount and currency.");
  }
  const authorization = isRecord(data.authorization) ? data.authorization : null;
  const mobileMoney = isRecord(data.mobile_money) ? data.mobile_money : null;
  const channel = authorization && typeof authorization.channel === "string" ? authorization.channel
    : mobileMoney && typeof mobileMoney.provider === "string" ? mobileMoney.provider : undefined;
  return {
    txRef: input.txRef, status: "success", currency: input.expectedCurrency,
    amount: Number(data.amount), providerReference: data.reference,
    ...(typeof data.mode === "string" ? { mode: data.mode } : {}),
    ...(channel ? { channel: channel.slice(0, 80) } : {}),
  };
}

export function verifyPayChanguWebhookSignature(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature || !secret || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && timingSafeEqual(expected, received);
}
