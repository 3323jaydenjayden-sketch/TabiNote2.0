// ============================================================
// TabiNote 2.0 — 航班・住宿・票券憑證 與 行李／待辦清單模組
// ============================================================

let activeLogisticsSubTab = "flights";
let activeChecklistFilter = "all";

const DOC_CATEGORIES = [
  { value: "transport", label: "🚄 交通票券" },
  { value: "ticket", label: "🎟️ 景點門票" },
  { value: "insurance", label: "🛡️ 保險・簽證" },
  { value: "reservation", label: "🍽️ 餐廳・活動預約" },
  { value: "other", label: "📄 其他文件" }
];

const CHECKLIST_CATEGORIES = [
  { value: "docs", label: "🛂 證件與錢包" },
  { value: "clothes", label: "👕 衣物穿搭" },
  { value: "tech", label: "🔌 3C 與網路" },
  { value: "health", label: "🧴 藥品與盥洗" },
  { value: "todo", label: "✅ 行前待辦" },
  { value: "shopping", label: "🛍️ 代購與必買" }
];

const PACKING_TEMPLATE = [
  { title: "護照（確認效期 6 個月以上）", category: "docs" },
  { title: "信用卡（確認海外回饋與開卡）與外幣現金", category: "docs" },
  { title: "Visit Japan Web / 入境填報截圖", category: "docs" },
  { title: "旅平險＋不便險保單電子檔", category: "docs" },
  { title: "eSIM / 漫遊開通確認", category: "tech" },
  { title: "行動電源（須隨身手提，不可託運）", category: "tech" },
  { title: "充電器、傳輸線與轉接頭", category: "tech" },
  { title: "常備藥品（止痛藥、腸胃藥、暈車藥、OK繃）", category: "health" },
  { title: "牙刷牙膏、隱形眼鏡與保養品（液體單瓶 < 100ml）", category: "health" },
  { title: "摺疊傘與輕便購物袋", category: "clothes" }
];

// ============================================================
// 共用工具：欄位容錯寫入、日期格式化與複製
// ============================================================
async function resilientWrite(sb, table, method, payload, matchCol = null, matchVal = null) {
  const aliasMap = {
    booking_reference: "confirmation_code",
    confirmation_code: "pnr",
    doc_type: "category",
    category: "doc_type",
    file_url: "url",
    url: "file_url",
    reference_code: "booking_reference",
    is_checked: "is_done",
    is_done: "is_completed",
    assignee_user_id: "assigned_to",
    assigned_to: "assignee_user_id",
    map_url: "google_maps_url"
  };

  let body = Array.isArray(payload) ? payload.map((r) => ({ ...r })) : { ...payload };

  for (let attempt = 0; attempt < 8; attempt++) {
    let q = sb.from(table);
    if (method === "insert") q = q.insert(body);
    else if (method === "update") q = q.update(body).eq(matchCol, matchVal);

    const { data, error } = await q.select();
    if (!error) return data;

    const msg = String(error.message || "");
    const colMatch =
      msg.match(/Could not find the '([^']+)' column/i) ||
      msg.match(/column "([^"]+)" of relation/i);

    const sample = Array.isArray(body) ? body[0] : body;
    if (colMatch && colMatch[1] && sample && Object.prototype.hasOwnProperty.call(sample, colMatch[1])) {
      const badCol = colMatch[1];
      const alt = aliasMap[badCol];
      const rewrite = (row) => {
        const val = row[badCol];
        delete row[badCol];
        if (alt && !Object.prototype.hasOwnProperty.call(row, alt)) {
          row[alt] = val;
        }
      };
      if (Array.isArray(body)) body.forEach(rewrite);
      else rewrite(body);
      continue;
    }
    throw new Error(error.message);
  }
  throw new Error("寫入資料庫失敗，請檢查網路或欄位權限");
}

async function softDeleteRow(sb, table, id) {
  const nowIso = new Date().toISOString();
  const purgeIso = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
  const { error } = await sb
    .from(table)
    .update({ deleted_at: nowIso, purge_after: purgeIso })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

function toLocalDatetimeInput(val) {
  if (!val) return "";
  const s = String(val);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s.slice(0, 16);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDateTimeDisplay(val) {
  if (!val) return "未設定時間";
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function calcNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return null;
  const a = new Date(`${checkIn}T00:00:00`);
  const b = new Date(`${checkOut}T00:00:00`);
  const diff = Math.round((b - a) / 86400000);
  return diff > 0 ? diff : null;
}

async function copyText(text, toast) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`已複製：${text}`, "ok", 2200);
  } catch {
    toast("瀏覽器未授權自動複製，請手動選取複製", "warn");
  }
}

function isCheckDone(item) {
  return Boolean(item.is_checked ?? item.is_done ?? item.is_completed ?? false);
}

function getDocCategoryLabel(val) {
  return DOC_CATEGORIES.find((c) => c.value === val)?.label || "📄 其他文件";
}

function getChecklistCategoryLabel(val) {
  return CHECKLIST_CATEGORIES.find((c) => c.value === val)?.label || "📌 其他";
}

// ============================================================
// 分頁一：航班・住宿・票券憑證 (renderLogistics)
// ============================================================
export async function renderLogistics(container, ctx) {
  const { store, getSupabase, ui } = ctx;
  const { escapeHtml, toast, openModal, closeModal, confirmDialog } = ui;
  const { activeTrip, tripData, isOnline } = store.state;
  if (!activeTrip) return;

  const flights = tripData.flights || [];
  const hotels = tripData.hotels || [];
  const documents = tripData.documents || [];

  container.innerHTML = `
    <div class="card">
      <div class="card-header" style="margin-bottom:10px;">
        <div>
          <h3>✈️ 航班・住宿・票券憑證</h3>
          <p class="text-xs text-muted" style="margin:4px 0 0;">集中整理訂位代號、飯店地址與電子票券連結，離線時亦可隨時查閱。</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-logistics" ${isOnline ? "" : "disabled"}>
          ${
            activeLogisticsSubTab === "flights"
              ? "+ 新增航班"
              : activeLogisticsSubTab === "hotels"
              ? "+ 新增住宿"
              : "+ 新增票券／文件"
          }
        </button>
      </div>

      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${activeLogisticsSubTab === "flights" ? "active" : ""}" data-log-tab="flights">✈️ 航班 (${flights.length})</button>
        <button type="button" class="pill-tab ${activeLogisticsSubTab === "hotels" ? "active" : ""}" data-log-tab="hotels">🏨 住宿 (${hotels.length})</button>
        <button type="button" class="pill-tab ${activeLogisticsSubTab === "documents" ? "active" : ""}" data-log-tab="documents">🎟️ 票券與文件 (${documents.length})</button>
      </div>
    </div>

    <div id="logistics-list-area"></div>
  `;

  const listArea = container.querySelector("#logistics-list-area");

  // 渲染子分頁內容
  if (activeLogisticsSubTab === "flights") {
    listArea.innerHTML = flights.length
      ? `<div class="grid-2">${flights
          .map((f) => {
            const pnr = f.booking_reference || f.confirmation_code || f.pnr || "";
            return `
              <article class="card">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
                  <div>
                    <span class="badge badge-forest">${escapeHtml(f.airline || "航班")} ${escapeHtml(f.flight_number || "")}</span>
                    <h4 style="margin-top:8px;font-size:1.15rem;">
                      ${escapeHtml(f.departure_airport || "出發地")} ➔ ${escapeHtml(f.arrival_airport || "目的地")}
                    </h4>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="btn btn-ghost btn-xs" data-edit-flight="${escapeHtml(f.id)}" ${isOnline ? "" : "disabled"}>編輯</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-flight="${escapeHtml(f.id)}" ${isOnline ? "" : "disabled"}>刪除</button>
                  </div>
                </div>

                <div class="card-warm" style="margin-top:12px;padding:10px 12px;font-size:0.86rem;">
                  <div>🛫 起飛：<strong>${escapeHtml(formatDateTimeDisplay(f.departure_time))}</strong></div>
                  <div style="margin-top:4px;">🛬 抵達：<strong>${escapeHtml(formatDateTimeDisplay(f.arrival_time))}</strong></div>
                </div>

                <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;font-size:0.83rem;color:var(--ink-secondary);">
                  ${f.terminal ? `<span>🏢 航廈 ${escapeHtml(f.terminal)}</span>` : ""}
                  ${f.seat ? `<span>💺 座位 ${escapeHtml(f.seat)}</span>` : ""}
                  ${
                    pnr
                      ? `<button type="button" class="link-btn" data-copy-text="${escapeHtml(pnr)}">📋 訂位代號：${escapeHtml(pnr)}</button>`
                      : ""
                  }
                </div>
                ${f.notes ? `<p class="text-sm text-muted" style="margin:10px 0 0;white-space:pre-line;">${escapeHtml(f.notes)}</p>` : ""}
              </article>
            `;
          })
          .join("")}</div>`
      : `<div class="card techo-paper" style="text-align:center;padding:36px 20px;"><p class="text-sm text-muted">尚未新增航班資訊，點擊上方「+ 新增航班」建立去回程資料。</p></div>`;
  } else if (activeLogisticsSubTab === "hotels") {
    listArea.innerHTML = hotels.length
      ? `<div class="grid-2">${hotels
          .map((h) => {
            const ref = h.booking_reference || h.confirmation_code || "";
            const nights = calcNights(h.check_in_date, h.check_out_date);
            const mapUrl =
              h.map_url ||
              h.google_maps_url ||
              (h.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(h.address)}` : "");
            return `
              <article class="card">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <h4 style="font-size:1.1rem;">🏨 ${escapeHtml(h.name || "未命名住宿")}</h4>
                      ${nights ? `<span class="badge badge-sage">${nights} 晚</span>` : ""}
                    </div>
                    <div class="text-xs text-muted" style="margin-top:6px;">
                      入住 ${escapeHtml(h.check_in_date || "未定")} ～ 退房 ${escapeHtml(h.check_out_date || "未定")}
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="btn btn-ghost btn-xs" data-edit-hotel="${escapeHtml(h.id)}" ${isOnline ? "" : "disabled"}>編輯</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-hotel="${escapeHtml(h.id)}" ${isOnline ? "" : "disabled"}>刪除</button>
                  </div>
                </div>

                <div style="display:flex;flex-direction:column;gap:6px;margin-top:12px;font-size:0.85rem;color:var(--ink-secondary);">
                  ${h.address ? `<div>📍 ${escapeHtml(h.address)} ${mapUrl ? `<a href="${escapeHtml(mapUrl)}" target="_blank" rel="noopener noreferrer">（地圖）</a>` : ""}</div>` : ""}
                  ${h.phone ? `<div>📞 <a href="tel:${escapeHtml(h.phone)}">${escapeHtml(h.phone)}</a></div>` : ""}
                  ${ref ? `<div><button type="button" class="link-btn" data-copy-text="${escapeHtml(ref)}">📋 訂房編號：${escapeHtml(ref)}</button></div>` : ""}
                </div>
                ${h.notes ? `<p class="text-sm text-muted" style="margin:10px 0 0;white-space:pre-line;">${escapeHtml(h.notes)}</p>` : ""}
              </article>
            `;
          })
          .join("")}</div>`
      : `<div class="card techo-paper" style="text-align:center;padding:36px 20px;"><p class="text-sm text-muted">尚未新增住宿資訊，點擊上方「+ 新增住宿」記錄飯店與入住日期。</p></div>`;
  } else {
    listArea.innerHTML = documents.length
      ? `<div class="grid-3">${documents
          .map((d) => {
            const cat = d.doc_type || d.category || "other";
            const url = d.file_url || d.url || "";
            const code = d.reference_code || d.booking_reference || "";
            return `
              <article class="card">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                  <span class="badge badge-sage">${escapeHtml(getDocCategoryLabel(cat))}</span>
                  <div style="display:flex;gap:5px;">
                    <button type="button" class="btn btn-ghost btn-xs" data-edit-doc="${escapeHtml(d.id)}" ${isOnline ? "" : "disabled"}>編輯</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-doc="${escapeHtml(d.id)}" ${isOnline ? "" : "disabled"}>刪除</button>
                  </div>
                </div>
                <h4 style="margin-top:10px;font-size:1.05rem;">${escapeHtml(d.title || "未命名文件")}</h4>
                ${
                  code
                    ? `<div style="margin-top:8px;"><button type="button" class="link-btn" data-copy-text="${escapeHtml(code)}">📋 憑證編號：${escapeHtml(code)}</button></div>`
                    : ""
                }
                ${
                  url
                    ? `<div style="margin-top:10px;"><a class="btn btn-secondary btn-xs" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">🔗 開啟票券／雲端連結</a></div>`
                    : ""
                }
                ${d.notes ? `<p class="text-sm text-muted" style="margin:10px 0 0;white-space:pre-line;">${escapeHtml(d.notes)}</p>` : ""}
              </article>
            `;
          })
          .join("")}</div>`
      : `<div class="card techo-paper" style="text-align:center;padding:36px 20px;"><p class="text-sm text-muted">尚未新增票券或重要文件，可放置 JR Pass、迪士尼門票、保險保單連結與預約編號。</p></div>`;
  }

  // 子分頁切換
  container.querySelectorAll("[data-log-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeLogisticsSubTab = btn.dataset.logTab;
      renderLogistics(container, ctx);
    });
  });

  // 一鍵複製編號
  container.querySelectorAll("[data-copy-text]").forEach((btn) => {
    btn.addEventListener("click", () => copyText(btn.dataset.copyText, toast));
  });

  // ---- 航班彈窗 ----
  const openFlightModal = (existing = null) => {
    openModal({
      title: existing ? "編輯航班資訊" : "新增航班資訊",
      contentHtml: `
        <form id="form-flight">
          <div class="grid-2">
            <div class="field">
              <label>航空公司 *</label>
              <input name="airline" class="input" value="${escapeHtml(existing?.airline || "")}" placeholder="例如：星宇航空 / 長榮航空" required>
            </div>
            <div class="field">
              <label>航班編號 *</label>
              <input name="flight_number" class="input" value="${escapeHtml(existing?.flight_number || "")}" placeholder="例如：JX800" required>
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label>出發機場</label>
              <input name="departure_airport" class="input" value="${escapeHtml(existing?.departure_airport || "")}" placeholder="例如：TPE 桃園第一航廈">
            </div>
            <div class="field">
              <label>抵達機場</label>
              <input name="arrival_airport" class="input" value="${escapeHtml(existing?.arrival_airport || "")}" placeholder="例如：NRT 成田第二航廈">
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label>起飛時間</label>
              <input name="departure_time" type="datetime-local" class="input" value="${escapeHtml(toLocalDatetimeInput(existing?.departure_time))}">
            </div>
            <div class="field">
              <label>抵達時間</label>
              <input name="arrival_time" type="datetime-local" class="input" value="${escapeHtml(toLocalDatetimeInput(existing?.arrival_time))}">
            </div>
          </div>
          <div class="grid-3">
            <div class="field">
              <label>訂位代號 (PNR)</label>
              <input name="booking_reference" class="input" value="${escapeHtml(existing?.booking_reference || existing?.confirmation_code || existing?.pnr || "")}" placeholder="例如：A1B2C3">
            </div>
            <div class="field">
              <label>航廈</label>
              <input name="terminal" class="input" value="${escapeHtml(existing?.terminal || "")}" placeholder="例如：T1">
            </div>
            <div class="field">
              <label>座位</label>
              <input name="seat" class="input" value="${escapeHtml(existing?.seat || "")}" placeholder="例如：18A">
            </div>
          </div>
          <div class="field">
            <label>備註（託運行李額度、報到提醒等）</label>
            <textarea name="notes" class="textarea">${escapeHtml(existing?.notes || "")}</textarea>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
            <button type="submit" class="btn btn-primary">儲存航班</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector("#form-flight")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          try {
            store.assertOnline("儲存航班");
            const payload = {
              trip_id: activeTrip.id,
              airline: f.airline.value.trim(),
              flight_number: f.flight_number.value.trim().toUpperCase(),
              departure_airport: f.departure_airport.value.trim() || null,
              arrival_airport: f.arrival_airport.value.trim() || null,
              departure_time: f.departure_time.value ? new Date(f.departure_time.value).toISOString() : null,
              arrival_time: f.arrival_time.value ? new Date(f.arrival_time.value).toISOString() : null,
              booking_reference: f.booking_reference.value.trim().toUpperCase() || null,
              terminal: f.terminal.value.trim() || null,
              seat: f.seat.value.trim() || null,
              notes: f.notes.value.trim() || null
            };
            if (existing) {
              await resilientWrite(getSupabase(), "flights", "update", payload, "id", existing.id);
            } else {
              await resilientWrite(getSupabase(), "flights", "insert", payload);
            }
            closeModal();
            await store.refreshActiveTrip();
            toast("航班資料已儲存", "ok");
          } catch (err) {
            toast(err.message, "error");
          }
        });
      }
    });
  };

  // ---- 住宿彈窗 ----
  const openHotelModal = (existing = null) => {
    openModal({
      title: existing ? "編輯住宿資訊" : "新增住宿資訊",
      contentHtml: `
        <form id="form-hotel">
          <div class="field">
            <label>飯店／民宿名稱 *</label>
            <input name="name" class="input" value="${escapeHtml(existing?.name || "")}" placeholder="例如：三井花園飯店上野" required>
          </div>
          <div class="grid-2">
            <div class="field">
              <label>入住日期</label>
              <input name="check_in_date" type="date" class="input" value="${escapeHtml(existing?.check_in_date || activeTrip.start_date || "")}">
            </div>
            <div class="field">
              <label>退房日期</label>
              <input name="check_out_date" type="date" class="input" value="${escapeHtml(existing?.check_out_date || activeTrip.end_date || "")}">
            </div>
          </div>
          <div class="field">
            <label>地址</label>
            <input name="address" class="input" value="${escapeHtml(existing?.address || "")}" placeholder="完整地址（會自動產生 Google 地圖連結）">
          </div>
          <div class="grid-2">
            <div class="field">
              <label>訂房確認編號</label>
              <input name="booking_reference" class="input" value="${escapeHtml(existing?.booking_reference || existing?.confirmation_code || "")}" placeholder="例如：AGODA-123456">
            </div>
            <div class="field">
              <label>聯絡電話</label>
              <input name="phone" class="input" value="${escapeHtml(existing?.phone || "")}" placeholder="+81-3-xxxx-xxxx">
            </div>
          </div>
          <div class="field">
            <label>備註（Check-in 時間、寄放行李、大門密碼等）</label>
            <textarea name="notes" class="textarea">${escapeHtml(existing?.notes || "")}</textarea>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
            <button type="submit" class="btn btn-primary">儲存住宿</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector("#form-hotel")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          try {
            store.assertOnline("儲存住宿");
            const payload = {
              trip_id: activeTrip.id,
              name: f.name.value.trim(),
              check_in_date: f.check_in_date.value || null,
              check_out_date: f.check_out_date.value || null,
              address: f.address.value.trim() || null,
              booking_reference: f.booking_reference.value.trim() || null,
              phone: f.phone.value.trim() || null,
              notes: f.notes.value.trim() || null
            };
            if (existing) {
              await resilientWrite(getSupabase(), "hotels", "update", payload, "id", existing.id);
            } else {
              await resilientWrite(getSupabase(), "hotels", "insert", payload);
            }
            closeModal();
            await store.refreshActiveTrip();
            toast("住宿資料已儲存", "ok");
          } catch (err) {
            toast(err.message, "error");
          }
        });
      }
    });
  };

  // ---- 票券與文件彈窗 ----
  const openDocModal = (existing = null) => {
    const catOpts = DOC_CATEGORIES.map(
      (c) => `<option value="${c.value}" ${c.value === (existing?.doc_type || existing?.category || "ticket") ? "selected" : ""}>${c.label}</option>`
    ).join("");

    openModal({
      title: existing ? "編輯票券／文件" : "新增票券／文件",
      contentHtml: `
        <form id="form-doc">
          <div class="grid-2">
            <div class="field">
              <label>名稱 *</label>
              <input name="title" class="input" value="${escapeHtml(existing?.title || "")}" placeholder="例如：東京迪士尼海洋門票" required>
            </div>
            <div class="field">
              <label>分類</label>
              <select name="doc_type" class="select">${catOpts}</select>
            </div>
          </div>
          <div class="field">
            <label>預約編號／取票代碼</label>
            <input name="reference_code" class="input" value="${escapeHtml(existing?.reference_code || existing?.booking_reference || "")}" placeholder="例如：KLK-998877">
          </div>
          <div class="field">
            <label>票券或雲端檔案連結（Google Drive / Klook / PDF 網址）</label>
            <input name="file_url" type="url" class="input" value="${escapeHtml(existing?.file_url || existing?.url || "")}" placeholder="https://...">
          </div>
          <div class="field">
            <label>備註</label>
            <textarea name="notes" class="textarea" placeholder="取票地點、使用期限或注意事項">${escapeHtml(existing?.notes || "")}</textarea>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
            <button type="submit" class="btn btn-primary">儲存文件</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector("#form-doc")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          try {
            store.assertOnline("儲存票券文件");
            const payload = {
              trip_id: activeTrip.id,
              title: f.title.value.trim(),
              doc_type: f.doc_type.value,
              reference_code: f.reference_code.value.trim() || null,
              file_url: f.file_url.value.trim() || null,
              notes: f.notes.value.trim() || null
            };
            if (existing) {
              await resilientWrite(getSupabase(), "documents", "update", payload, "id", existing.id);
            } else {
              await resilientWrite(getSupabase(), "documents", "insert", payload);
            }
            closeModal();
            await store.refreshActiveTrip();
            toast("票券文件已儲存", "ok");
          } catch (err) {
            toast(err.message, "error");
          }
        });
      }
    });
  };

  container.querySelector("#btn-add-logistics")?.addEventListener("click", () => {
    if (activeLogisticsSubTab === "flights") openFlightModal(null);
    else if (activeLogisticsSubTab === "hotels") openHotelModal(null);
    else openDocModal(null);
  });

  // 編輯與刪除綁定
  container.querySelectorAll("[data-edit-flight]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const f = flights.find((x) => x.id === btn.dataset.editFlight);
      if (f) openFlightModal(f);
    });
  });
  container.querySelectorAll("[data-del-flight]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "刪除航班",
        message: "確定將此航班移至垃圾桶？（保留 30 天可還原）",
        confirmText: "移至垃圾桶",
        danger: true
      });
      if (!ok) return;
      try {
        await softDeleteRow(getSupabase(), "flights", btn.dataset.delFlight);
        await store.refreshActiveTrip();
        toast("航班已移至垃圾桶", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  container.querySelectorAll("[data-edit-hotel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const h = hotels.find((x) => x.id === btn.dataset.editHotel);
      if (h) openHotelModal(h);
    });
  });
  container.querySelectorAll("[data-del-hotel]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "刪除住宿",
        message: "確定將此住宿資訊移至垃圾桶？（保留 30 天可還原）",
        confirmText: "移至垃圾桶",
        danger: true
      });
      if (!ok) return;
      try {
        await softDeleteRow(getSupabase(), "hotels", btn.dataset.delHotel);
        await store.refreshActiveTrip();
        toast("住宿資訊已移至垃圾桶", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  container.querySelectorAll("[data-edit-doc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const d = documents.find((x) => x.id === btn.dataset.editDoc);
      if (d) openDocModal(d);
    });
  });
  container.querySelectorAll("[data-del-doc]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "刪除票券／文件",
        message: "確定將此文件移至垃圾桶？（保留 30 天可還原）",
        confirmText: "移至垃圾桶",
        danger: true
      });
      if (!ok) return;
      try {
        await softDeleteRow(getSupabase(), "documents", btn.dataset.delDoc);
        await store.refreshActiveTrip();
        toast("文件已移至垃圾桶", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

// ============================================================
// 分頁二：行李與行前待辦清單 (renderChecklist)
// ============================================================
export async function renderChecklist(container, ctx) {
  const { store, getSupabase, ui } = ctx;
  const { escapeHtml, toast, confirmDialog } = ui;
  const { activeTrip, tripData, isOnline } = store.state;
  if (!activeTrip) return;

  const members = (tripData.members || []).filter((m) => m.status === "active");
  const memberNameMap = new Map(members.map((m) => [m.user_id, m.nickname || "旅伴"]));
  const items = tripData.checklist || [];
  const doneCount = items.filter(isCheckDone).length;
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0;

  const filtered = items.filter((item) => {
    if (activeChecklistFilter === "all") return true;
    if (activeChecklistFilter === "todo_only") return !isCheckDone(item);
    if (activeChecklistFilter === "done_only") return isCheckDone(item);
    return (item.category || "todo") === activeChecklistFilter;
  });

  const catOpts = CHECKLIST_CATEGORIES.map(
    (c) => `<option value="${c.value}">${c.label}</option>`
  ).join("");

  const memberOpts = [
    `<option value="">共同項目（不指定）</option>`,
    ...members.map((m) => `<option value="${escapeHtml(m.user_id)}">負責人：${escapeHtml(m.nickname || "旅伴")}</option>`)
  ].join("");

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h3>🧳 行李打包與行前待辦</h3>
          <p class="text-xs text-muted" style="margin:4px 0 0;">
            已完成 <strong>${doneCount} / ${items.length}</strong> 項（${pct}%）
          </p>
        </div>
        ${
          items.length === 0
            ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-apply-packing-tpl" ${isOnline ? "" : "disabled"}>✨ 套用出國打包範本 (10項)</button>`
            : ""
        }
      </div>

      <div style="height:9px;background:var(--border-subtle);border-radius:999px;overflow:hidden;margin-bottom:16px;">
        <div style="width:${pct}%;height:100%;background:var(--brand-forest);transition:width 0.25s ease;"></div>
      </div>

      <!-- 快速新增列 -->
      <form id="form-quick-check" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
        <input name="title" class="input" style="flex:2;min-width:180px;" placeholder="輸入要帶的物品或待辦（例如：日本轉接頭、預約新幹線）" required ${isOnline ? "" : "disabled"}>
        <select name="category" class="select" style="flex:1;min-width:130px;" ${isOnline ? "" : "disabled"}>${catOpts}</select>
        <select name="assignee_user_id" class="select" style="flex:1;min-width:130px;" ${isOnline ? "" : "disabled"}>${memberOpts}</select>
        <button type="submit" class="btn btn-primary" ${isOnline ? "" : "disabled"}>+ 新增</button>
      </form>

      <!-- 篩選膠囊 -->
      <div class="pill-tabs" style="margin-bottom:14px;">
        <button type="button" class="pill-tab ${activeChecklistFilter === "all" ? "active" : ""}" data-chk-filter="all">全部 (${items.length})</button>
        <button type="button" class="pill-tab ${activeChecklistFilter === "todo_only" ? "active" : ""}" data-chk-filter="todo_only">未完成 (${items.length - doneCount})</button>
        <button type="button" class="pill-tab ${activeChecklistFilter === "done_only" ? "active" : ""}" data-chk-filter="done_only">已完成 (${doneCount})</button>
        ${CHECKLIST_CATEGORIES.map(
          (c) => `<button type="button" class="pill-tab ${activeChecklistFilter === c.value ? "active" : ""}" data-chk-filter="${c.value}">${c.label}</button>`
        ).join("")}
      </div>

      <!-- 清單內容 -->
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${
          filtered.length
            ? filtered
                .map((item) => {
                  const done = isCheckDone(item);
                  const assigneeId = item.assignee_user_id || item.assigned_to || "";
                  const assigneeName = assigneeId ? memberNameMap.get(assigneeId) : "";
                  return `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;border:1px solid var(--border-subtle);border-radius:10px;background:${done ? "var(--bg-warm-soft)" : "var(--bg-surface)"};opacity:${done ? "0.75" : "1"};">
                      <label style="display:flex;align-items:center;gap:10px;flex:1;cursor:pointer;margin:0;min-width:0;">
                        <input type="checkbox" data-toggle-chk="${escapeHtml(item.id)}" ${done ? "checked" : ""} ${isOnline ? "" : "disabled"} style="width:18px;height:18px;accent-color:var(--brand-forest);flex-shrink:0;">
                        <span style="${done ? "text-decoration:line-through;color:var(--ink-muted);" : "font-weight:500;"}">${escapeHtml(item.title)}</span>
                      </label>
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span class="badge">${escapeHtml(getChecklistCategoryLabel(item.category))}</span>
                        ${assigneeName ? `<span class="badge badge-sage">👤 ${escapeHtml(assigneeName)}</span>` : ""}
                        <button type="button" class="btn btn-danger btn-xs" data-del-chk="${escapeHtml(item.id)}" ${isOnline ? "" : "disabled"}>刪除</button>
                      </div>
                    </div>
                  `;
                })
                .join("")
            : `<p class="text-sm text-muted" style="text-align:center;padding:24px 0;">這個分類目前沒有項目。</p>`
        }
      </div>
    </div>
  `;

  // 篩選切換
  container.querySelectorAll("[data-chk-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeChecklistFilter = btn.dataset.chkFilter;
      renderChecklist(container, ctx);
    });
  });

  // 快速新增
  container.querySelector("#form-quick-check")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const btn = f.querySelector('button[type="submit"]');
    try {
      store.assertOnline("新增清單項目");
      btn.disabled = true;
      await resilientWrite(getSupabase(), "checklist_items", "insert", {
        trip_id: activeTrip.id,
        title: f.title.value.trim(),
        category: f.category.value,
        assignee_user_id: f.assignee_user_id.value || null,
        is_checked: false
      });
      f.title.value = "";
      await store.refreshActiveTrip();
      toast("已新增至清單", "ok", 2000);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  // 一鍵套用打包範本
  container.querySelector("#btn-apply-packing-tpl")?.addEventListener("click", async () => {
    try {
      store.assertOnline("套用打包範本");
      const rows = PACKING_TEMPLATE.map((t) => ({
        trip_id: activeTrip.id,
        title: t.title,
        category: t.category,
        is_checked: false
      }));
      await resilientWrite(getSupabase(), "checklist_items", "insert", rows);
      await store.refreshActiveTrip();
      toast("已匯入 10 項出國必備清單！", "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // 勾選狀態更新
  container.querySelectorAll("[data-toggle-chk]").forEach((chk) => {
    chk.addEventListener("change", async () => {
      try {
        store.assertOnline("更新勾選狀態");
        await resilientWrite(
          getSupabase(),
          "checklist_items",
          "update",
          { is_checked: chk.checked },
          "id",
          chk.dataset.toggleChk
        );
        await store.refreshActiveTrip();
      } catch (err) {
        chk.checked = !chk.checked;
        toast(err.message, "error");
      }
    });
  });

  // 軟刪除清單項目
  container.querySelectorAll("[data-del-chk]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "刪除清單項目",
        message: "確定將此項目移至垃圾桶？（保留 30 天可還原）",
        confirmText: "刪除",
        danger: true
      });
      if (!ok) return;
      try {
        await softDeleteRow(getSupabase(), "checklist_items", btn.dataset.delChk);
        await store.refreshActiveTrip();
        toast("已移除項目", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}
