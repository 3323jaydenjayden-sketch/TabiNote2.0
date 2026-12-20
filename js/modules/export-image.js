// ============================================================
// TabiNote 2.0 — 日系手帳風格行程長圖匯出模組（html2canvas）
// ============================================================

const CAT_ICONS = {
  sightseeing: "⛩️",
  food: "🍜",
  transport: "🚃",
  shopping: "🛍️",
  stay: "🏨",
  other: "📌"
};

function getThemePalette(style) {
  if (style === "dark") {
    return {
      canvas: "#131B18",
      surface: "#1B2823",
      warm: "#22332C",
      forest: "#6BA389",
      headerBg: "#1D3B2F",
      headerInk: "#F7F5ED",
      ink: "#F2EFE6",
      secondary: "#C4CFC8",
      muted: "#8FA097",
      border: "#2E433B",
      dot: "rgba(232,226,211,0.08)"
    };
  }
  return {
    canvas: "#F7F5ED",
    surface: "#FFFDF7",
    warm: "#EFE9DC",
    forest: "#234B3B",
    headerBg: "#234B3B",
    headerInk: "#F7F5ED",
    ink: "#1F2D27",
    secondary: "#4D5E56",
    muted: "#76857D",
    border: "#DDD5C4",
    dot: "rgba(35,75,59,0.09)"
  };
}

function buildPosterHtml({ trip, tripData, scope, style, includeNotes, includeLogistics, escapeHtml }) {
  const p = getThemePalette(style);
  const allDays = [...(tripData.days || [])].sort((a, b) => a.day_index - b.day_index);
  const targetDays = scope === "all" ? allDays : allDays.filter((d) => d.id === scope);
  const items = tripData.items || [];
  const flights = tripData.flights || [];
  const hotels = tripData.hotels || [];

  const dateRange = [trip.start_date, trip.end_date].filter(Boolean).join(" ～ ");

  const logisticsHtml =
    includeLogistics && (flights.length || hotels.length)
      ? `
      <div style="background:${p.warm};border:1px solid ${p.border};border-radius:14px;padding:16px 18px;margin-bottom:20px;">
        <div style="font-weight:700;font-size:14px;color:${p.forest};margin-bottom:8px;">✈️ 航班與住宿摘要</div>
        ${flights
          .map(
            (f) => `
          <div style="font-size:13px;color:${p.ink};margin-bottom:4px;">
            🛫 <strong>${escapeHtml(f.airline || "")} ${escapeHtml(f.flight_number || "")}</strong>：${escapeHtml(f.departure_airport || "")} ➔ ${escapeHtml(f.arrival_airport || "")}
          </div>
        `
          )
          .join("")}
        ${hotels
          .map(
            (h) => `
          <div style="font-size:13px;color:${p.ink};margin-bottom:4px;">
            🏨 <strong>${escapeHtml(h.name || "")}</strong>${h.check_in_date ? `（${escapeHtml(h.check_in_date)} ～ ${escapeHtml(h.check_out_date || "")}）` : ""}
          </div>
        `
          )
          .join("")}
      </div>
    `
      : "";

  const daysHtml = targetDays.length
    ? targetDays
        .map((day) => {
          const dayItems = items
            .filter((it) => it.day_id === day.id)
            .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));

          return `
            <div style="margin-bottom:22px;">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;padding-bottom:6px;border-bottom:2px dashed ${p.border};">
                <span style="display:inline-block;background:${p.forest};color:${style === "dark" ? "#101A16" : "#F7F5ED"};padding:3px 11px;border-radius:999px;font-size:12px;font-weight:700;">Day ${day.day_index}</span>
                <strong style="font-size:16px;color:${p.ink};">${escapeHtml(day.title || `第 ${day.day_index} 天`)}</strong>
                ${day.trip_date ? `<span style="margin-left:auto;font-size:12px;color:${p.muted};">${escapeHtml(day.trip_date)}</span>` : ""}
              </div>

              ${
                dayItems.length
                  ? dayItems
                      .map((it) => {
                        const icon = CAT_ICONS[it.category] || "📌";
                        const timeStr = [it.start_time, it.end_time]
                          .filter(Boolean)
                          .map((t) => String(t).slice(0, 5))
                          .join(" - ");
                        const loc = it.location_name || it.location || "";
                        const cost = it.estimated_cost ?? it.budget_estimate;
                        return `
                          <div style="display:flex;gap:12px;background:${p.surface};border:1px solid ${p.border};border-left:4px solid ${p.forest};border-radius:12px;padding:12px 14px;margin-bottom:8px;">
                            <div style="min-width:74px;font-size:12px;font-weight:700;color:${p.forest};padding-top:2px;">
                              ${timeStr ? escapeHtml(timeStr) : icon}
                            </div>
                            <div style="flex:1;min-width:0;">
                              <div style="font-size:14px;font-weight:700;color:${p.ink};">
                                ${timeStr ? `${icon} ` : ""}${escapeHtml(it.title)}
                              </div>
                              ${
                                loc || (includeNotes && cost != null && cost !== "")
                                  ? `<div style="font-size:12px;color:${p.secondary};margin-top:4px;">
                                      ${loc ? `📍 ${escapeHtml(loc)}` : ""}
                                      ${loc && includeNotes && cost != null && cost !== "" ? " ・ " : ""}
                                      ${includeNotes && cost != null && cost !== "" ? `💴 ${escapeHtml(it.currency || trip.base_currency || "TWD")} ${Number(cost).toLocaleString()}` : ""}
                                    </div>`
                                  : ""
                              }
                              ${
                                includeNotes && it.notes
                                  ? `<div style="font-size:12px;color:${p.muted};margin-top:4px;white-space:pre-line;">${escapeHtml(it.notes)}</div>`
                                  : ""
                              }
                            </div>
                          </div>
                        `;
                      })
                      .join("")
                  : `<div style="font-size:13px;color:${p.muted};padding:8px 4px;">（本日自由活動／尚未安排項目）</div>`
              }
            </div>
          `;
        })
        .join("")
    : `<div style="text-align:center;padding:30px;color:${p.muted};">尚未建立任何每日行程。</div>`;

  return `
    <div id="techo-poster-node" style="width:680px;background-color:${p.canvas};background-image:radial-gradient(${p.dot} 1px, transparent 1px);background-size:18px 18px;color:${p.ink};font-family:'Noto Sans TC',sans-serif;border-radius:18px;overflow:hidden;border:1px solid ${p.border};">
      <!-- 頂部日系手帳封條 -->
      <div style="background:${p.headerBg};color:${p.headerInk};padding:26px 28px 22px;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
          <span style="font-size:12px;letter-spacing:2px;opacity:0.88;font-weight:700;">TABINOTE 2.0 TRAVEL JOURNAL</span>
          ${trip.destination_city ? `<span style="font-size:12px;background:rgba(255,255,255,0.16);padding:3px 10px;border-radius:999px;">📍 ${escapeHtml(trip.destination_city)}</span>` : ""}
        </div>
        <div style="font-family:'Zen Maru Gothic','Noto Sans TC',sans-serif;font-size:26px;font-weight:700;line-height:1.3;">
          ${escapeHtml(trip.title)}
        </div>
        <div style="font-size:13px;opacity:0.88;margin-top:8px;">
          ${dateRange ? `📅 ${escapeHtml(dateRange)} ・ ` : ""}共 ${targetDays.length} 天行程
        </div>
      </div>

      <!-- 主體內容 -->
      <div style="padding:24px 28px 20px;">
        ${logisticsHtml}
        ${daysHtml}
      </div>

      <!-- 底部印記 -->
      <div style="padding:14px 28px 20px;border-top:1px solid ${p.border};display:flex;justify-content:space-between;align-items:center;font-size:11px;color:${p.muted};">
        <span>📒 TabiNote 2.0｜日系旅遊手帳</span>
        <span>匯出日期：${new Date().toISOString().slice(0, 10)}</span>
      </div>
    </div>
  `;
}

export async function openExportImageModal(ctx) {
  const { store, ui } = ctx;
  const { escapeHtml, toast, openModal } = ui;
  const { activeTrip, tripData } = store.state;
  if (!activeTrip) return;

  const days = [...(tripData.days || [])].sort((a, b) => a.day_index - b.day_index);
  const dayOpts = [
    `<option value="all">全部天數（完整行程長圖）</option>`,
    ...days.map((d) => `<option value="${escapeHtml(d.id)}">僅匯出 Day ${d.day_index}（${escapeHtml(d.title || "")}）</option>`)
  ].join("");

  openModal({
    title: "📸 匯出日系手帳行程圖",
    size: "lg",
    contentHtml: `
      <div class="grid-2" style="margin-bottom:12px;">
        <div class="field" style="margin:0;">
          <label>匯出範圍</label>
          <select id="exp-img-scope" class="select">${dayOpts}</select>
        </div>
        <div class="field" style="margin:0;">
          <label>手帳配色風格</label>
          <select id="exp-img-style" class="select">
            <option value="light">☀️ 經典奶油白手帳風</option>
            <option value="dark">🌙 深夜森林深色風</option>
          </select>
        </div>
      </div>

      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px;font-size:0.86rem;">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="exp-img-notes" checked style="accent-color:var(--brand-forest);"> 顯示備註與預估花費
        </label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="exp-img-logistics" checked style="accent-color:var(--brand-forest);"> 顯示航班與住宿摘要
        </label>
      </div>

      <div style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:14px;">
        <span class="text-xs text-muted">提示：手機版若未自動下載，產生後可直接長按下方成品圖儲存至相簿。</span>
        <button type="button" class="btn btn-primary" id="btn-generate-png">✨ 生成高清 PNG 行程圖</button>
      </div>

      <!-- 成品圖輸出結果區（供 iOS 長按存圖） -->
      <div id="exp-img-output" class="hidden" style="margin-bottom:16px;text-align:center;"></div>

      <!-- 預覽捲動框 -->
      <div style="border:1px solid var(--border-subtle);border-radius:12px;background:var(--bg-warm-soft);padding:14px;max-height:52dvh;overflow:auto;">
        <div id="exp-img-preview-stage" style="display:inline-block;"></div>
      </div>
    `,
    onMount(panel) {
      const scopeEl = panel.querySelector("#exp-img-scope");
      const styleEl = panel.querySelector("#exp-img-style");
      const notesEl = panel.querySelector("#exp-img-notes");
      const logEl = panel.querySelector("#exp-img-logistics");
      const stage = panel.querySelector("#exp-img-preview-stage");
      const outputBox = panel.querySelector("#exp-img-output");
      const genBtn = panel.querySelector("#btn-generate-png");

      const updateStage = () => {
        outputBox.classList.add("hidden");
        outputBox.innerHTML = "";
        stage.innerHTML = buildPosterHtml({
          trip: activeTrip,
          tripData,
          scope: scopeEl.value,
          style: styleEl.value,
          includeNotes: notesEl.checked,
          includeLogistics: logEl.checked,
          escapeHtml
        });
      };

      scopeEl.addEventListener("change", updateStage);
      styleEl.addEventListener("change", updateStage);
      notesEl.addEventListener("change", updateStage);
      logEl.addEventListener("change", updateStage);
      updateStage();

      genBtn.addEventListener("click", async () => {
        if (!window.html2canvas) {
          toast("圖片渲染函式庫尚未載入完成，請稍候再試或檢查網路。", "error");
          return;
        }
        const node = stage.querySelector("#techo-poster-node");
        if (!node) return;

        try {
          genBtn.disabled = true;
          genBtn.textContent = "🎨 渲染高清圖片中...";

          const canvas = await window.html2canvas(node, {
            scale: 2,
            useCORS: true,
            backgroundColor: null,
            logging: false
          });

          const dataUrl = canvas.toDataURL("image/png");
          const safeTitle = (activeTrip.title || "tabinote").replace(/[\\/:*?"<>|\s]+/g, "_");
          const fileName = `TabiNote_${safeTitle}_${new Date().toISOString().slice(0, 10)}.png`;

          // 觸發自動下載
          const a = document.createElement("a");
          a.href = dataUrl;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          a.remove();

          // 同步顯示成品圖方便 iPhone / iPad 長按存入相簿
          outputBox.classList.remove("hidden");
          outputBox.innerHTML = `
            <div class="callout callout-ok" style="text-align:left;">
              🎉 高清行程圖已生成！電腦版已自動下載；若使用 iPhone / iPad，請直接<strong>長按下圖 ➔「儲存到照片」</strong>。
            </div>
            <img src="${dataUrl}" alt="TabiNote 行程圖" style="max-width:100%;border-radius:12px;border:1px solid var(--border-subtle);box-shadow:var(--shadow-md);">
          `;

          toast("行程圖已生成完成！", "ok");
        } catch (err) {
          toast(`圖片匯出失敗：${err.message}`, "error");
        } finally {
          genBtn.disabled = false;
          genBtn.textContent = "✨ 生成高清 PNG 行程圖";
        }
      });
    }
  });
}
