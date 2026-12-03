# myexpenses — Minimal Expense & Savings Manager

A warm, serene, MySQL-backed personal expense & savings tracker built around **Week / Month / Year** views, **Needs / Enjoyment / Savings / Other Things**, the **50 / 30 / 20 Rule**, **Situated & Custom Quotes**, and a **$0.00 Fresh Slate** start across **Main Account**, **Savings Vault**, and **Cash**.

## Local Setup

1. Copy `.env.example` to `.env` and fill in your MySQL credentials.
2. Install dependencies, initialize the MySQL tables, and start the app:
   ```bash
   npm install
   npm run db:init
   npm start
   ```
3. Open `http://localhost:3000`.

## Pushing to GitHub

`.gitignore` excludes `node_modules/` and `.env` so your database password stays private.

```bash
git remote add origin https://github.com/<your-username>/<your-repo>.git
git branch -M main
git push -u origin main
```

## Deploying Live (Node.js + Managed MySQL)

1. Host the Node.js app on **Railway** or **Render** (connect your GitHub repo; build command `npm install`, start command `npm start`).
2. Provision a MySQL database (e.g. **Railway MySQL**, **Aiven for MySQL**, or **TiDB Cloud Serverless**).
3. Add the database environment variables in your host's dashboard (`MYSQL_URL` or `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and `DB_SSL=true` if required by your DB provider).
4. Open your deployed URL and click **"Create Tables & Sample Data"** in the setup banner (or run `npm run db:init` once against the cloud DB).

## LIVE DEMO
Check out the deployed app on : https://expense-tracker-production-c8ec4ac3.up.railway.app/
