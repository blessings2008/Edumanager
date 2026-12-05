# EduManager authentication callback setup

The web client uses Supabase Auth with the PKCE flow. The deployed web origin must be allowlisted in Supabase, and invitation and recovery links must return to the matching application routes.

## Supabase Auth URL configuration

In the Supabase project, open **Authentication → URL Configuration**:

- Set **Site URL** to the deployed EduManager web origin, for example `https://edumanager-web-mvtd.onrender.com`.
- Add the deployed origin and these routes to **Redirect URLs**:
  - `https://edumanager-web-mvtd.onrender.com/auth/accept-invite`
  - `https://edumanager-web-mvtd.onrender.com/auth/reset-password`
- Do not use localhost for production email redirects.

For another deployment hostname, add the equivalent routes for that exact hostname.

## Invitation links

The invitation's redirect target must be `/auth/accept-invite`. When an invitation is created through an Auth API, pass that full URL as its `redirectTo` option. When using the Supabase Dashboard, select the same URL in the invite's redirect URL field if available. If the dashboard flow does not expose a redirect field, configure the invitation email/template flow to return to this route.

The client recognises this route and invitation callback types, then presents the password-creation form after Supabase has established the PKCE session.

## Password recovery

The app requests password recovery with `/auth/reset-password` as its redirect target. The client recognises Supabase's `PASSWORD_RECOVERY` event and displays the same secure password form.

## Important boundaries

- A successful invitation or password change authenticates an identity; it does not create a school, membership, staff role, or administrator privilege.
- The API and database must independently verify identity and active school membership before exposing school data.
- Never place a service-role key or other server secret in the web environment.
- An invitation or recovery link is single-use and time-limited. If it expires, request a fresh link after the redirect configuration is corrected.

This document describes frontend callback routing and dashboard configuration. It does not claim that the production Auth settings have been changed or that a live invitation has been end-to-end tested.
