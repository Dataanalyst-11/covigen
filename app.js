
import { auth, db, firebaseConfigured, firebaseConfig } from "./firebase.js";
import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, createUserWithEmailAndPassword, deleteUser, signOut, onAuthStateChanged, signInWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, query, where, orderBy,
  serverTimestamp, onSnapshot, arrayUnion
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const $ = s => document.querySelector(s);

// Set this to the UID of the existing account that must become the first Super Admin.
// The same UID must be placed in firestore.rules before deploying the bootstrap rule.
const BOOTSTRAP_SUPER_ADMIN_UID = "sADW6FEBsKSts5hZOP6jaqWyLky1";

const PERMISSIONS = [
    ["view_dashboard", "View dashboard"],
    ["view_plans", "View production plans, tasker and schedules"],
    ["manage_products", "Add and maintain product register"],
    ["create_batches", "Create batches"],
    ["edit_batches", "Edit batch details and targets"],
    ["create_activities", "Create scheduled activities"],
    ["edit_plans", "Edit schedules, dates and daily targets"],
    ["record_production", "Record actual production"],
    ["manual_status_override", "Manually override production status (Admin only)"],
    ["import_plans", "Import and update production plans"],
    ["view_reports", "View reports"],
    ["export_reports", "Export reports"]
];

function today() {
    return new Date().toLocaleDateString("en-CA");
}

const state = {
    user: null,
    profile: null,
    view: "dashboard",
    batches: [],
    products: [],
    activities: [],
    entries: [],
    users: [],
    taskerMode: "today",
    taskerDate: today(),
    dashboardFilter: {
        mode: "today",
        customDate: today(),
        from: today(),
        to: today()
    },
    tableFilters: {
        products: { stage: "all", sort: "name", dir: "asc" },
        batches: { search: "", sort: "batchRef", dir: "asc" },
        schedule: { from: "", to: "", batch: "all", sort: "activityDate", dir: "asc" },
        reports: { stage: "all", batch: "all", from: "", to: "", sort: "stage", dir: "asc" }
    },
    period: {
        from: new Date(
            new Date().getFullYear(),
            new Date().getMonth(),
            1
        ).toLocaleDateString("en-CA"),
        to: today()
    }
};

const titles = {
    dashboard: "Overview",
    tasker: "Daily tasker",
    schedule: "Production schedule",
    batches: "Batch register",
    products: "Products & workflows",
    reports: "Reports",
    permissions: "User permissions"
};

const stageLabel = {
    manufacturing: "Manufacturing",
    holding: "Holding / settling",
    packaging: "Packaging"
};

const fmt = n => Math.round(Number(n || 0)).toLocaleString("en-KE");

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
}[c]));

const dateLabel = d => d
    ? new Date(d + "T00:00:00").toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric"
    })
    : "—";

function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    setTimeout(() => t.classList.remove("show"), 2600);
}

function hasPermission(permission) {
    const p = state.profile;
    if (!p || p.active === false) return false;
    if (p.superAdmin === true) return true;
    if (p.permissions && typeof p.permissions === "object") return p.permissions[permission] === true;
    // Manual status override is deliberately excluded from legacy role-wide grants.
    if (permission === "manual_status_override") return false;
    // Backward-compatible access for existing profiles until Super Admin assigns granular rights.
    if (["manager", "admin"].includes(p.role)) return true;
    if (p.role === "supervisor") return ["view_dashboard", "view_plans", "record_production", "view_reports"].includes(permission);
    if (p.role === "management") return ["view_dashboard", "view_plans", "view_reports"].includes(permission);
    return false;
}

function canManage() { return hasPermission("create_batches") || hasPermission("create_activities") || hasPermission("edit_plans") || hasPermission("edit_batches"); }
function canRecord() { return hasPermission("record_production"); }
function isSuperAdmin() { return state.profile?.superAdmin === true && state.profile?.active !== false; }
function canAccessPermissions() {
    return isSuperAdmin() || state.user?.uid === BOOTSTRAP_SUPER_ADMIN_UID;
}

function setPage(view) {
    const allowed = {
        dashboard: hasPermission("view_dashboard"),
        tasker: hasPermission("view_plans") || hasPermission("record_production"),
        schedule: ["view_plans","create_activities","edit_plans","import_plans"].some(hasPermission),
        batches: ["view_plans","create_batches","edit_batches"].some(hasPermission),
        products: ["view_plans","manage_products","create_batches"].some(hasPermission),
        reports: hasPermission("view_reports"),
        permissions: canAccessPermissions()
    };
    if (!allowed[view]) { toast("Your account does not have access to this section"); return; }
    state.view = view;
    document.querySelectorAll(".nav-item").forEach(b =>
        b.classList.toggle("active", b.dataset.view === view)
    );
    $("#pageTitle").textContent = titles[view];
    render();
}

function showModal(title, html) {
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML = html;
    $("#modal").showModal();
}

function closeModal() {
    $("#modal").close();
}

function field(label, name, type = "text", value = "", required = false, extra = "") {
    return `<label class="field">${label}<input name="${name}" type="${type}" value="${esc(value)}" ${required ? "required" : ""} ${extra}></label>`;
}

function selectField(label, name, options, value = "") {
    return `<label class="field">${label}<select name="${name}">${options.map(o =>
        `<option value="${esc(o.value)}" ${o.value === value ? "selected" : ""}>${esc(o.label)}</option>`
    ).join("")}</select></label>`;
}

function formButtons() {
    return `<div class="form-actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Save record</button></div>`;
}

async function loadAll() {
    const canReadPlans = ["view_plans","view_dashboard","view_reports","record_production","create_batches","edit_batches","create_activities","edit_plans","import_plans"].some(hasPermission);
    const canReadProducts = ["view_plans","view_dashboard","manage_products","create_batches","import_plans"].some(hasPermission);
    const canReadEntries = ["view_dashboard","view_reports","record_production"].some(hasPermission);
    const [b, p, a, e] = await Promise.all([
        canReadPlans ? getDocs(collection(db, "batches")) : Promise.resolve(null),
        canReadProducts ? getDocs(collection(db, "products")) : Promise.resolve(null),
        canReadPlans ? getDocs(collection(db, "activities")) : Promise.resolve(null),
        canReadEntries ? getDocs(collection(db, "production_entries")) : Promise.resolve(null)
    ]);
    state.batches = b ? b.docs.map(d => ({ id:d.id, ...d.data() })) : [];
    state.products = p ? p.docs.map(d => ({ id:d.id, ...d.data() })) : [];
    state.activities = a ? a.docs.map(d => ({ id:d.id, ...d.data() })) : [];
    state.entries = e ? e.docs.map(d => ({ id:d.id, ...d.data() })) : [];
    if (isSuperAdmin()) {
        const u = await getDocs(collection(db, "users"));
        state.users = u.docs.map(d => ({ id:d.id, ...d.data() }));
    }
    render();
}

async function loadProfile(user) {
    const snap = await getDoc(doc(db, "users", user.uid));

    if (!snap.exists()) {
        $("#loginError").textContent = "Your account has no assigned system role. Ask a Covigen administrator to create your users profile.";
        await signOut(auth);
        return;
    }

    state.user = user;
    state.profile = { uid: user.uid, ...snap.data() };

    // The MIS account is the department's system identity; Admin remains its designation.
    // Keep the user's underlying Firebase profile and authorization unchanged.
    $("#userName").textContent = state.profile.superAdmin ? "MIS" : (state.profile.displayName || user.email);
    $("#userRole").textContent = state.profile.superAdmin ? "Admin" : (state.profile.role || "user");
    $("#userInitial").textContent = (state.profile.displayName || user.email || "U").slice(0, 1).toUpperCase();

    $("#loginScreen").classList.add("hidden");
    $("#appShell").classList.remove("hidden");

    await loadAll();
    const landing = hasPermission("view_dashboard") ? "dashboard" :
        (hasPermission("view_plans") || hasPermission("record_production")) ? "tasker" :
        hasPermission("view_reports") ? "reports" :
        ["create_batches","edit_batches"].some(hasPermission) ? "batches" :
        ["create_activities","edit_plans","import_plans"].some(hasPermission) ? "schedule" :
        hasPermission("manage_products") ? "products" : "permissions";
    setPage(landing);
}

$("#loginForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    $("#loginError").textContent = "";

    if (!firebaseConfigured) {
        $("#loginError").textContent = "Check the Firebase web configuration in firebase.js before signing in.";
        return;
    }

    try {
        await signInWithEmailAndPassword(
            auth,
            $("#email").value.trim(),
            $("#password").value
        );
    } catch (e) {
        $("#loginError").textContent = e.message;
    }
});

onAuthStateChanged(auth, user => {
    if (user) {
        loadProfile(user).catch(e => toast(e.message));
    } else {
        $("#appShell").classList.add("hidden");
        $("#loginScreen").classList.remove("hidden");
        state.user = null;
        state.profile = null;
    }
});

$("#logoutBtn").onclick = () => signOut(auth);

$("#refreshBtn").onclick = () =>
    loadAll().then(() => toast("Data refreshed"));

$("#mainNav").addEventListener("click", e => {
    const b = e.target.closest("[data-view]");
    if (b) setPage(b.dataset.view);
});

$("#todayLabel").textContent = new Date().toLocaleDateString("en-GB", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric"
});

$("#modalBody").addEventListener("click", e => {
    if (e.target.closest("[data-close]")) closeModal();
});

function statusFor(a) {
    const actual = actualFor(a);
    const target = Number(a.targetQty || 0);

    if (a.status === "cancelled") return "cancelled";
    // An authorised administrator override takes precedence until the next output entry.
    if (a.manualStatusOverride === true && a.manualStatus) return a.manualStatus;
    if (actual > 0 && target > 0) {
        if (actual === target) return "completed";
        if (actual < target) return "shortfall-review";
        return "quality-check";
    }
    if (a.activityDate < today()) return "delayed";
    return "pending";
}

function statusLabel(status) {
    return ({
        "shortfall-review": "Production Shortfall Review",
        "quality-check": "Quality Verification Required",
        "completed": "Completed",
        "pending": "Pending",
        "delayed": "Delayed",
        "cancelled": "Cancelled"
    })[status] || status;
}

function actualFor(a) {
    return state.entries
        .filter(x => x.activityId === a.id)
        .reduce((s, x) => s + Number(x.goodQty || 0), 0);
}

function stageTotal(stage) {
    return state.entries
        .filter(e => e.stage === stage)
        .reduce((s, e) => s + Number(e.goodQty || 0), 0);
}

function kpi(label, value, note, icon) {
    return `<div class="kpi"><div class="kpi-top"><span>${label}</span><span class="kpi-icon">${icon}</span></div><div class="kpi-value">${value}</div><div class="kpi-note">${note}</div></div>`;
}

function sortedRows(rows, key, direction = "asc") {
    const sign = direction === "desc" ? -1 : 1;
    return [...rows].sort((a, b) => {
        const av = a?.[key] ?? "";
        const bv = b?.[key] ?? "";
        const an = Number(av), bn = Number(bv);
        const bothNumeric = av !== "" && bv !== "" && Number.isFinite(an) && Number.isFinite(bn);
        const result = bothNumeric ? an - bn : String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: "base" });
        return result * sign;
    });
}

function sortHeading(label, view, key) {
    const cfg = state.tableFilters[view];
    const active = cfg.sort === key;
    const arrow = active ? (cfg.dir === "asc" ? "↑" : "↓") : "↕";
    return `<th><button type="button" class="table-sort" data-sort-view="${view}" data-sort-key="${key}" aria-label="Sort by ${esc(label)}">${label} ${arrow}</button></th>`;
}

function dashboard() {
    const filter = state.dashboardFilter;
    const from = filter.mode === "custom" ? filter.customDate : filter.from;
    const to = filter.mode === "custom" ? filter.customDate : filter.to;

    const periodActivities = state.activities.filter(a =>
        a.activityDate >= from &&
        a.activityDate <= to &&
        a.status !== "cancelled"
    );

    const periodEntries = state.entries.filter(e =>
        e.entryDate >= from && e.entryDate <= to
    );

    const due = periodActivities.filter(a => a.activityDate <= to);
    const delayed = due.filter(a => statusFor(a) === "delayed").length;
    const complete = due.filter(a => statusFor(a) === "completed").length;
    const statusRecorded = due.filter(a => actualFor(a) > 0);
    const shortfallCount = statusRecorded.filter(a => statusFor(a) === "shortfall-review").length;
    const qualityCheckCount = statusRecorded.filter(a => statusFor(a) === "quality-check").length;

    const actualM = periodEntries
        .filter(e => e.stage === "manufacturing")
        .reduce((s, e) => s + Number(e.goodQty || 0), 0);

    const actualP = periodEntries
        .filter(e => e.stage === "packaging")
        .reduce((s, e) => s + Number(e.goodQty || 0), 0);

    const mTarget = periodActivities
        .filter(a => a.stage === "manufacturing")
        .reduce((s, a) => s + Number(a.targetQty || 0), 0);

    const pTarget = periodActivities
        .filter(a => a.stage === "packaging")
        .reduce((s, a) => s + Number(a.targetQty || 0), 0);

    const pct = (a, t) => t ? Math.round(a / t * 100) : 0;

    // Upcoming activities on the Overview are limited to tomorrow only.
    const tomorrowDate = new Date();
    tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    const tomorrow = tomorrowDate.toLocaleDateString("en-CA");
    const upcoming = state.activities
        .filter(a => a.activityDate === tomorrow && a.status !== "cancelled")
        .sort((a, b) => (a.activityDate || "").localeCompare(b.activityDate || ""));

    const dailyRemarks = state.entries
        .filter(e => String(e.remarks || "").trim())
        .sort((a, b) => {
            const dateCompare = String(b.entryDate || "").localeCompare(String(a.entryDate || ""));
            if (dateCompare) return dateCompare;
            const timeOf = x => x.createdAt?.toDate ? x.createdAt.toDate().getTime() : (x.createdAt ? new Date(x.createdAt).getTime() : 0);
            return timeOf(b) - timeOf(a);
        })
        .slice(0, 8);

    const isToday = filter.mode === "today";
    const isCustom = filter.mode === "custom";
    const isRange = filter.mode === "range";
    const filterControls = `<div class="filters dashboard-date-filters">
        <button class="btn ${isToday ? "primary" : "ghost"}" id="dashToday" type="button" aria-pressed="${isToday}">Today</button>
        <button class="btn ${isCustom ? "primary" : "ghost"}" id="dashCustom" type="button" aria-pressed="${isCustom}">Custom</button>
        <button class="btn ${isRange ? "primary" : "ghost"}" id="dashRange" type="button" aria-pressed="${isRange}">Range</button>
        ${isCustom ? `<label class="dashboard-date-label" for="dashCustomDate">Date</label><input id="dashCustomDate" type="date" value="${esc(filter.customDate)}"><button class="btn ghost" id="dashApplyCustom" type="button">Apply</button>` : ""}
        ${isRange ? `<label class="dashboard-date-label" for="dashFrom">From</label><input id="dashFrom" type="date" value="${esc(filter.from)}"><label class="dashboard-date-label" for="dashTo">To</label><input id="dashTo" type="date" value="${esc(filter.to)}"><button class="btn ghost" id="dashApplyRange" type="button">Apply</button>` : ""}
    </div>`;
    return `<div class="section-head"><div><h3>Production at a glance</h3><p>Planned work, actual output and operational exceptions.</p></div>${filterControls}</div>
    <div class="kpi-grid">${kpi("Manufacturing output", fmt(actualM), "Actual good units recorded", "⚙")}${kpi("Packaging output", fmt(actualP), "Actual packed good units", "▣")}${kpi("Activities completed", `${complete}/${due.length}`, `${pct(complete, due.length)}% of activities due to date`, "✓")}${kpi("Overdue activities", fmt(delayed), "Incomplete tasks past scheduled date", "!")}</div>
    <div class="panel production-status-summary"><h3>Production status summary</h3><p class="panel-sub">Director's view of activities with output recorded in the selected period.</p><div class="status-summary-grid">
      <div class="status-summary-item completed"><strong>${complete}</strong><span>Completed</span></div>
      <div class="status-summary-item shortfall"><strong>${shortfallCount}</strong><span>Production Shortfall Review</span></div>
      <div class="status-summary-item quality"><strong>${qualityCheckCount}</strong><span>Quality Verification Required</span></div>
    </div><p class="panel-sub">Below target is flagged for shortfall review; above target is flagged for quality verification. Exact target achievement is completed.</p></div>
    <div class="dashboard-grid"><div class="panel"><h3>Planned vs actual output</h3><p class="panel-sub">Target totals are based only on activities with a target quantity.</p>
    ${[["Manufacturing", mTarget, actualM, ""], ["Packaging", pTarget, actualP, "pack"]].map(([n, t, a, c]) =>
        `<div class="bar-row"><span>${n}</span><div class="bar-track"><div class="bar-fill ${c}" style="width:${Math.min(100, pct(a, t))}%"></div></div><span class="bar-value">${pct(a, t)}%</span></div><div class="panel-sub">${fmt(a)} actual / ${fmt(t)} target</div>`
    ).join("")}
    </div><div class="panel"><h3>Activity status</h3><p class="panel-sub">All scheduled activities to date.</p><div class="status-list">${[["Completed", complete, ""], ["Production Shortfall Review", shortfallCount, "shortfall-review"], ["Quality Verification Required", qualityCheckCount, "quality-check"], ["Pending", due.filter(a => statusFor(a) === "pending").length, "pending"], ["Delayed", delayed, "delayed"]].map(([n, v, c]) =>
        `<div class="status-line"><span><i class="status-dot ${c}"></i>${n}</span><strong>${v}</strong></div>`
    ).join("")}</div><p class="panel-sub">Status exceptions are calculated from recorded good output against each activity target.</p></div></div>
    <div class="panel" style="margin-top:24px"><h3>Daily Remarks</h3><p class="panel-sub">Recent remarks recorded with daily production output.</p><div class="table-wrap"><table><thead><tr><th>Production date</th><th>Stage</th><th>Batch ref</th><th>Product</th><th>Remarks</th></tr></thead><tbody>${dailyRemarks.map(e => {
        const b = state.batches.find(x => x.id === e.batchId) || {};
        return `<tr><td>${dateLabel(e.entryDate)}</td><td>${esc(stageLabel[e.stage] || e.stage || "—")}</td><td>${esc(b.batchRef || e.batchRef || "—")}</td><td>${esc(b.skuName || e.skuName || "—")}</td><td style="min-width:240px;white-space:pre-wrap">${esc(e.remarks)}</td></tr>`;
    }).join("") || `<tr><td colspan="5" class="empty">No daily remarks have been recorded yet.</td></tr>`}</tbody></table></div><p class="panel-sub" style="margin:10px 0 0">Showing the latest ${dailyRemarks.length} remark${dailyRemarks.length === 1 ? "" : "s"}.</p></div>
    <div class="section-head" style="margin-top:24px"><div><h3>Upcoming activities</h3><p>Activities scheduled for tomorrow only (${dateLabel(tomorrow)}).</p></div><button class="btn ghost" data-goto="tasker">Open daily tasker</button></div>
    ${activityTable(upcoming)}</div>`;
}

function activityTable(rows, allowStatusOverride = false) {
    if (!rows.length) {
        return `<div class="table-wrap"><div class="empty">No scheduled activities yet. Create a batch and add its stage activities.</div></div>`;
    }

    return `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Batch ref</th><th>Product</th><th>Stage</th><th>Target qty</th><th>Actual qty</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(a => {
        const b = state.batches.find(x => x.id === a.batchId) || {};
        const actual = actualFor(a);
        const status = statusFor(a);

        return `<tr><td>${dateLabel(a.activityDate)}</td><td><strong>${esc(b.batchRef || a.batchRef || "—")}</strong></td><td>${esc(b.skuName || a.skuName || "—")}</td><td><span class="tag ${a.stage}">${stageLabel[a.stage] || a.stage}</span></td><td>${a.targetQty != null ? fmt(a.targetQty) : "—"}</td><td>${fmt(actual)}</td><td><span class="tag ${status}">${esc(statusLabel(status))}</span></td><td>${allowStatusOverride && hasPermission("manual_status_override") ? `<button class="action-link" data-manual-status="${a.id}">Change status</button>` : ""} ${hasPermission("edit_plans") ? `<button class="action-link" data-edit-activity="${a.id}">Edit plan</button>` : ""} ${canRecord() ? `<button class="action-link" data-record="${a.id}">Record output</button>` : ""}</td></tr>`;
    }).join("")}</tbody></table></div>`;
}

function tasker() {
    const selectedDate = state.taskerMode === "today" ? today() : (state.taskerDate || today());

    // Daily tasker displays only activities scheduled on the selected calendar day.
    // Overdue activities are intentionally not carried forward into another day.
    let rows = state.activities.filter(a => a.activityDate === selectedDate);

    rows.sort((a, b) => {
        const stageOrder = { manufacturing: 1, holding: 2, packaging: 3 };
        return (stageOrder[a.stage] || 9) - (stageOrder[b.stage] || 9) ||
            (a.batchRef || "").localeCompare(b.batchRef || "");
    });

    const isToday = state.taskerMode === "today";
    return `<div class="section-head"><div><h3>Daily production tasker</h3><p>Activities scheduled for ${dateLabel(selectedDate)} only.</p></div><div class="filters">
        <button class="btn ${isToday ? "primary" : "ghost"}" id="taskToday" type="button" aria-pressed="${isToday}">Today</button>
        <button class="btn ${!isToday ? "primary" : "ghost"}" id="taskCustom" type="button" aria-pressed="${!isToday}">Custom</button>
        ${!isToday ? `<label class="tasker-date-label" for="taskDate">Select date</label><input id="taskDate" type="date" value="${esc(selectedDate)}" aria-label="Select tasker date">` : ""}
        <button class="btn ghost" id="printTasker" type="button">Print sheet</button>
    </div></div>${activityTable(rows, true)}`;
}

function batches() {
    const cfg = state.tableFilters.batches;
    const term = cfg.search.trim().toLowerCase();
    const rows = sortedRows(state.batches.filter(b =>
        !term || `${b.batchRef || ""} ${b.skuName || ""}`.toLowerCase().includes(term)
    ), cfg.sort, cfg.dir);

    return `<div class="section-head"><div><h3>Batch register</h3><p>Batch-level production commitments and stage progress.</p></div>${hasPermission("create_batches") ? `<button class="btn primary" id="newBatch">+ Create batch</button>` : ""}</div>
    <div class="filters"><label class="field">Find batch<input id="batchSearch" type="search" placeholder="Search batch reference or product" value="${esc(cfg.search)}"></label><span class="panel-sub">${rows.length} of ${state.batches.length} batches</span></div>
    <div class="table-wrap"><table><thead><tr>${sortHeading("Batch ref", "batches", "batchRef")}${sortHeading("Product / SKU", "batches", "skuName")}${sortHeading("Planned qty", "batches", "targetQty")}<th>Manufacturing</th><th>Holding</th><th>Packaging</th>${sortHeading("Priority", "batches", "priority")}${sortHeading("Status", "batches", "status")}</tr></thead><tbody>${rows.map(b => {
        const aa = state.activities.filter(a => a.batchId === b.id);
        return `<tr><td><strong>${esc(b.batchRef)}</strong></td><td>${esc(b.skuName)}</td><td>${fmt(b.targetQty)} ${hasPermission("edit_batches") ? `<button class="action-link" data-edit-batch="${b.id}">Edit</button>` : ""}</td>${["manufacturing", "holding", "packaging"].map(stage => {
            const x = aa.filter(a => a.stage === stage);
            return `<td>${x.length ? x.map(a => `<span class="tag ${statusFor(a)}">${statusFor(a)}</span>`).join(" ") : "—"}</td>`;
        }).join("")}<td>${esc(b.priority || "Normal")}</td><td><span class="tag">${esc(b.status || "planned")}</span></td></tr>`;
    }).join("") || `<tr><td colspan="8" class="empty">No matching batches.</td></tr>`}</tbody></table></div>`;
}

function products() {
    const cfg = state.tableFilters.products;
    let rows = state.products.filter(p => cfg.stage === "all" || (p.workflow || []).includes(cfg.stage));
    rows = sortedRows(rows, cfg.sort, cfg.dir);
    return `<div class="section-head"><div><h3>Product register</h3><p>Define each SKU and its own production workflow.</p></div>${hasPermission("manage_products") ? `<button class="btn primary" id="newProduct">+ Add product</button>` : ""}</div>
    <div class="filters"><label class="field">Filter by workflow stage<select id="productStageFilter"><option value="all" ${cfg.stage === "all" ? "selected" : ""}>All stages</option>${["manufacturing","holding","packaging"].map(x => `<option value="${x}" ${cfg.stage === x ? "selected" : ""}>${stageLabel[x]}</option>`).join("")}</select></label><span class="panel-sub">${rows.length} of ${state.products.length} products</span></div>
    <div class="table-wrap"><table><thead><tr>${sortHeading("SKU / product", "products", "name")}${sortHeading("Unit", "products", "unit")}<th>Workflow stages</th>${sortHeading("Active", "products", "active")}</tr></thead><tbody>${rows.map(p =>
        `<tr><td><strong>${esc(p.name)}</strong></td><td>${esc(p.unit || "units")}</td><td>${(p.workflow || []).map(stage => `<span class="tag ${stage}">${stageLabel[stage] || stage}</span>`).join(" ")}</td><td>${p.active === false ? "No" : "Yes"}</td></tr>`
    ).join("") || `<tr><td colspan="4" class="empty">No matching products.</td></tr>`}</tbody></table></div>`;
}

function schedule() {
    const cfg = state.tableFilters.schedule;
    let rows = state.activities.filter(a =>
        (!cfg.from || (a.activityDate || "") >= cfg.from) &&
        (!cfg.to || (a.activityDate || "") <= cfg.to) &&
        (cfg.batch === "all" || a.batchId === cfg.batch)
    );
    rows = sortedRows(rows, cfg.sort, cfg.dir);
    return `<div class="section-head"><div><h3>Production schedule</h3><p>Activity calendar by stage. Filter by scheduled date and batch, then sort any listed column.</p></div><div class="filters">${hasPermission("import_plans") ? `<a class="btn ghost" href="./import-gantt.html">Import / update Gantt</a>` : ""}${hasPermission("create_activities") ? `<button class="btn primary" id="newActivity">+ Schedule activity</button>` : ""}</div></div>
    <div class="filters"><label class="field">From date<input id="scheduleFrom" type="date" value="${esc(cfg.from)}"></label><label class="field">To date<input id="scheduleTo" type="date" value="${esc(cfg.to)}"></label><label class="field">Batch<select id="scheduleBatch"><option value="all">All batches</option>${state.batches.map(b => `<option value="${esc(b.id)}" ${cfg.batch === b.id ? "selected" : ""}>${esc(b.batchRef)} — ${esc(b.skuName)}</option>`).join("")}</select></label><button class="btn ghost" id="clearScheduleFilters" type="button">Clear filters</button><span class="panel-sub">${rows.length} activities</span></div>
    <div class="table-wrap"><table><thead><tr>${sortHeading("Date", "schedule", "activityDate")}${sortHeading("Batch ref", "schedule", "batchRef")}${sortHeading("Product", "schedule", "skuName")}${sortHeading("Stage", "schedule", "stage")}${sortHeading("Target qty", "schedule", "targetQty")}<th>Actual qty</th>${sortHeading("Status", "schedule", "status")}<th></th></tr></thead><tbody>${rows.map(a => {
        const b = state.batches.find(x => x.id === a.batchId) || {};
        const status = statusFor(a);
        return `<tr><td>${dateLabel(a.activityDate)}</td><td><strong>${esc(b.batchRef || a.batchRef || "—")}</strong></td><td>${esc(b.skuName || a.skuName || "—")}</td><td><span class="tag ${a.stage}">${stageLabel[a.stage] || a.stage}</span></td><td>${a.targetQty != null ? fmt(a.targetQty) : "—"}</td><td>${fmt(actualFor(a))}</td><td><span class="tag ${status}">${esc(statusLabel(status))}</span></td><td>${hasPermission("manual_status_override") ? `<button class="action-link" data-manual-status="${a.id}">Change status</button>` : ""} ${hasPermission("edit_plans") ? `<button class="action-link" data-edit-activity="${a.id}">Edit plan</button>` : ""} ${canRecord() ? `<button class="action-link" data-record="${a.id}">Record output</button>` : ""}</td></tr>`;
    }).join("") || `<tr><td colspan="8" class="empty">No activities match the selected filters.</td></tr>`}</tbody></table></div>`;
}

function reports() {
    const cfg = state.tableFilters.reports;
    const defaultFrom = state.period.from || today();
    const defaultTo = state.period.to || today();
    const from = cfg.from || defaultFrom;
    const to = cfg.to || defaultTo;
    const days = Math.max(1, Math.round((new Date(to + "T00:00:00") - new Date(from + "T00:00:00")) / 86400000) + 1);
    const previousToDate = new Date(from + "T00:00:00");
    previousToDate.setDate(previousToDate.getDate() - 1);
    const previousTo = previousToDate.toLocaleDateString("en-CA");
    const previousFromDate = new Date(previousToDate);
    previousFromDate.setDate(previousFromDate.getDate() - days + 1);
    const previousFrom = previousFromDate.toLocaleDateString("en-CA");

    const inRange = (date, start, finish) => !!date && date >= start && date <= finish;
    const selectedActivities = state.activities.filter(a =>
        inRange(a.activityDate, from, to) && a.status !== "cancelled" &&
        (cfg.stage === "all" || a.stage === cfg.stage) &&
        (cfg.batch === "all" || a.batchId === cfg.batch)
    );
    const selectedEntries = state.entries.filter(e =>
        inRange(e.entryDate, from, to) &&
        (cfg.stage === "all" || e.stage === cfg.stage) &&
        (cfg.batch === "all" || e.batchId === cfg.batch)
    );
    const remarkEntries = selectedEntries
        .filter(e => String(e.remarks || "").trim())
        .sort((a, b) => {
            const dateCompare = String(b.entryDate || "").localeCompare(String(a.entryDate || ""));
            if (dateCompare) return dateCompare;
            const timeOf = x => x.createdAt?.toDate ? x.createdAt.toDate().getTime() : (x.createdAt ? new Date(x.createdAt).getTime() : 0);
            return timeOf(b) - timeOf(a);
        });
    const recordedTime = value => {
        const date = value?.toDate ? value.toDate() : (value ? new Date(value) : null);
        return date && !Number.isNaN(date.getTime())
            ? date.toLocaleString("en-KE", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
            : "—";
    };
    const previousActivities = state.activities.filter(a =>
        inRange(a.activityDate, previousFrom, previousTo) && a.status !== "cancelled" &&
        (cfg.stage === "all" || a.stage === cfg.stage) &&
        (cfg.batch === "all" || a.batchId === cfg.batch)
    );
    const previousEntries = state.entries.filter(e =>
        inRange(e.entryDate, previousFrom, previousTo) &&
        (cfg.stage === "all" || e.stage === cfg.stage) &&
        (cfg.batch === "all" || e.batchId === cfg.batch)
    );

    const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
    const metrics = (activities, entries) => {
        const planned = sum(activities, "targetQty");
        const good = sum(entries, "goodQty");
        const rejected = sum(entries, "rejectedQty");
        const variance = good - planned;
        const achievement = planned ? good / planned * 100 : null;
        const yieldPct = good + rejected ? good / (good + rejected) * 100 : null;
        return { planned, good, rejected, variance, achievement, yieldPct };
    };
    const current = metrics(selectedActivities, selectedEntries);
    const previous = metrics(previousActivities, previousEntries);
    const change = (value, prior) => prior ? ((value - prior) / Math.abs(prior)) * 100 : null;
    const changeText = (value, prior, suffix = "%") => {
        const delta = change(value, prior);
        if (delta === null) return "No prior-period baseline";
        return `${delta > 0 ? "+" : ""}${Math.round(delta)}${suffix} vs previous period`;
    };
    const pct = current.planned ? Math.round(current.good / current.planned * 100) : 0;
    const completed = selectedActivities.filter(a => {
        const actual = selectedEntries.filter(e => e.activityId === a.id).reduce((v, e) => v + Number(e.goodQty || 0), 0);
        return Number(a.targetQty || 0) > 0 && actual >= Number(a.targetQty);
    }).length;
    const delayed = selectedActivities.filter(a => {
        const actual = selectedEntries.filter(e => e.activityId === a.id).reduce((v, e) => v + Number(e.goodQty || 0), 0);
        return a.activityDate < today() && (Number(a.targetQty || 0) === 0 || actual < Number(a.targetQty));
    }).length;

    const stages = ["manufacturing", "holding", "packaging"].filter(stage => cfg.stage === "all" || cfg.stage === stage).map(stage => {
        const acts = selectedActivities.filter(a => a.stage === stage);
        const ents = selectedEntries.filter(e => e.stage === stage);
        const m = metrics(acts, ents);
        return { stage, ...m };
    });
    const batchIds = [...new Set([...selectedActivities.map(a => a.batchId), ...selectedEntries.map(e => e.batchId)].filter(Boolean))];
    let batchRows = batchIds.map(id => {
        const acts = selectedActivities.filter(a => a.batchId === id);
        const ents = selectedEntries.filter(e => e.batchId === id);
        const batch = state.batches.find(b => b.id === id) || {};
        const first = acts[0] || ents[0] || {};
        return { batchRef: batch.batchRef || first.batchRef || id, skuName: batch.skuName || first.skuName || "—", ...metrics(acts, ents) };
    });
    batchRows = sortedRows(batchRows, cfg.sort, cfg.dir);

    const dayMap = new Map();
    selectedActivities.forEach(a => {
        if (!dayMap.has(a.activityDate)) dayMap.set(a.activityDate, { date: a.activityDate, planned: 0, actual: 0, rejected: 0 });
        dayMap.get(a.activityDate).planned += Number(a.targetQty || 0);
    });
    selectedEntries.forEach(e => {
        if (!dayMap.has(e.entryDate)) dayMap.set(e.entryDate, { date: e.entryDate, planned: 0, actual: 0, rejected: 0 });
        dayMap.get(e.entryDate).actual += Number(e.goodQty || 0);
        dayMap.get(e.entryDate).rejected += Number(e.rejectedQty || 0);
    });
    const dailyRows = [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date));
    const maxDaily = Math.max(1, ...dailyRows.map(x => Math.max(x.planned, x.actual)));

    const insight = current.planned === 0 && current.good === 0
        ? "No planned targets or recorded production were found for this selection. Confirm that schedules and production entries have been captured."
        : current.achievement !== null && current.achievement >= 100
            ? `Output met or exceeded the plan by ${fmt(current.good - current.planned)} units. Review quality and rejected quantities before closing the period.`
            : `Output is ${fmt(Math.max(0, current.planned - current.good))} units below plan. Review the stage and batch breakdown to identify where the shortfall occurred.`;
    const qualityInsight = current.rejected > 0
        ? ` ${fmt(current.rejected)} rejected units were recorded; good-output yield is ${current.yieldPct === null ? "—" : `${Math.round(current.yieldPct)}%`}.`
        : " No rejected units were recorded in the selected period.";

    return `<div class="section-head"><div><h3>Production performance</h3><p>Executive review of output, plan achievement, quality, operational delays and period-on-period movement.</p></div>${hasPermission("export_reports") ? `<button class="btn ghost" id="exportCsv">Export activity CSV</button>` : ""}</div>
    <div class="panel" style="margin-bottom:16px"><div class="filters" style="align-items:end"><label class="field">Reporting date from<input id="reportFrom" type="date" value="${esc(from)}"></label><label class="field">Reporting date to<input id="reportTo" type="date" value="${esc(to)}"></label><label class="field">Production stage<select id="reportStageFilter"><option value="all" ${cfg.stage === "all" ? "selected" : ""}>All stages</option>${["manufacturing","holding","packaging"].map(x => `<option value="${x}" ${cfg.stage === x ? "selected" : ""}>${stageLabel[x]}</option>`).join("")}</select></label><label class="field">Batch<select id="reportBatchFilter"><option value="all">All batches</option>${state.batches.map(b => `<option value="${esc(b.id)}" ${cfg.batch === b.id ? "selected" : ""}>${esc(b.batchRef || b.skuName || b.id)}</option>`).join("")}</select></label><button class="btn primary" id="reportApply">Generate report</button></div><p class="panel-sub" style="margin:10px 0 0">Comparison: ${dateLabel(previousFrom)} – ${dateLabel(previousTo)} against ${dateLabel(from)} – ${dateLabel(to)} (equal-length periods).</p></div>
    <div class="kpi-grid">
      ${kpi("Planned output", fmt(current.planned), changeText(current.planned, previous.planned), "▤")}
      ${kpi("Actual good output", fmt(current.good), changeText(current.good, previous.good), "✓")}
      ${kpi("Plan achievement", current.planned ? `${pct}%` : "—", previous.achievement === null ? "No prior-period baseline" : changeText(current.achievement || 0, previous.achievement), "↗")}
      ${kpi("Rejected quantity", fmt(current.rejected), changeText(current.rejected, previous.rejected), "!")}
    </div>
    <div class="dashboard-grid" style="margin-top:16px"><div class="panel"><h3>Executive assessment</h3><p class="panel-sub">${dateLabel(from)} to ${dateLabel(to)}</p><p style="line-height:1.7;margin:14px 0">${esc(insight + qualityInsight)}</p><div class="status-list"><div class="status-line"><span>Activities scheduled</span><strong>${selectedActivities.length}</strong></div><div class="status-line"><span>Activities completed to target</span><strong>${completed}</strong></div><div class="status-line"><span>Past-due activities not yet at target</span><strong>${delayed}</strong></div><div class="status-line"><span>Good output variance</span><strong>${current.variance > 0 ? "+" : ""}${fmt(current.variance)}</strong></div></div></div>
    <div class="panel"><h3>Stage performance</h3><p class="panel-sub">Planned quantity compared with good output.</p>${stages.map(x => `<div class="bar-row"><span>${stageLabel[x.stage]}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, x.planned ? x.good / x.planned * 100 : 0)}%"></div></div><span class="bar-value">${x.planned ? `${Math.round(x.good / x.planned * 100)}%` : "—"}</span></div><div class="panel-sub" style="margin-bottom:12px">${fmt(x.good)} actual / ${fmt(x.planned)} planned · variance ${x.variance > 0 ? "+" : ""}${fmt(x.variance)}</div>`).join("") || `<p class="empty">No stage data for this selection.</p>`}</div></div>
    <div class="panel" style="margin-top:16px"><h3>Daily production movement</h3><p class="panel-sub">Daily planned targets are aligned to scheduled dates; actual output and rejects use the recorded production date.</p><div class="table-wrap"><table><thead><tr><th>Date</th><th>Planned</th><th>Good output</th><th>Rejected</th><th>Variance</th><th>Achievement</th></tr></thead><tbody>${dailyRows.map(d => `<tr><td>${dateLabel(d.date)}</td><td>${fmt(d.planned)}</td><td>${fmt(d.actual)}</td><td>${fmt(d.rejected)}</td><td>${fmt(d.actual-d.planned)}</td><td>${d.planned ? `${Math.round(d.actual/d.planned*100)}%` : "—"}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No daily activity or production records found.</td></tr>`}</tbody></table></div></div>
    <div class="panel" style="margin-top:16px"><h3>Batch performance analysis</h3><p class="panel-sub">Identify which batches contributed to output or production shortfalls. Use the column headings to sort.</p><div class="table-wrap"><table><thead><tr>${sortHeading("Batch", "reports", "batchRef")}${sortHeading("Product", "reports", "skuName")}${sortHeading("Planned", "reports", "planned")}${sortHeading("Good output", "reports", "good")}${sortHeading("Rejected", "reports", "rejected")}${sortHeading("Variance", "reports", "variance")}${sortHeading("Achievement", "reports", "achievement")}</tr></thead><tbody>${batchRows.map(x => `<tr><td><strong>${esc(x.batchRef)}</strong></td><td>${esc(x.skuName)}</td><td>${fmt(x.planned)}</td><td>${fmt(x.good)}</td><td>${fmt(x.rejected)}</td><td>${x.variance > 0 ? "+" : ""}${fmt(x.variance)}</td><td>${x.planned ? `${Math.round(x.good/x.planned*100)}%` : "—"}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No batch performance data for this selection.</td></tr>`}</tbody></table></div></div>
    <div class="panel" style="margin-top:16px"><h3>Daily remarks &amp; production events</h3><p class="panel-sub">Remarks captured when production output was recorded, shown for the selected reporting dates, stage and batch.</p><div class="table-wrap"><table><thead><tr><th>Production date</th><th>Stage / batch</th><th>SKU</th><th>Good output</th><th>Rejected</th><th>Shift / team</th><th>Remarks</th><th>Recorded by</th><th>Time recorded</th></tr></thead><tbody>${remarkEntries.map(e => `<tr><td>${dateLabel(e.entryDate)}</td><td><strong>${esc(stageLabel[e.stage] || e.stage || "—")}</strong><div class="panel-sub">${esc(e.batchRef || "—")}</div></td><td>${esc(e.skuName || "—")}</td><td>${fmt(e.goodQty)}</td><td>${fmt(e.rejectedQty)}</td><td>${esc(e.team || "—")}</td><td style="min-width:240px;white-space:pre-wrap">${esc(e.remarks)}</td><td>${esc(e.createdByEmail || e.createdBy || "—")}</td><td>${recordedTime(e.createdAt)}</td></tr>`).join("") || `<tr><td colspan="9" class="empty">No production remarks were recorded for this reporting selection.</td></tr>`}</tbody></table></div><p class="panel-sub" style="margin:10px 0 0">${remarkEntries.length} remark${remarkEntries.length === 1 ? "" : "s"} found. Only entries with a non-empty remark are listed.</p></div>
    <p class="panel-sub" style="margin-top:12px">Reporting note: planned quantities are grouped by scheduled activity date; actual good and rejected quantities are grouped by production entry date. Holding is shown as a process stage and should not be interpreted as finished output. Period comparison uses the immediately preceding period of equal duration.</p>`;
}
function render() {
    if (!state.profile) return;

    const views = {
        dashboard,
        tasker,
        schedule,
        batches,
        products,
        reports,
        permissions
    };

    $("#viewRoot").innerHTML = views[state.view]();
    if (state.view === "permissions") syncPermissionChecklist();
    const navPermissions = {
        dashboard: hasPermission("view_dashboard"),
        tasker: hasPermission("view_plans") || hasPermission("record_production"),
        schedule: ["view_plans","create_activities","edit_plans","import_plans"].some(hasPermission),
        batches: ["view_plans","create_batches","edit_batches"].some(hasPermission),
        products: ["view_plans","manage_products","create_batches"].some(hasPermission),
        reports: hasPermission("view_reports"),
        permissions: canAccessPermissions()
    };
    Object.entries(navPermissions).forEach(([view, visible]) => {
        const item = document.querySelector(`[data-view="${view}"]`);
        if (item) item.classList.toggle("hidden", !visible);
    });
}

$("#viewRoot").addEventListener("click", e => {
    const go = e.target.closest("[data-goto]");
    if (go) {
        setPage(go.dataset.goto);
        return;
    }

    const sortButton = e.target.closest("[data-sort-view][data-sort-key]");
    if (sortButton) {
        const cfg = state.tableFilters[sortButton.dataset.sortView];
        const key = sortButton.dataset.sortKey;
        if (cfg.sort === key) cfg.dir = cfg.dir === "asc" ? "desc" : "asc";
        else { cfg.sort = key; cfg.dir = "asc"; }
        render();
        return;
    }

    const rec = e.target.closest("[data-record]");
    if (rec) { recordOutput(rec.dataset.record); return; }
    const manualStatusButton = e.target.closest("[data-manual-status]");
    if (manualStatusButton) { manualStatusOverride(manualStatusButton.dataset.manualStatus); return; }
    const editActivityButton = e.target.closest("[data-edit-activity]");
    if (editActivityButton) { editActivity(editActivityButton.dataset.editActivity); return; }
    const editBatchButton = e.target.closest("[data-edit-batch]");
    if (editBatchButton) { editBatch(editBatchButton.dataset.editBatch); return; }

    if (e.target.id === "newBatch") newBatch();
    if (e.target.id === "newProduct") newProduct();
    if (e.target.id === "newActivity") newActivity();
    if (e.target.id === "savePermissions") savePermissions();
    if (e.target.id === "bootstrapSuperAdmin") bootstrapSuperAdmin();

    if (e.target.id === "taskToday") {
        state.taskerMode = "today";
        state.taskerDate = today();
        render();
    }
    if (e.target.id === "taskCustom") {
        state.taskerMode = "custom";
        state.taskerDate = state.taskerDate || today();
        render();
    }
    if (e.target.id === "printTasker") window.print();
    if (e.target.id === "reportApply") {
        const from = $("#reportFrom")?.value || "";
        const to = $("#reportTo")?.value || "";
        if (!from || !to || from > to) return toast("Choose a valid reporting date range");
        state.tableFilters.reports.from = from;
        state.tableFilters.reports.to = to;
        state.tableFilters.reports.stage = $("#reportStageFilter")?.value || "all";
        state.tableFilters.reports.batch = $("#reportBatchFilter")?.value || "all";
        render();
        return;
    }
    if (e.target.id === "dashToday") {
        const date = today();
        state.dashboardFilter = { mode: "today", customDate: date, from: date, to: date };
        render();
        return;
    }
    if (e.target.id === "dashCustom") {
        state.dashboardFilter.mode = "custom";
        state.dashboardFilter.customDate = state.dashboardFilter.customDate || today();
        render();
        return;
    }
    if (e.target.id === "dashRange") {
        state.dashboardFilter.mode = "range";
        state.dashboardFilter.from = state.dashboardFilter.from || today();
        state.dashboardFilter.to = state.dashboardFilter.to || today();
        render();
        return;
    }
    if (e.target.id === "dashApplyCustom") applyDashCustomDate();
    if (e.target.id === "dashApplyRange") applyDashRange();
    if (e.target.id === "exportCsv") exportReport();
    if (e.target.id === "clearScheduleFilters") {
        state.tableFilters.schedule = { from: "", to: "", batch: "all", sort: "activityDate", dir: "asc" };
        render();
    }
});

$("#viewRoot").addEventListener("submit", async e => {
    if (e.target.id !== "createManagementUser") return;
    e.preventDefault();
    await createManagementAccount(e.target);
});

async function createManagementAccount(form) {
    if (!isSuperAdmin()) return toast("Only Super Admin can create accounts");
    const displayName = form.elements.displayName.value.trim();
    const email = form.elements.email.value.trim().toLowerCase();
    const password = form.elements.password.value;
    if (!displayName || !email || password.length < 6) return toast("Enter a name, valid email and password of at least 6 characters");

    let secondaryApp;
    let secondaryAuth;
    let createdUser;
    try {
        secondaryApp = initializeApp(firebaseConfig, `management-account-${Date.now()}`);
        secondaryAuth = getAuth(secondaryApp);
        const credential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
        createdUser = credential.user;
        await setDoc(doc(db, "users", createdUser.uid), {
            uid: createdUser.uid,
            email,
            displayName,
            role: "management",
            active: true,
            superAdmin: false,
            permissions: {},
            createdAt: serverTimestamp(),
            createdBy: state.user.uid
        });
        await addDoc(collection(db, "activity_history"), {
            entityType: "user", entityId: createdUser.uid, action: "management_account_created",
            after: { email, displayName, role: "management", permissions: {} },
            changedBy: state.user.uid, changedAt: serverTimestamp()
        });
        form.reset();
        await loadAll();
        const userSelect = $("#permissionUser");
        if (userSelect) {
            userSelect.value = createdUser.uid;
            syncPermissionChecklist();
        }
        toast("Management account created. Assign its permissions below.");
    } catch (error) {
        if (createdUser && secondaryAuth?.currentUser?.uid === createdUser.uid) {
            try { await deleteUser(createdUser); } catch (_) {}
        }
        console.error("Management account creation failed:", error);
        toast(error.code === "auth/email-already-in-use" ? "That email already has an account" : (error.message || "Could not create account"));
    } finally {
        if (secondaryAuth) { try { await signOut(secondaryAuth); } catch (_) {} }
        if (secondaryApp) { try { await deleteApp(secondaryApp); } catch (_) {} }
    }
}

$("#viewRoot").addEventListener("change", e => {
    if (e.target.id === "taskDate") {
        state.taskerDate = e.target.value || today();
        state.taskerMode = "custom";
        render();
    }
    if (e.target.id === "permissionUser") syncPermissionChecklist();
    if (e.target.id === "productStageFilter") {
        state.tableFilters.products.stage = e.target.value;
        render();
    }
    if (e.target.id === "batchSearch") {
        state.tableFilters.batches.search = e.target.value;
        render();
    }
    if (e.target.id === "scheduleFrom" || e.target.id === "scheduleTo" || e.target.id === "scheduleBatch") {
        const cfg = state.tableFilters.schedule;
        cfg.from = $("#scheduleFrom")?.value || "";
        cfg.to = $("#scheduleTo")?.value || "";
        cfg.batch = $("#scheduleBatch")?.value || "all";
        render();
    }
    if (e.target.id === "reportStageFilter") state.tableFilters.reports.stage = e.target.value;
    if (e.target.id === "reportBatchFilter") state.tableFilters.reports.batch = e.target.value;
    if (e.target.id === "reportApply") {
        const from = $("#reportFrom")?.value || "";
        const to = $("#reportTo")?.value || "";
        if (!from || !to || from > to) return toast("Choose a valid reporting date range");
        state.tableFilters.reports.from = from;
        state.tableFilters.reports.to = to;
        state.tableFilters.reports.stage = $("#reportStageFilter")?.value || "all";
        state.tableFilters.reports.batch = $("#reportBatchFilter")?.value || "all";
        render();
    }
});

async function newProduct() {
    if (!hasPermission("manage_products")) return toast("You do not have permission to add products");
    showModal("Add product", `<form id="productForm"><div class="form-grid">${field("Product / SKU name", "name", "text", "", true)}${field("Unit of measure", "unit", "text", "pieces", true)}<label class="field full-span">Workflow stages (select all that apply)<div class="filters"><label><input type="checkbox" name="workflow" value="manufacturing" checked> Manufacturing</label><label><input type="checkbox" name="workflow" value="holding"> Holding / settling</label><label><input type="checkbox" name="workflow" value="packaging" checked> Packaging</label></div></label></div>${formButtons()}</form>`);

    $("#productForm").onsubmit = async e => {
        e.preventDefault();

        const f = new FormData(e.target);
        const workflow = [...e.target.querySelectorAll('[name="workflow"]:checked')].map(x => x.value);

        if (!workflow.length) {
            toast("Select at least one workflow stage");
            return;
        }

        await addDoc(collection(db, "products"), {
            name: f.get("name").trim(),
            unit: f.get("unit"),
            workflow,
            active: true,
            createdAt: serverTimestamp(),
            createdBy: state.user.uid
        });

        closeModal();
        await loadAll();
        toast("Product saved");
    };
}

async function newBatch() {
    if (!hasPermission("create_batches")) return toast("You do not have permission to create batches");
    if (!state.products.length) {
        toast("Add a product before creating a batch");
        return;
    }

    showModal("Create production batch", `<form id="batchForm"><div class="form-grid">${field("Batch reference", "batchRef", "text", "", true)}${selectField("Product / SKU", "productId", state.products.map(p => ({ value: p.id, label: p.name })))}${field("Planned batch quantity", "targetQty", "number", "", true, 'min="1" step="1"')}${field("Planned start date", "startDate", "date", today(), true)}${field("Priority", "priority", "text", "Normal")}${field("Total packing hours (optional)", "packHours", "number", "", "", 'min="0" step="0.25"')}</div>${formButtons()}</form>`);

    $("#batchForm").onsubmit = async e => {
        e.preventDefault();

        const f = new FormData(e.target);
        const product = state.products.find(p => p.id === f.get("productId"));

        const batch = {
            batchRef: f.get("batchRef").trim(),
            productId: product.id,
            skuName: product.name,
            targetQty: Math.round(Number(f.get("targetQty"))),
            startDate: f.get("startDate"),
            priority: f.get("priority") || "Normal",
            packHours: Number(f.get("packHours") || 0),
            status: "planned",
            createdAt: serverTimestamp(),
            createdBy: state.user.uid
        };

        const ref = await addDoc(collection(db, "batches"), batch);

        for (const stage of product.workflow || []) {
            await addDoc(collection(db, "activities"), {
                batchId: ref.id,
                batchRef: batch.batchRef,
                skuName: product.name,
                stage,
                activityDate: batch.startDate,
                targetQty: null,
                status: "pending",
                createdAt: serverTimestamp(),
                createdBy: state.user.uid
            });
        }

        closeModal();
        await loadAll();
        toast("Batch and workflow activities created");
    };
}

async function newActivity() {
    if (!hasPermission("create_activities")) return toast("You do not have permission to schedule activities");
    if (!state.batches.length) {
        toast("Create a batch first");
        return;
    }

    showModal("Schedule activity", `<form id="activityForm"><div class="form-grid">${selectField("Batch", "batchId", state.batches.map(b => ({ value: b.id, label: `${b.batchRef} — ${b.skuName}` })))}${selectField("Stage", "stage", ["manufacturing", "holding", "packaging"].map(s => ({ value: s, label: stageLabel[s] })))}${field("Scheduled date", "activityDate", "date", today(), true)}${field("Daily target quantity (optional)", "targetQty", "number", "", "", 'min="0" step="1"')}<label class="field full-span">Supervisor / assignee<input name="assignedTo" placeholder="Name or user email"></label></div>${formButtons()}</form>`);

    $("#activityForm").onsubmit = async e => {
        e.preventDefault();

        const f = new FormData(e.target);
        const b = state.batches.find(x => x.id === f.get("batchId"));

        await addDoc(collection(db, "activities"), {
            batchId: b.id,
            batchRef: b.batchRef,
            skuName: b.skuName,
            stage: f.get("stage"),
            activityDate: f.get("activityDate"),
            targetQty: f.get("targetQty") ? Math.round(Number(f.get("targetQty"))) : null,
            assignedTo: f.get("assignedTo"),
            status: "pending",
            createdAt: serverTimestamp(),
            createdBy: state.user.uid
        });

        closeModal();
        await loadAll();
        toast("Activity scheduled");
    };
}

async function recordOutput(activityId) {
    if (!hasPermission("record_production")) return toast("You do not have permission to record production");
    const a = state.activities.find(x => x.id === activityId);

    showModal("Record production output", `<form id="entryForm"><div class="panel-sub">${esc(a.batchRef || "")} · ${esc(a.skuName || "")} · ${stageLabel[a.stage]}</div><div class="form-grid">${field("Good quantity completed", "goodQty", "number", "", true, 'min="0" step="1"')}${field("Rejected / damaged quantity", "rejectedQty", "number", "0", false, 'min="0" step="1"')}${field("Production date", "entryDate", "date", today(), true)}${field("Shift / team", "team", "text", "")}${field("Start time", "startTime", "time", "")}${field("End time", "endTime", "time", "")}<label class="field full-span">Remarks<textarea name="remarks"></textarea></label></div>${formButtons()}</form>`);

    $("#entryForm").onsubmit = async e => {
        e.preventDefault();

        const f = new FormData(e.target);
        const good = Math.round(Number(f.get("goodQty")));
        const reject = Math.round(Number(f.get("rejectedQty") || 0));

        if (good + reject <= 0) {
            toast("Enter a quantity greater than zero");
            return;
        }

        await addDoc(collection(db, "production_entries"), {
            activityId: a.id,
            batchId: a.batchId,
            batchRef: a.batchRef,
            skuName: a.skuName,
            stage: a.stage,
            entryDate: f.get("entryDate"),
            goodQty: good,
            rejectedQty: reject,
            team: f.get("team"),
            startTime: f.get("startTime"),
            endTime: f.get("endTime"),
            remarks: f.get("remarks"),
            createdAt: serverTimestamp(),
            createdBy: state.user.uid,
            createdByEmail: state.user.email
        });

        // A fresh output entry recalculates the status from actual versus target.
        if (a.manualStatusOverride === true) {
            await updateDoc(doc(db, "activities", a.id), {
                manualStatusOverride: false,
                manualStatus: "",
                manualStatusReason: "",
                manualStatusBy: "",
                manualStatusAt: serverTimestamp()
            });
            await writeAudit("activity", a.id, "manual_status_override_cleared_by_new_output",
                { manualStatus: a.manualStatus || "" }, { manualStatusOverride: false });
        }
        closeModal();
        await loadAll();
        toast("Production entry saved");
    };
}

function permissions() {
    if (!isSuperAdmin()) {
        return `<div class="panel"><h3>Super Admin access required</h3><p class="panel-sub">Only the initial Super Admin can grant or revoke permissions. Your account UID is:</p><p><code>${esc(state.user?.uid || "")}</code></p><p class="panel-sub">To bootstrap this account, copy the UID into <code>BOOTSTRAP_SUPER_ADMIN_UID</code> in <code>app.js</code> and <code>BOOTSTRAP_SUPER_ADMIN_UID</code> in <code>firestore.rules</code>, deploy the rules, then refresh this page.</p>${state.user?.uid === BOOTSTRAP_SUPER_ADMIN_UID ? `<button class="btn primary" id="bootstrapSuperAdmin">Activate Super Admin for this account</button>` : ""}</div>`;
    }
    const users = state.users.length ? state.users : [{ id: state.user.uid, ...state.profile }];
    return `<div class="section-head"><div><h3>Access control centre</h3><p>Create user accounts and assign only the access rights they need.</p></div></div>
    <div class="panel"><h3>Create Management account</h3><p class="panel-sub">Create a separate login for Management. The account starts with no permissions; you decide what it can access below.</p>
      <form id="createManagementUser" class="form-grid">
        ${field("Full name", "displayName", "text", "", true)}
        ${field("Email address", "email", "email", "", true)}
        ${field("Temporary password (minimum 6 characters)", "password", "password", "", true, 'minlength="6" autocomplete="new-password"')}
        <div class="form-actions"><button class="btn primary" type="submit">Create Management account</button></div>
      </form>
    </div>
    <div class="panel"><p class="panel-sub">Super Admin account: ${esc(state.user.email || state.user.uid)}. Super Admin rights cannot be removed from this screen.</p><label class="field">Select user<select id="permissionUser">${users.map(u => `<option value="${esc(u.id)}">${esc(u.displayName || u.email || u.id)} — ${esc(u.role || "user")}${u.superAdmin ? " (Super Admin)" : ""}</option>`).join("")}</select></label><div id="permissionChecklist" class="permission-grid">${PERMISSIONS.map(([key,label]) => `<label class="permission-item"><input type="checkbox" data-permission="${key}"> <span>${label}</span></label>`).join("")}</div><div class="form-actions"><button class="btn primary" id="savePermissions">Save permissions</button></div></div>`;
}

function selectedPermissionUser() {
    const selectedId = $("#permissionUser")?.value;
    return state.users.find(u => u.id === selectedId) ||
        (state.profile?.uid === selectedId ? { id: state.profile.uid, ...state.profile } : null);
}

function syncPermissionChecklist() {
    const user = selectedPermissionUser();
    document.querySelectorAll("[data-permission]").forEach(el => {
        el.checked = user?.superAdmin === true || user?.permissions?.[el.dataset.permission] === true;
        el.disabled = user?.superAdmin === true;
    });
}

async function savePermissions() {
    if (!isSuperAdmin()) return toast("Only Super Admin can change permissions");
    const user = selectedPermissionUser();
    if (!user) return toast("Select a user");
    if (user.superAdmin) return toast("Super Admin rights are protected");
    const permissions = {};
    document.querySelectorAll("[data-permission]").forEach(el => permissions[el.dataset.permission] = el.checked);
    const before = user.permissions || {};
    await updateDoc(doc(db, "users", user.id), { permissions, permissionsUpdatedAt: serverTimestamp(), permissionsUpdatedBy: state.user.uid });
    await addDoc(collection(db, "activity_history"), { entityType: "user", entityId: user.id, action: "permissions_updated", before, after: permissions, changedBy: state.user.uid, changedAt: serverTimestamp() });
    await loadAll();
    toast("User permissions saved");
}

async function bootstrapSuperAdmin() {
    if (!state.user || state.user.uid !== BOOTSTRAP_SUPER_ADMIN_UID || BOOTSTRAP_SUPER_ADMIN_UID.includes("PASTE_")) return toast("Set the verified UID in app.js and firestore.rules first");
    await updateDoc(doc(db, "users", state.user.uid), { superAdmin: true, role: "admin", permissions: {}, superAdminActivatedAt: serverTimestamp() });
    const snap = await getDoc(doc(db, "users", state.user.uid));
    state.profile = { uid: state.user.uid, ...snap.data() };
    await loadAll();
    setPage("permissions");
    toast("Super Admin access activated");
}

async function writeAudit(entityType, entityId, action, before, after) {
    await addDoc(collection(db, "activity_history"), { entityType, entityId, action, before, after, changedBy: state.user.uid, changedAt: serverTimestamp() });
}

async function manualStatusOverride(id) {
    if (!hasPermission("manual_status_override")) return toast("Only an authorised administrator can manually change production status");
    const a = state.activities.find(x => x.id === id);
    if (!a) return;
    const current = statusFor(a);
    const choices = [
        ["completed", "Completed"],
        ["shortfall-review", "Production Shortfall Review"],
        ["quality-check", "Quality Verification Required"],
        ["pending", "Pending"],
        ["delayed", "Delayed"],
        ["cancelled", "Cancelled"]
    ];
    showModal("Manual production status override", `<form id="manualStatusForm"><p class="panel-sub">${esc(a.batchRef || "")} · ${esc(a.skuName || "")} · ${stageLabel[a.stage] || a.stage}</p><div class="form-grid">${selectField("Production status", "manualStatus", choices.map(([value,label]) => ({value,label})), current)}<label class="field full-span">Reason for override<textarea name="reason" required placeholder="Explain why the automatically calculated status is being changed"></textarea></label></div><p class="panel-sub">This manual status remains in effect until the next production output is recorded.</p>${formButtons()}</form>`);
    $("#manualStatusForm").onsubmit = async e => {
        e.preventDefault();
        const f = new FormData(e.target);
        const selected = String(f.get("manualStatus") || "");
        const reason = String(f.get("reason") || "").trim();
        if (!choices.some(([value]) => value === selected) || !reason) return toast("Select a status and provide a reason");
        await updateDoc(doc(db, "activities", id), {
            manualStatusOverride: true,
            manualStatus: selected,
            manualStatusReason: reason,
            manualStatusBy: state.user.uid,
            manualStatusAt: serverTimestamp()
        });
        await writeAudit("activity", id, "production_status_manually_overridden",
            { status: current, manualStatusOverride: a.manualStatusOverride === true },
            { status: selected, reason, manualStatusOverride: true });
        closeModal();
        await loadAll();
        toast("Production status updated and recorded in history");
    };
}

async function editActivity(id) {
    if (!hasPermission("edit_plans")) return toast("You do not have permission to edit plans");
    const a = state.activities.find(x => x.id === id); if (!a) return;
    showModal("Edit scheduled activity", `<form id="editActivityForm"><div class="form-grid">${field("Scheduled date", "activityDate", "date", a.activityDate, true)}${field("Daily target quantity", "targetQty", "number", a.targetQty ?? "", false, 'min="0" step="1"')}${field("Supervisor / assignee", "assignedTo", "text", a.assignedTo || "")}</div>${formButtons()}</form>`);
    $("#editActivityForm").onsubmit = async e => {
        e.preventDefault(); const f = new FormData(e.target);
        const before = { activityDate:a.activityDate, targetQty:a.targetQty ?? null, assignedTo:a.assignedTo || "" };
        const after = { activityDate:f.get("activityDate"), targetQty:f.get("targetQty") === "" ? null : Math.round(Number(f.get("targetQty"))), assignedTo:f.get("assignedTo") };
        const auditAfter = { ...after };
        await updateDoc(doc(db,"activities",id), { ...after, manualOverrideFields: arrayUnion("activityDate", "targetQty") });
        await writeAudit("activity",id,"plan_updated",before,auditAfter);
        closeModal(); await loadAll(); toast("Plan updated and recorded in history");
    };
}

async function editBatch(id) {
    if (!hasPermission("edit_batches")) return toast("You do not have permission to edit batches");
    const b = state.batches.find(x => x.id === id); if (!b) return;
    showModal("Edit batch commitment", `<form id="editBatchForm"><div class="form-grid">${field("Planned batch quantity", "targetQty", "number", b.targetQty, true, 'min="0" step="1"')}${field("Planned start date", "startDate", "date", b.startDate, true)}${field("Priority", "priority", "text", b.priority || "Normal")}</div>${formButtons()}</form>`);
    $("#editBatchForm").onsubmit = async e => {
        e.preventDefault(); const f = new FormData(e.target);
        const before = { targetQty:b.targetQty, startDate:b.startDate, priority:b.priority || "Normal" };
        const after = { targetQty:Math.round(Number(f.get("targetQty"))), startDate:f.get("startDate"), priority:f.get("priority") || "Normal" };
        const auditAfter = { ...after };
        await updateDoc(doc(db,"batches",id), { ...after, manualOverrideFields: arrayUnion("targetQty", "startDate", "priority") });
        await writeAudit("batch",id,"batch_plan_updated",before,auditAfter);
        closeModal(); await loadAll(); toast("Batch plan updated");
    };
}

function applyDashCustomDate() {
    const date = $("#dashCustomDate")?.value || "";
    if (!date) return toast("Choose a date");
    state.dashboardFilter.mode = "custom";
    state.dashboardFilter.customDate = date;
    state.dashboardFilter.from = date;
    state.dashboardFilter.to = date;
    render();
}

function applyDashRange() {
    const from = $("#dashFrom")?.value || "";
    const to = $("#dashTo")?.value || "";
    if (!from || !to || from > to) {
        toast("Choose a valid date range");
        return;
    }
    state.dashboardFilter.mode = "range";
    state.dashboardFilter.from = from;
    state.dashboardFilter.to = to;
    render();
}

function exportReport() {
    if (!hasPermission("export_reports")) return toast("You do not have permission to export reports");
    const rows = [
        ["Date", "Batch Ref", "Product", "Stage", "Target Qty", "Actual Good Qty", "Status"],
        ...state.activities.map(a => {
            const b = state.batches.find(x => x.id === a.batchId) || {};
            return [
                a.activityDate,
                b.batchRef || a.batchRef,
                b.skuName || a.skuName,
                a.stage,
                a.targetQty ?? "",
                actualFor(a),
                statusFor(a)
            ];
        })
    ];

    const csv = rows.map(r =>
        r.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")
    ).join("\n");

    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");

    a.href = url;
    a.download = "covigen-production-report.csv";
    a.click();

    URL.revokeObjectURL(url);
}
