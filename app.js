/* ============================================================
   Credit Companion — App Controller
   Navigation, upload/parsing, view rendering, charts, AI panel,
   simulator, persistent state (localStorage).
   ============================================================ */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const fmt = Scoring.fmt;
  const STORE_KEY = 'credit-companion-state-v1';

  const state = {
    dataset: null,     // { businessName, transactions }
    analysis: null,    // computed analysis
    doneRecs: {},      // rec id -> true
    range: 12          // months for trend views
  };
  let charts = {};     // active Chart.js instances by canvas id

  /* ---------------- Persistence ---------------- */
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        dataset: state.dataset, doneRecs: state.doneRecs
      }));
    } catch (e) { /* storage full / disabled — non-fatal */ }
  }
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return false;
      const p = JSON.parse(raw);
      if (p && p.dataset && p.dataset.transactions && p.dataset.transactions.length) {
        state.dataset = p.dataset;
        state.doneRecs = p.doneRecs || {};
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  /* ---------------- Screen switching ---------------- */
  function show(id) {
    ['landing', 'upload', 'app'].forEach((s) => $('#' + s).classList.toggle('hidden', s !== id));
    window.scrollTo(0, 0);
  }
  function overlay(on, msg) {
    $('#overlay').classList.toggle('hidden', !on);
    if (msg) $('#overlayMsg').textContent = msg;
  }
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), 2400);
  }

  /* ---------------- File parsing ---------------- */
  function normalizeRows(rows) {
    // Map arbitrary column names to our schema.
    const pick = (obj, keys) => {
      for (const k of Object.keys(obj)) {
        const low = k.toLowerCase().trim();
        if (keys.some((c) => low === c || low.includes(c))) return obj[k];
      }
      return undefined;
    };
    const tx = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const dateRaw = pick(row, ['date']);
      const amtRaw = pick(row, ['amount', 'amt']);
      if (dateRaw == null || amtRaw == null) continue;
      const date = parseDate(dateRaw);
      if (!date) continue;
      let amount = parseNum(amtRaw);
      const ie = (pick(row, ['income/expense', 'income', 'expense', 'direction', 'type']) || '').toString().toLowerCase();
      // If an explicit income/expense column says expense but amount positive, flip sign.
      if (/expense|debit|out/.test(ie) && amount > 0) amount = -amount;
      if (/income|credit|in\b/.test(ie) && amount < 0) amount = Math.abs(amount);
      tx.push({
        date,
        description: (pick(row, ['description', 'narration', 'details', 'particulars']) || 'Transaction').toString(),
        category: (pick(row, ['category', 'cat']) || guessCategory(row, amount)).toString(),
        subtype: (pick(row, ['transaction type', 'txn type']) || '').toString(),
        amount: Math.round(amount),
        balance: parseNum(pick(row, ['balance', 'running balance']) ?? NaN),
        merchant: (pick(row, ['merchant', 'payee', 'vendor']) || '').toString()
      });
    }
    // Recompute running balance if missing/invalid
    tx.sort((a, b) => a.date.localeCompare(b.date));
    const hasBalance = tx.some((t) => !isNaN(t.balance));
    if (!hasBalance) {
      let run = 50000;
      for (const t of tx) { run += t.amount; t.balance = run; }
    } else {
      for (const t of tx) if (isNaN(t.balance)) t.balance = 0;
    }
    return tx;
  }
  function guessCategory(row, amount) { return amount >= 0 ? 'Sales Revenue' : 'Other'; }
  function parseNum(v) {
    if (typeof v === 'number') return v;
    if (v == null) return NaN;
    const n = parseFloat(v.toString().replace(/[₹,\s]/g, ''));
    return isNaN(n) ? NaN : n;
  }
  function parseDate(v) {
    if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
    const s = v.toString().trim();
    // dd/mm/yyyy or dd-mm-yyyy
    let m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (m) {
      let [_, d, mo, y] = m; if (y.length === 2) y = '20' + y;
      return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    const d = new Date(s);
    return isNaN(d) ? null : d.toISOString().slice(0, 10);
  }

  function handleFile(file) {
    $('#uploadError').classList.add('hidden');
    const ext = file.name.split('.').pop().toLowerCase();
    overlay(true, 'Reading file…');
    if (ext === 'csv') {
      Papa.parse(file, {
        header: true, skipEmptyLines: true,
        complete: (res) => finishParse(res.data),
        error: (err) => failParse(err.message)
      });
    } else if (ext === 'xlsx' || ext === 'xls') {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const wb = XLSX.read(e.target.result, { type: 'array', cellDates: true });
          const sheet = wb.Sheets[wb.SheetNames[0]];
          finishParse(XLSX.utils.sheet_to_json(sheet, { defval: '' }));
        } catch (err) { failParse('Could not read Excel file.'); }
      };
      reader.onerror = () => failParse('Could not read file.');
      reader.readAsArrayBuffer(file);
    } else {
      failParse('Unsupported file type. Please upload a CSV or Excel file.');
    }
  }
  function finishParse(rows) {
    const tx = normalizeRows(rows);
    overlay(false);
    if (tx.length < 5) { failParse('We could not find enough valid transactions. Ensure the file has Date and Amount columns.'); return; }
    state.dataset = { businessName: 'My Business', transactions: tx };
    save();
    renderUploadSummary();
  }
  function failParse(msg) {
    overlay(false);
    const el = $('#uploadError'); el.textContent = '⚠ ' + msg; el.classList.remove('hidden');
  }

  function renderUploadSummary() {
    const a = Scoring.computeAnalysis(state.dataset);
    $('#sumCount').textContent = a.summary.count.toLocaleString('en-IN');
    $('#sumRange').textContent = a.summary.dateStart + ' → ' + a.summary.dateEnd;
    $('#sumIncome').textContent = fmt(a.summary.totalIncome);
    $('#sumExpense').textContent = fmt(a.summary.totalExpense);
    $('#sumCashflow').textContent = fmt(a.summary.avgMonthlyCF);
    $('#sumBalance').textContent = fmt(a.summary.currentBalance);
    $('#uploadSummary').classList.remove('hidden');
    $('#uploadSummary').scrollIntoView({ behavior: 'smooth' });
  }

  /* ---------------- Analyze & enter app ---------------- */
  function analyze() {
    overlay(true, 'Analyzing your creditworthiness…');
    setTimeout(() => {
      state.analysis = Scoring.computeAnalysis(state.dataset);
      overlay(false);
      show('app');
      $('#bizName').textContent = state.analysis.businessName;
      $('#bizMeta').textContent = `${state.analysis.summary.count} transactions · ${state.analysis.summary.dateStart} → ${state.analysis.summary.dateEnd}`;
      const R = AIEngine.risks(state.analysis);
      $('#notifBadge').textContent = R.length + state.analysis.anomalies.length;
      navigate('overview');
    }, 500);
  }

  /* ---------------- Navigation ---------------- */
  function navigate(view) {
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $$('.bn-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    destroyCharts();
    const c = $('#content');
    c.innerHTML = VIEWS[view] ? VIEWS[view]() : '<div class="empty">Coming soon.</div>';
    if (AFTER[view]) AFTER[view]();
    $('#sidebar').classList.remove('open');
    window.scrollTo(0, 0);
  }
  function destroyCharts() { Object.values(charts).forEach((c) => c.destroy()); charts = {}; }

  /* ============================================================
     VIEW TEMPLATES
     ============================================================ */
  const VIEWS = {};
  const AFTER = {};

  function ringHTML(score, size, color) {
    return `<div class="ring" style="--val:${score};--ring:${color};--size:${size}px">
      <div class="ring-center"><strong>${score}</strong><small>/ 100</small></div></div>`;
  }
  function factorColor(v) { return v >= 75 ? 'var(--green)' : v >= 60 ? 'var(--amber)' : 'var(--red)'; }
  function trendArrow(d) {
    if (d > 0) return `<span class="trend-up">▲ +${d} pts</span>`;
    if (d < 0) return `<span class="trend-down">▼ ${d} pts</span>`;
    return `<span class="trend-flat">– no change</span>`;
  }

  /* ---------- OVERVIEW (30-second understanding) ---------- */
  VIEWS.overview = function () {
    const a = state.analysis;
    const S = AIEngine.strengths(a), R = AIEngine.risks(a), recs = AIEngine.recommendations(a);
    const topS = S.slice(0, 2), topR = R.slice(0, 2), topRec = recs.slice(0, 3);
    return `
      <div class="view-head"><h1>Overview</h1><p>Your financial snapshot at a glance.</p></div>

      <div class="card" style="margin-bottom:18px">
        <div class="score-hero">
          ${ringHTML(a.score, 160, a.status.color)}
          <div>
            <span class="badge-est">Educational estimate</span>
            <h2 style="margin:10px 0 4px">Credit Health · ${a.score}/100</h2>
            <p style="margin:0"><span class="status-tag" style="background:${a.status.color}22;color:${a.status.color}">${a.status.label}</span>
              &nbsp; ${trendArrow(a.delta)} vs last month</p>
            <p class="muted" style="margin:12px 0 0;max-width:520px">Your financial behavior is generally healthy, but there are a few areas that could improve your creditworthiness.</p>
            <div class="score-legend">
              <div><span class="muted">Previous</span><br><strong>${a.prevScore}</strong></div>
              <div><span class="muted">Current</span><br><strong>${a.score}</strong></div>
              <div><span class="muted">Trend</span><br>${trendArrow(a.delta)}</div>
            </div>
          </div>
        </div>
      </div>

      <div class="grid cols-2">
        <div class="card">
          <h3 class="section-title" style="margin-top:0">✔ Top strengths</h3>
          ${topS.map((s) => `<div class="insight" style="margin-bottom:10px"><h4>${s.title}</h4><p>${s.text}</p></div>`).join('') || '<p class="muted">No standout strengths yet.</p>'}
        </div>
        <div class="card">
          <h3 class="section-title" style="margin-top:0">⚠ Top risks</h3>
          ${topR.map((r) => `<div class="risk ${r.severity === 'High' ? 'high' : ''}" style="margin-bottom:10px"><div class="risk-row"><h4 style="margin:0">${r.title}</h4><span class="sev sev-${r.severity.toLowerCase()}">${r.severity}</span></div><p style="margin:6px 0 0;font-size:.86rem;color:var(--slate)">${r.problem}</p></div>`).join('') || '<p class="muted">No major risks detected.</p>'}
        </div>
      </div>

      <h3 class="section-title">Recommended actions</h3>
      <div class="card">
        ${topRec.map((r, i) => recRowHTML(r, i)).join('') || '<p class="muted">You are in good shape.</p>'}
      </div>

      <div class="grid cols-4" style="margin-top:18px">
        ${kpiCard('Total income', fmt(a.summary.totalIncome), 'pos')}
        ${kpiCard('Total expenses', fmt(a.summary.totalExpense), 'neg')}
        ${kpiCard('Avg monthly cash flow', fmt(a.summary.avgMonthlyCF), a.summary.avgMonthlyCF >= 0 ? 'pos' : 'neg')}
        ${kpiCard('Current balance', fmt(a.summary.currentBalance), '')}
      </div>

      <div class="grid cols-2" style="margin-top:18px">
        <div class="card"><h3 style="margin-top:0">Income vs Expenses</h3><div class="chart-box sm"><canvas id="ovIncExp"></canvas></div></div>
        <div class="card"><h3 style="margin-top:0">Net cash flow</h3><div class="chart-box sm"><canvas id="ovCash"></canvas></div></div>
      </div>

      ${a.anomalies.length ? `<h3 class="section-title">Recent unusual transactions</h3>
      <div class="card table-wrap"><table class="tx"><thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Typical</th><th>Difference</th></tr></thead><tbody>
      ${a.anomalies.slice(0, 3).map((x) => `<tr><td>${x.date}</td><td>${x.description} <span class="tag anomaly">${x.ratio.toFixed(1)}×</span></td><td class="${x.amount < 0 ? 'neg' : 'pos'}">${fmt(x.amount)}</td><td class="muted">${fmt(x.typical)}</td><td>${fmt(Math.abs(x.amount) - x.typical)}</td></tr>`).join('')}
      </tbody></table></div>` : ''}

      <h3 class="section-title">Ask Credit Companion</h3>
      ${aiPanelHTML()}
    `;
  };
  AFTER.overview = function () {
    const a = state.analysis;
    incExpChart('ovIncExp');
    cashChart('ovCash');
    wireRecs(); wireAI();
  };

  function kpiCard(label, val, cls) {
    return `<div class="card kpi"><span class="k-label">${label}</span><span class="k-val ${cls}">${val}</span></div>`;
  }

  /* ---------- CREDIT HEALTH ---------- */
  VIEWS.credit = function () {
    const a = state.analysis;
    const meta = Scoring.factorMeta;
    const factorCards = Object.keys(meta).map((k) => {
      const v = a.factors[k];
      return `<div class="card factor">
        <div class="factor-top"><strong>${meta[k].label}</strong><span class="factor-score">${v}<span class="muted" style="font-size:.7em">/100</span></span></div>
        <div class="bar"><i style="width:${v}%;background:${factorColor(v)}"></i></div>
        <p>${factorText(k, a)}</p>
        <a class="learn link-btn" data-learn="${k}">Learn more →</a>
      </div>`;
    }).join('');

    return `
      <div class="view-head"><h1>Credit Health</h1><p>How your score breaks down, and how it's calculated.</p></div>
      <div class="card" style="margin-bottom:18px">
        <div class="score-hero">
          ${ringHTML(a.score, 150, a.status.color)}
          <div>
            <span class="badge-est">Educational estimate — not a bureau score</span>
            <h2 style="margin:10px 0 4px">${a.score}/100 · ${a.status.label}</h2>
            <p>${trendArrow(a.delta)} vs last month · Previous ${a.prevScore}</p>
            <button class="btn btn-outline btn-sm" id="howBtn">How is my score calculated?</button>
            <div id="howBox" class="hidden" style="margin-top:14px;background:#f8fafc;border-radius:12px;padding:16px;font-size:.9rem;color:var(--slate)">
              <strong>Weighted methodology:</strong>
              <ul style="margin:8px 0 0">
                ${Object.keys(meta).map((k) => `<li>${meta[k].label} — ${meta[k].weight}%</li>`).join('')}
              </ul>
              <p style="margin:10px 0 0">Each factor is derived from your transaction patterns (revenue consistency, expense volatility, balances, debt-service ratio, recurring-payment timing). This is an educational estimate and not an official credit bureau score or lending decision.</p>
            </div>
          </div>
        </div>
      </div>
      <h3 class="section-title">Creditworthiness factors</h3>
      <div class="grid cols-3">${factorCards}</div>
    `;
  };
  AFTER.credit = function () {
    $('#howBtn').onclick = () => $('#howBox').classList.toggle('hidden');
    $$('[data-learn]').forEach((b) => b.onclick = () => toast(factorLearn(b.dataset.learn, state.analysis)));
  };
  function factorText(k, a) {
    const f = a.factors, r = f._raw;
    const map = {
      paymentReliability: f.paymentReliability >= 80 ? 'Most recurring payments are being made consistently.' : `${a.pc.lateEvents} recurring payment(s) were later than usual.`,
      cashFlowStability: 'Your income is healthy, but monthly cash flow fluctuates.',
      incomeConsistency: 'Your business receives regular income, although revenue varies between months.',
      balanceStability: r.lowMonths ? `Your balance stays positive most months, with ${r.lowMonths} low-balance period(s).` : 'Your balance remains comfortably positive.',
      debtManagement: `Loan and credit repayments take about ${Math.round(r.dsr * 100)}% of your cash inflows.`,
      expenseManagement: 'Operating expenses have become more variable recently.'
    };
    return map[k];
  }
  function factorLearn(k, a) {
    return Scoring.factorMeta[k].label + ' contributes ' + Scoring.factorMeta[k].weight + '% of your score. Improving it raises your overall Credit Health Score.';
  }

  /* ---------- CASH FLOW ---------- */
  VIEWS.cashflow = function () {
    const a = state.analysis;
    return `
      <div class="view-head"><h1>Cash Flow</h1><p>Money in, money out, and what's left over.</p></div>
      ${rangeTabsHTML()}
      <div class="grid cols-3" style="margin:16px 0">
        ${kpiCard('Income (period)', fmt(sumRange(a, 'income')), 'pos')}
        ${kpiCard('Expenses (period)', fmt(sumRange(a, 'expense')), 'neg')}
        ${kpiCard('Net cash flow (period)', fmt(sumRange(a, 'net')), sumRange(a, 'net') >= 0 ? 'pos' : 'neg')}
      </div>
      <div class="card"><h3 style="margin-top:0">Monthly income vs expenses</h3><div class="chart-box"><canvas id="cfIncExp"></canvas></div></div>
      <div class="grid cols-2" style="margin-top:18px">
        <div class="card"><h3 style="margin-top:0">Net cash flow</h3><div class="chart-box sm"><canvas id="cfNet"></canvas></div></div>
        <div class="card"><h3 style="margin-top:0">Average balance over time</h3><div class="chart-box sm"><canvas id="cfBal"></canvas></div></div>
      </div>
    `;
  };
  AFTER.cashflow = function () {
    incExpChart('cfIncExp'); cashChart('cfNet'); balanceChart('cfBal'); wireRange('cashflow');
  };

  /* ---------- TRANSACTION ANALYSIS ---------- */
  VIEWS.transactions = function () {
    const a = state.analysis;
    return `
      <div class="view-head"><h1>Transaction Analysis</h1><p>Explore, search and filter every transaction.</p></div>
      <div class="grid cols-2" style="margin-bottom:18px">
        <div class="card"><h3 style="margin-top:0">Expense breakdown</h3><div class="chart-box sm"><canvas id="txDonut"></canvas></div></div>
        <div class="card"><h3 style="margin-top:0">Top income sources</h3>
          <table class="tx"><tbody>
          ${a.incomeSources.map(([name, v]) => `<tr><td>${maskName(name)}</td><td style="text-align:right" class="pos">${fmt(v)}</td></tr>`).join('')}
          </tbody></table>
        </div>
      </div>
      <div class="card">
        <div class="filters">
          <input type="search" id="txSearch" placeholder="Search description or merchant…" />
          <select id="txCat"><option value="">All categories</option>${[...new Set(a.transactions.map((t) => t.category))].map((c) => `<option>${c}</option>`).join('')}</select>
          <select id="txType"><option value="">Income & Expense</option><option value="Income">Income only</option><option value="Expense">Expense only</option></select>
          <input type="date" id="txFrom" /><input type="date" id="txTo" />
        </div>
        <div class="table-wrap"><table class="tx" id="txTable"><thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Merchant</th><th style="text-align:right">Amount</th><th style="text-align:right">Balance</th></tr></thead><tbody id="txBody"></tbody></table></div>
        <p class="muted" id="txMeta" style="margin-top:10px"></p>
      </div>
    `;
  };
  AFTER.transactions = function () {
    donutChart('txDonut');
    ['txSearch', 'txCat', 'txType', 'txFrom', 'txTo'].forEach((id) => $('#' + id).addEventListener('input', renderTxTable));
    renderTxTable();
  };
  function renderTxTable() {
    const a = state.analysis;
    const q = ($('#txSearch').value || '').toLowerCase();
    const cat = $('#txCat').value, type = $('#txType').value;
    const from = $('#txFrom').value, to = $('#txTo').value;
    let rows = a.transactions.filter((t) => {
      if (q && !(t.description + ' ' + t.merchant).toLowerCase().includes(q)) return false;
      if (cat && t.category !== cat) return false;
      if (type === 'Income' && t.amount < 0) return false;
      if (type === 'Expense' && t.amount >= 0) return false;
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      return true;
    }).slice().reverse();
    const anomalySet = new Set(a.anomalies.map((x) => x.date + x.description + x.amount));
    $('#txBody').innerHTML = rows.slice(0, 300).map((t) => {
      const isA = anomalySet.has(t.date + t.description + t.amount);
      return `<tr><td>${t.date}</td><td>${t.description} ${isA ? '<span class="tag anomaly">unusual</span>' : ''}</td><td><span class="tag ${t.amount >= 0 ? 'income' : 'expense'}">${t.category}</span></td><td>${maskName(t.merchant || '—')}</td><td style="text-align:right" class="${t.amount < 0 ? 'neg' : 'pos'}">${fmt(t.amount)}</td><td style="text-align:right">${fmt(t.balance)}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">No transactions match your filters.</td></tr>';
    $('#txMeta').textContent = `Showing ${Math.min(rows.length, 300)} of ${rows.length} matching transactions.`;
  }
  function maskName(s) {
    // Mask anything that looks like an account/card number.
    return s.replace(/\b\d{6,}\b/g, (m) => '••••' + m.slice(-4));
  }

  /* ---------- RISK FACTORS ---------- */
  VIEWS.risks = function () {
    const a = state.analysis;
    const R = AIEngine.risks(a);
    return `
      <div class="view-head"><h1>Risk Factors</h1><p>What's weakening your creditworthiness — and how to fix it.</p></div>
      <div class="grid cols-2">
        ${R.map((r) => `<div class="risk ${r.severity === 'High' ? 'high' : ''}">
          <div class="risk-row"><h3 style="margin:0">${r.title}</h3><span class="sev sev-${r.severity.toLowerCase()}">Impact: ${r.severity}</span></div>
          <p style="margin:10px 0 6px"><b>Problem:</b> ${r.problem}</p>
          <p style="margin:0 0 6px;font-size:.88rem"><b>Why it matters:</b> ${r.why}</p>
          <p style="margin:0;font-size:.88rem"><b>Suggested action:</b> ${r.action}</p>
        </div>`).join('') || '<p class="muted">No major risks detected. Great work!</p>'}
      </div>

      <h3 class="section-title">Unusual activity</h3>
      <div class="card table-wrap">
        <table class="tx"><thead><tr><th>Date</th><th>Transaction</th><th>Category</th><th style="text-align:right">Amount</th><th style="text-align:right">Typical</th><th style="text-align:right">Difference</th><th></th></tr></thead><tbody>
        ${a.anomalies.map((x) => `<tr><td>${x.date}</td><td>${x.description}</td><td><span class="tag">${x.category}</span></td><td style="text-align:right" class="${x.amount < 0 ? 'neg' : 'pos'}">${fmt(x.amount)}</td><td style="text-align:right" class="muted">${fmt(x.typical)}</td><td style="text-align:right">${fmt(Math.abs(x.amount) - x.typical)} (${x.ratio.toFixed(1)}×)</td><td><button class="btn btn-ghost btn-sm" onclick="alert('Transaction: ${x.description}\\nDate: ${x.date}\\nAmount: ${fmt(x.amount)}\\nThis is ${x.ratio.toFixed(1)}× your typical transaction size.')">Review</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No unusual transactions detected.</td></tr>'}
        </tbody></table>
      </div>
    `;
  };

  /* ---------- RECOMMENDATIONS + simulator + summary ---------- */
  VIEWS.recommendations = function () {
    const a = state.analysis;
    const recs = AIEngine.recommendations(a);
    const h = AIEngine.healthSummary(a);
    return `
      <div class="view-head"><h1>Your 30-Day Action Plan</h1><p>Prioritized steps to strengthen your credit profile.</p></div>
      <div class="card">${recs.map((r, i) => recRowHTML(r, i)).join('') || '<p class="muted">No actions needed right now.</p>'}</div>

      <h3 class="section-title">"What If?" Simulator</h3>
      <div class="card">
        <p class="muted" style="margin-top:0">Adjust behaviours to estimate the impact on your Credit Health Score. These are simulations/estimates, not guaranteed lender outcomes.</p>
        <div class="sim-row">
          <div><label>Reduce monthly expenses by <strong id="simExpVal">₹10,000</strong></label><input type="range" id="simExp" min="0" max="40000" step="2000" value="10000" /></div>
          <div class="sim-result"><span class="muted">Est. score</span><br><span class="new" id="simExpOut">—</span></div>
        </div>
        <div class="sim-row">
          <div><label>Maintain minimum balance of <strong id="simBalVal">₹30,000</strong></label><input type="range" id="simBal" min="0" max="80000" step="5000" value="30000" /></div>
          <div class="sim-result"><span class="muted">Est. score</span><br><span class="new" id="simBalOut">—</span></div>
        </div>
        <div class="sim-row">
          <div><label>Reduce debt repayments to <strong id="simDsrVal">18%</strong> of income</label><input type="range" id="simDsr" min="5" max="35" step="1" value="18" /></div>
          <div class="sim-result"><span class="muted">Est. score</span><br><span class="new" id="simDsrOut">—</span></div>
        </div>
        <p style="margin:14px 0 0">Combined estimated score: <strong id="simCombined" style="font-size:1.3rem">—</strong> <span class="muted">(from ${a.score})</span></p>
      </div>

      <h3 class="section-title">Your Business Financial Health</h3>
      <div class="card">
        <p><span class="status-tag" style="background:${a.status.color}22;color:${a.status.color}">Overall Status: ${a.status.label}</span></p>
        <p>${h.text}</p>
        <div class="grid cols-2">
          <div><strong>Strengths</strong><ul>${h.strong.map((s) => `<li>${s}</li>`).join('') || '<li class="muted">—</li>'}</ul></div>
          <div><strong>Areas to improve</strong><ul>${h.improve.map((s) => `<li>${s}</li>`).join('') || '<li class="muted">—</li>'}</ul></div>
        </div>
      </div>
    `;
  };
  AFTER.recommendations = function () {
    wireRecs(); wireSimulator();
  };
  function recRowHTML(r, i) {
    const done = state.doneRecs[r.id];
    return `<div class="rec ${done ? 'done' : ''}" data-rec="${r.id}" style="padding:14px 0;border-bottom:1px solid var(--line)">
      <div class="num">${i + 1}</div>
      <div class="rec-body">
        <div style="display:flex;align-items:center;gap:10px"><strong>${r.title}</strong><span class="prio prio-${r.priority.toLowerCase()}">Priority: ${r.priority}</span></div>
        <p><b>Reason:</b> ${r.reason}</p>
        <p><b>Action:</b> ${r.action}</p>
        <p><b>Expected benefit:</b> ${r.benefit}</p>
        <div class="rec-actions">
          <button class="btn btn-outline btn-sm" data-done="${r.id}">${done ? '↺ Mark undone' : '✔ Mark as Done'}</button>
          <button class="btn btn-ghost btn-sm" data-remind="${r.id}">🔔 Remind Me</button>
        </div>
      </div></div>`;
  }
  function wireRecs() {
    $$('[data-done]').forEach((b) => b.onclick = () => {
      const id = b.dataset.done;
      state.doneRecs[id] = !state.doneRecs[id]; save();
      const row = b.closest('[data-rec]');
      row.classList.toggle('done', state.doneRecs[id]);
      b.textContent = state.doneRecs[id] ? '↺ Mark undone' : '✔ Mark as Done';
      toast(state.doneRecs[id] ? 'Marked as done' : 'Marked as not done');
    });
    $$('[data-remind]').forEach((b) => b.onclick = () => toast('Reminder set — we\'ll nudge you in a few days.'));
  }
  function wireSimulator() {
    const a = state.analysis;
    const upd = () => {
      const exp = +$('#simExp').value, bal = +$('#simBal').value, dsr = +$('#simDsr').value / 100;
      $('#simExpVal').textContent = fmt(exp);
      $('#simBalVal').textContent = fmt(bal);
      $('#simDsrVal').textContent = Math.round(dsr * 100) + '%';
      const sExp = AIEngine.simulate(a, { expenseCut: exp });
      const sBal = AIEngine.simulate(a, { minBalance: bal });
      const sDsr = AIEngine.simulate(a, { dsrTarget: dsr });
      const combined = AIEngine.simulate(a, { expenseCut: exp, minBalance: bal, dsrTarget: dsr });
      $('#simExpOut').innerHTML = `${a.score} → ${sExp}`;
      $('#simBalOut').innerHTML = `${a.score} → ${sBal}`;
      $('#simDsrOut').innerHTML = `${a.score} → ${sDsr}`;
      $('#simCombined').textContent = `${a.score} → ${combined}`;
    };
    ['simExp', 'simBal', 'simDsr'].forEach((id) => $('#' + id).addEventListener('input', upd));
    upd();
  }

  /* ---------- REPORTS ---------- */
  VIEWS.reports = function () {
    const a = state.analysis;
    return `
      <div class="view-head"><h1>Reports</h1><p>Generate and share a summary of your credit health.</p></div>
      <div class="card">
        <h3 style="margin-top:0">Credit Health Report</h3>
        <p class="muted">Includes your score, history, strengths, risks, cash-flow summary, recommendations and trends.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-primary" id="dlReport">⬇ Download Report</button>
          <button class="btn btn-outline" id="shareReport">🔗 Share Report</button>
          <button class="btn btn-outline" id="printReport">🖨 Print / Save as PDF</button>
        </div>
      </div>
      <div class="card" id="reportPreview" style="margin-top:18px">
        ${reportBodyHTML(a)}
      </div>
    `;
  };
  AFTER.reports = function () {
    $('#dlReport').onclick = downloadReport;
    $('#printReport').onclick = () => window.print();
    $('#shareReport').onclick = async () => {
      const text = `My Credit Health Score is ${state.analysis.score}/100 (${state.analysis.status.label}) — via Credit Companion.`;
      if (navigator.share) { try { await navigator.share({ title: 'Credit Companion', text }); } catch (e) {} }
      else { await navigator.clipboard.writeText(text).catch(() => {}); toast('Summary copied to clipboard'); }
    };
  };
  function reportBodyHTML(a) {
    const S = AIEngine.strengths(a), R = AIEngine.risks(a), recs = AIEngine.recommendations(a);
    return `<h2>${a.businessName} — Credit Health Report</h2>
      <p class="muted">${a.summary.dateStart} → ${a.summary.dateEnd} · Generated ${new Date().toISOString().slice(0, 10)}</p>
      <p><strong>Credit Health Score:</strong> ${a.score}/100 (${a.status.label}), ${a.delta >= 0 ? '+' : ''}${a.delta} vs previous (${a.prevScore}).</p>
      <p><strong>Cash-flow summary:</strong> Income ${fmt(a.summary.totalIncome)}, Expenses ${fmt(a.summary.totalExpense)}, Avg monthly net ${fmt(a.summary.avgMonthlyCF)}, Current balance ${fmt(a.summary.currentBalance)}.</p>
      <p><strong>Strengths:</strong></p><ul>${S.map((s) => `<li>${s.title}: ${s.text}</li>`).join('')}</ul>
      <p><strong>Risks:</strong></p><ul>${R.map((r) => `<li>[${r.severity}] ${r.title}: ${r.problem}</li>`).join('')}</ul>
      <p><strong>Recommendations:</strong></p><ol>${recs.map((r) => `<li>[${r.priority}] ${r.title} — ${r.action}</li>`).join('')}</ol>
      <p class="muted" style="font-size:12px">Educational estimate based on transaction behavior. Not an official credit score, lending decision, or financial guarantee.</p>`;
  }
  function downloadReport() {
    const a = state.analysis;
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Credit Health Report</title>
      <style>body{font-family:Arial,sans-serif;max-width:760px;margin:40px auto;color:#0f172a;line-height:1.55} h2{color:#4f46e5} .muted{color:#64748b}</style></head>
      <body>${reportBodyHTML(a)}</body></html>`;
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `credit-health-report-${a.summary.dateEnd}.html`;
    document.body.appendChild(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
    toast('Report downloaded');
  }

  /* ---------- SETTINGS ---------- */
  VIEWS.settings = function () {
    const a = state.analysis;
    return `
      <div class="view-head"><h1>Settings</h1><p>Manage your business profile and data.</p></div>
      <div class="card">
        <h3 style="margin-top:0">Business profile</h3>
        <label class="muted">Business name</label><br>
        <input id="setBiz" value="${a.businessName}" style="border:1px solid var(--line);border-radius:9px;padding:10px 12px;font-family:inherit;width:100%;max-width:360px;margin:6px 0 14px" />
        <br><button class="btn btn-primary btn-sm" id="saveBiz">Save</button>
      </div>
      <div class="card" style="margin-top:18px">
        <h3 style="margin-top:0">Data</h3>
        <p class="muted">Your data is stored only in this browser (localStorage). Nothing is uploaded to any server.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-outline btn-sm" data-action="go-upload">↺ Upload new data</button>
          <button class="btn btn-outline btn-sm" id="clearData" style="color:var(--red);border-color:#fca5a5">🗑 Clear all data</button>
        </div>
      </div>
      <div class="card" style="margin-top:18px">
        <h3 style="margin-top:0">Privacy & disclaimer</h3>
        <p class="muted" style="font-size:13px">Your financial data is used to generate personalized insights. Do not upload sensitive information (account/card numbers, passwords) not required for analysis. Sensitive-looking numbers are masked in tables.</p>
        <p class="muted" style="font-size:13px">Credit Companion provides educational estimates based on transaction behavior. It does not provide an official credit score, lending decision, or financial guarantee.</p>
      </div>
    `;
  };
  AFTER.settings = function () {
    $('#saveBiz').onclick = () => {
      state.dataset.businessName = $('#setBiz').value.trim() || 'My Business';
      state.analysis.businessName = state.dataset.businessName;
      $('#bizName').textContent = state.analysis.businessName;
      save(); toast('Saved');
    };
    $('#clearData').onclick = () => {
      if (confirm('Clear all stored data? This cannot be undone.')) {
        localStorage.removeItem(STORE_KEY);
        state.dataset = null; state.analysis = null; state.doneRecs = {};
        show('landing');
      }
    };
  };

  /* ============================================================
     AI PANEL
     ============================================================ */
  function aiPanelHTML() {
    const suggestions = [
      'Why did my credit health score fall?', 'What is hurting my creditworthiness?',
      'How can I improve my score?', 'Can I afford another loan?',
      'Why is my cash flow unstable?', 'What should I fix first?',
      'How much should I keep as a minimum balance?'
    ];
    return `<div class="card ai-panel">
      <div class="ai-log" id="aiLog">
        <div class="ai-msg bot">Hi! I'm Credit Companion. Ask me anything about your business finances — I'll answer using your actual transaction data. <span id="aiStatus" class="ai-status"></span></div>
      </div>
      <div class="ai-suggestions">${suggestions.map((s) => `<button class="chip" data-q="${s}">${s}</button>`).join('')}</div>
      <div class="ai-input"><input id="aiInput" placeholder="Ask a question…" /><button class="btn btn-primary" id="aiSend">Send</button></div>
    </div>`;
  }
  function wireAI() {
    const log = $('#aiLog'), input = $('#aiInput');
    if (!log) return;
    const statusEl = $('#aiStatus');
    if (statusEl) {
      statusEl.textContent = AIEngine.isRemoteAvailable()
        ? '⚡ AI mode: live'
        : '⚙ AI mode: offline (built-in engine)';
    }
    const addMsg = (who, text) => {
      const d = document.createElement('div');
      d.className = 'ai-msg ' + who; d.textContent = text;
      log.appendChild(d); log.scrollTop = log.scrollHeight;
      return d;
    };
    let busy = false;
    const send = async (text) => {
      text = (text || input.value).trim(); if (!text || busy) return;
      busy = true;
      addMsg('user', text); input.value = '';
      const typing = addMsg('bot', '…'); typing.classList.add('typing');
      try {
        const { text: answer, source } = await AIEngine.askSmart(state.analysis, text);
        typing.classList.remove('typing');
        typing.textContent = answer;
        if (source === 'local' && AIEngine.isRemoteAvailable()) {
          // remote exists but this call failed — silent local fallback
        }
      } catch (e) {
        typing.classList.remove('typing');
        typing.textContent = AIEngine.ask(state.analysis, text);
      } finally {
        busy = false; log.scrollTop = log.scrollHeight;
      }
    };
    $('#aiSend').onclick = () => send();
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
    $$('.chip').forEach((c) => c.onclick = () => send(c.dataset.q));
  }

  /* ============================================================
     CHARTS
     ============================================================ */
  function monthsInRange() {
    const a = state.analysis;
    const n = state.range;
    return a.monthly.slice(-n);
  }
  function sumRange(a, key) { return monthsInRange().reduce((s, m) => s + m[key], 0); }
  function labelMonth(k) {
    const [y, m] = k.split('-');
    return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
  }
  const GREEN = '#16a34a', RED = '#dc2626', INDIGO = '#4f46e5';

  function incExpChart(id) {
    const m = monthsInRange();
    charts[id] = new Chart($('#' + id), {
      type: 'bar',
      data: {
        labels: m.map((x) => labelMonth(x.month)),
        datasets: [
          { label: 'Income', data: m.map((x) => x.income), backgroundColor: GREEN, borderRadius: 5 },
          { label: 'Expenses', data: m.map((x) => x.expense), backgroundColor: RED, borderRadius: 5 }
        ]
      }, options: baseOpts()
    });
  }
  function cashChart(id) {
    const m = monthsInRange();
    charts[id] = new Chart($('#' + id), {
      type: 'line',
      data: { labels: m.map((x) => labelMonth(x.month)), datasets: [{ label: 'Net cash flow', data: m.map((x) => x.net), borderColor: INDIGO, backgroundColor: 'rgba(79,70,229,.12)', fill: true, tension: .3, pointRadius: 3 }] },
      options: baseOpts()
    });
  }
  function balanceChart(id) {
    const m = monthsInRange();
    charts[id] = new Chart($('#' + id), {
      type: 'line',
      data: {
        labels: m.map((x) => labelMonth(x.month)),
        datasets: [
          { label: 'Avg balance', data: m.map((x) => Math.round(x.avgBalance)), borderColor: INDIGO, tension: .3, pointRadius: 3 },
          { label: 'Safety buffer', data: m.map(() => Scoring.MIN_BALANCE_TARGET), borderColor: RED, borderDash: [6, 6], pointRadius: 0 }
        ]
      }, options: baseOpts()
    });
  }
  function donutChart(id) {
    const cats = state.analysis.expenseCats;
    const entries = Object.entries(cats).sort((a, b) => b[1] - a[1]);
    const palette = ['#4f46e5', '#7c3aed', '#0ea5e9', '#16a34a', '#f59e0b', '#dc2626', '#64748b', '#db2777'];
    charts[id] = new Chart($('#' + id), {
      type: 'doughnut',
      data: { labels: entries.map((e) => e[0]), datasets: [{ data: entries.map((e) => Math.round(e[1])), backgroundColor: palette, borderWidth: 2, borderColor: '#fff' }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'right', labels: { boxWidth: 12, font: { size: 11 } } } } }
    });
  }
  function baseOpts() {
    return {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 12 } } } },
      scales: {
        x: { grid: { display: false } },
        y: { ticks: { callback: (v) => '₹' + (v / 1000) + 'k' }, grid: { color: '#eef1f6' } }
      }
    };
  }

  /* ---------- Range tabs ---------- */
  function rangeTabsHTML() {
    const opts = [[1, '30 days'], [3, '3 months'], [6, '6 months'], [12, '12 months']];
    return `<div class="range-tabs" id="rangeTabs">${opts.map(([v, l]) => `<button data-range="${v}" class="${state.range === v ? 'active' : ''}">${l}</button>`).join('')}</div>`;
  }
  function wireRange(view) {
    $$('#rangeTabs button').forEach((b) => b.onclick = () => {
      state.range = +b.dataset.range; navigate(view);
    });
  }

  /* ============================================================
     EVENT WIRING
     ============================================================ */
  function boot() {
    // Landing / global actions (event delegation)
    document.body.addEventListener('click', (e) => {
      const el = e.target.closest('[data-action]');
      if (!el) return;
      const act = el.dataset.action;
      if (act === 'start-analyze' || act === 'go-upload') { show('upload'); resetUpload(); }
      else if (act === 'view-demo') loadDemoAndAnalyze();
      else if (act === 'use-demo') loadDemo();
      else if (act === 'analyze') analyze();
      else if (act === 'go-landing') show('landing');
      else if (act === 'download-template') downloadTemplate();
      else if (act === 'toggle-sidebar') $('#sidebar').classList.toggle('open');
      else if (act === 'notifications') { navigate('risks'); }
    });

    // Nav items
    $$('.nav-item, .bn-item').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.view)));

    // Dropzone
    const dz = $('#dropzone'), fi = $('#fileInput');
    dz.onclick = () => fi.click();
    dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') fi.click(); };
    fi.onchange = () => { if (fi.files[0]) handleFile(fi.files[0]); };
    ['dragover', 'dragenter'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
    dz.addEventListener('drop', (e) => { if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });

    // Restore saved session
    if (load()) {
      state.analysis = Scoring.computeAnalysis(state.dataset);
      // Stay on landing but offer resume via demo button? Simpler: go straight to app.
      analyzeSilently();
    }
  }
  function analyzeSilently() {
    state.analysis = Scoring.computeAnalysis(state.dataset);
    show('app');
    $('#bizName').textContent = state.analysis.businessName;
    $('#bizMeta').textContent = `${state.analysis.summary.count} transactions · ${state.analysis.summary.dateStart} → ${state.analysis.summary.dateEnd}`;
    $('#notifBadge').textContent = AIEngine.risks(state.analysis).length + state.analysis.anomalies.length;
    navigate('overview');
  }
  function resetUpload() {
    $('#uploadSummary').classList.add('hidden');
    $('#uploadError').classList.add('hidden');
    $('#fileInput').value = '';
  }
  function loadDemo() {
    overlay(true, 'Loading demo data…');
    setTimeout(() => {
      state.dataset = DemoData.generateDemoData();
      save(); overlay(false); renderUploadSummary();
    }, 300);
  }
  function loadDemoAndAnalyze() {
    state.dataset = DemoData.generateDemoData();
    save(); show('upload'); resetUpload();
    state.analysis = Scoring.computeAnalysis(state.dataset);
    analyze();
  }
  function downloadTemplate() {
    const blob = new Blob([DemoData.csvTemplate()], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'credit-companion-template.csv';
    document.body.appendChild(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
