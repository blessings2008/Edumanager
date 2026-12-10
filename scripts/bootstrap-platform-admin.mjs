#!/usr/bin/env node
import process from "node:process";

const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/$/, "");
const secretKey = process.env.SUPABASE_SECRET_KEY;
const userId = process.env.EDUMANAGER_BOOTSTRAP_PLATFORM_ADMIN_USER_ID;
const reason = process.env.EDUMANAGER_BOOTSTRAP_PLATFORM_ADMIN_REASON;

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

if (!supabaseUrl || !secretKey || !userId || !reason) {
  fail("Set SUPABASE_URL, SUPABASE_SECRET_KEY, EDUMANAGER_BOOTSTRAP_PLATFORM_ADMIN_USER_ID and EDUMANAGER_BOOTSTRAP_PLATFORM_ADMIN_REASON.");
} else if (!/^https:\/\//i.test(supabaseUrl) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) || reason.trim().length < 3 || reason.trim().length > 500) {
  fail("The Supabase URL, target application user UUID or bootstrap reason is invalid.");
} else {
  const headers = { apikey: secretKey, Authorization: "Bearer " + secretKey, Accept: "application/json" };
  const request = async (path, init = {}) => {
    const response = await fetch(new URL(path, supabaseUrl), { ...init, headers: { ...headers, ...(init.headers || {}) }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("Supabase returned HTTP " + response.status + " for the bootstrap check.");
    return response.status === 204 ? null : response.json();
  };

  try {
    const targetRows = await request("/rest/v1/users?select=id,status,auth_user_id&id=eq." + encodeURIComponent(userId) + "&limit=2");
    if (!Array.isArray(targetRows) || targetRows.length !== 1 || targetRows[0].status !== "active" || typeof targetRows[0].auth_user_id !== "string") {
      throw new Error("Target must be one existing, active EduManager application user linked to Supabase Auth.");
    }

    const activeAdmins = await request("/rest/v1/platform_administrators?select=user_id&status=eq.active&limit=2");
    if (!Array.isArray(activeAdmins) || activeAdmins.length !== 0) {
      throw new Error("Bootstrap refused: an active platform administrator already exists. Use the audited administrator console instead.");
    }

    const inserted = await request("/rest/v1/platform_administrators", {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: userId,
        status: "active",
        granted_by: null,
        granted_at: new Date().toISOString(),
        revoked_by: null,
        revoked_at: null,
        reason: reason.trim(),
      }),
    });
    if (!Array.isArray(inserted) || inserted.length !== 1 || inserted[0].user_id !== userId || inserted[0].status !== "active") {
      throw new Error("Supabase did not confirm the platform administrator assignment.");
    }
    console.log("Initial platform administrator provisioned. The database audit trigger recorded the bootstrap event.");
    console.log("Target application user ID: " + userId);
  } catch (error) {
    fail(error instanceof Error ? error.message : "Initial platform administrator provisioning failed.");
  }
}
