import { buildApp } from "./app.js";
import { readConfig } from "./config.js";
import {
  createSupabaseAuthenticationAdapter,
  createFounderSchoolProvisioner,
  createSupabaseSchoolProfileReader,
  createSupabaseSchoolRecordsReader,
  createSupabaseUserSchoolsReader,
  createSupabaseTenantContextResolver,
  createSupabaseParentAccessCodeIssuer,
  createSupabaseParentAccessCodeRevoker,
  createSupabaseParentPinSetter,
  createSupabaseParentAccessVerifier,
  createSupabaseParentPortalSessionReader,
  createSupabaseParentPortalSessionRevoker,
  createSupabaseFinanceBalanceReader,
  createSupabaseFinanceInvoiceDraftCreator,
  createSupabaseFinanceInvoiceIssuer,
  createSupabaseFinancePaymentRecorder,
  createSupabaseFinancePaymentReader,
  createSupabaseFinanceReceiptReader,
  createSupabaseFinancePaymentReverser,
  createSupabaseFinanceCatalogReader,
  createSupabaseFinanceCategoryCreator,
  createSupabaseFinanceStructureCreator,
  createSupabaseFinanceAdjustmentReader,
  createSupabaseFinanceAdjustmentCreator,
  createSupabaseFinanceAdjustmentReviewer,
  createSchoolPlatformSubscriptionReader,
  createPlatformSubscriptionPlansReader,
  createPlatformSchoolSubscriptionsReader,
  createPlatformControlCentreOverviewReader,
  createPlatformUserDirectoryReader,
  createPlatformAuditEventsReader,
  createPlatformSupportTicketReader,
  createPlatformSupportTicketCreator,
  createPlatformSupportTicketUpdater,
  createPlatformSupportNoteCreator,
  createPlatformSubscriptionPlanCreator,
  createPlatformSubscriptionPlanVersionCreator,
  createPlatformSubscriptionPlanVersionActivator,
  createPlatformSchoolSubscriptionAssigner,
  createPlatformSubscriptionInvoiceIssuer,
  createPlatformSubscriptionPaymentConfirmer,
  createPlatformSubscriptionInvoicesReader,
  createSchoolEntitlementChecker,
  createTumaSendSchoolNoticeSmsDispatcher,
  createTumaSendDeliveryEventRecorder,
} from "./persistence/supabase-adapters.js";

const config = readConfig();
const supabase = config.supabaseUrl && config.supabasePublishableKey
  ? {
      url: config.supabaseUrl,
      publishableKey: config.supabasePublishableKey,
      ...(config.supabaseSecretKey ? { secretKey: config.supabaseSecretKey } : {}),
    }
  : null;

const app = buildApp(config, true, supabase ? {
  authenticateRequest: createSupabaseAuthenticationAdapter(supabase),
  ...(supabase.secretKey ? { provisionSchoolAsFounder: createFounderSchoolProvisioner(supabase) } : {}),
  resolveTenantContext: createSupabaseTenantContextResolver(supabase),
  readSchoolProfile: createSupabaseSchoolProfileReader(supabase),
  readSchoolRecords: createSupabaseSchoolRecordsReader(supabase),
  checkSchoolEntitlement: createSchoolEntitlementChecker(supabase),
  ...(config.tumasendApiKey && config.tumasendSmsSenderId ? {
    dispatchSchoolNoticeSms: createTumaSendSchoolNoticeSmsDispatcher(
      supabase, config.tumasendApiKey, config.tumasendSmsSenderId,
    ),
  } : {}),
  ...(config.tumasendWebhookSecret && supabase.secretKey ? {
    recordTumaSendDeliveryEvent: createTumaSendDeliveryEventRecorder(supabase),
  } : {}),
  enforceSchoolEntitlements: process.env.PLATFORM_SUBSCRIPTION_ENFORCEMENT_ENABLED === "true",
  listUserSchools: createSupabaseUserSchoolsReader(supabase),
  issueParentAccessCode: createSupabaseParentAccessCodeIssuer(supabase),
  revokeParentAccessCode: createSupabaseParentAccessCodeRevoker(supabase),
  setParentPin: createSupabaseParentPinSetter(supabase),
  readFinanceBalances: createSupabaseFinanceBalanceReader(supabase),
  createFinanceInvoiceDraft: createSupabaseFinanceInvoiceDraftCreator(supabase),
  issueFinanceInvoice: createSupabaseFinanceInvoiceIssuer(supabase),
  recordFinancePayment: createSupabaseFinancePaymentRecorder(supabase),
  readFinancePayments: createSupabaseFinancePaymentReader(supabase),
  readFinanceReceipt: createSupabaseFinanceReceiptReader(supabase),
  reverseFinancePayment: createSupabaseFinancePaymentReverser(supabase),
  readFinanceCatalog: createSupabaseFinanceCatalogReader(supabase),
  createFinanceCategory: createSupabaseFinanceCategoryCreator(supabase),
  createFinanceStructure: createSupabaseFinanceStructureCreator(supabase),
  readFinanceAdjustments: createSupabaseFinanceAdjustmentReader(supabase),
  createFinanceAdjustment: createSupabaseFinanceAdjustmentCreator(supabase),
  reviewFinanceAdjustment: createSupabaseFinanceAdjustmentReviewer(supabase),
  readSchoolPlatformSubscription: createSchoolPlatformSubscriptionReader(supabase),
  ...(supabase.secretKey ? {
    listPlatformSubscriptionPlans: createPlatformSubscriptionPlansReader(supabase),
    listPlatformSchoolSubscriptions: createPlatformSchoolSubscriptionsReader(supabase),
    readPlatformControlCentreOverview: createPlatformControlCentreOverviewReader(supabase),
    listPlatformUsers: createPlatformUserDirectoryReader(supabase),
    listPlatformAuditEvents: createPlatformAuditEventsReader(supabase),
    listPlatformSupportTickets: createPlatformSupportTicketReader(supabase),
    createPlatformSupportTicket: createPlatformSupportTicketCreator(supabase),
    updatePlatformSupportTicket: createPlatformSupportTicketUpdater(supabase),
    addPlatformSupportNote: createPlatformSupportNoteCreator(supabase),
    createPlatformSubscriptionPlan: createPlatformSubscriptionPlanCreator(supabase),
    createPlatformSubscriptionPlanVersion: createPlatformSubscriptionPlanVersionCreator(supabase),
    activatePlatformSubscriptionPlanVersion: createPlatformSubscriptionPlanVersionActivator(supabase),
    assignPlatformSchoolSubscription: createPlatformSchoolSubscriptionAssigner(supabase),
    issuePlatformSubscriptionInvoice: createPlatformSubscriptionInvoiceIssuer(supabase),
    confirmPlatformSubscriptionPayment: createPlatformSubscriptionPaymentConfirmer(supabase),
    listPlatformSubscriptionInvoices: createPlatformSubscriptionInvoicesReader(supabase),
  } : {}),
  ...(supabase.secretKey ? {
    verifyParentAccess: createSupabaseParentAccessVerifier(supabase),
    readParentPortalSession: createSupabaseParentPortalSessionReader(supabase),
    revokeParentPortalSession: createSupabaseParentPortalSessionRevoker(supabase),
  } : {}),
} : {});

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
