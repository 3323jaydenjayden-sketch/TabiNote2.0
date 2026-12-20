// ============================================================
// TabiNote 2.0 — 多本手帳／旅程狀態管理、防競態切換與離線快取
// ============================================================

import { APP_CONFIG } from "./config.js";
import { getSupabase, ensureUserProfile, invokeEdgeFunction } from "./supabase-client.js";

const LAST_TRIP_KEY = "tabinote_v2_last_trip";
const LOCAL_NOTEBOOKS_KEY = "tabinote_v2_notebooks";
const LOCAL_TRIP_NB_MAP_KEY = "tabinote_v2_trip_nb_map";
const INVITE_SESSION_KEY = "tabinote_v2_pending_invite";

function emptyTripData() {
  return {
    members: [],
    days: [],
    items: [],
    flights: [],
    hotels: [],
    documents: [],
    expenses: [],
    expenseSplits: [],
    checklist: [],
    activeDayId: null
  };
}

class TabiStore {
  constructor() {
    this.listeners = new Set();
    this._tripLoadSeq = 0;
    this._notebooksInDb = true;

    this.state = {
      user: null,
      profile: null,
      isOnline: navigator.onLine,
      syncStatus: navigator.onLine ? "idle" : "offline",
      lastSyncedAt: null,
      activeTab: "itinerary",

      notebooks: [],
      activeNotebookId: "all",
      tripNotebookMap: this._readJson(LOCAL_TRIP_NB_MAP_KEY, {}),

      trips: [],
      activeTripId: null,
      activeTrip: null,
      myRole: null,
      tripData: emptyTripData(),

      pendingInviteCode: sessionStorage.getItem(INVITE_SESSION_KEY) || ""
    };

    window.addEventListener("online", () => {
      this._setState({ isOnline: true, syncStatus: "idle" });
      if (this.state.user && this.state.activeTripId) {
        this.selectTrip(this.state.activeTripId, { forceRefresh: true }).catch(() => {});
      }
    });

    window.addEventListener("offline", () => {
      this._setState({ isOnline: false, syncStatus: "offline" });
    });
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    for (const fn of this.listeners) {
      try {
        fn(this.state);
      } catch (err) {
        console.error("[TabiStore listener error]", err);
      }
    }
  }

  _setState(patch) {
    this.state = { ...this.state, ...patch };
    this._emit();
  }

  _readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  _writeJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // 忽略本機空間不足
    }
  }

  _tripCacheKey(tripId) {
    const uid = this.state.user?.id || "anon";
    return `tabinote_v2_cache_${uid}_${tripId}`;
  }

  _tripsListCacheKey() {
    const uid = this.state.user?.id || "anon";
    return `tabinote_v2_cache_${uid}_trips_list`;
  }

  assertOnline(actionLabel = "執行此操作") {
    if (!this.state.isOnline) {
      throw new Error(`目前處於離線模式，無法${actionLabel}，請待網路恢復後再試。`);
    }
  }

  canManageTrip() {
    return this.state.myRole === "owner" || this.state.myRole === "admin";
  }

  isOwner() {
    return this.state.myRole === "owner";
  }

  setPendingInviteCode(code) {
    const clean = String(code || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (clean) {
      sessionStorage.setItem(INVITE_SESSION_KEY, clean);
    } else {
      sessionStorage.removeItem(INVITE_SESSION_KEY);
    }
    this._setState({ pendingInviteCode: clean });
  }

  setActiveTab(tab) {
    if (this.state.activeTab === tab) return;
    this._setState({ activeTab: tab });
  }

  setActiveDayId(dayId) {
    this._setState({
      tripData: { ...this.state.tripData, activeDayId: dayId }
    });
  }

  setActiveNotebookId(notebookId) {
    const nextId = notebookId || "all";
    const visibleTrips = this.getTripsByNotebook(nextId);
    const currentStillVisible = visibleTrips.some((t) => t.id === this.state.activeTripId);

    this._setState({ activeNotebookId: nextId });

    if (!currentStillVisible) {
      if (visibleTrips.length > 0) {
        this.selectTrip(visibleTrips[0].id);
      } else {
        this._setState({
          activeTripId: null,
          activeTrip: null,
          myRole: null,
          tripData: emptyTripData()
        });
      }
    }
  }

  getTripsByNotebook(notebookId = this.state.activeNotebookId) {
    if (!notebookId || notebookId === "all") return this.state.trips;
    return this.state.trips.filter((t) => {
      const nbId = t.notebook_id || this.state.tripNotebookMap[t.id] || null;
      return nbId === notebookId;
    });
  }

  async initForUser(user) {
    this._setState({ user, syncStatus: this.state.isOnline ? "syncing" : "offline" });

    let profile = null;
    if (this.state.isOnline) {
      profile = await ensureUserProfile(user);
    } else {
      profile = {
        id: user.id,
        display_name: user.user_metadata?.display_name || user.email?.split("@")[0] || "旅伴",
        avatar_url: user.user_metadata?.avatar_url || null
      };
    }

    this._setState({ profile });

    await Promise.all([this.loadNotebooks(), this.loadTrips()]);

    // 自動選定上次開啟的旅程，或預設第一筆旅程
    const savedTripId = localStorage.getItem(LAST_TRIP_KEY);
    const preferred =
      this.state.trips.find((t) => t.id === savedTripId) || this.state.trips[0] || null;

    if (preferred) {
      await this.selectTrip(preferred.id, { forceRefresh: true });
    } else {
      this._setState({
        activeTripId: null,
        activeTrip: null,
        myRole: null,
        tripData: emptyTripData(),
        syncStatus: this.state.isOnline ? "synced" : "offline"
      });
    }
  }

  clearAll() {
    this._tripLoadSeq++;
    this._setState({
      user: null,
      profile: null,
      syncStatus: this.state.isOnline ? "idle" : "offline",
      lastSyncedAt: null,
      activeTab: "itinerary",
      notebooks: [],
      activeNotebookId: "all",
      trips: [],
      activeTripId: null,
      activeTrip: null,
      myRole: null,
      tripData: emptyTripData()
    });
  }

  // ============================================================
  // 手帳本管理（優先使用雲端 notebooks 表，無該表時自動降級本機分組）
  // ============================================================
  async loadNotebooks() {
    const sb = getSupabase();
    if (!sb || !this.state.user || !this.state.isOnline) {
      const localList = this._readJson(LOCAL_NOTEBOOKS_KEY, []);
      this._setState({ notebooks: localList });
      return localList;
    }

    const { data, error } = await sb
      .from("notebooks")
      .select("id, title, created_at")
      .order("created_at", { ascending: true });

    if (error) {
      // 若資料表尚未建立或欄位權限不同，無縫使用本機手帳分組
      this._notebooksInDb = false;
      const localList = this._readJson(LOCAL_NOTEBOOKS_KEY, []);
      this._setState({ notebooks: localList });
      return localList;
    }

    this._notebooksInDb = true;
    const list = data || [];
    this._writeJson(LOCAL_NOTEBOOKS_KEY, list);
    this._setState({ notebooks: list });
    return list;
  }

  async createNotebook(title) {
    const clean = String(title || "").trim();
    if (!clean) throw new Error("請輸入手帳本名稱");

    const sb = getSupabase();
    if (this._notebooksInDb && sb && this.state.user && this.state.isOnline) {
      const { data, error } = await sb
        .from("notebooks")
        .insert({ title: clean, user_id: this.state.user.id })
        .select("id, title, created_at")
        .single();

      if (!error && data) {
        const next = [...this.state.notebooks, data];
        this._writeJson(LOCAL_NOTEBOOKS_KEY, next);
        this._setState({ notebooks: next });
        return data;
      }
      this._notebooksInDb = false;
    }

    const localNb = { id: `nb_${crypto.randomUUID().slice(0, 8)}`, title: clean, created_at: new Date().toISOString() };
    const next = [...this.state.notebooks, localNb];
    this._writeJson(LOCAL_NOTEBOOKS_KEY, next);
    this._setState({ notebooks: next });
    return localNb;
  }

  async deleteNotebook(notebookId) {
    const sb = getSupabase();
    if (this._notebooksInDb && sb && this.state.isOnline && !String(notebookId).startsWith("nb_")) {
      await sb.from("notebooks").delete().eq("id", notebookId);
    }

    const next = this.state.notebooks.filter((n) => n.id !== notebookId);
    const nextMap = { ...this.state.tripNotebookMap };
    Object.keys(nextMap).forEach((tid) => {
      if (nextMap[tid] === notebookId) delete nextMap[tid];
    });

    this._writeJson(LOCAL_NOTEBOOKS_KEY, next);
    this._writeJson(LOCAL_TRIP_NB_MAP_KEY, nextMap);

    this._setState({
      notebooks: next,
      tripNotebookMap: nextMap,
      activeNotebookId: this.state.activeNotebookId === notebookId ? "all" : this.state.activeNotebookId
    });
  }

  assignTripToNotebook(tripId, notebookId) {
    const nextMap = { ...this.state.tripNotebookMap };
    if (!notebookId || notebookId === "all") {
      delete nextMap[tripId];
    } else {
      nextMap[tripId] = notebookId;
    }
    this._writeJson(LOCAL_TRIP_NB_MAP_KEY, nextMap);
    this._setState({ tripNotebookMap: nextMap });
  }

  // ============================================================
  // 旅程清單與單一旅程完整載入（附帶序號防護，避免切換旅程串資料）
  // ============================================================
  async loadTrips() {
    const sb = getSupabase();
    if (!sb || !this.state.user) return [];

    if (!this.state.isOnline) {
      const cached = this._readJson(this._tripsListCacheKey(), []);
      this._setState({ trips: cached });
      return cached;
    }

    const { data, error } = await sb
      .from("trip_members")
      .select("role, status, nickname, trip:trips(*)")
      .eq("user_id", this.state.user.id)
      .eq("status", "active");

    if (error) throw new Error(`讀取旅程清單失敗：${error.message}`);

    const trips = (data || [])
      .filter((row) => row.trip && !row.trip.deleted_at)
      .map((row) => ({
        ...row.trip,
        my_role: row.role,
        my_nickname: row.nickname
      }))
      .sort((a, b) => {
        const aTime = new Date(a.start_date || a.updated_at || a.created_at || 0).getTime();
        const bTime = new Date(b.start_date || b.updated_at || b.created_at || 0).getTime();
        return bTime - aTime;
      });

    this._writeJson(this._tripsListCacheKey(), trips);
    this._setState({ trips });
    return trips;
  }

  async selectTrip(tripId, { forceRefresh = false } = {}) {
    if (!tripId) return;
    const seq = ++this._tripLoadSeq;

    const tripMeta = this.state.trips.find((t) => t.id === tripId) || null;
    localStorage.setItem(LAST_TRIP_KEY, tripId);

    // 先讀取本機快取以立即顯示（避免切換空白閃爍）
    const cached = this._readJson(this._tripCacheKey(tripId), null);
    if (cached) {
      this._setState({
        activeTripId: tripId,
        activeTrip: tripMeta || cached.trip,
        myRole: tripMeta?.my_role || cached.myRole || "member",
        tripData: {
          ...emptyTripData(),
          ...cached.tripData,
          activeDayId: cached.tripData?.days?.[0]?.id || null
        },
        syncStatus: this.state.isOnline ? "syncing" : "offline"
      });
    } else {
      this._setState({
        activeTripId: tripId,
        activeTrip: tripMeta,
        myRole: tripMeta?.my_role || null,
        tripData: emptyTripData(),
        syncStatus: this.state.isOnline ? "syncing" : "offline"
      });
    }

    if (!this.state.isOnline) {
      return;
    }

    if (!forceRefresh && cached && this.state.activeTripId === tripId && this.state.lastSyncedAt) {
      // 保留網路刷新能力，預設每次呼叫都向雲端拉最新資料
    }

    const sb = getSupabase();
    if (!sb) return;

    try {
      const [
        tripRes,
        membersRes,
        daysRes,
        itemsRes,
        flightsRes,
        hotelsRes,
        docsRes,
        expensesRes,
        splitsRes,
        checklistRes
      ] = await Promise.all([
        sb.from("trips").select("*").eq("id", tripId).is("deleted_at", null).single(),
        sb.from("trip_members").select("*").eq("trip_id", tripId).order("joined_at", { ascending: true }),
        sb.from("trip_days").select("*").eq("trip_id", tripId).is("deleted_at", null).order("day_index", { ascending: true }),
        sb.from("itinerary_items").select("*").eq("trip_id", tripId).is("deleted_at", null).order("sort_order", { ascending: true }),
        sb.from("flights").select("*").eq("trip_id", tripId).is("deleted_at", null).order("departure_time", { ascending: true }),
        sb.from("hotels").select("*").eq("trip_id", tripId).is("deleted_at", null).order("check_in_date", { ascending: true }),
        sb.from("documents").select("*").eq("trip_id", tripId).is("deleted_at", null).order("created_at", { ascending: false }),
        sb.from("expenses").select("*").eq("trip_id", tripId).is("deleted_at", null).order("expense_date", { ascending: false }),
        sb.from("expense_splits").select("*").eq("trip_id", tripId),
        sb.from("checklist_items").select("*").eq("trip_id", tripId).is("deleted_at", null).order("created_at", { ascending: true })
      ]);

      // 若使用者在等待期間已切換到另一趟旅程，直接丟棄過期回應
      if (seq !== this._tripLoadSeq) return;

      if (tripRes.error || !tripRes.data) {
        throw new Error(tripRes.error?.message || "找不到該旅程或你已被移出旅程");
      }

      const members = membersRes.data || [];
      const me = members.find((m) => m.user_id === this.state.user?.id && m.status === "active");
      const myRole = me?.role || tripMeta?.my_role || "member";
      const days = daysRes.data || [];

      const prevDayId = this.state.activeTripId === tripId ? this.state.tripData.activeDayId : null;
      const activeDayId = days.some((d) => d.id === prevDayId) ? prevDayId : days[0]?.id || null;

      const tripData = {
        members,
        days,
        items: itemsRes.data || [],
        flights: flightsRes.data || [],
        hotels: hotelsRes.data || [],
        documents: docsRes.data || [],
        expenses: expensesRes.data || [],
        expenseSplits: splitsRes.data || [],
        checklist: checklistRes.data || [],
        activeDayId
      };

      const latestTrip = { ...tripRes.data, my_role: myRole };
      const nowIso = new Date().toISOString();

      this._writeJson(this._tripCacheKey(tripId), {
        trip: latestTrip,
        myRole,
        tripData,
        cachedAt: nowIso
      });

      const updatedTrips = this.state.trips.map((t) => (t.id === tripId ? latestTrip : t));

      this._setState({
        trips: updatedTrips,
        activeTripId: tripId,
        activeTrip: latestTrip,
        myRole,
        tripData,
        syncStatus: "synced",
        lastSyncedAt: nowIso
      });
    } catch (err) {
      if (seq !== this._tripLoadSeq) return;
      this._setState({ syncStatus: this.state.isOnline ? "error" : "offline" });
      throw err;
    }
  }

  async refreshActiveTrip() {
    this.assertOnline("重新同步雲端資料");
    await this.loadTrips();
    if (this.state.activeTripId) {
      await this.selectTrip(this.state.activeTripId, { forceRefresh: true });
    }
  }

  // ============================================================
  // 旅程建立、更新與移至 30 天垃圾桶
  // ============================================================
  async createTrip(input) {
    this.assertOnline("建立新旅程");
    const sb = getSupabase();
    if (!sb || !this.state.user) throw new Error("請先登入帳號");

    const title = String(input.title || "").trim();
    if (!title) throw new Error("請輸入旅程名稱");

    const tripId = crypto.randomUUID();
    const startDate = input.start_date || null;
    const endDate = input.end_date || null;
    const baseCurrency = input.base_currency || APP_CONFIG.DEFAULT_CURRENCY;
    const budgetLimit = input.budget_limit !== "" && input.budget_limit != null ? Number(input.budget_limit) : null;
    const supportedCurrencies = Array.from(new Set([baseCurrency, "TWD", "JPY", "USD"]));

    const baseRow = {
      id: tripId,
      title,
      destination_city: String(input.destination_city || "").trim(),
      start_date: startDate,
      end_date: endDate,
      base_currency: baseCurrency,
      budget_limit: Number.isFinite(budgetLimit) ? budgetLimit : null,
      supported_currencies: supportedCurrencies
    };

    // 依 Schema 自動嘗試相容欄位（created_by / owner_id / notebook_id）
    const candidatePayloads = [
      { ...baseRow, created_by: this.state.user.id, ...(input.notebook_id && this._notebooksInDb ? { notebook_id: input.notebook_id } : {}) },
      { ...baseRow, owner_id: this.state.user.id, ...(input.notebook_id && this._notebooksInDb ? { notebook_id: input.notebook_id } : {}) },
      { ...baseRow, created_by: this.state.user.id },
      { ...baseRow, owner_id: this.state.user.id },
      baseRow
    ];

    let insertErr = null;
    for (const payload of candidatePayloads) {
      const { error } = await sb.from("trips").insert(payload);
      if (!error) {
        insertErr = null;
        break;
      }
      insertErr = error;
      // 僅在欄位不存在錯誤時降級重試，權限錯誤直接中止
      if (!String(error.message || "").includes("column") && error.code !== "PGRST204") {
        break;
      }
    }

    if (insertErr) {
      throw new Error(`建立旅程失敗：${insertErr.message}`);
    }

    // 確保建立者為 Owner（若資料庫 Trigger 已自動建立則忽略重複）
    const nickname =
      this.state.profile?.display_name ||
      this.state.user.email?.split("@")[0] ||
      "旅伴";

    await sb.from("trip_members").upsert(
      {
        trip_id: tripId,
        user_id: this.state.user.id,
        nickname,
        role: "owner",
        status: "active",
        joined_at: new Date().toISOString()
      },
      { onConflict: "trip_id,user_id", ignoreDuplicates: true }
    );

    // 依據起訖日期自動建立每日空白日程（最多 30 天，未填日期則先建 Day 1）
    const dayRows = this._buildInitialDays(tripId, startDate, endDate);
    if (dayRows.length > 0) {
      await sb.from("trip_days").insert(dayRows);
    }

    if (input.notebook_id && input.notebook_id !== "all") {
      this.assignTripToNotebook(tripId, input.notebook_id);
    }

    await this.loadTrips();
    await this.selectTrip(tripId, { forceRefresh: true });
    return tripId;
  }

  _buildInitialDays(tripId, startDate, endDate) {
    if (startDate && endDate) {
      const start = new Date(`${startDate}T00:00:00`);
      const end = new Date(`${endDate}T00:00:00`);
      if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end >= start) {
        const diffDays = Math.min(30, Math.floor((end - start) / 86400000) + 1);
        const rows = [];
        for (let i = 0; i < diffDays; i++) {
          const d = new Date(start.getTime() + i * 86400000);
          const isoDate = d.toISOString().slice(0, 10);
          rows.push({
            trip_id: tripId,
            day_index: i + 1,
            trip_date: isoDate,
            title: i === 0 ? "抵達與周邊散策" : i === diffDays - 1 ? "收心與返程" : `第 ${i + 1} 天行程`
          });
        }
        return rows;
      }
    }

    return [
      {
        trip_id: tripId,
        day_index: 1,
        trip_date: startDate || null,
        title: "第 1 天行程"
      }
    ];
  }

  async updateTrip(tripId, patch) {
    this.assertOnline("修改旅程設定");
    const sb = getSupabase();
    if (!sb) throw new Error("尚未設定 Supabase 連線");

    const updatePayload = {
      title: String(patch.title || "").trim(),
      destination_city: String(patch.destination_city || "").trim(),
      start_date: patch.start_date || null,
      end_date: patch.end_date || null,
      base_currency: patch.base_currency || APP_CONFIG.DEFAULT_CURRENCY,
      budget_limit: patch.budget_limit !== "" && patch.budget_limit != null ? Number(patch.budget_limit) : null,
      updated_at: new Date().toISOString()
    };

    if (!updatePayload.title) throw new Error("旅程名稱不可為空");

    const { error } = await sb.from("trips").update(updatePayload).eq("id", tripId);
    if (error) throw new Error(`更新旅程失敗：${error.message}`);

    if (patch.notebook_id !== undefined) {
      this.assignTripToNotebook(tripId, patch.notebook_id);
    }

    await this.refreshActiveTrip();
  }

  async softDeleteTrip(tripId) {
    this.assertOnline("將旅程移至垃圾桶");
    const sb = getSupabase();
    if (!sb) throw new Error("尚未設定 Supabase 連線");

    const now = new Date();
    const purgeAfter = new Date(now.getTime() + 30 * 86400 * 1000).toISOString();

    const { error } = await sb
      .from("trips")
      .update({
        deleted_at: now.toISOString(),
        purge_after: purgeAfter,
        updated_at: now.toISOString()
      })
      .eq("id", tripId);

    if (error) throw new Error(`移至垃圾桶失敗：${error.message}`);

    localStorage.removeItem(this._tripCacheKey(tripId));
    await this.loadTrips();

    const nextTrip = this.state.trips[0] || null;
    if (nextTrip) {
      await this.selectTrip(nextTrip.id, { forceRefresh: true });
    } else {
      this._setState({
        activeTripId: null,
        activeTrip: null,
        myRole: null,
        tripData: emptyTripData()
      });
    }
  }

  async acceptInviteCode(code) {
    this.assertOnline("兌換邀請碼");
    const clean = String(code || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!clean) throw new Error("請輸入邀請碼");

    const result = await invokeEdgeFunction("invites", {
      action: "accept",
      code: clean
    });

    this.setPendingInviteCode("");
    await this.loadTrips();
    if (result?.trip_id) {
      await this.selectTrip(result.trip_id, { forceRefresh: true });
    }
    return result;
  }
}

export const store = new TabiStore();
