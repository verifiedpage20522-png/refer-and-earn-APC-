require("dotenv").config();
const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

const app = express();
const db = new Database("apc.sqlite");
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
 email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
 referral_code TEXT NOT NULL UNIQUE, referred_by INTEGER,
 verified INTEGER NOT NULL DEFAULT 0, is_admin INTEGER NOT NULL DEFAULT 0,
 deposit_approved INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS wallets (
 user_id INTEGER PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0,
 lifetime_earned INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS verification_tokens (
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
 amount INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS withdrawals (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
 amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
 admin_note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS deposits (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
 amount INTEGER NOT NULL DEFAULT 100000,
 receipt_ref TEXT NOT NULL,
 receipt_note TEXT,
 receipt_image TEXT,
 status TEXT NOT NULL DEFAULT 'pending',
 admin_note TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

// Migrate older DBs that lack deposit_approved
try {
  const cols = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  if (!cols.includes("deposit_approved")) {
    db.exec("ALTER TABLE users ADD COLUMN deposit_approved INTEGER NOT NULL DEFAULT 0");
  }
} catch (e) { /* ignore */ }

const REWARD = 500000; // ₦5,000, stored in kobo
const MIN_WITHDRAWAL = 1500000; // ₦15,000, stored in kobo
const DEPOSIT_AMOUNT = 100000; // ₦1,000, stored in kobo
const naira = n => "₦" + (n / 100).toLocaleString("en-NG", {minimumFractionDigits:2, maximumFractionDigits:2});
const makeCode = () => crypto.randomBytes(5).toString("hex").toUpperCase();
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const mailer = process.env.SMTP_HOST ? nodemailer.createTransport({
 host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
 secure: Number(process.env.SMTP_PORT) === 465,
 auth: {user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}
}) : null;

const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, {recursive: true});

if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
 const email = process.env.ADMIN_EMAIL.toLowerCase();
 if (!db.prepare("SELECT id FROM users WHERE email=?").get(email)) {
  const r = db.prepare("INSERT INTO users(name,email,password_hash,referral_code,verified,is_admin,deposit_approved) VALUES(?,?,?,?,1,1,1)")
   .run("APC Administrator", email, bcrypt.hashSync(process.env.ADMIN_PASSWORD, 12), "ADMIN" + makeCode());
  db.prepare("INSERT INTO wallets(user_id) VALUES(?)").run(r.lastInsertRowid);
 }
}

app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:"2mb"}));
app.use(express.urlencoded({extended:false,limit:"2mb"}));
app.use(session({
 name:"apc.sid", secret:process.env.SESSION_SECRET || "change-this-before-deploying",
 resave:false, saveUninitialized:false,
 store:new SQLiteStore({db:"sessions.sqlite"}),
 cookie:{httpOnly:true,sameSite:"lax",secure:process.env.NODE_ENV==="production",maxAge:7*86400000}
}));
app.use(express.static(path.join(__dirname,"public")));
app.use("/uploads", express.static(uploadsDir));

const auth=(req,res,next)=>req.session.uid?next():res.status(401).json({error:"Please sign in."});
const admin=(req,res,next)=>req.session.admin?next():res.status(403).json({error:"Administrator access required."});
const token=()=>crypto.randomBytes(32).toString("hex");

function saveReceiptImage(dataUrl, userId) {
  if (!dataUrl || typeof dataUrl !== "string") return null;
  const m = dataUrl.match(/^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase().replace("jpeg","jpg");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 900 * 1024) throw new Error("Receipt image must be under 900 KB.");
  const name = `receipt_${userId}_${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, name), buf);
  return "/uploads/" + name;
}

app.post("/api/register", async (req,res)=>{
 try {
  const name=String(req.body.name||"").trim(), email=String(req.body.email||"").trim().toLowerCase(), password=String(req.body.password||"");
  if(name.length<2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<10)
   return res.status(400).json({error:"Enter your name, valid email and password of at least 10 characters."});
  if(db.prepare("SELECT id FROM users WHERE email=?").get(email)) return res.status(409).json({error:"Email already registered."});
  const ref=req.body.ref ? db.prepare("SELECT id FROM users WHERE referral_code=? AND verified=1").get(String(req.body.ref).toUpperCase()) : null;
  const result=db.prepare("INSERT INTO users(name,email,password_hash,referral_code,referred_by) VALUES(?,?,?,?,?)")
   .run(name,email,bcrypt.hashSync(password,12),makeCode(),ref?.id||null);
  const uid=Number(result.lastInsertRowid);
  db.prepare("INSERT INTO wallets(user_id) VALUES(?)").run(uid);
  const raw=token();
  db.prepare("INSERT INTO verification_tokens(token_hash,user_id,expires) VALUES(?,?,?)").run(sha(raw),uid,Date.now()+86400000);
  if(!mailer) return res.status(503).json({error:"Email verification is not configured yet. The administrator must configure SMTP before registrations can go live."});
  const link=`${process.env.BASE_URL}/verify?token=${raw}`;
  await mailer.sendMail({from:process.env.SMTP_FROM,to:email,subject:"Verify your APC account",text:`Verify your email to activate your APC account: ${link}\nThis link expires in 24 hours.`});
  res.json({message:"Registration successful. Check your email to verify your account."});
 } catch(e){console.error(e);res.status(500).json({error:"Registration could not be completed."});}
});
app.get("/verify",(req,res)=>{
 const raw=String(req.query.token||"");
 const row=db.prepare("SELECT user_id,expires FROM verification_tokens WHERE token_hash=?").get(sha(raw));
 if(!row || row.expires<Date.now()) return res.status(400).send("Verification link invalid or expired.");
 const tx=db.transaction(()=>{
  db.prepare("UPDATE users SET verified=1 WHERE id=?").run(row.user_id);
  db.prepare("DELETE FROM verification_tokens WHERE user_id=?").run(row.user_id);
  const u=db.prepare("SELECT referred_by FROM users WHERE id=?").get(row.user_id);
  if(u?.referred_by){
   const exists=db.prepare("SELECT id FROM ledger WHERE user_id=? AND kind='referral' AND note=?").get(u.referred_by,`Verified referral #${row.user_id}`);
   if(!exists){
    db.prepare("UPDATE wallets SET balance=balance+?,lifetime_earned=lifetime_earned+? WHERE user_id=?").run(REWARD,REWARD,u.referred_by);
    db.prepare("INSERT INTO ledger(user_id,amount,kind,note) VALUES(?,?,?,?)").run(u.referred_by,REWARD,"referral",`Verified referral #${row.user_id}`);
   }
  }
 });
 tx();
 res.send("<h2>Email verified successfully</h2><p>Your APC account is active. You can now sign in.</p><a href='/'>Open APC</a>");
});
app.post("/api/login",(req,res)=>{
 const email=String(req.body.email||"").toLowerCase(), password=String(req.body.password||"");
 const u=db.prepare("SELECT * FROM users WHERE email=?").get(email);
 if(!u || !bcrypt.compareSync(password,u.password_hash)) return res.status(401).json({error:"Incorrect email or password."});
 if(!u.verified) return res.status(403).json({error:"Verify your email before signing in."});
 req.session.regenerate(err=>{
  if(err)return res.status(500).json({error:"Could not create session."});
  req.session.uid=u.id;req.session.admin=!!u.is_admin;res.json({message:"Signed in."});
 });
});
app.post("/api/logout",(req,res)=>req.session.destroy(()=>res.json({message:"Signed out."})));
app.get("/api/me",auth,(req,res)=>{
 const u=db.prepare("SELECT id,name,email,referral_code,is_admin,deposit_approved FROM users WHERE id=?").get(req.session.uid);
 const wallet=db.prepare("SELECT balance,lifetime_earned FROM wallets WHERE user_id=?").get(u.id);
 const referrals=db.prepare("SELECT COUNT(*) n FROM users WHERE referred_by=? AND verified=1").get(u.id).n;
 const withdrawals=db.prepare("SELECT id,amount,status,created_at FROM withdrawals WHERE user_id=? ORDER BY id DESC LIMIT 15").all(u.id);
 const deposits=db.prepare("SELECT id,amount,receipt_ref,status,admin_note,created_at,receipt_image FROM deposits WHERE user_id=? ORDER BY id DESC LIMIT 10").all(u.id);
 const latestDeposit = deposits[0] || null;
 res.json({
  user:u, wallet, referrals, withdrawals, deposits, latestDeposit,
  reward:REWARD, minWithdrawal:MIN_WITHDRAWAL, depositAmount:DEPOSIT_AMOUNT,
  depositApproved: !!u.deposit_approved
 });
});
app.get("/api/ledger",auth,(req,res)=>res.json(db.prepare("SELECT amount,kind,note,created_at FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 40").all(req.session.uid)));

// Submit ₦1,000 deposit receipt for approval (required before withdrawal)
app.post("/api/deposits",auth,(req,res)=>{
 try {
  const u = db.prepare("SELECT deposit_approved FROM users WHERE id=?").get(req.session.uid);
  if (u.deposit_approved) return res.status(400).json({error:"Your ₦1,000 deposit is already approved. You can request withdrawals."});

  const pending = db.prepare("SELECT id FROM deposits WHERE user_id=? AND status='pending'").get(req.session.uid);
  if (pending) return res.status(400).json({error:"You already have a pending deposit receipt. Wait for admin approval."});

  const receipt_ref = String(req.body.receipt_ref || "").trim();
  const receipt_note = String(req.body.receipt_note || "").trim().slice(0, 500);
  if (receipt_ref.length < 3) return res.status(400).json({error:"Enter your bank transaction / receipt reference."});

  let imagePath = null;
  if (req.body.receipt_image) {
    imagePath = saveReceiptImage(req.body.receipt_image, req.session.uid);
  }

  db.prepare("INSERT INTO deposits(user_id,amount,receipt_ref,receipt_note,receipt_image) VALUES(?,?,?,?,?)")
    .run(req.session.uid, DEPOSIT_AMOUNT, receipt_ref, receipt_note || null, imagePath);

  res.json({message:"Deposit receipt submitted. An administrator will review and approve it before you can withdraw."});
 } catch (e) {
  console.error(e);
  res.status(400).json({error: e.message || "Could not submit deposit receipt."});
 }
});

app.post("/api/withdrawals",auth,(req,res)=>{
 const u = db.prepare("SELECT deposit_approved FROM users WHERE id=?").get(req.session.uid);
 if (!u.deposit_approved) {
  return res.status(403).json({
   error: "Before you can withdraw, you must deposit ₦1,000 to the APC receiving account and submit your receipt for admin approval."
  });
 }
 const amount=Math.round(Number(req.body.amount)*100);
 if(!Number.isSafeInteger(amount)||amount<MIN_WITHDRAWAL) return res.status(400).json({error:"Minimum withdrawal is ₦15,000."});
 const tx=db.transaction(()=>{
  const w=db.prepare("SELECT balance FROM wallets WHERE user_id=?").get(req.session.uid);
  if(!w||w.balance<amount)throw new Error("Insufficient available balance.");
  db.prepare("UPDATE wallets SET balance=balance-? WHERE user_id=?").run(amount,req.session.uid);
  const r=db.prepare("INSERT INTO withdrawals(user_id,amount) VALUES(?,?)").run(req.session.uid,amount);
  db.prepare("INSERT INTO ledger(user_id,amount,kind,note) VALUES(?,?,?,?)").run(req.session.uid,-amount,"withdrawal_hold",`Withdrawal request #${r.lastInsertRowid} pending review`);
 });
 try{tx();res.json({message:"Withdrawal request submitted for admin approval."});}catch(e){res.status(400).json({error:e.message});}
});

app.get("/api/admin",auth,admin,(req,res)=>{
 const users=db.prepare("SELECT COUNT(*) n FROM users WHERE is_admin=0").get().n;
 const requests=db.prepare("SELECT w.id,w.amount,w.status,w.created_at,u.name,u.email FROM withdrawals w JOIN users u ON u.id=w.user_id ORDER BY w.id DESC LIMIT 100").all();
 const deposits=db.prepare(`
  SELECT d.id,d.amount,d.receipt_ref,d.receipt_note,d.receipt_image,d.status,d.created_at,u.name,u.email
  FROM deposits d JOIN users u ON u.id=d.user_id
  ORDER BY d.id DESC LIMIT 100
 `).all();
 res.json({users,requests,deposits});
});

app.post("/api/admin/withdrawals/:id",auth,admin,(req,res)=>{
 const id=Number(req.params.id), action=req.body.action, note=String(req.body.note||"").slice(0,300);
 const w=db.prepare("SELECT * FROM withdrawals WHERE id=? AND status='pending'").get(id);
 if(!w)return res.status(404).json({error:"Pending request not found."});
 const tx=db.transaction(()=>{
  if(action==="approve")db.prepare("UPDATE withdrawals SET status='approved',admin_note=? WHERE id=?").run(note,id);
  else if(action==="reject"){
   db.prepare("UPDATE withdrawals SET status='rejected',admin_note=? WHERE id=?").run(note,id);
   db.prepare("UPDATE wallets SET balance=balance+? WHERE user_id=?").run(w.amount,w.user_id);
   db.prepare("INSERT INTO ledger(user_id,amount,kind,note) VALUES(?,?,?,?)").run(w.user_id,w.amount,"refund",`Refund for rejected withdrawal #${id}`);
  } else throw new Error("Invalid action.");
 });
 try{tx();res.json({message:"Request updated."});}catch(e){res.status(400).json({error:e.message});}
});

app.post("/api/admin/deposits/:id",auth,admin,(req,res)=>{
 const id=Number(req.params.id), action=req.body.action, note=String(req.body.note||"").slice(0,300);
 const d=db.prepare("SELECT * FROM deposits WHERE id=? AND status='pending'").get(id);
 if(!d)return res.status(404).json({error:"Pending deposit not found."});
 const tx=db.transaction(()=>{
  if(action==="approve"){
   db.prepare("UPDATE deposits SET status='approved',admin_note=? WHERE id=?").run(note,id);
   db.prepare("UPDATE users SET deposit_approved=1 WHERE id=?").run(d.user_id);
  } else if(action==="reject"){
   db.prepare("UPDATE deposits SET status='rejected',admin_note=? WHERE id=?").run(note,id);
  } else throw new Error("Invalid action.");
 });
 try{tx();res.json({message:"Deposit request updated."});}catch(e){res.status(400).json({error:e.message});}
});

app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
const port=Number(process.env.PORT||3000);
app.listen(port,()=>console.log(`APC running on port ${port}`));
