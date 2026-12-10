import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import type { ApiConfig } from "./config.js";
import { createHash } from "node:crypto";
import { parseAuthenticatedPrincipal, type AuthenticationAdapter } from "./domain/authentication.js";
import { isPlatformAdministrator } from "./domain/platform-authorization.js";
import { parseTenantRequestContext, type TenantContextResolver } from "./domain/tenant-authorization.js";
import { canReadSchoolProfile, parseSchoolProfile, type SchoolProfileReader } from "./domain/school-profile.js";
import { canReadSchoolRecords, parseSchoolRecordPage, parseSchoolRecordResource, type SchoolRecordsReader } from "./domain/school-records.js";
import { parseUserSchools, type UserSchoolsReader } from "./domain/user-schools.js";

import type { FinanceBalanceReader, FinanceCatalogReader, FinanceCategoryCreator, FinanceInvoiceDraftCreator, FinanceInvoiceIssuer, FinancePaymentRecorder, FinanceStructureCreator, FinanceAdjustmentReader, FinanceAdjustmentCreator, FinanceAdjustmentReviewer, PlatformBillingSubscriptionReader, PlatformBillingSubscriptionAssigner, PlatformBillingAddonAssigner, PlatformBillingSchoolReader, PlatformAdministratorDirectoryReader, PlatformBillingSubscriptionLifecycleAction, PlatformBillingHistoryReader, PlatformBillingExpiryProcessor } from "./persistence/supabase-adapters.js";
import { createParentAttemptKey, generateParentAccessCode, generateParentSessionToken, hashParentSessionToken, hashParentPin } from "./domain/parent-access.js";

export type ParentPortalReader = (input: { studentIdNumber: string; codeHash: string; attemptKey: string; sessionHash: string }) => Promise<unknown | null>;
export type ParentPortalSessionReader = (sessionHash: string) => Promise<unknown | null>;
export type ParentPortalSessionRevoker = (sessionHash: string) => Promise<boolean>;
export type ParentAccessCodeIssuer = (input: { schoolId: string; studentId: string; guardianId: string; codeHash: string; accessToken: string }) => Promise<string | null>;
export type ParentAccessCodeRevoker = (input: { schoolId: string; codeId: string; accessToken: string }) => Promise<boolean>;
export type ParentPinSetter = (input: { studentIdNumber: string; activationHash: string; pinHash: string; attemptKey: string }) => Promise<boolean>;

export interface ApiDependencies {
  authenticateRequest?: AuthenticationAdapter;
  isPlatformAdministrator?: (userId: string) => Promise<boolean>;
  grantPlatformAdministrator?: (input: { userId: string; actorUserId: string; reason: string }) => Promise<boolean>;
  revokePlatformAdministrator?: (input: { userId: string; actorUserId: string; reason: string }) => Promise<boolean>;
  readPlatformAdministratorDirectory?: PlatformAdministratorDirectoryReader;
  readPlatformBillingSubscriptions?: PlatformBillingSubscriptionReader;
  assignPlatformBillingSubscription?: PlatformBillingSubscriptionAssigner;
  assignPlatformBillingAddon?: PlatformBillingAddonAssigner;
  transitionPlatformBillingSubscription?: PlatformBillingSubscriptionLifecycleAction;
  readPlatformBillingHistory?: PlatformBillingHistoryReader;
  processPlatformBillingExpiry?: PlatformBillingExpiryProcessor;
  readPlatformBillingSchools?: PlatformBillingSchoolReader;
  resolveTenantContext?: TenantContextResolver;
  hasSubscriptionFeature?: (schoolId: string, featureKey: string) => Promise<boolean>;
  readSchoolProfile?: SchoolProfileReader;
  readSchoolRecords?: SchoolRecordsReader;
  listUserSchools?: UserSchoolsReader;
  verifyParentAccess?: ParentPortalReader;
  readParentPortalSession?: ParentPortalSessionReader;
  revokeParentPortalSession?: ParentPortalSessionRevoker;
  issueParentAccessCode?: ParentAccessCodeIssuer;
  revokeParentAccessCode?: ParentAccessCodeRevoker;
  setParentPin?: ParentPinSetter;
  readFinanceBalances?: FinanceBalanceReader;
  createFinanceInvoiceDraft?: FinanceInvoiceDraftCreator;
  issueFinanceInvoice?: FinanceInvoiceIssuer;
  recordFinancePayment?: FinancePaymentRecorder;
  readFinanceCatalog?: FinanceCatalogReader;
  createFinanceCategory?: FinanceCategoryCreator;
  createFinanceStructure?: FinanceStructureCreator;
  readFinanceAdjustments?: FinanceAdjustmentReader;
  createFinanceAdjustment?: FinanceAdjustmentCreator;
  reviewFinanceAdjustment?: FinanceAdjustmentReviewer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

  const requirePlatformAdministrator = async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = request.authenticatedPrincipal;
    if (!principal) {
      reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
      return;
    }
    const resolver = dependencies.isPlatformAdministrator;
    if (!resolver) {
      reply.code(503).send({ error: "Service Unavailable", message: "Platform administration is not configured." });
      return;
    }
    let result: unknown;
    try {
      result = await resolver(principal.userId);
    } catch (error) {
      request.log.error({ err: error }, "Platform administrator lookup failed");
      reply.code(503).send({ error: "Service Unavailable", message: "Platform access is temporarily unavailable." });
      return;
    }
    if (!isPlatformAdministrator(result)) {
      reply.code(403).send({ error: "Forbidden", message: "Platform administrator access is required." });
    }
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

  const requireSubscriptionFeature = (featureKey: string) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (!config.subscriptionEnforcementEnabled) return;
    const context = request.tenantContext;
    if (!context) {
      reply.code(401).send({ error: "Unauthorized", message: "School access is required." });
      return;
    }
    const resolver = dependencies.hasSubscriptionFeature;
    if (!resolver) {
      reply.code(503).send({ error: "Service Unavailable", message: "Subscription access checks are not configured." });
      return;
    }
    try {
      const allowed = await resolver(context.schoolId, featureKey);
      if (allowed !== true) {
        reply.code(402).send({ error: "Subscription Required", message: "This feature is not included in the school's active EduManager plan or add-ons." });
      }
    } catch (error) {
      request.log.error({ err: error, featureKey }, "Subscription entitlement lookup failed");
      reply.code(503).send({ error: "Service Unavailable", message: "Subscription access could not be verified." });
    }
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
  const readParentSessionToken = (request: FastifyRequest): string | null => {
    const cookie = request.headers.cookie;
    if (typeof cookie !== "string") return null;
    const match = /(?:^|;\s*)edumanager_parent_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(cookie);
    return match?.[1] ?? null;
  };

  app.get("/api/v1/parent/session", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("Pragma", "no-cache");
    const token = readParentSessionToken(request);
    const reader = dependencies.readParentPortalSession;
    if (!token || !reader) return reply.code(401).send({ error: "Unauthorized", message: "Parent session is not valid." });
    try {
      const result = await reader(hashParentSessionToken(token));
      if (result === null || result === undefined) return reply.code(401).send({ error: "Unauthorized", message: "Parent session is not valid." });
      return { data: result };
    } catch (error) {
      request.log.error({ err: error }, "Parent portal session lookup failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is temporarily unavailable." });
    }
  });

  app.delete("/api/v1/parent/session", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const token = readParentSessionToken(request);
    const revoker = dependencies.revokeParentPortalSession;
    if (token && revoker) {
      try { await revoker(hashParentSessionToken(token)); }
      catch (error) { request.log.error({ err: error }, "Parent session revocation failed"); }
    }
    reply.header("Set-Cookie", "edumanager_parent_session=; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/parent; Max-Age=0");
    return reply.code(200).send({ data: { signedOut: true } });
  });

  app.post("/api/v1/parent/access/setup", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("Pragma", "no-cache");
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.studentIdNumber !== "string"
      || typeof body.activationCode !== "string" || typeof body.pin !== "string"
      || typeof body.confirmPin !== "string") {
      return reply.code(400).send({ error: "Bad Request", message: "Enter your student ID, school setup code and new PIN." });
    }
    const studentIdNumber = body.studentIdNumber.trim();
    const activationCode = body.activationCode.trim();
    const pin = body.pin.trim();
    const confirmPin = body.confirmPin.trim();
    if (!studentIdNumber || studentIdNumber.length > 80 || activationCode.length < 12 || activationCode.length > 160
      || !/^\d{4,8}$/.test(pin) || pin !== confirmPin) {
      return reply.code(400).send({ error: "Bad Request", message: "Use the setup code from your school and enter matching PINs containing 4 to 8 digits." });
    }
    if (!config.supabaseSecretKey) return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is not configured." });
    const setter = dependencies.setParentPin;
    if (!setter) return reply.code(503).send({ error: "Service Unavailable", message: "Parent PIN setup is not configured." });
    try {
      const success = await setter({
        studentIdNumber,
        activationHash: createHash("sha256").update(activationCode, "utf8").digest("hex"),
        pinHash: hashParentPin(pin, config.supabaseSecretKey),
        attemptKey: createParentAttemptKey(studentIdNumber, "global"),
      });
      if (!success) return reply.code(400).send({ error: "Bad Request", message: "We couldn't set up access with those details. Check the student ID and setup code, then try again." });
      return reply.code(200).send({ data: { pinSet: true } });
    } catch (error) {
      request.log.error({ err: error }, "Parent PIN setup failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent PIN setup is temporarily unavailable." });
    }
  });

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
    if (!studentIdNumber || studentIdNumber.length > 80 || !/^\d{4,8}$/.test(accessCode)) {
      return reply.code(400).send({ error: "Bad Request", message: "Enter a valid student ID number and Parent Access Code." });
    }
    const verifier = dependencies.verifyParentAccess;
    if (!verifier) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is not configured." });
    }
    const sessionToken = generateParentSessionToken();
    const sessionHash = hashParentSessionToken(sessionToken);
    const attemptKey = createParentAttemptKey(studentIdNumber, "global");
    if (!config.supabaseSecretKey) return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is not configured." });
    const codeHash = hashParentPin(accessCode, config.supabaseSecretKey);
    let result: unknown | null;
    try {
      result = await verifier({ studentIdNumber, codeHash, attemptKey, sessionHash });
    } catch (error) {
      request.log.error({ err: error }, "Parent access verifier failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is temporarily unavailable." });
    }
    if (typeof result !== "object" || result === null || Array.isArray(result)) {
      return reply.code(401).send({ error: "Unauthorized", message: "The student ID number or Parent Access Code is incorrect." });
    }
    const verified = result as Record<string, unknown>;
    if (verified.verified !== true) {
      if (verified.limited === true) {
        reply.header("Retry-After", "900");
        return reply.code(429).send({ error: "Too Many Requests", message: "Too many attempts. Please wait before trying again." });
      }
      return reply.code(401).send({ error: "Unauthorized", message: "The student ID number or Parent Access Code is incorrect." });
    }
    const sessionReader = dependencies.readParentPortalSession;
    if (!sessionReader) {
      try { await dependencies.revokeParentPortalSession?.(sessionHash); } catch { /* Best-effort cleanup of an unissued session. */ }
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent portal records are temporarily unavailable." });
    }
    let portalData: unknown | null;
    try {
      portalData = await sessionReader(sessionHash);
    } catch (error) {
      request.log.error({ err: error }, "Parent portal dashboard lookup after verification failed");
      try { await dependencies.revokeParentPortalSession?.(sessionHash); } catch { /* Best-effort cleanup of an unissued session. */ }
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent portal records are temporarily unavailable." });
    }
    if (!isRecord(portalData) || !isRecord(portalData.student) || !isRecord(portalData.fees) || !Array.isArray(portalData.results)) {
      try { await dependencies.revokeParentPortalSession?.(sessionHash); } catch { /* Best-effort cleanup of an unissued session. */ }
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent portal records are temporarily unavailable." });
    }
    reply.header("Set-Cookie", `edumanager_parent_session=${sessionToken}; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/parent; Max-Age=28800`);
    return { data: portalData };
  });



  app.post("/api/v1/schools/:schoolId/students/:studentId/guardians/:guardianId/parent-access-code", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("students:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to issue parent access codes." });
    }
    const params = request.params as Record<string, unknown>;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (typeof params.studentId !== "string" || !uuid.test(params.studentId)
      || typeof params.guardianId !== "string" || !uuid.test(params.guardianId)) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid student and guardian are required." });
    }
    const issuer = dependencies.issueParentAccessCode;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!issuer || !accessToken) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access-code management is not configured." });
    }
    const generated = generateParentAccessCode();
    let codeId: string | null;
    try {
      codeId = await issuer({
        schoolId: context.schoolId,
        studentId: params.studentId,
        guardianId: params.guardianId,
        codeHash: generated.codeHash,
        accessToken,
      });
    } catch (error) {
      request.log.error({ err: error }, "Parent access-code issuance failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The parent access code could not be issued." });
    }
    if (!codeId) {
      return reply.code(503).send({ error: "Service Unavailable", message: "The parent access code could not be issued." });
    }
    return reply.code(201).send({ data: { id: codeId, code: generated.code, createdAt: new Date().toISOString() } });
  });

  app.delete("/api/v1/schools/:schoolId/parent-access-codes/:codeId", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("students:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to revoke parent access codes." });
    }
    const params = request.params as Record<string, unknown>;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (typeof params.codeId !== "string" || !uuid.test(params.codeId)) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid parent access-code ID is required." });
    }
    const revoker = dependencies.revokeParentAccessCode;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!revoker || !accessToken) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access-code management is not configured." });
    }
    try {
      const revoked = await revoker({ schoolId: context.schoolId, codeId: params.codeId, accessToken });
      if (!revoked) return reply.code(404).send({ error: "Not Found", message: "The active parent access code was not found." });
      return reply.code(200).send({ data: { revoked: true } });
    } catch (error) {
      request.log.error({ err: error }, "Parent access-code revocation failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The parent access code could not be revoked." });
    }
  });

  app.get("/api/v1/me", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { userId: request.authenticatedPrincipal!.userId };
  });

  app.get("/api/v1/platform/administrators", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const search = query.search === undefined ? "" : query.search;
    if (typeof search !== "string" || search.length > 120) {
      return reply.code(400).send({ error: "Bad Request", message: "Search must be 120 characters or fewer." });
    }
    const reader = dependencies.readPlatformAdministratorDirectory;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform administrator directory is not configured." });
    reply.header("Cache-Control", "no-store");
    try {
      return { data: await reader(search) };
    } catch (error) {
      request.log.error({ err: error }, "Platform administrator directory failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Platform administrator records are temporarily unavailable." });
    }
  });

  app.post("/api/v1/platform/administrators/grant", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.userId !== "string" || typeof body.reason !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.userId)
      || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid user ID and a reason between 3 and 500 characters." });
    }
    const grant = dependencies.grantPlatformAdministrator;
    if (!grant) return reply.code(503).send({ error: "Service Unavailable", message: "Platform administrator management is not configured." });
    try {
      const granted = await grant({ userId: body.userId, actorUserId: request.authenticatedPrincipal!.userId, reason: body.reason.trim() });
      if (!granted) return reply.code(404).send({ error: "Not Found", message: "The user could not be granted platform administrator access." });
      return reply.code(200).send({ data: { granted: true } });
    } catch (error) {
      request.log.error({ err: error }, "Platform administrator grant failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Platform administrator access could not be granted." });
    }
  });

  app.post("/api/v1/platform/administrators/revoke", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const body: unknown = request.body;
    if (!isRecord(body) || typeof body.userId !== "string" || typeof body.reason !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.userId)
      || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid user ID and a reason between 3 and 500 characters." });
    }
    if (body.userId === request.authenticatedPrincipal!.userId) {
      return reply.code(409).send({ error: "Conflict", message: "You cannot revoke your own platform administrator access." });
    }
    const revoke = dependencies.revokePlatformAdministrator;
    if (!revoke) return reply.code(503).send({ error: "Service Unavailable", message: "Platform administrator management is not configured." });
    try {
      const revoked = await revoke({ userId: body.userId, actorUserId: request.authenticatedPrincipal!.userId, reason: body.reason.trim() });
      if (!revoked) return reply.code(404).send({ error: "Not Found", message: "No active platform administrator assignment was found for that user." });
      return reply.code(200).send({ data: { revoked: true } });
    } catch (error) {
      request.log.error({ err: error }, "Platform administrator revocation failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Platform administrator access could not be revoked." });
    }
  });

  app.get("/api/v1/platform/billing/schools", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const reader = dependencies.readPlatformBillingSchools;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing school directory is not configured." });
    reply.header("Cache-Control", "no-store");
    try {
      return { data: await reader() };
    } catch (error) {
      request.log.error({ err: error }, "Platform billing school directory failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The active school directory is temporarily unavailable." });
    }
  });

  app.get("/api/v1/platform/billing/subscriptions", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    const offset = query.offset === undefined ? 0 : Number(query.offset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
      return reply.code(400).send({ error: "Bad Request", message: "Limit must be 1–100 and offset must be zero or greater." });
    }
    const reader = dependencies.readPlatformBillingSubscriptions;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing reads are not configured." });
    reply.header("Cache-Control", "no-store");
    try {
      const rows = await reader({ limit, offset });
      return { data: rows, pagination: { limit, offset, count: rows.length } };
    } catch (error) {
      request.log.error({ err: error }, "Platform billing subscription list failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Subscription records are temporarily unavailable." });
    }
  });

  app.get("/api/v1/platform/billing/history", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const schoolId = typeof query.schoolId === "string" ? query.schoolId : "";
    const subscriptionId = typeof query.subscriptionId === "string" ? query.subscriptionId : undefined;
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    const offset = query.offset === undefined ? 0 : Number(query.offset);
    if (!uuid.test(schoolId) || (subscriptionId !== undefined && !uuid.test(subscriptionId))
      || !Number.isInteger(limit) || limit < 1 || limit > 100
      || !Number.isInteger(offset) || offset < 0) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid school ID, optional subscription ID, and valid pagination are required." });
    }
    const reader = dependencies.readPlatformBillingHistory;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing history is not configured." });
    reply.header("Cache-Control", "no-store");
    try {
      const data = await reader({ schoolId, ...(subscriptionId ? { subscriptionId } : {}), limit, offset });
      return { data, pagination: { limit, offset, count: data.length } };
    } catch (error) {
      request.log.error({ err: error }, "Platform billing history read failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Billing history is temporarily unavailable." });
    }
  });

  app.post("/api/v1/platform/billing/subscriptions/expire-due", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const processor = dependencies.processPlatformBillingExpiry;
    if (!processor) return reply.code(503).send({ error: "Service Unavailable", message: "Subscription expiry processing is not configured." });
    reply.header("Cache-Control", "no-store");
    try {
      const expiredCount = await processor();
      return { data: { expiredCount } };
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription expiry processing failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Due subscriptions could not be processed." });
    }
  });

  app.post("/api/v1/platform/billing/subscriptions", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const body: unknown = request.body;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const validDate = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
    if (!isRecord(body) || typeof body.schoolId !== "string" || !uuid.test(body.schoolId)
      || !["basic", "standard", "premium"].includes(String(body.planCode))
      || !["term", "annual"].includes(String(body.billingPeriod))
      || !["pending", "active", "trialing"].includes(String(body.status))
      || !validDate(body.startsAt)
      || (body.endsAt !== null && body.endsAt !== undefined && !validDate(body.endsAt))
      || (body.trialEndsAt !== null && body.trialEndsAt !== undefined && !validDate(body.trialEndsAt))
      || typeof body.implementationFee !== "number" || !Number.isFinite(body.implementationFee)
      || body.implementationFee < 150000 || body.implementationFee > 250000
      || typeof body.waiveImplementationFee !== "boolean"
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500
      || (body.waiveImplementationFee && (typeof body.waiverReason !== "string" || body.waiverReason.trim().length < 3 || body.waiverReason.trim().length > 500))
      || (body.status === "trialing" && !validDate(body.trialEndsAt))
      || (body.status !== "trialing" && body.trialEndsAt !== null && body.trialEndsAt !== undefined)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid school, plan, billing period, lifecycle dates, implementation fee and audit reason. Trials require a trial end date." });
    }
    const assign = dependencies.assignPlatformBillingSubscription;
    if (!assign) return reply.code(503).send({ error: "Service Unavailable", message: "Platform subscription assignment is not configured." });
    try {
      const subscriptionId = await assign({
        schoolId: body.schoolId,
        planCode: body.planCode as "basic" | "standard" | "premium",
        billingPeriod: body.billingPeriod as "term" | "annual",
        status: body.status as "pending" | "active" | "trialing",
        startsAt: body.startsAt,
        endsAt: validDate(body.endsAt) ? body.endsAt : null,
        trialEndsAt: validDate(body.trialEndsAt) ? body.trialEndsAt : null,
        implementationFee: body.implementationFee,
        waiveImplementationFee: body.waiveImplementationFee,
        waiverReason: typeof body.waiverReason === "string" ? body.waiverReason.trim() : "",
        reason: body.reason.trim(),
        actorUserId: request.authenticatedPrincipal!.userId,
      });
      if (!subscriptionId) return reply.code(422).send({ error: "Unprocessable Entity", message: "The subscription could not be assigned. Check the school's active student count and available plan price." });
      return reply.code(201).send({ data: { subscriptionId, status: body.status } });
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription assignment failed");
      return reply.code(422).send({ error: "Unprocessable Entity", message: "The subscription assignment was rejected. Check the school, plan and audit details." });
    }
  });

  app.post("/api/v1/platform/billing/subscriptions/:subscriptionId/lifecycle", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const params = request.params as Record<string, unknown>;
    const body: unknown = request.body;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (typeof params.subscriptionId !== "string" || !uuid.test(params.subscriptionId)
      || !isRecord(body) || !["suspend","resume","cancel","renew"].includes(String(body.action))
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid lifecycle action and an audit reason of 3–500 characters." });
    }
    const transition = dependencies.transitionPlatformBillingSubscription;
    if (!transition) return reply.code(503).send({ error: "Service Unavailable", message: "Subscription lifecycle controls are not configured." });
    try {
      const subscriptionId = await transition({
        subscriptionId: params.subscriptionId,
        action: body.action as "suspend" | "resume" | "cancel" | "renew",
        reason: body.reason.trim(),
        actorUserId: request.authenticatedPrincipal!.userId,
      });
      if (!subscriptionId) return reply.code(422).send({ error: "Unprocessable Entity", message: "The requested subscription transition was rejected." });
      return { data: { subscriptionId, action: body.action } };
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription lifecycle transition failed");
      return reply.code(422).send({ error: "Unprocessable Entity", message: "The subscription cannot make that transition. Check its current status and period dates." });
    }
  });

  app.post("/api/v1/platform/billing/subscriptions/:subscriptionId/addons", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (request, reply) => {
    const params = request.params as Record<string, unknown>;
    const body: unknown = request.body;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const validDate = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
    if (typeof params.subscriptionId !== "string" || !uuid.test(params.subscriptionId)
      || !isRecord(body) || !["parent_portal", "mobile_money_collection", "additional_campus", "staff_training", "sms_bundle"].includes(String(body.addonCode))
      || !Number.isInteger(body.quantity) || Number(body.quantity) < 1 || Number(body.quantity) > 100
      || !["pending", "active"].includes(String(body.status)) || !validDate(body.startsAt)
      || (body.endsAt !== null && body.endsAt !== undefined && !validDate(body.endsAt))
      || (body.providerCost !== null && body.providerCost !== undefined && (typeof body.providerCost !== "number" || !Number.isFinite(body.providerCost) || body.providerCost <= 0))
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500
      || (body.addonCode === "sms_bundle" && (typeof body.providerCost !== "number" || body.providerCost <= 0))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid add-on, quantity, lifecycle dates and audit reason. SMS bundles require verified provider cost." });
    }
    const assign = dependencies.assignPlatformBillingAddon;
    if (!assign) return reply.code(503).send({ error: "Service Unavailable", message: "Platform add-on assignment is not configured." });
    try {
      const addonId = await assign({
        subscriptionId: params.subscriptionId,
        addonCode: body.addonCode as "parent_portal" | "mobile_money_collection" | "additional_campus" | "staff_training" | "sms_bundle",
        quantity: Number(body.quantity),
        status: body.status as "pending" | "active",
        startsAt: body.startsAt,
        endsAt: validDate(body.endsAt) ? body.endsAt : null,
        providerCost: typeof body.providerCost === "number" ? body.providerCost : null,
        reason: body.reason.trim(),
        actorUserId: request.authenticatedPrincipal!.userId,
      });
      if (!addonId) return reply.code(422).send({ error: "Unprocessable Entity", message: "The add-on could not be assigned to this subscription." });
      return reply.code(201).send({ data: { addonId, status: body.status } });
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription add-on assignment failed");
      return reply.code(422).send({ error: "Unprocessable Entity", message: "The add-on assignment was rejected. Check plan availability and audit details." });
    }
  });

  app.get("/api/v1/platform/access", {
    preHandler: [requireAuthentication, requirePlatformAdministrator],
  }, async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { data: { isPlatformAdministrator: true } };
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


  const financeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const financeDate = (value: unknown): value is string =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

  app.get("/api/v1/schools/:schoolId/finance/invoices", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view school finances." });
    }
    const page = parseSchoolRecordPage(request.query);
    if (!page) return reply.code(400).send({ error: "Bad Request", message: "Pagination must use limit 1–100 and offset 0–1000000." });
    const reader = dependencies.readFinanceBalances;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Finance access is not configured." });
    }
    try {
      const records = await reader({ schoolId: context.schoolId, ...page, accessToken });
      if (!Array.isArray(records)) throw new Error("Invalid finance response");
      return { data: records, pagination: page };
    } catch (error) {
      request.log.error({ err: error }, "Finance balance reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Finance records are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/invoices", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to create fee invoices." });
    }
    const body = request.body;
    if (!isRecord(body) || !financeUuid.test(String(body.studentId ?? ""))
      || !financeUuid.test(String(body.academicYearId ?? ""))
      || (body.dueDate !== undefined && body.dueDate !== null && !financeDate(body.dueDate))
      || (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.length > 1000))
      || !Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 50) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a student, academic year and 1–50 valid invoice lines." });
    }
    const lines = body.lines.map((line: unknown) => {
      if (!isRecord(line)) return null;
      const quantity = line.quantity === undefined ? 1 : line.quantity;
      const amount = line.unitAmount;
      if (typeof line.description !== "string" || line.description.trim().length < 2 || line.description.length > 200
        || typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0 || Math.round(quantity * 1000) !== quantity * 1000
        || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || Math.round(amount * 100) !== amount * 100
        || (line.categoryId !== undefined && line.categoryId !== null && !financeUuid.test(String(line.categoryId)))
        || (line.feeStructureId !== undefined && line.feeStructureId !== null && !financeUuid.test(String(line.feeStructureId)))) return null;
      return {
        description: line.description.trim(), quantity, unitAmount: amount,
        ...(typeof line.categoryId === "string" ? { categoryId: line.categoryId } : {}),
        ...(typeof line.feeStructureId === "string" ? { feeStructureId: line.feeStructureId } : {}),
      };
    });
    if (lines.some(line => line === null)) {
      return reply.code(400).send({ error: "Bad Request", message: "One or more invoice lines contain invalid values." });
    }
    const creator = dependencies.createFinanceInvoiceDraft;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Invoice creation is not configured." });
    }
    try {
      const result = await creator({
        schoolId: context.schoolId,
        studentId: body.studentId as string,
        academicYearId: body.academicYearId as string,
        dueDate: typeof body.dueDate === "string" ? body.dueDate : null,
        notes: typeof body.notes === "string" ? body.notes.trim() : "",
        lines: lines as NonNullable<typeof lines[number]>[],
        accessToken,
      });
      if (!isRecord(result)) throw new Error("Invalid invoice creation response");
      return reply.code(201).send({ data: result });
    } catch (error) {
      request.log.error({ err: error }, "Finance draft invoice creation failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The draft invoice could not be created. Check the student, academic year and invoice details." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/invoices/:invoiceId/issue", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to issue fee invoices." });
    }
    const invoiceId = (request.params as Record<string, unknown>).invoiceId;
    if (typeof invoiceId !== "string" || !financeUuid.test(invoiceId)) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid invoice identifier is required." });
    }
    const issuer = dependencies.issueFinanceInvoice;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!issuer || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Invoice issuing is not configured." });
    try {
      const issued = await issuer({ schoolId: context.schoolId, invoiceId, accessToken });
      if (!issued) return reply.code(409).send({ error: "Conflict", message: "The invoice could not be issued. It may no longer be a draft." });
      return { data: { invoiceId, status: "issued" } };
    } catch (error) {
      request.log.error({ err: error }, "Finance invoice issue failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The invoice could not be issued." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/payments", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to record fee payments." });
    }
    const body = request.body;
    const methods = ["cash", "bank_transfer", "mobile_money", "cheque", "other"];
    if (!isRecord(body) || !financeUuid.test(String(body.invoiceId ?? ""))
      || typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0
      || Math.round(body.amount * 100) !== body.amount * 100
      || typeof body.paymentMethod !== "string" || !methods.includes(body.paymentMethod)
      || (body.reference !== undefined && (typeof body.reference !== "string" || body.reference.length > 160))
      || (body.payerName !== undefined && (typeof body.payerName !== "string" || body.payerName.length > 160))
      || (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.length > 1000))
      || (body.paidAt !== undefined && body.paidAt !== null
        && (typeof body.paidAt !== "string" || Number.isNaN(Date.parse(body.paidAt))))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid invoice, amount, payment method and optional payment details." });
    }
    const recorder = dependencies.recordFinancePayment;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!recorder || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Payment recording is not configured." });
    try {
      const result = await recorder({
        schoolId: context.schoolId,
        invoiceId: body.invoiceId as string,
        amount: body.amount,
        paymentMethod: body.paymentMethod,
        reference: typeof body.reference === "string" ? body.reference.trim() : "",
        payerName: typeof body.payerName === "string" ? body.payerName.trim() : "",
        paidAt: typeof body.paidAt === "string" ? body.paidAt : null,
        notes: typeof body.notes === "string" ? body.notes.trim() : "",
        accessToken,
      });
      if (!isRecord(result)) throw new Error("Invalid payment response");
      return reply.code(201).send({ data: result });
    } catch (error) {
      request.log.error({ err: error }, "Finance payment recording failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The payment could not be recorded. Check the invoice balance and payment details." });
    }
  });


  app.get("/api/v1/schools/:schoolId/finance/adjustments", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view fee adjustments." });
    }
    const page = parseSchoolRecordPage(request.query);
    if (!page) return reply.code(400).send({ error: "Bad Request", message: "Pagination must use limit 1–100 and offset 0–1000000." });
    const reader = dependencies.readFinanceAdjustments;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Fee adjustment access is not configured." });
    try {
      const rows = await reader({ schoolId: context.schoolId, ...page, accessToken });
      if (!Array.isArray(rows)) throw new Error("Invalid adjustment response");
      return { data: rows, pagination: page };
    } catch (error) {
      request.log.error({ err: error }, "Finance adjustment reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Fee adjustments are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/invoices/:invoiceId/adjustments", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to create fee adjustments." });
    }
    const params = request.params as Record<string, unknown>;
    const body = request.body;
    const types = ["scholarship", "discount", "waiver", "credit", "debit"];
    if (typeof params.invoiceId !== "string" || !financeUuid.test(params.invoiceId)
      || !isRecord(body) || typeof body.adjustmentType !== "string" || !types.includes(body.adjustmentType)
      || typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0
      || body.amount > 100000000000 || Math.round(body.amount * 100) !== body.amount * 100
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Enter a valid adjustment type, amount and reason." });
    }
    const creator = dependencies.createFinanceAdjustment;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Fee adjustment creation is not configured." });
    try {
      const result = await creator({
        schoolId: context.schoolId, invoiceId: params.invoiceId,
        adjustmentType: body.adjustmentType, amount: body.amount, reason: body.reason.trim(), accessToken,
      });
      if (!isRecord(result) || typeof result.adjustment_id !== "string") {
        return reply.code(503).send({ error: "Service Unavailable", message: "The fee adjustment could not be created." });
      }
      return reply.code(201).send({ data: result });
    } catch (error) {
      request.log.error({ err: error }, "Finance adjustment creation failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The fee adjustment could not be created." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/adjustments/:adjustmentId/review", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to review fee adjustments." });
    }
    const params = request.params as Record<string, unknown>;
    const body = request.body;
    if (typeof params.adjustmentId !== "string" || !financeUuid.test(params.adjustmentId)
      || !isRecord(body) || !["approved", "rejected"].includes(String(body.decision))
      || (body.reviewNote !== undefined && typeof body.reviewNote !== "string")
      || (typeof body.reviewNote === "string" && body.reviewNote.length > 500)) {
      return reply.code(400).send({ error: "Bad Request", message: "Choose approve or reject and provide a valid review note." });
    }
    const reviewer = dependencies.reviewFinanceAdjustment;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reviewer || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Fee adjustment review is not configured." });
    try {
      const reviewed = await reviewer({
        schoolId: context.schoolId, adjustmentId: params.adjustmentId,
        decision: body.decision as "approved" | "rejected",
        reviewNote: typeof body.reviewNote === "string" ? body.reviewNote.trim() : "", accessToken,
      });
      if (!reviewed) return reply.code(409).send({ error: "Conflict", message: "This adjustment is no longer pending or cannot be reviewed." });
      return { data: { reviewed: true } };
    } catch (error) {
      request.log.error({ err: error }, "Finance adjustment review failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The fee adjustment could not be reviewed." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/catalog", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view fee setup." });
    }
    const reader = dependencies.readFinanceCatalog;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Fee setup is not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, accessToken });
      if (!data || !Array.isArray(data.categories) || !Array.isArray(data.structures)) throw new Error("Invalid finance catalog");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance catalog reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Fee setup could not be loaded." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/categories", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to create fee categories." });
    }
    const body = request.body;
    if (!isRecord(body) || typeof body.code !== "string" || !/^[A-Za-z0-9_-]{2,32}$/.test(body.code.trim())
      || typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 100
      || (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 500))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid category code, name and optional description." });
    }
    const creator = dependencies.createFinanceCategory;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Fee category creation is not configured." });
    try {
      const data = await creator({
        schoolId: context.schoolId, code: body.code.trim(), name: body.name.trim(),
        description: typeof body.description === "string" ? body.description.trim() : "", accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid category creation response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Fee category creation failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The fee category could not be created. Check that its code is unique." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/structures", {
    preHandler: [requireAuthentication, requireTenantContext, requireSubscriptionFeature("finance.fee_management")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to create fee structures." });
    }
    const body = request.body;
    if (!isRecord(body) || !financeUuid.test(String(body.academicYearId ?? ""))
      || !financeUuid.test(String(body.categoryId ?? ""))
      || (body.classId !== undefined && body.classId !== null && !financeUuid.test(String(body.classId)))
      || typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 120
      || typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0
      || Math.round(body.amount * 100) !== body.amount * 100
      || (body.dueDate !== undefined && body.dueDate !== null && !financeDate(body.dueDate))
      || (body.isMandatory !== undefined && typeof body.isMandatory !== "boolean")) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid academic year, category, name, amount and optional class or due date." });
    }
    const creator = dependencies.createFinanceStructure;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Fee structure creation is not configured." });
    try {
      const data = await creator({
        schoolId: context.schoolId, academicYearId: body.academicYearId as string,
        classId: typeof body.classId === "string" ? body.classId : null,
        categoryId: body.categoryId as string, name: body.name.trim(), amount: body.amount,
        dueDate: typeof body.dueDate === "string" ? body.dueDate : null,
        isMandatory: typeof body.isMandatory === "boolean" ? body.isMandatory : true, accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid fee structure creation response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Fee structure creation failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The fee structure could not be created. Check the school year, class and category." });
    }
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
