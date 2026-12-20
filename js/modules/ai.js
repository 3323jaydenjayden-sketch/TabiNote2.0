// ============================================================
// TabiNote 2.0 — Gemini AI 行程規劃、局部微調與差異預覽模組
// ============================================================

let aiDraft = null; // 暫存 AI 生成結果供差異預覽

const STYLE_TAGS = [
  "慢活散策",
  "在地美食優先",
  "親子友善",
  "文青咖啡與選物",
  "鐵道交通順路",
  "雨天備案室內行程",
  "高 CP 值省錢路線"
];

// 欄位容錯寫入（與 itinerary.js 一致）
async function resilientInsert(sb, table, rows) {
  const aliasMap = {
    location_name: "location",
    location: "location_name",
    estimated_cost: "budget_estimate",
    is_done: "is_completed"
  };

  let body = rows.map((r) => ({ ...r }));
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data, error } = await sb.from(table).insert(body).select();
    if (!error) return data;

    const msg = String(error.message || "");
    const colMatch =
      msg.match(/Could not find the '([^']+)' column/i) ||
      msg.match(/column "([^"]+)" of relation/i);

    if (colMatch && colMatch[1] && body[0] && Object.prototype.hasOwnProperty.call(body[0], colMatch[1])) {
      const badCol = colMatch[1];
      const alt = aliasMap[badCol];
      body.forEach((row) => {
        const val = row[badCol];
        delete row[badCol];
        if (alt && !Object.prototype.hasOwnProperty.call(row, alt)) row[alt] = val;
      });
      continue;
    }
    throw new Error(error.message);
  }
  throw new Error("寫入 AI 行程失敗");
}

// 將後端回傳的各種可能格式標準化為 [{ day_index, title, items: [...] }]
function normalizeAiResponse(res, fallbackDayIndex = 1) {
  const raw = res?.plan || res?.data || res;
  let daysArr = [];

  if (Array.isArray(raw?.days)) {
    daysArr = raw.days;
  } else if (Array.isArray(raw?.itinerary)) {
    daysArr = raw.itinerary;
  } else if (Array.isArray(raw?.items)) {
    daysArr = [{ day_index: fallbackDayIndex, title: raw.title || `Day ${fallbackDayIndex} 建議行程`, items: raw.items }];
  } else if (Array.isArray(raw)) {
    daysArr = raw;
  }

  return daysArr
    .map((d, idx) => {
      const items = Array.isArray(d.items) ? d.items : Array.isArray(d.activities) ? d.activities : [];
      return {
        day_index: Number(d.day_index || d.day || fallbackDayIndex + idx),
        title: String(d.title || d.theme || `第 ${Number(d.day_index || d.day || idx + 1)} 天行程`).trim(),
        notes: d.notes || d.summary || "",
        items: items.map((it) => ({
          title: String(it.title || it.name || "未命名景點").trim(),
          category: ["sightseeing", "food", "transport", "shopping", "stay", "other"].includes(it.category)
            ? it.category
            : "sightseeing",
          start_time: it.start_time ? String(it.start_time).slice(0, 5) : null,
          end_time: it.end_time ? String(it.end_time).slice(0, 5) : null,
          location_name: it.location_name || it.location || it.address || null,
          estimated_cost: it.estimated_cost != null && Number.isFinite(Number(it.estimated_cost)) ? Number(it.estimated_cost) : null,
          notes: it.notes || it.description || it.tip || null
        }))
      };
    })
    .filter((d) => d.items.length > 0);
}

export async function renderAiAssistant(container, ctx) {
  const { store, getSupabase, invokeEdgeFunction, ui } = ctx;
  const { escapeHtml, toast, confirmDialog } = ui;
  const { activeTrip, tripData, isOnline } = store.state;
  if (!activeTrip) return;

  const days = [...(tripData.days || [])].sort((a, b) => a.day_index - b.day_index);
  const items = tripData.items || [];
  const canUseAi = store.canManageTrip() || true; // 所有旅伴皆可提案，套用時仍受 RLS 保護

  const dayOptions = days
    .map((d) => `<option value="${d.day_index}">Day ${d.day_index}：${escapeHtml(d.title || "")} ${d.trip_date ? `(${d.trip_date})` : ""}</option>`)
    .join("");

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h3>✨ AI 行程助手（Gemini）</h3>
          <p class="text-xs text-muted" style="margin:4px 0 0;">
            所有 AI 建議都會先呈現<strong>差異預覽</strong>，經過你確認後才會寫入旅程，舊行程也會保留在 30 天垃圾桶中。
          </p>
        </div>
        <span class="badge badge-sage">安全預覽模式</span>
      </div>

      ${
        !isOnline
          ? `<div class="callout callout-warn">目前處於離線模式，AI 行程助手需連線後才能使用。</div>`
          : ""
      }

      <form id="form-ai-plan">
        <div class="grid-3">
          <div class="field">
            <label>規劃模式</label>
            <select name="mode" id="ai-mode" class="select" ${isOnline ? "" : "disabled"}>
              <option value="adjust_day" ${days.length ? "selected" : ""}>🛠️ 局部微調／規劃指定單日</option>
              <option value="full_trip" ${days.length ? "" : "selected"}>🗺️ 規劃多日完整行程</option>
            </select>
          </div>

          <div class="field" id="ai-target-day-wrap">
            <label>目標天數</label>
            <select name="target_day_index" id="ai-target-day" class="select" ${isOnline ? "" : "disabled"}>
              ${dayOptions || `<option value="1">Day 1</option>`}
            </select>
          </div>

          <div class="field hidden" id="ai-days-count-wrap">
            <label>規劃天數</label>
            <input name="days_count" type="number" min="1" max="14" class="input" value="${Math.max(1, Math.min(14, days.length || 4))}" ${isOnline ? "" : "disabled"}>
          </div>

          <div class="field">
            <label>寫入方式（確認套用時）</label>
            <select name="apply_strategy" id="ai-strategy" class="select" ${isOnline ? "" : "disabled"}>
              <option value="replace">替換目標日現有行程（舊行程移入垃圾桶）</option>
              <option value="append">保留現有行程，附加在最後</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label>快速風格標籤（點擊加入需求）</label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${STYLE_TAGS.map(
              (tag) => `<button type="button" class="btn btn-ghost btn-xs" data-ai-tag="${escapeHtml(tag)}" ${isOnline ? "" : "disabled"}>+ ${escapeHtml(tag)}</button>`
            ).join("")}
          </div>
        </div>

        <div class="field">
          <label>告訴 AI 你的行程需求 *</label>
          <textarea name="prompt" id="ai-prompt" class="textarea" rows="3" required placeholder="例如：Day 2 想排淺草、晴空塔與藏前咖啡廳，中午吃拉麵，不要走太趕，晚上 8 點前回到上野飯店。" ${isOnline ? "" : "disabled"}></textarea>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="text-xs text-muted">目的地：<strong>${escapeHtml(activeTrip.destination_city || activeTrip.title)}</strong> ・ 主幣別：${escapeHtml(activeTrip.base_currency || "TWD")}</span>
          <button type="submit" class="btn btn-primary" id="btn-ai-run" ${isOnline && canUseAi ? "" : "disabled"}>✨ 產生 AI 行程提案</button>
        </div>
      </form>
    </div>

    <!-- AI 差異預覽區 -->
    <div id="ai-preview-container"></div>
  `;

  const modeSelect = container.querySelector("#ai-mode");
  const targetDayWrap = container.querySelector("#ai-target-day-wrap");
  const daysCountWrap = container.querySelector("#ai-days-count-wrap");
  const promptEl = container.querySelector("#ai-prompt");
  const previewContainer = container.querySelector("#ai-preview-container");

  const syncModeUi = () => {
    const isFull = modeSelect.value === "full_trip";
    targetDayWrap.classList.toggle("hidden", isFull);
    daysCountWrap.classList.toggle("hidden", !isFull);
  };
  syncModeUi();
  modeSelect.addEventListener("change", syncModeUi);

  // 風格標籤快速插入
  container.querySelectorAll("[data-ai-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tag = btn.dataset.aiTag;
      if (!promptEl.value.includes(tag)) {
        promptEl.value = promptEl.value ? `${promptEl.value.trim()}、${tag}` : `${tag}，`;
      }
      promptEl.focus();
    });
  });

  // 渲染差異預覽卡片
  const renderPreview = () => {
    if (!aiDraft || aiDraft.tripId !== activeTrip.id || !aiDraft.days.length) {
      previewContainer.innerHTML = "";
      return;
    }

    const strategy = container.querySelector("#ai-strategy")?.value || "replace";

    const dayDiffHtml = aiDraft.days
      .map((proposedDay) => {
        const existingDay = days.find((d) => d.day_index === proposedDay.day_index);
        const existingItems = existingDay
          ? items
              .filter((it) => it.day_id === existingDay.id)
              .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
          : [];

        return `
          <div class="card-warm" style="margin-bottom:14px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div>
                <span class="badge badge-forest">Day ${proposedDay.day_index}</span>
                <strong style="margin-left:6px;">${escapeHtml(proposedDay.title)}</strong>
              </div>
              <span class="text-xs text-muted">
                ${
                  existingDay
                    ? strategy === "replace"
                      ? `將替換原有 ${existingItems.length} 項 ➔ 新提案 ${proposedDay.items.length} 項`
                      : `將保留原有 ${existingItems.length} 項並附加 ${proposedDay.items.length} 項`
                    : `將自動建立新天數並加入 ${proposedDay.items.length} 項`
                }
              </span>
            </div>

            ${
              strategy === "replace" && existingItems.length
                ? `
                  <div style="margin-bottom:10px;">
                    <div class="text-xs text-muted" style="margin-bottom:5px;font-weight:700;">將被替換（移至 30 天垃圾桶）：</div>
                    ${existingItems
                      .map(
                        (oldIt) => `
                      <div class="diff-item diff-removed">
                        － ${oldIt.start_time ? `[${escapeHtml(String(oldIt.start_time).slice(0, 5))}] ` : ""}${escapeHtml(oldIt.title)}
                      </div>
                    `
                      )
                      .join("")}
                  </div>
                `
                : ""
            }

            <div>
              <div class="text-xs text-muted" style="margin-bottom:5px;font-weight:700;">AI 新增提案：</div>
              ${proposedDay.items
                .map(
                  (newIt) => `
                <div class="diff-item diff-added">
                  <div>
                    <strong>＋ ${newIt.start_time ? `[${escapeHtml(newIt.start_time)}${newIt.end_time ? `-${escapeHtml(newIt.end_time)}` : ""}] ` : ""}${escapeHtml(newIt.title)}</strong>
                    ${newIt.location_name ? `<span class="text-xs"> ・ 📍 ${escapeHtml(newIt.location_name)}</span>` : ""}
                  </div>
                  ${newIt.notes ? `<div class="text-xs" style="margin-top:3px;opacity:0.9;">${escapeHtml(newIt.notes)}</div>` : ""}
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        `;
      })
      .join("");

    previewContainer.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>🔍 套用前差異預覽</h3>
            ${aiDraft.summary ? `<p class="text-sm text-muted" style="margin:4px 0 0;">${escapeHtml(aiDraft.summary)}</p>` : ""}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-ai-discard">捨棄提案</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-ai-apply" ${isOnline ? "" : "disabled"}>✅ 確認套用至行程</button>
          </div>
        </div>
        ${dayDiffHtml}
      </div>
    `;

    previewContainer.querySelector("#btn-ai-discard")?.addEventListener("click", () => {
      aiDraft = null;
      renderPreview();
      toast("已捨棄本次 AI 提案", "info");
    });

    previewContainer.querySelector("#btn-ai-apply")?.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "套用 AI 行程提案",
        message:
          strategy === "replace"
            ? "確定要套用此 AI 提案嗎？目標天數的原有行程將會先移入 30 天垃圾桶，隨時可還原。"
            : "確定要將 AI 建議行程附加至對應天數嗎？",
        confirmText: "確認套用"
      });
      if (!ok) return;

      const applyBtn = previewContainer.querySelector("#btn-ai-apply");
      try {
        store.assertOnline("套用 AI 行程");
        applyBtn.disabled = true;
        applyBtn.textContent = "套用寫入中...";

        const sb = getSupabase();
        const nowIso = new Date().toISOString();
        const purgeIso = new Date(Date.now() + 30 * 86400 * 1000).toISOString();

        for (const pDay of aiDraft.days) {
          let targetDay = days.find((d) => d.day_index === pDay.day_index);

          // 若該天數尚未存在則先建立
          if (!targetDay) {
            let calcDate = null;
            if (activeTrip.start_date) {
              const dt = new Date(`${activeTrip.start_date}T00:00:00`);
              dt.setDate(dt.getDate() + (pDay.day_index - 1));
              calcDate = dt.toISOString().slice(0, 10);
            }
            const { data: createdDay, error: dayErr } = await sb
              .from("trip_days")
              .insert({
                trip_id: activeTrip.id,
                day_index: pDay.day_index,
                trip_date: calcDate,
                title: pDay.title
              })
              .select()
              .single();
            if (dayErr) throw new Error(dayErr.message);
            targetDay = createdDay;
          } else if (pDay.title && strategy === "replace") {
            await sb.from("trip_days").update({ title: pDay.title }).eq("id", targetDay.id);
          }

          let baseSortOrder = 0;
          if (strategy === "replace") {
            await sb
              .from("itinerary_items")
              .update({ deleted_at: nowIso, purge_after: purgeIso })
              .eq("day_id", targetDay.id)
              .is("deleted_at", null);
          } else {
            const existing = items.filter((it) => it.day_id === targetDay.id);
            baseSortOrder = existing.length ? Math.max(...existing.map((x) => x.sort_order ?? 0)) : 0;
          }

          const newRows = pDay.items.map((it, idx) => ({
            trip_id: activeTrip.id,
            day_id: targetDay.id,
            title: it.title,
            category: it.category,
            start_time: it.start_time,
            end_time: it.end_time,
            location_name: it.location_name,
            estimated_cost: it.estimated_cost,
            currency: activeTrip.base_currency || "TWD",
            notes: it.notes,
            sort_order: baseSortOrder + (idx + 1) * 10,
            is_done: false
          }));

          if (newRows.length) {
            await resilientInsert(sb, "itinerary_items", newRows);
          }
        }

        aiDraft = null;
        await store.refreshActiveTrip();
        store.setActiveTab("itinerary");
        toast("🎉 AI 行程已成功套用至每日行程！", "ok", 4500);
      } catch (err) {
        toast(`套用失敗：${err.message}`, "error");
        if (applyBtn) {
          applyBtn.disabled = false;
          applyBtn.textContent = "✅ 確認套用至行程";
        }
      }
    });
  };

  container.querySelector("#ai-strategy")?.addEventListener("change", renderPreview);

  // 若已有暫存提案先繪製出來
  renderPreview();

  // 送出 AI 規劃請求
  container.querySelector("#form-ai-plan")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const btn = container.querySelector("#btn-ai-run");
    const mode = f.mode.value;
    const targetDayIndex = Number(f.target_day_index.value || 1);
    const daysCount = Number(f.days_count.value || days.length || 3);
    const prompt = f.prompt.value.trim();

    if (!prompt) {
      toast("請輸入你的行程需求", "warn");
      return;
    }

    const targetDay = days.find((d) => d.day_index === targetDayIndex);
    const existingItems = targetDay
      ? items
          .filter((it) => it.day_id === targetDay.id)
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
          .map((it) => ({
            title: it.title,
            start_time: it.start_time,
            end_time: it.end_time,
            category: it.category,
            location: it.location_name || it.location || ""
          }))
      : [];

    try {
      store.assertOnline("呼叫 AI 行程助手");
      btn.disabled = true;
      btn.textContent = "✨ Gemini 思考規劃中...";

      const res = await invokeEdgeFunction("ai-itinerary", {
        trip_id: activeTrip.id,
        mode,
        destination: activeTrip.destination_city || activeTrip.title,
        trip_title: activeTrip.title,
        base_currency: activeTrip.base_currency || "TWD",
        day_index: mode === "adjust_day" ? targetDayIndex : null,
        days_count: mode === "full_trip" ? daysCount : 1,
        current_items: existingItems,
        prompt
      });

      const normalizedDays = normalizeAiResponse(res, mode === "adjust_day" ? targetDayIndex : 1);
      if (!normalizedDays.length) {
        throw new Error("AI 未回傳可解析的行程項目，請換個說法再試一次。");
      }

      aiDraft = {
        tripId: activeTrip.id,
        summary: res?.summary || res?.plan?.summary || "已為你產生以下行程建議，確認無誤後即可套用。",
        days: normalizedDays
      };

      renderPreview();
      toast("AI 提案已產生，請先檢視下方差異預覽！", "ok");
    } catch (err) {
      toast(err.message, "error", 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = "✨ 產生 AI 行程提案";
    }
  });
}
