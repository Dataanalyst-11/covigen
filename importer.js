import {auth,db,firebaseConfigured} from "./firebase.js";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {collection,doc,getDoc,getDocs,writeBatch,serverTimestamp} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
const $=s=>document.querySelector(s);let currentUser=null,role=null;
onAuthStateChanged(auth,async user=>{
 currentUser=user;
 if(!user){$("#authState").textContent="Sign in to the main application first, then open this page.";return}
 const p=await getDoc(doc(db,"users",user.uid));role=p.exists()?p.data().role:null;
 $("#authState").textContent=role==="manager"||role==="admin"?`Signed in as ${user.email} (${role}). Import permission available.`:`Signed in, but manager/admin role is required.`;
 $("#importBtn").disabled=!(role==="manager"||role==="admin");
});
function parseCSV(text){
 const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).filter(Boolean),head=lines.shift().split(",");
 return lines.map(line=>{const out=[];let cur="",q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&line[i+1]==='"'&&q){cur+='"';i++}else if(c==='"')q=!q;else if(c===","&&!q){out.push(cur);cur=""}else cur+=c}out.push(cur);return Object.fromEntries(head.map((h,i)=>[h,out[i]??""]))});
}
function isoDate(label,year){const [d,m]=label.split("-");const months={Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11};let y=year;if(months[m]<=1)y=year+1;return `${y}-${String(months[m]+1).padStart(2,"0")}-${String(Number(d)).padStart(2,"0")}`}
$("#importBtn").onclick=async()=>{
 try{
  $("#result").textContent="Reading and validating schedule…";
  const file=$("#csv").files[0];if(!file)throw new Error("Choose gantt_schedule_import.csv first.");
  const year=Number($("#year").value);if(!year)throw new Error("Enter the correct schedule start year.");
  const rows=parseCSV(await file.text()).filter(r=>r.batchRef&&r.stage);
  if(!rows.length)throw new Error("No activity rows found in the CSV.");
  const batchesSnap=await getDocs(collection(db,"batches"));const existing=new Set(batchesSnap.docs.map(d=>d.data().batchRef));
  const refs=[...new Set(rows.map(r=>r.batchRef))];const dup=refs.filter(r=>existing.has(r));
  if(dup.length)throw new Error("Import stopped: these batch references already exist: "+dup.join(", ")+". Remove/resolve them before retrying.");
  const productsSnap=await getDocs(collection(db,"products"));const productMap=new Map(productsSnap.docs.map(d=>[d.data().name,d.id]));
  const batchSnap=new Map(),stageMap=new Map();
  for(const r of rows){if(!batchSnap.has(r.batchRef))batchSnap.set(r.batchRef,r);if(!stageMap.has(r.sku))stageMap.set(r.sku,new Set());stageMap.get(r.sku).add(r.stage)}
  const operations=[];
  for(const [name,stages] of stageMap){if(!productMap.has(name)){const ref=doc(collection(db,"products"));productMap.set(name,ref.id);operations.push({ref,data:{name,unit:"pieces",workflow:["manufacturing","holding","packaging"].filter(s=>stages.has(s)),active:true,createdAt:serverTimestamp(),createdBy:currentUser.uid}})}}
  const batchMap=new Map();
  for(const [ref,r] of batchSnap){const pId=productMap.get(r.sku);const batchRef=doc(collection(db,"batches"));batchMap.set(ref,batchRef.id);operations.push({ref:batchRef,data:{batchRef:ref,productId:pId,skuName:r.sku,targetQty:Number(r.batchQty),startDate:isoDate(r.dateLabel,year),priority:"Normal",packHours:Number(r.packHoursTotal||0),status:"planned",source:"Imported Gantt",createdAt:serverTimestamp(),createdBy:currentUser.uid}})}
  for(const r of rows){const activityRef=doc(collection(db,"activities"));operations.push({ref:activityRef,data:{batchId:batchMap.get(r.batchRef),batchRef:r.batchRef,skuName:r.sku,stage:r.stage,activityDate:isoDate(r.dateLabel,year),targetQty:null,status:"pending",sourceCode:r.sourceCode,source:"Imported Gantt",createdAt:serverTimestamp(),createdBy:currentUser.uid}})}
  $("#result").textContent=`Importing ${stageMap.size} products, ${batchMap.size} batches and ${rows.length} stage activities…`;
  for(let i=0;i<operations.length;i+=400){const b=writeBatch(db);for(const op of operations.slice(i,i+400))b.set(op.ref,op.data);await b.commit()}
  $("#result").textContent=`Import complete.\nProducts: ${stageMap.size}\nBatches: ${batchMap.size}\nActivities: ${rows.length}\nDates: ${isoDate("15-Dec",year)} to ${isoDate("05-Feb",year)}\n\nDaily target quantities were left blank because the source Gantt does not allocate daily quantities.`;
 }catch(e){$("#result").textContent="Import failed: "+e.message}
};