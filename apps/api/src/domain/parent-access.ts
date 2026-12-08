import { createHash, randomBytes } from "node:crypto";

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
