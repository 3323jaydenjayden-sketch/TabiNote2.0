// ============================================================
// TabiNote 2.0 — 雲端／本機備份與 30 天垃圾桶還原模組
// ============================================================

let activeSystemTab = "trash";

const TRASH_TABLES = [
  { table: "trips", label: "📘 旅程", titleField: "title", scope: "owned" },
  { table: "trip_days", label: "📅 天數", titleField: "title", scope: "trip" },
  { table: "itinerary_items", label: "🗺️ 行程項目", titleField: "title", scope: "trip" },
  { table: "expenses", label: "💴 旅費紀錄", titleField: "title", scope: "trip" },
  { table: "flights", label: "✈️ 航班", titleField: "flight_number", scope: "trip" },
  { table: "hotels", label: "🏨 住宿", titleField: "name", scope: "trip" },
  { table: "documents", label: "🎟️ 票券文件", titleField: "title", scope: "trip" },
  { table: "checklist_items", label: "🧳 行李清單", titleField: "title", scope: "trip" }
];

function calcDaysLeft(purgeAfter, deletedAt) {
  const target = purgeAfter
    ? new Date(purgeAfter)
    : deletedAt
    ? new Date(new Date(deletedAt).getTime() + 30 * 86400 * 1000)
    : null;
  if (!target || Number.isNaN(target.getTime())) return 30;
  return Math.max(0, Math.ceil((target.getTime() - Date.now()) / 86400000));
}

function downloadJsonFile(filename, dataObj) {
  const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function renderSystem(container, ctx) {
  const { store, getSupabase, invokeEdgeFunction, ui } = ctx;
  const { escapeHtml, toast, confirmDialog } = ui;
  const { activeTrip, tripData, isOnline } = store.state;
  if (!activeTrip) return;

  const canManage = store.canManageTrip();

  container.innerHTML = `
    <div class="card">
      <div class="card-header" style="margin-bottom:10px;">
        <div>
          <h3>🗂️ 備份中心與 30 天垃圾桶</h3>
          <p class="text-xs text-muted" style="margin:4px 0 0;">
            所有刪除項目都會保留 30 天緩衝期；你也可以隨時將旅程資料下載成 JSON 檔案留存。
          </p>
        </div>
      </div>

      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${activeSystemTab === "trash" ? "active" : ""}" data-sys-tab="trash">🗑️ 30 天垃圾桶</button>
        <button type="button" class="pill-tab ${activeSystemTab === "backups" ? "active" : ""}" data-sys-tab="backups">☁️ 雲端與本機備份</button>
      </div>
    </div>

    <div id="system-content-area"></div>
  `;

  container.querySelectorAll("[data-sys-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeSystemTab = btn.dataset.sysTab;
      renderSystem(container, ctx);
    });
  });

  const contentArea = container.querySelector("#system-content-area");

  // ============================================================
  // 分頁 1：30 天垃圾桶還原
  // ============================================================
  if (activeSystemTab === "trash") {
    if (!isOnline) {
      contentArea.innerHTML = `<div class="callout callout-warn">離線模式無法讀取雲端垃圾桶，請待網路恢復後操作。</div>`;
      return;
    }

    contentArea.innerHTML = `<div class="card text-sm text-muted">正在讀取 30 天垃圾桶內容...</div>`;

    const sb = getSupabase();
    const results = await Promise.all(
      TRASH_TABLES.map(async (meta) => {
        try {
          let q = sb.from(meta.table).select("*").not("deleted_at", "is", null).order("deleted_at", { ascending: false }).limit(50);
          if (meta.scope === "trip") {
            q = q.eq("trip_id", activeTrip.id);
          }
          const { data, error } = await q;
          if (error || !data) return [];
          return data.map((row) => ({
            ...meta,
            id: row.id,
            displayTitle:
              meta.table === "flights"
                ? `${row.airline || ""} ${row.flight_number || "航班"}`.trim()
                : row[meta.titleField] || row.title || row.name || "未命名項目",
            deleted_at: row.deleted_at,
            purge_after: row.purge_after
          }));
        } catch {
          return [];
        }
      })
    );

    const trashItems = results.flat().sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));

    if (!trashItems.length) {
      contentArea.innerHTML = `
        <div class="card techo-paper" style="text-align:center;padding:40px 20px;">
          <div style="font-size:2rem;margin-bottom:8px;">✨</div>
          <h4>垃圾桶目前是空的</h4>
          <p class="text-sm text-muted" style="margin:6px 0 0;">刪除的行程、記帳、機酒或旅程都會暫存在這裡 30 天供隨時還原。</p>
        </div>
      `;
      return;
    }

    contentArea.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h4>🗑️ 已刪除項目（共 ${trashItems.length} 筆）</h4>
          <span class="text-xs text-muted">到期後系統將自動永久清除</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>類型</th>
                <th>項目名稱</th>
                <th>刪除日期</th>
                <th>剩餘保留</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${trashItems
                .map((item) => {
                  const daysLeft = calcDaysLeft(item.purge_after, item.deleted_at);
                  return `
                    <tr>
                      <td><span class="badge">${escapeHtml(item.label)}</span></td>
                      <td><strong>${escapeHtml(item.displayTitle)}</strong></td>
                      <td class="text-xs text-muted">${escapeHtml(String(item.deleted_at || "").slice(0, 10))}</td>
                      <td><span class="badge ${daysLeft <= 5 ? "badge-danger" : "badge-warn"}">剩 ${daysLeft} 天</span></td>
                      <td>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-secondary btn-xs" data-restore-table="${escapeHtml(item.table)}" data-restore-id="${escapeHtml(item.id)}">♻️ 還原</button>
                          ${
                            canManage
                              ? `<button type="button" class="btn btn-danger btn-xs" data-purge-table="${escapeHtml(item.table)}" data-purge-id="${escapeHtml(item.id)}">永久刪除</button>`
                              : ""
                          }
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    // 還原項目
    contentArea.querySelectorAll("[data-restore-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const table = btn.dataset.restoreTable;
        const id = btn.dataset.restoreId;
        try {
          store.assertOnline("還原項目");
          const { error } = await sb
            .from(table)
            .update({ deleted_at: null, purge_after: null })
            .eq("id", id);
          if (error) throw new Error(error.message);

          // 若還原整天行程，順便將同一時間被連動刪除的子行程一併還原
          if (table === "trip_days") {
            await sb.from("itinerary_items").update({ deleted_at: null, purge_after: null }).eq("day_id", id);
          }

          await store.refreshActiveTrip();
          toast("已成功還原項目！", "ok");
          renderSystem(container, ctx);
        } catch (err) {
          toast(`還原失敗：${err.message}`, "error");
        }
      });
    });

    // 永久刪除
    contentArea.querySelectorAll("[data-purge-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: "確定要永久刪除？",
          message: "此操作無法復原，該筆資料將立即從資料庫徹底移除。",
          confirmText: "永久刪除",
          danger: true
        });
        if (!ok) return;
        try {
          store.assertOnline("永久刪除項目");
          const { error } = await sb.from(btn.dataset.purgeTable).delete().eq("id", btn.dataset.purgeId);
          if (error) throw new Error(error.message);
          toast("已永久刪除該筆資料", "ok");
          renderSystem(container, ctx);
        } catch (err) {
          toast(`刪除失敗：${err.message}`, "error");
        }
      });
    });

    return;
  }

  // ============================================================
  // 分頁 2：雲端加密備份與本機 JSON 下載
  // ============================================================
  contentArea.innerHTML = `
    <div class="grid-2">
      <!-- 本機 JSON 匯出 -->
      <div class="card">
        <div class="card-header">
          <h4>💾 本機 JSON 備份下載</h4>
          <span class="badge badge-ok">離線可用</span>
        </div>
        <p class="text-sm text-muted" style="margin:0 0 14px;">
          將目前旅程《${escapeHtml(activeTrip.title)}》的所有行程、分帳、機酒與清單打包下載為 JSON 檔案，保存在你的手機或電腦。
        </p>
        <button type="button" class="btn btn-secondary" id="btn-export-local-json">⬇️ 下載本機 JSON 備份</button>
      </div>

      <!-- 雲端加密備份 -->
      <div class="card">
        <div class="card-header">
          <h4>☁️ 雲端加密快照（Edge Function）</h4>
          <span class="badge badge-sage">AES-GCM</span>
        </div>
        <p class="text-sm text-muted" style="margin:0 0 14px;">
          呼叫後端 <code>backups</code> 函式建立加密快照並保存於雲端資料庫（僅 Owner / Admin 可觸發）。
        </p>
        <button type="button" class="btn btn-primary" id="btn-trigger-cloud-backup" ${isOnline && canManage ? "" : "disabled"}>
          ☁️ 立即建立雲端備份
        </button>
      </div>
    </div>

    <div class="card" style="margin-top:16px;">
      <div class="card-header">
        <h4>📜 雲端備份紀錄</h4>
        <button type="button" class="btn btn-ghost btn-xs" id="btn-reload-backups" ${isOnline ? "" : "disabled"}>🔄 重新整理</button>
      </div>
      <div id="cloud-backups-list" class="text-sm text-muted">載入備份紀錄中...</div>
    </div>
  `;

  // 本機 JSON 匯出
  contentArea.querySelector("#btn-export-local-json")?.addEventListener("click", () => {
    const safeName = (activeTrip.title || "tabinote").replace(/[\\/:*?"<>|\s]+/g, "_");
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadJsonFile(`TabiNote_${safeName}_${dateStamp}.json`, {
      schema_version: "2.0",
      exported_at: new Date().toISOString(),
      trip: activeTrip,
      data: tripData
    });
    toast("已開始下載本機 JSON 備份檔", "ok");
  });

  const listEl = contentArea.querySelector("#cloud-backups-list");

  const loadCloudBackups = async () => {
    if (!isOnline) {
      listEl.innerHTML = `<span class="text-muted">離線狀態無法檢視雲端備份紀錄。</span>`;
      return;
    }

    let rows = [];
    try {
      const { data, error } = await getSupabase()
        .from("trip_backups")
        .select("id, created_at, trigger_type, size_bytes, checksum")
        .eq("trip_id", activeTrip.id)
        .order("created_at", { ascending: false })
        .limit(15);

      if (!error && data) {
        rows = data;
      } else {
        const res = await invokeEdgeFunction("backups", { action: "list", trip_id: activeTrip.id });
        rows = res?.backups || [];
      }
    } catch (err) {
      listEl.innerHTML = `<span class="text-muted">尚無可讀取的雲端備份紀錄（${escapeHtml(err.message)}）</span>`;
      return;
    }

    if (!rows.length) {
      listEl.innerHTML = `<p class="text-sm text-muted">此旅程尚未建立雲端加密快照。</p>`;
      return;
    }

    listEl.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>備份時間</th>
              <th>觸發來源</th>
              <th>大小</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map((r) => {
                const timeStr = r.created_at ? String(r.created_at).slice(0, 19).replace("T", " ") : "-";
                const kb = r.size_bytes ? `${(r.size_bytes / 1024).toFixed(1)} KB` : "-";
                return `
                  <tr>
                    <td>${escapeHtml(timeStr)}</td>
                    <td><span class="badge">${escapeHtml(r.trigger_type || "manual")}</span></td>
                    <td class="text-xs text-muted">${escapeHtml(kb)}</td>
                    <td>
                      <button type="button" class="btn btn-secondary btn-xs" data-download-backup="${escapeHtml(r.id)}">⬇️ 解密下載</button>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    listEl.querySelectorAll("[data-download-backup]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          btn.disabled = true;
          const res = await invokeEdgeFunction("backups", {
            action: "download",
            trip_id: activeTrip.id,
            backup_id: btn.dataset.downloadBackup
          });
          const payload = res?.snapshot || res?.data || res;
          downloadJsonFile(`TabiNote_CloudBackup_${btn.dataset.downloadBackup.slice(0, 8)}.json`, payload);
          toast("雲端備份已解密並下載！", "ok");
        } catch (err) {
          toast(err.message, "error");
        } finally {
          btn.disabled = false;
        }
      });
    });
  };

  loadCloudBackups();

  contentArea.querySelector("#btn-reload-backups")?.addEventListener("click", loadCloudBackups);

  contentArea.querySelector("#btn-trigger-cloud-backup")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    try {
      store.assertOnline("建立雲端備份");
      btn.disabled = true;
      btn.textContent = "☁️ 加密備份中...";
      await invokeEdgeFunction("backups", {
        action: "create",
        trip_id: activeTrip.id
      });
      toast("☁️ 雲端加密備份建立完成！", "ok");
      loadCloudBackups();
    } catch (err) {
      toast(err.message, "error", 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = "☁️ 立即建立雲端備份";
    }
  });
}
