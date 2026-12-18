
import { auth, db, firebaseConfigured } from "./firebase.js";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, query, where, orderBy,
  serverTimestamp, onSnapshot
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const $ = s => document.querySelector(s);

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
    products: "Product settings",
    reports: "Reports"
};

const stageLabel = {
    manufacturing: "Manufacturing",
    holding: "Holding / settling",
    packaging: "Packaging"
};

const fmt = n => Number(n || 0).toLocaleString("en-KE");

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

function canManage() {
    return ["manager", "admin"].includes(state.profile?.role);
}

function canRecord() {
    return ["manager", "admin", "supervisor"].includes(state.profile?.role);
}

function setPage(view) {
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
    const [b, p, a, e] = await Promise.all(
        ["batches", "products", "activities", "production_entries"].map(c =>
            getDocs(collection(db, c))
        )
    );

    state.batches = b.docs.map(d => ({ id: d.id, ...d.data() }));
    state.products = p.docs.map(d => ({ id: d.id, ...d.data() }));
    state.activities = a.docs.map(d => ({ id: d.id, ...d.data() }));
    state.entries = e.docs.map(d => ({ id: d.id, ...d.data() }));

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

    $("#userName").textContent = state.profile.displayName || user.email;
    $("#userRole").textContent = state.profile.role === "manager" || state.profile.role === "admin" ? "Admin" : (state.profile.role || "user");
    $("#userInitial").textContent = (state.profile.displayName || user.email || "U").slice(0, 1).toUpperCase();

    $("#loginScreen").classList.add("hidden");
    $("#appShell").classList.remove("hidden");

    await loadAll();
    setPage("dashboard");
}

$("#loginForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    $("#loginError").textContent = "";

    if (!firebaseConfigured) {
        $("#loginError").textContent = "Add your Firebase web configuration in js/firebase.js before signing in.";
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
    const actual = state.entries
        .filter(x => x.activityId === a.id)
        .reduce((s, x) => s + Number(x.goodQty || 0), 0);

    if (a.status === "cancelled") return "cancelled";
    if (a.targetQty && actual >= Number(a.targetQty)) return "completed";
    if (actual > 0) return "in-progress";
    if (a.activityDate < today()) return "delayed";

    return a.status || "pending";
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

function dashboard() {
    const { from, to } = state.period;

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

    const recent = [...periodActivities]
        .sort((a, b) => (a.activityDate || "").localeCompare(b.activityDate || ""))
        .slice(0, 8);

    return `<div class="section-head"><div><h3>Production at a glance</h3><p>Planned work, actual output and operational exceptions.</p></div><div class="filters"><input id="dashFrom" type="date" value="${from}"><input id="dashTo" type="date" value="${to}"><button class="btn ghost" id="dashApply">Apply period</button></div></div>
    <div class="kpi-grid">${kpi("Manufacturing output", fmt(actualM), "Actual good units recorded", "⚙")}${kpi("Packaging output", fmt(actualP), "Actual packed good units", "▣")}${kpi("Activities completed", `${complete}/${due.length}`, `${pct(complete, due.length)}% of activities due to date`, "✓")}${kpi("Overdue activities", fmt(delayed), "Incomplete tasks past scheduled date", "!")}</div>
    <div class="dashboard-grid"><div class="panel"><h3>Planned vs actual output</h3><p class="panel-sub">Target totals are based only on activities with a target quantity.</p>
    ${[["Manufacturing", mTarget, actualM, ""], ["Packaging", pTarget, actualP, "pack"]].map(([n, t, a, c]) =>
        `<div class="bar-row"><span>${n}</span><div class="bar-track"><div class="bar-fill ${c}" style="width:${Math.min(100, pct(a, t))}%"></div></div><span class="bar-value">${pct(a, t)}%</span></div><div class="panel-sub">${fmt(a)} actual / ${fmt(t)} target</div>`
    ).join("")}
    </div><div class="panel"><h3>Activity status</h3><p class="panel-sub">All scheduled activities to date.</p><div class="status-list">${[["Completed", complete, ""], ["In progress", due.filter(a => statusFor(a) === "in-progress").length, "progress"], ["Pending", due.filter(a => statusFor(a) === "pending").length, "pending"], ["Delayed", delayed, "delayed"]].map(([n, v, c]) =>
        `<div class="status-line"><span><i class="status-dot ${c}"></i>${n}</span><strong>${v}</strong></div>`
    ).join("")}</div></div></div>
    <div class="section-head" style="margin-top:24px"><div><h3>Upcoming and outstanding activities</h3><p>Nearest scheduled production work.</p></div><button class="btn ghost" data-goto="tasker">Open daily tasker</button></div>
    ${activityTable(recent)}</div>`;
}

function activityTable(rows) {
    if (!rows.length) {
        return `<div class="table-wrap"><div class="empty">No scheduled activities yet. Create a batch and add its stage activities.</div></div>`;
    }

    return `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Batch ref</th><th>Product</th><th>Stage</th><th>Target qty</th><th>Actual qty</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(a => {
        const b = state.batches.find(x => x.id === a.batchId) || {};
        const actual = actualFor(a);
        const status = statusFor(a);

        return `<tr><td>${dateLabel(a.activityDate)}</td><td><strong>${esc(b.batchRef || a.batchRef || "—")}</strong></td><td>${esc(b.skuName || a.skuName || "—")}</td><td><span class="tag ${a.stage}">${stageLabel[a.stage] || a.stage}</span></td><td>${a.targetQty ? fmt(a.targetQty) : "—"}</td><td>${fmt(actual)}</td><td><span class="tag ${status}">${status}</span></td><td>${canRecord() ? `<button class="action-link" data-record="${a.id}">Record output</button>` : ""}</td></tr>`;
    }).join("")}</tbody></table></div>`;
}

function tasker() {
    const d = $("#taskDate")?.value || today();
    const stage = $("#taskStage")?.value || "all";
    const status = $("#taskStatus")?.value || "all";

    let rows = state.activities.filter(a =>
        a.activityDate === d ||
        (a.activityDate < d && statusFor(a) !== "completed")
    );

    if (stage !== "all") rows = rows.filter(a => a.stage === stage);
    if (status !== "all") rows = rows.filter(a => statusFor(a) === status);

    rows.sort((a, b) =>
        (a.activityDate || "").localeCompare(b.activityDate || "")
    );

    return `<div class="section-head"><div><h3>Daily production tasker</h3><p>Scheduled work for the selected date, including overdue carry-forward.</p></div><div class="filters"><input id="taskDate" type="date" value="${d}"><select id="taskStage"><option value="all">All stages</option><option value="manufacturing" ${stage === "manufacturing" ? "selected" : ""}>Manufacturing</option><option value="holding" ${stage === "holding" ? "selected" : ""}>Holding / settling</option><option value="packaging" ${stage === "packaging" ? "selected" : ""}>Packaging</option></select><select id="taskStatus"><option value="all">All statuses</option>${["pending", "in-progress", "completed", "delayed"].map(s => `<option ${status === s ? "selected" : ""}>${s}</option>`).join("")}</select><button class="btn ghost" id="printTasker">Print sheet</button></div></div>${activityTable(rows)}`;
}

function batches() {
    return `<div class="section-head"><div><h3>Batch register</h3><p>Batch-level production commitments and stage progress.</p></div>${canManage() ? `<button class="btn primary" id="newBatch">+ Create batch</button>` : ""}</div>
    <div class="table-wrap"><table><thead><tr><th>Batch ref</th><th>Product / SKU</th><th>Batch size</th><th>Packaging target</th><th>Manufacturing</th><th>Holding</th><th>Packaging</th><th>Priority</th><th>Status</th></tr></thead><tbody>${state.batches.map(b => {
        const aa = state.activities.filter(a => a.batchId === b.id);

        return `<tr><td><strong>${esc(b.batchRef)}</strong></td><td>${esc(b.skuName)}</td><td>${fmt(b.batchSize ?? b.targetQty)}</td><td>${fmt(b.plannedQty ?? b.targetQty)}</td>${["manufacturing", "holding", "packaging"].map(s => {
            const x = aa.filter(a => a.stage === s);
            return `<td>${x.length ? x.map(a => `<span class="tag ${statusFor(a)}">${statusFor(a)}</span>`).join(" ") : "—"}</td>`;
        }).join("")}<td>${esc(b.priority || "Normal")}</td><td><span class="tag">${esc(b.status || "planned")}</span></td></tr>`;
    }).join("") || `<tr><td colspan="9" class="empty">No batches created.</td></tr>`}</tbody></table></div>`;
}

function products() {
    return `<div class="section-head"><div><h3>Product register</h3><p>Define each SKU and its own production workflow.</p></div>${canManage() ? `<button class="btn primary" id="newProduct">+ Add product</button>` : ""}</div>
    <div class="table-wrap"><table><thead><tr><th>SKU / product</th><th>Unit</th><th>Holding days</th><th>Packaging days</th><th>Active</th><th></th></tr></thead><tbody>${state.products.map(p =>
        `<tr><td><strong>${esc(p.name)}</strong></td><td>${esc(p.unit || "units")}</td><td>${Number(p.holdingDays || 0)}</td><td>${Number(p.packagingDays || 0)}</td><td>${p.active === false ? "No" : "Yes"}</td><td>${canManage() ? `<button class="action-link" data-edit-product="${p.id}">Edit periods</button>` : ""}</td></tr>`
    ).join("") || `<tr><td colspan="6" class="empty">No products registered.</td></tr>`}</tbody></table></div>`;
}

function schedule() {
    return `<div class="section-head"><div><h3>Production schedule</h3><p>Manufacturing is entered once; holding and packaging dates are calculated automatically from product settings.</p></div></div>${activityTable([...state.activities].sort((a, b) => (a.activityDate || "").localeCompare(b.activityDate || "")))}`;
}

function reports() {
    const byStage = ["manufacturing", "holding", "packaging"].map(s => ({
        stage: s,
        planned: state.activities.filter(a => a.stage === s).reduce((v, a) => v + Number(a.targetQty || 0), 0),
        actual: stageTotal(s)
    }));

    return `<div class="section-head"><div><h3>Production performance report</h3><p>Aggregate planned activity quantities against recorded good output. Holding is tracked as a process stage, not counted as finished output.</p></div><button class="btn ghost" id="exportCsv">Export activity CSV</button></div>
    <div class="table-wrap"><table><thead><tr><th>Stage</th><th>Planned target qty</th><th>Actual good qty</th><th>Variance</th><th>Achievement</th></tr></thead><tbody>${byStage.map(x =>
        `<tr><td><span class="tag ${x.stage}">${stageLabel[x.stage]}</span></td><td>${fmt(x.planned)}</td><td>${fmt(x.actual)}</td><td>${fmt(x.actual - x.planned)}</td><td>${x.planned ? Math.round(x.actual / x.planned * 100) : "—"}%</td></tr>`
    ).join("")}</tbody></table></div>
    <p class="panel-sub" style="margin-top:12px">Important: the uploaded Gantt provides batch quantities and dates, but does not allocate daily output quantities. Imported activities therefore start without a daily target; set a target on each activity before using target-versus-actual achievement for that activity.</p>`;
}

function render() {
    if (!state.profile) return;

    const views = {
        dashboard,
        tasker,
        schedule,
        batches,
        products,
        reports
    };

    $("#viewRoot").innerHTML = views[state.view]();
}

$("#viewRoot").addEventListener("click", e => {
    const go = e.target.closest("[data-goto]");
    if (go) {
        setPage(go.dataset.goto);
        return;
    }

    const rec = e.target.closest("[data-record]");
    if (rec) {
        recordOutput(rec.dataset.record);
        return;
    }

    if (e.target.id === "newBatch") newBatch();
    if (e.target.id === "newProduct") newProduct();
    const editProduct = e.target.closest("[data-edit-product]");
    if (editProduct) editProductPeriods(editProduct.dataset.editProduct);
    if (e.target.id === "newActivity") newActivity();

    if (e.target.id === "printTasker") window.print();
    if (e.target.id === "dashApply") applyDashPeriod();
    if (e.target.id === "exportCsv") exportReport();
});

$("#viewRoot").addEventListener("change", e => {
    if (["taskDate", "taskStage", "taskStatus"].includes(e.target.id)) render();
});


// Saturday is the only non-working day. Holding is elapsed calendar time;
// packaging duration is counted in working days, starting on the packaging date.
function addCalendarDays(iso, days) {
    const d = new Date(iso + "T00:00:00");
    d.setDate(d.getDate() + Number(days || 0));
    return d.toLocaleDateString("en-CA");
}
function isWorkingDay(iso) {
    return new Date(iso + "T00:00:00").getDay() !== 6;
}
function addWorkingDays(iso, days) {
    let d = iso, count = 0;
    while (count < Number(days || 0)) {
        if (isWorkingDay(d)) count++;
        if (count < Number(days || 0)) d = addCalendarDays(d, 1);
    }
    return d;
}
function splitTarget(total, days) {
    const n = Math.max(1, Number(days || 0));
    const value = Number(total || 0);
    const base = Math.floor((value / n) * 10000) / 10000;
    return Array.from({length:n}, (_,i) => i === n - 1 ? Math.round((value - base * (n - 1)) * 10000) / 10000 : base);
}
function buildBatchActivities(batch, product) {
    const activities = [];
    const holdingDays = Math.max(0, Number(product.holdingDays || 0));
    const packagingDays = Math.max(0, Number(product.packagingDays || 0));
    const packagingStart = addCalendarDays(batch.startDate, holdingDays);

    activities.push({
        stage: "manufacturing",
        activityDate: batch.startDate,
        targetQty: Number(batch.batchSize || 0)
    });

    // Show the intervening holding dates (not the manufacturing or packaging date).
    for (let i = 0; i < holdingDays; i++) {
        const date = addCalendarDays(batch.startDate, i);
        activities.push({stage:"holding", activityDate:date, targetQty:Number(batch.batchSize || 0)});
    }

    if (packagingDays === 0) {
        activities.push({
            stage:"packaging",
            activityDate:packagingStart,
            targetQty:Number(batch.plannedQty || 0)
        });
    } else {
        const dates = [];
        let date = packagingStart;
        while (dates.length < packagingDays) {
            if (isWorkingDay(date)) dates.push(date);
            date = addCalendarDays(date, 1);
        }
        const targets = splitTarget(batch.plannedQty, dates.length);
        dates.forEach((d, i) => activities.push({
            stage:"packaging", activityDate:d, targetQty:targets[i]
        }));
    }
    return activities;
}

async function newProduct() {
    showModal("Add product", `<form id="productForm"><div class="form-grid">${field("Product / SKU name", "name", "text", "", true)}${field("Unit of measure", "unit", "text", "pieces", true)}${field("Holding period (calendar days)", "holdingDays", "number", "0", true, 'min="0" step="1"')}${field("Packaging period (working days; Saturdays excluded)", "packagingDays", "number", "0", true, 'min="0" step="1"')}<p class="panel-sub full-span">Set both periods for each product. A zero-day period means the next stage proceeds immediately.</p></div>${formButtons()}</form>`);

    $("#productForm").onsubmit = async e => {
        e.preventDefault();

        const f = new FormData(e.target);
        await addDoc(collection(db, "products"), {
            name: f.get("name").trim(),
            unit: f.get("unit"),
            holdingDays: Number(f.get("holdingDays") || 0),
            packagingDays: Number(f.get("packagingDays") || 0),
            workflow: ["manufacturing", "holding", "packaging"],
            active: true,
            createdAt: serverTimestamp(),
            createdBy: state.user.uid
        });

        closeModal();
        await loadAll();
        toast("Product saved");
    };
}


async function editProductPeriods(productId) {
    const p = state.products.find(x => x.id === productId);
    if (!p) return;
    showModal("Update product periods", `<form id="editProductForm"><div class="form-grid">${field("Product / SKU name", "name", "text", p.name, true)}${field("Unit of measure", "unit", "text", p.unit || "pieces", true)}${field("Holding period (calendar days)", "holdingDays", "number", String(p.holdingDays || 0), true, 'min="0" step="1"')}${field("Packaging period (working days; Saturdays excluded)", "packagingDays", "number", String(p.packagingDays || 0), true, 'min="0" step="1"')}</div>${formButtons()}</form>`);
    $("#editProductForm").onsubmit = async e => {
        e.preventDefault();
        const f = new FormData(e.target);
        await updateDoc(doc(db, "products", productId), {
            name: f.get("name").trim(),
            unit: f.get("unit"),
            holdingDays: Number(f.get("holdingDays")),
            packagingDays: Number(f.get("packagingDays")),
            updatedAt: serverTimestamp(),
            updatedBy: state.user.uid
        });
        closeModal();
        await loadAll();
        toast("Product periods updated. Existing batch schedules are unchanged; reschedule affected batches if needed.");
    };
}

async function newBatch() {
    if (!state.products.length) {
        toast("Add a product before creating a batch");
        return;
    }

    showModal("Schedule manufacturing", `<form id="batchForm"><div class="form-grid">${field("Batch reference", "batchRef", "text", "", true)}${selectField("Product / SKU", "productId", state.products.map(p => ({ value: p.id, label: p.name })))}${field("Batch size (manufacturing & holding target)", "batchSize", "number", "", true, 'min="0.01" step="any"')}${field("Planned quantity (packaging target)", "plannedQty", "number", "", true, 'min="0.01" step="any"')}${field("Manufacturing date", "startDate", "date", today(), true)}${field("Priority", "priority", "text", "Normal")}</div><p class="panel-sub">Only enter the manufacturing date. Holding and packaging dates and daily packaging targets are generated from the product settings.</p>${formButtons()}</form>`);

    $("#batchForm").onsubmit = async e => {
        e.preventDefault();

        const f = new FormData(e.target);
        const product = state.products.find(p => p.id === f.get("productId"));
        if (!isWorkingDay(f.get("startDate"))) {
            toast("Saturday is a non-working day. Choose a Sunday–Friday manufacturing date.");
            return;
        }

        const batch = {
            batchRef: f.get("batchRef").trim(),
            productId: product.id,
            skuName: product.name,
            batchSize: Number(f.get("batchSize")),
            plannedQty: Number(f.get("plannedQty")),
            targetQty: Number(f.get("plannedQty")),
            startDate: f.get("startDate"),
            priority: f.get("priority") || "Normal",
            holdingDays: Number(product.holdingDays || 0),
            packagingDays: Number(product.packagingDays || 0),
            status: "planned",
            createdAt: serverTimestamp(),
            createdBy: state.user.uid
        };

        const ref = await addDoc(collection(db, "batches"), batch);

        for (const item of buildBatchActivities(batch, product)) {
            await addDoc(collection(db, "activities"), {
                batchId: ref.id,
                batchRef: batch.batchRef,
                skuName: product.name,
                stage: item.stage,
                activityDate: item.activityDate,
                targetQty: item.targetQty,
                status: "pending",
                source: "Auto-generated schedule",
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
    if (!state.batches.length) {
        toast("Create a batch first");
        return;
    }

    showModal("Schedule activity", `<form id="activityForm"><div class="form-grid">${selectField("Batch", "batchId", state.batches.map(b => ({ value: b.id, label: `${b.batchRef} — ${b.skuName}` })))}${selectField("Stage", "stage", ["manufacturing", "holding", "packaging"].map(s => ({ value: s, label: stageLabel[s] })))}${field("Scheduled date", "activityDate", "date", today(), true)}${field("Daily target quantity (optional)", "targetQty", "number", "", "", 'min="0" step="any"')}<label class="field full-span">Supervisor / assignee<input name="assignedTo" placeholder="Name or user email"></label></div>${formButtons()}</form>`);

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
            targetQty: f.get("targetQty") ? Number(f.get("targetQty")) : null,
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
    const a = state.activities.find(x => x.id === activityId);

    showModal("Record production output", `<form id="entryForm"><div class="panel-sub">${esc(a.batchRef || "")} · ${esc(a.skuName || "")} · ${stageLabel[a.stage]}</div><div class="form-grid">${field("Good quantity completed", "goodQty", "number", "", true, 'min="0" step="any"')}${field("Rejected / damaged quantity", "rejectedQty", "number", "0", false, 'min="0" step="any"')}${field("Production date", "entryDate", "date", today(), true)}${field("Shift / team", "team", "text", "")}${field("Start time", "startTime", "time", "")}${field("End time", "endTime", "time", "")}<label class="field full-span">Remarks<textarea name="remarks"></textarea></label></div>${formButtons()}</form>`);

    $("#entryForm").onsubmit = async e => {
        e.preventDefault();

        const f = new FormData(e.target);
        const good = Number(f.get("goodQty"));
        const reject = Number(f.get("rejectedQty") || 0);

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

        closeModal();
        await loadAll();
        toast("Production entry saved");
    };
}

function applyDashPeriod() {
    const from = $("#dashFrom").value;
    const to = $("#dashTo").value;

    if (!from || !to || from > to) {
        toast("Choose a valid reporting date range");
        return;
    }

    state.period = { from, to };
    render();
}

function exportReport() {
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
