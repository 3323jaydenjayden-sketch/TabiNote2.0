// ============================================================
// TabiNote 2.0 — 多幣別旅費、即時匯率與旅伴分帳結算模組
// ============================================================

const EXPENSE_CATEGORIES = [
  { value: "food", label: "🍜 餐飲" },
  { value: "transport", label: "🚃 交通" },
  { value: "stay", label: "🏨 住宿" },
  { value: "ticket", label: "🎟️ 門票體驗" },
  { value: "shopping", label: "🛍️ 購物伴手禮" },
  { value: "other", label: "🧾 其他" }
];

let activeCategoryFilter = "all";

// ============================================================
// 免費即時匯率查詢（6 小時本機快取）
// ============================================================
async function fetchExchangeRate(fromCurrency, toCurrency) {
  if (!fromCurrency || !toCurrency || fromCurrency === toCurrency) return 1;
  const cacheKey = `tabinote_v2_fx_${fromCurrency}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached && Date.now() - cached.fetchedAt < 6 * 3600 * 1000 && cached.rates?.[toCurrency]) {
      return Number(cached.rates[toCurrency]);
    }
    if (!navigator.onLine) return cached?.rates?.[toCurrency] ? Number(cached.rates[toCurrency]) : 1;
  } catch {
    // 忽略快取解析錯誤
  }

  try {
    const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(fromCurrency)}`);
    const json = await res.json();
    if (json?.result === "success" && json?.rates) {
      localStorage.setItem(cacheKey, JSON.stringify({ rates: json.rates, fetchedAt: Date.now() }));
      if (json.rates[toCurrency]) return Number(json.rates[toCurrency]);
    }
  } catch {
    // 網路失敗回傳預設 1，由使用者手動調整
  }
  return 1;
}

// ============================================================
// 欄位別名相容工具
// ============================================================
function getExpensePayerId(exp) {
  return exp.paid_by_user_id || exp.paid_by || exp.payer_id || exp.created_by || "";
}

function getExpenseBaseAmount(exp) {
  const explicit = exp.amount_in_base ?? exp.base_amount ?? exp.converted_amount;
  if (explicit != null && Number.isFinite(Number(explicit))) return Number(explicit);
  const amt = Number(exp.amount || 0);
  const rate = Number(exp.exchange_rate || 1);
  return Math.round(amt * rate * 100) / 100;
}

function getSplitUserId(sp) {
  return sp.user_id || sp.member_user_id || sp.member_id || "";
}

function getSplitAmount(sp) {
  return Number(sp.share_amount ?? sp.amount ?? sp.owed_amount ?? 0);
}

async function resilientMutation(sb, table, method, payload, matchCol = null, matchVal = null) {
  const aliasMap = {
    paid_by_user_id: "paid_by",
    paid_by: "paid_by_user_id",
    amount_in_base: "base_amount",
    base_amount: "converted_amount",
    split_method: "split_type",
    share_amount: "amount",
    amount: "owed_amount"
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
      const rewriteRow = (row) => {
        const val = row[badCol];
        delete row[badCol];
        if (alt && !Object.prototype.hasOwnProperty.call(row, alt)) {
          row[alt] = val;
        }
      };
      if (Array.isArray(body)) body.forEach(rewriteRow);
      else rewriteRow(body);
      continue;
    }
    throw new Error(error.message);
  }
  throw new Error("儲存記帳資料失敗");
}

// ============================================================
// 最小轉帳筆數結算演算法（Greedy Settlement）
// ============================================================
function computeSettlement(members, expenses, expenseSplits) {
  const activeMembers = members.filter((m) => m.status === "active");
  const ledger = new Map();

  activeMembers.forEach((m) => {
    ledger.set(m.user_id, {
      user_id: m.user_id,
      name: m.nickname || "旅伴",
      paid: 0,
      share: 0,
      net: 0
    });
  });

  const ensurePerson = (uid, fallbackName = "已離開旅伴") => {
    if (!uid) return null;
    if (!ledger.has(uid)) {
      ledger.set(uid, { user_id: uid, name: fallbackName, paid: 0, share: 0, net: 0 });
    }
    return ledger.get(uid);
  };

  const splitsByExpense = new Map();
  expenseSplits.forEach((sp) => {
    if (!splitsByExpense.has(sp.expense_id)) splitsByExpense.set(sp.expense_id, []);
    splitsByExpense.get(sp.expense_id).push(sp);
  });

  expenses.forEach((exp) => {
    const baseAmt = getExpenseBaseAmount(exp);
    const payerId = getExpensePayerId(exp);
    const payer = ensurePerson(payerId);
    if (payer) payer.paid += baseAmt;

    const rows = splitsByExpense.get(exp.id) || [];
    if (rows.length > 0) {
      const rawSum = rows.reduce((s, r) => s + getSplitAmount(r), 0);
      const scale = rawSum > 0 ? baseAmt / rawSum : 0;
      rows.forEach((r) => {
        const person = ensurePerson(getSplitUserId(r));
        if (person) person.share += getSplitAmount(r) * scale;
      });
    } else if (activeMembers.length > 0) {
      // 若無分帳明細，預設所有活躍成員均分
      const each = baseAmt / activeMembers.length;
      activeMembers.forEach((m) => {
        const person = ensurePerson(m.user_id, m.nickname);
        if (person) person.share += each;
      });
    }
  });

  const balances = Array.from(ledger.values()).map((row) => ({
    ...row,
    paid: Math.round(row.paid * 100) / 100,
    share: Math.round(row.share * 100) / 100,
    net: Math.round((row.paid - row.share) * 100) / 100
  }));

  const debtors = balances.filter((b) => b.net < -0.5).map((b) => ({ ...b, amt: -b.net })).sort((a, b) => b.amt - a.amt);
  const creditors = balances.filter((b) => b.net > 0.5).map((b) => ({ ...b, amt: b.net })).sort((a, b) => b.amt - a.amt);

  const transfers = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].amt, creditors[j].amt);
    if (pay >= 1) {
      transfers.push({
        from: debtors[i].name,
        to: creditors[j].name,
        amount: Math.round(pay)
      });
    }
    debtors[i].amt -= pay;
    creditors[j].amt -= pay;
    if (debtors[i].amt < 0.5) i++;
    if (creditors[j].amt < 0.5) j++;
  }

  return { balances, transfers };
}

function getCatLabel(val) {
  return EXPENSE_CATEGORIES.find((c) => c.value === val)?.label || "🧾 其他";
}

// ============================================================
// 主渲染入口
// ============================================================
export async function renderExpenses(container, ctx) {
  const { store, config, getSupabase, ui } = ctx;
  const { escapeHtml, toast, openModal, closeModal, confirmDialog } = ui;
  const { activeTrip, tripData, isOnline, user } = store.state;

  if (!activeTrip) return;

  const baseCurrency = activeTrip.base_currency || config.DEFAULT_CURRENCY || "TWD";
  const members = (tripData.members || []).filter((m) => m.status === "active");
  const expenses = [...(tripData.expenses || [])];
  const splits = [...(tripData.expenseSplits || [])];

  const memberNameMap = new Map(members.map((m) => [m.user_id, m.nickname || "旅伴"]));
  const totalBase = expenses.reduce((sum, e) => sum + getExpenseBaseAmount(e), 0);
  const perPerson = members.length ? totalBase / members.length : totalBase;
  const budgetLimit = activeTrip.budget_limit ? Number(activeTrip.budget_limit) : null;
  const budgetRemaining = budgetLimit != null ? budgetLimit - totalBase : null;
  const budgetPct = budgetLimit ? Math.min(100, Math.round((totalBase / budgetLimit) * 100)) : 0;

  const { balances, transfers } = computeSettlement(members, expenses, splits);

  const filteredExpenses =
    activeCategoryFilter === "all"
      ? expenses
      : expenses.filter((e) => (e.category || "other") === activeCategoryFilter);

  container.innerHTML = `
    <!-- 統計總覽卡片 -->
    <div class="grid-4">
      <div class="stat-card">
        <div class="stat-label">累積總支出 (${escapeHtml(baseCurrency)})</div>
        <div class="stat-value">${Math.round(totalBase).toLocaleString()}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">每人平均分攤</div>
        <div class="stat-value">${Math.round(perPerson).toLocaleString()}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">${budgetLimit ? "剩餘預算" : "預算上限"}</div>
        <div class="stat-value" style="${budgetRemaining != null && budgetRemaining < 0 ? "color:var(--status-danger);" : ""}">
          ${budgetLimit ? Math.round(budgetRemaining).toLocaleString() : "未設定"}
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-label">記帳總筆數</div>
        <div class="stat-value">${expenses.length} 筆</div>
      </div>
    </div>

    ${
      budgetLimit
        ? `
      <div class="card-warm">
        <div style="display:flex;justify-content:space-between;font-size:0.84rem;margin-bottom:6px;">
          <strong>💰 預算使用進度（${budgetPct}%）</strong>
          <span>${Math.round(totalBase).toLocaleString()} / ${Math.round(budgetLimit).toLocaleString()} ${escapeHtml(baseCurrency)}</span>
        </div>
        <div style="height:10px;background:var(--border-subtle);border-radius:999px;overflow:hidden;">
          <div style="width:${budgetPct}%;height:100%;background:${budgetRemaining < 0 ? "var(--status-danger)" : "var(--brand-forest)"};transition:width 0.25s ease;"></div>
        </div>
      </div>
    `
        : ""
    }

    <!-- 旅伴結算看板 -->
    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3>⚖️ 旅伴收支餘額 (${escapeHtml(baseCurrency)})</h3>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>旅伴</th>
                <th>已代墊</th>
                <th>應分攤</th>
                <th>結算淨額</th>
              </tr>
            </thead>
            <tbody>
              ${
                balances.length
                  ? balances
                      .map(
                        (b) => `
                    <tr>
                      <td><strong>${escapeHtml(b.name)}</strong></td>
                      <td>${Math.round(b.paid).toLocaleString()}</td>
                      <td>${Math.round(b.share).toLocaleString()}</td>
                      <td style="font-weight:700;color:${b.net > 0 ? "var(--status-ok)" : b.net < 0 ? "var(--status-danger)" : "var(--ink-muted)"};">
                        ${b.net > 0 ? "+" : ""}${Math.round(b.net).toLocaleString()}
                      </td>
                    </tr>
                  `
                      )
                      .join("")
                  : `<tr><td colspan="4" class="text-muted">尚無成員資料</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>💸 最佳化轉帳建議</h3>
          <span class="badge badge-sage">${transfers.length} 筆可結清</span>
        </div>
        ${
          transfers.length
            ? transfers
                .map(
                  (t) => `
              <div class="card-warm" style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;padding:11px 14px;">
                <span><strong>${escapeHtml(t.from)}</strong> ➔ <strong>${escapeHtml(t.to)}</strong></span>
                <span class="badge badge-forest">${escapeHtml(baseCurrency)} ${t.amount.toLocaleString()}</span>
              </div>
            `
                )
                .join("")
            : `<p class="text-sm text-muted">目前帳目已完全結清，沒有需要互相轉帳的款項。</p>`
        }
      </div>
    </div>

    <!-- 支出明細列表 -->
    <div class="card">
      <div class="card-header">
        <h3>🧾 旅費明細</h3>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-expense" ${isOnline ? "" : "disabled"}>+ 記一筆旅費</button>
      </div>

      <div class="pill-tabs" style="margin-bottom:14px;">
        <button type="button" class="pill-tab ${activeCategoryFilter === "all" ? "active" : ""}" data-filter-cat="all">全部 (${expenses.length})</button>
        ${EXPENSE_CATEGORIES.map(
          (c) => `<button type="button" class="pill-tab ${activeCategoryFilter === c.value ? "active" : ""}" data-filter-cat="${c.value}">${c.label}</button>`
        ).join("")}
      </div>

      ${
        filteredExpenses.length
          ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>項目</th>
                <th>墊付人</th>
                <th>原幣金額</th>
                <th>折合 ${escapeHtml(baseCurrency)}</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${filteredExpenses
                .map((exp) => {
                  const payerName = memberNameMap.get(getExpensePayerId(exp)) || "旅伴";
                  const origCur = exp.currency || baseCurrency;
                  const baseAmt = Math.round(getExpenseBaseAmount(exp));
                  return `
                    <tr>
                      <td class="text-xs text-muted">${escapeHtml(exp.expense_date || "-")}</td>
                      <td>
                        <div><strong>${escapeHtml(exp.title)}</strong></div>
                        <div class="text-xs text-muted">${escapeHtml(getCatLabel(exp.category))}${exp.notes ? ` ・ ${escapeHtml(exp.notes)}` : ""}</div>
                      </td>
                      <td>${escapeHtml(payerName)}</td>
                      <td>${escapeHtml(origCur)} ${Number(exp.amount || 0).toLocaleString()}</td>
                      <td><strong>${baseAmt.toLocaleString()}</strong></td>
                      <td>
                        <div style="display:flex;gap:6px;">
                          <button type="button" class="btn btn-ghost btn-xs" data-edit-exp="${escapeHtml(exp.id)}" ${isOnline ? "" : "disabled"}>編輯</button>
                          <button type="button" class="btn btn-danger btn-xs" data-del-exp="${escapeHtml(exp.id)}" ${isOnline ? "" : "disabled"}>刪除</button>
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `
          : `<p class="text-sm text-muted" style="text-align:center;padding:24px 0;">尚無符合條件的記帳紀錄，點擊上方「+ 記一筆旅費」開始記錄吧！</p>`
      }
    </div>
  `;

  // 分類篩選
  container.querySelectorAll("[data-filter-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeCategoryFilter = btn.dataset.filterCat;
      renderExpenses(container, ctx);
    });
  });

  // 新增／編輯旅費彈窗
  const openExpenseModal = (existing = null) => {
    const existingSplits = existing ? splits.filter((s) => s.expense_id === existing.id) : [];
    const existingSplitMap = new Map(existingSplits.map((s) => [getSplitUserId(s), getSplitAmount(s)]));
    const defaultPayer = existing ? getExpensePayerId(existing) : user?.id || members[0]?.user_id || "";
    const defaultSplitMethod = existing?.split_method || existing?.split_type || "equal";
    const defaultCurrency = existing?.currency || baseCurrency;
    const todayStr = new Date().toISOString().slice(0, 10);

    const curOpts = config.SUPPORTED_CURRENCIES.map(
      (c) => `<option value="${c.code}" ${c.code === defaultCurrency ? "selected" : ""}>${c.code}（${c.name}）</option>`
    ).join("");

    const catOpts = EXPENSE_CATEGORIES.map(
      (c) => `<option value="${c.value}" ${c.value === (existing?.category || "food") ? "selected" : ""}>${c.label}</option>`
    ).join("");

    const payerOpts = members
      .map(
        (m) => `<option value="${escapeHtml(m.user_id)}" ${m.user_id === defaultPayer ? "selected" : ""}>${escapeHtml(m.nickname || "旅伴")}</option>`
      )
      .join("");

    const splitMemberRows = members
      .map((m) => {
        const included = existing ? existingSplitMap.has(m.user_id) || existingSplits.length === 0 : true;
        const customVal = existingSplitMap.get(m.user_id) ?? "";
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;border:1px solid var(--border-subtle);border-radius:8px;margin-bottom:6px;">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;">
              <input type="checkbox" class="split-check" value="${escapeHtml(m.user_id)}" ${included ? "checked" : ""} style="accent-color:var(--brand-forest);">
              <span>${escapeHtml(m.nickname || "旅伴")}</span>
            </label>
            <input type="number" min="0" step="any" class="input split-custom-input" data-split-uid="${escapeHtml(m.user_id)}" value="${customVal}" placeholder="原幣金額" style="max-width:130px;padding:5px 8px;display:${defaultSplitMethod === "custom" ? "block" : "none"};">
          </div>
        `;
      })
      .join("");

    openModal({
      title: existing ? "編輯旅費紀錄" : "記一筆旅費",
      contentHtml: `
        <form id="form-expense">
          <div class="grid-2">
            <div class="field">
              <label>消費項目 *</label>
              <input name="title" class="input" value="${escapeHtml(existing?.title || "")}" placeholder="例如：敘敘苑燒肉晚餐" required maxlength="100">
            </div>
            <div class="field">
              <label>消費日期</label>
              <input name="expense_date" type="date" class="input" value="${escapeHtml(existing?.expense_date || todayStr)}">
            </div>
          </div>

          <div class="grid-3">
            <div class="field">
              <label>原幣金額 *</label>
              <input name="amount" id="exp-amount" type="number" min="0.01" step="any" class="input" value="${existing?.amount ?? ""}" required placeholder="0">
            </div>
            <div class="field">
              <label>幣別</label>
              <select name="currency" id="exp-currency" class="select">${curOpts}</select>
            </div>
            <div class="field">
              <label>匯率（1 原幣 = ? ${escapeHtml(baseCurrency)}）</label>
              <input name="exchange_rate" id="exp-rate" type="number" min="0.0001" step="any" class="input" value="${existing?.exchange_rate ?? 1}" required>
            </div>
          </div>

          <div id="exp-converted-preview" class="callout callout-info" style="padding:8px 12px;font-size:0.84rem;">
            折合主幣別：<strong>${escapeHtml(baseCurrency)} 0</strong>
          </div>

          <div class="grid-3">
            <div class="field">
              <label>分類</label>
              <select name="category" class="select">${catOpts}</select>
            </div>
            <div class="field">
              <label>誰先墊付</label>
              <select name="paid_by_user_id" class="select">${payerOpts}</select>
            </div>
            <div class="field">
              <label>分帳方式</label>
              <select name="split_method" id="exp-split-method" class="select">
                <option value="equal" ${defaultSplitMethod === "equal" ? "selected" : ""}>均分（勾選成員）</option>
                <option value="custom" ${defaultSplitMethod === "custom" ? "selected" : ""}>自訂各人原幣金額</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label>參與分帳旅伴</label>
            <div id="split-members-box">${splitMemberRows}</div>
          </div>

          <div class="field">
            <label>備註</label>
            <input name="notes" class="input" value="${escapeHtml(existing?.notes || "")}" placeholder="付款卡片、收據備忘等">
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" data-close-modal>取消</button>
            <button type="submit" class="btn btn-primary">${existing ? "儲存修改" : "儲存旅費"}</button>
          </div>
        </form>
      `,
      onMount(panel) {
        const amtInput = panel.querySelector("#exp-amount");
        const curSelect = panel.querySelector("#exp-currency");
        const rateInput = panel.querySelector("#exp-rate");
        const previewEl = panel.querySelector("#exp-converted-preview");
        const splitMethodSelect = panel.querySelector("#exp-split-method");

        const updatePreview = () => {
          const a = Number(amtInput.value || 0);
          const r = Number(rateInput.value || 1);
          const conv = Math.round(a * r * 100) / 100;
          previewEl.innerHTML = `折合主幣別：<strong>${escapeHtml(baseCurrency)} ${conv.toLocaleString()}</strong>`;
        };

        const syncRate = async () => {
          const cur = curSelect.value;
          if (cur === baseCurrency) {
            rateInput.value = "1";
            updatePreview();
            return;
          }
          previewEl.textContent = "查詢最新匯率中...";
          const rate = await fetchExchangeRate(cur, baseCurrency);
          rateInput.value = String(Number(rate.toFixed(4)));
          updatePreview();
        };

        amtInput.addEventListener("input", updatePreview);
        rateInput.addEventListener("input", updatePreview);
        curSelect.addEventListener("change", syncRate);

        splitMethodSelect.addEventListener("change", () => {
          const isCustom = splitMethodSelect.value === "custom";
          panel.querySelectorAll(".split-custom-input").forEach((inp) => {
            inp.style.display = isCustom ? "block" : "none";
          });
        });

        updatePreview();
        if (!existing && curSelect.value !== baseCurrency) {
          syncRate();
        }

        panel.querySelector("#form-expense")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          const btn = f.querySelector('button[type="submit"]');

          const amount = Number(f.amount.value);
          const rate = Number(f.exchange_rate.value || 1);
          const amountInBase = Math.round(amount * rate * 100) / 100;
          const method = f.split_method.value;

          const checkedIds = Array.from(panel.querySelectorAll(".split-check:checked")).map((c) => c.value);
          if (!checkedIds.length) {
            toast("請至少勾選一位分帳旅伴", "warn");
            return;
          }

          let splitRows = [];
          if (method === "equal") {
            const each = Math.round((amount / checkedIds.length) * 100) / 100;
            splitRows = checkedIds.map((uid) => ({ user_id: uid, share_amount: each }));
          } else {
            let sum = 0;
            checkedIds.forEach((uid) => {
              const val = Number(panel.querySelector(`[data-split-uid="${uid}"]`)?.value || 0);
              sum += val;
              splitRows.push({ user_id: uid, share_amount: val });
            });
            if (Math.abs(sum - amount) > 0.5) {
              toast(`自訂分帳加總 (${sum}) 與總金額 (${amount}) 不符，請調整後再儲存。`, "warn", 4500);
              return;
            }
          }

          try {
            store.assertOnline("儲存旅費");
            btn.disabled = true;
            const sb = getSupabase();

            const expPayload = {
              trip_id: activeTrip.id,
              title: f.title.value.trim(),
              category: f.category.value,
              amount,
              currency: f.currency.value,
              exchange_rate: rate,
              amount_in_base: amountInBase,
              paid_by_user_id: f.paid_by_user_id.value,
              split_method: method,
              expense_date: f.expense_date.value || todayStr,
              notes: f.notes.value.trim() || null
            };

            let expenseId = existing?.id;
            if (existing) {
              await resilientMutation(sb, "expenses", "update", expPayload, "id", existing.id);
              await sb.from("expense_splits").delete().eq("expense_id", existing.id);
            } else {
              const inserted = await resilientMutation(sb, "expenses", "insert", {
                ...expPayload,
                created_by: user?.id || null
              });
              expenseId = inserted?.[0]?.id;
            }

            if (expenseId && splitRows.length) {
              await resilientMutation(
                sb,
                "expense_splits",
                "insert",
                splitRows.map((r) => ({
                  trip_id: activeTrip.id,
                  expense_id: expenseId,
                  user_id: r.user_id,
                  share_amount: r.share_amount
                }))
              );
            }

            closeModal();
            await store.refreshActiveTrip();
            toast(existing ? "已更新旅費與分帳" : "已新增旅費紀錄", "ok");
          } catch (err) {
            toast(err.message, "error");
          } finally {
            btn.disabled = false;
          }
        });
      }
    });
  };

  container.querySelector("#btn-add-expense")?.addEventListener("click", () => openExpenseModal(null));

  container.querySelectorAll("[data-edit-exp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = expenses.find((e) => e.id === btn.dataset.editExp);
      if (target) openExpenseModal(target);
    });
  });

  container.querySelectorAll("[data-del-exp]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = expenses.find((e) => e.id === btn.dataset.delExp);
      if (!target) return;
      const ok = await confirmDialog({
        title: "刪除旅費紀錄",
        message: `確定要將「${target.title}」移至垃圾桶嗎？（保留 30 天可還原）`,
        confirmText: "移至垃圾桶",
        danger: true
      });
      if (!ok) return;
      try {
        const sb = getSupabase();
        const nowIso = new Date().toISOString();
        const purgeIso = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
        const { error } = await sb
          .from("expenses")
          .update({ deleted_at: nowIso, purge_after: purgeIso })
          .eq("id", target.id);
        if (error) throw new Error(error.message);
        await store.refreshActiveTrip();
        toast("已將該筆旅費移至垃圾桶", "ok");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}
