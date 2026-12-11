import { createHmac, timingSafeEqual } from "node:crypto";

export const ONEKHUSA_WEBHOOK_HEADERS = {
  event: "x-onekhusa-webhook-event",
  signature: "x-onekhusa-webhook-signature",
  merchantAccount: "x-onekhusa-merchant-account-number",
} as const;

export type OneKhusaWebhookEvent =
  | "payrequest.success"
  | "payrequest.reversed"
  | "payment.success"
  | "payment.reversed";

export interface OneKhusaWebhookHeaders {
  eventCode: string;
  signature: string;
  merchantAccountNumber: number;
}

export interface OneKhusaWebhookSecretResolver {
  resolve(input: {
    eventCode: OneKhusaWebhookEvent;
    merchantAccountNumber: number;
  }): Promise<string | null>;
}

export interface OneKhusaCollectionWebhook {
  eventCode: OneKhusaWebhookEvent;
  merchantAccountNumber: number;
  transactionReferenceNumber: string;
  merchantReferenceNumber: string;
  amount: number;
  transactionStatusCode: "S" | "R";
  transactionDate: string;
}

export function parseOneKhusaCollectionWebhook(
  authenticated: { eventCode: OneKhusaWebhookEvent; merchantAccountNumber: number; rawBody: Uint8Array },
): OneKhusaCollectionWebhook | null {
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(authenticated.rawBody).toString("utf8"));
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  const metaData = value.metaData;
  if (typeof metaData !== "object" || metaData === null || Array.isArray(metaData)) return null;
  const merchantReference = (metaData as Record<string, unknown>).referenceNumber;
  const isReversal = authenticated.eventCode.endsWith(".reversed");
  const expectedStatus = isReversal ? "R" : "S";
  if (typeof value.transactionReferenceNumber !== "string"
    || !/^[A-Za-z0-9-]{5,128}$/.test(value.transactionReferenceNumber)
    || typeof merchantReference !== "string"
    || !/^[A-Za-z0-9]{5,25}$/.test(merchantReference)
    || typeof value.transactionAmount !== "number"
    || !Number.isFinite(value.transactionAmount)
    || value.transactionAmount <= 0
    || Math.round(value.transactionAmount * 100) !== value.transactionAmount * 100
    || value.transactionStatusCode !== expectedStatus
    || typeof value.transactionDate !== "string"
    || !Number.isFinite(Date.parse(value.transactionDate))) return null;
  return {
    eventCode: authenticated.eventCode,
    merchantAccountNumber: authenticated.merchantAccountNumber,
    transactionReferenceNumber: value.transactionReferenceNumber,
    merchantReferenceNumber: merchantReference,
    amount: value.transactionAmount,
    transactionStatusCode: expectedStatus,
    transactionDate: value.transactionDate,
  };
}


const supportedEvents = new Set<OneKhusaWebhookEvent>([
  "payrequest.success",
  "payrequest.reversed",
  "payment.success",
  "payment.reversed",
]);

export function parseOneKhusaWebhookHeaders(
  headers: Record<string, string | string[] | undefined>,
): OneKhusaWebhookHeaders | null {
  const eventCode = headers[ONEKHUSA_WEBHOOK_HEADERS.event];
  const signature = headers[ONEKHUSA_WEBHOOK_HEADERS.signature];
  const merchant = headers[ONEKHUSA_WEBHOOK_HEADERS.merchantAccount];
  if (typeof eventCode !== "string" || !supportedEvents.has(eventCode as OneKhusaWebhookEvent)
    || typeof signature !== "string" || !/^[a-fA-F0-9]{128}$/.test(signature)
    || typeof merchant !== "string" || !/^\d{8}$/.test(merchant)) return null;
  return {
    eventCode,
    signature: signature.toLowerCase(),
    merchantAccountNumber: Number(merchant),
  };
}

export function verifyOneKhusaWebhookSignature(
  rawBody: Uint8Array,
  secret: string,
  signature: string,
): boolean {
  if (rawBody.byteLength === 0 || !secret || !/^[a-fA-F0-9]{128}$/.test(signature)) return false;
  const expected = createHmac("sha512", secret).update(rawBody).digest();
  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && timingSafeEqual(expected, received);
}

/**
 * Resolves the secret only after parsing the event and merchant headers.
 * The resolver must return the secret configured for that exact event AND
 * merchant account. Never fall back to another event's secret.
 */
export async function authenticateOneKhusaWebhook(input: {
  rawBody: Uint8Array;
  headers: Record<string, string | string[] | undefined>;
  secrets: OneKhusaWebhookSecretResolver;
}): Promise<{
  eventCode: OneKhusaWebhookEvent;
  merchantAccountNumber: number;
  rawBody: Uint8Array;
} | null> {
  const parsed = parseOneKhusaWebhookHeaders(input.headers);
  if (!parsed) return null;
  const secret = await input.secrets.resolve({
    eventCode: parsed.eventCode as OneKhusaWebhookEvent,
    merchantAccountNumber: parsed.merchantAccountNumber,
  });
  if (!secret || !verifyOneKhusaWebhookSignature(input.rawBody, secret, parsed.signature)) return null;
  return {
    eventCode: parsed.eventCode as OneKhusaWebhookEvent,
    merchantAccountNumber: parsed.merchantAccountNumber,
    rawBody: input.rawBody,
  };
}
