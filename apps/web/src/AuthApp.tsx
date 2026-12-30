import { lazy, Suspense, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { ArrowRight, BookOpen, Eye, EyeOff, GraduationCap, LockKeyhole, Mail, ShieldCheck, Sparkles } from "lucide-react";
import { supabase } from "./supabase";
import "./auth.css";
const SchoolWorkspace = lazy(() => import("./SchoolWorkspace"));
const FounderControlCentre = lazy(() => import("./FounderControlCentre"));
import { getAuthCallbackMode } from "./authCallback";
import "./workspace-loading.css";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type SchoolMembership = { id: string; name: string; slug: string; schoolIdNumber: string; role: string; countryCode: string; timezone: string; status: string };
type IdentityState =
  | { status: "checking" }
  | { status: "ready"; userId: string; schools: SchoolMembership[] }
  | { status: "unprovisioned" }
  | { status: "error"; message: string };

export default function AuthApp() {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [credentialMode, setCredentialMode] = useState<"invite" | "recovery" | "confirmation" | "error" | null>(() => getAuthCallbackMode(window.location));
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"error" | "success">("error");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [identity, setIdentity] = useState<IdentityState>({ status: "checking" });

  useEffect(() => {
    if (!supabase) {
      setSessionReady(true);
      return;
    }
    let active = true;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setSession(null);
        showError("We couldn't restore your secure session. Please sign in again.");
      } else {
        setSession(data.session);
      }
      setSessionReady(true);
    }).catch(() => {
      if (!active) return;
      setSession(null);
      showError("We couldn't restore your secure session. Please sign in again.");
      setSessionReady(true);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === "PASSWORD_RECOVERY") setCredentialMode("recovery");
      setSession(nextSession);
      setMessage("");
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!session?.access_token || credentialMode) {
      setIdentity({ status: "checking" });
      return;
    }
    let active = true;
    setIdentity({ status: "checking" });

    let timeout: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Workspace loading took too long. Please try again.")), 30000);
    });
    const loadIdentity = (async () => {
      if (!supabase) throw new Error("Secure account setup is unavailable.");
      const { error: profileError } = await supabase.rpc("ensure_current_user_profile");
      if (profileError) {
        if (/invitation-only|invite your email/i.test(profileError.message)) {
          if (active) setIdentity({ status: "unprovisioned" });
          return;
        }
        throw new Error(profileError.message);
      }

      const response = await fetch(`${API_URL}/api/v1/me`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      if (response.status === 401 || response.status === 403) {
        if (active) setIdentity({ status: "unprovisioned" });
        return;
      }
      if (!response.ok) throw new Error("EduManager could not verify your account right now.");
      const body = await response.json() as { userId?: string };
      if (!body.userId) throw new Error("The account verification response was incomplete.");

      const schoolsResponse = await fetch(`${API_URL}/api/v1/me/schools`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      if (!schoolsResponse.ok) throw new Error("Your account is verified, but school memberships could not be loaded.");
      const schoolsBody = await schoolsResponse.json() as { data?: SchoolMembership[] };
      if (!Array.isArray(schoolsBody.data)) throw new Error("The school membership response was incomplete.");
      if (active) setIdentity({ status: "ready", userId: body.userId, schools: schoolsBody.data });
    })();
    void Promise.race([loadIdentity, deadline]).catch((error: unknown) => {
      if (active) setIdentity({ status: "error", message: error instanceof Error ? error.message : "Unable to reach EduManager." });
    }).finally(() => { clearTimeout(timeout); active = false; });

    return () => { active = false; clearTimeout(timeout); };
  }, [session?.access_token, credentialMode, loadAttempt]);
  function showError(value: string) {
    setMessage(value);
    setMessageType("error");
  }

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setMessage("");
    try {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) showError(error.message);
    } catch {
      showError("Sign-in could not reach the authentication service. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    if (password.length < 10) { showError("Choose a password with at least 10 characters."); return; }
    if (fullName.trim().length < 2) { showError("Enter your full name."); return; }
    setBusy(true); setMessage("");
    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(), password,
        options: { data: { full_name: fullName.trim() }, emailRedirectTo: `${window.location.origin}/?auth=signup` },
      });
      if (error) { showError(error.message); return; }
      if (data.session) setMessage("Your account has been created. You can now connect it to an active school.");
      else setMessage("Check your email and confirm your address before signing in.");
      setMessageType("success");
      setAuthMode("signin");
    } catch {
      showError("Account creation could not reach the authentication service. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReset() {
    if (!supabase) return;
    if (!email.trim()) {
      showError("Enter your email address first, then request a password reset.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/?auth=recovery`,
      });
      if (error) showError(error.message);
      else {
        setMessage("If an account exists for this email, a password-reset link will be sent.");
        setMessageType("success");
      }
    } catch {
      showError("The password-reset request could not reach the authentication service. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    if (newPassword.length < 10) {
      showError("Choose a password with at least 10 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      showError("The passwords do not match.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        showError(error.message);
        return;
      }
      setNewPassword("");
      setConfirmPassword("");
      setCredentialMode(null);
      window.history.replaceState({}, document.title, window.location.origin);
      setMessage("Your password has been updated. You can continue to your secure account.");
      setMessageType("success");
    } catch {
      showError("The password could not be updated because the authentication service is unreachable. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    if (!supabase) return;
    setBusy(true);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) showError(error.message);
      else {
        setPassword("");
        setCredentialMode(null);
        window.history.replaceState({}, document.title, window.location.origin);
        setIdentity({ status: "checking" });
      }
    } catch {
      showError("Sign-out could not reach the authentication service. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!sessionReady) return <WorkspaceLoading />;

  if (session && !credentialMode && identity.status === "checking") return <WorkspaceLoading />;

  if (credentialMode === "confirmation") {
    const confirmedByCallback = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("type") === "signup"
      || new URLSearchParams(window.location.search).get("type") === "signup"
      || Boolean(session?.user.email_confirmed_at);
    return (
      <main className="auth-page">
        <section className="auth-card account-card">
          <Brand />
          <div className="pending-icon"><ShieldCheck size={24} /></div>
          <span className="auth-eyebrow">EMAIL CONFIRMATION</span>
          <h1>{confirmedByCallback ? "Your email is confirmed." : "Check your email to confirm your account."}</h1>
          <p className="auth-description">{confirmedByCallback
            ? "Your EduManager email address has been verified. Continue to your account to accept school invitations or connect to an active school."
            : "Open the confirmation link sent to your email address. Once verified, return here to sign in and connect your account to a school."}</p>
          {session
            ? <button className="auth-button" onClick={() => { setCredentialMode(null); window.history.replaceState({}, document.title, window.location.origin); }}>Continue to EduManager <ArrowRight size={17} /></button>
            : <button className="auth-button" onClick={() => { setCredentialMode(null); setAuthMode("signin"); window.history.replaceState({}, document.title, window.location.origin); }}>Continue to sign in <ArrowRight size={17} /></button>}
        </section>
      </main>
    );
  }

  if (credentialMode === "error") {
    const callbackError = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("error_description")
      || new URLSearchParams(window.location.search).get("error_description");
    const expired = /expired|invalid|one.time|token not found/i.test(callbackError || "");
    return (
      <main className="auth-page">
        <section className="auth-card account-card">
          <Brand />
          <div className="pending-icon"><LockKeyhole size={24} /></div>
          <span className="auth-eyebrow">SECURE LINK CHECK</span>
          <h1>{expired ? "This link has expired or was already used." : "We couldn't verify this link."}</h1>
          <p className="auth-description">{expired
            ? "This sign-in link can only be used once and is no longer valid. Return to sign in and request a fresh password-reset link when available."
            : "Supabase returned an error while verifying this sign-in link. Return to sign in and try again with a fresh link."}</p>
          <button className="auth-button" onClick={() => { setCredentialMode(null); window.history.replaceState({}, document.title, window.location.origin); }}>Return to sign in <ArrowRight size={17} /></button>
        </section>
      </main>
    );
  }

  if (credentialMode && session) {
    return (
      <main className="auth-page">
        <section className="auth-card account-card">
          <Brand />
          <div className="pending-icon"><LockKeyhole size={24} /></div>
          <span className="auth-eyebrow">{credentialMode === "invite" ? "INVITATION ACCEPTANCE" : "SECURE PASSWORD RESET"}</span>
          <h1>{credentialMode === "invite" ? "Set your EduManager password." : "Choose a new password."}</h1>
          <p className="auth-description">{credentialMode === "invite" ? "Your invitation is verified. Create a password to finish setting up your sign-in. School access will remain restricted until an authorised school membership exists." : "Set a new password for your EduManager account. Use at least 10 characters."}</p>
          {message && <div className={`auth-alert ${messageType === "success" ? "auth-success" : ""}`}>{message}</div>}
          <form onSubmit={handleUpdatePassword}>
            <label htmlFor="new-password">New password</label>
            <div className="auth-input-wrap"><LockKeyhole size={17} /><input id="new-password" type="password" autoComplete="new-password" minLength={10} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></div>
            <label htmlFor="confirm-password">Confirm new password</label>
            <div className="auth-input-wrap"><LockKeyhole size={17} /><input id="confirm-password" type="password" autoComplete="new-password" minLength={10} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></div>
            <button className="auth-button" type="submit" disabled={busy || !supabase}>{busy ? "Updating password…" : "Update password"} <ArrowRight size={17} /></button>
          </form>
          <button className="auth-text-button" onClick={handleSignOut}>Cancel and sign out</button>
        </section>
      </main>
    );
  }

  if (credentialMode && !session) {
    return (
      <main className="auth-page">
        <section className="auth-card account-card">
          <Brand />
          <div className="pending-icon"><LockKeyhole size={24} /></div>
          <span className="auth-eyebrow">SECURE LINK CHECK</span>
          <h1>This link could not be verified.</h1>
          <p className="auth-description">The invitation or password-reset link may have expired, already been used, or returned without a valid session. Request a fresh link and open it in the same browser where EduManager is loaded.</p>
          <button className="auth-button" onClick={() => { setCredentialMode(null); window.history.replaceState({}, document.title, window.location.origin); }}>Return to sign in <ArrowRight size={17} /></button>
        </section>
      </main>
    );
  }

  if (session && identity.status === "ready") {
    // Founder identity stays outside ordinary school UI by default; workspace access is explicitly entered.
    if (session.user.id === "0f010e28-cfeb-4bef-845c-fc548dc07167" && new URLSearchParams(window.location.search).get("workspace") !== "school") {
      return <Suspense fallback={<WorkspaceLoading />}><FounderControlCentre session={session} schools={identity.schools} onSignOut={handleSignOut} signingOut={busy} /></Suspense>;
    }
    return <Suspense fallback={<WorkspaceLoading />}><SchoolWorkspace session={session} schools={identity.schools} onSignOut={handleSignOut} signingOut={busy} /></Suspense>;
  }

  if (session && identity.status === "unprovisioned") {
    return (
      <main className="auth-page">
        <section className="auth-card account-card">
          <Brand />
          <div className="pending-icon"><LockKeyhole size={24} /></div>
          <span className="auth-eyebrow">ACCOUNT SETUP</span>
          <h1>Your sign-in is valid.</h1>
          <p className="auth-description">This email is not yet linked to an active EduManager user profile. The secure account-to-school setup must be completed before any school information can be opened.</p>
          <div className="identity-row"><span>Signed in as</span><strong>{session.user.email}</strong></div>
          <div className="setup-note"><ShieldCheck size={18} /><span>No school data has been exposed. You can safely sign out while account provisioning is completed.</span></div>
          <button className="auth-button secondary-auth-button" onClick={handleSignOut} disabled={busy}>{busy ? "Signing out…" : "Sign out"}</button>
        </section>
      </main>
    );
  }

  if (session && identity.status === "error") {
    return (
      <main className="auth-page">
        <section className="auth-card account-card">
          <Brand />
          <div className="pending-icon"><LockKeyhole size={24} /></div>
          <span className="auth-eyebrow">SECURE CONNECTION</span>
          <h1>We couldn't verify your workspace.</h1>
          <p className="auth-description">{identity.message}</p>
          <button className="auth-button" onClick={() => { setIdentity({ status: "checking" }); setLoadAttempt(n => n + 1); }}>Try again <ArrowRight size={17} /></button>
          <button className="auth-text-button" onClick={handleSignOut}>Sign out</button>
        </section>
      </main>
    );
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="auth-visual">
          <Brand />
          <div className="visual-copy">
            <span className="visual-kicker"><Sparkles size={14} /> BUILT FOR MALAWIAN SCHOOLS</span>
            <h1>One school.<br />One clear picture.</h1>
            <p>Bring your school's people, learning and daily operations together in one secure workspace.</p>
          </div>
          <div className="visual-bottom"><span><ShieldCheck size={15} /> Secure by design</span><span><BookOpen size={15} /> School-first tools</span></div>
        </div>
        <div className="auth-form-panel">
          <div className="mobile-brand"><Brand /></div>
          <span className="auth-eyebrow">{authMode === "signin" ? "WELCOME TO EDUMANAGER" : "CREATE YOUR ACCOUNT"}</span>
          <h2>{authMode === "signin" ? "Sign in to EduManager" : "Create your EduManager account"}</h2>
          <p className="auth-description">{authMode === "signin" ? "Sign in to continue. Your school access is managed separately from your account." : "Anyone can create an EduManager account. You will only access school information after joining an active school."}</p>
          {!supabase && <div className="auth-alert">Authentication is not configured. Add the VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY environment variables to the web service.</div>}
          {message && <div className={`auth-alert ${messageType === "success" ? "auth-success" : ""}`}>{message}</div>}
          <form onSubmit={authMode === "signin" ? handleSignIn : handleSignUp}>
            {authMode === "signup" && <><label htmlFor="full-name">Full name</label><div className="auth-input-wrap"><Mail size={17} /><input id="full-name" type="text" autoComplete="name" value={fullName} onChange={(event) => setFullName(event.target.value)} placeholder="Your full name" required maxLength={120} /></div></>}
            <label htmlFor="email">Email address</label>
            <div className="auth-input-wrap"><Mail size={17} /><input id="email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@school.mw" required /></div>
            <div className="password-label"><label htmlFor="password">Password</label>{authMode === "signin" && <button type="button" className="auth-text-button" onClick={handleReset} disabled={busy}>Forgot password?</button>}</div>
            <div className="auth-input-wrap"><LockKeyhole size={17} /><input id="password" type={showPassword ? "text" : "password"} autoComplete={authMode === "signin" ? "current-password" : "new-password"} minLength={authMode === "signup" ? 10 : undefined} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" required /><button className="password-toggle" type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
            <button className="auth-button" type="submit" disabled={busy || !supabase}>{busy ? (authMode === "signin" ? "Signing in…" : "Creating account…") : (authMode === "signin" ? "Sign in" : "Create account")} <ArrowRight size={17} /></button>
          </form>
          <p className="auth-footnote"><ShieldCheck size={14} /> {authMode === "signin" ? "School access is only granted by active school membership." : "A verified email is required. Creating an account does not grant school access."}</p>
          <button type="button" className="auth-switch" onClick={() => { setAuthMode(authMode === "signin" ? "signup" : "signin"); setMessage(""); setPassword(""); }}>{authMode === "signin" ? "New to EduManager? Create an account" : "Already have an account? Sign in"}</button>
          {authMode === "signin" && <a className="auth-parent-prompt" href="/?portal=parent"><span>Parent or guardian?</span><strong>Open the parent portal →</strong></a>}
        </div>
      </section>
      <footer className="auth-footer">© 2026 EduManager <span>·</span> A Tambala Technologies product <span>·</span> <a className="auth-parent-link" href="/?portal=parent">Parent Portal</a></footer>
    </main>
  );
}

function Brand() {
  return <div className="auth-brand"><span className="auth-brand-mark"><GraduationCap size={22} /></span><span>edu<strong>manager</strong></span></div>;
}

function WorkspaceLoading() {
  return <main className="workspace-loading" role="status" aria-live="polite" aria-busy="true">
    <div className="workspace-loading-mark" aria-hidden="true"><GraduationCap size={38} strokeWidth={1.8} /></div>
    <strong>edu<span>manager</span></strong>
    <p>Loading your workspace…</p>
  </main>;
}
