// ============================================
//   OCEANSIDE APPLIANCE — ADMIN JS
//   Dashboard, Sales, Repairs, Inventory, Ledger
//
//   Google Sheets is the source of truth. This page keeps a local copy
//   (localStorage) for speed, pulls fresh data from Sheets on load, and
//   saves every change back one record at a time.
// ============================================

// ─── DATA STORES (local cache of the Sheets data) ───
function getStore(key) {
  try { return JSON.parse(localStorage.getItem('oa_' + key) || '[]'); }
  catch { return []; }
}
function setStore(key, val) {
  // Private pricing stays in memory, never in same-origin localStorage.
  if (key === 'inventory') val = val.map(OAPricing.cachedRecord);
  localStorage.setItem('oa_' + key, JSON.stringify(val));
}

function getSales()   { return getStore('sales'); }
function getRepairs() { return getStore('repairs'); }

// Escape anything that came from a customer or the sheet before putting it in HTML
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function ic(name) { return `<svg class="ic" aria-hidden="true"><use href="../img/icons.svg#i-${name}"/></svg>`; }

// Case-insensitive "does this record mention the search text" check
function matches(record, q, fields) {
  if (!q) return true;
  q = q.toLowerCase();
  const digitsQ = q.replace(/\D/g, '');
  return fields.some(f => {
    const v = String(record[f] ?? '').toLowerCase();
    return v.includes(q) || (digitsQ.length >= 3 && v.replace(/\D/g, '').includes(digitsQ));
  });
}
// Give each cell its column name, so tables can turn into cards on a phone
function labelCells(tbodyId) {
  const tbody = document.getElementById(tbodyId);
  const heads = [...(tbody?.closest('table')?.querySelectorAll('thead th') || [])].map(th => th.textContent.trim());
  tbody?.querySelectorAll('tr').forEach(tr => [...tr.children].forEach((td, i) => { if (heads[i] && td.colSpan === 1) td.dataset.label = heads[i]; }));
}
function searchValue(id) { return (document.getElementById(id)?.value || '').trim(); }

// Keep the storefront's cached copy in sync when this browser also browses the shop
function syncStorefront() {
  localStorage.setItem('oa_products_cache', JSON.stringify({ at: Date.now(), products: getInventory().filter(p => !p.draft).map(OAPricing.projectPublic) }));
}

function getInventory() {
  const saved = getStore('inventory');
  return saved.map(p => ({
    ...p,
    stockStatus: p.stock <= 0 ? 'out' : 'in-stock',
  }));
}

// ─── GOOGLE SHEETS API ───
const SHEETS_WEBHOOK_DEFAULT = 'https://script.google.com/macros/s/AKfycbwTvfY5mJPha_m8HO5lN944sGKcC9Xobl0YlhiUw2vf2LGON4nO8gHOE-hYTP7hB3qm/exec';
let SHEETS_URL = localStorage.getItem('oa_sheets_url') || SHEETS_WEBHOOK_DEFAULT;
function getAdminKey() { return localStorage.getItem('oa_admin_key') || ''; }

// Local store key for each Sheets collection
const COLLECTION_STORE = {
  inventory: 'inventory', sales: 'sales', repairs: 'repairs',
  views: 'view_requests', repairRevenue: 'repair_revenue', followups: 'followups'
};
const COLLECTION_ID = { inventory: 'id', sales: 'orderId', repairs: 'ticketId', views: 'requestId', repairRevenue: 'id', followups: 'id' };

let sheetsState = 'idle'; // idle | ok | error | nokey

async function apiPost(type, payload = {}) {
  if (document.getElementById('adminLoginScreen')?.style.display !== 'none') throw new Error('Sign in to the staff portal first.');
  if (!SHEETS_URL) throw new Error('No Sheets URL configured');
  const res = await fetch(SHEETS_URL, {
    method: 'POST',
    // text/plain keeps this a "simple" request, so Google doesn't need a CORS preflight
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ type, key: getAdminKey(), ...payload })
  });
  const json = await res.json();
  if (!json.success) {
    const err = new Error(json.error || 'Request failed');
    err.code = json.error;
    throw err;
  }
  return json;
}

function handleApiError(e, what) {
  console.error(what, e);
  if (e.code === 'unauthorized') {
    setSheetsState('nokey');
    showAdminToast('🔑 Staff key missing or wrong — open Settings (top right) to add it');
  } else {
    setSheetsState('error');
    showAdminToast(`⚠️ ${what} failed — not saved to Google Sheets. Check your connection.`);
  }
}

// Save / delete individual records — never rewrites data the customer submitted
// Every save bumps this, so a refresh that started earlier can't overwrite newer local changes
let writeSeq = 0;

// Saves records (send only the fields that changed). Returns true when saved.
async function saveRemote(collection, records, reason = '') {
  if (!records.length) return true;
  writeSeq++;
  try {
    const res = await apiPost('admin_upsert', { collection, records, reason });
    setSheetsState('ok');
    if (res.conflicts && res.conflicts.length) {
      // Stock changed somewhere else (a website order, another device) since this screen loaded
      showAdminToast(`⚠️ Stock for ${res.conflicts.map(c => `${c.name} is now ${c.stock}`).join(', ')} — it changed elsewhere, so your stock edit wasn't saved. Refreshed.`);
      pullFromSheets({ silent: true, force: true });
    }
    return true;
  } catch (e) { handleApiError(e, 'Save'); return false; }
}
async function deleteRemote(collection, ids) {
  if (!ids.length) return;
  writeSeq++;
  try {
    await apiPost('admin_delete', { collection, ids });
    setSheetsState('ok');
  } catch (e) { handleApiError(e, 'Delete'); }
}

// Pull everything from Sheets and replace the local copy
let pulling = false, pullAgain = false;
async function pullFromSheets({ silent = false, force = false } = {}) {
  if (document.getElementById('adminLoginScreen')?.style.display !== 'none') return;
  if (pulling) { if (force) pullAgain = true; return; }
  pulling = true;
  const seqAtStart = writeSeq;
  const btn = document.getElementById('syncBtn');
  if (btn && !silent) { btn.innerHTML = `${ic('refresh')} Refreshing…`; btn.disabled = true; }
  try {
    const { data } = await apiPost('admin_pull');
    if (writeSeq !== seqAtStart) { pullAgain = true; return; } // a save happened meanwhile — this data is already stale

    // One-time move of data that only ever lived in this browser up to Sheets
    if (!localStorage.getItem('oa_migrated_v2')) {
      for (const [collection, storeKey] of Object.entries(COLLECTION_STORE)) {
        const idKey = COLLECTION_ID[collection];
        const remoteIds = new Set((data[collection] || []).map(r => r[idKey]));
        const localOnly = getStore(storeKey).filter(r => r && r[idKey] && !remoteIds.has(r[idKey]));
        if (localOnly.length) {
          await apiPost('admin_upsert', { collection, records: localOnly });
          data[collection] = [...(data[collection] || []), ...localOnly];
        }
      }
      localStorage.setItem('oa_migrated_v2', new Date().toISOString());
    }

    OAPricing.hydrate(data.inventory || []);
    for (const [collection, storeKey] of Object.entries(COLLECTION_STORE)) {
      setStore(storeKey, data[collection] || []);
    }
    syncStorefront();
    setSheetsState('ok');
    const active = document.querySelector('.sidebar-link.active')?.dataset.tab || 'dashboard';
    if (active === 'inventory') renderInventorySafely(); else if (active === 'listings') renderListingsSafely(); else renderTab(active);
    if (active !== 'dashboard') renderDashboard();
    if (!silent) showAdminToast('✅ Up to date with Google Sheets');
  } catch (e) {
    handleApiError(e, 'Refresh');
  } finally {
    pulling = false;
    if (btn) { btn.innerHTML = `${ic('refresh')} Refresh`; btn.disabled = false; }
    if (pullAgain) { pullAgain = false; setTimeout(() => pullFromSheets({ silent: true }), 1500); }
  }
}

// ─── TABS ───
function showTab(tabName) {
  document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.sidebar-link').forEach(l => l.classList.remove('active'));

  document.getElementById('tab-' + tabName)?.classList.add('active');
  document.querySelector(`[data-tab="${tabName}"]`)?.classList.add('active');

  const titles = { dashboard: 'Today', sales: 'Sales', repairs: 'Repairs', inventory: 'Inventory', listings: 'Listings', ledger: 'Ledger' };
  document.getElementById('pageTitle').textContent = titles[tabName] || tabName;

  renderTab(tabName);
}

function renderTab(tab) {
  if (tab === 'dashboard') renderDashboard();
  else if (tab === 'sales')    renderSales();
  else if (tab === 'repairs')  renderRepairs();
  else if (tab === 'inventory') renderInventory();
  else if (tab === 'listings') renderListings();
  else if (tab === 'ledger')    renderLedger();
}

// ─── DASHBOARD ───
function openSalesTab(tab) { salesFilter.tab = tab; showTab('sales'); }
function openRepairsTab(tab) { repairsFilter.tab = tab; showTab('repairs'); }
function openInventoryTab(tab) { invFilter.tab = tab; showTab('inventory'); }
function money0(n) { return '$' + Math.round(Number(n) || 0).toLocaleString('en-US'); }
function statusDot(status) {
  const st = String(status || 'pending');
  return `<span class="status-dot ${esc(st.toLowerCase().replace(/\s+/g, ''))}">${esc(st)}</span>`;
}

function renderDashboard() {
  const sales   = getSales();
  const repairs = getRepairs();
  const inv     = getInventory();
  const now = new Date();
  const thisMonth = s => { const d = new Date(s.timestamp); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); };

  const monthSales = sales.filter(o => o.status === 'completed' && thisMonth(o));
  const openOrders = sales.filter(o => o.status === 'pending');
  const openRepairs = repairs.filter(r => r.status !== 'Completed' && r.status !== 'Cancelled');
  const newRepairs = repairs.filter(r => (r.status || 'New') === 'New');
  const inStock = inv.filter(p => Number(p.stock) > 0);
  const attention = inStock.filter(p => invIssues(p).length);
  const drafts = inStock.filter(p => p.draft);
  const views = getViewRequests().filter(v => (v.status || 'New') === 'New');
  const followups = getStore('followups').filter(f => f.status === 'open');
  const takeDowns = listingTakeDowns(inv);

  const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set('kpi-revenue', money0(monthSales.reduce((t, o) => t + (o.total || 0), 0)));
  set('kpi-revenue-sub', `${monthSales.length} sale${monthSales.length === 1 ? '' : 's'} in ${now.toLocaleString('en-US', { month: 'long' })}`);
  set('kpi-orders', openOrders.length);
  set('kpi-orders-sub', openOrders.length ? `${money0(openOrders.reduce((t, o) => t + (o.total || 0), 0))} waiting to be confirmed` : 'Nothing waiting');
  set('kpi-repairs', openRepairs.length);
  set('kpi-repairs-sub', newRepairs.length ? `${newRepairs.length} new — not scheduled yet` : 'All scheduled');
  set('kpi-lowstock', inStock.length);
  set('kpi-lowstock-sub', `${inv.length - inStock.length} sold out · ${drafts.length} draft${drafts.length === 1 ? '' : 's'}`);

  // Sidebar counts: things waiting on you
  set('navCountSales', openOrders.length || '');
  set('navCountRepairs', newRepairs.length || '');
  set('navCountInventory', attention.length || '');
  set('navCountListings', takeDowns.length || '');

  // To do
  const todo = [
    [openOrders.length, 'Orders to confirm', openOrders.slice(0, 2).map(o => `${o.firstName || ''} ${o.lastName || ''}`.trim() || o.orderId).join(', '), "openSalesTab('open')"],
    [newRepairs.length, 'New repair requests to schedule', newRepairs.slice(0, 2).map(r => `${r.firstName || ''} · ${r.applianceType || ''}`).join(', '), "openRepairsTab('new')"],
    [views.length, 'Viewing requests to call back', views.slice(0, 2).map(v => v.name).filter(Boolean).join(', '), "document.getElementById('viewRequestsCard').scrollIntoView({behavior:'smooth'})"],
    [followups.length, 'Follow-ups ready to send', followups.slice(0, 2).map(f => f.customer).filter(Boolean).join(', '), "document.getElementById('followupsCard').scrollIntoView({behavior:'smooth'})"],
    [attention.length, 'Items that need attention', 'Missing a price, website image, model # or location', "openInventoryTab('attention')"],
    [drafts.length, 'Drafts not on the website yet', 'Check the details, then tick “Show on the website”', "openInventoryTab('drafts')"],
    [takeDowns.length, 'Sold items still listed online', [...new Set(takeDowns.map(t => MARKET[t.platform].name))].join(', ') + ' — mark them sold or delete the posts', "openListingsTab('takedown')"],
  ].filter(([n]) => n > 0);
  const list = document.getElementById('todoList');
  if (list) list.innerHTML = todo.map(([n, title, sub, go]) => `
    <li class="todo-item" onclick="${go}" role="button" tabindex="0" onkeydown="if(event.key==='Enter')this.click()">
      <span class="todo-n">${n}</span>
      <span class="todo-text"><strong>${esc(title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ''}</span>
      <span class="todo-go">${ic('arrow-right')}</span>
    </li>`).join('') || `<li class="todo-done">${ic('check-circle')} All caught up.</li>`;

  const recentSales = [...sales].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 5);
  document.getElementById('recentSalesTbody').innerHTML = recentSales.map(o => `
    <tr class="clickable" onclick="openOrderDetail('${esc(o.orderId)}')">
      <td><strong>${esc(`${o.firstName || ''} ${o.lastName || ''}`.trim() || o.orderId)}</strong><br><small>${esc(o.orderId)} · ${formatDate(o.timestamp)}</small></td>
      <td class="wrap" style="max-width:200px">${esc(o.items)}</td>
      <td>${money0(o.total)}</td>
      <td>${statusDot(o.status)}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty-row">No sales yet</td></tr>';

  renderViewRequests();
  renderFollowups();

  const queue = [...openRepairs].sort((a, b) => new Date(a.scheduledFor || a.timestamp) - new Date(b.scheduledFor || b.timestamp)).slice(0, 5);
  document.getElementById('recentRepairsTbody').innerHTML = queue.map(r => `
    <tr class="clickable" onclick="openRepairDetail('${esc(r.ticketId)}')">
      <td><strong>${esc(r.ticketId)}</strong><br><small>${r.scheduledFor ? 'Visit ' + formatDate(r.scheduledFor) : 'Requested ' + formatDate(r.timestamp)}</small></td>
      <td>${esc(r.firstName)} ${esc(r.lastName)}</td>
      <td style="text-transform:capitalize">${esc(r.applianceType)}</td>
      <td>${statusDot(r.status || 'New')}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty-row">No open repairs</td></tr>';
}

function typeTag(t) {
  t = t || 'Repair';
  return `<span class="type-tag">${esc(t)}</span>`;
}

// ─── VIEWING REQUESTS ───
function getViewRequests() { return getStore('view_requests'); }

function renderViewRequests() {
  const reqs = [...getViewRequests()].sort((a,b) => new Date(b.timestamp) - new Date(a.timestamp));
  const tbody = document.getElementById('viewRequestsTbody');
  if (!tbody) return;
  tbody.innerHTML = reqs.map(r => `<tr>
    <td data-label="Date"><small>${formatDate(r.timestamp)}</small></td>
    <td data-label="Name"><strong>${esc(r.name)||'—'}</strong></td>
    <td data-label="Phone"><a href="tel:${esc(r.phone)}">${esc(r.phone)||'—'}</a></td>
    <td data-label="Email">${esc(r.email)||'—'}</td>
    <td data-label="Appliance" class="wrap">${esc(r.appliance)||'—'}${r.brand?' · '+esc(r.brand):''}</td>
    <td data-label="Best time"><small>${esc(r.preferredTime)||'—'}</small></td>
    <td data-label="Status"><select class="status-select" onchange="updateViewStatus('${esc(r.requestId)}', this.value)">${['New', 'Contacted', 'Done'].map(st => `<option ${(r.status || 'New') === st ? 'selected' : ''}>${st}</option>`).join('')}</select></td>
  </tr>`).join('') || '<tr><td colspan="7" class="empty-row">No viewing requests yet.</td></tr>';
}

function updateViewStatus(requestId, status) {
  const all = getViewRequests();
  const v = all.find(x => x.requestId === requestId);
  if (!v) return;
  v.status = status;
  setStore('view_requests', all);
  saveRemote('views', [{ requestId, status }], 'viewing request status');
}

function clearViewRequests() {
  const reqs = getViewRequests();
  if (!reqs.length || !confirm('Clear all viewing requests? This removes them from Google Sheets too.')) return;
  setStore('view_requests', []);
  renderViewRequests();
  deleteRemote('views', reqs.map(r => r.requestId).filter(Boolean));
  showAdminToast('🗑️ Viewing requests cleared');
}

// ─── SALES ───
const CHANNEL_LABEL = { Website: 'Website', 'In store': 'In store', OfferUp: 'OfferUp', 'Facebook Marketplace': 'Facebook', Craigslist: 'Craigslist', Other: 'Other' };

const SALES_TABS = [['open', 'Open'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['all', 'All']];
let salesFilter = { tab: 'open', channel: '' };
function setSalesFilter(k, v) { salesFilter[k] = v; renderSales(); }
function saleInTab(s, tab) { return tab === 'all' || (tab === 'open' ? s.status !== 'completed' && s.status !== 'cancelled' : s.status === tab); }

function renderSales() {
  const q = searchValue('salesSearch');
  const f = salesFilter;
  const sales = getSales();
  const filtered = sales
    .filter(s => matches(s, q, ['orderId', 'firstName', 'lastName', 'phone', 'email', 'items', 'channel', 'address']))
    .filter(s => !f.channel || (s.channel || 'Website') === f.channel)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  const list = filtered.filter(s => saleInTab(s, f.tab));

  document.getElementById('salesTabs').innerHTML = SALES_TABS.map(([k, label]) => {
    const n = filtered.filter(s => saleInTab(s, k)).length;
    return `<button type="button" role="tab" class="inv-tab ${k === f.tab ? 'on' : ''} ${k === 'open' && n ? 'warn' : ''}" aria-selected="${k === f.tab}" onclick="setSalesFilter('tab','${k}')">${label}<span>${n}</span></button>`;
  }).join('');
  const channels = [...new Set(sales.map(s => s.channel || 'Website'))].sort();
  document.getElementById('salesSelects').innerHTML = `<label class="inv-select ${f.channel ? 'on' : ''}"><span class="sr-only">Channel</span>
    <select onchange="setSalesFilter('channel', this.value)"><option value="">All channels</option>${channels.map(c => `<option value="${esc(c)}" ${c === f.channel ? 'selected' : ''}>${esc(CHANNEL_LABEL[c] || c)}</option>`).join('')}</select></label>`;
  const now = new Date();
  const month = sales.filter(s => s.status === 'completed' && new Date(s.timestamp).getMonth() === now.getMonth() && new Date(s.timestamp).getFullYear() === now.getFullYear());
  document.getElementById('salesSummary').textContent =
    `${sales.filter(s => saleInTab(s, 'open')).length} open · ${money0(month.reduce((t, s) => t + (s.total || 0), 0))} completed in ${now.toLocaleString('en-US', { month: 'long' })}`;

  const html = list.map(s => {
    const id = esc(s.orderId);
    const who = `${s.firstName || ''} ${s.lastName || ''}`.trim();
    const faded = s.status === 'completed' || s.status === 'cancelled';
    return `<tr class="clickable${faded && f.tab === 'all' ? ' faded' : ''}" onclick="if(!event.target.closest('select,button,a'))openOrderDetail('${id}')">
      <td data-label="Order"><strong>${esc(who) || id}</strong><br><small>${id}${s.phone ? ` · <a href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}</small></td>
      <td data-label="Items" class="wrap">${esc(s.items)}</td>
      <td data-label="Total"><strong>${money0(s.total)}</strong></td>
      <td data-label="Channel">${esc(CHANNEL_LABEL[s.channel] || s.channel || 'Website')}</td>
      <td data-label="Date"><small>${formatDate(s.timestamp)}</small></td>
      <td data-label="Status">
        <select onchange="updateSaleStatus('${id}', this.value)" class="status-select st-${esc(s.status || 'pending')}">
          ${['pending','completed','cancelled'].map(st => `<option ${s.status===st?'selected':''}>${st}</option>`).join('')}
        </select>
      </td>
      <td class="row-actions">
        <button class="action-btn" onclick="openOrderDetail('${id}')" title="Open">${ic('file')}</button>
        <button class="action-btn danger" onclick="deleteSale('${id}')" title="Delete">${ic('trash')}</button>
      </td>
    </tr>`;
  }).join('');
  document.getElementById('salesTbody').innerHTML = html || `<tr><td colspan="7" class="empty-row">${
    !sales.length ? 'No orders yet.<br><small>Website orders appear here automatically. Use “Record sale” for in-store or marketplace sales.</small>'
    : q || f.channel ? 'Nothing matches. <button class="link-btn" onclick="document.getElementById(\'salesSearch\').value=\'\';setSalesFilter(\'channel\',\'\')">Clear search</button>'
    : f.tab === 'open' ? 'No open orders — all caught up.' : 'Nothing here.'}</td></tr>`;
  labelCells('salesTbody');
}

function updateSaleStatus(orderId, status) {
  const sales = getSales();
  const sale = sales.find(s => s.orderId === orderId);
  if (!sale) return;
  const prev = sale.status;
  sale.status = status;
  setStore('sales', sales);
  renderSales();
  saveRemote('sales', [{ orderId, status }], 'order status');
  // Cancelling an order puts its items back in stock
  if (status === 'cancelled' && prev !== 'cancelled') restock(sale, +1);
  if (prev === 'cancelled' && status !== 'cancelled') restock(sale, -1);
}

function restock(sale, dir) {
  if (!Array.isArray(sale.lineItems) || !sale.lineItems.length) return;
  const inv = getStore('inventory');
  const changed = [];
  sale.lineItems.forEach(l => {
    const p = inv.find(i => i.id === l.id);
    if (!p) return;
    const before = p.stock || 0;
    p.stock = Math.max(0, before + dir * (l.qty || 0));
    changed.push({ id: p.id, stock: p.stock, _expectStock: before });
  });
  if (!changed.length) return;
  setStore('inventory', inv);
  syncStorefront();
  saveRemote('inventory', changed, 'order status change');
  showAdminToast(dir > 0 ? '↩️ Items returned to stock' : '📦 Stock reduced again');
}

function deleteSale(orderId) {
  if (!confirm('Delete this order record? This removes it from Google Sheets too.')) return;
  setStore('sales', getSales().filter(s => s.orderId !== orderId));
  renderSales();
  deleteRemote('sales', [orderId]);
}

// ─── REPAIRS ───
const REPAIR_TABS = [['active', 'Active'], ['new', 'New'], ['scheduled', 'Scheduled'], ['inprogress', 'In progress'], ['completed', 'Completed'], ['all', 'All']];
let repairsFilter = { tab: 'active', appliance: '' };
function setRepairsFilter(k, v) { repairsFilter[k] = v; renderRepairs(); }
function repairInTab(r, tab) {
  const st = (r.status || 'New').toLowerCase().replace(/\s+/g, '');
  if (tab === 'all') return true;
  if (tab === 'active') return st !== 'completed' && st !== 'cancelled';
  return st === tab;
}

function renderRepairs() {
  const q = searchValue('repairsSearch');
  const f = repairsFilter;
  const repairs = getRepairs();
  const filtered = repairs
    .filter(r => matches(r, q, ['ticketId', 'firstName', 'lastName', 'phone', 'email', 'address', 'applianceType', 'brand', 'description', 'assignedTo']))
    .filter(r => !f.appliance || String(r.applianceType || '').toLowerCase() === f.appliance)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  const list = filtered.filter(r => repairInTab(r, f.tab));

  document.getElementById('repairsTabs').innerHTML = REPAIR_TABS.map(([k, label]) => {
    const n = filtered.filter(r => repairInTab(r, k)).length;
    return `<button type="button" role="tab" class="inv-tab ${k === f.tab ? 'on' : ''} ${k === 'new' && n ? 'warn' : ''}" aria-selected="${k === f.tab}" onclick="setRepairsFilter('tab','${k}')">${label}<span>${n}</span></button>`;
  }).join('');
  const types = [...new Set(repairs.map(r => String(r.applianceType || '').toLowerCase()).filter(Boolean))].sort();
  document.getElementById('repairsSelects').innerHTML = `<label class="inv-select ${f.appliance ? 'on' : ''}"><span class="sr-only">Appliance</span>
    <select onchange="setRepairsFilter('appliance', this.value)"><option value="">All appliances</option>${types.map(t => `<option value="${esc(t)}" ${t === f.appliance ? 'selected' : ''}>${esc(t[0].toUpperCase() + t.slice(1))}</option>`).join('')}</select></label>`;
  const nNew = repairs.filter(r => repairInTab(r, 'new')).length, nActive = repairs.filter(r => repairInTab(r, 'active')).length;
  document.getElementById('repairsSummary').textContent = `${nActive} active · ${nNew} new, not scheduled yet`;

  const html = list.map(r => {
    const id = esc(r.ticketId);
    const desc = r.description || '';
    const done = r.status === 'Completed' || r.status === 'Cancelled';
    return `<tr class="clickable${done && f.tab === 'all' ? ' faded' : ''}" onclick="if(!event.target.closest('select,button,a'))openRepairDetail('${id}')">
      <td data-label="Ticket"><strong>${id}</strong><br><small>${formatDate(r.timestamp)}</small></td>
      <td data-label="Customer">${esc(r.firstName)} ${esc(r.lastName)}<br><small>${esc(r.address)}</small></td>
      <td data-label="Phone"><a href="tel:${esc(r.phone)}">${esc(r.phone)}</a></td>
      <td data-label="Appliance" style="text-transform:capitalize">${esc(r.applianceType)}${r.brand ? `<br><small>${esc(r.brand)}</small>` : ''}${r.requestType && r.requestType !== 'Repair' ? `<br>${typeTag(r.requestType)}` : ''}</td>
      <td data-label="Problem" class="wrap">${r.aiTriage ? urgencyTag(r.aiTriage.urgency) + ' ' : ''}${esc(desc.substring(0, 80))}${desc.length > 80 ? '…' : ''}</td>
      <td data-label="Scheduled">${r.scheduledFor ? formatDate(r.scheduledFor) : '<span class="muted-sm">—</span>'}</td>
      <td data-label="Status">
        <select onchange="updateRepairStatus('${id}', this.value)" class="status-select st-${esc((r.status || 'New').toLowerCase().replace(/\s+/g, ''))}">
          ${['New','Scheduled','In Progress','Completed','Cancelled'].map(st => `<option ${(r.status || 'New')===st?'selected':''}>${st}</option>`).join('')}
        </select>
      </td>
      <td class="row-actions">
        <button class="action-btn" onclick="openRepairDetail('${id}')" title="Open">${ic('file')}</button>
        <button class="action-btn danger" onclick="deleteRepair('${id}')" title="Delete">${ic('trash')}</button>
      </td>
    </tr>`;
  }).join('');
  document.getElementById('repairsTbody').innerHTML = html || `<tr><td colspan="8" class="empty-row">${
    !repairs.length ? 'No repair requests yet.'
    : q || f.appliance ? 'Nothing matches. <button class="link-btn" onclick="document.getElementById(\'repairsSearch\').value=\'\';setRepairsFilter(\'appliance\',\'\')">Clear search</button>'
    : f.tab === 'new' || f.tab === 'active' ? 'Nothing waiting — all caught up.' : 'Nothing here.'}</td></tr>`;
  labelCells('repairsTbody');
}

function updateRepairStatus(ticketId, status) {
  const repairs = getRepairs();
  const r = repairs.find(r => r.ticketId === ticketId);
  if (!r) return;
  const prev = r.status;
  r.status = status;
  setStore('repairs', repairs);
  renderRepairs();
  saveRemote('repairs', [{ ticketId, status }], 'repair status');
  if (status === 'Completed' && prev !== 'Completed') openRepairDetail(ticketId, { askPayment: true });
}

function deleteRepair(ticketId) {
  if (!confirm('Delete this repair request? This removes it from Google Sheets too.')) return;
  setStore('repairs', getRepairs().filter(r => r.ticketId !== ticketId));
  renderRepairs();
  deleteRemote('repairs', [ticketId]);
}

// ─── INVENTORY ───
// ─── INVENTORY: tabs + filters ───
const INV_TABS = [
  ['instock', 'In stock'], ['live', 'Live on site'], ['drafts', 'Drafts'],
  ['verification', 'Needs verification'], ['marketready', 'Marketplace ready'], ['attention', 'Needs attention'], ['soldout', 'Sold out'], ['all', 'All'],
];
const INV_SORTS = [
  ['newest', 'Newest first'], ['name', 'Name A–Z'], ['price-desc', 'Price: high to low'], ['price-asc', 'Price: low to high'],
  ['category', 'Group by type'], ['brand', 'Group by brand'], ['location', 'Group by location'],
];
const INV_DEFAULT = { tab: 'instock', category: '', brand: '', condition: '', location: '', sort: 'newest' };
let invFilter = (() => {
  try { return { ...INV_DEFAULT, ...JSON.parse(localStorage.getItem('oa_inv_filter') || '{}') }; } catch { return { ...INV_DEFAULT }; }
})();
function setInvFilter(key, value) {
  invFilter[key] = value;
  try { localStorage.setItem('oa_inv_filter', JSON.stringify(invFilter)); } catch {}
  renderInventory();
}
function clearInvFilters() {
  invFilter = { ...INV_DEFAULT, tab: invFilter.tab, sort: invFilter.sort };
  const s = document.getElementById('inventorySearch'); if (s) s.value = '';
  setInvFilter('tab', invFilter.tab);
}
function categoryLabel(c) {
  const hit = (typeof CATEGORY_OPTIONS !== 'undefined' ? CATEGORY_OPTIONS : []).find(([v]) => v === c);
  return hit ? hit[1] : (c ? c[0].toUpperCase() + c.slice(1) : 'No type');
}
const locKey = l => String(l || '').trim().toLowerCase();
// What still needs doing before an item is ready to sell
function invIssues(p) {
  const out = [];
  if (Number(p.stock)>0 && !qaReady(p)) out.push([`Verified ${6-qaMissing(p).length}/6`, qaMissing(p).map(x=>x[1]).join(', ')]);
  if (!(Number(p.price) > 0)) out.push(['No price', 'Set a price before it can be sold on the website']);
  if (!String(p.imageUrl || '').trim()) out.push(['No web image', p.imageSearchNote || 'Customers see an icon until it has a website image']);
  else if (p.imagesAutoPicked) out.push(['Check images', 'Website images were picked automatically — open the item to review them']);
  if (!String(p.model || '').trim()) out.push(['No model #', 'Add the model number for accurate details and pricing']);
  if (!String(p.storageLocation || '').trim()) out.push(['No location', 'Add where it is stored']);
  return out;
}
function invInTab(p, tab) {
  const inStock = Number(p.stock) > 0;
  switch (tab) {
    case 'instock': return inStock;
    case 'live': return inStock && !p.draft;
    case 'drafts': return inStock && !!p.draft;
    case 'verification': return inStock && !qaReady(p);
    case 'marketready': return inStock && qaReady(p);
    case 'attention': return inStock && invIssues(p).length > 0;
    case 'soldout': return !inStock;
    default: return true;
  }
}

function renderInventory() {
  const f = invFilter;
  const q = searchValue('inventorySearch');
  const inv = getInventory();
  // Everything except the tab, so the tab counts match the other filters
  const filtered = inv.filter(p =>
    (!q || matches(p, q, ['id', 'name', 'brand', 'model', 'category', 'condition', 'storageLocation'])) &&
    (!f.category || p.category === f.category) &&
    (!f.brand || String(p.brand || '').trim().toLowerCase() === f.brand) &&
    (!f.condition || p.condition === f.condition) &&
    (!f.location || (f.location === '-' ? !locKey(p.storageLocation) : locKey(p.storageLocation) === f.location)));
  const list = filtered.filter(p => invInTab(p, f.tab));

  // Tabs
  document.getElementById('invTabs').innerHTML = INV_TABS.map(([key, label]) => {
    const n = filtered.filter(p => invInTab(p, key)).length;
    return `<button type="button" role="tab" class="inv-tab ${key === f.tab ? 'on' : ''} ${key === 'attention' && n ? 'warn' : ''}" aria-selected="${key === f.tab}" onclick="setInvFilter('tab','${key}')">${label}<span>${n}</span></button>`;
  }).join('');

  // Filter menus (options come from what's in the inventory)
  const tally = (key, norm = v => v) => {
    const m = new Map();
    inv.forEach(p => { const raw = String(p[key] || '').trim(); if (!raw) return; const k = norm(raw); if (!m.has(k)) m.set(k, { label: raw, n: 0 }); m.get(k).n++; });
    return [...m.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label));
  };
  const sel = (key, allLabel, opts) => `<label class="inv-select ${f[key] ? 'on' : ''}"><span class="sr-only">${allLabel}</span>
    <select onchange="setInvFilter('${key}', this.value)"><option value="">${allLabel}</option>${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === f[key] ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const noLoc = inv.filter(p => !locKey(p.storageLocation)).length;
  document.getElementById('invSelects').innerHTML =
    sel('category', 'All types', tally('category').map(([k, v]) => [k, `${categoryLabel(k)} (${v.n})`])) +
    sel('brand', 'All brands', tally('brand', v => v.toLowerCase()).map(([k, v]) => [k, `${v.label} (${v.n})`])) +
    sel('condition', 'Any condition', (typeof CONDITIONS !== 'undefined' ? CONDITIONS : []).filter(c => inv.some(p => p.condition === c)).map(c => [c, c])) +
    sel('location', 'All locations', [...tally('storageLocation', locKey).map(([k, v]) => [k, `${v.label} (${v.n})`]), ...(noLoc ? [['-', `No location (${noLoc})`]] : [])]) +
    `<label class="inv-select sort"><span class="sr-only">Sort</span><select onchange="setInvFilter('sort', this.value)">${INV_SORTS.map(([v, l]) => `<option value="${v}" ${v === f.sort ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  const active = ['category', 'brand', 'condition', 'location'].filter(k => f[k]).length + (q ? 1 : 0);
  document.getElementById('invClear').hidden = !active;
  const badge = document.getElementById('invFilterCount');
  if (badge) { badge.textContent = active; badge.hidden = !active; }

  // Summary
  const inStock = inv.filter(p => Number(p.stock) > 0);
  const units = inStock.reduce((t, p) => t + (Number(p.stock) || 0), 0);
  const value = inStock.reduce((t, p) => t + (Number(p.price) || 0) * (Number(p.stock) || 0), 0);
  document.getElementById('invSummary').textContent =
    `${inStock.length} item${inStock.length === 1 ? '' : 's'} in stock · ${units} unit${units === 1 ? '' : 's'} · $${Math.round(value).toLocaleString('en-US')} at asking price`;

  // Sort / group
  const byName = (a, b) => String(a.name).localeCompare(String(b.name));
  const sorters = {
    newest: (a, b) => String(b.createdAt || b.id).localeCompare(String(a.createdAt || a.id)),
    name: byName,
    'price-desc': (a, b) => (Number(b.price) || 0) - (Number(a.price) || 0),
    'price-asc': (a, b) => (Number(a.price) || 0) - (Number(b.price) || 0),
  };
  const groupBy = { category: p => categoryLabel(p.category), brand: p => String(p.brand || '').trim() || 'No brand', location: p => String(p.storageLocation || '').trim() || 'No location' }[f.sort];
  // In "All", sold-out items go last
  const stockFirst = (a, b) => (Number(b.stock) > 0) - (Number(a.stock) > 0);
  const rows = [...list].sort((a, b) => stockFirst(a, b) || (sorters[f.sort] || byName)(a, b));

  function row(p) {
    const id = esc(p.id);
    const img = String(p.imageUrl || '').split(/[\s,]+/).filter(Boolean)[0] || String(p.internalPhotos || '').split(/[\s,]+/).filter(Boolean)[0];
    const issues = invIssues(p);
    const imgJob = typeof imageJobs !== 'undefined' && imageJobs.has(p.id);
    const priceJob = typeof priceJobs !== 'undefined' && priceJobs.has(p.id);
    const specJob = typeof specJobs !== 'undefined' && specJobs.has(p.id);
    const tags = [
      p.draft ? '<span class="inv-flag draft" title="Hidden from the website until you publish it">Draft</span>' : '',
      ...issues.map(([t, why]) => t === 'No web image' && imgJob ? '<span class="inv-flag busy">Finding image…</span>' : `<span class="inv-flag" title="${esc(why)}">${t}</span>`),
      specJob ? '<span class="inv-flag busy">Looking up specs…</span>' : p.specsNote ? `<span class="inv-flag" title="${esc(p.specsNote)}">Specs not found</span>` : '',
    ].join('');
    return `<tr class="${Number(p.stock) <= 0 ? 'faded' : ''}">
      <td class="c-thumb"><button class="inv-thumb" onclick="openProductEditor('${id}')" title="Edit / add photos">${img ? `<img src="${esc(img)}" alt="" loading="lazy" />` : ic('camera')}</button></td>
      <td class="wrap c-name">
        <button class="inv-name" onclick="openProductEditor('${id}')">${esc(p.name || 'Untitled')}</button>
        <div class="inv-meta">${esc([p.brand, categoryLabel(p.category), p.model && '#' + p.model].filter(Boolean).join(' · '))}</div>
        ${tags ? `<div class="inv-flags">${tags}</div>` : ''}
      </td>
      <td class="c-cond"><span class="cond-tag ${(p.condition || '').startsWith('New') ? 'new' : ''}">${esc(p.condition || '—')}</span></td>
      <td class="c-loc">${esc(p.storageLocation) || '<span class="muted">—</span>'}</td>
      <td class="c-price" data-label="Price $"><input type="number" inputmode="decimal" id="price_${id}" value="${esc(p.price)}" data-orig="${esc(p.price)}" min="0" class="mini-input inv-edit" style="width:84px" aria-label="Price for ${esc(p.name)}" />${priceJob ? '<div class="inv-range busy">Researching…</div>' : p.priceResearch && p.priceResearch.low ? `<div class="inv-range" title="Suggested $${p.priceResearch.suggested} · MSRP $${p.priceResearch.msrp || '—'} · researched ${esc(new Date(p.priceResearch.at).toLocaleDateString())}">$${p.priceResearch.low}–${p.priceResearch.high}</div>` : p.priceResearchNote ? `<div class="inv-range none" title="${esc(p.priceResearchNote)}">No price data</div>` : ''}${pricingInline(p)}</td>
      <td class="c-stock" data-label="Stock">
        <div class="stepper">
          <button onclick="adjustStock('${id}',-1)" aria-label="Less">${ic('minus')}</button>
          <input type="number" inputmode="numeric" id="stock_${id}" value="${esc(p.stock)}" data-orig="${esc(p.stock)}" min="0" class="mini-input inv-edit" aria-label="Stock for ${esc(p.name)}" />
          <button onclick="adjustStock('${id}',1)" aria-label="More">${ic('plus')}</button>
        </div>
      </td>
      <td class="row-actions c-act">
        <button class="action-btn" onclick="openProductEditor('${id}')" title="Edit details & photos">${ic('edit')}</button>
        <button class="action-btn" onclick="openListing('${id}')" title="Marketplace listing">${ic('megaphone')}</button>
        <button class="action-btn" onclick="openRecordSale('${id}')" title="Record a sale" ${Number(p.stock) <= 0 ? 'disabled' : ''}>${ic('dollar')}</button>
        <button class="action-btn danger" onclick="removeProduct('${id}')" title="Remove">${ic('trash')}</button>
      </td>
    </tr>`;
  }

  let html = '';
  if (groupBy) {
    const groups = new Map(); // "Ramona" and "ramona" are the same place
    rows.forEach(p => { const g = groupBy(p), k = g.toLowerCase(); if (!groups.has(k)) groups.set(k, { label: g, items: [] }); const grp = groups.get(k); grp.items.push(p); if (/^[a-z]/.test(grp.label) && /^[A-Z]/.test(g)) grp.label = g; });
    [...groups.values()].sort((a, b) => a.label.localeCompare(b.label)).forEach(({ label, items }) => {
      html += `<tr class="group-row"><td colspan="7">${esc(label)} <span>${items.length}</span></td></tr>` + items.sort(byName).map(row).join('');
    });
  } else html = rows.map(row).join('');
  if (!rows.length) {
    const msg = !inv.length ? 'No products yet.<br><small>Use “Bulk add” or “Add product” to list your first appliance.</small>'
      : active ? 'Nothing matches these filters. <button class="link-btn" onclick="clearInvFilters()">Clear filters</button>'
      : f.tab === 'attention' ? '🎉 Nothing needs attention — every in-stock item has a price, a website image, a model number and a location.'
      : 'Nothing here.';
    html = `<tr><td colspan="7" class="empty-row">${msg}</td></tr>`;
  }
  document.getElementById('inventoryTbody').innerHTML = html;
  updateInvSaveBar();
}

// Unsaved price / stock edits: a bar at the bottom offers to save them all
function updateInvSaveBar() {
  const bar = document.getElementById('invSaveBar');
  if (!bar) return;
  const n = inventoryEdits().length;
  bar.hidden = !n;
  bar.querySelector('[data-count]').textContent = `${n} unsaved change${n === 1 ? '' : 's'}`;
}
document.addEventListener('input', e => { if (e.target.closest?.('#inventoryTbody')) updateInvSaveBar(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.closest?.('#inventoryTbody .inv-edit')) { e.preventDefault(); saveAllInventory(); }
});
function discardInventoryEdits() { renderInventory(); showAdminToast('Changes discarded'); }
// ••• menus (Inventory, Sales, Repairs): one open at a time, closed by any click outside
function toggleMenu(id, force) {
  const menu = document.getElementById(id), btn = document.getElementById(id + 'Btn');
  if (!menu) return;
  const open = force !== undefined ? force : menu.hidden;
  document.querySelectorAll('.inv-menu').forEach(m => { if (m !== menu) { m.hidden = true; document.getElementById(m.id + 'Btn')?.setAttribute('aria-expanded', 'false'); } });
  menu.hidden = !open; btn?.setAttribute('aria-expanded', String(open));
}
function toggleInvMenu(force) { toggleMenu('invMenu', force); }
document.addEventListener('click', e => {
  const inside = e.target.closest('.inv-more');
  document.querySelectorAll('.inv-menu').forEach(m => {
    if (!m.hidden && (!inside || !inside.contains(m) || e.target.closest('.inv-menu button'))) toggleMenu(m.id, false);
  });
});
function toggleInvFilters() {
  const box = document.getElementById('invFilterBox');
  box.classList.toggle('open');
  document.getElementById('invFilterBtn').setAttribute('aria-expanded', String(box.classList.contains('open')));
}

function adjustStock(productId, delta) {
  const input = document.getElementById('stock_' + productId);
  input.value = Math.max(0, (parseInt(input.value) || 0) + delta);
  updateInvSaveBar();
}

// Unsaved edits in the Inventory table: { id, price?, stock?, expectStock } for rows that changed
function inventoryEdits(onlyId) {
  const edits = [];
  document.querySelectorAll('#inventoryTbody tr').forEach(tr => {
    const pi = tr.querySelector('[id^="price_"]'), si = tr.querySelector('[id^="stock_"]');
    if (!pi || !si) return;
    const id = pi.id.slice(6);
    if (onlyId && id !== onlyId) return;
    const e = { id };
    if (pi.value.trim() !== '' && pi.value !== pi.dataset.orig && !isNaN(parseFloat(pi.value))) e.price = Math.max(0, parseFloat(pi.value));
    if (si.value.trim() !== '' && si.value !== si.dataset.orig && !isNaN(parseInt(si.value))) {
      e.stock = Math.max(0, parseInt(si.value)); e._expectStock = Number(si.dataset.orig) || 0;
    }
    if (e.price !== undefined || e.stock !== undefined) edits.push(e);
  });
  return edits;
}
function inventoryHasUnsaved() {
  const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#inventoryTbody');
  return !!focused || inventoryEdits().length > 0;
}
// Re-draw the Inventory table unless it would throw away something being typed
let inventoryRenderPending = false;
function renderInventorySafely() {
  if (inventoryHasUnsaved()) { inventoryRenderPending = true; return; }
  inventoryRenderPending = false;
  renderInventory();
}
document.addEventListener('focusout', () => setTimeout(() => { if (inventoryRenderPending) renderInventorySafely(); }, 200));

function applyInventoryEdits(edits, reason) {
  if (!edits.length) return showAdminToast('Nothing changed');
  const saved = getStore('inventory');
  edits.forEach(e => {
    const p = saved.find(x => x.id === e.id);
    if (!p) return;
    if (e.price !== undefined) p.price = e.price;
    if (e.stock !== undefined) p.stock = e.stock;
  });
  setStore('inventory', saved);
  syncStorefront();
  renderInventory();
  saveRemote('inventory', edits, reason);
  showAdminToast(edits.length === 1 ? `✅ ${saved.find(x => x.id === edits[0].id)?.name || 'Product'} updated` : `✅ Saved ${edits.length} products`);
}
function saveInventoryRow(productId) { applyInventoryEdits(inventoryEdits(productId), 'row Save button'); }
function saveAllInventory() { applyInventoryEdits(inventoryEdits(), 'Save All'); }

function removeProduct(productId) {
  const inv  = getInventory();
  const item = inv.find(i => i.id === productId);
  if (!item || !confirm(`Remove "${item.name}" from inventory?`)) return;
  setStore('inventory', getStore('inventory').filter(i => i.id !== productId));
  syncStorefront();
  renderInventory();
  deleteRemote('inventory', [productId]);
  showAdminToast(`🗑️ ${item.name} removed`);
}

// ─── GOOGLE SHEETS SETTINGS ───
function setSheetsState(state) {
  sheetsState = state;
  const dot = document.querySelector('.sheets-dot');
  const label = document.getElementById('sheetsStatusLabel');
  if (dot) {
    dot.classList.toggle('connected', state === 'ok');
    dot.classList.toggle('error', state === 'error' || state === 'nokey');
  }
  if (label) label.textContent = { ok: 'Sheets connected', error: 'Sheets offline', nokey: 'Staff key needed', idle: 'Google Sheets' }[state];
}

function openSheetsModal() {
  document.getElementById('sheetsUrlInput').value = SHEETS_URL;
  document.getElementById('sheetsKeyInput').value = getAdminKey();
  document.getElementById('sheetsModal').style.display = 'flex';
}

async function saveSheetUrl() {
  const url = document.getElementById('sheetsUrlInput').value.trim();
  const key = document.getElementById('sheetsKeyInput').value.trim();
  if (!url) return showAdminToast('⚠️ Enter the Apps Script URL');
  localStorage.setItem('oa_sheets_url', url);
  localStorage.setItem('oa_admin_key', key);
  SHEETS_URL = url;
  document.getElementById('sheetsModal').style.display = 'none';
  await pullFromSheets();
}

// ─── LEDGER ───
function filterByDate(items, period) {
  const now = new Date();
  return items.filter(item => {
    const d = new Date(item.timestamp);
    if (period === 'today') return d.toDateString() === now.toDateString();
    if (period === 'week') { const w = new Date(now); w.setDate(now.getDate()-7); return d >= w; }
    if (period === 'month') return d.getMonth()===now.getMonth() && d.getFullYear()===now.getFullYear();
    if (period === 'year') return d.getFullYear()===now.getFullYear();
    return true;
  });
}

// ─── REPAIR REVENUE ───
function getRepairRevenue() { return getStore('repair_revenue'); }
function setRepairRevenue(arr) { setStore('repair_revenue', arr); }

function showAddRepairRevenueModal() {
  const today = new Date().toISOString().slice(0,10);
  document.getElementById('rr-date').value = today;
  ['rr-desc','rr-customer','rr-amount','rr-notes'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('repairRevModal').style.display = 'flex';
}

function saveRepairRevenue() {
  const date     = document.getElementById('rr-date').value;
  const desc     = document.getElementById('rr-desc').value.trim();
  const customer = document.getElementById('rr-customer').value.trim();
  const amount   = parseFloat(document.getElementById('rr-amount').value) || 0;
  const notes    = document.getElementById('rr-notes').value.trim();
  if (!desc || amount <= 0) return showAdminToast('⚠️ Description and amount required');
  const arr = getRepairRevenue();
  arr.unshift({ id: 'RR-'+Date.now(), date, desc, customer, amount, notes, timestamp: new Date().toISOString() });
  setRepairRevenue(arr);
  saveRemote('repairRevenue', [arr[0]]);
  document.getElementById('repairRevModal').style.display = 'none';
  renderLedger();
  showAdminToast('✅ Repair revenue added!');
}

function deleteRepairRevenue(id) {
  if (!confirm('Delete this entry?')) return;
  setRepairRevenue(getRepairRevenue().filter(r => r.id !== id));
  renderLedger();
  deleteRemote('repairRevenue', [id]);
}

function switchLedgerTab(tab) {
  document.getElementById('ledger-panel-sales').style.display   = tab === 'sales'   ? 'block' : 'none';
  document.getElementById('ledger-panel-repairs').style.display = tab === 'repairs' ? 'block' : 'none';
  document.getElementById('ledger-tab-sales')?.classList.toggle('active', tab === 'sales');
  document.getElementById('ledger-tab-repairs')?.classList.toggle('active', tab === 'repairs');
}

function generateRepairInvoice(id) {
  const r = getRepairRevenue().find(r => r.id === id);
  if (!r) return;
  const invNum = r.id.replace('RR-','RINV-');
  document.getElementById('invoiceContent').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:2.5rem;padding-bottom:1.5rem;border-bottom:2px solid #eee">
      <div>
        <div style="font-size:1.6rem;font-weight:800;color:#1a2e44">Oceanside Appliance</div>
        <div style="color:#666;font-size:.82rem;margin-top:.3rem">1016 S Tremont St, Oceanside, CA 92054</div>
        <div style="color:#666;font-size:.82rem">(760) 754-8200 · oceansideappliance96@gmail.com</div>
      </div>
      <div style="text-align:right">
        <div style="font-size:.7rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#1a7fc1">Repair Invoice</div>
        <div style="font-size:1.3rem;font-weight:700;color:#1a2e44">${esc(invNum)}</div>
        <div style="font-size:.8rem;color:#666;margin-top:.25rem">Date: ${esc(r.date)}</div>
      </div>
    </div>
    <div style="margin-bottom:2rem">
      <div style="font-size:.68rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#999;margin-bottom:.4rem">Bill To</div>
      <div style="font-weight:600;color:#1a2e44">${esc(r.customer||'Customer')}</div>
    </div>
    <table style="width:100%;border-collapse:collapse;margin-bottom:1.5rem">
      <thead><tr style="background:#f8f9fa">
        <th style="text-align:left;padding:.6rem .8rem;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:#666;border-bottom:2px solid #eee">Service Description</th>
        <th style="text-align:right;padding:.6rem .8rem;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:#666;border-bottom:2px solid #eee">Amount</th>
      </tr></thead>
      <tbody>
        <tr><td style="padding:.7rem .8rem;font-size:.88rem;color:#333">${esc(r.desc)}</td><td style="padding:.7rem .8rem;font-size:.88rem;text-align:right;color:#333">$${r.amount.toFixed(2)}</td></tr>
        ${r.notes ? '<tr><td colspan="2" style="padding:.5rem .8rem;font-size:.78rem;color:#888;font-style:italic">'+esc(r.notes)+'</td></tr>' : ''}
      </tbody>
    </table>
    <div style="display:flex;justify-content:flex-end">
      <div style="width:220px;border-top:2px solid #eee">
        <div style="display:flex;justify-content:space-between;padding:.75rem 0;font-size:1.05rem;font-weight:700;color:#1a2e44"><span>Total</span><span>$${r.amount.toFixed(2)}</span></div>
      </div>
    </div>
    <div style="margin-top:2rem;padding:1rem;background:#f8f9fa;border-radius:8px;font-size:.78rem;color:#666;text-align:center">
      Thank you for choosing Oceanside Appliance · Est. 1996 · Serving all of San Diego
    </div>`;
  document.getElementById('invoiceOverlay').style.display = 'flex';
}

function renderLedger() {
  if (!document.querySelector('.seg-tabs button.active')) switchLedgerTab('sales');
  const period     = document.getElementById('ledgerFilter')?.value || 'all';
  const sales      = filterByDate(getSales(), period).sort((a,b) => new Date(b.timestamp)-new Date(a.timestamp));
  const repairRevs = filterByDate(getRepairRevenue().map(r => ({...r, timestamp: r.timestamp||r.date+'T00:00:00'})), period)
                       .sort((a,b) => new Date(b.timestamp)-new Date(a.timestamp));
  const salesRev  = sales.filter(o => o.status === 'completed').reduce((s, o) => s + (o.total||0), 0);
  const repairRev = repairRevs.reduce((s, r) => s + (r.amount||0), 0);
  document.getElementById('ledger-revenue').textContent    = '$' + salesRev.toLocaleString('en-US',{minimumFractionDigits:2});
  document.getElementById('ledger-repair-rev').textContent = '$' + repairRev.toLocaleString('en-US',{minimumFractionDigits:2});
  document.getElementById('ledger-total-rev').textContent  = '$' + (salesRev+repairRev).toLocaleString('en-US',{minimumFractionDigits:2});
  document.getElementById('ledger-orders').textContent     = sales.length;
  const fulfillLabel = f => f === 'delivery' ? 'Delivery' : f === 'view' ? 'Viewing' : 'Pickup';
  document.getElementById('ledgerTbody').innerHTML = sales.map(s => `<tr>
      <td><small>${formatDate(s.timestamp)}</small></td>
      <td><strong>${esc(s.orderId)}</strong></td>
      <td>${esc(s.firstName||'')} ${esc(s.lastName||'')}${s.email ? `<br><small>${esc(s.email)}</small>` : ''}</td>
      <td class="wrap" style="max-width:220px">${esc(s.items||'')}</td>
      <td><strong>$${(s.total||0).toLocaleString('en-US',{minimumFractionDigits:2})}</strong></td>
      <td>${fulfillLabel(s.fulfillment)}</td>
      <td>${statusDot(s.status || 'pending')}</td>
      <td><button class="card-btn small" onclick="generateInvoice('${esc(s.orderId)}')">${ic('file')} Invoice</button></td>
    </tr>`).join('') || '<tr><td colspan="8" class="empty-row">No sales in this period.</td></tr>';
  document.getElementById('repairRevTbody').innerHTML = repairRevs.map(r => `<tr>
    <td><small>${esc(r.date||'')}</small></td>
    <td class="wrap">${esc(r.desc||'')}</td>
    <td>${esc(r.customer||'—')}</td>
    <td><strong>$${(r.amount||0).toFixed(2)}</strong></td>
    <td><small>${esc(r.notes||'—')}</small></td>
    <td><button class="card-btn small" onclick="generateRepairInvoice('${esc(r.id)}')">${ic('file')} Invoice</button></td>
    <td><button class="action-btn danger" onclick="deleteRepairRevenue('${esc(r.id)}')" title="Delete">${ic('trash')}</button></td>
  </tr>`).join('') || '<tr><td colspan="7" class="empty-row">No repair income yet.<br><small>Use “Repair income” to log a completed service.</small></td></tr>';
}

function exportLedgerCSV() {
  const period = document.getElementById('ledgerFilter')?.value || 'all';
  const sales  = filterByDate(getSales(), period).sort((a,b) => new Date(b.timestamp)-new Date(a.timestamp));
  const rows   = [['Date','Order ID','Customer','Email','Items','Subtotal','Tax','Delivery','Total','Type','Status']];
  sales.forEach(s => {
    const sub = Math.max(0,(s.total||0)-(s.tax||0)-(s.deliveryFee||0));
    rows.push([formatDate(s.timestamp), s.orderId, `${s.firstName||''} ${s.lastName||''}`.trim(), s.email||'',
      s.items||'', sub.toFixed(2), (s.tax||0).toFixed(2), (s.deliveryFee||0).toFixed(2),
      (s.total||0).toFixed(2), s.fulfillment||'pickup', s.status||'pending']);
  });
  const csv = rows.map(r => r.map(csvCell).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
  a.download = `ledger-${new Date().toISOString().slice(0,10)}.csv`;
  a.click();
}

function generateInvoice(orderId) {
  const s = getSales().find(s => s.orderId === orderId);
  if (!s) return;
  const subtotal  = Math.max(0,(s.total||0)-(s.tax||0)-(s.deliveryFee||0));
  const lineItems = Array.isArray(s.lineItems) && s.lineItems.length
    ? s.lineItems.map(l => ({ text: `${l.name} × ${l.qty}`, amount: (l.price||0) * (l.qty||0) }))
    : (s.items||'').split(/\s*\|\s*|,\s*/).filter(Boolean).map(t => ({ text: t, amount: null }));
  const invNum    = orderId.replace('ORD-','INV-');
  document.getElementById('invoiceContent').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:2.5rem;padding-bottom:1.5rem;border-bottom:2px solid #eee">
      <div>
        <div style="font-size:1.6rem;font-weight:800;color:#1a2e44;letter-spacing:-.02em">Oceanside Appliance</div>
        <div style="color:#666;font-size:.82rem;margin-top:.3rem">1016 S Tremont St, Oceanside, CA 92054</div>
        <div style="color:#666;font-size:.82rem">(760) 754-8200 · oceansideappliance96@gmail.com</div>
      </div>
      <div style="text-align:right">
        <div style="font-size:.7rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#1a7fc1">Invoice</div>
        <div style="font-size:1.3rem;font-weight:700;color:#1a2e44">${esc(invNum)}</div>
        <div style="font-size:.8rem;color:#666;margin-top:.25rem">Date: ${formatDate(s.timestamp)}</div>
        <div style="margin-top:.5rem;padding:.3rem .7rem;background:${s.status==='completed'?'#27ae60':s.status==='cancelled'?'#c0392b':'#e67e22'};color:#fff;border-radius:5px;font-size:.72rem;font-weight:700;text-transform:uppercase;display:inline-block">${esc(s.status||'pending')}</div>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:1.5rem;margin-bottom:2rem">
      <div>
        <div style="font-size:.68rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#999;margin-bottom:.4rem">Bill To</div>
        <div style="font-weight:600;color:#1a2e44">${esc(s.firstName||'')} ${esc(s.lastName||'')}</div>
        <div style="font-size:.85rem;color:#555">${esc(s.email||'')}</div>
        <div style="font-size:.85rem;color:#555">${esc(s.phone||'')}</div>
        ${s.address?`<div style="font-size:.85rem;color:#555">${esc(s.address)}</div>`:''}
      </div>
      <div>
        <div style="font-size:.68rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#999;margin-bottom:.4rem">Fulfillment</div>
        <div style="font-weight:600;color:#1a2e44">${s.fulfillment==='delivery'?'🚚 Delivery & Installation':'🏪 Store Pickup'}</div>
        <div style="font-size:.68rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#999;margin-top:.75rem;margin-bottom:.4rem">Order Reference</div>
        <div style="font-size:.82rem;color:#1a7fc1;font-weight:600">${esc(s.orderId)}</div>
      </div>
    </div>
    <table style="width:100%;border-collapse:collapse;margin-bottom:1.5rem">
      <thead><tr style="background:#f8f9fa">
        <th style="text-align:left;padding:.6rem .8rem;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:#666;border-bottom:2px solid #eee">Description</th>
        <th style="text-align:right;padding:.6rem .8rem;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:#666;border-bottom:2px solid #eee">Amount</th>
      </tr></thead>
      <tbody>
        ${lineItems.map(item=>`<tr><td style="padding:.7rem .8rem;font-size:.88rem;border-bottom:1px solid #f0f0f0;color:#333">${esc(item.text)}</td><td style="padding:.7rem .8rem;font-size:.88rem;border-bottom:1px solid #f0f0f0;text-align:right;color:#333">${item.amount === null ? '—' : '$' + item.amount.toFixed(2)}</td></tr>`).join('')}
        ${s.fulfillment==='delivery'&&s.deliveryFee>0?`<tr><td style="padding:.7rem .8rem;font-size:.88rem;border-bottom:1px solid #f0f0f0;color:#333">Delivery & Installation</td><td style="padding:.7rem .8rem;font-size:.88rem;border-bottom:1px solid #f0f0f0;text-align:right;color:#333">$${(s.deliveryFee||0).toFixed(2)}</td></tr>`:''}
      </tbody>
    </table>
    <div style="display:flex;justify-content:flex-end">
      <div style="width:260px">
        <div style="display:flex;justify-content:space-between;padding:.5rem 0;border-bottom:1px solid #eee;font-size:.88rem"><span style="color:#666">Subtotal</span><span>$${subtotal.toFixed(2)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:.5rem 0;border-bottom:1px solid #eee;font-size:.88rem"><span style="color:#666">Tax (8.25%)</span><span>$${(s.tax||0).toFixed(2)}</span></div>
        ${s.fulfillment==='delivery'&&s.deliveryFee>0?`<div style="display:flex;justify-content:space-between;padding:.5rem 0;border-bottom:1px solid #eee;font-size:.88rem"><span style="color:#666">Delivery & Installation</span><span>$${(s.deliveryFee||0).toFixed(2)}</span></div>`:''}
        <div style="display:flex;justify-content:space-between;padding:.75rem 0;font-size:1.05rem;font-weight:700;color:#1a2e44"><span>Total</span><span>$${(s.total||0).toFixed(2)}</span></div>
      </div>
    </div>
    <div style="margin-top:2rem;padding:1rem;background:#f8f9fa;border-radius:8px;font-size:.78rem;color:#666;text-align:center">
      Thank you for choosing Oceanside Appliance · Est. 1996 · Serving all of San Diego
    </div>`;
  document.getElementById('invoiceOverlay').style.display = 'flex';
}

function csvCell(v) {
  const t = String(v ?? '');
  return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}

function exportCSV(type) {
  let rows = [], headers = [], filename = '';
  if (type === 'sales') {
    headers = ['Order ID', 'Customer', 'Phone', 'Email', 'Items', 'Total', 'Date', 'Status'];
    rows = getSales().map(s => [s.orderId, `${s.firstName||''} ${s.lastName||''}`, s.phone, s.email, s.items, s.total, s.timestamp, s.status]);
    filename = 'sales_export.csv';
  } else if (type === 'repairs') {
    headers = ['Ticket ID', 'Type', 'First Name', 'Last Name', 'Phone', 'Email', 'Address', 'Appliance', 'Brand', 'Description', 'Date', 'Status'];
    rows = getRepairs().map(r => [r.ticketId, r.requestType || 'Repair', r.firstName, r.lastName, r.phone, r.email, r.address, r.applianceType, r.brand, r.description, r.timestamp, r.status]);
    filename = 'repair_requests_export.csv';
  } else if (type === 'inventory') {
    headers = ['ID', 'Product', 'Brand', 'Category', 'Condition', 'Price', 'Stock', 'Location'];
    rows = getInventory().map(i => [i.id, i.name, i.brand, i.category, i.condition, i.price, i.stock, i.storageLocation]);
    filename = 'inventory_export.csv';
  }

  const csv = [headers, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  showAdminToast(`📥 ${filename} downloaded!`);
}

// ─── UTILITIES ───
function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  // "Nov 8, 6:40 PM" this year; "Nov 8, 2025" for older dates
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return thisYear ? d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                  : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

let adminToastTimer;
function showAdminToast(msg) {
  let toast = document.getElementById('adminToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'adminToast';
    toast.className = 'toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(adminToastTimer);
  adminToastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

// ─── INIT ───
document.addEventListener('DOMContentLoaded', () => {
  // Scrub older full-record caches without replacing fresh public catalog data.
  try {
    const cached = JSON.parse(localStorage.getItem('oa_products_cache') || 'null');
    if (cached && Array.isArray(cached.products)) localStorage.setItem('oa_products_cache', JSON.stringify({at:cached.at,products:cached.products.filter(p=>p&&!p.draft).map(OAPricing.projectPublic)}));
    setStore('inventory',getStore('inventory'));
  } catch {}
  renderDashboard();

  // Sidebar navigation
  document.querySelectorAll('.sidebar-link[data-tab]').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      showTab(link.dataset.tab);
    });
  });

  document.getElementById('sheetsStatus')?.addEventListener('click', openSheetsModal);

  // Links like …/staff-9k2x/#listings/facebook open that page directly (used by the Claude instructions)
  const route = location.hash.slice(1).split('/');
  if (route[0] === 'listings') { if (MARKET[route[1]]) lqFilter.platform = route[1]; if (['review', 'topost', 'posted', 'takedown'].includes(route[2])) lqFilter.tab = route[2]; showTab('listings'); }

  if (document.getElementById('adminLoginScreen')?.style.display === 'none') {
    if (!getAdminKey()) { setSheetsState('nokey'); openSheetsModal(); }
    else pullFromSheets({ silent: true });
  }

  // Stay up to date while the panel is open (unsaved inventory edits are never overwritten —
  // see renderInventorySafely). Also refresh as soon as you come back to the tab.
  setInterval(() => {
    if (document.visibilityState === 'visible' && getAdminKey() && !document.querySelector('.am-overlay')) pullFromSheets({ silent: true });
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getAdminKey()) pullFromSheets({ silent: true });
  });
});
