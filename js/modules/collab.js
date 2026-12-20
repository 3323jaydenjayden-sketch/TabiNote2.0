// ============================================================
// TabiNote 2.0 — 旅伴管理、角色權限與邀請碼協作模組
// ============================================================

const ROLE_INFO = {
  owner: { label: "👑 Owner（擁有者）", badge: "badge-forest", desc: "完整權限，可管理成員、移交角色、備份與刪除旅程" },
  admin: { label: "🛡️ Admin（協作管理）", badge: "badge-sage", desc: "可修改旅程設定、建立邀請碼、使用 AI 助手與管理行程" },
  member: { label: "🧳 Member（旅伴）", badge: "", desc: "可共同編輯每日行程、記帳分帳、機酒與行李清單" }
};

function buildInviteUrl(code) {
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?invite=${encodeURIComponent(code)}`;
}

async function copyToClipboard(text, toast, okMsg = "已複製至剪貼簿") {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, "ok", 2500);
  } catch {
    toast("無法自動複製，請手動選取內容複製", "warn");
  }
}

export async function renderCollab(container, ctx) {
  const { store, getSupabase, invokeEdgeFunction, ui } = ctx;
  const { escapeHtml, toast, confirmDialog } = ui;
  const { activeTrip, tripData, user, myRole, isOnline } = store.state;
  if (!activeTrip) return;

  const canManage = store.canManageTrip();
  const isOwner = store.isOwner();
  const members = (tripData.members || []).filter((m) => m.status === "active");
  const me = members.find((m) => m.user_id === user?.id);

  container.innerHTML = `
    <!-- 我的旅程身分與暱稱 -->
    <div class="card">
      <div class="card-header">
        <div>
          <h3>👥 旅伴與協作管理</h3>
          <p class="text-xs text-muted" style="margin:4px 0 0;">
            你在本旅程的角色：<strong>${escapeHtml(ROLE_INFO[myRole]?.label || "Member")}</strong> — ${escapeHtml(ROLE_INFO[myRole]?.desc || "")}
          </p>
        </div>
        ${
          !isOwner
            ? `<button type="button" class="btn btn-danger btn-sm" id="btn-leave-trip" ${isOnline ? "" : "disabled"}>退出此旅程</button>`
            : ""
        }
      </div>

      <form id="form-my-nickname" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
        <div class="field" style="flex:1;min-width:200px;margin:0;">
          <label>我在此旅程顯示的暱稱（會顯示在分帳與清單負責人）</label>
          <input name="nickname" class="input" value="${escapeHtml(me?.nickname || store.state.profile?.display_name || "")}" required maxlength="30" ${isOnline ? "" : "disabled"}>
        </div>
        <button type="submit" class="btn btn-secondary" ${isOnline ? "" : "disabled"}>更新暱稱</button>
      </form>
    </div>

    <!-- 旅伴成員清單 -->
    <div class="card">
      <div class="card-header">
        <h3>🧳 目前旅伴 (${members.length} 位)</h3>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>旅伴暱稱</th>
              <th>角色權限</th>
              <th>加入日期</th>
              ${canManage ? `<th>管理操作</th>` : ""}
            </tr>
          </thead>
          <tbody>
            ${members
              .map((m) => {
                const isSelf = m.user_id === user?.id;
                const roleMeta = ROLE_INFO[m.role] || ROLE_INFO.member;
                const joinedStr = m.joined_at ? String(m.joined_at).slice(0, 10) : "-";
                const canRemoveThis =
                  !isSelf &&
                  ((isOwner && m.role !== "owner") || (myRole === "admin" && m.role === "member"));

                return `
                  <tr>
                    <td>
                      <strong>${escapeHtml(m.nickname || "旅伴")}</strong>
                      ${isSelf ? `<span class="badge badge-ok" style="margin-left:6px;">我</span>` : ""}
                    </td>
                    <td>
                      ${
                        isOwner && !isSelf && m.role !== "owner"
                          ? `
                            <select class="select select-sm" data-change-role="${escapeHtml(m.id)}" style="width:auto;" ${isOnline ? "" : "disabled"}>
                              <option value="admin" ${m.role === "admin" ? "selected" : ""}>🛡️ Admin</option>
                              <option value="member" ${m.role === "member" ? "selected" : ""}>🧳 Member</option>
                            </select>
                          `
                          : `<span class="badge ${roleMeta.badge}">${escapeHtml(roleMeta.label)}</span>`
                      }
                    </td>
                    <td class="text-xs text-muted">${escapeHtml(joinedStr)}</td>
                    ${
                      canManage
                        ? `
                          <td>
                            ${
                              canRemoveThis
                                ? `<button type="button" class="btn btn-danger btn-xs" data-remove-member="${escapeHtml(m.id)}" data-member-name="${escapeHtml(m.nickname || "旅伴")}" ${isOnline ? "" : "disabled"}>移出旅程</button>`
                                : `<span class="text-xs text-muted">—</span>`
                            }
                          </td>
                        `
                        : ""
                    }
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </div>

    <!-- 邀請新旅伴（Owner / Admin 專屬） -->
    ${
      canManage
        ? `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>✉️ 邀請新旅伴加入</h3>
            <p class="text-xs text-muted" style="margin:4px 0 0;">產生 8 碼一次性／限時邀請碼與專屬連結；若填入 Email 且後端已設定 Resend，系統將同步寄出邀請信。</p>
          </div>
        </div>

        <form id="form-create-invite">
          <div class="grid-3">
            <div class="field">
              <label>指定受邀 Email（選填，留空則為通用邀請碼）</label>
              <input name="invited_email" type="email" class="input" placeholder="friend@example.com" ${isOnline ? "" : "disabled"}>
            </div>
            <div class="field">
              <label>加入後賦予角色</label>
              <select name="role" class="select" ${isOnline ? "" : "disabled"}>
                <option value="member">🧳 Member（一般旅伴）</option>
                ${isOwner ? `<option value="admin">🛡️ Admin（協作管理員）</option>` : ""}
              </select>
            </div>
            <div class="field">
              <label>有效期限</label>
              <select name="expires_in_hours" class="select" ${isOnline ? "" : "disabled"}>
                <option value="24">24 小時</option>
                <option value="72" selected>3 天（72 小時）</option>
                <option value="168">7 天（168 小時）</option>
              </select>
            </div>
          </div>
          <button type="submit" class="btn btn-primary" ${isOnline ? "" : "disabled"}>🔑 產生邀請碼與連結</button>
        </form>

        <!-- 剛產生的邀請碼提示卡 -->
        <div id="new-invite-result" class="callout callout-ok hidden" style="margin-top:16px;"></div>

        <!-- 有效邀請清單 -->
        <div style="margin-top:18px;">
          <h4 style="font-size:0.95rem;margin-bottom:10px;">📋 邀請紀錄與狀態</h4>
          <div id="invite-list-box" class="text-sm text-muted">讀取邀請清單中...</div>
        </div>
      </div>
    `
        : `
      <div class="callout callout-info">
        需要邀請其他旅伴嗎？請聯繫本旅程的 <strong>Owner</strong> 或 <strong>Admin</strong> 產生邀請碼。
      </div>
    `
    }
  `;

  // 1. 更新自己的暱稱
  container.querySelector("#form-my-nickname")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nickname = e.currentTarget.nickname.value.trim();
    if (!nickname || !me) return;
    try {
      store.assertOnline("更新暱稱");
      const { error } = await getSupabase()
        .from("trip_members")
        .update({ nickname })
        .eq("id", me.id);
      if (error) throw new Error(error.message);
      await store.refreshActiveTrip();
      toast("旅伴暱稱已更新", "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // 2. Owner 變更成員角色
  container.querySelectorAll("[data-change-role]").forEach((sel) => {
    sel.addEventListener("change", async () => {
      try {
        store.assertOnline("變更成員角色");
        const { error } = await getSupabase()
          .from("trip_members")
          .update({ role: sel.value })
          .eq("id", sel.dataset.changeRole);
        if (error) throw new Error(error.message);
        await store.refreshActiveTrip();
        toast("已更新旅伴權限角色", "ok");
      } catch (err) {
        toast(err.message, "error");
        await store.refreshActiveTrip();
      }
    });
  });

  // 3. 移出成員
  container.querySelectorAll("[data-remove-member]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const name = btn.dataset.memberName;
      const ok = await confirmDialog({
        title: "移出旅伴",
        message: `確定要將「${name}」移出《${activeTrip.title}》嗎？對方將立即失去此旅程的檢視與編輯權限，歷史記帳紀錄仍會保留。`,
        confirmText: "移出旅程",
        danger: true
      });
      if (!ok) return;
      try {
        store.assertOnline("移出成員");
        const { error } = await getSupabase()
          .from("trip_members")
          .update({ status: "removed" })
          .eq("id", btn.dataset.removeMember);
        if (error) throw new Error(error.message);
        await store.refreshActiveTrip();
        toast(`已將 ${name} 移出旅程`, "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  // 4. 非 Owner 主動退出旅程
  container.querySelector("#btn-leave-trip")?.addEventListener("click", async () => {
    if (!me) return;
    const ok = await confirmDialog({
      title: "退出此旅程",
      message: `確定要退出《${activeTrip.title}》嗎？退出後需要重新取得邀請碼才能再次加入。`,
      confirmText: "確定退出",
      danger: true
    });
    if (!ok) return;
    try {
      store.assertOnline("退出旅程");
      const { error } = await getSupabase()
        .from("trip_members")
        .update({ status: "left" })
        .eq("id", me.id);
      if (error) throw new Error(error.message);
      await store.loadTrips();
      const next = store.state.trips[0];
      if (next) await store.selectTrip(next.id, { forceRefresh: true });
      else store.setActiveNotebookId("all");
      toast("已退出該旅程", "ok");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // 5. 邀請碼管理（Owner / Admin）
  if (!canManage) return;

  const listBox = container.querySelector("#invite-list-box");
  const resultBox = container.querySelector("#new-invite-result");

  const loadInvites = async () => {
    if (!isOnline) {
      listBox.innerHTML = `<span class="text-muted">離線模式無法讀取最新邀請紀錄。</span>`;
      return;
    }

    let invites = [];
    try {
      const { data, error } = await getSupabase()
        .from("trip_invites")
        .select("*")
        .eq("trip_id", activeTrip.id)
        .order("created_at", { ascending: false })
        .limit(20);

      if (!error && data) {
        invites = data;
      } else {
        const res = await invokeEdgeFunction("invites", { action: "list", trip_id: activeTrip.id });
        invites = res?.invites || [];
      }
    } catch (err) {
      listBox.innerHTML = `<span class="text-muted">讀取邀請清單失敗：${escapeHtml(err.message)}</span>`;
      return;
    }

    if (!invites.length) {
      listBox.innerHTML = `<p class="text-sm text-muted">尚未建立任何邀請碼。</p>`;
      return;
    }

    listBox.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>邀請碼</th>
              <th>受邀對象</th>
              <th>角色</th>
              <th>狀態 / 到期時間</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${invites
              .map((inv) => {
                const code = inv.invite_code || inv.code || "";
                const targetEmail = inv.invited_email || inv.email || "不限帳號（通用）";
                const isExpired = inv.expires_at && new Date(inv.expires_at) < new Date();
                const status =
                  inv.status === "revoked"
                    ? "已撤銷"
                    : inv.status === "accepted" || inv.used_at
                    ? "已使用"
                    : isExpired
                    ? "已過期"
                    : "有效中";
                const isActive = status === "有效中";
                const badgeCls = isActive ? "badge-ok" : status === "已使用" ? "badge-sage" : "badge-danger";

                return `
                  <tr>
                    <td><strong style="letter-spacing:2px;font-family:monospace;">${escapeHtml(code)}</strong></td>
                    <td class="text-xs">${escapeHtml(targetEmail)}</td>
                    <td><span class="badge">${escapeHtml(inv.role || "member")}</span></td>
                    <td>
                      <span class="badge ${badgeCls}">${status}</span>
                      ${inv.expires_at ? `<div class="text-xs text-muted" style="margin-top:3px;">至 ${escapeHtml(String(inv.expires_at).slice(0, 16).replace("T", " "))}</div>` : ""}
                    </td>
                    <td>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${
                          isActive && code
                            ? `<button type="button" class="btn btn-secondary btn-xs" data-copy-invite="${escapeHtml(code)}">複製連結</button>`
                            : ""
                        }
                        ${
                          isActive
                            ? `<button type="button" class="btn btn-danger btn-xs" data-revoke-invite="${escapeHtml(inv.id)}">撤銷</button>`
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
    `;

    listBox.querySelectorAll("[data-copy-invite]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = buildInviteUrl(btn.dataset.copyInvite);
        copyToClipboard(url, toast, "已複製旅程邀請連結，可直接傳給旅伴！");
      });
    });

    listBox.querySelectorAll("[data-revoke-invite]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const inviteId = btn.dataset.revokeInvite;
        try {
          store.assertOnline("撤銷邀請碼");
          await invokeEdgeFunction("invites", {
            action: "revoke",
            trip_id: activeTrip.id,
            invite_id: inviteId
          });
          toast("已撤銷該組邀請碼", "ok");
          loadInvites();
        } catch (err) {
          // 若後端不支援 revoke action，嘗試直接透過 RLS 更新狀態
          const { error } = await getSupabase()
            .from("trip_invites")
            .update({ status: "revoked" })
            .eq("id", inviteId);
          if (error) toast(err.message, "error");
          else {
            toast("已撤銷該組邀請碼", "ok");
            loadInvites();
          }
        }
      });
    });
  };

  loadInvites();

  // 建立新邀請碼
  container.querySelector("#form-create-invite")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const btn = f.querySelector('button[type="submit"]');
    try {
      store.assertOnline("建立邀請碼");
      btn.disabled = true;
      btn.textContent = "產生中...";

      const res = await invokeEdgeFunction("invites", {
        action: "create",
        trip_id: activeTrip.id,
        role: f.role.value,
        invited_email: f.invited_email.value.trim() || null,
        expires_in_hours: Number(f.expires_in_hours.value || 72)
      });

      const code = res?.invite_code || res?.code || res?.invite?.invite_code || "";
      const link = res?.invite_url || (code ? buildInviteUrl(code) : "");

      resultBox.classList.remove("hidden");
      resultBox.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <strong>🎉 邀請碼已產生：<span style="font-family:monospace;font-size:1.15rem;letter-spacing:3px;">${escapeHtml(code)}</span></strong>
            <div class="text-xs" style="margin-top:4px;word-break:break-all;">${escapeHtml(link)}</div>
            ${res?.email_sent ? `<div class="text-xs" style="margin-top:4px;">📧 已同步寄送邀請信至指定信箱。</div>` : ""}
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-copy-new-code">複製邀請碼</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-copy-new-link">複製邀請連結</button>
          </div>
        </div>
      `;

      resultBox.querySelector("#btn-copy-new-code")?.addEventListener("click", () => {
        copyToClipboard(code, toast, "已複製 8 碼邀請碼！");
      });
      resultBox.querySelector("#btn-copy-new-link")?.addEventListener("click", () => {
        copyToClipboard(link, toast, "已複製邀請連結！");
      });

      f.invited_email.value = "";
      toast("邀請碼建立成功！", "ok");
      loadInvites();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "🔑 產生邀請碼與連結";
    }
  });
}
