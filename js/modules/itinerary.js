// ============================================================
// TabiNote 2.0 — 每日行程模組（拖曳排序、天氣預報、地圖導航）
// ============================================================

const CATEGORIES = [
  { value: "sightseeing", label: "⛩️ 景點" },
  { value: "food", label: "🍜 美食" },
  { value: "transport", label: "🚃 交通" },
  { value: "shopping", label: "🛍️ 購物" },
  { value: "stay", label: "🏨 住宿" },
  { value: "other", label: "📌 其他" }
];

const WEATHER_CODE_MAP = {
  0: ["☀️", "晴朗"],
  1: ["🌤️", "大致晴朗"],
  2: ["⛅", "多雲時晴"],
  3: ["☁️", "陰天"],
  45: ["🌫️", "起霧"],
  48: ["🌫️", "濃霧"],
  51: ["🌦️", "毛毛雨"],
  53: ["🌦️", "細雨"],
  55: ["🌧️", "小雨"],
  61: ["🌧️", "小雨"],
  63: ["🌧️", "中雨"],
  65: ["🌧️", "大雨"],
  71: ["❄️", "小雪"],
  73: ["❄️", "中雪"],
  75: ["❄️", "大雪"],
  80: ["🌦️", "短暫陣雨"],
  81: ["🌧️", "陣雨"],
  82: ["⛈️", "強陣雨"],
  95: ["⛈️", "雷雨"]
};

let sortableInstance = null;

// ============================================================
// 欄位別名相容與安全寫入工具
// ============================================================
function isItemDone(item) {
  return Boolean(item.is_done ?? item.is_completed ?? false);
}

function getItemLocation(item) {
  return item.location_name || item.location || item.address || "";
}

async function resilientDbWrite(sb, table, method, payload, matchCol = null, matchVal = null) {
  const aliasMap = {
    is_done: "is_completed",
    is_completed: "is_done",
    location_name: "location",
    location: "location_name",
    map_url: "google_maps_url",
    estimated_cost: "budget_estimate"
  };

  let body = { ...payload };
  for (let attempt = 0; attempt < 6; attempt++) {
    let q = sb.from(table);
    if (method === "insert") q = q.insert(body);
    else if (method === "update") q = q.update(body).eq(matchCol, matchVal);

    const { data, error } = await q.select();
    if (!error) return data;

    const msg = String(error.message || "");
    const colMatch =
      msg.match(/Could not find the '([^']+)' column/i) ||
      msg.match(/column "([^"]+)" of relation/i);

    if (colMatch && colMatch[1] && Object.prototype.hasOwnProperty.call(body, colMatch[1])) {
      const badCol = colMatch[1];
      const val = body[badCol];
      delete body[badCol];
      const alt = aliasMap[badCol];
      if (alt && !Object.prototype.hasOwnProperty.call(body, alt)) {
        body[alt] = val;
      }
      continue;
    }
    throw new Error(error.message);
  }
  throw new Error("寫入資料庫失敗，請檢查欄位設定");
}

// ============================================================
// Open-Meteo 免費天氣預報（6 小時本機快取，離線亦可檢視快取）
// ============================================================
async function fetchCityWeather(city, maxDays = 16) {
  const cleanCity = String(city || "").trim();
  if (!cleanCity) return null;

  const cacheKey = `tabinote_v2_weather_${cleanCity.toLowerCase()}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached && Date.now() - cached.fetchedAt < 6 * 3600 * 1000) {
      return cached;
    }
    if (!navigator.onLine) return cached || null;
  } catch {
    // 略過快取錯誤
  }

  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanCity)}&count=1&language=zh&format=json`
    );
    const geoJson = await geoRes.json();
    const loc = geoJson?.results?.[0];
    if (!loc) return null;

    const fcRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=${Math.min(16, maxDays)}`
    );
    const fcJson = await fcRes.json();
    if (!fcJson?.daily?.time) return null;

    const dailyMap = {};
    fcJson.daily.time.forEach((dateStr, idx) => {
      dailyMap[dateStr] = {
        code: fcJson.daily.weather_code?.[idx] ?? 0,
        max: Math.round(fcJson.daily.temperature_2m_max?.[idx] ?? 0),
        min: Math.round(fcJson.daily.temperature_2m_min?.[idx] ?? 0),
        rain: fcJson.daily.precipitation_probability_max?.[idx] ?? 0
      };
    });

    const result = {
      cityName: loc.name || cleanCity,
      country: loc.country || "",
      dailyMap,
      fetchedAt: Date.now()
    };
    localStorage.setItem(cacheKey, JSON.stringify(result));
    return result;
  } catch {
    return null;
  }
}

function formatDayLabel(day) {
  const datePart = day.trip_date ? ` (${day.trip_date.slice(5)})` : "";
  return `Day ${day.day_index}${datePart}`;
}

function getCategoryLabel(val) {
  return CATEGORIES.find((c) => c.value === val)?.label || "📌 行程";
}

function buildMapLink(item) {
  if (item.map_url) return item.map_url;
  const loc = getItemLocation(item);
  if (!loc) return "";
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc)}`;
}

// ============================================================
// 主渲染入口
// ============================================================
export async function renderItinerary(container, ctx) {
  const { store, config, getSupabase, ui } = ctx;
  const { escapeHtml, toast, openModal, closeModal, confirmDialog } = ui;
  const { activeTrip, tripData, isOnline } = store.state;

  if (!activeTrip) return;

  const days = [...(tripData.days || [])].sort((a, b) => a.day_index - b.day_index);
  let activeDay = days.find((d) => d.id === tripData.activeDayId) || days[0] || null;
  if (activeDay && activeDay.id !== tripData.activeDayId) {
    store.setActiveDayId(activeDay.id);
    return;
  }

  const dayItems = activeDay
    ? (tripData.items || [])
        .filter((it) => it.day_id === activeDay.id)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    : [];

  const doneCount = dayItems.filter(isItemDone).length;

  container.innerHTML = `
    <!-- 天數切換列 -->
    <div class="card">
      <div class="card-header" style="margin-bottom:10px;">
        <div>
          <h3>🗓️ 每日行程表</h3>
          <p class="text-xs text-muted" style="margin:4px 0 0;">
            拖曳左側 <strong>⠿</strong> 可即時調整順序，所有旅伴將同步更新。
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-add-day" ${isOnline ? "" : "disabled"}>+ 新增一天</button>
          ${activeDay ? `<button type="button" class="btn btn-primary btn-sm" id="btn-add-item" ${isOnline ? "" : "disabled"}>+ 新增行程</button>` : ""}
        </div>
      </div>

      <div class="pill-tabs" role="tablist">
        ${
          days.length
            ? days
                .map(
                  (d) => `
              <button type="button" class="pill-tab ${activeDay?.id === d.id ? "active" : ""}" data-select-day="${escapeHtml(d.id)}">
                ${escapeHtml(formatDayLabel(d))}
              </button>
            `
                )
                .join("")
            : `<span class="text-sm text-muted">尚未建立天數，請點「+ 新增一天」開始排程。</span>`
        }
      </div>
    </div>

    ${
      activeDay
        ? `
      <!-- 當日摘要與天氣條 -->
      <div class="card-warm" style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge badge-forest">Day ${activeDay.day_index}</span>
            <strong>${escapeHtml(activeDay.title || `第 ${activeDay.day_index} 天`)}</strong>
            ${activeDay.trip_date ? `<span class="text-sm text-muted">${escapeHtml(activeDay.trip_date)}</span>` : ""}
          </div>
          <div class="text-xs text-muted" style="margin-top:6px;">
            共 ${dayItems.length} 個行程 ・ 已完成 ${doneCount} 項
            ${activeDay.notes ? ` ・ 備註：${escapeHtml(activeDay.notes)}` : ""}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div id="day-weather-slot" class="badge badge-sage">🌤️ 載入天氣中...</div>
          <button type="button" class="btn btn-ghost btn-xs" id="btn-edit-day" ${isOnline ? "" : "disabled"}>✏️ 編輯本日</button>
        </div>
      </div>

      <!-- 行程時間軸清單 -->
      <div id="itinerary-timeline" class="timeline-list">
        ${
          dayItems.length
            ? dayItems
                .map((item) => {
                  const done = isItemDone(item);
                  const loc = getItemLocation(item);
                  const mapLink = buildMapLink(item);
                  const timeStr = [item.start_time, item.end_time].filter(Boolean).join(" - ");
                  const costVal = item.estimated_cost ?? item.budget_estimate;
                  return `
                    <article class="itinerary-card ${done ? "is-done" : ""}" data-item-id="${escapeHtml(item.id)}">
                      <div class="drag-handle" title="拖曳調整順序" aria-label="拖曳調整順序">⠿</div>
                      <div style="flex:1;min-width:0;">
                        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <input type="checkbox" data-toggle-done="${escapeHtml(item.id)}" ${done ? "checked" : ""} ${isOnline ? "" : "disabled"} style="width:17px;height:17px;accent-color:var(--brand-forest);cursor:pointer;">
                            ${timeStr ? `<span class="badge badge-sage">${escapeHtml(timeStr)}</span>` : ""}
                            <span class="badge">${escapeHtml(getCategoryLabel(item.category))}</span>
                            <strong style="${done ? "text-decoration:line-through;" : ""}">${escapeHtml(item.title)}</strong>
                          </div>
                          <div style="display:flex;gap:6px;">
                            <button type="button" class="btn btn-ghost btn-xs" data-edit-item="${escapeHtml(item.id)}" ${isOnline ? "" : "disabled"}>編輯</button>
                            <button type="button" class="btn btn-danger btn-xs" data-delete-item="${escapeHtml(item.id)}" ${isOnline ? "" : "disabled"}>刪除</button>
                          </div>
                        </div>

                        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:8px;font-size:0.84rem;color:var(--ink-secondary);">
                          ${loc ? `<span>📍 ${escapeHtml(loc)}</span>` : ""}
                          ${mapLink ? `<a href="${escapeHtml(mapLink)}" target="_blank" rel="noopener noreferrer">🗺️ 開啟 Google 地圖</a>` : ""}
                          ${costVal != null && costVal !== "" ? `<span>💴 預估 ${escapeHtml(item.currency || activeTrip.base_currency || "TWD")} ${Number(costVal).toLocaleString()}</span>` : ""}
                        </div>

                        ${
                          item.notes
                            ? `<p class="text-sm text-muted" style="margin:8px 0 0;white-space:pre-line;">${escapeHtml(item.notes)}</p>`
                            : ""
                        }
                      </div>
                    </article>
                  `;
                })
                .join("")
            : `
              <div class="card techo-paper" style="text-align:center;padding:38px 20px;">
                <div style="font-size:2rem;margin-bottom:8px;">🗺️</div>
                <p class="text-sm text-muted" style="margin:0 0 14px;">這一天還沒有安排任何行程。</p>
                <button type="button" class="btn btn-primary btn-sm" id="btn-add-item-empty" ${isOnline ? "" : "disabled"}>+ 新增第一個行程</button>
              </div>
            `
        }
      </div>
    `
        : ""
    }
  `;

  // 載入天氣預報（非同步更新，不阻塞頁面渲染）
  const weatherSlot = container.querySelector("#day-weather-slot");
  if (weatherSlot && activeDay) {
    if (!activeTrip.destination_city) {
      weatherSlot.textContent = "🌤️ 未設定目的地城市";
    } else if (!activeDay.trip_date) {
      weatherSlot.textContent = `🌤️ ${activeTrip.destination_city}（請設定日期以顯示天氣）`;
    } else {
      fetchCityWeather(activeTrip.destination_city, config.WEATHER_MAX_FORECAST_DAYS).then((w) => {
        if (!document.body.contains(weatherSlot)) return;
        const info = w?.dailyMap?.[activeDay.trip_date];
        if (!info) {
          weatherSlot.textContent = `🌤️ ${activeTrip.destination_city}（出發前 16 天內自動顯示預報）`;
          return;
        }
        const [icon, label] = WEATHER_CODE_MAP[info.code] || ["🌤️", "多雲"];
        weatherSlot.textContent = `${icon} ${w.cityName} ${label} ${info.min}°～${info.max}°C・降雨 ${info.rain}%`;
      });
    }
  }

  // 綁定天數切換
  container.querySelectorAll("[data-select-day]").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.setActiveDayId(btn.dataset.selectDay);
    });
  });

  // 新增一天
  container.querySelector("#btn-add-day")?.addEventListener("click", async () => {
    try {
      store.assertOnline("新增天數");
      const sb = getSupabase();
      const nextIndex = days.length ? Math.max(...days.map((d) => d.day_index)) + 1 : 1;
      let nextDate = null;
      const lastWithDate = [...days].reverse().find((d) => d.trip_date);
      if (lastWithDate?.trip_date) {
        const dt = new Date(`${lastWithDate.trip_date}T00:00:00`);
        dt.setDate(dt.getDate() + 1);
        nextDate = dt.toISOString().slice(0, 10);
      } else if (activeTrip.start_date) {
        nextDate = activeTrip.start_date;
      }

      const { data, error } = await sb
        .from("trip_days")
        .insert({
          trip_id: activeTrip.id,
          day_index: nextIndex,
          trip_date: nextDate,
          title: `第 ${nextIndex} 天行程`
        })
        .select()
        .single();

      if (error) throw new Error(error.message);
      await store.refreshActiveTrip();
      if (data?.id) store.setActiveDayId(data.id);
      toast(`已新增 Day ${nextIndex}`, "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // 編輯本日資訊／刪除天數
  container.querySelector("#btn-edit-day")?.addEventListener("click", () => {
    if (!activeDay) return;
    openModal({
      title: `編輯 Day ${activeDay.day_index}`,
      contentHtml: `
        <form id="form-edit-day">
          <div class="field">
            <label>本日主題</label>
            <input name="title" class="input" value="${escapeHtml(activeDay.title || "")}" placeholder="例如：淺草雷門與晴空塔" required>
          </div>
          <div class="field">
            <label>日期</label>
            <input name="trip_date" type="date" class="input" value="${escapeHtml(activeDay.trip_date || "")}">
          </div>
          <div class="field">
            <label>本日備忘</label>
            <textarea name="notes" class="textarea" placeholder="例如：記得帶西瓜卡、晚上 8 點前到飯店 check-in">${escapeHtml(activeDay.notes || "")}</textarea>
          </div>
          <div class="modal-footer" style="justify-content:space-between;">
            <button type="button" class="btn btn-danger btn-sm" id="btn-delete-day">🗑️ 刪除此天</button>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
              <button type="submit" class="btn btn-primary">儲存</button>
            </div>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector("#form-edit-day")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          try {
            store.assertOnline("修改天數資訊");
            await resilientDbWrite(
              getSupabase(),
              "trip_days",
              "update",
              {
                title: f.title.value.trim(),
                trip_date: f.trip_date.value || null,
                notes: f.notes.value.trim() || null
              },
              "id",
              activeDay.id
            );
            closeModal();
            await store.refreshActiveTrip();
            toast("已更新本日資訊", "ok");
          } catch (err) {
            toast(err.message, "error");
          }
        });

        panel.querySelector("#btn-delete-day")?.addEventListener("click", async () => {
          const ok = await confirmDialog({
            title: `確定刪除 Day ${activeDay.day_index}？`,
            message: "該天與其行程將移至垃圾桶保留 30 天，期間內可還原。",
            confirmText: "移至垃圾桶",
            danger: true
          });
          if (!ok) return;
          try {
            const sb = getSupabase();
            const nowIso = new Date().toISOString();
            const purgeIso = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
            await sb.from("trip_days").update({ deleted_at: nowIso, purge_after: purgeIso }).eq("id", activeDay.id);
            await sb.from("itinerary_items").update({ deleted_at: nowIso, purge_after: purgeIso }).eq("day_id", activeDay.id);
            await store.refreshActiveTrip();
            toast(`已將 Day ${activeDay.day_index} 移至垃圾桶`, "ok");
          } catch (err) {
            toast(err.message, "error");
          }
        });
      }
    });
  });

  // 開啟新增／編輯行程彈窗
  const openItemModal = (existing = null) => {
    const currencyOpts = config.SUPPORTED_CURRENCIES.map(
      (c) => `<option value="${c.code}" ${c.code === (existing?.currency || activeTrip.base_currency || "TWD") ? "selected" : ""}>${c.code}</option>`
    ).join("");

    const catOpts = CATEGORIES.map(
      (c) => `<option value="${c.value}" ${c.value === (existing?.category || "sightseeing") ? "selected" : ""}>${c.label}</option>`
    ).join("");

    openModal({
      title: existing ? "編輯行程項目" : `新增 Day ${activeDay.day_index} 行程`,
      contentHtml: `
        <form id="form-itinerary-item">
          <div class="field">
            <label>行程名稱 *</label>
            <input name="title" class="input" value="${escapeHtml(existing?.title || "")}" placeholder="例如：淺草寺參拜與仲見世通散步" required maxlength="100">
          </div>
          <div class="grid-3">
            <div class="field">
              <label>分類</label>
              <select name="category" class="select">${catOpts}</select>
            </div>
            <div class="field">
              <label>開始時間</label>
              <input name="start_time" type="time" class="input" value="${escapeHtml((existing?.start_time || "").slice(0, 5))}">
            </div>
            <div class="field">
              <label>結束時間</label>
              <input name="end_time" type="time" class="input" value="${escapeHtml((existing?.end_time || "").slice(0, 5))}">
            </div>
          </div>
          <div class="field">
            <label>地點名稱／地址</label>
            <input name="location_name" class="input" value="${escapeHtml(existing ? getItemLocation(existing) : "")}" placeholder="例如：淺草寺、東京都台東區淺草2-3-1">
          </div>
          <div class="field">
            <label>Google Maps 連結（留空將依地點自動產生）</label>
            <input name="map_url" type="url" class="input" value="${escapeHtml(existing?.map_url || existing?.google_maps_url || "")}" placeholder="https://maps.google.com/...">
          </div>
          <div class="grid-2">
            <div class="field">
              <label>預估花費（選填）</label>
              <input name="estimated_cost" type="number" min="0" step="any" class="input" value="${existing?.estimated_cost ?? existing?.budget_estimate ?? ""}" placeholder="例如：1500">
            </div>
            <div class="field">
              <label>幣別</label>
              <select name="currency" class="select">${currencyOpts}</select>
            </div>
          </div>
          <div class="field">
            <label>備註／預約編號</label>
            <textarea name="notes" class="textarea" placeholder="營業時間、交通轉乘方式或預約資訊">${escapeHtml(existing?.notes || "")}</textarea>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
            <button type="submit" class="btn btn-primary">${existing ? "儲存修改" : "新增行程"}</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector("#form-itinerary-item")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          const btn = f.querySelector('button[type="submit"]');
          try {
            store.assertOnline(existing ? "修改行程" : "新增行程");
            btn.disabled = true;

            const maxOrder = dayItems.length ? Math.max(...dayItems.map((x) => x.sort_order ?? 0)) : 0;
            const costNum = f.estimated_cost.value !== "" ? Number(f.estimated_cost.value) : null;

            const payload = {
              title: f.title.value.trim(),
              category: f.category.value,
              start_time: f.start_time.value || null,
              end_time: f.end_time.value || null,
              location_name: f.location_name.value.trim() || null,
              map_url: f.map_url.value.trim() || null,
              estimated_cost: Number.isFinite(costNum) ? costNum : null,
              currency: f.currency.value,
              notes: f.notes.value.trim() || null
            };

            if (existing) {
              await resilientDbWrite(getSupabase(), "itinerary_items", "update", payload, "id", existing.id);
              toast("行程已更新", "ok");
            } else {
              await resilientDbWrite(getSupabase(), "itinerary_items", "insert", {
                ...payload,
                trip_id: activeTrip.id,
                day_id: activeDay.id,
                sort_order: maxOrder + 10,
                is_done: false
              });
              toast("已新增行程", "ok");
            }
            closeModal();
            await store.refreshActiveTrip();
          } catch (err) {
            toast(err.message, "error");
          } finally {
            btn.disabled = false;
          }
        });
      }
    });
  };

  container.querySelector("#btn-add-item")?.addEventListener("click", () => openItemModal(null));
  container.querySelector("#btn-add-item-empty")?.addEventListener("click", () => openItemModal(null));

  container.querySelectorAll("[data-edit-item]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = dayItems.find((x) => x.id === btn.dataset.editItem);
      if (target) openItemModal(target);
    });
  });

  // 勾選完成狀態
  container.querySelectorAll("[data-toggle-done]").forEach((chk) => {
    chk.addEventListener("change", async () => {
      try {
        store.assertOnline("更新完成狀態");
        await resilientDbWrite(
          getSupabase(),
          "itinerary_items",
          "update",
          { is_done: chk.checked },
          "id",
          chk.dataset.toggleDone
        );
        await store.refreshActiveTrip();
      } catch (err) {
        chk.checked = !chk.checked;
        toast(err.message, "error");
      }
    });
  });

  // 移至 30 天垃圾桶
  container.querySelectorAll("[data-delete-item]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const item = dayItems.find((x) => x.id === btn.dataset.deleteItem);
      if (!item) return;
      const ok = await confirmDialog({
        title: "刪除行程項目",
        message: `確定要將「${item.title}」移至垃圾桶嗎？（保留 30 天可還原）`,
        confirmText: "移至垃圾桶",
        danger: true
      });
      if (!ok) return;
      try {
        const sb = getSupabase();
        const nowIso = new Date().toISOString();
        const purgeIso = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
        const { error } = await sb
          .from("itinerary_items")
          .update({ deleted_at: nowIso, purge_after: purgeIso })
          .eq("id", item.id);
        if (error) throw new Error(error.message);
        await store.refreshActiveTrip();
        toast("已移至垃圾桶", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  // 初始化 SortableJS 拖曳排序
  if (sortableInstance) {
    sortableInstance.destroy();
    sortableInstance = null;
  }

  const timelineEl = container.querySelector("#itinerary-timeline");
  if (timelineEl && dayItems.length > 1 && isOnline && window.Sortable) {
    sortableInstance = new window.Sortable(timelineEl, {
      handle: ".drag-handle",
      animation: 160,
      ghostClass: "sortable-ghost",
      onEnd: async () => {
        const orderedIds = Array.from(timelineEl.querySelectorAll("[data-item-id]")).map(
          (el) => el.dataset.itemId
        );
        try {
          const sb = getSupabase();
          await Promise.all(
            orderedIds.map((id, idx) =>
              sb.from("itinerary_items").update({ sort_order: (idx + 1) * 10 }).eq("id", id)
            )
          );
          await store.refreshActiveTrip();
          toast("已儲存新的行程順序", "ok", 2200);
        } catch (err) {
          toast(`儲存排序失敗：${err.message}`, "error");
          await store.refreshActiveTrip();
        }
      }
    });
  }
}
