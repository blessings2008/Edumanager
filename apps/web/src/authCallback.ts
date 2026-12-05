export type AuthCallbackMode = "invite" | "recovery";

type AuthCallbackLocation = Pick<Location, "pathname" | "search" | "hash">;

export function getAuthCallbackMode(location: AuthCallbackLocation): AuthCallbackMode | null {
  const path = location.pathname.replace(/\\/+$/, "").toLowerCase();
  if (path.endsWith("/auth/accept-invite") || path.endsWith("/accept-invite")) return "invite";
  if (path.endsWith("/auth/reset-password") || path.endsWith("/reset-password")) return "recovery";

  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const callbackType = (query.get("type") || hash.get("type") || "").toLowerCase();

  if (callbackType === "invite" || callbackType === "signup") return "invite";
  if (callbackType === "recovery") return "recovery";
  return null;
}
