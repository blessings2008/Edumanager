export type AuthCallbackMode = "invite" | "recovery" | "error";

type AuthCallbackLocation = Pick<Location, "pathname" | "search" | "hash">;

export function getAuthCallbackMode(location: AuthCallbackLocation): AuthCallbackMode | null {
  const path = location.pathname.replace(/\/+$/, "").toLowerCase();
  if (path.endsWith("/auth/accept-invite") || path.endsWith("/accept-invite")) return "invite";
  if (path.endsWith("/auth/reset-password") || path.endsWith("/reset-password")) return "recovery";

  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  // Surface Supabase callback failures instead of silently falling through to sign-in.\n  if (query.has("error") || query.has("error_code") || hash.has("error") || hash.has("error_code")) return "error";\n\n  const callbackType = (query.get("type") || hash.get("type") || "").toLowerCase();

  if (callbackType === "invite" || callbackType === "signup") return "invite";
  if (callbackType === "recovery") return "recovery";

  // Supabase Dashboard invitations may fall back to the configured Site URL
  // and return a PKCE ?code=... without a callback type. Recovery links use
  // the dedicated reset route above, so a root-level PKCE callback is treated
  // as invitation acceptance rather than silently rendering the login form.
  if (query.has("code")) return "invite";

  return null;
}
