import { buildApp } from "./app.js";
import { readConfig } from "./config.js";
import {
  createSupabaseAuthenticationAdapter,
  createSupabasePlatformAdministratorResolver,
  createSupabasePlatformAdministratorGrant,
  createSupabasePlatformAdministratorRevoker,
  createSupabasePlatformAdministratorDirectoryReader,
  createSupabasePlatformBillingSubscriptionReader,
  createSupabasePlatformBillingSubscriptionAssigner,
  createSupabasePlatformBillingAddonAssigner,
  createSupabasePlatformBillingSubscriptionLifecycleAction,
  createSupabasePlatformBillingHistoryReader,
  createSupabasePlatformBillingExpiryProcessor,
  createSupabasePlatformBillingSchoolReader,
  createSupabaseSchoolProfileReader,
  createSupabaseSchoolRecordsReader,
  createSupabaseUserSchoolsReader,
  createSupabaseTenantContextResolver,
  createSupabaseSubscriptionFeatureResolver,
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
  createSupabaseFinanceCatalogReader,
  createSupabaseFinanceCategoryCreator,
  createSupabaseFinanceStructureCreator,
  createSupabaseFinanceAdjustmentReader,
  createSupabaseFinanceAdjustmentCreator,
  createSupabaseFinanceAdjustmentReviewer,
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
  ...(supabase.secretKey ? {
    isPlatformAdministrator: createSupabasePlatformAdministratorResolver(supabase),
    grantPlatformAdministrator: createSupabasePlatformAdministratorGrant(supabase),
    revokePlatformAdministrator: createSupabasePlatformAdministratorRevoker(supabase),
    readPlatformAdministratorDirectory: createSupabasePlatformAdministratorDirectoryReader(supabase),
    readPlatformBillingSubscriptions: createSupabasePlatformBillingSubscriptionReader(supabase),
    assignPlatformBillingSubscription: createSupabasePlatformBillingSubscriptionAssigner(supabase),
    assignPlatformBillingAddon: createSupabasePlatformBillingAddonAssigner(supabase),
    transitionPlatformBillingSubscription: createSupabasePlatformBillingSubscriptionLifecycleAction(supabase),
    readPlatformBillingHistory: createSupabasePlatformBillingHistoryReader(supabase),
    processPlatformBillingExpiry: createSupabasePlatformBillingExpiryProcessor(supabase),
    readPlatformBillingSchools: createSupabasePlatformBillingSchoolReader(supabase),
  } : {}),
  resolveTenantContext: createSupabaseTenantContextResolver(supabase),
  ...(supabase.secretKey ? { hasSubscriptionFeature: createSupabaseSubscriptionFeatureResolver(supabase) } : {}),
  readSchoolProfile: createSupabaseSchoolProfileReader(supabase),
  readSchoolRecords: createSupabaseSchoolRecordsReader(supabase),
  listUserSchools: createSupabaseUserSchoolsReader(supabase),
  issueParentAccessCode: createSupabaseParentAccessCodeIssuer(supabase),
  revokeParentAccessCode: createSupabaseParentAccessCodeRevoker(supabase),
  setParentPin: createSupabaseParentPinSetter(supabase),
  readFinanceBalances: createSupabaseFinanceBalanceReader(supabase),
  createFinanceInvoiceDraft: createSupabaseFinanceInvoiceDraftCreator(supabase),
  issueFinanceInvoice: createSupabaseFinanceInvoiceIssuer(supabase),
  recordFinancePayment: createSupabaseFinancePaymentRecorder(supabase),
  readFinanceCatalog: createSupabaseFinanceCatalogReader(supabase),
  createFinanceCategory: createSupabaseFinanceCategoryCreator(supabase),
  createFinanceStructure: createSupabaseFinanceStructureCreator(supabase),
  readFinanceAdjustments: createSupabaseFinanceAdjustmentReader(supabase),
  createFinanceAdjustment: createSupabaseFinanceAdjustmentCreator(supabase),
  reviewFinanceAdjustment: createSupabaseFinanceAdjustmentReviewer(supabase),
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
