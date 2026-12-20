// ============================================================
// TabiNote 2.0 — 主程式入口、認證流程、主題、PWA 與模組路由
// ============================================================

import { APP_CONFIG, isSupabaseConfigured } from "./config.js";
import {
  getSupabase,
  signInWithGoogle,
  signInWithEmail,
  signUpWithEmail,
  sendPasswordResetEmail,
  updatePassword,
  signOut,
  invokeEdgeFunction
} from "./supabase-client.js";
import { store } from "./store.js";

// 動態模組快取（未上傳的模組會顯示友善提示，不影響系統啟動）
const moduleCache = new Map();
let deferredPwaPrompt = null;
let lastRenderedTripKey = "";

// ============================================================
// 共用 UI 工具（傳遞給各功能模組使用）
// ============================================================
export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function toast(message, type = "info", duration = 3600) {
  const root = document.getElementById("toast-container");
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast ${type === "ok" ? "toast-ok" : type === "error" ? "toast-error" : type === "warn" ? "toast-warn" : ""}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.2s ease";
    setTimeout(() => el.remove(), 220);
  }, duration);
}

export function closeModal() {
  const root = document.getElementById("modal-root");
  if (root) root.innerHTML = "";
}

export function openModal({ title, contentHtml, size = "md", onMount = null }) {
  const root = document.getElementById("modal-root");
  if (!root) return;

  root.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop>
      <div class="modal-panel ${size === "lg" ? "modal-lg" : ""}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="modal-header">
          <h3>${escapeHtml(title)}</h3>
          <button type="button" class="icon-btn" data-close-modal aria-label="關閉視窗">✕</button>
        </div>
        <div class="modal-body">${contentHtml}</div>
      </div>
    </div>
  `;

  const backdrop = root.querySelector("[data-modal-backdrop]");
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeModal();
  });
  root.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", closeModal);
  });

  if (typeof onMount === "function") {
    onMount(root.querySelector(".modal-panel"));
  }
}

export function confirmDialog({ title, message, confirmText = "確認", danger = false }) {
  return new Promise((resolve) => {
    openModal({
      title,
      contentHtml: `
        <p style="margin:0 0 12px;color:var(--ink-secondary);">${escapeHtml(message)}</p>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-cancel>取消</button>
          <button type="button" class="btn ${danger ? "btn-danger" : "btn-primary"}" data-confirm>${escapeHtml(confirmText)}</button>
        </div>
      `,
      onMount(panel) {
        panel.querySelector("[data-cancel]")?.addEventListener("click", () => {
          closeModal();
          resolve(false);
        });
        panel.querySelector("[data-confirm]")?.addEventListener("click", () => {
          closeModal();
          resolve(true);
        });
      }
    });
  });
}

// 傳給所有功能模組的標準上下文
const moduleContext = {
  store,
  config: APP_CONFIG,
  getSupabase,
  invokeEdgeFunction,
  ui: {
    escapeHtml,
    toast,
    openModal,
    closeModal,
    confirmDialog
  }
};

// ============================================================
// 主題系統（淺色 / 跟隨系統 / 深色）
// ============================================================
const THEME_KEY = "tabinote_v2_theme";
const mediaDark = window.matchMedia("(prefers-color-scheme: dark)");

function getSavedThemePref() {
  return localStorage.getItem(THEME_KEY) || "system";
}

function applyTheme(pref = getSavedThemePref()) {
  const effective = pref === "system" ? (mediaDark.matches ? "dark" : "light") : pref;
  document.documentElement.dataset.theme = effective;

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", effective === "dark" ? "#131B18" : "#234B3B");
  }

  document.querySelectorAll("[data-theme-icon]").forEach((el) => {
    el.textContent = effective === "dark" ? "☀️" : "🌙";
  });

  document.querySelectorAll("[data-set-theme]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.setTheme === pref);
  });
}

function setThemePreference(pref) {
  localStorage.setItem(THEME_KEY, pref);
  applyTheme(pref);
}

function cycleTheme() {
  const current = document.documentElement.dataset.theme;
  setThemePreference(current === "dark" ? "light" : "dark");
}

mediaDark.addEventListener("change", () => {
  if (getSavedThemePref() === "system") applyTheme("system");
});

// ============================================================
// PWA 註冊與選用安裝提示（不強制鎖畫面）
// ============================================================
function initPwa() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => {
          reg.addEventListener("updatefound", () => {
            const newWorker = reg.installing;
            newWorker?.addEventListener("statechange", () => {
              if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                toast("TabiNote 2.0 有新版本可用，重新整理即可更新。", "info", 5000);
              }
            });
          });
        })
        .catch((err) => console.warn("[SW 註冊失敗]", err));
    });
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPwaPrompt = e;
    document.getElementById("auth-pwa-install")?.classList.remove("hidden");
    document.getElementById("sidebar-pwa-btn")?.classList.remove("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredPwaPrompt = null;
    document.getElementById("auth-pwa-install")?.classList.add("hidden");
    document.getElementById("sidebar-pwa-btn")?.classList.add("hidden");
    toast("已將 TabiNote 安裝至主畫面！", "ok");
  });
}

async function triggerPwaInstall() {
  if (!deferredPwaPrompt) {
    toast("iOS Safari 請點選底部分享圖示 ➔「加入主畫面」即可安裝。", "info", 5000);
    return;
  }
  deferredPwaPrompt.prompt();
  const choice = await deferredPwaPrompt.userChoice;
  if (choice?.outcome === "accepted") {
    deferredPwaPrompt = null;
  }
}

// ============================================================
// 認證畫面互動（Google / Email 登入、註冊、忘記密碼、密碼重設）
// ============================================================
function showAuthMessage(text, kind = "info") {
  const el = document.getElementById("auth-message");
  if (!el) return;
  if (!text) {
    el.className = "callout hidden";
    el.textContent = "";
    return;
  }
  el.className = `callout callout-${kind}`;
  el.textContent = text;
}

function switchAuthTab(tab) {
  showAuthMessage("");
  document.querySelectorAll(".auth-tab").forEach((btn) => {
    const active = btn.dataset.authTab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  document.getElementById("form-login")?.classList.toggle("hidden", tab !== "login");
  document.getElementById("form-signup")?.classList.toggle("hidden", tab !== "signup");
  document.getElementById("form-forgot")?.classList.toggle("hidden", tab !== "forgot");
  document.getElementById("form-reset-password")?.classList.toggle("hidden", tab !== "reset");
}

function bindAuthEvents() {
  document.querySelectorAll(".auth-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchAuthTab(btn.dataset.authTab));
  });

  document.getElementById("btn-google-login")?.addEventListener("click", async () => {
    try {
      showAuthMessage("");
      await signInWithGoogle();
    } catch (err) {
      showAuthMessage(err.message || "Google 登入失敗", "danger");
    }
  });

  document.getElementById("form-login")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector('button[type="submit"]');
    try {
      btn.disabled = true;
      showAuthMessage("");
      await signInWithEmail(form.email.value, form.password.value);
    } catch (err) {
      showAuthMessage(translateAuthError(err.message), "danger");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("form-signup")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector('button[type="submit"]');
    try {
      btn.disabled = true;
      showAuthMessage("");
      const data = await signUpWithEmail({
        email: form.email.value,
        password: form.password.value,
        displayName: form.display_name.value
      });
      if (data?.user && !data?.session) {
        showAuthMessage("註冊成功！請至信箱點擊驗證連結後再回來登入。", "ok");
        form.reset();
      } else {
        toast("註冊並登入成功！", "ok");
      }
    } catch (err) {
      showAuthMessage(translateAuthError(err.message), "danger");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("form-forgot")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector('button[type="submit"]');
    try {
      btn.disabled = true;
      showAuthMessage("");
      await sendPasswordResetEmail(form.email.value);
      showAuthMessage("重設密碼連結已寄出，請至信箱查收並點擊連結。", "ok");
    } catch (err) {
      showAuthMessage(translateAuthError(err.message), "danger");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("form-reset-password")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector('button[type="submit"]');
    try {
      btn.disabled = true;
      await updatePassword(form.new_password.value);
      toast("密碼已更新成功！", "ok");
      showAuthMessage("");
      form.reset();
      document.getElementById("auth-view")?.classList.add("hidden");
      document.getElementById("app-shell")?.classList.remove("hidden");
    } catch (err) {
      showAuthMessage(translateAuthError(err.message), "danger");
    } finally {
      btn.disabled = false;
    }
  });
}

function translateAuthError(msg = "") {
  const s = String(msg).toLowerCase();
  if (s.includes("invalid login credentials")) return "Email 或密碼不正確，請重新確認。";
  if (s.includes("email not confirmed")) return "信箱尚未驗證，請先到收件匣點擊驗證連結。";
  if (s.includes("user already registered")) return "此 Email 已經註冊過，請直接切換至登入分頁。";
  if (s.includes("password should be at least")) return "密碼長度至少需要 6 個字元。";
  return msg || "驗證過程發生錯誤，請稍後再試。";
}

// ============================================================
// 內建核心彈窗：建立旅程 / 旅程設定 / 加入邀請碼 / 手帳本管理
// ============================================================
function openCreateTripModal() {
  try {
    store.assertOnline("建立新旅程");
  } catch (err) {
    toast(err.message, "warn");
    return;
  }

  const currencyOptions = APP_CONFIG.SUPPORTED_CURRENCIES.map(
    (c) => `<option value="${c.code}" ${c.code === APP_CONFIG.DEFAULT_CURRENCY ? "selected" : ""}>${c.code}（${c.name} ${c.symbol}）</option>`
  ).join("");

  const notebookOptions = [
    `<option value="">未分類</option>`,
    ...store.state.notebooks.map(
      (n) => `<option value="${escapeHtml(n.id)}" ${n.id === store.state.activeNotebookId ? "selected" : ""}>${escapeHtml(n.title)}</option>`
    )
  ].join("");

  openModal({
    title: "建立新旅程",
    contentHtml: `
      <form id="modal-form-create-trip">
        <div class="field">
          <label>旅程名稱 *</label>
          <input name="title" class="input" placeholder="例如：2026 東京鎌倉慢旅" required maxlength="80">
        </div>
        <div class="grid-2">
          <div class="field">
            <label>主要目的地城市（天氣預報用）</label>
            <input name="destination_city" class="input" placeholder="例如：Tokyo / 京都 / 釜山">
          </div>
          <div class="field">
            <label>所屬手帳本</label>
            <select name="notebook_id" class="select">${notebookOptions}</select>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>出發日期</label>
            <input name="start_date" type="date" class="input">
          </div>
          <div class="field">
            <label>回程日期</label>
            <input name="end_date" type="date" class="input">
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>結算主幣別</label>
            <select name="base_currency" class="select">${currencyOptions}</select>
          </div>
          <div class="field">
            <label>總預算上限（選填）</label>
            <input name="budget_limit" type="number" min="0" step="any" class="input" placeholder="例如：50000">
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
          <button type="submit" class="btn btn-primary">建立旅程</button>
        </div>
      </form>
    `,
    onMount(panel) {
      const form = panel.querySelector("#modal-form-create-trip");
      form?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button[type="submit"]');
        try {
          btn.disabled = true;
          btn.textContent = "建立中...";
          await store.createTrip({
            title: form.title.value,
            destination_city: form.destination_city.value,
            notebook_id: form.notebook_id.value || null,
            start_date: form.start_date.value || null,
            end_date: form.end_date.value || null,
            base_currency: form.base_currency.value,
            budget_limit: form.budget_limit.value
          });
          closeModal();
          toast("新旅程建立完成！", "ok");
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "建立旅程";
        }
      });
    }
  });
}

function openTripSettingsModal() {
  const trip = store.state.activeTrip;
  if (!trip) {
    toast("請先選擇一趟旅程", "warn");
    return;
  }

  const canEdit = store.canManageTrip();
  const isOwner = store.isOwner();
  const currentNbId = trip.notebook_id || store.state.tripNotebookMap[trip.id] || "";

  const currencyOptions = APP_CONFIG.SUPPORTED_CURRENCIES.map(
    (c) => `<option value="${c.code}" ${c.code === trip.base_currency ? "selected" : ""}>${c.code}（${c.name}）</option>`
  ).join("");

  const notebookOptions = [
    `<option value="">未分類</option>`,
    ...store.state.notebooks.map(
      (n) => `<option value="${escapeHtml(n.id)}" ${n.id === currentNbId ? "selected" : ""}>${escapeHtml(n.title)}</option>`
    )
  ].join("");

  openModal({
    title: "旅程設定",
    contentHtml: `
      ${!canEdit ? `<div class="callout callout-info">你目前為 Member 權限，僅 Owner / Admin 可編輯旅程主設定。</div>` : ""}
      <form id="modal-form-trip-settings">
        <div class="field">
          <label>旅程名稱</label>
          <input name="title" class="input" value="${escapeHtml(trip.title)}" required ${canEdit ? "" : "disabled"}>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>目的地城市</label>
            <input name="destination_city" class="input" value="${escapeHtml(trip.destination_city || "")}" ${canEdit ? "" : "disabled"}>
          </div>
          <div class="field">
            <label>所屬手帳本</label>
            <select name="notebook_id" class="select">${notebookOptions}</select>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>出發日期</label>
            <input name="start_date" type="date" class="input" value="${escapeHtml(trip.start_date || "")}" ${canEdit ? "" : "disabled"}>
          </div>
          <div class="field">
            <label>回程日期</label>
            <input name="end_date" type="date" class="input" value="${escapeHtml(trip.end_date || "")}" ${canEdit ? "" : "disabled"}>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>主幣別</label>
            <select name="base_currency" class="select" ${canEdit ? "" : "disabled"}>${currencyOptions}</select>
          </div>
          <div class="field">
            <label>預算上限</label>
            <input name="budget_limit" type="number" min="0" step="any" class="input" value="${trip.budget_limit ?? ""}" ${canEdit ? "" : "disabled"}>
          </div>
        </div>
        <div class="modal-footer" style="justify-content:space-between;">
          <div>
            ${isOwner ? `<button type="button" class="btn btn-danger btn-sm" id="btn-trash-trip">🗑️ 移至垃圾桶</button>` : ""}
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-ghost" data-close-modal>關閉</button>
            ${canEdit ? `<button type="submit" class="btn btn-primary">儲存設定</button>` : `<button type="button" class="btn btn-primary" id="btn-save-nb-only">儲存手帳分類</button>`}
          </div>
        </div>
      </form>
    `,
    onMount(panel) {
      panel.querySelector("#btn-save-nb-only")?.addEventListener("click", () => {
        const nbId = panel.querySelector('select[name="notebook_id"]')?.value || "";
        store.assignTripToNotebook(trip.id, nbId);
        closeModal();
        toast("已更新手帳本分類", "ok");
      });

      panel.querySelector("#modal-form-trip-settings")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!canEdit) return;
        const form = e.currentTarget;
        const btn = form.querySelector('button[type="submit"]');
        try {
          btn.disabled = true;
          await store.updateTrip(trip.id, {
            title: form.title.value,
            destination_city: form.destination_city.value,
            notebook_id: form.notebook_id.value,
            start_date: form.start_date.value || null,
            end_date: form.end_date.value || null,
            base_currency: form.base_currency.value,
            budget_limit: form.budget_limit.value
          });
          closeModal();
          toast("旅程設定已更新", "ok");
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });

      panel.querySelector("#btn-trash-trip")?.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: "確定要將此旅程移至垃圾桶？",
          message: `《${trip.title}》將保留在垃圾桶 30 天，期間內皆可還原，超過 30 天將由系統自動永久清除。`,
          confirmText: "移至垃圾桶",
          danger: true
        });
        if (!ok) return;
        try {
          await store.softDeleteTrip(trip.id);
          toast("已將旅程移至 30 天垃圾桶", "ok");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    }
  });
}

function openJoinInviteModal(prefill = "") {
  openModal({
    title: "輸入邀請碼加入旅程",
    contentHtml: `
      <form id="modal-form-join-invite">
        <div class="field">
          <label>8 碼旅程邀請碼</label>
          <input name="code" class="input" value="${escapeHtml(prefill)}" placeholder="例如：AB34CD56" required style="text-transform:uppercase;letter-spacing:3px;font-weight:700;">
        </div>
        <p class="text-xs text-muted">若為 Email 專屬邀請，請確認你目前登入的帳號信箱與受邀信箱相同。</p>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
          <button type="submit" class="btn btn-primary">加入旅程</button>
        </div>
      </form>
    `,
    onMount(panel) {
      const form = panel.querySelector("#modal-form-join-invite");
      form?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button[type="submit"]');
        try {
          btn.disabled = true;
          btn.textContent = "驗證中...";
          const res = await store.acceptInviteCode(form.code.value);
          closeModal();
          toast(
            res?.already_member
              ? `你已經是《${res.trip_title}》的成員，已為你切換至此旅程。`
              : `成功加入《${res.trip_title}》！`,
            "ok"
          );
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "加入旅程";
        }
      });
    }
  });
}

function openNotebookManagerModal() {
  const renderList = () => {
    if (!store.state.notebooks.length) {
      return `<p class="text-sm text-muted">尚未建立任何手帳本，你可以依年份或地區分類旅程（例如：2026 日本、歐洲旅行）。</p>`;
    }
    return store.state.notebooks
      .map(
        (nb) => `
        <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border:1px solid var(--border-subtle);border-radius:10px;margin-bottom:8px;">
          <strong>📘 ${escapeHtml(nb.title)}</strong>
          <button type="button" class="btn btn-danger btn-xs" data-del-nb="${escapeHtml(nb.id)}">刪除</button>
        </div>
      `
      )
      .join("");
  };

  openModal({
    title: "管理手帳本分類",
    contentHtml: `
      <form id="modal-form-add-nb" style="display:flex;gap:8px;margin-bottom:16px;">
        <input name="title" class="input" placeholder="輸入新手帳本名稱（如：2026 日本賞楓）" required maxlength="40">
        <button type="submit" class="btn btn-primary">新增</button>
      </form>
      <div id="nb-list-box">${renderList()}</div>
    `,
    onMount(panel) {
      const bindDeletes = () => {
        panel.querySelectorAll("[data-del-nb]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            await store.deleteNotebook(btn.dataset.delNb);
            panel.querySelector("#nb-list-box").innerHTML = renderList();
            bindDeletes();
            toast("已移除手帳本分類（旅程資料不受影響）", "ok");
          });
        });
      };

      bindDeletes();

      panel.querySelector("#modal-form-add-nb")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        try {
          await store.createNotebook(form.title.value);
          form.reset();
          panel.querySelector("#nb-list-box").innerHTML = renderList();
          bindDeletes();
          toast("已新增手帳本", "ok");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    }
  });
}

// ============================================================
// 動態載入功能模組與畫面渲染
// ============================================================
function getModuleSpec(tab) {
  switch (tab) {
    case "itinerary":
      return { path: "./modules/itinerary.js", fn: "renderItinerary", label: "每日行程" };
    case "expenses":
      return { path: "./modules/expenses.js", fn: "renderExpenses", label: "旅費與分帳" };
    case "logistics":
      return { path: "./modules/logistics.js", fn: "renderLogistics", label: "航班・住宿・票券" };
    case "checklist":
      return { path: "./modules/logistics.js", fn: "renderChecklist", label: "行李與待辦" };
    case "collab":
      return { path: "./modules/collab.js", fn: "renderCollab", label: "旅伴與邀請" };
    case "ai":
      return { path: "./modules/ai.js", fn: "renderAiAssistant", label: "AI 行程助手" };
    case "system":
      return { path: "./modules/system.js", fn: "renderSystem", label: "備份與垃圾桶" };
    default:
      return null;
  }
}

async function renderActiveModuleView() {
  const { activeTab, activeTrip } = store.state;
  const emptyEl = document.getElementById("empty-trip-state");
  const allPanels = document.querySelectorAll(".view-panel");

  if (!activeTrip) {
    emptyEl?.classList.remove("hidden");
    allPanels.forEach((p) => p.classList.add("hidden"));
    return;
  }

  emptyEl?.classList.add("hidden");
  allPanels.forEach((p) => {
    p.classList.toggle("hidden", p.id !== `view-${activeTab}`);
  });

  const container = document.getElementById(`view-${activeTab}`);
  const spec = getModuleSpec(activeTab);
  if (!container || !spec) return;

  try {
    let mod = moduleCache.get(spec.path);
    if (!mod) {
      mod = await import(spec.path);
      moduleCache.set(spec.path, mod);
    }
    const renderFn = mod[spec.fn] || mod.default;
    if (typeof renderFn === "function") {
      await renderFn(container, moduleContext);
    }
  } catch (err) {
    console.warn(`[模組載入提示] ${spec.path}`, err);
    container.innerHTML = `
      <div class="card techo-paper" style="text-align:center;padding:36px 20px;">
        <div style="font-size:2rem;margin-bottom:8px;">🧩</div>
        <h3>${escapeHtml(spec.label)}模組尚未上傳</h3>
        <p class="text-sm text-muted" style="margin:8px 0 0;">
          請在 GitHub 儲存庫建立 <code>js/${escapeHtml(spec.path.replace("./", ""))}</code> 後重新整理頁面即可啟用此分頁。
        </p>
      </div>
    `;
  }
}

async function openExportImage() {
  if (!store.state.activeTrip) {
    toast("請先選擇一趟旅程再匯出行程圖", "warn");
    return;
  }
  try {
    let mod = moduleCache.get("./modules/export-image.js");
    if (!mod) {
      mod = await import("./modules/export-image.js");
      moduleCache.set("./modules/export-image.js", mod);
    }
    if (typeof mod.openExportImageModal === "function") {
      await mod.openExportImageModal(moduleContext);
    }
  } catch {
    toast("請先上傳 js/modules/export-image.js 以啟用行程圖片匯出功能。", "warn");
  }
}

// ============================================================
// 外殼狀態同步渲染
// ============================================================
function renderShell(state) {
  // 1. 離線橫幅
  document.getElementById("offline-banner")?.classList.toggle("hidden", state.isOnline);

  // 2. 登入頁邀請碼提示
  const inviteNotice = document.getElementById("auth-invite-notice");
  const inviteCodeEl = document.getElementById("auth-invite-code");
  if (inviteNotice && inviteCodeEl) {
    inviteNotice.classList.toggle("hidden", !state.pendingInviteCode);
    inviteCodeEl.textContent = state.pendingInviteCode;
  }

  if (!state.user) return;

  // 3. 使用者資訊卡
  const name = state.profile?.display_name || state.user.email?.split("@")[0] || "旅伴";
  const email = state.user.email || "";
  const avatarEl = document.getElementById("user-avatar");
  if (avatarEl) {
    if (state.profile?.avatar_url) {
      avatarEl.innerHTML = `<img src="${escapeHtml(state.profile.avatar_url)}" alt="${escapeHtml(name)}">`;
    } else {
      avatarEl.textContent = name.slice(0, 1).toUpperCase();
    }
  }
  const userNameEl = document.getElementById("user-name");
  const userEmailEl = document.getElementById("user-email");
  if (userNameEl) userNameEl.textContent = name;
  if (userEmailEl) userEmailEl.textContent = email;

  // 4. 手帳本下拉選單
  const nbSelect = document.getElementById("select-notebook");
  if (nbSelect) {
    const nbHtml = [
      `<option value="all">📚 全部旅程 (${state.trips.length})</option>`,
      ...state.notebooks.map((nb) => `<option value="${escapeHtml(nb.id)}">📘 ${escapeHtml(nb.title)}</option>`)
    ].join("");
    if (nbSelect.innerHTML !== nbHtml) nbSelect.innerHTML = nbHtml;
    nbSelect.value = state.activeNotebookId;
  }

  // 5. 旅程下拉選單
  const visibleTrips = store.getTripsByNotebook();
  const tripSelect = document.getElementById("select-trip");
  if (tripSelect) {
    const tripHtml = visibleTrips.length
      ? visibleTrips.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.title)}</option>`).join("")
      : `<option value="">（此手帳尚無旅程）</option>`;
    if (tripSelect.innerHTML !== tripHtml) tripSelect.innerHTML = tripHtml;
    tripSelect.value = state.activeTripId || "";
  }

  // 6. 導覽列選中狀態
  document.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === state.activeTab);
  });

  // 7. 頂部旅程標頭
  const trip = state.activeTrip;
  const headerTitle = document.getElementById("header-trip-title");
  const mobileTitle = document.getElementById("mobile-trip-title");
  const roleBadge = document.getElementById("header-role-badge");
  const syncPill = document.getElementById("header-sync-status");
  const metaEl = document.getElementById("header-trip-meta");

  if (trip) {
    if (headerTitle) headerTitle.textContent = trip.title;
    if (mobileTitle) mobileTitle.textContent = trip.title;
    if (roleBadge) {
      roleBadge.classList.remove("hidden");
      const roleLabels = { owner: "👑 Owner", admin: "🛡️ Admin", member: "🧳 Member" };
      roleBadge.textContent = roleLabels[state.myRole] || "Member";
    }
    if (metaEl) {
      const parts = [];
      if (trip.destination_city) parts.push(`📍 ${trip.destination_city}`);
      if (trip.start_date || trip.end_date) {
        parts.push(`📅 ${[trip.start_date, trip.end_date].filter(Boolean).join(" ～ ")}`);
      }
      parts.push(`💱 主幣別 ${trip.base_currency || APP_CONFIG.DEFAULT_CURRENCY}`);
      if (trip.budget_limit) parts.push(`💰 預算 ${Number(trip.budget_limit).toLocaleString()}`);
      parts.push(`👥 ${state.tripData.members.filter((m) => m.status === "active").length || 1} 位旅伴`);
      metaEl.textContent = parts.join(" ・ ");
    }
  } else {
    if (headerTitle) headerTitle.textContent = "尚未選擇旅程";
    if (mobileTitle) mobileTitle.textContent = "TabiNote 2.0";
    roleBadge?.classList.add("hidden");
    if (metaEl) metaEl.textContent = "點擊「+ 新旅程」或輸入旅伴邀請碼即可開始規劃";
  }

  if (syncPill) {
    const syncLabels = {
      idle: "☁️ 待命",
      syncing: "🔄 同步中...",
      synced: "☁️ 已同步",
      offline: "📴 離線唯讀",
      error: "⚠️ 同步異常"
    };
    syncPill.textContent = syncLabels[state.syncStatus] || "☁️ 已同步";
  }

  // 8. 視圖更新
  const renderKey = `${state.activeTab}|${state.activeTripId}|${state.lastSyncedAt}|${state.tripData.activeDayId}|${state.isOnline}`;
  if (renderKey !== lastRenderedTripKey) {
    lastRenderedTripKey = renderKey;
    renderActiveModuleView();
  }
}

// ============================================================
// 手機抽屜與全域事件委派
// ============================================================
function openDrawer() {
  document.getElementById("app-sidebar")?.classList.add("open");
  document.getElementById("drawer-backdrop")?.classList.remove("hidden");
}

function closeDrawer() {
  document.getElementById("app-sidebar")?.classList.remove("open");
  document.getElementById("drawer-backdrop")?.classList.add("hidden");
}

function bindGlobalEvents() {
  // 點擊委派
  document.addEventListener("click", async (e) => {
    const navBtn = e.target.closest("[data-nav]");
    if (navBtn) {
      store.setActiveTab(navBtn.dataset.nav);
      closeDrawer();
      return;
    }

    const themeBtn = e.target.closest("[data-set-theme]");
    if (themeBtn) {
      setThemePreference(themeBtn.dataset.setTheme);
      return;
    }

    const actionEl = e.target.closest("[data-action]");
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    if (action === "open-drawer") openDrawer();
    else if (action === "close-drawer") closeDrawer();
    else if (action === "cycle-theme") cycleTheme();
    else if (action === "install-pwa") triggerPwaInstall();
    else if (action === "open-create-trip") {
      closeDrawer();
      openCreateTripModal();
    } else if (action === "open-trip-settings") {
      closeDrawer();
      openTripSettingsModal();
    } else if (action === "open-join-invite") {
      closeDrawer();
      openJoinInviteModal();
    } else if (action === "open-notebook-manager") {
      closeDrawer();
      openNotebookManagerModal();
    } else if (action === "open-export-image") {
      openExportImage();
    } else if (action === "refresh-trip") {
      try {
        await store.refreshActiveTrip();
        toast("已與雲端完成同步", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    } else if (action === "sign-out") {
      const ok = await confirmDialog({
        title: "登出帳號",
        message: "確定要登出 TabiNote 2.0 嗎？本機離線快取將一併清除以保護隱私。",
        confirmText: "登出"
      });
      if (!ok) return;
      try {
        await signOut();
        store.clearAll();
        toast("已安全登出", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    }
  });

  // 手帳本與旅程下拉切換
  document.getElementById("select-notebook")?.addEventListener("change", (e) => {
    store.setActiveNotebookId(e.target.value);
  });

  document.getElementById("select-trip")?.addEventListener("change", async (e) => {
    const tripId = e.target.value;
    if (!tripId) return;
    closeDrawer();
    try {
      await store.selectTrip(tripId, { forceRefresh: true });
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // 按 ESC 關閉彈窗與抽屜
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeModal();
      closeDrawer();
    }
  });
}

// ============================================================
// 啟動主流程
// ============================================================
async function bootstrap() {
  applyTheme();
  initPwa();
  bindAuthEvents();
  bindGlobalEvents();
  store.subscribe(renderShell);

  // 擷取網址邀請碼參數（例如 ?invite=ABCD1234）
  const params = new URLSearchParams(window.location.search);
  const urlInvite = params.get("invite");
  if (urlInvite) {
    store.setPendingInviteCode(urlInvite);
    params.delete("invite");
    const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", cleanUrl);
  }

  if (!isSupabaseConfigured()) {
    document.getElementById("setup-warning")?.classList.remove("hidden");
    return;
  }

  const sb = getSupabase();
  let initializedUserId = null;

  const handleSignedIn = async (user) => {
    document.getElementById("auth-view")?.classList.add("hidden");
    document.getElementById("app-shell")?.classList.remove("hidden");

    if (initializedUserId === user.id) return;
    initializedUserId = user.id;

    try {
      await store.initForUser(user);

      // 若登入前帶有邀請碼，自動協助兌換加入
      if (store.state.pendingInviteCode && store.state.isOnline) {
        const code = store.state.pendingInviteCode;
        try {
          const res = await store.acceptInviteCode(code);
          toast(`已自動加入邀請旅程《${res.trip_title}》！`, "ok", 5000);
        } catch (invErr) {
          toast(`自動加入邀請碼失敗：${invErr.message}`, "warn", 5000);
          store.setPendingInviteCode("");
        }
      }
    } catch (err) {
      toast(err.message || "載入旅程資料失敗", "error");
    }
  };

  const handleSignedOut = () => {
    initializedUserId = null;
    store.clearAll();
    document.getElementById("app-shell")?.classList.add("hidden");
    document.getElementById("auth-view")?.classList.remove("hidden");
    switchAuthTab("login");
  };

  sb.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
      document.getElementById("app-shell")?.classList.add("hidden");
      document.getElementById("auth-view")?.classList.remove("hidden");
      switchAuthTab("reset");
      showAuthMessage("請輸入你的新密碼以完成重設。", "info");
      return;
    }

    if (session?.user) {
      handleSignedIn(session.user);
    } else {
      handleSignedOut();
    }
  });

  // 初始檢查既有登入狀態
  const { data } = await sb.auth.getSession();
  if (data?.session?.user) {
    await handleSignedIn(data.session.user);
  } else {
    handleSignedOut();
  }
}

bootstrap();
