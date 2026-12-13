import type { FastifyRequest } from "fastify";

/** A verified global identity. Access tokens stay request-local and are never serialized. */
export interface AuthenticatedPrincipal {
  userId: string;
  authUserId?: string;
  userStatus: "active";
  accessToken?: string;
}
export type AuthenticationAdapter = (request: FastifyRequest) => Promise<unknown>;

declare module "fastify" {
  interface FastifyRequest {
    authenticatedPrincipal: AuthenticatedPrincipal | null;
  }
}

export function parseAuthenticatedPrincipal(value: unknown): AuthenticatedPrincipal | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  try {
    const candidate = value as Record<string, unknown>;
    const userId = candidate.userId;
    const authUserId = candidate.authUserId;
    const userStatus = candidate.userStatus;
    const accessToken = candidate.accessToken;
    if (typeof userId !== "string" || userId.length === 0 || userId.trim() !== userId
      || (authUserId !== undefined && (typeof authUserId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(authUserId)))
      || userStatus !== "active"
      || (accessToken !== undefined && (typeof accessToken !== "string" || accessToken.length < 20))) return null;
    return {
      userId,
      ...(typeof authUserId === "string" ? { authUserId } : {}),
      userStatus: "active",
      ...(typeof accessToken === "string" ? { accessToken } : {}),
    };
  } catch {
    return null;
  }
}
