import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { registerRateLimiting, withCircuitBreakers } from "./resilience.js";
import cors from "@fastify/cors";
import type { ApiConfig } from "./config.js";
import type { FounderSchoolProvisioner } from "./domain/founder-school-provisioning.js";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createPayChanguCheckout, verifyPayChanguPayment, verifyPayChanguWebhookSignature } from "./paychangu.js";
import { createPayChanguConnectLink, decryptPayChanguAccessToken, encryptPayChanguAccessToken, getPayChanguConnectedMerchant } from "./paychangu-connect.js";
import { parseAuthenticatedPrincipal, type AuthenticationAdapter } from "./domain/authentication.js";
import { parseTenantRequestContext, type TenantContextResolver } from "./domain/tenant-authorization.js";
import { canReadSchoolProfile, parseSchoolProfile, type SchoolProfileReader } from "./domain/school-profile.js";
import { canReadSchoolRecords, parseSchoolRecordPage, parseSchoolRecordResource, type SchoolRecordsReader } from "./domain/school-records.js";
import { parseUserSchools, type UserSchoolsReader } from "./domain/user-schools.js";

import type { FinanceAccountBalanceReader, FinanceAccountPaymentRecorder, FinanceBalanceReader, FinanceCatalogReader, FinanceCategoryCreator, FinanceInvoiceDraftCreator, FinanceInvoiceIssuer, FinancePaymentRecorder, FinanceStructureCreator, FinancePackageCreator, FinanceAdjustmentReader, FinanceAdjustmentCreator, FinanceAdjustmentReviewer, FinancePaymentReader, FinanceAccountingReader, FinancePeriodCreator, FinancePeriodCloser, FinancePeriodCloseReadinessReader, FinanceJournalPoster, FinanceManualJournalReverser, FinanceStatementReader, FinanceBudgetWorkspaceReader, FinanceBudgetCreator, FinanceExpenseWorkspaceReader, FinanceCostCentreReader, FinanceCostCentreCreator, FinanceSupplierCreator, FinanceExpenseCreator, FinanceExpenseReviewer, FinanceExpensePayer, FinanceIncomeWorkspaceReader, FinanceIncomeRecorder, FinanceIncomeReverser, FinanceReconciliationWorkspaceReader, FinanceReconciliationActions, FinanceFeeChargePoster, FinanceFeeReceiptPoster, FinanceFeeWorkspaceReader, FinanceFeeMapping, SchoolNoticeSmsDispatcher, TumaSendDeliveryEventRecorder } from "./persistence/supabase-adapters.js";
import { createParentAttemptKey, generateParentAccessCode, generateParentSessionToken, hashParentSessionToken, hashParentPin } from "./domain/parent-access.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody: Buffer | null;
  }
}

export type ParentPortalReader = (input: { studentIdNumber: string; codeHash: string; attemptKey: string; sessionHash: string }) => Promise<unknown | null>;
export type ParentPortalSessionReader = (sessionHash: string) => Promise<unknown | null>;
export type ParentPortalSessionRevoker = (sessionHash: string) => Promise<boolean>;
export type ParentFeeCheckoutIntentCreator = (input: { sessionHash: string; amount: number; txRef: string; idempotencyKey: string }) => Promise<unknown>;
export type ParentAccessCodeIssuer = (input: { schoolId: string; studentId: string; guardianId: string; codeHash: string; accessToken: string }) => Promise<string | null>;
export type ParentAccessCodeRevoker = (input: { schoolId: string; codeId: string; accessToken: string }) => Promise<boolean>;
export type ParentPinSetter = (input: { studentIdNumber: string; activationHash: string; pinHash: string; attemptKey: string }) => Promise<boolean>;
export type FinanceReceiptReader = (input: { schoolId: string; paymentId: string; accessToken: string }) => Promise<unknown | null>;
export type FinancePaymentReverser = (input: { schoolId: string; paymentId: string; reason: string; accessToken: string }) => Promise<unknown | null>;

export type SchoolSmsWalletReader = (input: { schoolId: string; accessToken: string }) => Promise<unknown>;
export type SchoolSmsCheckoutIntentCreator = (input: { schoolId: string; credits: number; txRef: string; idempotencyKey: string }) => Promise<unknown>;
export type SchoolSmsCheckoutAttacher = (input: { txRef: string; checkoutUrl: string }) => Promise<unknown>;

export type SchoolPlatformSubscriptionReader = (input: { schoolId: string; accessToken: string }) => Promise<unknown>;
export type PlatformSubscriptionBillingSettingsReader = (input: { actorAuthUserId: string }) => Promise<unknown>;
export type PlatformSubscriptionBillingSettingsUpdater = (input: {
  actorAuthUserId: string; requestId: string; monthlyDurationMonths: number;
  termlyDurationMonths: number; annualDurationMonths: number; reason: string;
}) => Promise<unknown>;
export type PayChanguCheckoutIntentCreator = (input: { schoolId: string; planVersionId: string; txRef: string; idempotencyKey: string }) => Promise<unknown>;
export type PayChanguCheckoutAttacher = (input: { txRef: string; checkoutUrl: string }) => Promise<unknown>;
export type PayChanguCheckoutIntentReader = (input: { txRef: string }) => Promise<unknown>;
export type PayChanguPaymentConfirmer = (input: { txRef: string; providerReference: string; amount: number; currency: string; mode: string }) => Promise<unknown>;
export type SchoolPayChanguCheckoutOptionsReader = () => Promise<unknown>;
export type SchoolPayChanguConnectStateCreator = (input: { schoolId: string; actorAuthUserId: string; stateHash: string; mode: "test" | "live" }) => Promise<unknown>;
export type SchoolPayChanguConnectionCompleter = (input: { stateHash: string; merchantId: string | null; merchantName: string | null; merchantEmail: string | null; mode: "test" | "live"; ciphertext: string; iv: string; tag: string }) => Promise<unknown>;
export type SchoolPayChanguConnectionReader = (schoolId: string) => Promise<unknown>;
export type SchoolPayChanguConnectionDisconnector = (schoolId: string) => Promise<unknown>;
export type SchoolFeePayChanguCheckoutIntentCreator = (input: { schoolId: string; studentId: string; academicYearId: string; amount: number; txRef: string; idempotencyKey: string; actorAuthUserId: string }) => Promise<unknown>;
export type SchoolFeePayChanguCheckoutAttacher = (input: { txRef: string; checkoutUrl: string }) => Promise<unknown>;
export type SchoolFeePayChanguCheckoutReader = (txRef: string) => Promise<unknown>;
export type SchoolFeePayChanguPaymentConfirmer = (input: { txRef: string; providerReference: string; amount: number; currency: string; mode: string }) => Promise<unknown>;
export type SchoolFeePayChanguCheckoutFailureMarker = (input: { txRef: string; reason: string }) => Promise<unknown>;
export type PlatformSubscriptionPlansReader = (input: { actorAuthUserId: string }) => Promise<unknown>;
export type PlatformSchoolSubscriptionsReader = (input: { actorAuthUserId: string }) => Promise<unknown>;
export type PlatformSubscriptionPlanCreator = (input: {
  actorAuthUserId: string; requestId: string; code: string; displayName: string; description?: string;
}) => Promise<unknown>;
export type PlatformSubscriptionPlanVersionCreator = (input: {
  actorAuthUserId: string; requestId: string; planId: string; currency: string;
  amount: number | null; billingInterval: "monthly" | "termly" | "annual";
  entitlements: Record<string, unknown>; limits: Record<string, unknown>;
}) => Promise<unknown>;
export type PlatformSubscriptionPlanVersionActivator = (input: {
  actorAuthUserId: string; requestId: string; planVersionId: string; effectiveFrom: string;
}) => Promise<unknown>;
export type PlatformSchoolSubscriptionAssigner = (input: {
  actorAuthUserId: string; requestId: string; schoolId: string; planVersionId: string;
  startsAt: string; periodStart: string; periodEnd: string; reason: string;
}) => Promise<unknown>;
export type PlatformSubscriptionInvoiceIssuer = (input: {
  actorAuthUserId: string; requestId: string; subscriptionId: string; dueAt: string;
  taxAmount: string; reason: string;
}) => Promise<unknown>;
export type PlatformSubscriptionPaymentConfirmer = (input: {
  actorAuthUserId: string; requestId: string; invoiceId: string; amount: string;
  currency: string; paymentReference: string; receivedAt: string; reason: string;
}) => Promise<unknown>;
export type PlatformSubscriptionInvoicesReader = (input: { actorAuthUserId: string }) => Promise<unknown>;
export type PlatformControlCentreOverviewReader = (input: { actorAuthUserId: string }) => Promise<unknown>;
export type PlatformUserDirectoryReader = (input: { actorAuthUserId: string; search?: string; limit: number; offset: number }) => Promise<unknown>;
export type PlatformAuditEventsReader = (input: { actorAuthUserId: string; search?: string; schoolId?: string; limit: number; offset: number }) => Promise<unknown>;
export type PlatformSupportTicketReader = (input: { actorAuthUserId: string; search?: string; status?: string; priority?: string; limit: number; offset: number }) => Promise<unknown>;
export type PlatformSupportTicketCreator = (input: { actorAuthUserId: string; schoolId: string; reporterName: string; reporterEmail?: string; category: string; priority: string; title: string; description: string }) => Promise<unknown>;
export type PlatformSupportTicketUpdater = (input: { actorAuthUserId: string; ticketId: string; status?: string; priority?: string; assignee?: string; resolution?: string; reason: string }) => Promise<unknown>;
export type PlatformSupportNoteCreator = (input: { actorAuthUserId: string; ticketId: string; body: string }) => Promise<unknown>;
export type SchoolEntitlementChecker = (input: { accessToken: string; schoolId: string; entitlementKey: string }) => Promise<unknown>;

export interface ApiDependencies {
  authenticateRequest?: AuthenticationAdapter;
  provisionSchoolAsFounder?: FounderSchoolProvisioner;
  resolveTenantContext?: TenantContextResolver;
  readSchoolProfile?: SchoolProfileReader;
  readSchoolRecords?: SchoolRecordsReader;
  listUserSchools?: UserSchoolsReader;
  verifyParentAccess?: ParentPortalReader;
  readParentPortalSession?: ParentPortalSessionReader;
  revokeParentPortalSession?: ParentPortalSessionRevoker;
  createParentSchoolFeePayChanguCheckoutIntent?: ParentFeeCheckoutIntentCreator;
  issueParentAccessCode?: ParentAccessCodeIssuer;
  revokeParentAccessCode?: ParentAccessCodeRevoker;
  setParentPin?: ParentPinSetter;
  readFinanceBalances?: FinanceBalanceReader;
  readFinanceAccountBalances?: FinanceAccountBalanceReader;
  recordFinanceAccountPayment?: FinanceAccountPaymentRecorder;
  createFinanceInvoiceDraft?: FinanceInvoiceDraftCreator;
  issueFinanceInvoice?: FinanceInvoiceIssuer;
  recordFinancePayment?: FinancePaymentRecorder;
  readFinancePayments?: FinancePaymentReader;
  readFinanceReceipt?: FinanceReceiptReader;
  reverseFinancePayment?: FinancePaymentReverser;
  readFinanceCatalog?: FinanceCatalogReader;
  createFinanceCategory?: FinanceCategoryCreator;
  createFinanceStructure?: FinanceStructureCreator;
  createFinancePackage?: FinancePackageCreator;
  readFinanceAdjustments?: FinanceAdjustmentReader;
  createFinanceAdjustment?: FinanceAdjustmentCreator;
  reviewFinanceAdjustment?: FinanceAdjustmentReviewer;
  financeFeeMapping?: FinanceFeeMapping;
  readFinanceFeeWorkspace?: FinanceFeeWorkspaceReader;
  postFinanceFeeCharge?: FinanceFeeChargePoster;
  postFinanceFeeReceipt?: FinanceFeeReceiptPoster;
  readFinanceAccounting?: FinanceAccountingReader;
  createFinancePeriod?: FinancePeriodCreator;
  closeFinancePeriod?: FinancePeriodCloser;
  readFinancePeriodCloseReadiness?: FinancePeriodCloseReadinessReader;
  postFinanceJournal?: FinanceJournalPoster;
  reverseManualFinanceJournal?: FinanceManualJournalReverser;
  readFinanceStatements?: FinanceStatementReader;
  readFinanceBudgetWorkspace?: FinanceBudgetWorkspaceReader;
  createFinanceBudget?: FinanceBudgetCreator;
  readFinanceExpenseWorkspace?: FinanceExpenseWorkspaceReader;
  readFinanceCostCentres?: FinanceCostCentreReader;
  createFinanceCostCentre?: FinanceCostCentreCreator;
  createFinanceSupplier?: FinanceSupplierCreator;
  createFinanceExpense?: FinanceExpenseCreator;
  reviewFinanceExpense?: FinanceExpenseReviewer;
  payFinanceExpense?: FinanceExpensePayer;
  readFinanceIncomeWorkspace?: FinanceIncomeWorkspaceReader;
  recordFinanceIncome?: FinanceIncomeRecorder;
  reverseFinanceIncome?: FinanceIncomeReverser;
  readFinanceReconciliationWorkspace?: FinanceReconciliationWorkspaceReader;
  financeReconciliationActions?: FinanceReconciliationActions;
  readSchoolPlatformSubscription?: SchoolPlatformSubscriptionReader;
  readSchoolSmsWallet?: SchoolSmsWalletReader;
  createSchoolSmsCheckoutIntent?: SchoolSmsCheckoutIntentCreator;
  attachSchoolSmsCheckout?: SchoolSmsCheckoutAttacher;
  readPlatformSubscriptionBillingSettings?: PlatformSubscriptionBillingSettingsReader;
  updatePlatformSubscriptionBillingSettings?: PlatformSubscriptionBillingSettingsUpdater;
  readSchoolPayChanguCheckoutOptions?: SchoolPayChanguCheckoutOptionsReader;
  beginSchoolPayChanguConnect?: SchoolPayChanguConnectStateCreator;
  completeSchoolPayChanguConnect?: SchoolPayChanguConnectionCompleter;
  readSchoolPayChanguConnection?: SchoolPayChanguConnectionReader;
  disconnectSchoolPayChanguConnection?: SchoolPayChanguConnectionDisconnector;
  createSchoolFeePayChanguCheckoutIntent?: SchoolFeePayChanguCheckoutIntentCreator;
  attachSchoolFeePayChanguCheckout?: SchoolFeePayChanguCheckoutAttacher;
  readSchoolFeePayChanguCheckout?: SchoolFeePayChanguCheckoutReader;
  confirmSchoolFeePayChanguPayment?: SchoolFeePayChanguPaymentConfirmer;
  failSchoolFeePayChanguCheckout?: SchoolFeePayChanguCheckoutFailureMarker;
  createPayChanguCheckoutIntent?: PayChanguCheckoutIntentCreator;
  attachPayChanguCheckout?: PayChanguCheckoutAttacher;
  readPayChanguCheckoutIntent?: PayChanguCheckoutIntentReader;
  confirmPayChanguPayment?: PayChanguPaymentConfirmer;
  listPlatformSubscriptionPlans?: PlatformSubscriptionPlansReader;
  listPlatformSchoolSubscriptions?: PlatformSchoolSubscriptionsReader;
  createPlatformSubscriptionPlan?: PlatformSubscriptionPlanCreator;
  createPlatformSubscriptionPlanVersion?: PlatformSubscriptionPlanVersionCreator;
  activatePlatformSubscriptionPlanVersion?: PlatformSubscriptionPlanVersionActivator;
  assignPlatformSchoolSubscription?: PlatformSchoolSubscriptionAssigner;
  issuePlatformSubscriptionInvoice?: PlatformSubscriptionInvoiceIssuer;
  confirmPlatformSubscriptionPayment?: PlatformSubscriptionPaymentConfirmer;
  listPlatformSubscriptionInvoices?: PlatformSubscriptionInvoicesReader;
  readPlatformControlCentreOverview?: PlatformControlCentreOverviewReader;
  listPlatformUsers?: PlatformUserDirectoryReader;
  listPlatformAuditEvents?: PlatformAuditEventsReader;
  listPlatformSupportTickets?: PlatformSupportTicketReader;
  createPlatformSupportTicket?: PlatformSupportTicketCreator;
  updatePlatformSupportTicket?: PlatformSupportTicketUpdater;
  addPlatformSupportNote?: PlatformSupportNoteCreator;
  checkSchoolEntitlement?: SchoolEntitlementChecker;
  enforceSchoolEntitlements?: boolean;
  dispatchSchoolNoticeSms?: SchoolNoticeSmsDispatcher;
  recordTumaSendDeliveryEvent?: TumaSendDeliveryEventRecorder;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function buildApp(config: ApiConfig, logger: boolean | object = true, dependencies: ApiDependencies = {}): FastifyInstance {
  const protectedDependencies = withCircuitBreakers(dependencies);
  const loggerOptions = logger === true ? { redact: { paths: ["req.url", "req.headers.authorization", "req.headers.cookie"], censor: "[REDACTED]" } } : logger;
  const app = Fastify({
    logger: loggerOptions,
    trustProxy: config.trustedProxies.length > 0 ? config.trustedProxies : false,
    requestIdHeader: "x-request-id",
    requestIdLogLabel: "requestId",
  });

  app.decorateRequest("rawBody", null);
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    request.rawBody = Buffer.isBuffer(body) ? body : Buffer.from(body);
    try { done(null, body.length ? JSON.parse(body.toString("utf8")) : null); }
    catch (error) {
      if (request.url.split("?")[0] === "/api/v1/webhooks/tumasend") {
        request.log.warn({ reason: "invalid_json_body", bodyBytes: body.length }, "Rejected malformed TumaSend webhook body");
      }
      done(error as Error);
    }
  });
  app.decorateRequest("authenticatedPrincipal", null);
  app.decorateRequest("tenantContext", null);
  app.register(cors, { origin: config.webOrigins, credentials: true });
  registerRateLimiting(app);

  const requireAuthentication = async (request: FastifyRequest, reply: FastifyReply) => {
    const adapter = protectedDependencies.authenticateRequest;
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
    const resolver = protectedDependencies.resolveTenantContext;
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

  const requireSchoolEntitlement = (entitlementKey: string) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (!protectedDependencies.enforceSchoolEntitlements) return;
    const principal = request.authenticatedPrincipal;
    const context = request.tenantContext;
    if (!principal?.accessToken || !context) {
      return reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
    }
    const checker = protectedDependencies.checkSchoolEntitlement;
    if (!checker) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Subscription access checks are not configured." });
    }
    try {
      const result = await checker({
        accessToken: principal.accessToken,
        schoolId: context.schoolId,
        entitlementKey,
      });
      if (!isRecord(result) || typeof result.allowed !== "boolean") {
        throw new Error("Invalid subscription entitlement response");
      }
      if (!result.allowed) {
        return reply.code(403).send({
          error: "Forbidden",
          message: "This capability is not included in the school's active EduManager subscription.",
          code: "SUBSCRIPTION_ENTITLEMENT_REQUIRED",
          entitlement: entitlementKey,
        });
      }
      const accessMode = result.accessMode;
      if (accessMode !== undefined && accessMode !== "full" && accessMode !== "grace" && accessMode !== "read_only") {
        throw new Error("Invalid subscription access mode");
      }
      if (accessMode === "read_only") {
        reply.header("X-EduManager-Access-Mode", "read_only");
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
          return reply.code(403).send({
            error: "Forbidden",
            message: "This school's subscription has expired. Records are available in read-only mode; renew the subscription to make changes.",
            code: "SUBSCRIPTION_READ_ONLY",
            entitlement: entitlementKey,
          });
        }
      } else if (accessMode === "grace") {
        reply.header("X-EduManager-Access-Mode", "grace");
      }
    } catch (error) {
      request.log.error({ err: error, schoolId: context.schoolId, entitlementKey }, "School subscription entitlement check failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Subscription access could not be verified." });
    }
  };

  const requireSchoolSubscriptionWritable = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!protectedDependencies.enforceSchoolEntitlements) return;
    const principal = request.authenticatedPrincipal;
    const context = request.tenantContext;
    if (!principal?.accessToken || !context) {
      return reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
    }
    const checker = protectedDependencies.checkSchoolEntitlement;
    if (!checker) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Subscription access checks are not configured." });
    }
    try {
      // Internal access-state check; it does not grant any product entitlement.
      const result = await checker({
        accessToken: principal.accessToken,
        schoolId: context.schoolId,
        entitlementKey: "school_access",
      });
      if (!isRecord(result) || typeof result.allowed !== "boolean") {
        throw new Error("Invalid school subscription access response");
      }
      if (!result.allowed) {
        return reply.code(403).send({
          error: "Forbidden",
          message: "An active EduManager subscription is required to make changes.",
          code: "SUBSCRIPTION_REQUIRED",
        });
      }
      const accessMode = result.accessMode;
      if (accessMode !== undefined && accessMode !== "full" && accessMode !== "grace" && accessMode !== "read_only") {
        throw new Error("Invalid subscription access mode");
      }
      if (accessMode === "read_only") {
        reply.header("X-EduManager-Access-Mode", "read_only");
        return reply.code(403).send({
          error: "Forbidden",
          message: "This school's subscription has expired. Records are available in read-only mode; renew the subscription to make changes.",
          code: "SUBSCRIPTION_READ_ONLY",
        });
      }
      if (accessMode === "grace") reply.header("X-EduManager-Access-Mode", "grace");
    } catch (error) {
      request.log.error({ err: error, schoolId: context.schoolId }, "School subscription write-access check failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Subscription access could not be verified." });
    }
  };

  const schoolRecordEntitlements: Record<string, string> = {
    "students": "students",
    "academic-years": "academics",
    "academic-terms": "academics",
    "classes": "academics",
    "student-guardians": "students",
    "guardians": "students",
    "enrolments": "academics",
  };

  const requireSchoolRecordEntitlement = async (request: FastifyRequest, reply: FastifyReply) => {
    const { resource } = request.params as { resource?: unknown };
    if (typeof resource !== "string" || !schoolRecordEntitlements[resource]) {
      return reply.code(404).send({ error: "Not Found", message: "The requested school-record resource does not exist." });
    }
    return requireSchoolEntitlement(schoolRecordEntitlements[resource])(request, reply);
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

  const platformUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const platformBillingIntervals = ["monthly", "termly", "annual"] as const;

  app.post("/api/v1/platform/subscription-plans", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const body = request.body;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    if (!isRecord(body) || typeof body.requestId !== "string" || !platformUuid.test(body.requestId)
      || typeof body.code !== "string" || !/^[a-z0-9][a-z0-9_-]{1,47}$/.test(body.code)
      || typeof body.displayName !== "string" || body.displayName.trim().length < 2 || body.displayName.trim().length > 100
      || (body.description !== undefined && body.description !== null && (typeof body.description !== "string" || body.description.length > 1000))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid request ID, plan code and display name." });
    }
    const creator = protectedDependencies.createPlatformSubscriptionPlan;
    if (!creator) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing administration is not configured." });
    try {
      const data = await creator({
        actorAuthUserId: principal.authUserId, requestId: body.requestId,
        code: body.code, displayName: body.displayName.trim(),
        ...(typeof body.description === "string" && body.description.trim() ? { description: body.description.trim() } : {}),
      });
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription plan creation failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Plan creation failed. Retry with the same request ID." });
    }
  });

  app.post("/api/v1/platform/subscription-plans/:planId/versions", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const { planId } = request.params as { planId?: unknown };
    const body = request.body;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    if (typeof planId !== "string" || !platformUuid.test(planId) || !isRecord(body)
      || typeof body.requestId !== "string" || !platformUuid.test(body.requestId)
      || typeof body.currency !== "string" || !/^[A-Za-z]{3}$/.test(body.currency)
      || (body.amount !== null && (typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount < 0 || body.amount > 999999999999.99 || Math.round(body.amount * 100) !== body.amount * 100))
      || typeof body.billingInterval !== "string" || !platformBillingIntervals.includes(body.billingInterval as typeof platformBillingIntervals[number])
      || (body.entitlements !== undefined && !isRecord(body.entitlements))
      || (body.limits !== undefined && !isRecord(body.limits))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid currency, optional price, billing interval and object-based entitlements and limits." });
    }
    const creator = protectedDependencies.createPlatformSubscriptionPlanVersion;
    if (!creator) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing administration is not configured." });
    try {
      const data = await creator({
        actorAuthUserId: principal.authUserId, requestId: body.requestId, planId,
        currency: body.currency.toUpperCase(), amount: body.amount as number | null,
        billingInterval: body.billingInterval as typeof platformBillingIntervals[number],
        entitlements: isRecord(body.entitlements) ? body.entitlements : {},
        limits: isRecord(body.limits) ? body.limits : {},
      });
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription plan version creation failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Plan version creation failed. Retry with the same request ID." });
    }
  });

  app.post("/api/v1/platform/subscription-plan-versions/:versionId/activate", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const { versionId } = request.params as { versionId?: unknown };
    const body = request.body;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    if (typeof versionId !== "string" || !platformUuid.test(versionId) || !isRecord(body)
      || typeof body.requestId !== "string" || !platformUuid.test(body.requestId)
      || typeof body.effectiveFrom !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(body.effectiveFrom) || !Number.isFinite(Date.parse(body.effectiveFrom))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid request ID and effective date." });
    }
    const activator = protectedDependencies.activatePlatformSubscriptionPlanVersion;
    if (!activator) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing administration is not configured." });
    try {
      const data = await activator({
        actorAuthUserId: principal.authUserId, requestId: body.requestId,
        planVersionId: versionId, effectiveFrom: body.effectiveFrom,
      });
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription plan activation failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Plan activation failed. Retry with the same request ID." });
    }
  });

  app.post("/api/v1/platform/subscriptions/assign", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const body = request.body;
    const isoDate = (value: unknown): value is string => typeof value === "string"
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      && Number.isFinite(Date.parse(value));
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    if (!isRecord(body) || typeof body.requestId !== "string" || !platformUuid.test(body.requestId)
      || typeof body.schoolId !== "string" || !platformUuid.test(body.schoolId)
      || typeof body.planVersionId !== "string" || !platformUuid.test(body.planVersionId)
      || !isoDate(body.startsAt) || !isoDate(body.periodStart) || !isoDate(body.periodEnd)
      || Date.parse(body.startsAt) > Date.parse(body.periodStart)
      || Date.parse(body.periodEnd) <= Date.parse(body.periodStart)
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid school, active plan version, explicit start and billing-period dates, and an audit reason." });
    }
    const assigner = protectedDependencies.assignPlatformSchoolSubscription;
    if (!assigner) return reply.code(503).send({ error: "Service Unavailable", message: "Platform subscription assignment is not configured." });
    try {
      const data = await assigner({
        actorAuthUserId: principal.authUserId, requestId: body.requestId,
        schoolId: body.schoolId, planVersionId: body.planVersionId,
        startsAt: body.startsAt, periodStart: body.periodStart, periodEnd: body.periodEnd,
        reason: body.reason.trim(),
      });
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Platform school subscription assignment failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 422).send({
        error: denied ? "Forbidden" : "Unprocessable Entity",
        message: denied ? "Founder authorization required." : "The subscription could not be assigned. Verify the active plan version, school and existing subscription.",
      });
    }
  });

  const isIsoTimestamp = (value: unknown): value is string => typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
  const isMoneyAmount = (value: unknown, allowZero = false): value is string =>
    typeof value === "string" && /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(value)
    && (allowZero || Number(value) > 0);

  app.get("/api/v1/platform/subscription-invoices", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const reader = protectedDependencies.listPlatformSubscriptionInvoices;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform invoice reporting is not configured." });
    try {
      return { data: await reader({ actorAuthUserId: principal.authUserId }) };
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription invoice lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Platform invoices are temporarily unavailable." });
    }
  });

  app.post("/api/v1/platform/subscription-invoices/issue", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const body = request.body;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    if (!isRecord(body) || typeof body.requestId !== "string" || !platformUuid.test(body.requestId)
      || typeof body.subscriptionId !== "string" || !platformUuid.test(body.subscriptionId)
      || !isIsoTimestamp(body.dueAt) || !isMoneyAmount(body.taxAmount, true)
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a subscription, explicit due date, tax amount (including zero if approved), and audit reason." });
    }
    const issuer = protectedDependencies.issuePlatformSubscriptionInvoice;
    if (!issuer) return reply.code(503).send({ error: "Service Unavailable", message: "Platform invoice issuance is not configured." });
    try {
      const data = await issuer({
        actorAuthUserId: principal.authUserId, requestId: body.requestId,
        subscriptionId: body.subscriptionId, dueAt: body.dueAt,
        taxAmount: body.taxAmount, reason: body.reason.trim(),
      });
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription invoice issuance failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 422).send({
        error: denied ? "Forbidden" : "Unprocessable Entity",
        message: denied ? "Founder authorization required." : "The invoice could not be issued. Check the subscription period, plan price and whether an invoice already exists.",
      });
    }
  });

  app.post("/api/v1/platform/subscription-invoices/:invoiceId/payments/confirm", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const body = request.body;
    const { invoiceId } = request.params as { invoiceId?: string };
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    if (!invoiceId || !platformUuid.test(invoiceId) || !isRecord(body)
      || typeof body.requestId !== "string" || !platformUuid.test(body.requestId)
      || !isMoneyAmount(body.amount) || typeof body.currency !== "string" || !/^[A-Z]{3}$/.test(body.currency)
      || typeof body.paymentReference !== "string" || body.paymentReference.trim().length < 1 || body.paymentReference.trim().length > 160
      || !isIsoTimestamp(body.receivedAt) || Date.parse(body.receivedAt) > Date.now()
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid invoice, positive amount, currency, payment reference, received date and audit reason." });
    }
    const confirmer = protectedDependencies.confirmPlatformSubscriptionPayment;
    if (!confirmer) return reply.code(503).send({ error: "Service Unavailable", message: "Manual subscription payment confirmation is not configured." });
    try {
      const data = await confirmer({
        actorAuthUserId: principal.authUserId, requestId: body.requestId,
        invoiceId, amount: body.amount, currency: body.currency,
        paymentReference: body.paymentReference.trim(), receivedAt: body.receivedAt,
        reason: body.reason.trim(),
      });
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription payment confirmation failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 422).send({
        error: denied ? "Forbidden" : "Unprocessable Entity",
        message: denied ? "Founder authorization required." : "The payment could not be confirmed. Check the invoice balance, currency and payment evidence.",
      });
    }
  });

  app.get("/api/v1/platform/subscription-billing-settings", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const reader = protectedDependencies.readPlatformSubscriptionBillingSettings;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Subscription billing settings are not configured." });
    try { return { data: await reader({ actorAuthUserId: principal.authUserId }) }; }
    catch (error) {
      request.log.error({ err: error }, "Subscription billing settings lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Subscription billing settings are temporarily unavailable." });
    }
  });

  app.put("/api/v1/platform/subscription-billing-settings", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const body = request.body;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    if (!isRecord(body) || typeof body.requestId !== "string" || !platformUuid.test(body.requestId)
      || typeof body.monthlyDurationMonths !== "number" || !Number.isInteger(body.monthlyDurationMonths) || body.monthlyDurationMonths < 1 || body.monthlyDurationMonths > 12
      || typeof body.termlyDurationMonths !== "number" || !Number.isInteger(body.termlyDurationMonths) || body.termlyDurationMonths < 1 || body.termlyDurationMonths > 12
      || typeof body.annualDurationMonths !== "number" || !Number.isInteger(body.annualDurationMonths) || body.annualDurationMonths !== body.termlyDurationMonths * 3
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide valid billing durations and an audit reason." });
    }
    const updater = protectedDependencies.updatePlatformSubscriptionBillingSettings;
    if (!updater) return reply.code(503).send({ error: "Service Unavailable", message: "Subscription billing settings are not configured." });
    try {
      const data = await updater({
        actorAuthUserId: principal.authUserId, requestId: body.requestId,
        monthlyDurationMonths: Number(body.monthlyDurationMonths),
        termlyDurationMonths: Number(body.termlyDurationMonths),
        annualDurationMonths: Number(body.annualDurationMonths),
        reason: body.reason.trim(),
      });
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Subscription billing settings update failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 422).send({ error: denied ? "Forbidden" : "Unprocessable Entity", message: denied ? "Founder authorization required." : "The billing settings could not be updated." });
    }
  });

  app.get("/api/v1/platform/subscription-plans", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const reader = protectedDependencies.listPlatformSubscriptionPlans;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing administration is not configured." });
    try {
      return { data: await reader({ actorAuthUserId: principal.authUserId }) };
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription plan lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Platform billing is temporarily unavailable." });
    }
  });

  app.get("/api/v1/platform/subscriptions", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const reader = protectedDependencies.listPlatformSchoolSubscriptions;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform billing administration is not configured." });
    try {
      return { data: await reader({ actorAuthUserId: principal.authUserId }) };
    } catch (error) {
      request.log.error({ err: error }, "Platform subscription overview lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Platform billing is temporarily unavailable." });
    }
  });

  app.get("/api/v1/platform/control-centre/overview", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const reader = protectedDependencies.readPlatformControlCentreOverview;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform overview is not configured." });
    try {
      return { data: await reader({ actorAuthUserId: principal.authUserId }) };
    } catch (error) {
      request.log.error({ err: error }, "Platform Control Centre overview lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Platform overview is temporarily unavailable." });
    }
  });

  app.get("/api/v1/platform/users", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const query = request.query as { search?: unknown; limit?: unknown; offset?: unknown };
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    const offset = query.offset === undefined ? 0 : Number(query.offset);
    if ((query.search !== undefined && (typeof query.search !== "string" || query.search.length > 100))
      || !Number.isInteger(limit) || limit < 1 || limit > 100
      || !Number.isInteger(offset) || offset < 0 || offset > 10000) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a search of at most 100 characters, a limit from 1 to 100 and a valid offset." });
    }
    const reader = protectedDependencies.listPlatformUsers;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform user directory is not configured." });
    try {
      return { data: await reader({ actorAuthUserId: principal.authUserId, ...(typeof query.search === "string" && query.search.trim() ? { search: query.search.trim() } : {}), limit, offset }) };
    } catch (error) {
      request.log.error({ err: error }, "Platform user directory lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Platform user directory is temporarily unavailable." });
    }
  });

  app.get("/api/v1/platform/audit-events", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const query = request.query as { search?: unknown; schoolId?: unknown; limit?: unknown; offset?: unknown };
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    const offset = query.offset === undefined ? 0 : Number(query.offset);
    if ((query.search !== undefined && (typeof query.search !== "string" || query.search.length > 100))
      || (query.schoolId !== undefined && (typeof query.schoolId !== "string" || !platformUuid.test(query.schoolId)))
      || !Number.isInteger(limit) || limit < 1 || limit > 100
      || !Number.isInteger(offset) || offset < 0 || offset > 10000) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid optional school ID, search, limit and offset." });
    }
    const reader = protectedDependencies.listPlatformAuditEvents;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Platform audit explorer is not configured." });
    try {
      return { data: await reader({ actorAuthUserId: principal.authUserId, ...(typeof query.search === "string" && query.search.trim() ? { search: query.search.trim() } : {}), ...(typeof query.schoolId === "string" ? { schoolId: query.schoolId } : {}), limit, offset }) };
    } catch (error) {
      request.log.error({ err: error }, "Platform audit event lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Platform audit events are temporarily unavailable." });
    }
  });

  app.get("/api/v1/platform/support-tickets", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const query = request.query as { search?: unknown; status?: unknown; priority?: unknown; limit?: unknown; offset?: unknown };
    const statuses = ["new","investigating","waiting_on_school","escalated","resolved","closed"];
    const priorities = ["critical","high","normal","low"];
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    const offset = query.offset === undefined ? 0 : Number(query.offset);
    if ((query.search !== undefined && (typeof query.search !== "string" || query.search.length > 100))
      || (query.status !== undefined && (typeof query.status !== "string" || !statuses.includes(query.status)))
      || (query.priority !== undefined && (typeof query.priority !== "string" || !priorities.includes(query.priority)))
      || !Number.isInteger(limit) || limit < 1 || limit > 100
      || !Number.isInteger(offset) || offset < 0 || offset > 10000) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide valid ticket filters, a limit from 1 to 100 and a valid offset." });
    }
    const reader = protectedDependencies.listPlatformSupportTickets;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Founder support is not configured." });
    try {
      return { data: await reader({ actorAuthUserId: principal.authUserId,
        ...(typeof query.search === "string" && query.search.trim() ? { search: query.search.trim() } : {}),
        ...(typeof query.status === "string" ? { status: query.status } : {}),
        ...(typeof query.priority === "string" ? { priority: query.priority } : {}), limit, offset }) };
    } catch (error) {
      request.log.error({ err: error }, "Founder support ticket lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "Support tickets are temporarily unavailable." });
    }
  });

  app.post("/api/v1/platform/support-tickets", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const body = request.body;
    const categories = ["academic","student_records","finance","access","technical","administration","feature_request","other"];
    const priorities = ["critical","high","normal","low"];
    if (!isRecord(body) || typeof body.schoolId !== "string" || !platformUuid.test(body.schoolId)
      || typeof body.reporterName !== "string" || body.reporterName.trim().length < 2 || body.reporterName.length > 120
      || (body.reporterEmail !== undefined && (typeof body.reporterEmail !== "string" || body.reporterEmail.length > 254))
      || typeof body.category !== "string" || !categories.includes(body.category)
      || typeof body.priority !== "string" || !priorities.includes(body.priority)
      || typeof body.title !== "string" || body.title.trim().length < 5 || body.title.length > 180
      || typeof body.description !== "string" || body.description.trim().length < 10 || body.description.length > 5000) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a school, reporter, category, priority, title and issue description within the stated limits." });
    }
    const creator = protectedDependencies.createPlatformSupportTicket;
    if (!creator) return reply.code(503).send({ error: "Service Unavailable", message: "Founder support is not configured." });
    try {
      const data = await creator({ actorAuthUserId: principal.authUserId, schoolId: body.schoolId,
        reporterName: body.reporterName.trim(), ...(typeof body.reporterEmail === "string" && body.reporterEmail.trim() ? { reporterEmail: body.reporterEmail.trim() } : {}),
        category: body.category, priority: body.priority, title: body.title.trim(), description: body.description.trim() });
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Founder support ticket creation failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 422).send({ error: denied ? "Forbidden" : "Unprocessable Entity", message: denied ? "Founder authorization required." : "The support ticket could not be created. Check the school and try again." });
    }
  });

  app.patch("/api/v1/platform/support-tickets/:ticketId", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const params = request.params as { ticketId?: string };
    const body = request.body;
    const statuses = ["new","investigating","waiting_on_school","escalated","resolved","closed"];
    const priorities = ["critical","high","normal","low"];
    if (!params.ticketId || !platformUuid.test(params.ticketId) || !isRecord(body)
      || (body.status !== undefined && (typeof body.status !== "string" || !statuses.includes(body.status)))
      || (body.priority !== undefined && (typeof body.priority !== "string" || !priorities.includes(body.priority)))
      || (body.assignee !== undefined && (typeof body.assignee !== "string" || body.assignee.length > 120))
      || (body.resolution !== undefined && (typeof body.resolution !== "string" || body.resolution.length > 4000))
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.length > 500
      || (["resolved","closed"].includes(String(body.status)) && (typeof body.resolution !== "string" || body.resolution.trim().length < 5))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide valid ticket changes and an audit reason. A resolution is required when closing a ticket." });
    }
    const updater = protectedDependencies.updatePlatformSupportTicket;
    if (!updater) return reply.code(503).send({ error: "Service Unavailable", message: "Founder support is not configured." });
    try {
      const data = await updater({ actorAuthUserId: principal.authUserId, ticketId: params.ticketId,
        ...(typeof body.status === "string" ? { status: body.status } : {}),
        ...(typeof body.priority === "string" ? { priority: body.priority } : {}),
        ...(typeof body.assignee === "string" ? { assignee: body.assignee } : {}),
        ...(typeof body.resolution === "string" ? { resolution: body.resolution } : {}), reason: body.reason.trim() });
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Founder support ticket update failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 422).send({ error: denied ? "Forbidden" : "Unprocessable Entity", message: denied ? "Founder authorization required." : "The support ticket could not be updated." });
    }
  });

  app.post("/api/v1/platform/support-tickets/:ticketId/notes", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const params = request.params as { ticketId?: string };
    const body = request.body;
    if (!params.ticketId || !platformUuid.test(params.ticketId) || !isRecord(body)
      || typeof body.body !== "string" || body.body.trim().length < 1 || body.body.length > 4000) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid ticket and an internal note of at most 4,000 characters." });
    }
    const creator = protectedDependencies.addPlatformSupportNote;
    if (!creator) return reply.code(503).send({ error: "Service Unavailable", message: "Founder support is not configured." });
    try {
      return reply.code(201).send({ data: await creator({ actorAuthUserId: principal.authUserId, ticketId: params.ticketId, body: body.body.trim() }) });
    } catch (error) {
      request.log.error({ err: error }, "Founder support note creation failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 422).send({ error: denied ? "Forbidden" : "Unprocessable Entity", message: denied ? "Founder authorization required." : "The internal note could not be saved." });
    }
  });

  app.get("/api/v1/schools/:schoolId/subscription", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const context = request.tenantContext;
    if (!principal?.accessToken || !context) return reply.code(401).send({ error: "Unauthorized", message: "Authentication is required." });
    if (context.role !== "school_owner" && context.role !== "school_admin") {
      return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can view subscription details." });
    }
    const reader = protectedDependencies.readSchoolPlatformSubscription;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "School subscription details are not configured." });
    try {
      return { data: await reader({ schoolId: context.schoolId, accessToken: principal.accessToken }) };
    } catch (error) {
      request.log.error({ err: error }, "School platform subscription lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "You do not have access to this school's subscription." : "Subscription details are temporarily unavailable." });
    }
  });



  // School-owned merchant connection: OAuth state is one-time and access tokens are
  // encrypted server-side before they are persisted. The browser never receives tokens.
  app.get("/api/v1/schools/:schoolId/finance/paychangu/connection", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("online_fee_collection")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    const { schoolId } = request.params as { schoolId?: string };
    if (!schoolId || schoolId !== context.schoolId) return reply.code(403).send({ error: "Forbidden", message: "A matching school context is required." });
    if (context.role !== "school_owner" && context.role !== "school_admin") return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can manage payment connections." });
    const reader = protectedDependencies.readSchoolPayChanguConnection;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu connection storage is not configured." });
    try {
      const value = await reader(context.schoolId);
      const data = isRecord(value) && isRecord(value.data) ? value.data : value;
      if (!isRecord(data) || typeof data.status !== "string") return { data: { status: "not_connected" } };
      return { data: {
        status: data.status, merchantId: data.merchantId ?? null,
        merchantName: data.merchantName ?? null, merchantEmail: data.merchantEmail ?? null,
        mode: data.mode ?? null, connectedAt: data.connectedAt ?? null,
        lastVerifiedAt: data.lastVerifiedAt ?? null, disconnectedAt: data.disconnectedAt ?? null,
      } };
    } catch (error) {
      request.log.error({ err: error, schoolId }, "School PayChangu connection lookup failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Payment connection status is temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/paychangu/connect", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("online_fee_collection")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const context = request.tenantContext!;
    const { schoolId } = request.params as { schoolId?: string };
    if (!principal?.authUserId || !schoolId || schoolId !== context.schoolId) return reply.code(403).send({ error: "Forbidden", message: "A matching authenticated school context is required." });
    if (context.role !== "school_owner" && context.role !== "school_admin") return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can connect PayChangu." });
    const creator = protectedDependencies.beginSchoolPayChanguConnect;
    if (!creator || !config.paychanguConnectClientId || !config.paychanguSecretKey
      || !config.paychanguTokenEncryptionKey || !config.apiPublicUrl) {
      return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu Connect is not fully configured on the server." });
    }
    const mode = config.paychanguMode ?? "test";
    const state = `${mode}_${randomBytes(32).toString("hex")}`;
    const stateHash = createHash("sha256").update(state).digest("hex");
    try {
      await creator({ schoolId: context.schoolId, actorAuthUserId: principal.authUserId, stateHash, mode });
      const redirectUri = `${config.apiPublicUrl}/api/v1/payments/paychangu/connect/callback`;
      const url = await createPayChanguConnectLink({
        clientId: config.paychanguConnectClientId, platformSecretKey: config.paychanguSecretKey,
        redirectUri, mode,
        ...(config.paychanguConnectWebhookSecret ? {
          webhookUrl: `${config.apiPublicUrl}/api/v1/payments/paychangu/connect/webhook`,
          webhookSecret: config.paychanguConnectWebhookSecret,
        } : {}),
      });
      reply.header("Set-Cookie", `paychangu_connect_state=${encodeURIComponent(state)}; HttpOnly; Secure; SameSite=None; Path=/api/v1/payments/paychangu/connect/callback; Max-Age=600`);
      return { data: { authorizationUrl: url, expiresInSeconds: 600 } };
    } catch (error) {
      request.log.error({ err: error, schoolId }, "PayChangu Connect authorisation link creation failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu authorisation could not be started. Please try again." });
    }
  });

  app.delete("/api/v1/schools/:schoolId/finance/paychangu/connection", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("online_fee_collection")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    const { schoolId } = request.params as { schoolId?: string };
    if (!schoolId || schoolId !== context.schoolId) return reply.code(403).send({ error: "Forbidden", message: "A matching school context is required." });
    if (context.role !== "school_owner" && context.role !== "school_admin") return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can disconnect PayChangu." });
    const disconnect = protectedDependencies.disconnectSchoolPayChanguConnection;
    if (!disconnect) return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu connection storage is not configured." });
    try { await disconnect(context.schoolId); return { data: { status: "disconnected" } }; }
    catch (error) {
      request.log.error({ err: error, schoolId }, "School PayChangu disconnect failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The PayChangu connection could not be disconnected." });
    }
  });

  app.get("/api/v1/payments/paychangu/connect/callback", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const cookieHeader = request.headers.cookie ?? "";
    const stateCookie = cookieHeader.split(";").map(part => part.trim()).find(part => part.startsWith("paychangu_connect_state="));
    let state = "";
    if (stateCookie) {
      try { state = decodeURIComponent(stateCookie.slice("paychangu_connect_state=".length)); } catch { state = ""; }
    }
    const token = typeof query.access_token === "string" ? query.access_token : typeof query.token === "string" ? query.token : "";
    const stateHash = createHash("sha256").update(state).digest("hex");
    const mode = state.startsWith("live_") ? "live" : state.startsWith("test_") ? "test" : null;
    reply.header("Set-Cookie", "paychangu_connect_state=; HttpOnly; Secure; SameSite=None; Path=/api/v1/payments/paychangu/connect/callback; Max-Age=0");
    const returnUrl = new URL("/?page=Finance&workspace=school&paychangu=error", config.webOrigins[0]);
    if (!state || !mode || !token || !config.paychanguTokenEncryptionKey || !protectedDependencies.completeSchoolPayChanguConnect) {
      return reply.redirect(returnUrl.toString(), 303);
    }
    try {
      const merchant = await getPayChanguConnectedMerchant({ accessToken: token });
      if (!merchant.merchantId) throw new Error("PayChangu did not return a merchant account identifier.");
      const encrypted = encryptPayChanguAccessToken(token, config.paychanguTokenEncryptionKey);
      await protectedDependencies.completeSchoolPayChanguConnect({
        stateHash, ...merchant, mode, ciphertext: encrypted.ciphertext, iv: encrypted.iv, tag: encrypted.tag,
      });
      returnUrl.searchParams.set("paychangu", "connected");
      return reply.redirect(returnUrl.toString(), 303);
    } catch (error) {
      request.log.error({ err: error }, "PayChangu Connect callback failed");
      return reply.redirect(returnUrl.toString(), 303);
    }
  });

  const verifySchoolFeePayChanguPayment = async (txRef: string) => {
    const readIntent = protectedDependencies.readSchoolFeePayChanguCheckout;
    const readConnection = protectedDependencies.readSchoolPayChanguConnection;
    const confirm = protectedDependencies.confirmSchoolFeePayChanguPayment;
    if (!readIntent || !readConnection || !confirm || !config.paychanguTokenEncryptionKey) {
      throw new Error("Fee payment verification is not configured.");
    }
    const intentValue = await readIntent(txRef);
    if (!isRecord(intentValue) || typeof intentValue.schoolId !== "string") throw new Error("Fee payment reference was not found.");
    if (intentValue.status === "confirmed") return intentValue;
    if (intentValue.status !== "checkout_created" || typeof intentValue.amount !== "number"
      || typeof intentValue.currency !== "string" || (intentValue.mode !== "test" && intentValue.mode !== "live")) {
      throw new Error("Fee payment is still pending.");
    }
    const connectionValue = await readConnection(intentValue.schoolId);
    if (!isRecord(connectionValue) || !["connected","disconnected"].includes(String(connectionValue.status))
      || typeof connectionValue.accessTokenCiphertext !== "string" || typeof connectionValue.accessTokenIv !== "string"
      || typeof connectionValue.accessTokenTag !== "string" || connectionValue.mode !== intentValue.mode) {
      throw new Error("The school's PayChangu connection is unavailable for verification.");
    }
    const accessToken = decryptPayChanguAccessToken({
      ciphertext: connectionValue.accessTokenCiphertext, iv: connectionValue.accessTokenIv, tag: connectionValue.accessTokenTag,
    }, config.paychanguTokenEncryptionKey);
    const verified = await verifyPayChanguPayment({
      secretKey: accessToken, txRef, expectedAmount: intentValue.amount,
      expectedCurrency: "MWK", expectedMode: intentValue.mode,
    });
    if (verified.amount !== intentValue.amount) throw new Error("The verified amount does not match the fee checkout.");
    return confirm({
      txRef, providerReference: verified.providerReference, amount: verified.amount,
      currency: verified.currency, mode: verified.mode ?? intentValue.mode,
    });
  };

  app.post("/api/v1/schools/:schoolId/finance/paychangu/fee-checkout", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("online_fee_collection")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    const principal = request.authenticatedPrincipal;
    const { schoolId } = request.params as { schoolId?: string };
    const body = request.body;
    if (!principal?.authUserId || !schoolId || schoolId !== context.schoolId || !context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "A matching school context with finance write permission is required." });
    }
    if (!isRecord(body) || !financeUuid.test(String(body.studentId ?? ""))
      || !financeUuid.test(String(body.academicYearId ?? ""))
      || typeof body.amount !== "number" || !Number.isSafeInteger(body.amount) || body.amount <= 0
      || typeof body.requestId !== "string" || !financeUuid.test(body.requestId)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid student, academic year, whole MWK amount and request ID." });
    }
    const createIntent = protectedDependencies.createSchoolFeePayChanguCheckoutIntent;
    const attachCheckout = protectedDependencies.attachSchoolFeePayChanguCheckout;
    const readConnection = protectedDependencies.readSchoolPayChanguConnection;
    if (!createIntent || !attachCheckout || !readConnection || !config.apiPublicUrl || !config.paychanguTokenEncryptionKey) {
      return reply.code(503).send({ error: "Service Unavailable", message: "School PayChangu fee collection is not configured." });
    }
    let txRef = "";
    try {
      txRef = `fee_${randomUUID().replace(/-/g, "")}`;
      const intentValue = await createIntent({
        schoolId: context.schoolId, studentId: body.studentId as string,
        academicYearId: body.academicYearId as string, amount: body.amount,
        txRef, idempotencyKey: body.requestId, actorAuthUserId: principal.authUserId,
      });
      if (!isRecord(intentValue) || typeof intentValue.amount !== "number"
        || typeof intentValue.currency !== "string" || typeof intentValue.txRef !== "string") {
        throw new Error("Fee checkout intent response was incomplete.");
      }
      if (intentValue.status === "expired" || intentValue.status === "failed") return reply.code(409).send({ error: "Conflict", message: "This fee checkout has expired. Create a new payment link." });
      if (intentValue.status === "checkout_created" && typeof intentValue.checkoutUrl === "string") {
        return reply.code(200).send({ data: { txRef: intentValue.txRef, checkoutUrl: intentValue.checkoutUrl, amount: intentValue.amount, currency: intentValue.currency } });
      }
      const connectionValue = await readConnection(context.schoolId);
      const connection = isRecord(connectionValue) ? connectionValue : null;
      if (!connection || connection.status !== "connected" || typeof connection.accessTokenCiphertext !== "string"
        || typeof connection.accessTokenIv !== "string" || typeof connection.accessTokenTag !== "string"
        || (connection.mode !== "test" && connection.mode !== "live")) {
        return reply.code(409).send({ error: "Conflict", message: "Connect this school's PayChangu account before starting online fee collection." });
      }
      const accessToken = decryptPayChanguAccessToken({
        ciphertext: connection.accessTokenCiphertext, iv: connection.accessTokenIv, tag: connection.accessTokenTag,
      }, config.paychanguTokenEncryptionKey);
      const callbackUrl = new URL("/api/v1/payments/paychangu/fee/callback", config.apiPublicUrl);
      callbackUrl.searchParams.set("txRef", intentValue.txRef);
      const returnUrl = new URL("/api/v1/payments/paychangu/fee/return", config.apiPublicUrl);
      returnUrl.searchParams.set("txRef", intentValue.txRef);
      const checkout = await createPayChanguCheckout({
        secretKey: accessToken, amount: intentValue.amount, currency: "MWK",
        expectedMode: connection.mode, txRef: intentValue.txRef,
        callbackUrl: callbackUrl.toString(), returnUrl: returnUrl.toString(),
        title: "School fee payment", description: "Online school fee payment through EduManager",
      });
      await attachCheckout({ txRef: checkout.txRef, checkoutUrl: checkout.checkoutUrl });
      return reply.code(201).send({ data: { txRef: checkout.txRef, checkoutUrl: checkout.checkoutUrl, amount: intentValue.amount, currency: intentValue.currency } });
    } catch (error) {
      if (txRef && protectedDependencies.failSchoolFeePayChanguCheckout) {
        try { await protectedDependencies.failSchoolFeePayChanguCheckout({ txRef, reason: "checkout_creation_failed" }); } catch { /* Preserve the original error; session can be reconciled. */ }
      }
      request.log.error({ err: error, schoolId }, "School PayChangu fee checkout creation failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "The online fee checkout could not be created. Check the student's outstanding balance and school PayChangu connection." });
    }
  });

  app.get("/api/v1/payments/paychangu/fee/status/:txRef", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { txRef } = request.params as { txRef?: string };
    if (!txRef || !/^fee_[A-Za-z0-9_-]{12,100}$/.test(txRef)) return reply.code(400).send({ error: "Bad Request", message: "A valid fee payment reference is required." });
    const readIntent = protectedDependencies.readSchoolFeePayChanguCheckout;
    const readConnection = protectedDependencies.readSchoolPayChanguConnection;
    const confirm = protectedDependencies.confirmSchoolFeePayChanguPayment;
    if (!readIntent || !readConnection || !confirm || !config.paychanguTokenEncryptionKey) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Fee payment verification is not configured." });
    }
    try {
      const intentValue = await readIntent(txRef);
      if (!isRecord(intentValue) || typeof intentValue.schoolId !== "string") return reply.code(404).send({ error: "Not Found", message: "Fee payment reference was not found." });
      if (intentValue.status === "confirmed") return { data: { status: "confirmed", txRef, paymentId: intentValue.paymentId ?? null } };
      if (intentValue.status !== "checkout_created" || typeof intentValue.amount !== "number"
        || typeof intentValue.currency !== "string" || (intentValue.mode !== "test" && intentValue.mode !== "live")) {
        return reply.code(202).send({ data: { status: "pending", txRef } });
      }
      const connectionValue = await readConnection(intentValue.schoolId);
      if (!isRecord(connectionValue) || connectionValue.status !== "connected"
        || typeof connectionValue.accessTokenCiphertext !== "string" || typeof connectionValue.accessTokenIv !== "string"
        || typeof connectionValue.accessTokenTag !== "string" || connectionValue.mode !== intentValue.mode) {
        return reply.code(409).send({ error: "Conflict", message: "The school's PayChangu connection is no longer available for verification." });
      }
      const accessToken = decryptPayChanguAccessToken({
        ciphertext: connectionValue.accessTokenCiphertext, iv: connectionValue.accessTokenIv, tag: connectionValue.accessTokenTag,
      }, config.paychanguTokenEncryptionKey);
      const verified = await verifyPayChanguPayment({
        secretKey: accessToken, txRef, expectedAmount: intentValue.amount,
        expectedCurrency: "MWK", expectedMode: intentValue.mode,
      });
      if (verified.amount !== intentValue.amount) return reply.code(409).send({ error: "Conflict", message: "The verified amount does not exactly match the student fee checkout." });
      const confirmed = await confirm({
        txRef, providerReference: verified.providerReference, amount: verified.amount,
        currency: verified.currency, mode: verified.mode ?? intentValue.mode,
      });
      return { data: isRecord(confirmed) ? confirmed : { status: "confirmed", txRef } };
    } catch (error) {
      request.log.warn({ err: error, txRef }, "School fee PayChangu verification is still pending");
      return reply.code(202).send({ data: { status: "pending", txRef } });
    }
  });

  app.post("/api/v1/payments/paychangu/fee/callback", async (request, reply) => {
    const body = request.body;
    const query = request.query as Record<string, unknown>;
    const txRef = typeof query.txRef === "string" ? query.txRef
      : isRecord(body) && typeof body.tx_ref === "string" ? body.tx_ref
      : isRecord(body) && typeof body.txRef === "string" ? body.txRef : "";
    if (!/^fee_[A-Za-z0-9_-]{12,100}$/.test(txRef)) return reply.code(400).send({ error: "Bad Request", message: "A valid fee payment reference is required." });
    const readIntent = protectedDependencies.readSchoolFeePayChanguCheckout;
    const readConnection = protectedDependencies.readSchoolPayChanguConnection;
    const confirm = protectedDependencies.confirmSchoolFeePayChanguPayment;
    if (!readIntent || !readConnection || !confirm || !config.paychanguTokenEncryptionKey) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Fee payment verification is not configured." });
    }
    try {
      const intentValue = await readIntent(txRef);
      if (!isRecord(intentValue) || typeof intentValue.schoolId !== "string") return reply.code(404).send({ error: "Not Found", message: "Fee payment reference was not found." });
      if (intentValue.status === "confirmed") return { data: { status: "confirmed", txRef, paymentId: intentValue.paymentId ?? null } };
      if (intentValue.status !== "checkout_created" || typeof intentValue.amount !== "number"
        || typeof intentValue.currency !== "string" || (intentValue.mode !== "test" && intentValue.mode !== "live")) {
        return reply.code(202).send({ data: { status: "pending", txRef } });
      }
      const connectionValue = await readConnection(intentValue.schoolId);
      if (!isRecord(connectionValue) || !["connected","disconnected"].includes(String(connectionValue.status))
        || typeof connectionValue.accessTokenCiphertext !== "string" || typeof connectionValue.accessTokenIv !== "string"
        || typeof connectionValue.accessTokenTag !== "string" || connectionValue.mode !== intentValue.mode) {
        return reply.code(409).send({ error: "Conflict", message: "The school's PayChangu connection is unavailable for verification." });
      }
      const accessToken = decryptPayChanguAccessToken({
        ciphertext: connectionValue.accessTokenCiphertext, iv: connectionValue.accessTokenIv, tag: connectionValue.accessTokenTag,
      }, config.paychanguTokenEncryptionKey);
      const verified = await verifyPayChanguPayment({
        secretKey: accessToken, txRef, expectedAmount: intentValue.amount,
        expectedCurrency: "MWK", expectedMode: intentValue.mode,
      });
      if (verified.amount !== intentValue.amount) return reply.code(409).send({ error: "Conflict", message: "The verified amount does not exactly match the student fee checkout." });
      const confirmed = await confirm({
        txRef, providerReference: verified.providerReference, amount: verified.amount,
        currency: verified.currency, mode: verified.mode ?? intentValue.mode,
      });
      return { data: isRecord(confirmed) ? confirmed : { status: "confirmed", txRef } };
    } catch (error) {
      request.log.warn({ err: error, txRef }, "PayChangu fee callback could not verify payment");
      return reply.code(202).send({ data: { status: "pending", txRef } });
    }
  });

  app.get("/api/v1/payments/paychangu/fee/return", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const txRef = typeof query.txRef === "string" ? query.txRef
      : typeof query.tx_ref === "string" ? query.tx_ref : "";
    const status = typeof query.status === "string" ? query.status.toLowerCase() : "";
    if (!/^fee_[A-Za-z0-9_-]{12,100}$/.test(txRef)) {
      const fallback = new URL(query.portal === "parent" ? "/" : "/finance", config.webOrigins[0]);
      if (query.portal === "parent") fallback.searchParams.set("portal", "parent");
      return reply.redirect(fallback.toString(), 303);
    }
    const failed = ["failed","cancelled","canceled"].includes(status);
    let verified = false;
    if (failed && protectedDependencies.failSchoolFeePayChanguCheckout) {
      try { await protectedDependencies.failSchoolFeePayChanguCheckout({ txRef, reason: "payer_cancelled_or_payment_failed" }); }
      catch (error) { request.log.warn({ err: error, txRef }, "Failed to mark cancelled PayChangu fee checkout"); }
    } else {
      try {
        const result = await verifySchoolFeePayChanguPayment(txRef);
        verified = isRecord(result) && result.status === "confirmed";
      } catch (error) {
        request.log.warn({ err: error, txRef }, "Fee payment is not yet verifiable on payer return");
      }
    }
    const destination = new URL(query.portal === "parent" ? "/" : "/finance", config.webOrigins[0]);
    if (query.portal === "parent") destination.searchParams.set("portal", "parent");
    destination.searchParams.set("feePayment", txRef);
    if (failed) destination.searchParams.set("status", "failed");
    else if (verified) destination.searchParams.set("status", "success");
    else destination.searchParams.set("status", "pending");
    return reply.redirect(destination.toString(), 303);
  });

  app.get("/api/v1/payments/paychangu/fee/callback", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const txRef = typeof query.txRef === "string" ? query.txRef : "";
    if (!config.apiPublicUrl) return reply.code(503).send({ error: "Service Unavailable", message: "Payment return handling is not configured." });
    const returnUrl = new URL("/api/v1/payments/paychangu/fee/return", config.apiPublicUrl);
    if (/^fee_[A-Za-z0-9_-]{12,100}$/.test(txRef)) returnUrl.searchParams.set("txRef", txRef);
    if (query.portal === "parent") returnUrl.searchParams.set("portal", "parent");
    return reply.redirect(returnUrl.toString(), 303);
  });

  app.get("/api/v1/schools/:schoolId/subscription/paychangu/options", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext;
    const { schoolId } = request.params as { schoolId?: string };
    if (!context || !schoolId || schoolId !== context.schoolId) {
      return reply.code(403).send({ error: "Forbidden", message: "A matching authenticated school context is required." });
    }
    if (context.role !== "school_owner" && context.role !== "school_admin") {
      return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can view subscription plans." });
    }
    const reader = protectedDependencies.readSchoolPayChanguCheckoutOptions;
    if (!reader) return reply.code(503).send({ error: "Service Unavailable", message: "Subscription plan options are not configured." });
    try { return { data: await reader() }; }
    catch (error) {
      request.log.error({ err: error }, "School subscription plan options lookup failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Subscription plan options are temporarily unavailable." });
    }
  });

  app.get("/api/v1/schools/:schoolId/sms-credits", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    const { schoolId } = request.params as { schoolId?: string };
    if (!schoolId || schoolId !== context.schoolId || !context.permissions?.includes("notices:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view SMS credits." });
    }
    const reader = protectedDependencies.readSchoolSmsWallet;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "SMS credit billing is not configured." });
    try { return { data: await reader({ schoolId, accessToken }) }; }
    catch (error) {
      request.log.error({ err: error, schoolId }, "School SMS wallet read failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "SMS credit information is temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/sms-credits/checkout", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const context = request.tenantContext;
    const { schoolId } = request.params as { schoolId?: string };
    const body = request.body;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!principal?.authUserId || !context || !schoolId || schoolId !== context.schoolId) {
      return reply.code(403).send({ error: "Forbidden", message: "A matching authenticated school context is required." });
    }
    if (context.role !== "school_owner" && context.role !== "school_admin") {
      return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can purchase SMS credits." });
    }
    if (!isRecord(body) || typeof body.credits !== "number" || !Number.isSafeInteger(body.credits) || body.credits < 100 || body.credits > 1000000
      || typeof body.requestId !== "string" || !uuid.test(body.requestId)) {
      return reply.code(400).send({ error: "Bad Request", message: "Enter at least 100 SMS credits and provide a valid request ID." });
    }
    if (!config.paychanguSecretKey || !config.paychanguWebhookSecret || !config.apiPublicUrl
      || !protectedDependencies.createSchoolSmsCheckoutIntent || !protectedDependencies.attachSchoolSmsCheckout) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Central PayChangu SMS checkout is not configured." });
    }
    try {
      const txRef = `sms_${randomUUID().replace(/-/g, "")}`;
      const intentValue = await protectedDependencies.createSchoolSmsCheckoutIntent({
        schoolId: context.schoolId, credits: body.credits, txRef, idempotencyKey: body.requestId,
      });
      if (!isRecord(intentValue) || typeof intentValue.txRef !== "string"
        || typeof intentValue.amount !== "string" && typeof intentValue.amount !== "number"
        || !Number.isSafeInteger(Number(intentValue.amount)) || Number(intentValue.amount) < 1
        || intentValue.currency !== "MWK" || typeof intentValue.status !== "string") {
        throw new Error("The SMS checkout intent returned an invalid billing snapshot.");
      }
      if (intentValue.status === "confirmed") return reply.code(200).send({ data: { status: "confirmed", txRef: intentValue.txRef } });
      let checkoutUrl = typeof intentValue.checkoutUrl === "string" ? intentValue.checkoutUrl : null;
      if (!checkoutUrl) {
        const session = await createPayChanguCheckout({
          secretKey: config.paychanguSecretKey, amount: Number(intentValue.amount),
          currency: "MWK", expectedMode: config.paychanguMode ?? "test", txRef: intentValue.txRef,
          callbackUrl: `${config.apiPublicUrl}/api/v1/payments/paychangu/callback?schoolId=${encodeURIComponent(context.schoolId)}`,
          returnUrl: `${config.webOrigins[0]}/?page=Notices&schoolId=${encodeURIComponent(context.schoolId)}&sms_payment=return&tx_ref=${encodeURIComponent(intentValue.txRef)}`,
          title: "EduManager SMS credits", description: "Prepaid school SMS credits",
        });
        checkoutUrl = session.checkoutUrl;
        await protectedDependencies.attachSchoolSmsCheckout({ txRef: intentValue.txRef, checkoutUrl });
      }
      return reply.code(201).send({ data: { status: "checkout_created", txRef: intentValue.txRef, amount: Number(intentValue.amount), currency: "MWK", checkoutUrl } });
    } catch (error) {
      request.log.error({ err: error, schoolId: context.schoolId }, "SMS credit checkout creation failed");
      return reply.code(422).send({ error: "Unprocessable Entity", message: "The SMS credit checkout could not be created. Check the SMS credit quantity and try again." });
    }
  });

  app.post("/api/v1/schools/:schoolId/subscription/paychangu/checkout", {
    preHandler: [requireAuthentication, requireTenantContext],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const context = request.tenantContext;
    const { schoolId } = request.params as { schoolId?: string };
    const body = request.body;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!principal?.authUserId || !context || !schoolId || schoolId !== context.schoolId) {
      return reply.code(403).send({ error: "Forbidden", message: "A matching authenticated school context is required." });
    }
    if (context.role !== "school_owner" && context.role !== "school_admin") {
      return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can manage subscriptions." });
    }
    if (!isRecord(body) || typeof body.planVersionId !== "string" || !uuid.test(body.planVersionId)
      || typeof body.requestId !== "string" || !uuid.test(body.requestId)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid plan version and request ID." });
    }
    if (!config.paychanguSecretKey || !config.paychanguWebhookSecret || !config.apiPublicUrl
      || !protectedDependencies.createPayChanguCheckoutIntent || !protectedDependencies.attachPayChanguCheckout) {
      return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu checkout is not configured yet." });
    }
    try {
      const txRef = `edu_${randomUUID().replace(/-/g, "")}`;
      const intentValue = await protectedDependencies.createPayChanguCheckoutIntent({
        schoolId: context.schoolId, planVersionId: body.planVersionId,
        txRef, idempotencyKey: body.requestId,
      });
      if (!isRecord(intentValue) || typeof intentValue.txRef !== "string"
        || typeof intentValue.amount !== "string" && typeof intentValue.amount !== "number"
        || !Number.isSafeInteger(Number(intentValue.amount)) || Number(intentValue.amount) < 1
        || intentValue.currency !== "MWK" || typeof intentValue.status !== "string") {
        throw new Error("The subscription checkout intent returned an invalid billing snapshot.");
      }
      if (intentValue.status === "confirmed") {
        return reply.code(200).send({ data: { status: "confirmed", txRef: intentValue.txRef } });
      }
      let checkoutUrl = typeof intentValue.checkoutUrl === "string" ? intentValue.checkoutUrl : null;
      if (!checkoutUrl) {
        const session = await createPayChanguCheckout({
          secretKey: config.paychanguSecretKey,
          amount: Number(intentValue.amount), currency: "MWK", expectedMode: config.paychanguMode ?? "test", txRef: intentValue.txRef,
          callbackUrl: `${config.apiPublicUrl}/api/v1/payments/paychangu/callback?schoolId=${encodeURIComponent(context.schoolId)}`,
          returnUrl: `${config.webOrigins[0]}/?page=Subscription&schoolId=${encodeURIComponent(context.schoolId)}&payment=return&tx_ref=${encodeURIComponent(intentValue.txRef)}`,
          title: typeof intentValue.planName === "string" ? `EduManager ${intentValue.planName}` : "EduManager subscription",
          description: typeof intentValue.billingInterval === "string" ? `Platform subscription · ${intentValue.billingInterval}` : "EduManager platform subscription",
        });
        checkoutUrl = session.checkoutUrl;
        await protectedDependencies.attachPayChanguCheckout({ txRef: intentValue.txRef, checkoutUrl });
      }
      return reply.code(201).send({ data: {
        status: "checkout_created", txRef: intentValue.txRef,
        amount: Number(intentValue.amount), currency: "MWK", checkoutUrl,
      } });
    } catch (error) {
      request.log.error({ err: error, schoolId: context.schoolId }, "PayChangu checkout creation failed");
      return reply.code(422).send({ error: "Unprocessable Entity", message: "The subscription checkout could not be created. Check the selected plan and try again." });
    }
  });

  app.get("/api/v1/payments/paychangu/status/:txRef", {
    // This route has a transaction reference, not a schoolId path parameter.
    // Resolve the transaction first, then authorize against its persisted school.
    preHandler: [requireAuthentication],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    const { txRef } = request.params as { txRef?: string };
    if (!principal?.authUserId || !principal.userId || !txRef || !/^[A-Za-z0-9_-]{12,100}$/.test(txRef)) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid transaction reference is required." });
    }
    if (!config.paychanguSecretKey || !protectedDependencies.readPayChanguCheckoutIntent || !protectedDependencies.confirmPayChanguPayment) {
      return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu payment verification is not configured." });
    }
    try {
      const intent = await protectedDependencies.readPayChanguCheckoutIntent({ txRef });
      if (!isRecord(intent) || typeof intent.schoolId !== "string" || !intent.schoolId) {
        return reply.code(404).send({ error: "Not Found", message: "The payment reference was not found." });
      }

      const resolver = protectedDependencies.resolveTenantContext;
      if (!resolver) {
        return reply.code(503).send({ error: "Service Unavailable", message: "School access is not configured." });
      }
      const resolverResult = await resolver({
        authenticatedUserId: principal.userId,
        requestedSchoolId: intent.schoolId,
        ...(principal.accessToken ? { accessToken: principal.accessToken } : {}),
      });
      const context = parseTenantRequestContext(resolverResult, principal.userId, intent.schoolId);
      if (!context || context.schoolId !== intent.schoolId) {
        return reply.code(404).send({ error: "Not Found", message: "The payment reference was not found." });
      }
      if (context.role !== "school_owner" && context.role !== "school_admin") {
        return reply.code(403).send({ error: "Forbidden", message: "Only school owners and administrators can check subscription payments." });
      }

      if (intent.status === "confirmed") return { data: { status: "confirmed", txRef } };
      const verified = await verifyPayChanguPayment({
        secretKey: config.paychanguSecretKey, txRef,
        expectedAmount: Number(intent.amount), expectedCurrency: "MWK", expectedMode: config.paychanguMode ?? "test",
      });
      const data = await protectedDependencies.confirmPayChanguPayment({
        txRef, providerReference: verified.providerReference,
        amount: verified.amount, currency: verified.currency, mode: verified.mode ?? config.paychanguMode ?? "test",
      });
      return { data };
    } catch (error) {
      request.log.error({ err: error, txRef }, "PayChangu return verification failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Payment is not yet confirmed. Please check again shortly." });
    }
  });


  const payChanguReturnUrl = (txRef?: string, schoolId?: string) => {
    const base = config.webOrigins[0]!;
    const schoolQuery = schoolId && /^[0-9a-f-]{36}$/i.test(schoolId) ? `&schoolId=${encodeURIComponent(schoolId)}` : "";
    return txRef && /^[A-Za-z0-9_-]{12,100}$/.test(txRef)
      ? `${base}/?page=Subscription&payment=return&tx_ref=${encodeURIComponent(txRef)}${schoolQuery}`
      : `${base}/?page=Subscription&payment=return${schoolQuery}`;
  };

  app.get("/api/v1/payments/paychangu/callback", async (request, reply) => {
    const query = request.query as { tx_ref?: unknown; schoolId?: unknown };
    const txRef = typeof query.tx_ref === "string" ? query.tx_ref : undefined;
    const schoolId = typeof query.schoolId === "string" ? query.schoolId : undefined;
    return reply.redirect(payChanguReturnUrl(txRef, schoolId), 303);
  });

  app.post("/api/v1/payments/paychangu/callback", async (request, reply) => {
    const body = isRecord(request.body) ? request.body : {};
    const data = isRecord(body.data) ? body.data : null;
    const nested = data && isRecord(data.data) ? data.data : null;
    const txRef = typeof body.tx_ref === "string" ? body.tx_ref
      : data && typeof data.tx_ref === "string" ? data.tx_ref
      : nested && typeof nested.tx_ref === "string" ? nested.tx_ref : undefined;
    const query = request.query as { schoolId?: unknown };
    const schoolId = typeof query.schoolId === "string" ? query.schoolId : undefined;
    // This endpoint only returns the customer to the app. The webhook and status
    // endpoints independently verify the provider transaction before activation.
    return reply.redirect(payChanguReturnUrl(txRef, schoolId), 303);
  });

  app.post("/api/v1/payments/paychangu/connect/webhook", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const secret = config.paychanguConnectWebhookSecret;
    const rawBody = request.rawBody;
    const signatureHeader = request.headers.signature;
    const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
    if (!secret || !rawBody) return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu Connect webhook verification is not configured." });
    if (!verifyPayChanguWebhookSignature(rawBody, signature, secret)) return reply.code(401).send({ error: "Unauthorized", message: "Invalid PayChangu Connect webhook signature." });
    let payload: unknown;
    try { payload = JSON.parse(rawBody.toString("utf8")); }
    catch { return reply.code(400).send({ error: "Bad Request", message: "Invalid webhook payload." }); }
    if (!isRecord(payload)) return reply.code(400).send({ error: "Bad Request", message: "Invalid webhook payload." });
    const eventData = isRecord(payload.data) ? payload.data : null;
    const nestedData = eventData && isRecord(eventData.data) ? eventData.data : null;
    const txRef = typeof payload.tx_ref === "string" ? payload.tx_ref
      : eventData && typeof eventData.tx_ref === "string" ? eventData.tx_ref
      : nestedData && typeof nestedData.tx_ref === "string" ? nestedData.tx_ref : null;
    const eventStatus = typeof payload.status === "string" ? payload.status
      : eventData && typeof eventData.status === "string" ? eventData.status : null;
    if (!txRef || !/^fee_[A-Za-z0-9_-]{12,100}$/.test(txRef)) return reply.code(200).send({ received: true, ignored: true });
    if (eventStatus && eventStatus.toLowerCase() !== "success") return reply.code(200).send({ received: true });
    try {
      const result = await verifySchoolFeePayChanguPayment(txRef);
      return reply.code(200).send({ received: true, status: isRecord(result) ? result.status : "confirmed" });
    } catch (error) {
      request.log.warn({ err: error, txRef }, "PayChangu Connect fee webhook could not verify payment");
      return reply.code(503).send({ error: "Service Unavailable", message: "Fee payment verification is temporarily unavailable." });
    }
  });

  app.post("/api/v1/payments/paychangu/webhook", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const secret = config.paychanguWebhookSecret;
    const rawBody = request.rawBody;
    const signatureHeader = request.headers.signature;
    const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
    if (!secret || !rawBody) {
      return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu webhook verification is not configured." });
    }
    if (!verifyPayChanguWebhookSignature(rawBody, signature, secret)) {
      return reply.code(401).send({ error: "Unauthorized", message: "Invalid PayChangu webhook signature." });
    }
    let payload: unknown;
    try { payload = JSON.parse(rawBody.toString("utf8")); } catch {
      return reply.code(400).send({ error: "Bad Request", message: "Invalid webhook payload." });
    }
    if (!isRecord(payload)) return reply.code(400).send({ error: "Bad Request", message: "Invalid webhook payload." });
    const eventData = isRecord(payload.data) ? payload.data : null;
    const nestedData = eventData && isRecord(eventData.data) ? eventData.data : null;
    const txRef = typeof payload.tx_ref === "string" ? payload.tx_ref
      : eventData && typeof eventData.tx_ref === "string" ? eventData.tx_ref
      : nestedData && typeof nestedData.tx_ref === "string" ? nestedData.tx_ref : null;
    if (!txRef || !/^[A-Za-z0-9_-]{12,100}$/.test(txRef)) {
      return reply.code(400).send({ error: "Bad Request", message: "Webhook transaction reference is missing." });
    }
    const eventStatus = typeof payload.status === "string" ? payload.status
      : eventData && typeof eventData.status === "string" ? eventData.status : null;
    if (eventStatus && eventStatus.toLowerCase() !== "success") return reply.code(200).send({ received: true });
    if (!config.paychanguSecretKey || !protectedDependencies.readPayChanguCheckoutIntent || !protectedDependencies.confirmPayChanguPayment) {
      return reply.code(503).send({ error: "Service Unavailable", message: "PayChangu payment verification is not configured." });
    }
    try {
      const intent = await protectedDependencies.readPayChanguCheckoutIntent({ txRef });
      if (!isRecord(intent)) return reply.code(404).send({ error: "Not Found", message: "Checkout reference was not found." });
      if (intent.status === "confirmed") return reply.code(200).send({ received: true, status: "confirmed" });
      const verified = await verifyPayChanguPayment({
        secretKey: config.paychanguSecretKey, txRef,
        expectedAmount: Number(intent.amount), expectedCurrency: "MWK", expectedMode: config.paychanguMode ?? "test",
      });
      await protectedDependencies.confirmPayChanguPayment({
        txRef, providerReference: verified.providerReference,
        amount: verified.amount, currency: verified.currency, mode: verified.mode ?? config.paychanguMode ?? "test",
      });
      return reply.code(200).send({ received: true });
    } catch (error) {
      request.log.error({ err: error, txRef }, "PayChangu webhook processing failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Payment confirmation will be retried." });
    }
  });

  app.post("/api/v1/platform/schools", { preHandler: requireAuthentication }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const principal = request.authenticatedPrincipal;
    if (!principal?.authUserId) return reply.code(403).send({ error: "Forbidden", message: "Founder authorization required." });
    const body = request.body;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const types = ["government", "private", "faith_based", "community", "international", "other"];
    if (!isRecord(body) || typeof body.requestId !== "string" || !uuid.test(body.requestId)
      || typeof body.schoolName !== "string" || body.schoolName.trim().length < 2 || body.schoolName.trim().length > 160
      || typeof body.schoolType !== "string" || !types.includes(body.schoolType)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid school name and school type." });
    }
    const provisioner = protectedDependencies.provisionSchoolAsFounder;
    if (!provisioner) return reply.code(503).send({ error: "Service Unavailable", message: "Founder provisioning is not configured." });
    try {
      const result = await provisioner({
        actorAuthUserId: principal.authUserId,
        requestId: body.requestId,
        schoolName: body.schoolName.trim(),
        schoolType: body.schoolType as "government" | "private" | "faith_based" | "community" | "international" | "other",
      });
      if (!isRecord(result) || typeof result.school_id !== "string") throw new Error("Invalid response");
      return reply.code(201).send({ data: result });
    } catch (error) {
      request.log.error({ err: error }, "Founder school provisioning failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? Number(error.statusCode) : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "Founder authorization required." : "School creation failed. Retry with the same request ID." });
    }
  });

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

  app.post("/api/v1/webhooks/tumasend", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const secret = config.tumasendWebhookSecret;
    const recorder = protectedDependencies.recordTumaSendDeliveryEvent;
    if (!secret || !recorder) {
      return reply.code(503).send({ error: "Service Unavailable", message: "TumaSend webhook processing is not configured." });
    }
    const signature = request.headers["x-tumasend-signature"];
    const rawBody = request.rawBody;
    if (typeof signature !== "string" || !rawBody) {
      return reply.code(401).send({ error: "Unauthorized", message: "Webhook signature is missing or invalid." });
    }
    const providedSignature = signature.replace(/^sha256=/i, "").trim();
    if (!/^[a-f0-9]{64}$/i.test(providedSignature)) {
      return reply.code(401).send({ error: "Unauthorized", message: "Webhook signature is missing or invalid." });
    }
    const expected = createHmac("sha256", secret).update(rawBody).digest();
    const received = Buffer.from(providedSignature, "hex");
    if (!timingSafeEqual(expected, received)) {
      return reply.code(401).send({ error: "Unauthorized", message: "Webhook signature is missing or invalid." });
    }
    if (!isRecord(request.body)) {
      request.log.warn({ reason: "invalid_event_envelope" }, "Ignoring malformed TumaSend webhook event");
      return reply.code(400).send({ error: "Bad Request", message: "Webhook event payload is invalid." });
    }
    const body = request.body;

    // TumaSend's published schema uses event_type + payload. The callbacks
    // observed from the account also use event and sometimes put batch fields
    // at the top level. Normalize both shapes without guessing recipient-level
    // outcomes from batch aggregate counts.
    const eventValue = typeof body.event_type === "string"
      ? body.event_type
      : typeof body.event === "string" ? body.event : "";
    const eventType = eventValue.trim().toLowerCase();
    const nestedPayload = isRecord(body.payload)
      ? body.payload
      : isRecord(body.data) ? body.data : body;
    const batchId = typeof nestedPayload.batch_id === "string" ? nestedPayload.batch_id.trim() : "";
    const recipient = typeof nestedPayload.recipient === "string" ? nestedPayload.recipient.trim() : "";
    const channel = typeof nestedPayload.channel === "string" ? nestedPayload.channel.trim().toLowerCase() : "";
    const statusValue = typeof nestedPayload.status === "string"
      ? nestedPayload.status
      : typeof body.status === "string" ? body.status : "";
    const statusText = statusValue.trim().toLowerCase();
    const deliveryStatus = eventType === "message.delivered" || statusText === "delivered"
      ? "delivered"
      : eventType === "message.failed" || statusText === "failed"
        ? "failed"
        : null;

    if (!deliveryStatus) {
      request.log.info({
        eventType: eventType || "missing",
        channel: channel || "missing",
        status: statusText || "missing",
        hasBatchId: Boolean(batchId),
        hasRecipient: Boolean(recipient),
        aggregateKeys: ["total_delivered", "total_failed", "total_recipients", "total_sent"]
          .filter((key) => typeof body[key] === "number"),
      }, "Acknowledged non-recipient TumaSend webhook event");
      return reply.code(200).send({ received: true, ignored: true });
    }

    const invalidFields = [
      ...(!batchId || batchId.length > 200 ? ["batch_id"] : []),
      ...(!recipient || recipient.length > 32 ? ["recipient"] : []),
      ...(channel !== "sms" ? ["channel"] : []),
    ];
    if (invalidFields.length > 0) {
      request.log.warn({ reason: "invalid_sms_delivery_fields", eventType, invalidFields }, "Rejected TumaSend SMS delivery event");
      return reply.code(400).send({ error: "Bad Request", message: "SMS delivery event details are invalid." });
    }
    try {
      const updated = await recorder({ batchId, recipient, status: deliveryStatus });
      return reply.code(200).send({ received: true, updated });
    } catch (error) {
      request.log.error({ err: error }, "TumaSend delivery webhook processing failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Delivery status could not be recorded." });
    }
  });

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
    const reader = protectedDependencies.readParentPortalSession;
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
    const origin = request.headers.origin;
    if (typeof origin === "string" && !config.webOrigins.includes(origin)) {
      return reply.code(403).send({ error: "Forbidden", message: "Parent Portal requests must come from the EduManager website." });
    }
    const token = readParentSessionToken(request);
    const revoker = protectedDependencies.revokeParentPortalSession;
    if (token && revoker) {
      try { await revoker(hashParentSessionToken(token)); }
      catch (error) { request.log.error({ err: error }, "Parent session revocation failed"); }
    }
    reply.header("Set-Cookie", "edumanager_parent_session=; HttpOnly; Secure; SameSite=None; Path=/api/v1/parent; Max-Age=0");
    return reply.code(200).send({ data: { signedOut: true } });
  });

  app.post("/api/v1/parent/fee-checkout", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const origin = request.headers.origin;
    if (typeof origin !== "string" || !config.webOrigins.includes(origin)) {
      return reply.code(403).send({ error: "Forbidden", message: "Parent Portal requests must come from the EduManager website." });
    }
    reply.header("Pragma", "no-cache");
    const token = readParentSessionToken(request);
    const body: unknown = request.body;
    if (!token) return reply.code(401).send({ error: "Unauthorized", message: "Sign in to the Parent Portal before making a payment." });
    if (!isRecord(body) || typeof body.amount !== "number" || !Number.isSafeInteger(body.amount)
      || body.amount <= 0 || typeof body.requestId !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)) {
      return reply.code(400).send({ error: "Bad Request", message: "Enter a valid whole MWK payment amount." });
    }
    const createIntent = protectedDependencies.createParentSchoolFeePayChanguCheckoutIntent;
    const attachCheckout = protectedDependencies.attachSchoolFeePayChanguCheckout;
    const readConnection = protectedDependencies.readSchoolPayChanguConnection;
    if (!createIntent || !attachCheckout || !readConnection || !config.apiPublicUrl || !config.paychanguTokenEncryptionKey) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent fee payments are not configured yet." });
    }
    let txRef = "";
    try {
      txRef = `fee_${randomUUID().replace(/-/g, "")}`;
      const intentValue = await createIntent({
        sessionHash: hashParentSessionToken(token), amount: body.amount,
        txRef, idempotencyKey: body.requestId,
      });
      if (!isRecord(intentValue) || typeof intentValue.amount !== "number"
        || typeof intentValue.currency !== "string" || typeof intentValue.txRef !== "string"
        || typeof intentValue.schoolId !== "string" || (intentValue.mode !== "test" && intentValue.mode !== "live")) {
        throw new Error("Parent fee checkout intent response was incomplete.");
      }
      if (intentValue.status === "expired" || intentValue.status === "failed") {
        return reply.code(409).send({ error: "Conflict", message: "This payment request has expired. Please try again." });
      }
      if (intentValue.status === "checkout_created" && typeof intentValue.checkoutUrl === "string") {
        return reply.code(200).send({ data: { txRef: intentValue.txRef, checkoutUrl: intentValue.checkoutUrl, amount: intentValue.amount, currency: intentValue.currency } });
      }
      const connectionValue = await readConnection(intentValue.schoolId);
      const connection = isRecord(connectionValue) ? connectionValue : null;
      if (!connection || connection.status !== "connected" || typeof connection.accessTokenCiphertext !== "string"
        || typeof connection.accessTokenIv !== "string" || typeof connection.accessTokenTag !== "string"
        || connection.mode !== intentValue.mode) {
        return reply.code(409).send({ error: "Conflict", message: "The school's PayChangu account is not available for payments." });
      }
      const accessToken = decryptPayChanguAccessToken({
        ciphertext: connection.accessTokenCiphertext, iv: connection.accessTokenIv, tag: connection.accessTokenTag,
      }, config.paychanguTokenEncryptionKey);
      const callbackUrl = new URL("/api/v1/payments/paychangu/fee/callback", config.apiPublicUrl);
      callbackUrl.searchParams.set("txRef", intentValue.txRef);
      callbackUrl.searchParams.set("portal", "parent");
      const returnUrl = new URL("/api/v1/payments/paychangu/fee/return", config.apiPublicUrl);
      returnUrl.searchParams.set("txRef", intentValue.txRef);
      returnUrl.searchParams.set("portal", "parent");
      const checkout = await createPayChanguCheckout({
        secretKey: accessToken, amount: intentValue.amount, currency: "MWK",
        expectedMode: intentValue.mode, txRef: intentValue.txRef,
        callbackUrl: callbackUrl.toString(), returnUrl: returnUrl.toString(),
        title: "School fee payment", description: "Parent Portal school fee payment through EduManager",
      });
      await attachCheckout({ txRef: checkout.txRef, checkoutUrl: checkout.checkoutUrl });
      return reply.code(201).send({ data: { txRef: checkout.txRef, checkoutUrl: checkout.checkoutUrl, amount: intentValue.amount, currency: intentValue.currency } });
    } catch (error) {
      if (txRef && protectedDependencies.failSchoolFeePayChanguCheckout) {
        try { await protectedDependencies.failSchoolFeePayChanguCheckout({ txRef, reason: "parent_checkout_creation_failed" }); } catch { /* Keep the original failure. */ }
      }
      request.log.error({ err: error }, "Parent Portal PayChangu fee checkout creation failed");
      return reply.code(409).send({ error: "Conflict", message: "The payment could not be started. Check the outstanding balance and try again." });
    }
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
    const setter = protectedDependencies.setParentPin;
    if (!setter) return reply.code(503).send({ error: "Service Unavailable", message: "Parent PIN setup is not configured." });
    try {
      const success = await setter({
        studentIdNumber,
        activationHash: createHash("sha256").update(activationCode, "utf8").digest("hex"),
        pinHash: hashParentPin(pin, config.supabaseSecretKey),
        attemptKey: createParentAttemptKey(studentIdNumber, request.ip),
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
    const verifier = protectedDependencies.verifyParentAccess;
    if (!verifier) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent access is not configured." });
    }
    const sessionToken = generateParentSessionToken();
    const sessionHash = hashParentSessionToken(sessionToken);
    const attemptKey = createParentAttemptKey(studentIdNumber, request.ip);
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
    const sessionReader = protectedDependencies.readParentPortalSession;
    if (!sessionReader) {
      try { await protectedDependencies.revokeParentPortalSession?.(sessionHash); } catch { /* Best-effort cleanup of an unissued session. */ }
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent portal records are temporarily unavailable." });
    }
    let portalData: unknown | null;
    try {
      portalData = await sessionReader(sessionHash);
    } catch (error) {
      request.log.error({ err: error }, "Parent portal dashboard lookup after verification failed");
      try { await protectedDependencies.revokeParentPortalSession?.(sessionHash); } catch { /* Best-effort cleanup of an unissued session. */ }
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent portal records are temporarily unavailable." });
    }
    if (!isRecord(portalData) || !isRecord(portalData.student) || !isRecord(portalData.fees) || !Array.isArray(portalData.results)) {
      try { await protectedDependencies.revokeParentPortalSession?.(sessionHash); } catch { /* Best-effort cleanup of an unissued session. */ }
      return reply.code(503).send({ error: "Service Unavailable", message: "Parent portal records are temporarily unavailable." });
    }
    reply.header("Set-Cookie", `edumanager_parent_session=${sessionToken}; HttpOnly; Secure; SameSite=None; Path=/api/v1/parent; Max-Age=28800`);
    return { data: portalData };
  });



  app.post("/api/v1/schools/:schoolId/students/:studentId/guardians/:guardianId/parent-access-code", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable],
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
    const issuer = protectedDependencies.issueParentAccessCode;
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
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable],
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
    const revoker = protectedDependencies.revokeParentAccessCode;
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

  app.get("/api/v1/me/schools", { preHandler: requireAuthentication }, async (request, reply) => {
    const principal = request.authenticatedPrincipal!;
    const reader = protectedDependencies.listUserSchools;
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

  app.post("/api/v1/schools/:schoolId/notices/:noticeId/dispatch-sms", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    const principal = request.authenticatedPrincipal;
    const { noticeId } = request.params as { noticeId?: unknown };
    if (!context.permissions?.includes("notices:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to send school notices." });
    }
    if (typeof noticeId !== "string" || !platformUuid.test(noticeId)) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid notice identifier is required." });
    }
    const dispatcher = protectedDependencies.dispatchSchoolNoticeSms;
    if (!dispatcher || !principal?.accessToken) {
      return reply.code(503).send({ error: "Service Unavailable", message: "TumaSend SMS delivery is not configured yet." });
    }
    try {
      const result = await dispatcher({
        schoolId: context.schoolId, noticeId, accessToken: principal.accessToken,
      });
      return reply.code(200).send({ data: result });
    } catch (error) {
      request.log.error({ err: error, schoolId: context.schoolId, noticeId }, "School notice SMS dispatch failed");
      const statusCode = isRecord(error) && typeof error.statusCode === "number"
        && [400, 401, 403].includes(error.statusCode) ? error.statusCode : 503;
      return reply.code(statusCode).send({
        error: statusCode === 403 ? "Forbidden" : statusCode === 400 ? "Bad Request" : "Service Unavailable",
        message: statusCode === 403 ? "You do not have permission to send this notice."
          : statusCode === 400 ? "The notice or school information is invalid."
          : "SMS delivery could not be completed. Check the notice delivery status and retry if needed.",
      });
    }
  });

  app.get("/api/v1/schools/:schoolId/profile", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolProfileRead],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    reply.header("Cache-Control", "no-store");
    const reader = protectedDependencies.readSchoolProfile;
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
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolRecordsRead, requireSchoolRecordEntitlement],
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
    const reader = protectedDependencies.readSchoolRecords;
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

  app.get("/api/v1/schools/:schoolId/finance/accounting/fee-mappings", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden" });
    const mapping = protectedDependencies.financeFeeMapping;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!mapping || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    reply.header("Cache-Control", "no-store");
    try { return { data: await mapping({ schoolId: context.schoolId, accessToken }) }; }
    catch (error) { request.log.error({ err: error }, "Fee mappings unavailable"); return reply.code(503).send({ error: "Service Unavailable" }); }
  });
  app.post("/api/v1/schools/:schoolId/finance/accounting/fee-mappings", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const body = request.body;
    if (!isRecord(body) || typeof body.categoryId !== "string" || !financeUuid.test(body.categoryId)
      || typeof body.incomeAccountId !== "string" || !financeUuid.test(body.incomeAccountId)) return reply.code(400).send({ error: "Bad Request" });
    const mapping = protectedDependencies.financeFeeMapping;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!mapping || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try { return { data: await mapping({ schoolId: context.schoolId, accessToken, categoryId: body.categoryId, incomeAccountId: body.incomeAccountId }) }; }
    catch (error) { request.log.error({ err: error }, "Fee mapping failed"); return reply.code(409).send({ error: "Conflict", message: "Check the fee category and income account." }); }
  });

  app.get("/api/v1/schools/:schoolId/finance/accounting/fees", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden" });
    const reader = protectedDependencies.readFinanceFeeWorkspace;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await reader({ schoolId: context.schoolId, accessToken });
      if (!isRecord(data) || !Array.isArray(data.charges) || !Array.isArray(data.payments)) throw new Error("Invalid fee workspace");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Fee accounting workspace failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Fee accounting records are unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/accounting/fee-charges/:chargeId/post", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const { chargeId } = request.params as { chargeId: string };
    const body = request.body;
    if (!financeUuid.test(chargeId) || !isRecord(body) || typeof body.periodId !== "string" || !financeUuid.test(body.periodId) || !financeDate(body.entryDate)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid charge, period and entry date." });
    }
    const poster = protectedDependencies.postFinanceFeeCharge;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!poster || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await poster({ schoolId: context.schoolId, chargeId, periodId: body.periodId, entryDate: body.entryDate, accessToken });
      if (!isRecord(data)) throw new Error("Invalid posting response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Fee charge posting failed");
      return reply.code(409).send({ error: "Conflict", message: "The charge could not be posted. Check the period and fee account mapping." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/accounting/fee-payments/:paymentId/post", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const { paymentId } = request.params as { paymentId: string };
    const body = request.body;
    if (!financeUuid.test(paymentId) || !isRecord(body) || typeof body.periodId !== "string" || !financeUuid.test(body.periodId)
      || typeof body.depositAccountId !== "string" || !financeUuid.test(body.depositAccountId) || !financeDate(body.entryDate)
      || !Array.isArray(body.allocations) || body.allocations.length < 1 || body.allocations.length > 50
      || !body.allocations.every((a: unknown) => isRecord(a) && typeof a.chargeId === "string" && financeUuid.test(a.chargeId)
        && typeof a.amount === "number" && Number.isFinite(a.amount) && a.amount > 0 && Math.abs(Math.round(a.amount * 100) - a.amount * 100) < 0.000001)
      || new Set(body.allocations.map((a: { chargeId: string }) => a.chargeId)).size !== body.allocations.length) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid payment, period, deposit account, date and unique charge allocations." });
    }
    const poster = protectedDependencies.postFinanceFeeReceipt;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!poster || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await poster({ schoolId: context.schoolId, paymentId, periodId: body.periodId, depositAccountId: body.depositAccountId,
        entryDate: body.entryDate, allocations: body.allocations as { chargeId: string; amount: number }[], accessToken });
      if (!isRecord(data)) throw new Error("Invalid posting response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Fee receipt posting failed");
      return reply.code(409).send({ error: "Conflict", message: "The receipt could not be posted. Check allocations, posted charges, deposit account and period." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/accounting", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view accounting records." });
    }
    const reader = protectedDependencies.readFinanceAccounting;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Accounting access is not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, accessToken });
      if (!data || ![data.accounts, data.periods, data.journals, data.trialBalance].every(Array.isArray)) throw new Error("Invalid accounting workspace response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Accounting workspace reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Accounting records are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/accounting/periods", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to manage financial periods." });
    }
    const body = request.body;
    const periodStart = isRecord(body) && typeof body.periodStart === "string" ? body.periodStart : "";
    const periodEnd = isRecord(body) && typeof body.periodEnd === "string" ? body.periodEnd : "";
    if (!isRecord(body) || typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 100
      || !financeDate(periodStart) || !financeDate(periodEnd) || periodEnd < periodStart) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a period name and valid start and end dates." });
    }
    const creator = protectedDependencies.createFinancePeriod;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Financial period management is not configured." });
    try {
      const data = await creator({ schoolId: context.schoolId, name: body.name.trim(), periodStart, periodEnd, accessToken });
      if (!isRecord(data)) throw new Error("Invalid financial period response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Financial period creation failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The financial period could not be created." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/accounting/periods/:periodId/close-readiness", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const params = request.params as { periodId?: unknown };
    if (typeof params.periodId !== "string" || !financeUuid.test(params.periodId)) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid financial period is required." });
    }
    const reader = protectedDependencies.readFinancePeriodCloseReadiness;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Financial period readiness is not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, periodId: params.periodId, accessToken });
      if (!isRecord(data) || data.periodId !== params.periodId) throw new Error("Invalid period readiness response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Financial period close readiness failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Financial period readiness could not be checked." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/accounting/periods/:periodId/close", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to close financial periods." });
    }
    const params = request.params as { periodId?: unknown };
    const body = request.body;
    if (typeof params.periodId !== "string" || !financeUuid.test(params.periodId)
      || !isRecord(body) || body.reportsReviewed !== true || body.exceptionsReviewed !== true) {
      return reply.code(400).send({ error: "Bad Request", message: "Confirm that the financial statements and outstanding exceptions have been reviewed." });
    }
    const closer = protectedDependencies.closeFinancePeriod;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!closer || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Financial period closing is not configured." });
    try {
      const closed = await closer({
        schoolId: context.schoolId, periodId: params.periodId,
        reportsReviewed: body.reportsReviewed, exceptionsReviewed: body.exceptionsReviewed, accessToken,
      });
      if (!closed) return reply.code(409).send({ error: "Conflict", message: "This financial period is already closed or unavailable." });
      return { data: { periodId: params.periodId, status: "closed" } };
    } catch (error) {
      request.log.error({ err: error }, "Financial period closing failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The financial period could not be closed." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/accounting/statements/:periodId", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden" });
    const { periodId } = request.params as { periodId: string };
    if (!financeUuid.test(periodId)) return reply.code(400).send({ error: "Bad Request", message: "A valid financial period is required." });
    const reader = protectedDependencies.readFinanceStatements;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Financial statements are not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, periodId, accessToken });
      if (!isRecord(data)) throw new Error("Invalid financial statement response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Financial statement retrieval failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "Financial statements could not be loaded." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/accounting/journals/:journalId/reverse", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const { journalId } = request.params as { journalId: string };
    const body = request.body;
    if (!financeUuid.test(journalId) || !isRecord(body) || !financeUuid.test(String(body.periodId ?? ""))
      || !financeDate(body.entryDate) || body.confirmCashEffect !== true
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 400) {
      return reply.code(400).send({ error: "Bad Request", message: "Confirm the opposite journal and any cash/bank movement, then provide a valid period, date and reversal reason." });
    }
    const reverse = protectedDependencies.reverseManualFinanceJournal;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reverse || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await reverse({ schoolId: context.schoolId, journalId, periodId: String(body.periodId), entryDate: body.entryDate, reason: body.reason.trim(), confirmCashEffect: body.confirmCashEffect, accessToken });
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Manual journal reversal failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "Journal reversal failed." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/accounting/journals", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to post journal entries." });
    }
    const body = request.body;
    const entryDate = isRecord(body) && typeof body.entryDate === "string" ? body.entryDate : "";
    const sourceTypes = ["manual","fee_payment","fee_adjustment","expense","payroll","bank_transfer","opening_balance","reversal","other"];
    const validLines = isRecord(body) && Array.isArray(body.lines) && body.lines.length >= 2 && body.lines.length <= 100
      && body.lines.every((line: unknown) => isRecord(line) && financeUuid.test(String(line.accountId ?? ""))
        && typeof line.debit === "number" && Number.isFinite(line.debit) && line.debit >= 0
        && typeof line.credit === "number" && Number.isFinite(line.credit) && line.credit >= 0
        && Math.round(line.debit * 100) === line.debit * 100 && Math.round(line.credit * 100) === line.credit * 100
        && ((line.debit > 0 && line.credit === 0) || (line.credit > 0 && line.debit === 0))
        && (line.description === undefined || (typeof line.description === "string" && line.description.length <= 200))
        && (line.costCentreId === undefined || line.costCentreId === null || financeUuid.test(String(line.costCentreId))));
    const lineTotals = validLines && isRecord(body) && Array.isArray(body.lines)
      ? (body.lines as Record<string, unknown>[]).reduce<{ debit: number; credit: number }>((totals, line) => ({
          debit: totals.debit + Number(line.debit), credit: totals.credit + Number(line.credit),
        }), { debit: 0, credit: 0 })
      : null;
    if (!isRecord(body) || !financeUuid.test(String(body.periodId ?? "")) || !financeDate(entryDate)
      || typeof body.description !== "string" || body.description.trim().length < 3 || body.description.trim().length > 500
      || typeof body.sourceType !== "string" || !sourceTypes.includes(body.sourceType)
      || (body.sourceId !== undefined && body.sourceId !== null && !financeUuid.test(String(body.sourceId)))
      || typeof body.idempotencyKey !== "string" || body.idempotencyKey.trim().length < 8 || body.idempotencyKey.length > 160
      || !validLines || !lineTotals || lineTotals.debit <= 0 || lineTotals.debit !== lineTotals.credit) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid period, date, description, source, idempotency key and balanced 2–100 journal lines." });
    }
    const poster = protectedDependencies.postFinanceJournal;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!poster || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Journal posting is not configured." });
    try {
      const data = await poster({
        schoolId: context.schoolId, periodId: body.periodId as string, entryDate,
        description: body.description.trim(), sourceType: body.sourceType,
        sourceId: typeof body.sourceId === "string" ? body.sourceId : null,
        idempotencyKey: body.idempotencyKey.trim(),
        lines: (body.lines as { accountId: string; description?: string; debit: number; credit: number; costCentreId?: string }[]).map(line => ({
          accountId: line.accountId, description: line.description?.trim() ?? "", debit: line.debit, credit: line.credit, ...(line.costCentreId ? { costCentreId: line.costCentreId } : {}),
        })), accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid journal posting response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Finance journal posting failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The journal entry could not be posted." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/expenses", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view expenses." });
    const reader = protectedDependencies.readFinanceExpenseWorkspace;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Expense management is not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, accessToken });
      if (!data || ![data.suppliers,data.expenses,data.expenseAccounts,data.paymentAccounts,data.costCentres].every(Array.isArray)) throw new Error("Invalid expense workspace response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance expense workspace reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Expense records are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/suppliers", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to manage suppliers." });
    const body = request.body;
    if (!isRecord(body) || typeof body.supplierName !== "string" || body.supplierName.trim().length < 2 || body.supplierName.trim().length > 160) {
      return reply.code(400).send({ error: "Bad Request", message: "Enter a supplier name between 2 and 160 characters." });
    }
    const creator = protectedDependencies.createFinanceSupplier;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Supplier management is not configured." });
    try {
      const data = await creator({
        schoolId: context.schoolId, supplierName: body.supplierName.trim(),
        contactName: typeof body.contactName === "string" ? body.contactName.trim().slice(0,160) : "",
        email: typeof body.email === "string" ? body.email.trim().slice(0,254) : "",
        phone: typeof body.phone === "string" ? body.phone.trim().slice(0,40) : "",
        taxReference: typeof body.taxReference === "string" ? body.taxReference.trim().slice(0,80) : "",
        notes: typeof body.notes === "string" ? body.notes.trim().slice(0,500) : "", accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid supplier response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Finance supplier creation failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The supplier could not be created." });
    }
  });


  app.get("/api/v1/schools/:schoolId/finance/cost-centres", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden" });
    const reader = protectedDependencies.readFinanceCostCentres;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    const data = await reader({ schoolId: context.schoolId, accessToken });
    if (!data) return reply.code(503).send({ error: "Service Unavailable" });
    return { data: { costCentres: data } };
  });

  app.post("/api/v1/schools/:schoolId/finance/cost-centres", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const body = request.body;
    if (!isRecord(body) || typeof body.code !== "string" || !/^[A-Za-z0-9_-]{2,24}$/.test(body.code)
      || typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 120
      || (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 500))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid cost centre code and name." });
    }
    const creator = protectedDependencies.createFinanceCostCentre;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await creator({ schoolId: context.schoolId, code: body.code.trim().toUpperCase(), name: body.name.trim(), description: typeof body.description === "string" ? body.description.trim() : "", accessToken });
      if (!isRecord(data)) throw new Error("Invalid cost centre response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Finance cost centre creation failed");
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "Cost centre could not be created." });
    }
  });


  app.get("/api/v1/schools/:schoolId/finance/reconciliations", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden" });
    const query = request.query as { reconciliationId?: unknown };
    if (query.reconciliationId !== undefined && (typeof query.reconciliationId !== "string" || !financeUuid.test(query.reconciliationId))) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid reconciliation ID is required." });
    }
    const reader = protectedDependencies.readFinanceReconciliationWorkspace;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Reconciliation is not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, reconciliationId: typeof query.reconciliationId === "string" ? query.reconciliationId : undefined, accessToken });
      if (!data) return reply.code(503).send({ error: "Service Unavailable", message: "Reconciliation records are temporarily unavailable." });
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance reconciliation workspace reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Reconciliation records are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/reconciliations", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const body = request.body;
    if (!isRecord(body) || typeof body.accountId !== "string" || !financeUuid.test(body.accountId)
      || typeof body.periodId !== "string" || !financeUuid.test(body.periodId)
      || !financeDate(body.statementStart) || !financeDate(body.statementEnd) || body.statementEnd < body.statementStart
      || typeof body.openingBalance !== "number" || !Number.isFinite(body.openingBalance)
      || Math.abs(body.openingBalance) >= 100000000000000 || Math.abs(Math.round(body.openingBalance * 100) - body.openingBalance * 100) > 1e-7
      || typeof body.closingBalance !== "number" || !Number.isFinite(body.closingBalance)
      || Math.abs(body.closingBalance) >= 100000000000000 || Math.abs(Math.round(body.closingBalance * 100) - body.closingBalance * 100) > 1e-7
      || typeof body.currencyCode !== "string" || !/^[A-Z]{3}$/.test(body.currencyCode)
      || !["manual","csv_import"].includes(String(body.sourceType ?? "manual"))
      || (body.sourceName !== undefined && (typeof body.sourceName !== "string" || body.sourceName.length > 160))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid account, period, date range, balances, currency and source." });
    }
    const actions = protectedDependencies.financeReconciliationActions;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!actions || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await actions.create({
        schoolId: context.schoolId, accountId: body.accountId, periodId: body.periodId,
        statementStart: body.statementStart, statementEnd: body.statementEnd,
        openingBalance: body.openingBalance, closingBalance: body.closingBalance,
        currencyCode: body.currencyCode, sourceType: body.sourceType === "csv_import" ? "csv_import" : "manual",
        sourceName: typeof body.sourceName === "string" ? body.sourceName.trim() : "", accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid reconciliation response");
      return reply.code(201).send({ data });
    } catch (error) {
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "Reconciliation could not be created." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/reconciliations/:reconciliationId/lines/import", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const params = request.params as { reconciliationId?: unknown };
    const body = request.body;
    if (typeof params.reconciliationId !== "string" || !financeUuid.test(params.reconciliationId)
      || !isRecord(body) || !Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 500
      || (body.fileName !== undefined && (typeof body.fileName !== "string" || body.fileName.trim().length > 160))) {
      return reply.code(400).send({ error: "Bad Request", message: "Import between 1 and 500 valid statement rows at a time." });
    }
    const seenReferences = new Set<string>();
    const lines: Array<{ transactionDate: string; description: string; signedAmount: number; externalReference: string }> = [];
    for (const row of body.lines) {
      if (!isRecord(row) || !financeDate(row.transactionDate)
        || typeof row.description !== "string" || row.description.trim().length < 1 || row.description.trim().length > 500
        || typeof row.signedAmount !== "number" || !Number.isFinite(row.signedAmount) || row.signedAmount === 0
        || Math.abs(row.signedAmount) >= 100000000000000 || Math.abs(Math.round(row.signedAmount * 100) - row.signedAmount * 100) > 1e-7
        || (row.externalReference !== undefined && row.externalReference !== null
          && (typeof row.externalReference !== "string" || row.externalReference.trim().length > 160))) {
        return reply.code(400).send({ error: "Bad Request", message: "A CSV row has an invalid date, description, amount or reference. Correct the preview before importing." });
      }
      const externalReference = typeof row.externalReference === "string" ? row.externalReference.trim() : "";
      if (externalReference) {
        const normalizedReference = externalReference.toLocaleLowerCase("en");
        if (seenReferences.has(normalizedReference)) {
          return reply.code(400).send({ error: "Bad Request", message: "The CSV contains duplicate external references. Remove duplicates before importing." });
        }
        seenReferences.add(normalizedReference);
      }
      lines.push({
        transactionDate: row.transactionDate as string,
        description: row.description.trim(),
        signedAmount: row.signedAmount,
        externalReference,
      });
    }
    const actions = protectedDependencies.financeReconciliationActions;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!actions || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await actions.importLines({ schoolId: context.schoolId, reconciliationId: params.reconciliationId, lines, sourceName: typeof body.fileName === "string" ? body.fileName.trim() : "", accessToken });
      if (!isRecord(data) || (data.alreadyImported === true ? data.importedCount !== 0 : data.importedCount !== lines.length)) throw new Error("The statement import did not confirm every row.");
      return reply.code(data.alreadyImported === true ? 200 : 201).send({ data });
    } catch (error) {
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "Statement rows could not be imported." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/reconciliations/:reconciliationId/lines", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const params = request.params as { reconciliationId?: unknown };
    const body = request.body;
    if (typeof params.reconciliationId !== "string" || !financeUuid.test(params.reconciliationId)
      || !isRecord(body) || !financeDate(body.transactionDate)
      || typeof body.description !== "string" || body.description.trim().length < 1 || body.description.length > 500
      || typeof body.signedAmount !== "number" || !Number.isFinite(body.signedAmount) || body.signedAmount === 0
      || Math.abs(body.signedAmount) >= 100000000000000 || Math.abs(Math.round(body.signedAmount * 100) - body.signedAmount * 100) > 1e-7
      || (body.externalReference !== undefined && (typeof body.externalReference !== "string" || body.externalReference.length > 160))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid date, description and non-zero signed amount." });
    }
    const actions = protectedDependencies.financeReconciliationActions;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!actions || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await actions.addLine({
        schoolId: context.schoolId, reconciliationId: params.reconciliationId,
        transactionDate: body.transactionDate, description: body.description.trim(),
        signedAmount: body.signedAmount, externalReference: typeof body.externalReference === "string" ? body.externalReference.trim() : "",
        accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid statement line response");
      return reply.code(201).send({ data });
    } catch (error) {
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "Statement line could not be added." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/reconciliations/:reconciliationId/lines/:lineId/:action", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const params = request.params as { reconciliationId?: unknown; lineId?: unknown; action?: unknown };
    const body = request.body;
    if (typeof params.reconciliationId !== "string" || !financeUuid.test(params.reconciliationId)
      || typeof params.lineId !== "string" || !financeUuid.test(params.lineId)
      || !["match","unmatch","ignore"].includes(String(params.action))) {
      return reply.code(400).send({ error: "Bad Request", message: "Invalid reconciliation action." });
    }
    const actions = protectedDependencies.financeReconciliationActions;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!actions || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      let data: unknown;
      if (params.action === "match") {
        if (!isRecord(body) || typeof body.journalLineId !== "string" || !financeUuid.test(body.journalLineId)) {
          return reply.code(400).send({ error: "Bad Request", message: "A valid ledger line is required." });
        }
        data = await actions.match({ schoolId: context.schoolId, reconciliationId: params.reconciliationId, lineId: params.lineId, journalLineId: body.journalLineId, accessToken });
      } else {
        if (!isRecord(body) || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 400) {
          return reply.code(400).send({ error: "Bad Request", message: "A reason between 3 and 400 characters is required." });
        }
        const input = { schoolId: context.schoolId, reconciliationId: params.reconciliationId, lineId: params.lineId, reason: body.reason.trim(), accessToken };
        data = params.action === "ignore" ? await actions.ignore(input) : await actions.unmatch(input);
      }
      if (data === null || data === undefined) throw new Error("Reconciliation action is not configured");
      return { data };
    } catch (error) {
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "Reconciliation action could not be completed." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/reconciliations/:reconciliationId/complete", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const params = request.params as { reconciliationId?: unknown };
    if (typeof params.reconciliationId !== "string" || !financeUuid.test(params.reconciliationId)) return reply.code(400).send({ error: "Bad Request" });
    const actions = protectedDependencies.financeReconciliationActions;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!actions || !accessToken) return reply.code(503).send({ error: "Service Unavailable" });
    try {
      const data = await actions.complete({ schoolId: context.schoolId, reconciliationId: params.reconciliationId, accessToken });
      if (!isRecord(data)) throw new Error("Invalid reconciliation completion response");
      return { data };
    } catch (error) {
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "Reconciliation could not be completed." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/expenses", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to record expenses." });
    const body = request.body;
    const expenseDate = isRecord(body) && typeof body.expenseDate === "string" ? body.expenseDate : "";
    const dueDate = isRecord(body) && typeof body.dueDate === "string" ? body.dueDate : null;
    if (!isRecord(body) || typeof body.description !== "string" || body.description.trim().length < 3 || body.description.length > 500
      || !financeDate(expenseDate) || (dueDate !== null && (!financeDate(dueDate) || dueDate < expenseDate))
      || typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0
      || Math.round(body.amount * 100) !== body.amount * 100
      || typeof body.currencyCode !== "string" || !/^[A-Z]{3}$/.test(body.currencyCode)
      || typeof body.expenseAccountId !== "string" || !financeUuid.test(body.expenseAccountId)
      || typeof body.costCentreId !== "string" || !financeUuid.test(body.costCentreId)
      || (body.supplierId !== undefined && body.supplierId !== null && (typeof body.supplierId !== "string" || !financeUuid.test(body.supplierId)))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid description, date, amount, currency, expense account and optional supplier/due date." });
    }
    const creator = protectedDependencies.createFinanceExpense;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Expense recording is not configured." });
    try {
      const data = await creator({
        schoolId: context.schoolId, supplierId: typeof body.supplierId === "string" ? body.supplierId : null,
        description: body.description.trim(), expenseDate, dueDate, amount: body.amount,
        currencyCode: body.currencyCode, expenseAccountId: body.expenseAccountId, costCentreId: body.costCentreId,
        reference: typeof body.reference === "string" ? body.reference.trim().slice(0,160) : "",
        notes: typeof body.notes === "string" ? body.notes.trim().slice(0,1000) : "", accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid expense response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Finance expense creation failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The expense could not be recorded." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/expenses/:expenseId/review", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to review expenses." });
    const params = request.params as { expenseId?: unknown };
    const body = request.body;
    if (typeof params.expenseId !== "string" || !financeUuid.test(params.expenseId)
      || !isRecord(body) || !["approve","reject"].includes(String(body.decision))
      || (body.decision === "reject" && (typeof body.reason !== "string" || body.reason.trim().length < 3))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid expense, decision and rejection reason where applicable." });
    }
    const reviewer = protectedDependencies.reviewFinanceExpense;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reviewer || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Expense approvals are not configured." });
    try {
      const data = await reviewer({ schoolId: context.schoolId, expenseId: params.expenseId, decision: body.decision as "approve" | "reject", reason: typeof body.reason === "string" ? body.reason.trim() : "", accessToken });
      if (!isRecord(data)) throw new Error("Invalid expense review response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance expense review failed");
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "The expense could not be reviewed." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/expenses/:expenseId/pay", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to pay expenses." });
    const params = request.params as { expenseId?: unknown };
    const body = request.body;
    const paidAt = isRecord(body) && typeof body.paidAt === "string" ? body.paidAt : "";
    const methods = ["cash","bank_transfer","airtel_money","mpamba","cheque","other"];
    if (typeof params.expenseId !== "string" || !financeUuid.test(params.expenseId) || !isRecord(body)
      || typeof body.paymentAccountId !== "string" || !financeUuid.test(body.paymentAccountId)
      || typeof body.paymentMethod !== "string" || !methods.includes(body.paymentMethod)
      || !financeDate(paidAt)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid payment account, method and date." });
    }
    const payer = protectedDependencies.payFinanceExpense;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!payer || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Expense payments are not configured." });
    try {
      const data = await payer({
        schoolId: context.schoolId, expenseId: params.expenseId, paymentAccountId: body.paymentAccountId,
        paymentMethod: body.paymentMethod, paidAt,
        paymentReference: typeof body.paymentReference === "string" ? body.paymentReference.trim().slice(0,160) : "", accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid expense payment response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance expense payment failed");
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "The expense could not be paid." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/income", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view income records." });
    const reader = protectedDependencies.readFinanceIncomeWorkspace;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Income management is not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, accessToken });
      if (!data || ![data.incomeRecords,data.incomeAccounts,data.depositAccounts].every(Array.isArray)) throw new Error("Invalid income workspace response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance income workspace reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Income records are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/income", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to record income." });
    const body = request.body;
    const incomeDate = isRecord(body) && typeof body.incomeDate === "string" ? body.incomeDate : "";
    const sources = ["grant","donation","rental","investment","other"];
    const methods = ["cash","bank_transfer","airtel_money","mpamba","cheque","other"];
    if (!isRecord(body) || typeof body.incomeSource !== "string" || !sources.includes(body.incomeSource)
      || typeof body.description !== "string" || body.description.trim().length < 3 || body.description.length > 500
      || !financeDate(incomeDate) || typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0
      || Math.round(body.amount*100) !== body.amount*100 || typeof body.currencyCode !== "string" || !/^[A-Z]{3}$/.test(body.currencyCode)
      || typeof body.incomeAccountId !== "string" || !financeUuid.test(body.incomeAccountId)
      || typeof body.depositAccountId !== "string" || !financeUuid.test(body.depositAccountId)
      || typeof body.paymentMethod !== "string" || !methods.includes(body.paymentMethod)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid income source, description, date, amount, currency, income account, deposit account and payment method." });
    }
    const recorder = protectedDependencies.recordFinanceIncome;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!recorder || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Income recording is not configured." });
    try {
      const data = await recorder({
        schoolId: context.schoolId, incomeSource: body.incomeSource, description: body.description.trim(),
        incomeDate, amount: body.amount, currencyCode: body.currencyCode,
        incomeAccountId: body.incomeAccountId, depositAccountId: body.depositAccountId,
        paymentMethod: body.paymentMethod,
        reference: typeof body.reference === "string" ? body.reference.trim().slice(0,160) : "",
        notes: typeof body.notes === "string" ? body.notes.trim().slice(0,1000) : "", accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid income recording response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Finance income recording failed");
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "Income could not be recorded." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/income/:incomeId/reverse", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    const params = request.params as { incomeId?: string };
    const body = request.body;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to reverse income." });
    }
    if (!params.incomeId || !financeUuid.test(params.incomeId) || !isRecord(body)
      || !financeDate(body.reversalDate) || body.confirmCashEffect !== true
      || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 400) {
      return reply.code(400).send({ error: "Bad Request", message: "Confirm no funds were received or the funds were returned, then provide a valid receipt, reversal date and reason." });
    }
    const reverser = protectedDependencies.reverseFinanceIncome;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reverser || !accessToken) {
      return reply.code(503).send({ error: "Service Unavailable", message: "Income reversals are not configured." });
    }
    try {
      const data = await reverser({
        schoolId: context.schoolId, incomeId: params.incomeId,
        reversalDate: body.reversalDate, reason: body.reason.trim(), confirmCashEffect: body.confirmCashEffect, accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid income reversal response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance income reversal failed");
      return reply.code(409).send({ error: "Conflict", message: error instanceof Error ? error.message : "The income receipt could not be reversed." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/accounts", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view student fee balances." });
    }
    const page = parseSchoolRecordPage(request.query);
    if (!page) return reply.code(400).send({ error: "Bad Request", message: "Pagination must use limit 1–100 and offset 0–1000000." });
    const query = request.query as Record<string, unknown>;
    const studentId = query.studentId;
    if (studentId !== undefined && (typeof studentId !== "string" || !financeUuid.test(studentId))) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid student identifier is required." });
    }
    const reader = protectedDependencies.readFinanceAccountBalances;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Student fee account access is not configured." });
    try {
      const records = await reader({ schoolId: context.schoolId, ...page, accessToken, ...(typeof studentId === "string" ? { studentId } : {}) });
      if (!Array.isArray(records)) throw new Error("Invalid student fee account response");
      return { data: records, pagination: page };
    } catch (error) {
      request.log.error({ err: error }, "Student fee account reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Student fee balances are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/account-payments", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to record fee payments." });
    }
    const body = request.body;
    const methods = ["cash", "bank_transfer", "mobile_money", "airtel_money", "mpamba", "cheque", "other"];
    if (!isRecord(body) || !financeUuid.test(String(body.studentId ?? ""))
      || !financeUuid.test(String(body.academicYearId ?? ""))
      || typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0
      || Math.round(body.amount * 100) !== body.amount * 100
      || typeof body.paymentMethod !== "string" || !methods.includes(body.paymentMethod)
      || (body.reference !== undefined && (typeof body.reference !== "string" || body.reference.length > 160))
      || (body.payerName !== undefined && (typeof body.payerName !== "string" || body.payerName.length > 160))
      || (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.length > 1000))
      || (body.paidAt !== undefined && body.paidAt !== null
        && (typeof body.paidAt !== "string" || Number.isNaN(Date.parse(body.paidAt))))) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid student, academic year, amount, payment method and optional payment details." });
    }
    const recorder = protectedDependencies.recordFinanceAccountPayment;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!recorder || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Student account payment recording is not configured." });
    try {
      const result = await recorder({
        schoolId: context.schoolId, studentId: body.studentId as string, academicYearId: body.academicYearId as string,
        amount: body.amount, paymentMethod: body.paymentMethod,
        reference: typeof body.reference === "string" ? body.reference.trim() : "",
        payerName: typeof body.payerName === "string" ? body.payerName.trim() : "",
        paidAt: typeof body.paidAt === "string" ? body.paidAt : null,
        notes: typeof body.notes === "string" ? body.notes.trim() : "", accessToken,
      });
      if (!isRecord(result)) throw new Error("Invalid student account payment response");
      return reply.code(201).send({ data: result });
    } catch (error) {
      const failure = isRecord(error) ? error : {};
      const supabaseCode = typeof failure.supabaseCode === "string" ? failure.supabaseCode : undefined;
      const supabaseMessage = typeof failure.supabaseMessage === "string" ? failure.supabaseMessage : "";
      request.log.error({
        err: error,
        ...(supabaseCode ? { supabaseCode } : {}),
        upstreamStatus: typeof failure.statusCode === "number" ? failure.statusCode : undefined,
      }, "Student account payment recording failed");

      const knownBusinessMessages = new Map<string, { status: number; message: string }>([
        ["Enter a valid payment amount with no more than two decimal places", { status: 400, message: "Enter a valid payment amount with no more than two decimal places." }],
        ["Select a supported payment method", { status: 400, message: "Select a supported payment method." }],
        ["Create an open financial period covering the payment date before recording it", { status: 409, message: "The payment date is not covered by an open financial period. Ask a finance administrator to open the correct period." }],
        ["No fee balance exists for this student and academic year", { status: 409, message: "No fee balance exists for this student in the selected academic year." }],
        ["Payment exceeds the student's outstanding fee balance", { status: 409, message: "The payment is greater than the student's outstanding balance." }],
        ["You do not have permission to record fee payments", { status: 403, message: "You do not have permission to record fee payments." }],
      ]);
      const knownFailure = supabaseCode === "P0001" ? knownBusinessMessages.get(supabaseMessage) : undefined;
      if (knownFailure) return reply.code(knownFailure.status).send({
        error: knownFailure.status === 403 ? "Forbidden" : knownFailure.status === 400 ? "Bad Request" : "Conflict",
        message: knownFailure.message,
      });
      return reply.code(503).send({ error: "Service Unavailable", message: "The payment could not be recorded because the finance service is temporarily unavailable. The attempt has been logged for investigation." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/invoices", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view school finances." });
    }
    const page = parseSchoolRecordPage(request.query);
    if (!page) return reply.code(400).send({ error: "Bad Request", message: "Pagination must use limit 1–100 and offset 0–1000000." });
    const reader = protectedDependencies.readFinanceBalances;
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
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to manage school finances." });
    }
    reply.header("Cache-Control", "no-store");
    return reply.code(410).send({
      error: "Gone",
      message: "Individual student invoice creation is retired. Use class fee structures and student account balances instead.",
    });
  });

  app.post("/api/v1/schools/:schoolId/finance/invoices/:invoiceId/issue", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to manage school finances." });
    }
    reply.header("Cache-Control", "no-store");
    return reply.code(410).send({
      error: "Gone",
      message: "Invoice issuing is retired. Record payments directly against student fee accounts and issue receipts.",
    });
  });

  app.post("/api/v1/schools/:schoolId/finance/payments", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to record fee payments." });
    }
    const body = request.body;
    const methods = ["cash", "bank_transfer", "mobile_money", "airtel_money", "mpamba", "cheque", "other"];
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
    const recorder = protectedDependencies.recordFinancePayment;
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


  app.get("/api/v1/schools/:schoolId/finance/payments", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view fee payments." });
    }
    const page = parseSchoolRecordPage(request.query);
    if (!page) return reply.code(400).send({ error: "Bad Request", message: "Pagination must use limit 1–100 and offset 0–1000000." });
    const studentId = (request.query as Record<string, unknown>).studentId;
    if (studentId !== undefined && (typeof studentId !== "string" || !financeUuid.test(studentId))) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid student identifier is required." });
    }
    const reader = protectedDependencies.readFinancePayments;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Fee payment access is not configured." });
    try {
      const rows = await reader({ schoolId: context.schoolId, ...page, accessToken, ...(typeof studentId === "string" ? { studentId } : {}) });
      if (!Array.isArray(rows)) throw new Error("Invalid payment response");
      return { data: rows, pagination: page };
    } catch (error) {
      request.log.error({ err: error }, "Finance payment reader failed");
      return reply.code(503).send({ error: "Service Unavailable", message: "Fee payments are temporarily unavailable." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/payments/:paymentId/receipt", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view fee receipts." });
    }
    const paymentId = (request.params as Record<string, unknown>).paymentId;
    if (typeof paymentId !== "string" || !financeUuid.test(paymentId)) {
      return reply.code(400).send({ error: "Bad Request", message: "A valid payment identifier is required." });
    }
    const reader = protectedDependencies.readFinanceReceipt;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Receipt access is not configured." });
    try {
      const receipt = await reader({ schoolId: context.schoolId, paymentId, accessToken });
      if (!isRecord(receipt) || receipt.id !== paymentId || !Array.isArray(receipt.allocations)) {
        return reply.code(404).send({ error: "Not Found", message: "The receipt could not be found." });
      }
      return { data: receipt };
    } catch (error) {
      request.log.error({ err: error }, "Finance receipt lookup failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "You do not have permission to view this receipt." : "Receipt details are temporarily unavailable." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/payments/:paymentId/reverse", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to reverse fee payments." });
    }
    const paymentId = (request.params as Record<string, unknown>).paymentId;
    const body = request.body;
    if (typeof paymentId !== "string" || !financeUuid.test(paymentId)
      || !isRecord(body) || typeof body.reason !== "string"
      || body.reason.trim().length < 3 || body.reason.trim().length > 500) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a valid payment identifier and a reversal reason between 3 and 500 characters." });
    }
    const reverser = protectedDependencies.reverseFinancePayment;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reverser || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Payment reversal is not configured." });
    try {
      const result = await reverser({ schoolId: context.schoolId, paymentId, reason: body.reason.trim(), accessToken });
      if (!isRecord(result) || result.paymentId !== paymentId || result.status !== "reversed") {
        return reply.code(409).send({ error: "Conflict", message: "The payment could not be reversed. It may already have been reversed." });
      }
      return { data: result };
    } catch (error) {
      request.log.error({ err: error }, "Finance payment reversal failed");
      const denied = isRecord(error) && (error.statusCode === 401 || error.statusCode === 403);
      return reply.code(denied ? 403 : 503).send({ error: denied ? "Forbidden" : "Service Unavailable", message: denied ? "You do not have permission to reverse this payment." : "The payment could not be reversed. Refresh the register and check its current status." });
    }
  });

  app.get("/api/v1/schools/:schoolId/finance/adjustments", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view fee adjustments." });
    }
    const page = parseSchoolRecordPage(request.query);
    if (!page) return reply.code(400).send({ error: "Bad Request", message: "Pagination must use limit 1–100 and offset 0–1000000." });
    const reader = protectedDependencies.readFinanceAdjustments;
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
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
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
    const creator = protectedDependencies.createFinanceAdjustment;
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
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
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
    const reviewer = protectedDependencies.reviewFinanceAdjustment;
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
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to view fee setup." });
    }
    const reader = protectedDependencies.readFinanceCatalog;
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

  app.post("/api/v1/schools/:schoolId/finance/packages", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance_manual_recording")],
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) {
      return reply.code(403).send({ error: "Forbidden", message: "You do not have permission to create fee packages." });
    }
    const body = request.body;
    const validItems = isRecord(body) && Array.isArray(body.items) && body.items.length >= 1 && body.items.length <= 50
      && body.items.every((item: unknown) => isRecord(item)
        && financeUuid.test(String(item.categoryId ?? ""))
        && typeof item.name === "string" && item.name.trim().length >= 2 && item.name.trim().length <= 120
        && typeof item.amount === "number" && Number.isFinite(item.amount) && item.amount > 0
        && Math.round(item.amount * 100) === item.amount * 100
        && (item.isMandatory === undefined || typeof item.isMandatory === "boolean"));
    if (!isRecord(body) || !financeUuid.test(String(body.academicYearId ?? ""))
      || (body.classId !== undefined && body.classId !== null && !financeUuid.test(String(body.classId)))
      || (body.dueDate !== undefined && body.dueDate !== null && !financeDate(body.dueDate))
      || typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 120
      || !validItems) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a package name, academic year, optional class and due date, and 1–50 valid fee items." });
    }
    const creator = protectedDependencies.createFinancePackage;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Class fee package creation is not configured." });
    try {
      const data = await creator({
        schoolId: context.schoolId, academicYearId: body.academicYearId as string,
        classId: typeof body.classId === "string" ? body.classId : null,
        name: body.name.trim(), dueDate: typeof body.dueDate === "string" ? body.dueDate : null,
        items: body.items as { categoryId: string; name: string; amount: number; isMandatory?: boolean }[],
        accessToken,
      });
      if (!isRecord(data)) throw new Error("Invalid class fee package response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Class fee package creation failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The fee package could not be created." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/categories", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance_manual_recording")],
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
    const creator = protectedDependencies.createFinanceCategory;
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
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance_manual_recording")],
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
    const creator = protectedDependencies.createFinanceStructure;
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


  app.get("/api/v1/schools/:schoolId/finance/accounting/budgets", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    reply.header("Cache-Control", "no-store");
    if (!context.permissions?.includes("finance:read")) return reply.code(403).send({ error: "Forbidden" });
    const reader = protectedDependencies.readFinanceBudgetWorkspace;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!reader || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Budget reporting is not configured." });
    try {
      const data = await reader({ schoolId: context.schoolId, accessToken });
      if (!isRecord(data) || !Array.isArray(data.budgets)) throw new Error("Invalid budget workspace response");
      return { data };
    } catch (error) {
      request.log.error({ err: error }, "Finance budget workspace failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "Budgets could not be loaded." });
    }
  });

  app.post("/api/v1/schools/:schoolId/finance/accounting/budgets", {
    preHandler: [requireAuthentication, requireTenantContext, requireSchoolSubscriptionWritable, requireSchoolEntitlement("finance")],
  }, async (request, reply) => {
    const context = request.tenantContext!;
    if (!context.permissions?.includes("finance:write")) return reply.code(403).send({ error: "Forbidden" });
    const body = request.body;
    const validLines = isRecord(body) && Array.isArray(body.lines) && body.lines.length >= 1 && body.lines.length <= 100
      && body.lines.every((line: unknown) => isRecord(line)
        && financeUuid.test(String(line.accountId ?? "")) && financeUuid.test(String(line.costCentreId ?? ""))
        && typeof line.department === "string" && line.department.trim().length >= 1 && line.department.trim().length <= 100
        && typeof line.amount === "number" && Number.isFinite(line.amount) && line.amount > 0
        && Math.round(line.amount * 100) === line.amount * 100
        && (line.notes === undefined || (typeof line.notes === "string" && line.notes.length <= 500)));
    if (!isRecord(body) || !financeUuid.test(String(body.periodId ?? ""))
      || typeof body.budgetName !== "string" || body.budgetName.trim().length < 2 || body.budgetName.trim().length > 120
      || !validLines
      || new Set((body as Record<string, unknown>).lines instanceof Array
        ? ((body as Record<string, unknown>).lines as Record<string, unknown>[]).map(line => String(line.accountId) + ':' + String(line.costCentreId)) : []).size !==
          ((body as Record<string, unknown>).lines instanceof Array ? ((body as Record<string, unknown>).lines as unknown[]).length : 0)) {
      return reply.code(400).send({ error: "Bad Request", message: "Provide a budget name, financial period and 1–100 unique expense-account allocations." });
    }
    const creator = protectedDependencies.createFinanceBudget;
    const accessToken = request.authenticatedPrincipal?.accessToken;
    if (!creator || !accessToken) return reply.code(503).send({ error: "Service Unavailable", message: "Budget creation is not configured." });
    try {
      const data = await creator({ schoolId: context.schoolId, periodId: String(body.periodId),
        budgetName: body.budgetName.trim(), lines: body.lines as { accountId: string; costCentreId: string; department: string; amount: number; notes?: string }[], accessToken });
      if (!isRecord(data)) throw new Error("Invalid budget creation response");
      return reply.code(201).send({ data });
    } catch (error) {
      request.log.error({ err: error }, "Finance budget creation failed");
      return reply.code(400).send({ error: "Bad Request", message: error instanceof Error ? error.message : "The budget could not be created." });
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
