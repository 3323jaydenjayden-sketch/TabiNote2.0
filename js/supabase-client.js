// ============================================================
// TabiNote 2.0 — Supabase 連線、驗證與 Edge Functions 封裝
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { APP_CONFIG, isSupabaseConfigured } from "./config.js";

let _client = null;

export function getSupabase() {
  if (!isSupabaseConfigured()) return null;
  if (!_client) {
    _client = createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: "tabinote_v2_auth"
      }
    });
  }
  return _client;
}

export function getPublicAppUrl() {
  return `${window.location.origin}${window.location.pathname}`;
}

export async function getSession() {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  return data?.session || null;
}

export async function getCurrentUser() {
  const session = await getSession();
  return session?.user || null;
}

export async function signInWithGoogle() {
  const sb = getSupabase();
  if (!sb) throw new Error("尚未設定 Supabase 連線");
  const { error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: getPublicAppUrl(),
      queryParams: {
        access_type: "offline",
        prompt: "select_account"
      }
    }
  });
  if (error) throw error;
}

export async function signInWithEmail(email, password) {
  const sb = getSupabase();
  if (!sb) throw new Error("尚未設定 Supabase 連線");
  const { data, error } = await sb.auth.signInWithPassword({
    email: String(email || "").trim(),
    password
  });
  if (error) throw error;
  return data;
}

export async function signUpWithEmail({ email, password, displayName }) {
  const sb = getSupabase();
  if (!sb) throw new Error("尚未設定 Supabase 連線");
  const cleanEmail = String(email || "").trim();
  const cleanName = String(displayName || "").trim() || cleanEmail.split("@")[0];

  const { data, error } = await sb.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      emailRedirectTo: getPublicAppUrl(),
      data: {
        display_name: cleanName,
        full_name: cleanName
      }
    }
  });
  if (error) throw error;
  return data;
}

export async function sendPasswordResetEmail(email) {
  const sb = getSupabase();
  if (!sb) throw new Error("尚未設定 Supabase 連線");
  const { error } = await sb.auth.resetPasswordForEmail(String(email || "").trim(), {
    redirectTo: getPublicAppUrl()
  });
  if (error) throw error;
}

export async function updatePassword(newPassword) {
  const sb = getSupabase();
  if (!sb) throw new Error("尚未設定 Supabase 連線");
  const { data, error } = await sb.auth.updateUser({ password: newPassword });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const sb = getSupabase();
  try {
    // 通知 Service Worker 清空個人 API 快取，避免共用裝置殘留資料
    if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: "CLEAR_USER_CACHE" });
    }
  } catch {
    // 忽略 SW 通訊錯誤
  }

  // 清除本機離線旅程快取
  Object.keys(localStorage).forEach((key) => {
    if (key.startsWith("tabinote_v2_cache_") || key === "tabinote_v2_last_trip") {
      localStorage.removeItem(key);
    }
  });

  if (sb) {
    const { error } = await sb.auth.signOut();
    if (error) throw error;
  }
}

export async function ensureUserProfile(user) {
  const sb = getSupabase();
  if (!sb || !user) return null;

  const fallbackName =
    user.user_metadata?.display_name ||
    user.user_metadata?.full_name ||
    user.user_metadata?.name ||
    (user.email ? user.email.split("@")[0] : "旅伴");
  const avatarUrl = user.user_metadata?.avatar_url || user.user_metadata?.picture || null;

  const { data: existing, error: selErr } = await sb
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (!selErr && existing) {
    return existing;
  }

  const { data: upserted, error: upErr } = await sb
    .from("profiles")
    .upsert(
      {
        id: user.id,
        display_name: fallbackName,
        avatar_url: avatarUrl
      },
      { onConflict: "id" }
    )
    .select("*")
    .maybeSingle();

  if (upErr) {
    return { id: user.id, display_name: fallbackName, avatar_url: avatarUrl };
  }
  return upserted;
}

/**
 * 統一呼叫 Supabase Edge Functions（invites / ai-itinerary / backups）
 * 自動附帶使用者最新 JWT 與 Publishable Key，並處理離線與錯誤訊息
 */
export async function invokeEdgeFunction(functionName, payload = {}) {
  if (!navigator.onLine) {
    throw new Error("目前處於離線模式，無法連線後端服務，請於網路恢復後重試。");
  }

  const session = await getSession();
  if (!session?.access_token) {
    throw new Error("登入狀態已過期，請重新登入帳號。");
  }

  const endpoint = `${APP_CONFIG.SUPABASE_URL.replace(/\/$/, "")}/functions/v1/${encodeURIComponent(functionName)}`;

  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
        apikey: APP_CONFIG.SUPABASE_PUBLISHABLE_KEY
      },
      body: JSON.stringify(payload)
    });
  } catch {
    throw new Error("無法連線至後端函式，請檢查網路狀態或確認 Edge Function 已部署。");
  }

  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text || `伺服器回應格式錯誤 (${res.status})` };
  }

  if (!res.ok) {
    throw new Error(json?.error || json?.message || `後端請求失敗 (HTTP ${res.status})`);
  }

  return json;
}
