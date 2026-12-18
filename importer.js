import { auth, db } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, doc, getDoc, getDocs, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const $ = s => document.querySelector(s);
let currentUser = null, currentRole = null, isImporting = false;

onAuthStateChanged(auth, async user => {
  currentUser = user;
  if (!user) {
    $("#authState").textContent = "Sign in to MIS first, then open this page.";
    $("#importBtn").disabled = true;
    return;
  }
  try {
    const profile = await getDoc(doc(db, "users", user.uid));
    currentRole = profile.exists() ? profile.data().role : null;
    const allowed = ["admin", "manager"].includes(currentRole);
    $("#authState").textContent = allowed
      ? `Signed in as ${user.email} (${currentRole}). Import permission available.`
      : `Signed in as ${user.email}, but an Admin role is required.`;
    $("#importBtn").disabled = !allowed;
  } catch (error) {
    $("#authState").textContent = `Could not verify your MIS role: ${error.message}`;
    $("#importBtn").disabled = true;
  }
});

// CSV parser supports quoted commas, escaped quotes, CRLF and quoted newlines.
function parseCSV(source) {
  const text = String(source ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some(v => String(v).trim() !== "")) rows.push(row);
      row = []; cell = "";
    } else cell += ch;
  }
  if (quoted) throw new Error("The CSV contains an unclosed quotation mark.");
  row.push(cell);
  if (row.some(v => String(v).trim() !== "")) rows.push(row);
  if (rows.length < 2) throw new Error("The selected CSV contains no batch rows.");

  const headers = rows.shift().map(v => String(v).trim().replace(/^\uFEFF/, ""));
  const keys = headers.map(v => v.toLowerCase().replace(/[\s_-]+/g, ""));
  const required = ["batchref", "sku", "batchsize", "plannedqty", "datelabel", "holdingdays", "packagingdays"];
  const missing = required.filter(k => !keys.includes(k));
  if (missing.length) {
    throw new Error("CSV is missing required columns: " + missing.join(", ") +
      ". Required: batchRef, sku, batchSize, plannedQty, dateLabel, holdingDays, packagingDays.");
  }
  if (new Set(keys).size !== keys.length) throw new Error("The CSV contains duplicate column headings.");

  return rows.map((values, index) => {
    const record = {};
    keys.forEach((key, i) => record[key] = String(values[i] ?? "").trim());
    return {
      batchRef: record.batchref,
      sku: record.sku,
      batchSize: record.batchsize,
      plannedQty: record.plannedqty,
      dateLabel: record.datelabel,
      holdingDays: record.holdingdays,
      packagingDays: record.packagingdays,
      _row: index + 2
    };
  });
}

// Accept 15-Dec, 3-Jan-27, 18-Dec-2026 and YYYY-MM-DD.
// For labels without a year, January/February roll into the year after baseYear.
function parseManufacturingDate(label, baseYear) {
  const value = String(label || "").trim();
  const months = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
  let year, month, day;
  let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) {
    year = Number(match[1]); month = Number(match[2]) - 1; day = Number(match[3]);
  } else {
    match = value.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,})[-\s/]?(\d{2,4})?$/);
    if (!match) throw new Error(`Invalid date "${value}". Use 15-Dec, 3-Jan-27 or YYYY-MM-DD.`);
    day = Number(match[1]);
    const mon = match[2].slice(0, 3).toLowerCase();
    if (!(mon in months)) throw new Error(`Invalid month in date "${value}".`);
    month = months[mon];
    if (match[3]) {
      year = Number(match[3]);
      if (year < 100) year += year >= 70 ? 1900 : 2000;
    } else {
      year = Number(baseYear);
      if (month <= 1) year++;
    }
  }
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day)
    throw new Error(`Invalid calendar date "${value}".`);
  return `${year}-${String(month + 1).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
}
function dateFromISO(iso) {
  const [y,m,d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y,m-1,d));
}
function isoFromDate(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,"0")}-${String(date.getUTCDate()).padStart(2,"0")}`;
}
function addCalendarDays(iso, count) {
  const d = dateFromISO(iso); d.setUTCDate(d.getUTCDate() + Number(count)); return isoFromDate(d);
}
function isWorkingDay(iso) { return dateFromISO(iso).getUTCDay() !== 6; }
function nextWorkingDay(iso) {
  let d = iso; while (!isWorkingDay(d)) d = addCalendarDays(d, 1); return d;
}
function splitTarget(total, days) {
  const count = Math.max(1, Number(days)), precision = 10000, quantity = Number(total);
  const base = Math.floor((quantity / count) * precision) / precision;
  return Array.from({length:count}, (_,i) => i === count-1
    ? Math.round((quantity - base*(count-1))*precision)/precision : base);
}

// Holding is calendar time. Packaging duration counts working days (Sunday-Friday).
// A zero packaging period creates one immediate packaging activity.
function generateActivities(batch) {
  const out = [{stage:"manufacturing", activityDate:batch.startDate, targetQty:batch.batchSize}];
  const h = batch.holdingDays, p = batch.packagingDays;
  const packagingStart = addCalendarDays(batch.startDate, h);
  for (let i=0; i<h; i++) {
    out.push({stage:"holding", activityDate:addCalendarDays(batch.startDate,i), targetQty:batch.batchSize});
  }
  if (p === 0) {
    out.push({stage:"packaging", activityDate:nextWorkingDay(packagingStart), targetQty:batch.plannedQty});
  } else {
    const dates = []; let d = packagingStart;
    while (dates.length < p) { if (isWorkingDay(d)) dates.push(d); d = addCalendarDays(d,1); }
    const targets = splitTarget(batch.plannedQty,p);
    dates.forEach((date,i) => out.push({stage:"packaging",activityDate:date,targetQty:targets[i]}));
  }
  return out;
}

// FileReader fallback addresses browsers where File.text() fails on the selected file.
async function readSelectedFile(file) {
  if (!file) throw new Error("Choose the manufacturing schedule CSV first.");
  if (typeof file.text === "function") {
    try { return await file.text(); }
    catch (error) { console.warn("File.text() failed; using FileReader.", error); }
  }
  return await new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(
      "The browser could not read this file. Save it locally as CSV UTF-8, close the spreadsheet, refresh this page and select it again."
    ));
    reader.onabort = () => reject(new Error("File reading was cancelled. Select the CSV again."));
    reader.readAsText(file,"UTF-8");
  });
}
function normalizeSku(value) { return String(value||"").trim().replace(/\s+/g," ").toLocaleLowerCase(); }

function validateRows(rows, baseYear) {
  if (!rows.length) throw new Error("No manufacturing rows found.");
  const refs = new Set();
  return rows.map(row => {
    const ref = row.batchRef.trim();
    if (!ref) throw new Error(`Row ${row._row}: batchRef is required.`);
    if (refs.has(ref)) throw new Error(`Duplicate batch reference "${ref}" in the CSV.`);
    refs.add(ref);
    if (!row.sku.trim()) throw new Error(`${ref}: SKU is required.`);
    for (const key of ["batchSize","plannedQty","holdingDays","packagingDays"]) {
      if (row[key] === "" || !Number.isFinite(Number(row[key])) || Number(row[key]) < 0)
        throw new Error(`${ref}: enter a valid non-negative ${key}.`);
    }
    if (Number(row.batchSize) <= 0) throw new Error(`${ref}: batchSize must be greater than zero.`);
    if (Number(row.plannedQty) <= 0) throw new Error(`${ref}: plannedQty must be greater than zero.`);
    if (!Number.isInteger(Number(row.holdingDays)) || !Number.isInteger(Number(row.packagingDays)))
      throw new Error(`${ref}: holdingDays and packagingDays must be whole numbers.`);
    const startDate = parseManufacturingDate(row.dateLabel,baseYear);
    if (!isWorkingDay(startDate))
      throw new Error(`${ref}: manufacturing date ${startDate} is Saturday. Saturday is the only non-working day.`);
    return {...row,batchRef:ref,sku:row.sku.trim(),batchSize:Number(row.batchSize),
      plannedQty:Number(row.plannedQty),holdingDays:Number(row.holdingDays),
      packagingDays:Number(row.packagingDays),startDate};
  });
}

$("#importBtn").addEventListener("click", async () => {
  if (isImporting) return;
  isImporting = true;
  $("#importBtn").disabled = true;
  try {
    if (!currentUser || !["admin","manager"].includes(currentRole))
      throw new Error("An active Admin or Manager account is required to import.");

    $("#result").textContent = "Reading manufacturing schedule…";
    const source = await readSelectedFile($("#csv").files?.[0]);
    const parsedRows = parseCSV(source);
    const baseYear = Number($("#year").value);
    if (!Number.isInteger(baseYear) || baseYear < 2020 || baseYear > 2100)
      throw new Error("Enter a valid schedule base year between 2020 and 2100.");

    $("#result").textContent = "Validating batch details and production dates…";
    const rows = validateRows(parsedRows,baseYear);

    const existingBatches = await getDocs(collection(db,"batches"));
    const existingRefs = new Set(existingBatches.docs.map(s => s.data().batchRef));
    const duplicates = rows.map(r => r.batchRef).filter(ref => existingRefs.has(ref));
    if (duplicates.length)
      throw new Error("These batch references already exist in MIS: "+duplicates.join(", ")+". Remove old batches or use new references.");

    $("#result").textContent = "Checking product register and preparing generated activities…";
    const productSnapshot = await getDocs(collection(db,"products"));
    const productBySku = new Map();
    productSnapshot.docs.forEach(s => {
      const key = normalizeSku(s.data().name);
      if (key && !productBySku.has(key)) productBySku.set(key,{id:s.id,data:s.data()});
    });

    // CSV periods apply to each batch. If one SKU has mixed periods, those
    // row-specific values are used; existing product defaults are not overwritten.
    const rowsBySku = new Map();
    rows.forEach(r => {
      const key = normalizeSku(r.sku);
      if (!rowsBySku.has(key)) rowsBySku.set(key,[]);
      rowsBySku.get(key).push(r);
    });

    const productOps = [], productIds = new Map();
    for (const [skuKey, skuRows] of rowsBySku) {
      const first = skuRows[0], existing = productBySku.get(skuKey);
      const counts = new Map();
      skuRows.forEach(r => {
        const key = `${r.holdingDays}|${r.packagingDays}`;
        counts.set(key,(counts.get(key)||0)+1);
      });
      const [defaultH,defaultP] = [...counts.entries()].sort((a,b)=>b[1]-a[1])[0][0].split("|").map(Number);
      const periodsConsistent = counts.size === 1;

      if (existing) {
        productIds.set(skuKey,existing.id);
        const old = existing.data;
        const update = {workflow:["manufacturing","holding","packaging"],updatedAt:serverTimestamp(),updatedBy:currentUser.uid};
        if (periodsConsistent) { update.holdingDays=defaultH; update.packagingDays=defaultP; }
        const needsUpdate = !Array.isArray(old.workflow) ||
          !["manufacturing","holding","packaging"].every(stage => old.workflow.includes(stage)) ||
          (periodsConsistent && (Number(old.holdingDays||0)!==defaultH || Number(old.packagingDays||0)!==defaultP));
        if (needsUpdate) productOps.push({ref:doc(db,"products",existing.id),data:update,merge:true});
      } else {
        const ref = doc(collection(db,"products"));
        productIds.set(skuKey,ref.id);
        productOps.push({ref,data:{
          name:first.sku,unit:"pieces",workflow:["manufacturing","holding","packaging"],
          holdingDays:defaultH,packagingDays:defaultP,active:true,
          createdAt:serverTimestamp(),createdBy:currentUser.uid
        }});
      }
    }

    const batchOps = [];
    let activityCount = 0;
    for (const row of rows) {
      const batchRef = doc(collection(db,"batches"));
      const batch = {
        batchRef:row.batchRef,productId:productIds.get(normalizeSku(row.sku)),skuName:row.sku,
        batchSize:row.batchSize,plannedQty:row.plannedQty,targetQty:row.plannedQty,
        startDate:row.startDate,priority:"Normal",holdingDays:row.holdingDays,
        packagingDays:row.packagingDays,status:"planned",source:"Imported Gantt",
        createdAt:serverTimestamp(),createdBy:currentUser.uid
      };
      batchOps.push({ref:batchRef,data:batch});
      generateActivities(batch).forEach(a => {
        activityCount++;
        batchOps.push({ref:doc(collection(db,"activities")),data:{
          batchId:batchRef.id,batchRef:row.batchRef,skuName:row.sku,stage:a.stage,
          activityDate:a.activityDate,targetQty:a.targetQty,status:"pending",
          source:"Imported Gantt - auto-generated",createdAt:serverTimestamp(),createdBy:currentUser.uid
        }});
      });
    }

    const operations = [...productOps,...batchOps];
    $("#result").textContent = `Importing ${rows.length} batches, ${rowsBySku.size} products and ${activityCount} activities…`;
    for (let offset=0; offset<operations.length; offset+=450) {
      const fb = writeBatch(db);
      operations.slice(offset,offset+450).forEach(op => {
        if (op.merge) fb.set(op.ref,op.data,{merge:true});
        else fb.set(op.ref,op.data);
      });
      await fb.commit();
    }

    const dates = rows.map(r=>r.startDate).sort();
    $("#result").textContent =
      `IMPORT COMPLETE\n\nProducts created/checked: ${rowsBySku.size}\n`+
      `Manufacturing batches imported: ${rows.length}\nGenerated stage activities: ${activityCount}\n`+
      `Manufacturing date range: ${dates[0]} to ${dates[dates.length-1]}\n\n`+
      `Manufacturing target = batchSize\nHolding target = batchSize\nPackaging target = plannedQty\n`+
      `Packaging quantities are evenly distributed over the specified packaging days.\n`+
      `Holding days use calendar days. Packaging days exclude Saturdays.\n`+
      `Each imported batch uses the holdingDays and packagingDays on its own CSV row.`;
  } catch (error) {
    console.error("Gantt import failed:",error);
    $("#result").textContent = `IMPORT FAILED\n\n${error?.message||String(error)}`;
  } finally {
    isImporting=false;
    $("#importBtn").disabled=!currentUser||!["admin","manager"].includes(currentRole);
  }
});
