import { auth, db } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, writeBatch, serverTimestamp, addDoc
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const $ = s => document.querySelector(s);
let currentUser = null;
let currentProfile = null;
let prepared = null;

function canImport() {
  if (!currentProfile || currentProfile.active === false) return false;
  if (currentProfile.superAdmin === true) return true;
  if (currentProfile.permissions && typeof currentProfile.permissions === "object") return currentProfile.permissions.import_plans === true;
  return ["manager", "admin"].includes(currentProfile.role);
}

onAuthStateChanged(auth, async user => {
  currentUser = user;
  prepared = null;
  $("#commitBtn").disabled = true;
  if (!user) {
    $("#authState").textContent = "Sign in to the main application first, then open this page.";
    $("#importBtn").disabled = true;
    return;
  }
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    currentProfile = snap.exists() ? snap.data() : null;
    $("#authState").textContent = canImport()
      ? `Signed in as ${user.email}. Import permission available.`
      : `Signed in as ${user.email}, but this account has no Import Production Plans permission.`;
    $("#importBtn").disabled = !canImport();
  } catch (e) {
    $("#authState").textContent = `Unable to verify your permissions: ${e.message}`;
    $("#importBtn").disabled = true;
  }
});

function parseCSV(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(x => x.trim());
  if (!lines.length) return [];
  const parseLine = line => {
    const out = []; let value = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"' && line[i + 1] === '"' && quoted) { value += '"'; i++; }
      else if (c === '"') quoted = !quoted;
      else if (c === "," && !quoted) { out.push(value); value = ""; }
      else value += c;
    }
    out.push(value); return out;
  };
  const headers = parseLine(lines.shift()).map(x => x.trim());
  return lines.map(line => Object.fromEntries(headers.map((h, i) => [h, (parseLine(line)[i] || "").trim()])));
}

function isoDate(label, year) {
  const [day, month] = String(label).split("-");
  const months = { Jan:0, Feb:1, Mar:2, Apr:3, May:4, Jun:5, Jul:6, Aug:7, Sep:8, Oct:9, Nov:10, Dec:11 };
  if (!(month in months) || !/^\d{1,2}$/.test(day)) throw new Error(`Invalid Gantt date: ${label}`);
  const y = months[month] <= 1 ? year + 1 : year;
  return `${y}-${String(months[month] + 1).padStart(2,"0")}-${String(Number(day)).padStart(2,"0")}`;
}

const norm = s => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
const safeId = s => encodeURIComponent(s).replace(/%/g, "_").slice(0, 900);
const keyOf = r => `${r.batchRef}|${r.stage}|${r.sourceCode || ""}|${r.dateLabel}`;

async function prepareImport() {
  if (!canImport()) throw new Error("Import permission denied.");
  const file = $("#csv").files[0];
  if (!file) throw new Error("Choose a Gantt CSV file first.");
  const year = Number($("#year").value);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) throw new Error("Enter a valid December starting year.");
  const rows = parseCSV(await file.text()).filter(r => r.batchRef && r.stage);
  if (!rows.length) throw new Error("No activity rows found. Check the CSV headers and content.");
  const required = ["batchRef", "sku", "stage", "dateLabel", "batchQty"];
  const missing = required.filter(k => !(k in rows[0]));
  if (missing.length) throw new Error(`CSV is missing required columns: ${missing.join(", ")}`);

  const allowedStages = new Set(["manufacturing", "holding", "packaging"]);
  rows.forEach((r, i) => {
    if (!allowedStages.has(r.stage)) throw new Error(`Row ${i + 2}: unsupported stage '${r.stage}'.`);
    r.activityDate = isoDate(r.dateLabel, year);
    r.batchQty = Math.round(Number(r.batchQty));
    if (!Number.isFinite(r.batchQty) || r.batchQty < 0) throw new Error(`Row ${i + 2}: invalid batch quantity.`);
  });
  // Allocate each batch's packaging quantity across its scheduled packaging days.
  // Remainders are assigned one-by-one to the earliest days (e.g. 55 / 2 = 28, 27).
  const packagingTargets = new Map();
  const packagingGroups = new Map();
  for (const r of rows.filter(x => x.stage === "packaging")) {
    if (!packagingGroups.has(r.batchRef)) packagingGroups.set(r.batchRef, []);
    packagingGroups.get(r.batchRef).push(r);
  }
  for (const [batchRef, dayRows] of packagingGroups) {
    const uniqueDays = [...new Map(dayRows.map(r => [r.activityDate, r])).values()]
      .sort((a, b) => a.activityDate.localeCompare(b.activityDate));
    const total = Math.round(Number(dayRows[0].batchQty));
    const base = Math.floor(total / uniqueDays.length);
    const remainder = total % uniqueDays.length;
    uniqueDays.forEach((day, index) => {
      const qty = base + (index < remainder ? 1 : 0);
      dayRows.filter(r => r.activityDate === day.activityDate).forEach(r => packagingTargets.set(keyOf(r), qty));
    });
  }

  const rowKeys = rows.map(keyOf);
  if (new Set(rowKeys).size !== rowKeys.length) throw new Error("The CSV contains duplicate batch/stage/sourceCode rows. Resolve duplicates in the source file first.");

  const [productsSnap, batchesSnap, activitiesSnap] = await Promise.all([
    getDocs(collection(db, "products")), getDocs(collection(db, "batches")), getDocs(collection(db, "activities"))
  ]);
  const batchRefList = batchesSnap.docs.map(d => String(d.data().batchRef || ""));
  const duplicateBatchRefs = [...new Set(batchRefList.filter((ref, i) => ref && batchRefList.indexOf(ref) !== i))];
  if (duplicateBatchRefs.length) throw new Error(`Existing duplicate batch references need manual cleanup before import: ${duplicateBatchRefs.join(", ")}`);
  const products = new Map(productsSnap.docs.map(d => [norm(d.data().name), { id:d.id, data:d.data() }]));
  const batches = new Map(batchesSnap.docs.map(d => [String(d.data().batchRef), { id:d.id, data:d.data() }]));
  const activityDocs = activitiesSnap.docs.map(d => ({ id:d.id, data:d.data() }));
  const importKeys = activityDocs.map(x => x.data.importKey).filter(Boolean);
  const duplicateImportKeys = [...new Set(importKeys.filter((key, i) => importKeys.indexOf(key) !== i))];
  if (duplicateImportKeys.length) throw new Error("Existing duplicate imported activity keys were found. Resolve them before importing again.");
  const usedActivityIds = new Set();
  const groupedProducts = new Map();
  const groupedBatches = new Map();
  const operations = [];
  let newProducts=0, newBatches=0, updatedBatches=0, newActivities=0, updatedActivities=0, unchanged=0, protectedFields=0;

  for (const r of rows) {
    const name = r.sku.trim();
    if (!groupedProducts.has(norm(name))) groupedProducts.set(norm(name), { name, stages:new Set() });
    groupedProducts.get(norm(name)).stages.add(r.stage);
    if (!groupedBatches.has(r.batchRef)) groupedBatches.set(r.batchRef, r);
    else {
      const first = groupedBatches.get(r.batchRef);
      if (norm(first.sku) !== norm(r.sku) || Number(first.batchQty) !== Number(r.batchQty))
        throw new Error(`Batch ${r.batchRef} has inconsistent product or batch quantity values in the CSV.`);
    }
  }

  for (const [key, item] of groupedProducts) {
    if (!products.has(key)) {
      const id = `imp_product_${safeId(key)}`;
      products.set(key, { id, data:{ name:item.name } });
      operations.push({ collection:"products", id, data:{ name:item.name, unit:"pieces", workflow:["manufacturing","holding","packaging"].filter(x=>item.stages.has(x)), active:true, source:"Imported Gantt", createdAt:serverTimestamp(), createdBy:currentUser.uid }, mode:"create" });
      newProducts++;
    }
  }

  for (const [batchRef, r] of groupedBatches) {
    const product = products.get(norm(r.sku));
    const old = batches.get(batchRef);
    const id = old?.id || `imp_batch_${safeId(batchRef)}`;
    const data = { batchRef, productId:product.id, skuName:r.sku.trim(), startDate:r.activityDate, source:"Imported Gantt", importKey:batchRef, updatedAt:serverTimestamp() };
    if (!old) {
      Object.assign(data,{ targetQty:r.batchQty, priority:"Normal", packHours:Number(r.packHoursTotal||0), status:"planned", createdAt:serverTimestamp(), createdBy:currentUser.uid });
      newBatches++;
    } else {
      const overrides = old.data.manualOverrideFields || [];
      if (overrides.includes("startDate")) { delete data.startDate; protectedFields++; }
      if (overrides.includes("targetQty")) { delete data.targetQty; protectedFields++; }
      else data.targetQty = r.batchQty;
      if (overrides.includes("packHours")) { delete data.packHours; protectedFields++; }
      else data.packHours = Number(r.packHoursTotal || 0);
      const changed = (!overrides.includes("startDate") && old.data.startDate !== r.activityDate)
        || (!overrides.includes("targetQty") && Number(old.data.targetQty || 0) !== r.batchQty)
        || (!overrides.includes("packHours") && Number(old.data.packHours || 0) !== Number(r.packHoursTotal || 0));
      if (changed) updatedBatches++; else unchanged++;
    }
    operations.push({ collection:"batches", id, data, mode:old?"merge":"create" });
    batches.set(batchRef,{id,data:{...(old?.data||{}),...data}});
  }

  for (const r of rows) {
    const batch = batches.get(r.batchRef);
    const sourceKey = keyOf(r);
    let old = activityDocs.find(x => !usedActivityIds.has(x.id) && x.data.importKey === sourceKey);
    if (!old && r.sourceCode) old = activityDocs.find(x => !usedActivityIds.has(x.id) && x.data.batchRef === r.batchRef && x.data.stage === r.stage && x.data.sourceCode === r.sourceCode && x.data.activityDate === r.activityDate);
    if (!old && r.sourceCode) {
      const sourceMatches = activityDocs.filter(x => !usedActivityIds.has(x.id) && x.data.batchRef === r.batchRef && x.data.stage === r.stage && x.data.sourceCode === r.sourceCode);
      if (sourceMatches.length > 1) throw new Error(`Ambiguous sourceCode '${r.sourceCode}' for ${r.batchRef}/${r.stage}; add unique sourceCode values to the CSV.`);
      if (sourceMatches.length === 1) old = sourceMatches[0];
    }
    if (!old) old = activityDocs.find(x => !usedActivityIds.has(x.id) && x.data.batchRef === r.batchRef && x.data.stage === r.stage && x.data.activityDate === r.activityDate);
    const id = old?.id || `imp_activity_${safeId(sourceKey)}`;
    if (old) usedActivityIds.add(old.id);
    const overrides = old?.data.manualOverrideFields || [];
    const data = { batchId:batch.id, batchRef:r.batchRef, skuName:r.sku.trim(), stage:r.stage, importKey:sourceKey, source:"Imported Gantt", updatedAt:serverTimestamp() };
    if (r.sourceCode) data.sourceCode = r.sourceCode;
    if (!old) {
      Object.assign(data,{ activityDate:r.activityDate, targetQty:r.stage === "packaging" ? (packagingTargets.get(sourceKey) ?? null) : null, status:"pending", createdAt:serverTimestamp(), createdBy:currentUser.uid });
      newActivities++;
    } else {
      if (!overrides.includes("activityDate")) data.activityDate = r.activityDate; else protectedFields++;
      if (old.data.targetQty != null || overrides.includes("targetQty")) protectedFields++;
      // Preserve target quantity, status, assignee and all actual production records.
      const resultingDate = overrides.includes("activityDate") ? old.data.activityDate : r.activityDate;
      if (old.data.activityDate === resultingDate && old.data.skuName === data.skuName) unchanged++;
      else updatedActivities++;
    }
    operations.push({ collection:"activities", id, data, mode:old?"merge":"create" });
  }

  prepared = { operations, rows, year, counts:{newProducts,newBatches,updatedBatches,newActivities,updatedActivities,unchanged,protectedFields} };
  const c = prepared.counts;
  $("#preview").innerHTML = `<h3>Import preview</h3><div class="table-wrap"><table><tbody><tr><th>New products</th><td>${c.newProducts}</td></tr><tr><th>New batches</th><td>${c.newBatches}</td></tr><tr><th>Existing batches to update</th><td>${c.updatedBatches}</td></tr><tr><th>New activities</th><td>${c.newActivities}</td></tr><tr><th>Existing activities with schedule changes</th><td>${c.updatedActivities}</td></tr><tr><th>Unchanged / matched records</th><td>${c.unchanged}</td></tr><tr><th>Protected manual values</th><td>${c.protectedFields}</td></tr></tbody></table></div><p class="panel-sub">Batch targets and packing hours update from the source unless manually overridden in the app. Existing activity targets, statuses and assignees are preserved. Actual production entries are never overwritten. Review before confirming.</p>`;
  $("#commitBtn").disabled = false;
  $("#result").textContent = "Preview ready. No records have been written yet.";
}

$("#importBtn").onclick = async () => {
  try { $("#importBtn").disabled=true; $("#result").textContent="Preparing preview…"; await prepareImport(); }
  catch(e) { $("#result").textContent = `Preview failed: ${e.message}`; }
  finally { $("#importBtn").disabled = !canImport(); }
};

$("#commitBtn").onclick = async () => {
  if (!prepared || !canImport()) return;
  try {
    $("#commitBtn").disabled = true;
    const ops = prepared.operations;
    for (let i=0; i<ops.length; i+=400) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i,i+400)) {
        const ref = doc(db,op.collection,op.id);
        batch.set(ref,op.data,{merge:op.mode==="merge"});
      }
      await batch.commit();
    }
    await addDoc(collection(db,"activity_history"), { entityType:"import", entityId:`gantt-${Date.now()}`, action:"gantt_import_committed", before:{}, after:prepared.counts, changedBy:currentUser.uid, changedAt:serverTimestamp() });
    $("#result").textContent = `Import completed successfully.\n${JSON.stringify(prepared.counts,null,2)}\n\nImport is repeat-safe for matching batch and activity keys. Review the updated schedule in the main application.`;
    prepared = null;
    $("#preview").innerHTML = "";
  } catch(e) { $("#result").textContent = `Import failed: ${e.message}`; }
  finally { $("#commitBtn").disabled = !prepared; }
};
