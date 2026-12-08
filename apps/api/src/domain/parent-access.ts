import { createHash, createHmac, randomBytes } from "node:crypto";

export interface GeneratedParentAccessCode {
  code: string;
  codeHash: string;
}

/** Generate a one-time, high-entropy bearer code and its at-rest SHA-256 digest. */
export function generateParentAccessCode(): GeneratedParentAccessCode {
  const code = randomBytes(32).toString("base64url");
  const codeHash = createHash("sha256").update(code, "utf8").digest("hex");
  return { code, codeHash };
}


export function generateParentSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashParentSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The database stores only this digest, never the raw student ID or caller scope. */
export function createParentAttemptKey(studentIdNumber: string, clientIp: string): string {
  return createHash("sha256")
    .update(`${studentIdNumber.trim().toLowerCase()}\u0000${clientIp}`, "utf8")
    .digest("hex");
}

/** Keyed digest for short parent PINs. A database-only leak cannot be used to brute-force PINs without the server-side pepper. */
export function hashParentPin(pin: string, pepper: string): string {
  return createHmac("sha256", pepper).update(pin, "utf8").digest("hex");
}
