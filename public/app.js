const state = {
  accounts: [],
  categories: [],
  period: 'month',
  refDate: new Date().toISOString().slice(0, 10),
  entryType: 'expense',
  bucketFilter: '',
  nextCursor: null,
  dbReady: false,
  quotes: [],
  situatedCandidates: [],
  quoteIndex: 0,
  currentMood: 'general'
};

const MOOD_LABELS = {
  general: 'Daily Mindful Note',
  needs: 'Situated for: Needs',
  enjoyment: 'Situated for: Enjoyment',
  savings: 'Situated for: Savings',
  overspent: 'Situated for: Reset Mode'
};

const BUCKET_LABELS = {
  needs: 'Needs',
  enjoyment: 'Enjoyment',
  savings: 'Savings',
  other: 'Other Things',
  income: 'Income'
};

const WALLET_LABELS = {
  checking: 'Checking',
  savings: 'Savings',
  credit: 'Credit Card',
  cash: 'Cash'
};

function fmtMoney(val) {
  const n = Number(val || 0);
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `-$${abs}` : `$${abs}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.data = data;
    throw err;
  }
  return data;
}

function shiftRefDate(direction) {
  const d = new Date(`${state.refDate}T00:00:00Z`);
  if (state.period === 'day') {
    d.setUTCDate(d.getUTCDate() + direction);
  } else if (state.period === 'week') {
    d.setUTCDate(d.getUTCDate() + direction * 7);
  } else if (state.period === 'year') {
    d.setUTCFullYear(d.getUTCFullYear() + direction);
  } else {
    d.setUTCMonth(d.getUTCMonth() + direction);
  }
  state.refDate = d.toISOString().slice(0, 10);
}

function getElapsedDaysInRange(range) {
  const start = new Date(`${range.startDate}T00:00:00Z`);
  const end = new Date(`${range.endDate}T00:00:00Z`);
  const now = new Date();
  const cappedEnd = now < end ? now : end;
  const diffDays = Math.ceil((cappedEnd - start) / (1000 * 60 * 60 * 24));
  return Math.max(1, diffDays);
}

async function checkHealth() {
  const pill = document.getElementById('dbStatusPill');
  const pillText = document.getElementById('dbStatusText');
  const banner = document.getElementById('setupBanner');
  const setupTitle = document.getElementById('setupTitle');
  const setupMessage = document.getElementById('setupMessage');
  const setupCode = document.getElementById('setupCode');
  const btnInitDb = document.getElementById('btnInitDb');

  pill.className = 'status-pill status-checking';
  pillText.textContent = 'Connecting…';

  try {
    const data = await apiFetch('/api/health');
    if (data.mysqlConnected && data.tablesInitialized) {
      state.dbReady = true;
      pill.className = 'status-pill status-ok';
      pillText.textContent = `MySQL · ${data.database}`;
      banner.classList.add('hidden');
      await loadMeta();
      await refreshTracker();
    } else if (data.mysqlConnected && !data.tablesInitialized) {
      state.dbReady = false;
      pill.className = 'status-pill status-warn';
      pillText.textContent = 'Needs Setup';
      setupTitle.textContent = 'Set Up Your Expense Tables';
      setupMessage.textContent = `Connected to MySQL (${data.database}). Click below to create the tables and sample data.`;
      setupCode.textContent = 'npm run db:init';
      btnInitDb.classList.remove('hidden');
      banner.classList.remove('hidden');
    }
  } catch (err) {
    state.dbReady = false;
    const info = err.data || {};
    const cfg = info.config || { host: '127.0.0.1', port: 3306, user: 'root', database: 'expense_ledger' };
    pill.className = 'status-pill status-err';
    pillText.textContent = 'Offline';
    setupTitle.textContent = 'Connect Your MySQL Database';
    setupMessage.textContent = `Could not reach MySQL at ${cfg.host}:${cfg.port} (${info.error || err.message}). Start MySQL, check .env, and run:`;
    setupCode.textContent = 'npm run db:init';
    btnInitDb.classList.add('hidden');
    banner.classList.remove('hidden');
  }
}

async function loadMeta() {
  const data = await apiFetch('/api/meta');
  state.accounts = data.accounts;
  state.categories = data.categories;

  document.getElementById('entryAccount').innerHTML = state.accounts
    .map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${fmtMoney(a.current_balance)})</option>`)
    .join('');

  document.getElementById('editAccountSelect').innerHTML = state.accounts
    .map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`)
    .join('');

  document.getElementById('walletsStrip').innerHTML = state.accounts
    .map(
      (a) => `
      <button class="wallet-pill" type="button" data-edit-account="${a.id}" title="Click to edit ${escapeHtml(a.name)}">
        <div>
          <div class="wallet-name">${escapeHtml(a.name)}</div>
          <div class="wallet-type">${escapeHtml(WALLET_LABELS[a.account_type] || a.account_type)} · Start ${fmtMoney(a.initial_balance)}</div>
        </div>
        <div class="wallet-bal">${fmtMoney(a.current_balance)}</div>
      </button>`
    )
    .join('');

  syncAccountEditorFields();
  populateEntryCategories();
}

function syncAccountEditorFields() {
  const select = document.getElementById('editAccountSelect');
  const target = state.accounts.find((a) => String(a.id) === String(select.value)) || state.accounts[0];
  if (!target) return;
  select.value = String(target.id);
  document.getElementById('editAccountName').value = target.name;
  document.getElementById('editAccountBalance').value = Number(target.initial_balance || 0).toFixed(2);
}

function populateEntryCategories() {
  const select = document.getElementById('entryCategory');
  const filtered = state.categories.filter(
    (c) => c.kind === state.entryType && !c.name.startsWith('Transfer ')
  );
  select.innerHTML = filtered
    .map((c) => `<option value="${c.id}">${escapeHtml(BUCKET_LABELS[c.bucket] || c.bucket)} · ${escapeHtml(c.name)}</option>`)
    .join('');
}

function updateContentBoxes(range, summary, byCategory, pcts) {
  const income = Number(summary.money_in || 0);
  const spent = Number(summary.money_spent || 0);
  const saved = Number(summary.saved || 0);

  // 1. 50/30/20 Vibe Check
  const ruleTitle = document.getElementById('pulseRuleTitle');
  const ruleDesc = document.getElementById('pulseRuleDesc');
  if (income <= 0 && spent <= 0 && saved <= 0) {
    ruleTitle.textContent = 'Fresh Slate';
    ruleDesc.textContent = '50% Needs · 30% Enjoyment · 20% Savings. Log an entry to check your balance.';
  } else if (income > 0) {
    const saveRate = Math.round((saved / income) * 100);
    const needsRate = Math.round((Number(summary.needs_total || 0) / income) * 100);
    const enjoyRate = Math.round((Number(summary.enjoyment_total || 0) / income) * 100);
    ruleTitle.textContent = saveRate >= 20 ? 'Ahead of 20% Goal' : `${saveRate}% Saved vs 20% Goal`;
    ruleDesc.textContent = `Needs ${needsRate}% (target 50%) · Enjoyment ${enjoyRate}% (target 30%) · Savings ${saveRate}%`;
  } else {
    ruleTitle.textContent = `${pcts.needs}% Needs · ${pcts.enjoy}% Enjoyment`;
    ruleDesc.textContent = `Outflow mix across your logged ${range.period} activity.`;
  }

  // 2. Top Category
  const topCatEl = document.getElementById('pulseTopCat');
  const topDescEl = document.getElementById('pulseTopDesc');
  if (byCategory && byCategory.length) {
    const top = byCategory[0];
    topCatEl.textContent = top.category_name;
    topDescEl.textContent = `${fmtMoney(top.total_amount)} across ${top.entry_count} ${top.entry_count === 1 ? 'entry' : 'entries'} (${BUCKET_LABELS[top.bucket] || top.bucket}).`;
  } else {
    topCatEl.textContent = 'No spending yet';
    topDescEl.textContent = 'Your biggest category for this period appears here.';
  }

  // 3. Daily Pace
  const days = getElapsedDaysInRange(range);
  const dailyAvg = spent / days;
  document.getElementById('pulseDailyAvg').textContent = `${fmtMoney(dailyAvg)} / day`;
  document.getElementById('pulseDailyDesc').textContent = `Based on ${fmtMoney(spent)} spent over ${days} ${days === 1 ? 'day' : 'days'}.`;
}

async function refreshTracker() {
  if (!state.dbReady) return;
  document.getElementById('jumpDateInput').value = state.refDate;
  const overview = await apiFetch(`/api/overview?period=${state.period}&refDate=${state.refDate}`);
  const { range, summary, timeline, byCategory, dailyBreakdown } = overview;

  document.getElementById('periodLabel').textContent = range.label;
  document.getElementById('kpiIncome').textContent = fmtMoney(summary.money_in);
  document.getElementById('kpiSpent').textContent = fmtMoney(summary.money_spent);
  document.getElementById('kpiSaved').textContent = fmtMoney(summary.saved);

  const leftEl = document.getElementById('kpiLeft');
  leftEl.textContent = fmtMoney(summary.left_over);
  leftEl.className = `hero-number ${Number(summary.left_over) >= 0 ? '' : 'neg'}`;

  const incomeNum = Number(summary.money_in || 0);
  const savedNum = Number(summary.saved || 0);
  const savePct = incomeNum > 0 ? Math.round((savedNum / incomeNum) * 100) : 0;
  document.getElementById('savingsRatePill').textContent = `${savePct}% saved`;

  // 4 Buckets
  const needs = Number(summary.needs_total || 0);
  const enjoyment = Number(summary.enjoyment_total || 0);
  const savings = Number(summary.savings_total || 0);
  const other = Number(summary.other_total || 0);
  const totalOut = needs + enjoyment + savings + other;
  const denom = Math.max(totalOut, 1);

  const pcts = {
    needs: Math.round((needs / denom) * 100),
    enjoy: Math.round((enjoyment / denom) * 100),
    savings: Math.round((savings / denom) * 100),
    other: totalOut > 0 ? Math.max(0, 100 - Math.round((needs / denom) * 100) - Math.round((enjoyment / denom) * 100) - Math.round((savings / denom) * 100)) : 0
  };

  document.getElementById('bucketNeedsVal').textContent = fmtMoney(needs);
  document.getElementById('bucketEnjoyVal').textContent = fmtMoney(enjoyment);
  document.getElementById('bucketSavingsVal').textContent = fmtMoney(savings);
  document.getElementById('bucketOtherVal').textContent = fmtMoney(other);

  document.getElementById('bucketNeedsPct').textContent = `${pcts.needs}%`;
  document.getElementById('bucketEnjoyPct').textContent = `${pcts.enjoy}%`;
  document.getElementById('bucketSavingsPct').textContent = `${pcts.savings}%`;
  document.getElementById('bucketOtherPct').textContent = `${pcts.other}%`;

  document.getElementById('bucketNeedsBar').style.width = `${pcts.needs}%`;
  document.getElementById('bucketEnjoyBar').style.width = `${pcts.enjoy}%`;
  document.getElementById('bucketSavingsBar').style.width = `${pcts.savings}%`;
  document.getElementById('bucketOtherBar').style.width = `${pcts.other}%`;

  document.getElementById('mixNeeds').style.width = `${pcts.needs}%`;
  document.getElementById('mixEnjoy').style.width = `${pcts.enjoy}%`;
  document.getElementById('mixSavings').style.width = `${pcts.savings}%`;
  document.getElementById('mixOther').style.width = `${pcts.other}%`;

  updateContentBoxes(range, summary, byCategory, pcts);
  await refreshSituatedQuote(summary);

  const titles = {
    day: 'Day-by-Day Breakdown',
    week: 'Week-by-Week Breakdown',
    month: 'Month-by-Month Breakdown',
    year: 'Year-by-Year Breakdown'
  };
  document.getElementById('timelineTitle').textContent = titles[state.period];

  renderDailyList(dailyBreakdown || []);

  document.getElementById('timelineBody').innerHTML =
    timeline
      .map(
        (row) => `
        <tr>
          <td><strong>${escapeHtml(row.period_label)}</strong></td>
          <td class="num pos">${fmtMoney(row.money_in)}</td>
          <td class="num neg">${fmtMoney(row.money_spent)}</td>
          <td class="num">${fmtMoney(row.needs_total)}</td>
          <td class="num">${fmtMoney(row.enjoyment_total)}</td>
          <td class="num purple">${fmtMoney(row.saved)}</td>
          <td class="num">${fmtMoney(row.other_total)}</td>
        </tr>`
      )
      .join('') || '<tr><td colspan="7" class="hint-text">No entries yet.</td></tr>';

  await loadEntries(false, range);
}

function renderDailyList(days) {
  const list = document.getElementById('dailyList');
  if (!days.length) {
    list.innerHTML = '<div class="hint-text">No entries logged in this period yet.</div>';
    return;
  }

  const maxTotal = Math.max(
    ...days.map((d) => Number(d.needs_total || 0) + Number(d.enjoyment_total || 0) + Number(d.saved || 0) + Number(d.other_total || 0)),
    1
  );

  list.innerHTML = days
    .map((d) => {
      const needs = Number(d.needs_total || 0);
      const enjoy = Number(d.enjoyment_total || 0);
      const saved = Number(d.saved || 0);
      const other = Number(d.other_total || 0);
      const wNeeds = Math.round((needs / maxTotal) * 100);
      const wEnjoy = Math.round((enjoy / maxTotal) * 100);
      const wSaved = Math.round((saved / maxTotal) * 100);
      const wOther = Math.round((other / maxTotal) * 100);

      return `
        <button class="daily-row" type="button" data-jump-day="${escapeHtml(d.day_date)}" title="View ${escapeHtml(d.day_date)}">
          <div class="daily-date-col">
            <span class="daily-label">${escapeHtml(d.day_label)}</span>
            <span class="daily-count">${d.entry_count} ${d.entry_count === 1 ? 'entry' : 'entries'}</span>
          </div>
          <div class="daily-bar-track">
            <div class="daily-bar-seg seg-needs" style="width:${wNeeds}%"></div>
            <div class="daily-bar-seg seg-enjoy" style="width:${wEnjoy}%"></div>
            <div class="daily-bar-seg seg-savings" style="width:${wSaved}%"></div>
            <div class="daily-bar-seg seg-other" style="width:${wOther}%"></div>
          </div>
          <div class="daily-nums">
            ${Number(d.money_in) > 0 ? `<span class="pos">+${fmtMoney(d.money_in)}</span>` : ''}
            <span class="neg">-${fmtMoney(d.money_spent)}</span>
            ${saved > 0 ? `<span class="purple">${fmtMoney(saved)} saved</span>` : ''}
          </div>
        </button>`;
    })
    .join('');
}

async function loadEntries(append = false, rangeOverride = null) {
  if (!state.dbReady) return;
  const params = new URLSearchParams();

  if (state.bucketFilter) params.set('bucket', state.bucketFilter);
  const search = document.getElementById('filterSearch').value.trim();
  if (search) params.set('search', search);

  if (rangeOverride) {
    params.set('from', rangeOverride.startDate);
    params.set('to', rangeOverride.endDate);
  }
  if (append && state.nextCursor) {
    params.set('cursorDate', state.nextCursor.cursorDate);
    params.set('cursorId', state.nextCursor.cursorId);
  }

  const data = await apiFetch(`/api/transactions?${params.toString()}`);
  state.nextCursor = data.nextCursor;

  const feed = document.getElementById('entriesFeed');
  const html = data.items
    .map((row) => {
      const sign = row.txn_type === 'income' ? '+' : '-';
      const cls = row.txn_type === 'income' ? 'pos' : row.txn_type === 'savings' ? 'purple' : 'neg';
      const subParts = [row.occurred_on, row.account_name, row.note].filter(Boolean);
      return `
        <div class="entry-row">
          <div class="entry-left">
            <span class="entry-badge">${escapeHtml(BUCKET_LABELS[row.bucket] || row.bucket)}</span>
            <div class="entry-info">
              <span class="entry-title">${escapeHtml(row.category_name)}</span>
              <span class="entry-sub">${escapeHtml(subParts.join(' · '))}</span>
            </div>
          </div>
          <div class="entry-right">
            <span class="entry-amount ${cls}">${sign}${fmtMoney(row.amount)}</span>
            <button class="btn-delete" data-delete-id="${row.id}" title="Delete">✕</button>
          </div>
        </div>`;
    })
    .join('');

  if (append) {
    feed.insertAdjacentHTML('beforeend', html);
  } else {
    feed.innerHTML = html || '<div class="hint-text">No entries in this view yet.</div>';
  }

  document.getElementById('btnLoadMore').classList.toggle('hidden', !data.hasMore);
}

function setBucketFilter(bucket) {
  state.bucketFilter = bucket;
  document.querySelectorAll('#bucketFilterPills .filter-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.bucket === bucket);
  });
  document.querySelectorAll('.bucket-card').forEach((card) => {
    card.classList.toggle('active', card.dataset.bucketFilter === bucket);
  });
  refreshTracker();
}

function setupEvents() {
  document.getElementById('entryDate').value = state.refDate;

  document.getElementById('btnRetryHealth').addEventListener('click', checkHealth);
  document.getElementById('btnInitDb').addEventListener('click', async () => {
    await apiFetch('/api/db/init', { method: 'POST' });
    await checkHealth();
  });

  // Set Main Account / Wallets & Fresh Slate
  document.getElementById('btnToggleAccountEdit').addEventListener('click', () => {
    syncAccountEditorFields();
    document.getElementById('accountSetupForm').classList.toggle('hidden');
  });

  document.getElementById('walletsStrip').addEventListener('click', (e) => {
    const card = e.target.closest('[data-edit-account]');
    if (!card) return;
    document.getElementById('editAccountSelect').value = card.dataset.editAccount;
    syncAccountEditorFields();
    document.getElementById('accountSetupForm').classList.remove('hidden');
  });

  document.getElementById('editAccountSelect').addEventListener('change', syncAccountEditorFields);

  document.getElementById('accountSetupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = Number(document.getElementById('editAccountSelect').value);
    const name = document.getElementById('editAccountName').value.trim();
    const initialBalance = Number(document.getElementById('editAccountBalance').value);
    await apiFetch(`/api/accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name, initialBalance })
    });
    document.getElementById('accountSetupForm').classList.add('hidden');
    await loadMeta();
    await refreshTracker();
  });

  document.getElementById('btnFreshSlate').addEventListener('click', async () => {
    await apiFetch('/api/db/fresh-slate', { method: 'POST' });
    await loadMeta();
    await refreshTracker();
  });

  document.querySelectorAll('.period-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.period = btn.dataset.period;
      document.querySelectorAll('.period-btn').forEach((b) => b.classList.toggle('active', b === btn));
      refreshTracker();
    });
  });

  document.getElementById('btnPrevPeriod').addEventListener('click', () => {
    shiftRefDate(-1);
    refreshTracker();
  });
  document.getElementById('btnNextPeriod').addEventListener('click', () => {
    shiftRefDate(1);
    refreshTracker();
  });
  document.getElementById('btnTodayPeriod').addEventListener('click', () => {
    state.refDate = new Date().toISOString().slice(0, 10);
    refreshTracker();
  });

  document.getElementById('jumpDateInput').addEventListener('change', (e) => {
    if (!e.target.value) return;
    state.refDate = e.target.value;
    state.period = 'day';
    document.querySelectorAll('.period-btn').forEach((b) => b.classList.toggle('active', b.dataset.period === 'day'));
    refreshTracker();
  });

  document.getElementById('dailyList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-jump-day]');
    if (!row) return;
    state.refDate = row.dataset.jumpDay;
    state.period = 'day';
    document.querySelectorAll('.period-btn').forEach((b) => b.classList.toggle('active', b.dataset.period === 'day'));
    refreshTracker();
  });

  document.querySelectorAll('.type-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.entryType = btn.dataset.entryType;
      document.querySelectorAll('.type-pill').forEach((b) => b.classList.toggle('active', b === btn));
      populateEntryCategories();
    });
  });

  document.getElementById('entryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await apiFetch('/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        txnType: state.entryType,
        categoryId: Number(document.getElementById('entryCategory').value),
        amount: Number(document.getElementById('entryAmount').value),
        occurredOn: document.getElementById('entryDate').value,
        accountId: Number(document.getElementById('entryAccount').value),
        note: document.getElementById('entryNote').value
      })
    });
    document.getElementById('entryAmount').value = '';
    document.getElementById('entryNote').value = '';
    await loadMeta();
    await refreshTracker();
  });

  document.querySelectorAll('.bucket-card').forEach((card) => {
    card.addEventListener('click', () => {
      const b = card.dataset.bucketFilter;
      setBucketFilter(state.bucketFilter === b ? '' : b);
    });
  });
  document.querySelectorAll('#bucketFilterPills .filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => setBucketFilter(btn.dataset.bucket));
  });

  let searchTimer = null;
  document.getElementById('filterSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => refreshTracker(), 200);
  });

  document.getElementById('btnLoadMore').addEventListener('click', () => loadEntries(true));

  document.getElementById('entriesFeed').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-delete-id]');
    if (!btn) return;
    await apiFetch(`/api/transactions/${btn.dataset.deleteId}`, { method: 'DELETE' });
    await loadMeta();
    await refreshTracker();
  });

  // Situated & Custom Quotes
  document.getElementById('btnNextQuote').addEventListener('click', () => {
    if (!state.situatedCandidates.length) return;
    state.quoteIndex = (state.quoteIndex + 1) % state.situatedCandidates.length;
    renderActiveQuote();
  });

  document.getElementById('btnToggleQuoteForm').addEventListener('click', () => {
    document.getElementById('quoteDrawer').classList.toggle('hidden');
  });

  document.getElementById('quoteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const quoteText = document.getElementById('quoteInput').value.trim();
    const author = document.getElementById('quoteAuthorInput').value.trim();
    const mood = document.getElementById('quoteMoodInput').value;
    if (!quoteText) return;

    await apiFetch('/api/quotes', {
      method: 'POST',
      body: JSON.stringify({ quoteText, author, mood })
    });
    document.getElementById('quoteInput').value = '';
    document.getElementById('quoteAuthorInput').value = '';
    state.quoteIndex = 0;
    await loadQuotesForMood(mood === state.currentMood ? mood : state.currentMood);
  });

  document.getElementById('customQuotesList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-delete-quote]');
    if (!btn) return;
    await apiFetch(`/api/quotes/${btn.dataset.deleteQuote}`, { method: 'DELETE' });
    await loadQuotesForMood(state.currentMood);
  });
}

function detectSituatedMood(summary) {
  const income = Number(summary.money_in || 0);
  const spent = Number(summary.money_spent || 0);
  const saved = Number(summary.saved || 0);
  const left = Number(summary.left_over || 0);
  const needs = Number(summary.needs_total || 0);
  const enjoyment = Number(summary.enjoyment_total || 0);

  if (left < 0 || (income > 0 && spent > income)) return 'overspent';
  if (state.bucketFilter === 'savings' || (income > 0 && saved / income >= 0.2)) return 'savings';
  if (state.bucketFilter === 'needs') return 'needs';
  if (state.bucketFilter === 'enjoyment') return 'enjoyment';
  if (enjoyment > needs && enjoyment > 0) return 'enjoyment';
  if (needs > 0) return 'needs';
  if (saved > 0) return 'savings';
  return 'general';
}

async function refreshSituatedQuote(summary) {
  const mood = detectSituatedMood(summary);
  state.currentMood = mood;
  state.quoteIndex = 0;
  await loadQuotesForMood(mood);
}

async function loadQuotesForMood(mood) {
  if (!state.dbReady) return;
  const data = await apiFetch(`/api/quotes?mood=${encodeURIComponent(mood)}`);
  state.quotes = data.quotes || [];
  state.situatedCandidates = data.situatedCandidates || state.quotes;
  renderActiveQuote();
  renderCustomQuotes();
}

function renderActiveQuote() {
  const moodPill = document.getElementById('quoteMoodPill');
  const textEl = document.getElementById('quoteText');
  const authorEl = document.getElementById('quoteAuthor');

  moodPill.textContent = MOOD_LABELS[state.currentMood] || 'Daily Mindful Note';
  if (!state.situatedCandidates.length) {
    textEl.textContent = 'Where your money flows is where your priorities live.';
    authorEl.textContent = '— myexpenses';
    return;
  }
  const active = state.situatedCandidates[state.quoteIndex % state.situatedCandidates.length];
  textEl.textContent = active.quote_text;
  authorEl.textContent = `— ${active.author || 'You'}`;
}

function renderCustomQuotes() {
  const listEl = document.getElementById('customQuotesList');
  const custom = state.quotes.filter((q) => Number(q.is_custom) === 1);
  if (!custom.length) {
    listEl.innerHTML = '<div class="hint-text">No personal quotes added yet. Add one above to see it here.</div>';
    return;
  }
  listEl.innerHTML = custom
    .map(
      (q) => `
      <div class="custom-quote-item">
        <div class="custom-quote-meta">
          <span class="entry-badge">${escapeHtml(q.mood)}</span>
          <span class="custom-quote-copy">“${escapeHtml(q.quote_text)}” — ${escapeHtml(q.author || 'You')}</span>
        </div>
        <button class="btn-delete" data-delete-quote="${q.id}" title="Delete quote">✕</button>
      </div>`
    )
    .join('');
}

setupEvents();
checkHealth();
