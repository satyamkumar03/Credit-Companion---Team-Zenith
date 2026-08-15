# Credit Companion

An AI-powered financial assistant for small business owners. It analyzes your
transaction history and turns it into a simple **Credit Health Score (0–100)**
with plain-language strengths, risks, a 30-day action plan, charts, a "What If?"
simulator, and a chat assistant.

> **Educational estimate only.** Credit Companion provides educational estimates
> based on transaction behavior. It does **not** provide an official credit
> score, lending decision, or financial guarantee.

---

## Why it's easy to host

This is a **100% static web app** — plain HTML, CSS and JavaScript with **no build
step, no server, and no database**. All processing happens in the visitor's
browser, so:

- **₹0 hosting cost** (fits comfortably in any free tier)
- Your financial data **never leaves the browser** (stored in `localStorage`)
- Anyone semi-technical can deploy it by **dragging a folder**

## Run it locally

Just open `index.html` in a browser. That's it.

(For best results with file uploads you can also run a tiny local server:)

```bash
# from this folder
python3 -m http.server 8000
# then visit http://localhost:8000
```

## Deploy for free (recommended: Cloudflare Pages)

1. Go to **Cloudflare Dashboard → Workers & Pages → Create → Pages**.
2. Choose **"Upload assets"** (no Git needed).
3. Drag this entire project folder in and click **Deploy**.
4. You get a live URL like `https://credit-companion.pages.dev`.

Build command: **none**. Output directory: **/** (the root).

<details>
<summary>Other one-click free options</summary>

- **Netlify Drop** — drag the folder onto https://app.netlify.com/drop
- **GitHub Pages** — push the folder to a repo, enable Pages on the main branch
- **Vercel** — import the folder, framework preset "Other"

</details>

---

## How to use

1. **Landing page** → *Analyze My Transactions* or *View Demo*.
2. **Upload** a CSV/XLSX, or click **Use Demo Data** (Sharma Retail Store).
3. Click **Analyze My Creditworthiness** to open the dashboard.

### Accepted columns

The parser is flexible about column names. Recognized fields:

`Date`, `Description`, `Transaction Type`, `Category`, `Amount`, `Balance`,
`Merchant`, `Income/Expense`.

- Only **Date** and **Amount** are strictly required.
- Negative `Amount` = expense, positive = income. An `Income/Expense` column, if
  present, is used to correct signs.
- If `Balance` is missing it is reconstructed from a running total.
- Download a starter template from the upload page.

---

## Project structure

```
index.html              # App shell: landing, upload, dashboard
assets/css/styles.css   # Fintech design system + responsive layout
assets/js/demo-data.js  # Deterministic demo dataset generator
assets/js/scoring.js    # Metrics + weighted Credit Health Score engine
assets/js/ai.js         # Mock AI: strengths, risks, actions, chat, simulator
assets/js/app.js        # Navigation, upload parsing, views, charts, state
```

CDN libraries (loaded in `index.html`): **PapaParse** (CSV), **SheetJS/xlsx**
(Excel), **Chart.js** (charts). No npm install required.

---

## Scoring methodology (transparent)

Weighted blend, each factor derived from transaction patterns:

| Factor | Weight |
| --- | --- |
| Payment Reliability | 20% |
| Cash Flow Stability | 20% |
| Income Consistency | 15% |
| Account Balance Stability | 15% |
| Debt / Obligation Management | 15% |
| Expense Management | 15% |

See `assets/js/scoring.js` (`computeFactors`) for the exact formulas. The
in-app **"How is my score calculated?"** panel shows the same breakdown.

---

## AI assistant (free, no API key)

The chat uses a **two-tier** system:

1. **Primary — real LLM via [Puter.js](https://developer.puter.com/):** a free,
   "user-pays" service that runs entirely client-side with **no API key and no
   server**. Loaded from `https://js.puter.com/v2/` in `index.html`. The first
   time a visitor uses AI, Puter may ask them to sign in (free) to attribute
   usage to their own account — that's the "user-pays" model that keeps it free
   for *you* to host.
2. **Fallback — built-in local engine (`AIEngine.ask`)** in `assets/js/ai.js`.
   Used automatically when offline, if Puter is blocked, or if a request fails.
   It generates personalized answers purely from the calculated metrics, so the
   app **always works** even with no internet.

The AI panel shows the current mode ("⚡ AI mode: live" or "⚙ offline").

**Privacy:** only aggregated metrics and our generated insights are sent to the
AI — **never raw transaction rows**. See `AIEngine.buildContext()`.

### Swapping in a different provider

To use your own key-based model instead (e.g. a Cloudflare Worker calling an LLM,
Gemini, or Groq — all have free tiers), replace `AIEngine.askRemote()` in
`assets/js/ai.js` with a `fetch()` to your endpoint. The fallback logic in
`askSmart()` stays the same, so the app keeps working if the endpoint is down.


---

## Privacy & security

- Data is processed locally and stored only in your browser's `localStorage`.
- Long numeric strings (e.g. account/card numbers) are **masked** in tables.
- Use **Settings → Clear all data** to wipe everything.
- Do not upload sensitive fields that aren't needed for analysis.
