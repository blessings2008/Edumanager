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
  createSupabaseParentPortalSessionRevoker,\n  createSupabaseFinanceBalanceReader,\n  createSupabaseFinanceInvoiceDraftCreator,\n  createSupabaseFinanceInvoiceIssuer,\n  createSupabaseFinancePaymentRecorder,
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
  revokeParentAccessCode: createSupabaseParentAccessCodeRevoker(supabase),\n  readFinanceBalances: createSupabaseFinanceBalanceReader(supabase),\n  createFinanceInvoiceDraft: createSupabaseFinanceInvoiceDraftCreator(supabase),\n  issueFinanceInvoice: createSupabaseFinanceInvoiceIssuer(supabase),\n  recordFinancePayment: createSupabaseFinancePaymentRecorder(supabase),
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
