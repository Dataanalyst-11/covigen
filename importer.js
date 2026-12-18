import {auth,db} from "./firebase.js";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {collection,doc,getDoc,getDocs,writeBatch,serverTimestamp} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const $=s=>document.querySelector(s);
let currentUser=null,role=null;
onAuthStateChanged(auth,async user=>{
 currentUser=user;
 if(!user){$("#authState").textContent="Sign in to MIS first, then open this page.";return;}
 const p=await getDoc(doc(db,"users",user.uid));role=p.exists()?p.data().role:null;
 $("#authState").textContent=role==="manager"||role==="admin"?`Signed in as ${user.email} (${role}). Import permission available.`:`Signed in, but Admin role is required.`;
 $("#importBtn").disabled=!(role==="manager"||role==="admin");
});
function parseCSV(text){
 const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).filter(Boolean);
 const parseLine=line=>{const out=[];let cur="",q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&line[i+1]==='"'&&q){cur+='"';i++;}else if(c==='"')q=!q;else if(c===","&&!q){out.push(cur);cur="";}else cur+=c;}out.push(cur);return out;};
 const head=parseLine(lines.shift()).map(x=>x.trim());
 return lines.map(line=>{const vals=parseLine(line);return Object.fromEntries(head.map((h,i)=>[h,(vals[i]??"").trim()]));});
}
function isoDate(label,year){
 const [d,m]=label.split("-");
 const months={Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11};
 if(!(m in months))throw new Error("Invalid date label: "+label);
 let y=year;if(months[m]<=1)y=year+1;
 return `${y}-${String(months[m]+1).padStart(2,"0")}-${String(Number(d)).padStart(2,"0")}`;
}
function addDays(iso,n){const d=new Date(iso+"T00:00:00");d.setDate(d.getDate()+n);return d.toLocaleDateString("en-CA");}
function working(iso){return new Date(iso+"T00:00:00").getDay()!==6;}
function generatedStages(batch,product){
 const out=[{stage:"manufacturing",activityDate:batch.startDate,targetQty:batch.batchSize}];
 const h=Math.max(0,Number(product.holdingDays||0)),p=Math.max(0,Number(product.packagingDays||0));
 const packStart=addDays(batch.startDate,h);
 for(let i=0;i<h;i++)out.push({stage:"holding",activityDate:addDays(batch.startDate,i),targetQty:batch.batchSize});
 if(p===0){let immediate=packStart;while(!working(immediate))immediate=addDays(immediate,1);out.push({stage:"packaging",activityDate:immediate,targetQty:batch.plannedQty});}
 else{
  let date=packStart,dates=[];
  while(dates.length<p){if(working(date))dates.push(date);date=addDays(date,1);}
  const base=Math.floor(batch.plannedQty/p),targets=dates.map((_,i)=>i===p-1?batch.plannedQty-base*(p-1):base);
  dates.forEach((d,i)=>out.push({stage:"packaging",activityDate:d,targetQty:targets[i]}));
 }
 return out;
}
$("#importBtn").onclick=async()=>{
 try{
  $("#result").textContent="Reading and validating manufacturing schedule…";
  const file=$("#csv").files[0];if(!file)throw new Error("Choose gantt_schedule_import.csv first.");
  const year=Number($("#year").value);if(!year)throw new Error("Enter the correct schedule start year.");
  const rows=parseCSV(await file.text()).filter(r=>r.batchRef);
  if(!rows.length)throw new Error("No manufacturing rows found.");
  const required=["batchRef","sku","batchSize","plannedQty","dateLabel","holdingDays","packagingDays"];
  const missing=required.filter(k=>!(k in rows[0]));
  if(missing.length)throw new Error("CSV is missing columns: "+missing.join(", "));
  for(const r of rows){
   for(const k of ["batchSize","plannedQty","holdingDays","packagingDays"])
    if(r[k]===""||!Number.isFinite(Number(r[k]))||Number(r[k])<0)throw new Error(`${r.batchRef}: enter a valid ${k}.`);
   if(Number(r.batchSize)<=0||Number(r.plannedQty)<=0)throw new Error(`${r.batchRef}: batchSize and plannedQty must be greater than zero.`);
   if(!r.sku||!r.dateLabel)throw new Error(`${r.batchRef}: SKU and manufacturing date are required.`);
   const d=isoDate(r.dateLabel,year);
   if(!working(d))throw new Error(`${r.batchRef}: manufacturing date ${d} is Saturday, a non-working day.`);
  }
  const refs=rows.map(r=>r.batchRef);
  if(new Set(refs).size!==refs.length)throw new Error("Duplicate batch references exist in the CSV.");
  const existingSnap=await getDocs(collection(db,"batches"));
  const existing=new Set(existingSnap.docs.map(d=>d.data().batchRef));
  const dup=refs.filter(r=>existing.has(r));
  if(dup.length)throw new Error("Import stopped: these batch references already exist: "+dup.join(", ")+". Resolve them before retrying.");
  const productSnap=await getDocs(collection(db,"products"));
  const productMap=new Map(productSnap.docs.map(d=>[d.data().name,d.id]));
  const productSettings=new Map();
  rows.forEach(r=>{
   const settings={holdingDays:Number(r.holdingDays),packagingDays:Number(r.packagingDays)};
   if(productSettings.has(r.sku)){
    const old=productSettings.get(r.sku);
    if(old.holdingDays!==settings.holdingDays||old.packagingDays!==settings.packagingDays)
     throw new Error(`Product ${r.sku} has inconsistent holding/packaging periods in the CSV.`);
   }else productSettings.set(r.sku,settings);
  });
  const operations=[],productsByName=new Map();
  for(const [name,periods] of productSettings){
   let id=productMap.get(name);
   if(!id){const ref=doc(collection(db,"products"));id=ref.id;operations.push({ref,data:{name,unit:"pieces",workflow:["manufacturing","holding","packaging"],holdingDays:periods.holdingDays,packagingDays:periods.packagingDays,active:true,createdAt:serverTimestamp(),createdBy:currentUser.uid}});}
   else{
    const existingProduct=productSnap.docs.find(d=>d.id===id)?.data()||{};
    if(Number(existingProduct.holdingDays||0)!==periods.holdingDays||Number(existingProduct.packagingDays||0)!==periods.packagingDays||!Array.isArray(existingProduct.workflow)){
     operations.push({ref:doc(db,"products",id),data:{...existingProduct,holdingDays:periods.holdingDays,packagingDays:periods.packagingDays,workflow:["manufacturing","holding","packaging"],updatedAt:serverTimestamp(),updatedBy:currentUser.uid}});
    }
   }
   productsByName.set(name,id);
  }
  const activityCount=rows.reduce((sum,r)=>sum+generatedStages({startDate:isoDate(r.dateLabel,year),batchSize:Number(r.batchSize),plannedQty:Number(r.plannedQty)},{holdingDays:Number(r.holdingDays),packagingDays:Number(r.packagingDays)}).length,0);
  $("#result").textContent=`Importing ${productsByName.size} products, ${rows.length} batches and ${activityCount} generated stage activities…`;
  const batchOps=[];
  for(const r of rows){
   const productId=productsByName.get(r.sku),startDate=isoDate(r.dateLabel,year);
   const batch={batchRef:r.batchRef,productId,skuName:r.sku,batchSize:Number(r.batchSize),plannedQty:Number(r.plannedQty),targetQty:Number(r.plannedQty),startDate,priority:"Normal",holdingDays:Number(r.holdingDays),packagingDays:Number(r.packagingDays),status:"planned",source:"Imported Gantt",createdAt:serverTimestamp(),createdBy:currentUser.uid};
   const batchRef=doc(collection(db,"batches"));batchOps.push({ref:batchRef,data:batch});
   for(const a of generatedStages(batch,{holdingDays:batch.holdingDays,packagingDays:batch.packagingDays})){
    batchOps.push({ref:doc(collection(db,"activities")),data:{batchId:batchRef.id,batchRef:r.batchRef,skuName:r.sku,stage:a.stage,activityDate:a.activityDate,targetQty:a.targetQty,status:"pending",source:"Imported Gantt - auto-generated",createdAt:serverTimestamp(),createdBy:currentUser.uid}});
   }
  }
  const all=[...operations,...batchOps];
  for(let i=0;i<all.length;i+=400){const b=writeBatch(db);for(const op of all.slice(i,i+400))b.set(op.ref,op.data);await b.commit();}
  $("#result").textContent=`Import complete.\nProducts: ${productsByName.size}\nBatches: ${rows.length}\nGenerated activities: ${activityCount}\nManufacturing dates: ${isoDate(rows[0].dateLabel,year)} onward\n\nManufacturing and holding targets use batch size. Packaging targets use planned quantity, distributed across the configured packaging days. Saturdays are excluded from packaging workdays.`;
 }catch(e){$("#result").textContent="Import failed: "+e.message;}
};
