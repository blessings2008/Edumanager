import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import type { ApiConfig } from "./config.js";
import { parseAuthenticatedPrincipal, type AuthenticationAdapter } from "./domain/authentication.js";
import { parseTenantRequestContext, type TenantContextResolver } from "./domain/tenant-authorization.js";
import { canReadSchoolProfile, parseSchoolProfile, type SchoolProfileReader } from "./domain/school-profile.js";
import { canReadSchoolRecords, parseSchoolRecordPage, parseSchoolRecordResource, type SchoolRecordsReader } from "./domain/school-records.js";
import { parseUserSchools, type UserSchoolsReader } from "./domain/user-schools.js";

export type ParentPortalReader = (input: { studentIdNumber: string; accessCode: string }) => Promise<unknown | null>;

export interface ApiDependencies {
  authenticateRequest?: AuthenticationAdapter;
  resolveTenantContext?: TenantContextResolver;
  readSchoolProfile?: SchoolProfileReader;
  readSchoolRecords?: SchoolRecordsReader;
  listUserSchools?: UserSchoolsReader;
  verifyParentAccess?: ParentPortalReader;
}

export function buildApp(config: ApiConfig, logger: boolean | object = true, dependencies: ApiDependencies = {}): FastifyInstance {
  const app = Fastify({
    logger,
    trustProxy: config.trustedProxies.length > 0 ? config.trustedProxies : false,
    requestIdHeader: "x-request-id",
    requestIdLogLabel: "requestId",
  });

  app.decorateRequest("authenticatedPrincipal", null);
  app.decorateRequest("tenantContext", null);
  app.register(cors, { origin: config.webOrigins, credentials: true });

  const requireAuthentication = async (request: FastifyRequest, reply: FastifyReply) => {
    const adapter = dependencies.authenticateRequest;
    if (!adapter) {
      reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
      return;
    }
    let adapterResult: unknown;
    try {
      adapterResult = await adapter(request);
    } catch (error) {
      request.log.error({ err: error }, "Authentication adapter failed");
      reply.code(503).send({ error: "Service Unavailable", message: "Authentication is temporarily unavailable." });
      return;
    }
    const principal = parseAuthenticatedPrincipal(adapterResult);
    if (!principal) {
      reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
      return;
    }
    request.authenticatedPrincipal = principal;
  };

  const requireTenantContext = async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = request.authenticatedPrincipal;
    if (!principal) {
      reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
      return;
    }
    const { schoolId } = request.params as { schoolId?: unknown };
    if (typeof schoolId !== "string" || !schoolId || schoolId.trim() !== schoolId) {
      reply.code(400).send({ error: "Bad Request", message: "A valid school identifier is required." });
      return;
    }
    const resolver = dependencies.resolveTenantContext;
    if (!resolver) {
      reply.code(503).send({ error: "Service Unavailable", message: "School access is not configured." });
      return;
    }
    let resolverResult: unknown;
    try {
      resolverResult = await resolver({
        authenticatedUserId: principal.userId,
        requestedSchoolId: schoolId,
        ...(principal.accessToken ? { accessToken: principal.accessToken } : {}),
      });
    } catch (error) {
      request.log.error({ err: error }, "School membership resolver failed");
      reply.code(503).send({ error: "Service Unavailable", message: "School access is temporarily unavailable." });
      return;
    }
    const context = parseTenantRequestContext(resolverResult, principal.userId, schoolId);
    if (!context) {
      reply.code(403).send({ error: "Forbidden", message: "You do not have access to this school." });
      return;
    }
    request.tenantContext = context;
  };

  const requireSchoolProfileRead = async (request: FastifyRequest, reply: FastifyReply) => {
    const context = request.tenantContext;
    if (!context) {
      reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
      return;
    }
    if (!canReadSchoolProfile(context.role)) {
      reply.code(403).send({ error: "Forbidden", message: "You do not have permission to read this school profile." });
    }
  };

  const requireSchoolRecordsRead = async (request: FastifyRequest, reply: FastifyReply) => {
    const context = request.tenantContext;
    if (!context) {
      reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
      return;
    }
    if (!canReadSchoolRecords(context.role, context.permissions)) {
      reply.code(403).send({ error: "Forbidden", message: "You do not have permission to read school records." });
    }
  };

  app.get("/", async () => ({
    name: "EduManager API",
    status: "ok",
    health: "/health",
    api: "/api/v1",
  }));

  app.get("/health", async () => ({
    status: "ok",
    service: "edumanager-api",
    timestamp: new Date().toISOString(),
  }));

  app.get("/api/v1", async () => ({ name: "EduManager API", version: "0.1.0", status: "foundation" }));
  app.post("/api/v1/parent/access/verify", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("Pragma", "no-cache");
    const body: unknown = request.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return reply.code(400).send({ error: "Bad Request", message: "Enter a student ID number and Parent Access Code." });
    }
    const input = body as Record<string, unknown>;
    if (typeof input.studentIdNumber !== "string" || typeof input.accessCode !== "string") {
      return reply.code(400).send({ error: "Bad Request", message: "Enter a student ID number and Parent Access Code." });
    }
    const studentIdNumber = input.studentIdNumber.trim();
    const accessCode = input.accessCode.trim();
    if (!studentIdNumber || studentIdNumber.length > 80 || accessCode.length < 12 || accessCode.length > 160) {
      return reply.code(400).send({ error: "Bad Request", message: "Enter a valid student ID number and Parent Access Code." });
    }
    const verifier = dependencies.verifyParentAccess;
    if (!verifier) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is not configured." });
    }
    let result: unknown | null;
    try {
      result = await verifier({ studentIdNumber, accessCode });
    } catch (error) {
      request.log.error({ err: error }, "Parent access verifier failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is temporarily unavailable." });
    }
    if (result === null || result === undefined) {
      return reply.code(401).send({ error: "Unauthorized", message: "The student ID number or Parent Access Code is incorrect." });
    }
    return { data: result };
  });


  app.get("/api/v1/me", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { userId: request.authenticatedPrincipal!.userId };
  });

  app.get("/api/v1/me/schools", { preHandler: requireAuthentication }, async (request, reply) => {
    const principal = request.authenticatedPrincipal!;
    const reader = dependencies.listUserSchools;
    reply.header("Cache-Control", "no-store");
    if (!reader) {
      return reply.code(503).send({ error: "Service Unavailable", message: "School memberships are not configured." });
    }
    let result: unknown;
    try {
      result = await reader(principal.userId, principal.accessToken);
    } catch (error) {
      request.log.error({ err: error }, "User school membership reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "School memberships are temporarily unavailable." });
    }
    const schools = parseUserSchools(result);
    if (!schools) {
      return reply.code(503).send({ error: "Service Unavailable", message: "School memberships are temporarily unavailable." });
    }
    return { data: schools };
  });

  app.get("/api/v1/schools/:schoolId/context", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { schoolId: request.tenantContext!.schoolId, role: request.tenantContext!.role };
  });

  app.get("/api/v1/schools/:schoolId/profile", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolProfileRead],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    reply.header("Cache-Control", "no-store");
    const reader = dependencies.readSchoolProfile;
    if (!reader) {
      return reply.code(503).send({ error: "Service Unavailable", message: "School profile access is not configured." });
    }
    let readerResult: unknown;
    try {
      readerResult = await reader(context, accessToken);
    } catch (error) {
      request.log.error({ err: error }, "School profile reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "School profile access is temporarily unavailable." });
    }
    if (readerResult === null || readerResult === undefined) {
      return reply.code(404).send({ error: "Not Found", message: "The school profile was not found." });
    }
    const profile = parseSchoolProfile(readerResult, context.schoolId);
    if (!profile) {
      request.log.error({ schoolId: context.schoolId }, "School profile reader returned an invalid or mismatched record");
      return reply.code(503).send({ error: "Service Unavailable", message: "School profile access is temporarily unavailable." });
    }
    return profile;
  });

  app.get("/api/v1/schools/:schoolId/records/:resource", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolRecordsRead],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    const { resource: rawResource } = request.params as { resource?: unknown };
    const resource = parseSchoolRecordResource(rawResource);
    if (!resource) {
      return reply.code(404).send({ error: "Not Found", message: "The requested school-record resource does not exist." });
    }
    const page = parseSchoolRecordPage(request.query);
    if (!page) {
      return reply.code(400).send({ error: "Bad Request", message: "Pagination must use limit 1–100 and offset 0–1000000." });
    }
    const reader = dependencies.readSchoolRecords;
    if (!reader) {
      return reply.code(503).send({ error: "Service Unavailable", message: "School-record access is not configured." });
    }
    reply.header("Cache-Control", "no-store");
    let records: unknown;
    try {
      records = await reader(context, request.authenticatedPrincipal?.accessToken, resource, page);
    } catch (error) {
      request.log.error({ err: error }, "School-record reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "School-record access is temporarily unavailable." });
    }
    if (!Array.isArray(records)) {
      return reply.code(503).send({ error: "Service Unavailable", message: "School-record access is temporarily unavailable." });
    }
    return { data: records, pagination: page };
  });

  app.setNotFoundHandler(async (_request, reply) => reply.code(404).send({
    error: "Not Found",
    message: "The requested API route does not exist.",
  }));

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "Request failed");
    const statusCode = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    return reply.code(statusCode).send({
      error: statusCode === 500 ? "Internal Server Error" : error.name,
      message: statusCode === 500 ? "An unexpected error occurred." : error.message,
      requestId: request.id,
    });
  });

  return app;
}
