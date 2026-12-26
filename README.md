# APC Refer & Earn — application starter

This project includes a responsive web app, Node/Express backend, SQLite persistence, password hashing, email verification, referral attribution, wallet ledger, ₦5,000 referral credit after verification, ₦15,000 minimum withdrawal, **₦1,000 mandatory deposit with receipt approval before any withdrawal**, and admin approval/rejection.

## Local setup
1. Install Node.js 20+.
2. Copy `.env.example` to `.env`.
3. Set `BASE_URL`, a long random `SESSION_SECRET`, `ADMIN_EMAIL`, and a strong `ADMIN_PASSWORD`.
4. Configure SMTP settings. Email verification is required for accounts to become active.
5. Run `npm install`, then `npm start`.
6. Open `http://localhost:3000`.

The admin account is created on first start if `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set.

## Receiving account shown to users
Bank: Moniepoint  
Account name: Omefe Samuel Chukwuma  
Account number: 8104928559  

### Deposit requirement (before withdrawal)
Users must transfer **₦1,000** to the account above, then submit only their payment receipt (transaction reference + optional image) for administrator approval. Withdrawal requests are blocked until the deposit receipt is approved.

## Production deployment checklist
This package is a real application codebase, but it is not yet a publicly hosted service. To go live, deploy it to a secure Node.js host, connect a production database/session store, configure SMTP and HTTPS, set production secrets, backups and monitoring, and test all flows. Add CSRF protection, rate limiting, password reset, MFA for administrators, audit logs, privacy policy/terms, fraud controls, encrypted bank details and independent security review before handling real users or money.

Admin approval changes the request status only; the actual bank transfer must be made separately and reconciled. Ensure the business can fund all advertised rewards, publish eligibility and payout terms, and comply with applicable Nigerian laws and data-protection requirements.
