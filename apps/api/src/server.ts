import { buildApp } from "./app.js";
import { readConfig } from "./config.js";
import {
  createSupabaseAuthenticationAdapter,
  createSupabaseSchoolProfileReader,
  createSupabaseSchoolRecordsReader,
  createSupabaseUserSchoolsReader,
  createSupabaseTenantContextResolver,
  createSupabaseParentAccessCodeIssuer,
  createSupabaseParentAccessCodeRevoker,
  createSupabaseParentAccessVerifier,
  createSupabaseParentPortalSessionReader,
  createSupabaseParentPortalSessionRevoker,
  createSupabaseFinanceBalanceReader,
  createSupabaseFinanceInvoiceDraftCreator,
  createSupabaseFinanceInvoiceIssuer,
  createSupabaseFinancePaymentRecorder,\n  createSupabaseFinanceCatalogReader,\n  createSupabaseFinanceCategoryCreator,\n  createSupabaseFinanceStructureCreator,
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
  resolveTenantContext: createSupabaseTenantContextResolver(supabase),
  readSchoolProfile: createSupabaseSchoolProfileReader(supabase),
  readSchoolRecords: createSupabaseSchoolRecordsReader(supabase),
  listUserSchools: createSupabaseUserSchoolsReader(supabase),
  issueParentAccessCode: createSupabaseParentAccessCodeIssuer(supabase),
  revokeParentAccessCode: createSupabaseParentAccessCodeRevoker(supabase),
  readFinanceBalances: createSupabaseFinanceBalanceReader(supabase),
  createFinanceInvoiceDraft: createSupabaseFinanceInvoiceDraftCreator(supabase),
  issueFinanceInvoice: createSupabaseFinanceInvoiceIssuer(supabase),
  recordFinancePayment: createSupabaseFinancePaymentRecorder(supabase),\n  readFinanceCatalog: createSupabaseFinanceCatalogReader(supabase),\n  createFinanceCategory: createSupabaseFinanceCategoryCreator(supabase),\n  createFinanceStructure: createSupabaseFinanceStructureCreator(supabase),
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
