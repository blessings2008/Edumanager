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
} from "./persistence/supabase-adapters.js";

const config = readConfig();
const supabase = config.supabaseUrl && config.supabasePublishableKey
  ? {
      url: config.supabaseUrl,
      publishableKey: config.supabasePublishableKey,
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
} : {});

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
