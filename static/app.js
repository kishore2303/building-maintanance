(() => {
  const state = {
    token: sessionStorage.getItem("fl_token") || "",
    role: sessionStorage.getItem("fl_role") || "",
    viewMonth: "",
    activeTab: "flats",
    data: null,
    lastSyncedAt: "",
  };

  const CATEGORY_ICONS = {
    Watchman: "👮",
    "Water Tanker": "🚰",
    Electricity: "⚡",
    Cleaning: "🧹",
    "Lift / Motor": "🛗",
    Plumbing: "🔧",
    Other: "🧾",
  };

  const EXPENSE_CATEGORIES = Object.keys(CATEGORY_ICONS);
  const catIcon = (cat) => CATEGORY_ICONS[cat] || "🧾";

  // Helpers
  const $ = (id) => document.getElementById(id);
  const fmtINR = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");

  function setLoading(show, text = "Connecting to building ledger...") {
    const el = $("loading-overlay");
    if (!el) return;
    const label = el.querySelector(".loading-text");
    if (label) label.textContent = text;
    el.classList.toggle("hidden", !show);
  }

  function fmtMonth(ym) {
    if (!ym) return "";
    const [y, m] = ym.split("-").map(Number);
    const d = new Date(y, m - 1, 1);
    return d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add("hidden"), 2400);
  }

  async function api(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
    const res = await fetch(path, { ...options, headers });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && path !== "/api/auth") {
        logout();
      }
      throw new Error(json.error || "Request failed");
    }
    return json;
  }

  function openModal(title, html) {
    $("modal-title").textContent = title;
    $("modal-body").innerHTML = html;
    $("modal-backdrop").classList.remove("hidden");
  }

  function closeModal() {
    $("modal-backdrop").classList.add("hidden");
    $("modal-body").innerHTML = "";
  }

  function logout() {
    state.token = "";
    state.role = "";
    state.data = null;
    sessionStorage.removeItem("fl_token");
    sessionStorage.removeItem("fl_role");
    $("main-screen").classList.add("hidden");
    $("auth-screen").classList.remove("hidden");
    $("pin-input").value = "";
    $("auth-error").classList.add("hidden");
  }

  // Initialization
  async function init() {
    setLoading(true, "Waking up building ledger...");
    try {
      const info = await api("/api/public-info");
      $("auth-building-name").textContent = info.building_name;
      if (!info.setup_complete) {
        $("demo-hint").classList.remove("hidden");
      }
    } catch (_) {}

    if (state.token) {
      await loadState(true);
    }
    setLoading(false);
  }

  async function loadState(silent = false) {
    if (!silent) setLoading(true, "Syncing latest ledger...");
    try {
      const q = state.viewMonth ? `?month=${encodeURIComponent(state.viewMonth)}` : "";
      const data = await api(`/api/state${q}`);
      state.data = data;
      state.role = data.role;
      state.viewMonth = data.view_month;
      state.lastSyncedAt = new Date().toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
      });
      $("auth-screen").classList.add("hidden");
      $("main-screen").classList.remove("hidden");
      renderShell();
      renderActiveTab();
    } catch (err) {
      if (!silent) showToast(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  function renderShell() {
    const { settings, role, view_month } = state.data;
    $("header-building-name").textContent = settings.building_name;
    $("current-month-label").textContent = fmtMonth(view_month);

    const badge = $("role-badge");
    badge.className = `role-badge ${role}`;
    badge.textContent =
      role === "admin" ? "Admin" : role === "owner" ? "Owner View" : "Tenant View";

    // Corpus tab ONLY for admin
    if (role === "admin") {
      $("nav-corpus").classList.remove("hidden");
    } else {
      $("nav-corpus").classList.add("hidden");
      if (state.activeTab === "corpus") state.activeTab = "flats";
    }

    if (role === "admin" && !settings.setup_complete) {
      $("setup-banner").classList.remove("hidden");
    } else {
      $("setup-banner").classList.add("hidden");
    }

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === state.activeTab);
    });
  }

  function renderActiveTab() {
    const container = $("tab-content");
    if (state.activeTab === "flats") renderFlatsTab(container);
    else if (state.activeTab === "expenses") renderExpensesTab(container);
    else if (state.activeTab === "drives") renderDrivesTab(container);
    else if (state.activeTab === "corpus") renderCorpusTab(container);
  }

  // TAB 1: FLATS
  function renderFlatsTab(container) {
    const { monthly_summary, flats, pending_claims = [], settings, view_month, role } = state.data;
    const paidCount = flats.filter((f) => f.total_due === 0).length;

    const tilesHtml = flats
      .map((f) => {
        const fee = settings.monthly_fee || 1500;
        let cls = "paid";
        let statusText = "✓ Paid";
        if (f.total_due > 0 && f.pending_claim_amount > 0) {
          cls = "pending";
          statusText = `Pending ${fmtINR(f.pending_claim_amount)}`;
        } else if (f.total_due > 0 && f.total_due <= fee) {
          cls = "amber";
          statusText = `Due ${fmtINR(f.total_due)}`;
        } else if (f.total_due > fee) {
          cls = "due";
          statusText = `Due ${fmtINR(f.total_due)}`;
        } else if (f.advance_credit > 0) {
          statusText = `Adv ${fmtINR(f.advance_credit)}`;
        }

        const occLabel = f.occupancy_type === "rented" ? "T" : "O";
        const displayName =
          f.occupancy_type === "rented"
            ? f.tenant_name || "Tenant"
            : f.owner_name || "Owner";

        const oldDueBadge =
          f.old_due > 0
            ? `<div class="flat-old-due">Old: ${fmtINR(f.old_due)}</div>`
            : "";

        return `
          <button class="flat-tile ${cls}" data-flat-id="${f.id}">
            <div class="flat-top">
              <span class="flat-num">${esc(f.flat_number)}</span>
              <span class="flat-occ" title="${f.occupancy_type === "rented" ? "Rented" : "Owner-occupied"}">${occLabel}</span>
            </div>
            <div class="flat-name">${esc(displayName)}</div>
            <div class="flat-status">${esc(statusText)}</div>
            ${oldDueBadge}
          </button>
        `;
      })
      .join("");

    const pendingHtml =
      role === "admin" && pending_claims.length
        ? `
      <div class="card" style="border:1.5px solid #93c5fd;background:#eff6ff;">
        <div class="card-header" style="margin-bottom:8px;">
          <h3 class="card-title" style="color:#1d4ed8;">Pending Approvals (${pending_claims.length})</h3>
        </div>
        <div class="list-stack">
          ${pending_claims
            .map(
              (c) => `
            <div class="list-item" style="background:#fff;">
              <div class="list-item-main">
                <span class="list-item-title">Flat ${esc(c.flat_number)} • ${fmtINR(c.amount)} (${esc(c.mode)})</span>
                <span class="list-item-sub">${esc(c.paid_at)} • ${esc(c.paid_by_role)}${c.note ? ` • ${esc(c.note)}` : ""}</span>
              </div>
              <div class="list-item-right">
                <button class="btn btn-sm btn-primary approve-claim-btn" data-cid="${c.id}">✓</button>
                <button class="btn btn-sm btn-danger reject-claim-btn" data-cid="${c.id}">✕</button>
              </div>
            </div>
          `
            )
            .join("")}
        </div>
      </div>`
        : "";

    container.innerHTML = `
      ${pendingHtml}
      <div class="card">
        <div class="passbook-hero">
          <div>
            <div class="passbook-label">Monthly Fund Balance (${fmtMonth(view_month)})</div>
            <div class="passbook-balance">${fmtINR(monthly_summary.closing_balance)}</div>
          </div>
          <span class="dues-pill">Total Dues: ${fmtINR(monthly_summary.total_outstanding_dues)}</span>
        </div>
        <div class="passbook-grid">
          <div class="pb-stat">
            <span>Opening</span>
            <strong>${fmtINR(monthly_summary.opening_balance)}</strong>
          </div>
          <div class="pb-stat">
            <span>+ Collected</span>
            <strong class="amount-pos">${fmtINR(monthly_summary.collected)}</strong>
          </div>
          <div class="pb-stat">
            <span>− Spent</span>
            <strong class="amount-neg">${fmtINR(monthly_summary.spent)}</strong>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">${flats.length} Flats (${paidCount}/${flats.length} Clear)</h3>
          <div style="display:flex;align-items:center;gap:6px;">
            <button id="sync-now-btn" class="sync-pill" title="Tap to refresh">↻ ${esc(state.lastSyncedAt || "Sync")}</button>
            <button id="share-whatsapp-btn" class="btn btn-sm btn-secondary">📤 Share</button>
          </div>
        </div>
        <div class="flat-grid">${tilesHtml}</div>
      </div>
    `;

    container.querySelectorAll(".flat-tile").forEach((btn) => {
      btn.addEventListener("click", () => {
        const flat = flats.find((x) => x.id === Number(btn.dataset.flatId));
        if (flat) openFlatModal(flat);
      });
    });

    $("share-whatsapp-btn").addEventListener("click", shareWhatsAppSummary);
    $("sync-now-btn").addEventListener("click", () => loadState(false));

    container.querySelectorAll(".approve-claim-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/claims/${btn.dataset.cid}/approve`, { method: "POST" });
          showToast("Payment approved!");
          await loadState();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    container.querySelectorAll(".reject-claim-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Reject this payment claim?")) return;
        try {
          await api(`/api/claims/${btn.dataset.cid}/reject`, { method: "POST" });
          showToast("Claim rejected");
          await loadState();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  async function shareWhatsAppSummary() {
    const { settings, view_month, flats, monthly_summary } = state.data;
    const paid = flats.filter((f) => f.total_due === 0).map((f) => f.flat_number);
    const pending = flats
      .filter((f) => f.total_due > 0)
      .map((f) => `${f.flat_number} (${fmtINR(f.total_due)})`);

    const text = [
      `🏢 *${settings.building_name} — ${fmtMonth(view_month)}*`,
      `Monthly Maintenance: ${fmtINR(settings.monthly_fee)}/flat`,
      ``,
      `✅ *Clear (${paid.length}/${flats.length}):* ${paid.length ? paid.join(", ") : "None"}`,
      `⏳ *Pending (${pending.length}):* ${pending.length ? pending.join(", ") : "All clear!"}`,
      ``,
      `💰 *Monthly Fund:*`,
      `Opening: ${fmtINR(monthly_summary.opening_balance)}`,
      `Collected: +${fmtINR(monthly_summary.collected)}`,
      `Spent: -${fmtINR(monthly_summary.spent)}`,
      `*Closing Balance: ${fmtINR(monthly_summary.closing_balance)}*`,
    ].join("\n");

    try {
      await navigator.clipboard.writeText(text);
      showToast("Summary copied for WhatsApp!");
    } catch (_) {
      openModal(
        "Copy WhatsApp Summary",
        `<textarea style="width:100%;height:220px;padding:10px;border-radius:10px;border:1px solid var(--border);font-size:13px;">${esc(text)}</textarea>`
      );
    }
  }

  function openFlatModal(flat) {
    const isAdmin = state.role === "admin";
    const fee = state.data.settings.monthly_fee || 1500;
    const unpaidList = [];
    if (flat.opening_unpaid > 0) {
      unpaidList.push(`Opening Due: ${fmtINR(flat.opening_unpaid)}`);
    }
    flat.unpaid_months.forEach((m) => {
      unpaidList.push(`${fmtMonth(m.month)}: ${fmtINR(m.due)}`);
    });

    const historyHtml = flat.recent_payments.length
      ? flat.recent_payments
          .map(
            (p) => `
          <div class="list-item">
            <div class="list-item-main">
              <span class="list-item-title">${fmtINR(p.amount)} • ${esc(p.mode)}</span>
              <span class="list-item-sub">${esc(p.paid_at)} • Paid by ${esc(p.paid_by_role)}${p.paid_by_name ? ` (${esc(p.paid_by_name)})` : ""}</span>
            </div>
            ${
              isAdmin
                ? `<button class="btn btn-sm btn-danger del-pay-btn" data-pid="${p.id}">✕</button>`
                : ""
            }
          </div>
        `
          )
          .join("")
      : `<div class="empty-state">No payments recorded yet.</div>`;

    const canEditFlat = isAdmin || state.role === "owner";
    const editFlatHtml = canEditFlat
      ? `
        <details style="margin-bottom:14px;">
          <summary style="cursor:pointer;font-size:13px;font-weight:600;color:var(--primary);">✏️ Edit Flat / Owner &amp; Tenant Names</summary>
          <form id="edit-flat-form" style="margin-top:10px;">
            <div class="form-group">
              <label>Occupancy</label>
              <select id="ef-occ">
                <option value="rented" ${flat.occupancy_type === "rented" ? "selected" : ""}>Rented (Tenant pays)</option>
                <option value="owner" ${flat.occupancy_type === "owner" ? "selected" : ""}>Owner-Occupied</option>
              </select>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label>Owner Name</label>
                <input id="ef-owner" type="text" value="${esc(flat.owner_name)}" />
              </div>
              <div class="form-group">
                <label>Tenant Name</label>
                <input id="ef-tenant" type="text" value="${esc(flat.tenant_name)}" />
              </div>
            </div>
            ${
              isAdmin
                ? `<div class="form-group">
                    <label>Pre-App Opening Due (₹)</label>
                    <input id="ef-due" type="number" min="0" value="${flat.opening_due_amount}" />
                  </div>`
                : ""
            }
            <button type="submit" class="btn btn-secondary btn-block">Update Flat</button>
          </form>
        </details>
      `
      : "";

    const adminControls = isAdmin
      ? `
        <div class="card" style="background:var(--surface-muted);box-shadow:none;border:1px solid var(--border);margin-bottom:12px;">
          <div class="card-header" style="margin-bottom:8px;">
            <strong style="font-size:14px;">Record Payment</strong>
          </div>
          <div class="chip-row" style="margin-bottom:10px;">
            <button type="button" class="chip quick-amt" data-amt="${fee}">${fmtINR(fee)} (1 mo)</button>
            ${
              flat.total_due > 0 && flat.total_due !== fee
                ? `<button type="button" class="chip quick-amt" data-amt="${flat.total_due}">Full Due (${fmtINR(flat.total_due)})</button>`
                : ""
            }
          </div>
          <form id="pay-form">
            <div class="form-row">
              <div class="form-group">
                <label>Amount (₹)</label>
                <input id="pay-amt" type="number" min="1" value="${flat.total_due > 0 ? Math.min(flat.total_due, fee) : fee}" required />
              </div>
              <div class="form-group">
                <label>Mode</label>
                <select id="pay-mode">
                  <option value="UPI">UPI</option>
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label>Paid By</label>
                <select id="pay-role">
                  <option value="Tenant" ${flat.occupancy_type === "rented" ? "selected" : ""}>Tenant</option>
                  <option value="Owner" ${flat.occupancy_type === "owner" ? "selected" : ""}>Owner</option>
                </select>
              </div>
              <div class="form-group">
                <label>Date</label>
                <input id="pay-date" type="date" value="${new Date().toISOString().slice(0, 10)}" required />
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-block">Save Payment</button>
          </form>
        </div>
        ${editFlatHtml}
      `
      : `
        <div class="card" style="background:var(--surface-muted);box-shadow:none;border:1px solid var(--border);margin-bottom:12px;">
          <div class="card-header" style="margin-bottom:8px;">
            <strong style="font-size:14px;">Already Paid? Mark It Here</strong>
          </div>
          ${
            flat.pending_claim_amount > 0
              ? `<div style="font-size:12px;color:#1d4ed8;margin-bottom:8px;">⏳ ${fmtINR(flat.pending_claim_amount)} submitted — waiting for Admin approval.</div>`
              : ""
          }
          <form id="claim-form">
            <div class="form-row">
              <div class="form-group">
                <label>Amount (₹)</label>
                <input id="cl-amt" type="number" min="1" value="${flat.total_due > 0 ? Math.min(flat.total_due, fee) : fee}" required />
              </div>
              <div class="form-group">
                <label>Mode</label>
                <select id="cl-mode">
                  <option value="UPI">UPI</option>
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank</option>
                </select>
              </div>
            </div>
            <div class="form-group">
              <label>UPI Ref / Note (optional)</label>
              <input id="cl-note" type="text" placeholder="e.g. GPay ref 4321" />
            </div>
            <button type="submit" class="btn btn-primary btn-block">I Paid Maintenance</button>
          </form>
        </div>
        ${editFlatHtml}
      `;

    openModal(
      `Flat ${flat.flat_number}`,
      `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <div>
          <span class="badge">${flat.occupancy_type === "rented" ? "Rented" : "Owner-Occupied"}</span>
          <div style="font-size:13px;color:var(--text-muted);margin-top:4px;">
            Owner: <strong>${esc(flat.owner_name || "—")}</strong>
            ${flat.occupancy_type === "rented" ? ` • Tenant: <strong>${esc(flat.tenant_name || "—")}</strong>` : ""}
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:11px;color:var(--text-muted);">Total Due</div>
          <strong style="font-size:18px;color:${flat.total_due > 0 ? "var(--due-text)" : "var(--paid-text)"};">${fmtINR(flat.total_due)}</strong>
        </div>
      </div>

      ${
        unpaidList.length
          ? `<div style="background:var(--amber-bg);border:1px solid var(--amber-border);border-radius:10px;padding:8px 10px;font-size:12px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div><strong>Pending:</strong> ${unpaidList.map(esc).join(" • ")}</div>
              ${isAdmin ? `<button id="copy-reminder-btn" type="button" class="btn btn-sm btn-secondary" style="flex-shrink:0;">💬 Remind</button>` : ""}
            </div>`
          : ""
      }

      ${adminControls}

      <div style="font-size:13px;font-weight:700;margin-bottom:6px;">Payment History</div>
      <div class="list-stack">${historyHtml}</div>
      `
    );

    if (canEditFlat) {
      $("edit-flat-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const payload = {
          occupancy_type: $("ef-occ").value,
          owner_name: $("ef-owner").value,
          tenant_name: $("ef-tenant").value,
        };
        if (isAdmin && $("ef-due")) {
          payload.opening_due_amount = Number($("ef-due").value || 0);
        }
        try {
          await api(`/api/flats/${flat.id}`, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
          closeModal();
          showToast("Flat updated!");
          await loadState();
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    if (isAdmin) {
      const remBtn = $("copy-reminder-btn");
      if (remBtn) {
        remBtn.addEventListener("click", async () => {
          const personName =
            flat.occupancy_type === "rented"
              ? flat.tenant_name || "Resident"
              : flat.owner_name || "Owner";
          const msg = `Hi ${personName}, gentle reminder that ${fmtINR(flat.total_due)} maintenance for Flat ${flat.flat_number} (${state.data.settings.building_name}) is pending (${unpaidList.join(", ")}). Please pay and mark it in the app.`;
          try {
            await navigator.clipboard.writeText(msg);
            showToast("Reminder copied for WhatsApp!");
          } catch (_) {
            showToast(msg);
          }
        });
      }

      document.querySelectorAll(".quick-amt").forEach((btn) => {
        btn.addEventListener("click", () => {
          $("pay-amt").value = btn.dataset.amt;
        });
      });

      $("pay-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api("/api/payments", {
            method: "POST",
            body: JSON.stringify({
              flat_id: flat.id,
              amount: Number($("pay-amt").value),
              mode: $("pay-mode").value,
              paid_by_role: $("pay-role").value,
              paid_at: $("pay-date").value,
            }),
          });
          closeModal();
          showToast("Payment recorded!");
          await loadState();
        } catch (err) {
          showToast(err.message);
        }
      });

      document.querySelectorAll(".del-pay-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("Delete this payment entry?")) return;
          try {
            await api(`/api/payments/${btn.dataset.pid}`, { method: "DELETE" });
            closeModal();
            showToast("Payment removed");
            await loadState();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    } else {
      $("claim-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api("/api/claims", {
            method: "POST",
            body: JSON.stringify({
              flat_id: flat.id,
              amount: Number($("cl-amt").value),
              mode: $("cl-mode").value,
              note: $("cl-note").value,
            }),
          });
          closeModal();
          showToast("Submitted for Admin approval!");
          await loadState();
        } catch (err) {
          showToast(err.message);
        }
      });
    }
  }

  // TAB 2: EXPENSES
  function renderExpensesTab(container) {
    const { monthly_expenses, view_month, role } = state.data;
    const isAdmin = role === "admin";
    const total = monthly_expenses.reduce((s, e) => s + e.amount, 0);

    const listHtml = monthly_expenses.length
      ? monthly_expenses
          .map(
            (e) => `
          <div class="list-item">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;">
              <span class="cat-icon">${catIcon(e.category)}</span>
              <div class="list-item-main">
                <span class="list-item-title">${esc(e.category)}</span>
                <span class="list-item-sub">${esc(e.expense_date)}${e.description ? ` • ${esc(e.description)}` : ""}</span>
              </div>
            </div>
            <div class="list-item-right">
              <span class="amount-neg">−${fmtINR(e.amount)}</span>
              ${
                isAdmin
                  ? `<button class="btn btn-sm btn-secondary edit-exp-btn" data-eid="${e.id}" title="Edit">✏️</button>
                     <button class="btn btn-sm btn-danger del-exp-btn" data-eid="${e.id}" title="Delete">✕</button>`
                  : ""
              }
            </div>
          </div>
        `
          )
          .join("")
      : `<div class="empty-state">No expenses recorded for ${fmtMonth(view_month)}.</div>`;

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="passbook-label">Expenses • ${fmtMonth(view_month)}</div>
            <strong style="font-size:22px;color:var(--due-text);">${fmtINR(total)}</strong>
          </div>
          ${isAdmin ? `<button id="add-exp-btn" class="btn btn-primary btn-sm">+ Add Expense</button>` : ""}
        </div>
        <div class="list-stack">${listHtml}</div>
      </div>
    `;

    if (isAdmin) {
      $("add-exp-btn").addEventListener("click", () => openAddExpenseModal("monthly"));
      container.querySelectorAll(".edit-exp-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const exp = monthly_expenses.find((x) => x.id === Number(btn.dataset.eid));
          if (exp) openAddExpenseModal("monthly", exp);
        });
      });
      container.querySelectorAll(".del-exp-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("Delete this expense?")) return;
          try {
            await api(`/api/expenses/${btn.dataset.eid}`, { method: "DELETE" });
            showToast("Expense deleted");
            await loadState();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }
  }

  function openAddExpenseModal(fund, existing = null) {
    const initialCat = existing ? existing.category : EXPENSE_CATEGORIES[0];
    const chips = EXPENSE_CATEGORIES.map(
      (c) => `<button type="button" class="chip exp-cat-chip ${c === initialCat ? "active" : ""}" data-cat="${c}">${catIcon(c)} ${c}</button>`
    ).join("");

    const modalTitle = existing
      ? "Edit Expense"
      : fund === "corpus"
      ? "Add Corpus Expense"
      : "Add Monthly Expense";

    openModal(
      modalTitle,
      `
      <form id="exp-form">
        <div class="form-group">
          <label>Category</label>
          <div class="chip-row">${chips}</div>
          <input id="exp-cat" type="hidden" value="${esc(initialCat)}" />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Amount (₹)</label>
            <input id="exp-amt" type="number" min="1" placeholder="1200" value="${existing ? existing.amount : ""}" required />
          </div>
          <div class="form-group">
            <label>Date</label>
            <input id="exp-date" type="date" value="${existing ? esc(existing.expense_date) : new Date().toISOString().slice(0, 10)}" required />
          </div>
        </div>
        <div class="form-group">
          <label>Note / Vendor (optional)</label>
          <input id="exp-desc" type="text" placeholder="e.g. 2 water tankers" value="${existing ? esc(existing.description) : ""}" />
        </div>
        <button type="submit" class="btn btn-primary btn-block">${existing ? "Update Expense" : "Save Expense"}</button>
      </form>
      `
    );

    document.querySelectorAll(".exp-cat-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll(".exp-cat-chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        $("exp-cat").value = chip.dataset.cat;
      });
    });

    $("exp-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        if (existing) {
          await api(`/api/expenses/${existing.id}`, {
            method: "PUT",
            body: JSON.stringify({
              category: $("exp-cat").value,
              amount: Number($("exp-amt").value),
              expense_date: $("exp-date").value,
              description: $("exp-desc").value,
            }),
          });
          closeModal();
          showToast("Expense updated!");
        } else {
          await api("/api/expenses", {
            method: "POST",
            body: JSON.stringify({
              fund,
              category: $("exp-cat").value,
              amount: Number($("exp-amt").value),
              expense_date: $("exp-date").value,
              description: $("exp-desc").value,
            }),
          });
          closeModal();
          showToast("Expense saved!");
        }
        await loadState();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  // TAB 3: DRIVES (AD-HOC)
  function renderDrivesTab(container) {
    const { drives, role } = state.data;
    const isAdmin = role === "admin";

    const listHtml = drives.length
      ? drives
          .map((d) => {
            const paidFlats = d.flat_statuses.filter((fs) => fs.status === "paid").length;
            return `
              <div class="list-item" style="cursor:pointer;" data-drive-id="${d.id}">
                <div class="list-item-main">
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="list-item-title">${esc(d.title)}</span>
                    <span class="badge ${d.visibility}">${d.visibility === "owners" ? "Owners Only" : "All Residents"}</span>
                  </div>
                  <span class="list-item-sub">${fmtINR(d.amount_per_flat)}/flat • ${paidFlats}/${d.flat_statuses.length} paid • Balance ${fmtINR(d.balance)}</span>
                </div>
                <span style="font-size:18px;color:var(--text-muted);">›</span>
              </div>
            `;
          })
          .join("")
      : `<div class="empty-state">No special collections yet (e.g. Painting, Motor Repair).</div>`;

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Special / Ad-hoc Drives</h3>
          ${isAdmin ? `<button id="new-drive-btn" class="btn btn-primary btn-sm">+ New Drive</button>` : ""}
        </div>
        <div class="list-stack">${listHtml}</div>
      </div>
    `;

    if (isAdmin) {
      $("new-drive-btn").addEventListener("click", openNewDriveModal);
    }

    container.querySelectorAll("[data-drive-id]").forEach((el) => {
      el.addEventListener("click", () => {
        const d = drives.find((x) => x.id === Number(el.dataset.driveId));
        if (d) openDriveModal(d);
      });
    });
  }

  function openNewDriveModal() {
    openModal(
      "New Ad-hoc Collection",
      `
      <form id="drive-form">
        <div class="form-group">
          <label>Drive Title</label>
          <input id="drv-title" type="text" placeholder="e.g. Exterior Painting 2026" required />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Amount / Flat (₹)</label>
            <input id="drv-amt" type="number" min="1" placeholder="5000" required />
          </div>
          <div class="form-group">
            <label>Visible To</label>
            <select id="drv-vis">
              <option value="owners">Owners Only</option>
              <option value="all">All Residents (incl. Tenants)</option>
            </select>
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-block">Create Drive</button>
      </form>
      `
    );

    $("drive-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/drives", {
          method: "POST",
          body: JSON.stringify({
            title: $("drv-title").value,
            amount_per_flat: Number($("drv-amt").value),
            visibility: $("drv-vis").value,
          }),
        });
        closeModal();
        showToast("Drive created!");
        await loadState();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function openDriveModal(drive) {
    const isAdmin = state.role === "admin";
    const grid = drive.flat_statuses
      .map((fs) => {
        const cls = fs.status === "paid" ? "paid" : fs.status === "partial" ? "amber" : "due";
        const label = fs.status === "paid" ? "Paid" : `Due ${fmtINR(fs.due_amount)}`;
        return `
          <button class="flat-tile ${cls} drv-flat-btn" data-fid="${fs.flat_id}" data-due="${fs.due_amount}" data-num="${esc(fs.flat_number)}">
            <div class="flat-num">${esc(fs.flat_number)}</div>
            <div class="flat-status">${label}</div>
          </button>
        `;
      })
      .join("");

    const expList = drive.expenses.length
      ? drive.expenses
          .map(
            (e) => `
          <div class="list-item">
            <div class="list-item-main">
              <span class="list-item-title">${esc(e.description)}</span>
              <span class="list-item-sub">${esc(e.expense_date)}</span>
            </div>
            <span class="amount-neg">−${fmtINR(e.amount)}</span>
          </div>
        `
          )
          .join("")
      : `<div class="empty-state">No expenses logged for this drive.</div>`;

    openModal(
      drive.title,
      `
      <div class="passbook-grid" style="margin-bottom:12px;padding-top:0;border-top:none;">
        <div class="pb-stat"><span>Collected</span><strong class="amount-pos">${fmtINR(drive.total_collected)}</strong></div>
        <div class="pb-stat"><span>Spent</span><strong class="amount-neg">${fmtINR(drive.total_spent)}</strong></div>
        <div class="pb-stat"><span>Balance</span><strong>${fmtINR(drive.balance)}</strong></div>
      </div>

      <div style="font-size:13px;font-weight:700;margin-bottom:6px;">
        ${drive.flat_statuses.length} Flats (${fmtINR(drive.amount_per_flat)}/flat) ${isAdmin ? "• Tap flat to mark paid" : ""}
      </div>
      <div class="flat-grid" style="margin-bottom:14px;">${grid}</div>

      ${
        isAdmin
          ? `<form id="drv-exp-form" style="margin-bottom:14px;">
              <div style="font-size:13px;font-weight:700;margin-bottom:6px;">+ Log Drive Expense</div>
              <div class="form-row">
                <div class="form-group"><input id="de-desc" type="text" placeholder="Contractor / Material" required /></div>
                <div class="form-group"><input id="de-amt" type="number" min="1" placeholder="Amount ₹" required /></div>
              </div>
              <button type="submit" class="btn btn-secondary btn-block btn-sm">Add Drive Expense</button>
            </form>`
          : ""
      }

      <div style="font-size:13px;font-weight:700;margin-bottom:6px;">Drive Expenses</div>
      <div class="list-stack">${expList}</div>
      `
    );

    if (isAdmin) {
      document.querySelectorAll(".drv-flat-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const due = Number(btn.dataset.due);
          if (due <= 0) {
            showToast(`Flat ${btn.dataset.num} already paid!`);
            return;
          }
          if (!confirm(`Mark Flat ${btn.dataset.num} paid ${fmtINR(due)} for ${drive.title}?`)) return;
          try {
            await api(`/api/drives/${drive.id}/payments`, {
              method: "POST",
              body: JSON.stringify({ flat_id: Number(btn.dataset.fid), amount: due, mode: "UPI" }),
            });
            closeModal();
            showToast(`Flat ${btn.dataset.num} marked paid!`);
            await loadState();
          } catch (err) {
            showToast(err.message);
          }
        });
      });

      $("drv-exp-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await api(`/api/drives/${drive.id}/expenses`, {
            method: "POST",
            body: JSON.stringify({
              description: $("de-desc").value,
              amount: Number($("de-amt").value),
            }),
          });
          closeModal();
          showToast("Drive expense added!");
          await loadState();
        } catch (err) {
          showToast(err.message);
        }
      });
    }
  }

  // TAB 4: CORPUS & SETTINGS (ADMIN ONLY)
  function renderCorpusTab(container) {
    const { corpus, role } = state.data;
    if (!corpus || role !== "admin") return;
    const isAdmin = true;

    const ledgerItems = [
      ...corpus.inflows.map((i) => ({
        type: "in",
        title: i.description,
        date: i.inflow_date,
        amount: i.amount,
      })),
      ...corpus.expenses.map((e) => ({
        type: "out",
        title: `${e.category}${e.description ? ` — ${e.description}` : ""}`,
        date: e.expense_date,
        amount: e.amount,
      })),
    ].sort((a, b) => b.date.localeCompare(a.date));

    const ledgerHtml = ledgerItems.length
      ? ledgerItems
          .map(
            (item) => `
          <div class="list-item">
            <div class="list-item-main">
              <span class="list-item-title">${esc(item.title)}</span>
              <span class="list-item-sub">${esc(item.date)}</span>
            </div>
            <span class="${item.type === "in" ? "amount-pos" : "amount-neg"}">
              ${item.type === "in" ? "+" : "−"}${fmtINR(item.amount)}
            </span>
          </div>
        `
          )
          .join("")
      : `<div class="empty-state">No corpus transactions yet.</div>`;

    container.innerHTML = `
      <div class="card">
        <div class="passbook-hero">
          <div>
            <div class="passbook-label">Corpus Fund Balance (Admin Only)</div>
            <div class="passbook-balance">${fmtINR(corpus.current_balance)}</div>
          </div>
          <span class="badge owners">🔒 Private</span>
        </div>
        <div class="passbook-grid">
          <div class="pb-stat"><span>Opening</span><strong>${fmtINR(corpus.opening_balance)}</strong></div>
          <div class="pb-stat"><span>+ Additions</span><strong class="amount-pos">${fmtINR(corpus.total_inflows)}</strong></div>
          <div class="pb-stat"><span>− Capital Spent</span><strong class="amount-neg">${fmtINR(corpus.total_spent)}</strong></div>
        </div>
        ${
          isAdmin
            ? `<div class="form-row" style="margin-top:12px;">
                <button id="add-corpus-in-btn" class="btn btn-secondary btn-sm">+ Add Inflow</button>
                <button id="add-corpus-exp-btn" class="btn btn-secondary btn-sm">− Capital Expense</button>
              </div>`
            : ""
        }
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">Corpus Ledger</h3></div>
        <div class="list-stack">${ledgerHtml}</div>
      </div>

      ${
        isAdmin
          ? `<div class="card">
              <div class="card-header"><h3 class="card-title">Admin &amp; Handover</h3></div>
              <div class="list-stack">
                <button id="open-wizard-btn" class="btn btn-secondary btn-block">🏢 Day-1 Setup / Edit All Flats</button>
                <button id="rotate-pins-btn" class="btn btn-secondary btn-block">🔑 Handover / Change Passcodes</button>
              </div>
            </div>`
          : ""
      }
    `;

    if (isAdmin) {
      $("add-corpus-in-btn").addEventListener("click", openCorpusInflowModal);
      $("add-corpus-exp-btn").addEventListener("click", () => openAddExpenseModal("corpus"));
      $("open-wizard-btn").addEventListener("click", openSetupModal);
      $("rotate-pins-btn").addEventListener("click", openRotatePinsModal);
    }
  }

  function openCorpusInflowModal() {
    openModal(
      "Add Corpus Inflow",
      `
      <form id="ci-form">
        <div class="form-group">
          <label>Description</label>
          <input id="ci-desc" type="text" placeholder="e.g. FD Interest / Owner Contribution" required />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Amount (₹)</label>
            <input id="ci-amt" type="number" min="1" required />
          </div>
          <div class="form-group">
            <label>Date</label>
            <input id="ci-date" type="date" value="${new Date().toISOString().slice(0, 10)}" required />
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-block">Save Inflow</button>
      </form>
      `
    );

    $("ci-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/corpus/inflows", {
          method: "POST",
          body: JSON.stringify({
            description: $("ci-desc").value,
            amount: Number($("ci-amt").value),
            inflow_date: $("ci-date").value,
          }),
        });
        closeModal();
        showToast("Corpus inflow added!");
        await loadState();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function openRotatePinsModal() {
    const { settings } = state.data;
    openModal(
      "Handover & Passcodes",
      `
      <p style="font-size:13px;color:var(--text-muted);margin-top:0;">
        When handing over to a new maintenance person, update the Admin PIN here and share it with them.
      </p>
      <form id="pins-form">
        <div class="form-group">
          <label>Tenant / Building Passcode</label>
          <input id="p-tenant" type="text" value="${esc(settings.tenant_pin)}" required />
        </div>
        <div class="form-group">
          <label>Owner Passcode (sees Owner Drives)</label>
          <input id="p-owner" type="text" value="${esc(settings.owner_pin)}" required />
        </div>
        <div class="form-group">
          <label>Admin PIN (Edit &amp; Handover)</label>
          <input id="p-admin" type="text" value="${esc(settings.admin_pin)}" required />
        </div>
        <button type="submit" class="btn btn-primary btn-block">Save Passcodes</button>
      </form>
      `
    );

    $("pins-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/settings/pins", {
          method: "PUT",
          body: JSON.stringify({
            tenant_pin: $("p-tenant").value,
            owner_pin: $("p-owner").value,
            admin_pin: $("p-admin").value,
          }),
        });
        closeModal();
        showToast("Passcodes updated!");
        await loadState();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function openSetupModal() {
    const { settings, flats } = state.data;
    const renderFlatRow = (f) => `
      <div class="list-item" style="flex-direction:column;align-items:stretch;gap:6px;" data-setup-flat="${f.id || 0}">
        <div style="display:flex;gap:6px;align-items:center;">
          <input class="sf-num" type="text" value="${esc(f.flat_number || "")}" placeholder="Flat #" required style="width:62px;min-width:0;padding:6px 8px;border:1px solid var(--border);border-radius:8px;font-weight:700;" />
          <select class="sf-occ" style="flex:1;min-width:0;padding:6px 6px;border:1px solid var(--border);border-radius:8px;">
            <option value="rented" ${f.occupancy_type === "rented" ? "selected" : ""}>Rented</option>
            <option value="owner" ${f.occupancy_type === "owner" ? "selected" : ""}>Owner</option>
          </select>
          <input class="sf-due" type="number" min="0" value="${f.opening_due_amount || 0}" placeholder="Due ₹" title="Pre-app due ₹" style="width:72px;min-width:0;padding:6px 8px;border:1px solid var(--border);border-radius:8px;" />
          <button type="button" class="btn btn-sm btn-danger remove-flat-btn" title="Remove flat">✕</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <input class="sf-owner" type="text" value="${esc(f.owner_name || "")}" placeholder="Owner Name" style="width:100%;min-width:0;padding:6px 8px;border:1px solid var(--border);border-radius:8px;" />
          <input class="sf-tenant" type="text" value="${esc(f.tenant_name || "")}" placeholder="Tenant Name" style="width:100%;min-width:0;padding:6px 8px;border:1px solid var(--border);border-radius:8px;" />
        </div>
      </div>
    `;
    const flatRows = flats.map(renderFlatRow).join("");

    openModal(
      "Building Setup",
      `
      <form id="setup-form">
        <div class="form-group">
          <label>Building Name</label>
          <input id="su-name" type="text" value="${esc(settings.building_name)}" required />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Monthly Fee (₹)</label>
            <input id="su-fee" type="number" min="1" value="${settings.monthly_fee}" required />
          </div>
          <div class="form-group">
            <label>Start Month</label>
            <input id="su-start" type="month" value="${settings.start_month}" required />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Monthly Opening Bal (₹)</label>
            <input id="su-mbal" type="number" value="${settings.monthly_opening_balance}" required />
          </div>
          <div class="form-group">
            <label>Corpus Opening Bal (₹)</label>
            <input id="su-cbal" type="number" value="${settings.corpus_opening_balance || 0}" required />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Tenant PIN</label>
            <input id="su-tpin" type="text" value="${esc(settings.tenant_pin)}" required />
          </div>
          <div class="form-group">
            <label>Owner PIN</label>
            <input id="su-opin" type="text" value="${esc(settings.owner_pin)}" required />
          </div>
        </div>
        <div class="form-group">
          <label>Admin PIN</label>
          <input id="su-apin" type="text" value="${esc(settings.admin_pin)}" required />
        </div>
        <div style="background:var(--surface-muted);border:1px solid var(--border);border-radius:10px;padding:10px;margin:8px 0 10px;">
          <div style="font-size:12px;font-weight:700;margin-bottom:6px;">Generate Flats by Floor Layout</div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:6px;align-items:end;">
            <div>
              <label style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:2px;">Floors</label>
              <input id="gen-floors" type="number" min="1" max="20" value="4" style="width:100%;padding:6px 8px;border:1px solid var(--border);border-radius:8px;" />
            </div>
            <div>
              <label style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:2px;">Flats/Floor</label>
              <input id="gen-per-floor" type="number" min="1" max="10" value="3" style="width:100%;padding:6px 8px;border:1px solid var(--border);border-radius:8px;" />
            </div>
            <div>
              <label style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:2px;">Start Floor</label>
              <select id="gen-start-floor" style="width:100%;padding:6px 6px;border:1px solid var(--border);border-radius:8px;">
                <option value="1" selected>1 (101..)</option>
                <option value="0">0 (G01..)</option>
              </select>
            </div>
            <button id="gen-flats-btn" type="button" class="btn btn-sm btn-secondary">Generate</button>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;margin:8px 0 6px;">
          <span style="font-size:13px;font-weight:700;">Flats (<span id="setup-flat-count">${flats.length}</span>)</span>
          <button id="add-flat-row-btn" type="button" class="btn btn-sm btn-secondary">+ Add Flat</button>
        </div>
        <div id="setup-flats-list" class="list-stack" style="margin-bottom:14px;">${flatRows}</div>
        <button type="submit" class="btn btn-primary btn-block">Save Building Setup</button>
      </form>
      `
    );

    let replaceFlats = false;

    const bindRemoveButtons = () => {
      document.querySelectorAll(".remove-flat-btn").forEach((btn) => {
        btn.onclick = async () => {
          const row = btn.closest("[data-setup-flat]");
          const fid = Number(row.dataset.setupFlat);
          if (fid > 0) {
            if (!confirm("Remove this flat and its payment history?")) return;
            try {
              await api(`/api/flats/${fid}`, { method: "DELETE" });
              row.remove();
              $("setup-flat-count").textContent = document.querySelectorAll("[data-setup-flat]").length;
              showToast("Flat removed");
            } catch (err) {
              showToast(err.message);
            }
          } else {
            row.remove();
            $("setup-flat-count").textContent = document.querySelectorAll("[data-setup-flat]").length;
          }
        };
      });
    };
    bindRemoveButtons();

    $("gen-flats-btn").addEventListener("click", () => {
      const floors = Math.max(1, Number($("gen-floors").value || 4));
      const perFloor = Math.max(1, Number($("gen-per-floor").value || 3));
      const startFloor = Number($("gen-start-floor").value || 1);
      if (
        document.querySelectorAll("[data-setup-flat]").length > 0 &&
        !confirm(`Replace the current flat list with ${floors} floors × ${perFloor} flats (${floors * perFloor} total)?`)
      ) {
        return;
      }
      const generated = [];
      for (let f = 0; f < floors; f++) {
        const floorNum = startFloor + f;
        const prefix = floorNum === 0 ? "G" : String(floorNum);
        for (let u = 1; u <= perFloor; u++) {
          const unit = String(u).padStart(2, "0");
          generated.push({
            id: 0,
            flat_number: `${prefix}${unit}`,
            occupancy_type: "rented",
            opening_due_amount: 0,
            owner_name: "",
            tenant_name: "",
          });
        }
      }
      $("setup-flats-list").innerHTML = generated.map(renderFlatRow).join("");
      $("setup-flat-count").textContent = generated.length;
      replaceFlats = true;
      bindRemoveButtons();
      showToast(`Generated ${generated.length} flats — tap Save Building Setup to apply`);
    });

    $("add-flat-row-btn").addEventListener("click", () => {
      const list = $("setup-flats-list");
      list.insertAdjacentHTML(
        "beforeend",
        renderFlatRow({ id: 0, flat_number: "", occupancy_type: "rented", opening_due_amount: 0, owner_name: "", tenant_name: "" })
      );
      $("setup-flat-count").textContent = document.querySelectorAll("[data-setup-flat]").length;
      bindRemoveButtons();
    });

    $("setup-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const flatItems = Array.from(document.querySelectorAll("[data-setup-flat]")).map((el) => ({
        id: Number(el.dataset.setupFlat) || null,
        flat_number: el.querySelector(".sf-num").value,
        occupancy_type: el.querySelector(".sf-occ").value,
        opening_due_amount: Number(el.querySelector(".sf-due").value || 0),
        owner_name: el.querySelector(".sf-owner").value,
        tenant_name: el.querySelector(".sf-tenant").value,
      }));
      try {
        await api("/api/setup", {
          method: "POST",
          body: JSON.stringify({
            building_name: $("su-name").value,
            monthly_fee: Number($("su-fee").value),
            start_month: $("su-start").value,
            monthly_opening_balance: Number($("su-mbal").value || 0),
            corpus_opening_balance: Number($("su-cbal").value || 0),
            tenant_pin: $("su-tpin").value,
            owner_pin: $("su-opin").value,
            admin_pin: $("su-apin").value,
            replace_flats: replaceFlats,
            flats: flatItems,
          }),
        });
        closeModal();
        showToast("Building setup saved!");
        await loadState();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  // Event Listeners
  $("auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pin = $("pin-input").value.trim();
    $("auth-error").classList.add("hidden");
    const btn = $("unlock-btn");
    if (btn) btn.disabled = true;
    setLoading(true, "Unlocking building ledger...");
    try {
      const res = await api("/api/auth", {
        method: "POST",
        body: JSON.stringify({ pin }),
      });
      state.token = res.token;
      state.role = res.role;
      sessionStorage.setItem("fl_token", res.token);
      sessionStorage.setItem("fl_role", res.role);
      await loadState(true);
    } catch (err) {
      $("auth-error").textContent = err.message;
      $("auth-error").classList.remove("hidden");
    } finally {
      setLoading(false);
      if (btn) btn.disabled = false;
    }
  });

  document.querySelectorAll(".pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("pin-input").value = btn.dataset.pin;
      $("auth-form").dispatchEvent(new Event("submit"));
    });
  });

  $("logout-btn").addEventListener("click", logout);
  $("modal-close-btn").addEventListener("click", closeModal);
  $("modal-backdrop").addEventListener("click", (e) => {
    if (e.target === $("modal-backdrop")) closeModal();
  });

  $("open-setup-btn").addEventListener("click", openSetupModal);

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      renderShell();
      renderActiveTab();
    });
  });

  function shiftMonth(delta) {
    if (!state.viewMonth) return;
    const [y, m] = state.viewMonth.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    const nextYm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (state.data && nextYm < state.data.settings.start_month) return;
    state.viewMonth = nextYm;
    loadState();
  }

  $("prev-month-btn").addEventListener("click", () => shiftMonth(-1));
  $("next-month-btn").addEventListener("click", () => shiftMonth(1));

  // Auto-sync every 10s when logged in and no modal is open, plus on tab focus
  setInterval(() => {
    const modalOpen = !$("modal-backdrop").classList.contains("hidden");
    if (state.token && !modalOpen && document.visibilityState === "visible") {
      loadState(true);
    }
  }, 10000);

  document.addEventListener("visibilitychange", () => {
    const modalOpen = !$("modal-backdrop").classList.contains("hidden");
    if (state.token && !modalOpen && document.visibilityState === "visible") {
      loadState(true);
    }
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  let deferredInstallPrompt = null;
  const installBtn = $("install-auth-btn");
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;

  if (!isStandalone && isIOS && installBtn) {
    installBtn.classList.remove("hidden");
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn && !isStandalone) {
      installBtn.classList.remove("hidden");
    }
  });

  if (installBtn) {
    installBtn.addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice.outcome === "accepted") {
          installBtn.classList.add("hidden");
        }
        deferredInstallPrompt = null;
      } else if (isIOS) {
        showToast("Tap Share (□↑) → Add to Home Screen");
      } else {
        showToast("Open browser menu (⋮) → Add to Home screen");
      }
    });
  }

  window.addEventListener("appinstalled", () => {
    if (installBtn) installBtn.classList.add("hidden");
    deferredInstallPrompt = null;
  });

  init();
})();
