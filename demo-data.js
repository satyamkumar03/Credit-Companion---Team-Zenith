/* ============================================================
   Demo data generator — Sharma Retail Store
   Produces ~12 months of realistic small-business transactions.
   Designed to yield a "Good but improvable" profile:
   - Consistent revenue
   - Positive cash flow most months
   - BUT rising expense volatility + occasional low balances + debt pressure
   ============================================================ */
(function (global) {
  'use strict';

  // Deterministic PRNG so the demo is stable between reloads.
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fmtDate(d) {
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function generateDemoData() {
    const rand = mulberry32(20240815);
    const tx = [];
    const today = new Date(2026, 7, 15); // Aug 15, 2026 (matches app date)
    const start = new Date(today.getFullYear(), today.getMonth() - 11, 1);

    let balance = 120000;
    const push = (date, description, category, type, amount, merchant) => {
      // amount: positive for income, negative for expense
      balance += amount;
      tx.push({
        date: fmtDate(date),
        description,
        category,
        type: amount >= 0 ? 'Income' : 'Expense',
        subtype: type,
        amount: Math.round(amount),
        balance: Math.round(balance),
        merchant
      });
    };

    const customers = ['Walk-in Sales', 'Wholesale Order', 'Online Store', 'Corporate Client', 'Repeat Customer'];
    const suppliers = ['Metro Wholesale', 'Gupta Distributors', 'PrimeGoods Ltd', 'CityMart Supply'];

    for (let m = 0; m < 12; m++) {
      const monthDate = new Date(start.getFullYear(), start.getMonth() + m, 1);
      const y = monthDate.getFullYear(), mo = monthDate.getMonth();
      const daysInMonth = new Date(y, mo + 1, 0).getDate();

      // Revenue trends slightly up but with growing volatility in later months
      const growth = 1 + m * 0.012;
      const volatility = m >= 8 ? 0.35 : 0.15; // later months more erratic
      const monthlyBase = 340000 * growth;

      // ---- Customer payments (income), spread through month ----
      const numSales = 16 + Math.floor(rand() * 8);
      for (let s = 0; s < numSales; s++) {
        const day = 1 + Math.floor(rand() * daysInMonth);
        const swing = 1 + (rand() - 0.5) * 2 * volatility;
        const amt = (monthlyBase / numSales) * swing;
        push(new Date(y, mo, day), 'Customer payment', 'Sales Revenue', 'Sales',
          Math.max(1500, amt), customers[Math.floor(rand() * customers.length)]);
      }

      // ---- Recurring: Rent (1st) ----
      push(new Date(y, mo, 2), 'Shop rent', 'Rent', 'Recurring', -35000, 'Skyline Properties');

      // ---- Recurring: Salaries (usually last working day; occasionally late) ----
      const salaryLate = (m === 6 || m === 9); // two late payments -> payment consistency dip
      push(new Date(y, mo, salaryLate ? 6 : daysInMonth - 1),
        'Staff salaries', 'Payroll', 'Recurring', -62000, 'Payroll');

      // ---- Recurring: Utilities ----
      push(new Date(y, mo, 8), 'Electricity & water', 'Utilities', 'Recurring', -(8500 + rand() * 3000), 'State Utilities');
      push(new Date(y, mo, 12), 'Internet & phone', 'Utilities', 'Recurring', -2200, 'Airtel Biz');

      // ---- Recurring: Loan repayment (debt pressure) ----
      const loanLate = (m === 9);
      push(new Date(y, mo, loanLate ? 22 : 15), 'Business loan EMI', 'Loan Payments', 'Recurring', -48000, 'HDFC Bank');

      // ---- Inventory purchases (main expense, volatile) ----
      const invCount = 2 + Math.floor(rand() * 2);
      for (let i = 0; i < invCount; i++) {
        const day = 3 + Math.floor(rand() * (daysInMonth - 4));
        const base = 42000 * growth;
        const swing = 1 + (rand() - 0.5) * 2 * volatility;
        push(new Date(y, mo, day), 'Inventory purchase', 'Inventory', 'Supplier',
          -Math.max(12000, base * swing), suppliers[Math.floor(rand() * suppliers.length)]);
      }

      // ---- Marketing (grows in later months) ----
      const mkt = m >= 8 ? 18000 + rand() * 8000 : 6000 + rand() * 3000;
      push(new Date(y, mo, 10), 'Marketing & ads', 'Marketing', 'Discretionary', -mkt, 'Meta Ads');

      // ---- Taxes (quarterly) ----
      if (m % 3 === 2) {
        push(new Date(y, mo, 20), 'GST payment', 'Taxes', 'Tax', -(28000 + rand() * 6000), 'GST Portal');
      }

      // ---- Miscellaneous / discretionary ----
      const misc = 2 + Math.floor(rand() * 3);
      for (let x = 0; x < misc; x++) {
        const day = 1 + Math.floor(rand() * daysInMonth);
        push(new Date(y, mo, day), 'Miscellaneous expense', 'Other', 'Discretionary',
          -(1500 + rand() * 4500), 'Various');
      }

      // ---- Owner's drawings (keeps balance realistic, creates some dips) ----
      const draw = 52000 + (m >= 8 ? 8000 : 0) + rand() * 6000;
      push(new Date(y, mo, Math.min(daysInMonth, 26)), "Owner's drawings", 'Other', 'Owner', -draw, 'Self');

      // ---- Anomaly: one big unusual expense in month 10 ----
      if (m === 10) {
        push(new Date(y, mo, 18), 'Equipment repair (urgent)', 'Other', 'Unusual', -75000, 'CoolTech Services');
      }
      // ---- Anomaly: large one-off wholesale income in month 4 ----
      if (m === 4) {
        push(new Date(y, mo, 14), 'Large wholesale order', 'Sales Revenue', 'Sales', 185000, 'BulkBuy Traders');
      }
    }

    // Sort chronologically and recompute running balance cleanly
    tx.sort((a, b) => a.date.localeCompare(b.date));
    let run = 120000;
    for (const t of tx) { run += t.amount; t.balance = Math.round(run); }

    return {
      businessName: 'Sharma Retail Store',
      transactions: tx
    };
  }

  function csvTemplate() {
    return 'Date,Description,Transaction Type,Category,Amount,Balance,Merchant,Income/Expense\n' +
      '2026-01-02,Shop rent,Recurring,Rent,-35000,120000,Skyline Properties,Expense\n' +
      '2026-01-05,Customer payment,Sales,Sales Revenue,14500,134500,Walk-in Sales,Income\n' +
      '2026-01-08,Electricity & water,Recurring,Utilities,-9200,125300,State Utilities,Expense\n';
  }

  global.DemoData = { generateDemoData, csvTemplate };
})(window);
