const $=s=>document.querySelector(s), fmt=n=>"₦"+(n/100).toLocaleString("en-NG",{minimumFractionDigits:2,maximumFractionDigits:2});
function toast(t){const x=$("#toast");x.textContent=t;x.classList.add("show");setTimeout(()=>x.classList.remove("show"),3500)}
async function api(url,opts={}){const r=await fetch(url,{headers:{"Content-Type":"application/json"},...opts});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"Request failed");return d}
function auth(tab){$("#auth").hidden=false;$("#dashboard").hidden=true;document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x.dataset.tab===tab));$("#register").hidden=tab!=="register";$("#login").hidden=tab!=="login";$("#auth").scrollIntoView({behavior:"smooth"})}
$("#joinTop").onclick=$("#joinHero").onclick=()=>auth("register");$("#signinTop").onclick=()=>auth("login");
document.querySelectorAll(".tab").forEach(x=>x.onclick=()=>auth(x.dataset.tab));
const params=new URLSearchParams(location.search);if(params.get("ref"))sessionStorage.setItem("apc_ref",params.get("ref"));
$("#register").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{const d=await api("/api/register",{method:"POST",body:JSON.stringify({name:f.get("name"),email:f.get("email"),password:f.get("password"),ref:sessionStorage.getItem("apc_ref")||""})});$("#msg").textContent=d.message}catch(x){$("#msg").textContent=x.message}};
$("#login").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api("/api/login",{method:"POST",body:JSON.stringify({email:f.get("email"),password:f.get("password")})});await load()}catch(x){$("#msg").textContent=x.message}};
$("#logout").onclick=async()=>{await api("/api/logout",{method:"POST"});await load()};
$("#copy").onclick=async()=>{await navigator.clipboard.writeText($("#refLink").value);toast("Referral link copied")};

function fileToDataUrl(file){
  return new Promise((resolve,reject)=>{
    if(!file) return resolve(null);
    if(file.size > 900*1024) return reject(new Error("Receipt image must be under 900 KB."));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read receipt image."));
    reader.readAsDataURL(file);
  });
}

$("#depositForm").onsubmit=async e=>{
  e.preventDefault();
  const f=new FormData(e.target);
  try{
    const receipt_image = await fileToDataUrl($("#receiptFile").files[0]);
    const d=await api("/api/deposits",{method:"POST",body:JSON.stringify({
      receipt_ref: f.get("receipt_ref"),
      receipt_note: f.get("receipt_note"),
      receipt_image
    })});
    toast(d.message);
    e.target.reset();
    $("#receiptFile").value="";
    await load();
  }catch(x){toast(x.message)}
};

$("#withdraw").onsubmit=async e=>{
  e.preventDefault();
  const f=new FormData(e.target);
  try{
    const d=await api("/api/withdrawals",{method:"POST",body:JSON.stringify({amount:f.get("amount")})});
    toast(d.message);e.target.reset();await load();
  }catch(x){toast(x.message)}
};

async function admin(){
  const d=await api("/api/admin");
  $("#admin").hidden=false;
  $("#userCount").textContent=d.users;

  $("#depositRequests").innerHTML = d.deposits.map(dep=>{
    const img = dep.receipt_image ? `<br><a href="${dep.receipt_image}" target="_blank" rel="noopener">View receipt image</a>` : "";
    const note = dep.receipt_note ? `<br><small>Note: ${escapeHtml(dep.receipt_note)}</small>` : "";
    const actions = dep.status==="pending"
      ? `<span><button class="primary" data-id="${dep.id}" data-action="approve" data-kind="deposit">Approve</button><button class="ghost" data-id="${dep.id}" data-action="reject" data-kind="deposit">Reject</button></span>`
      : "";
    return `<div class="request"><span>${escapeHtml(dep.name)} · ${fmt(dep.amount)} · Ref: <b>${escapeHtml(dep.receipt_ref)}</b><br><small>${escapeHtml(dep.email)} · ${dep.status} · ${new Date(dep.created_at+"Z").toLocaleString()}</small>${note}${img}</span>${actions}</div>`;
  }).join("") || "No deposit receipts.";

  $("#requests").innerHTML=d.requests.map(w=>`<div class="request"><span>${escapeHtml(w.name)} · ${fmt(w.amount)}<br><small>${escapeHtml(w.email)} · ${w.status}</small></span>${w.status==="pending"?`<span><button class="primary" data-id="${w.id}" data-action="approve" data-kind="withdrawal">Approve</button><button class="ghost" data-id="${w.id}" data-action="reject" data-kind="withdrawal">Reject</button></span>`:""}</div>`).join("")||"No withdrawal requests.";

  $("#admin").querySelectorAll("button[data-id]").forEach(b=>b.onclick=async()=>{
    try{
      const note=prompt("Optional note")||"";
      const kind=b.dataset.kind;
      const url = kind==="deposit"
        ? `/api/admin/deposits/${b.dataset.id}`
        : `/api/admin/withdrawals/${b.dataset.id}`;
      await api(url,{method:"POST",body:JSON.stringify({action:b.dataset.action,note})});
      await load();
    }catch(e){toast(e.message)}
  });
}

function escapeHtml(s){
  return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function updateDepositUI(d){
  const statusEl = $("#depositStatus");
  const form = $("#depositForm");
  const withdrawBtn = $("#withdrawBtn");
  const withdrawHint = $("#withdrawHint");

  if (d.depositApproved) {
    statusEl.innerHTML = `<span class="badge ok">Deposit approved</span> You may request withdrawals (min ₦15,000).`;
    form.hidden = true;
    withdrawBtn.disabled = false;
    withdrawHint.textContent = "Minimum withdrawal: ₦15,000. Requests are reviewed by the APC administrator.";
  } else if (d.latestDeposit && d.latestDeposit.status === "pending") {
    statusEl.innerHTML = `<span class="badge pending">Receipt pending approval</span> Ref: <b>${escapeHtml(d.latestDeposit.receipt_ref)}</b>. Withdrawals are locked until approved.`;
    form.hidden = true;
    withdrawBtn.disabled = true;
    withdrawHint.textContent = "Withdrawals locked until your ₦1,000 deposit receipt is approved.";
  } else if (d.latestDeposit && d.latestDeposit.status === "rejected") {
    statusEl.innerHTML = `<span class="badge bad">Receipt rejected</span>${d.latestDeposit.admin_note ? " — " + escapeHtml(d.latestDeposit.admin_note) : ""}. Submit a new receipt.`;
    form.hidden = false;
    withdrawBtn.disabled = true;
    withdrawHint.textContent = "Before withdrawing, deposit ₦1,000 to the account above and submit an approved receipt.";
  } else {
    statusEl.innerHTML = `<span class="badge warn">Deposit required</span> Transfer ₦1,000 to the account above, then submit only your receipt.`;
    form.hidden = false;
    withdrawBtn.disabled = true;
    withdrawHint.textContent = "Before withdrawing, deposit ₦1,000 to the APC account and get receipt approval.";
  }

  $("#depositHistory").innerHTML = (d.deposits||[]).map(dep=>{
    const img = dep.receipt_image ? ` · <a href="${dep.receipt_image}" target="_blank" rel="noopener">Receipt</a>` : "";
    return `<div class="request"><span>Ref: ${escapeHtml(dep.receipt_ref)} · ${fmt(dep.amount)} · ${new Date(dep.created_at+"Z").toLocaleDateString()}${img}</span><b class="status">${dep.status}</b></div>`;
  }).join("") || "No deposit receipts yet.";
}

async function load(){
  try{
    const d=await api("/api/me");
    $("#auth").hidden=true;
    $("#dashboard").hidden=false;
    $("#memberName").textContent=d.user.name;
    $("#balance").textContent=fmt(d.wallet.balance);
    $("#earned").textContent=fmt(d.wallet.lifetime_earned);
    $("#referrals").textContent=d.referrals;
    $("#refLink").value=location.origin+"/?ref="+d.user.referral_code;
    $("#history").innerHTML=d.withdrawals.map(w=>`<div class="request"><span>${fmt(w.amount)} · ${new Date(w.created_at+"Z").toLocaleDateString()}</span><b class="status">${w.status}</b></div>`).join("")||"No withdrawal requests yet.";
    updateDepositUI(d);
    if(d.user.is_admin) await admin();
    else $("#admin").hidden=true;
  }catch(e){
    $("#dashboard").hidden=true;
    $("#auth").hidden=false;
  }
}
load();

document.querySelectorAll(".copybank").forEach(b=>b.addEventListener("click",async()=>{
  await navigator.clipboard.writeText(b.dataset.copy);
  toast("Copied to clipboard");
}));
