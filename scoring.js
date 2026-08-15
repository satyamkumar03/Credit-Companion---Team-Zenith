/* ============================================================
   Scoring & Metrics Engine
   Transparent, weighted Credit Health Score (0–100) from
   transaction history. NOT an official credit bureau score.
   ============================================================ */
(function (global) {
  'use strict';

  const CURRENCY = '₹';
  const fmt = (n) => CURRENCY + Math.round(n).toLocaleString('en-IN');
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

  const WEIGHTS = {
    paymentReliability: 0.20,
    cashFlowStability: 0.20,
    incomeConsistency: 0.15,
    balanceStability: 0.15,
    debtManagement: 0.15,
    expenseManagement: 0.15
  };

  const MIN_BALANCE_TARGET = 25000; // preferred safety buffer

  function monthKey(dateStr) { return dateStr.slice(0, 7); }

  function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
  function std(a) {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
  }
  function coeffVar(a) { const m = mean(a); return m === 0 ? 0 : std(a) / Math.abs(m); }

  /* Group transactions into month buckets with aggregates */
  function buildMonthly(tx) {
    const map = new Map();
    for (const t of tx) {
      const k = monthKey(t.date);
      if (!map.has(k)) map.set(k, { month: k, income: 0, expense: 0, balances: [], loan: 0, count: 0, byCat: {} });
      const b = map.get(k);
      if (t.amount >= 0) b.income += t.amount; else b.expense += -t.amount;
      b.balances.push(t.balance);
      b.count++;
      if (t.category === 'Loan Payments') b.loan += -t.amount;
      const cat = t.category || 'Other';
      b.byCat[cat] = (b.byCat[cat] || 0) + Math.abs(t.amount);
    }
    const arr = [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
    for (const b of arr) {
      b.net = b.income - b.expense;
      b.minBalance = b.balances.length ? Math.min(...b.balances) : 0;
      b.avgBalance = mean(b.balances);
      b.endBalance = b.balances.length ? b.balances[b.balances.length - 1] : 0;
    }
    return arr;
  }

  /* Detect recurring payment groups & measure day-of-month consistency */
  function paymentConsistency(tx) {
    const groups = {};
    for (const t of tx) {
      if (t.amount >= 0) continue;
      const key = (t.description || '') + '|' + (t.category || '');
      (groups[key] = groups[key] || []).push(t);
    }
    let recurring = 0, lateEvents = 0, totalRecurring = 0;
    for (const key in groups) {
      const g = groups[key];
      if (g.length < 3) continue; // treat as recurring only if >=3 occurrences
      recurring++;
      const days = g.map((t) => new Date(t.date).getDate());
      const m = mean(days);
      totalRecurring += g.length;
      for (const d of days) if (Math.abs(d - m) > 7) lateEvents++;
    }
    const consistency = totalRecurring ? clamp(1 - lateEvents / totalRecurring, 0, 1) : 1;
    return { recurringGroups: recurring, lateEvents, consistency };
  }

  /* Anomaly detection: transactions far from typical magnitude */
  function detectAnomalies(tx) {
    const amounts = tx.map((t) => Math.abs(t.amount));
    const m = mean(amounts), sd = std(amounts);
    const typical = m;
    const anomalies = [];
    for (const t of tx) {
      const a = Math.abs(t.amount);
      const z = sd ? (a - m) / sd : 0;
      const ratio = typical ? a / typical : 1;
      if (z > 2.6 && ratio > 2.2) {
        anomalies.push({ ...t, ratio, typical, diff: a - typical });
      }
    }
    return anomalies.sort((x, y) => Math.abs(y.amount) - Math.abs(x.amount)).slice(0, 8);
  }

  /* Category totals across whole dataset (for donut) */
  function expenseByCategory(tx) {
    const map = {};
    for (const t of tx) if (t.amount < 0) {
      const c = t.category || 'Other';
      map[c] = (map[c] || 0) + -t.amount;
    }
    return map;
  }
  function incomeBySource(tx) {
    const map = {};
    for (const t of tx) if (t.amount > 0) {
      const c = t.merchant || t.description || 'Other';
      map[c] = (map[c] || 0) + t.amount;
    }
    return Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 6);
  }

  /* ---------- Factor sub-scores (0–100) ---------- */
  function computeFactors(monthly, pc) {
    const incomes = monthly.map((m) => m.income);
    const expenses = monthly.map((m) => m.expense);
    const nets = monthly.map((m) => m.net);
    const avgBalances = monthly.map((m) => m.avgBalance);
    const minBalances = monthly.map((m) => m.minBalance);
    const totalInflow = incomes.reduce((a, b) => a + b, 0);
    const totalLoan = monthly.reduce((a, b) => a + b.loan, 0);

    // Payment reliability
    const paymentReliability = Math.round(pc.consistency * 100);

    // Cash flow stability: positive months + low net volatility
    const posMonths = nets.filter((n) => n > 0).length;
    const posShare = nets.length ? posMonths / nets.length : 0;
    const netCV = coeffVar(nets);
    const cashFlowStability = Math.round(clamp(posShare * 70 + (1 - clamp(netCV / 1.2, 0, 1)) * 30, 0, 100));

    // Income consistency: lower CV = better
    const incCV = coeffVar(incomes);
    const incomeConsistency = Math.round(clamp((1 - clamp(incCV / 0.6, 0, 1)) * 100, 0, 100));

    // Balance stability: avg above target + few low/negative months
    const lowMonths = minBalances.filter((b) => b < MIN_BALANCE_TARGET).length;
    const negMonths = minBalances.filter((b) => b < 0).length;
    const avgBalScore = clamp(mean(avgBalances) / (MIN_BALANCE_TARGET * 3), 0, 1);
    const balanceStability = Math.round(clamp(
      avgBalScore * 60 + (1 - lowMonths / monthly.length) * 25 + (1 - negMonths / monthly.length) * 15, 0, 100));

    // Debt management: debt-service ratio (loan / inflow), lower is better
    const dsr = totalInflow ? totalLoan / totalInflow : 0;
    const debtManagement = Math.round(clamp((1 - clamp(dsr / 0.35, 0, 1)) * 100, 0, 100));

    // Expense management: expense volatility + expense/income ratio
    const expCV = coeffVar(expenses);
    const expRatio = totalInflow ? expenses.reduce((a, b) => a + b, 0) / totalInflow : 1;
    const expenseManagement = Math.round(clamp(
      (1 - clamp(expCV / 0.5, 0, 1)) * 55 + (1 - clamp((expRatio - 0.6) / 0.5, 0, 1)) * 45, 0, 100));

    return {
      paymentReliability, cashFlowStability, incomeConsistency,
      balanceStability, debtManagement, expenseManagement,
      _raw: { dsr, incCV, expCV, netCV, expRatio, posShare, lowMonths, negMonths, totalLoan, totalInflow }
    };
  }

  function overallScore(factors) {
    let s = 0;
    for (const k in WEIGHTS) s += factors[k] * WEIGHTS[k];
    return Math.round(clamp(s, 0, 100));
  }

  function statusFor(score) {
    if (score >= 80) return { label: 'Excellent', color: '#16a34a' };
    if (score >= 65) return { label: 'Good', color: '#16a34a' };
    if (score >= 50) return { label: 'Fair', color: '#f59e0b' };
    return { label: 'Needs Attention', color: '#dc2626' };
  }

  /* Previous score = score computed on all-but-last-month, for trend */
  function computeAnalysis(dataset) {
    const tx = [...dataset.transactions].sort((a, b) => a.date.localeCompare(b.date));
    const monthly = buildMonthly(tx);
    const pc = paymentConsistency(tx);
    const factors = computeFactors(monthly, pc);
    const score = overallScore(factors);

    // Previous score: recompute excluding the latest month
    let prevScore = score;
    if (monthly.length > 2) {
      const lastMonth = monthly[monthly.length - 1].month;
      const prevTx = tx.filter((t) => monthKey(t.date) !== lastMonth);
      const pm = buildMonthly(prevTx);
      const ppc = paymentConsistency(prevTx);
      prevScore = overallScore(computeFactors(pm, ppc));
    }

    const totalIncome = tx.filter((t) => t.amount > 0).reduce((a, b) => a + b.amount, 0);
    const totalExpense = tx.filter((t) => t.amount < 0).reduce((a, b) => a - b.amount, 0);
    const currentBalance = tx.length ? tx[tx.length - 1].balance : 0;
    const avgMonthlyCF = monthly.length ? mean(monthly.map((m) => m.net)) : 0;

    const anomalies = detectAnomalies(tx);
    const expenseCats = expenseByCategory(tx);
    const incomeSources = incomeBySource(tx);

    return {
      businessName: dataset.businessName || 'My Business',
      transactions: tx,
      monthly, factors, pc, anomalies, expenseCats, incomeSources,
      score, prevScore, delta: score - prevScore,
      status: statusFor(score),
      summary: {
        count: tx.length,
        dateStart: tx[0] ? tx[0].date : '—',
        dateEnd: tx[tx.length - 1] ? tx[tx.length - 1].date : '—',
        totalIncome, totalExpense, avgMonthlyCF, currentBalance
      },
      weights: WEIGHTS,
      minBalanceTarget: MIN_BALANCE_TARGET
    };
  }

  global.Scoring = {
    computeAnalysis, buildMonthly, detectAnomalies,
    fmt, WEIGHTS, MIN_BALANCE_TARGET, statusFor,
    factorMeta: {
      paymentReliability: { label: 'Payment Reliability', weight: 20 },
      cashFlowStability: { label: 'Cash Flow Stability', weight: 20 },
      incomeConsistency: { label: 'Income Consistency', weight: 15 },
      balanceStability: { label: 'Account Balance Stability', weight: 15 },
      debtManagement: { label: 'Debt / Obligation Management', weight: 15 },
      expenseManagement: { label: 'Expense Management', weight: 15 }
    }
  };
})(window);
