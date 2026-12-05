export type AuthCallbackMode = "invite" | "recovery" | "confirmation" | "error";

type AuthCallbackLocation = Pick<Location, "pathname" | "search" | "hash">;

export function getAuthCallbackMode(location: AuthCallbackLocation): AuthCallbackMode | null {
  const path = location.pathname.replace(/\/+$/, "").toLowerCase();
  if (path.endsWith("/auth/accept-invite") || path.endsWith("/accept-invite")) return "invite";
  if (path.endsWith("/auth/reset-password") || path.endsWith("/reset-password")) return "recovery";

  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  // Surface Supabase callback failures instead of silently falling through to sign-in.
  if (query.has("error") || query.has("error_code") || hash.has("error") || hash.has("error_code")) return "error";

  // Password recovery uses the site root so static hosting never has to resolve
  // a nested route. Supabase's PKCE code can coexist with this marker.
  if (query.get("auth")?.toLowerCase() === "recovery") return "recovery";
  if (query.get("auth")?.toLowerCase() === "signup") return "confirmation";

  const callbackType = (query.get("type") || hash.get("type") || "").toLowerCase();

  if (callbackType === "invite") return "invite";
  // Public self-registration already collected a password; after email confirmation
  // continue into the normal authenticated account flow instead of asking again.
  if (callbackType === "signup") return "confirmation";
  if (callbackType === "recovery") return "recovery";

  // Supabase Dashboard invitations may fall back to the configured Site URL
  // and return a PKCE ?code=... without a callback type. Recovery links use
  // the explicit auth=recovery marker above.
  if (query.has("code")) return "invite";

  return null;
}
