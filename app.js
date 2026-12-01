/* =========================================================================
   OpportunityOS — Frontend application logic
   Frontend talks to Supabase directly for CRUD (RLS-enforced).
   AI / discovery / automation work happens in Edge Functions.
   ========================================================================= */

// ---------- CONFIG (public values only) ----------
const SUPABASE_URL = 'https://xuwckxwgbbhpznryloua.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_mYGJDXWPnvX3dzbauuA9vg_NWjXt0ks';
// -------------------------------------------------

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ---------- State ----------
const state = {
  user: null,
  profile: null,
  currentPage: 'overview',
  cache: {},
};

// ---------- Utilities ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const fmtDate = (d) => {
  if (!d) return '—';
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
const fmtDateTime = (d) => {
  if (!d) return '—';
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? '—' : dt.toLocaleString();
};
const todayISO = () => new Date().toISOString().slice(0, 10);
const uid = () => crypto.randomUUID();

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast ' + kind;
  t.classList.remove('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), 3200);
}

function openModal({ title, body, footer = '', onMount }) {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <h3>${esc(title)}</h3>
          <button class="btn btn-ghost btn-sm" id="modal-close">✕</button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-footer">${footer || '<button class="btn btn-secondary" id="modal-cancel">Close</button>'}</div>
      </div>
    </div>`;
  const onKey = (e) => { if (e.key === 'Escape') wrappedClose(); };
  const wrappedClose = () => {
    document.removeEventListener('keydown', onKey);
    root.innerHTML = '';
  };
  document.addEventListener('keydown', onKey);
  $('#modal-close').onclick = wrappedClose;
  const cancel = $('#modal-cancel');
  if (cancel) cancel.onclick = wrappedClose;
  $('#modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') wrappedClose();
  });
  if (onMount) onMount({ close: wrappedClose });
  return { close: wrappedClose };
}

function readForm(container) {
  const data = {};
  $$('[data-name]', container).forEach((el) => {
    data[el.dataset.name] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return data;
}

function arrayFromComma(str) {
  return (str || '').split(',').map((s) => s.trim()).filter(Boolean);
}

async function invalidateMatches() {
  if (!state.user) return;
  const { error } = await sb.from('opportunity_matches').delete().eq('user_id', state.user.id);
  if (error) {
    console.error('Failed to invalidate matches:', error);
    toast('Warning: could not clear old matches', 'err');
    return;
  }
  state.cache.discoverMatching = false;
  state.cache.discoverAttempted = new Set();
}

// ---------- Auth ----------
async function initAuth() {
  try {
    const { data } = await sb.auth.getSession();
    if (data?.session?.user) {
      state.user = data.session.user;
      await onSignedIn();
    } else {
      showAuth();
    }
  } catch (err) {
    console.error('initAuth failed', err);
    showAuth();
  }
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') showAuth();
    if (event === 'SIGNED_IN' && session?.user && !state.user) {
      state.user = session.user;
      onSignedIn();
    }
  });
}

function showAuth() {
  state.user = null;
  state.profile = null;
  state.cache = {};
  $('#auth-screen').classList.remove('hidden');
  $('#app-shell').classList.add('hidden');
}

async function onSignedIn() {
  $('#auth-screen').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');
  $('#user-email').textContent = state.user.email || '';
  const initial = (state.user.email || 'U').slice(0, 1).toUpperCase();
  $('#user-avatar').textContent = initial;
  await loadProfile();
  $('#user-name').textContent = state.profile?.full_name || state.user.email?.split('@')[0] || 'User';
  navigate(location.hash.replace('#', '') || 'overview');
}

async function loadProfile() {
  const { data, error } = await sb.from('profiles').select('*').eq('user_id', state.user.id).maybeSingle();
  if (error) { console.error(error); return; }
  state.profile = data;
}

// Auth form
let authMode = 'signin';
$$('[data-authtab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    authMode = btn.dataset.authtab;
    $$('[data-authtab]').forEach((b) => b.classList.toggle('active', b === btn));
    $('#auth-name-wrap').classList.toggle('hidden', authMode !== 'signup');
    $('#auth-submit').textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
  });
});

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#auth-email').value.trim();
  const password = $('#auth-password').value;
  const name = $('#auth-name').value.trim();
  const msg = $('#auth-msg');
  msg.className = 'auth-msg';
  msg.textContent = '';
  const btn = $('#auth-submit');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Working…';
  try {
    if (authMode === 'signup') {
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { full_name: name } },
      });
      if (error) throw error;
      if (data.session) {
        msg.className = 'auth-msg ok';
        msg.textContent = 'Account created. Loading…';
      } else {
        msg.className = 'auth-msg ok';
        msg.textContent = 'Check your email to verify your account, then sign in.';
      }
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) {
    msg.className = 'auth-msg err';
    msg.textContent = err.message || 'Authentication failed';
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
  }
});

$('#auth-forgot').addEventListener('click', async () => {
  const email = $('#auth-email').value.trim();
  if (!email) return toast('Enter your email first', 'err');
  const { error } = await sb.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + window.location.pathname + '#reset',
  });
  if (error) return toast(error.message, 'err');
  toast('Password reset link sent to your email', 'ok');
});

$('#logout-btn').addEventListener('click', async () => {
  await sb.auth.signOut();
  location.hash = '';
  location.reload();
});

// ---------- Router ----------
const PAGES = {
  overview: renderOverview,
  discover: renderDiscover,
  recommended: renderRecommended,
  approvals: renderApprovals,
  applications: renderApplications,
  'resume-studio': renderResumeStudio,
  'document-studio': renderDocumentStudio,
  profile: renderProfile,
  projects: renderProjects,
  documents: renderDocuments,
  calendar: renderCalendar,
  sources: renderSources,
  automation: renderAutomation,
  analytics: renderAnalytics,
  settings: renderSettings,
};

const PAGE_TITLES = {
  overview: 'Overview', discover: 'Explore', recommended: 'Recommended',
  approvals: 'Approval Queue', applications: 'My Applications',
  'resume-studio': 'Resume Studio', 'document-studio': 'Document Studio',
  profile: 'Master Profile', projects: 'My Projects', documents: 'Documents',
  calendar: 'Calendar', sources: 'Sources', automation: 'Automation',
  analytics: 'Analytics', settings: 'Settings',
};

async function navigate(page) {
  if (!state.user) return;
  if (!PAGES[page]) page = 'overview';
  state.currentPage = page;
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === page));
  $('#topbar-title').textContent = PAGE_TITLES[page] || 'Overview';
  const view = $('#view');
  $('#modal-root').innerHTML = '';
  view.innerHTML = `<div class="empty"><p><span class="spinner dark"></span> Loading…</p></div>`;
  try {
    const html = await PAGES[page]();
    view.innerHTML = html;
    if (window.innerWidth < 820) $('#sidebar').classList.remove('open');
    // dispatch page-ready event for binders
    window.dispatchEvent(new CustomEvent('page-ready', { detail: { page } }));
  } catch (err) {
    console.error(err);
    view.innerHTML = `<div class="empty"><h3>Something went wrong</h3><p>${esc(err.message || err)}</p></div>`;
  }
}

window.addEventListener('hashchange', () => navigate(location.hash.replace('#', '') || 'overview'));
$('#menu-toggle').addEventListener('click', () => $('#sidebar').classList.toggle('open'));

// ============================================================
// PAGES
// ============================================================

// ---------- Overview ----------
async function renderOverview() {
  const [appsRes, matchesRes, oppsRes, notifRes] = await Promise.all([
    sb.from('applications').select('id,status,opportunity_id,created_at').eq('user_id', state.user.id),
    sb.from('opportunity_matches').select('id,score,eligibility_status').eq('user_id', state.user.id),
    sb.from('opportunities').select('id,deadline', { count: 'exact' }).eq('availability_status', 'open'),
    sb.from('notifications').select('*').eq('user_id', state.user.id).eq('read', false).order('created_at', { ascending: false }).limit(5),
  ]);
  const apps = appsRes.data || [];
  const matches = matchesRes.data || [];
  const oppsCount = oppsRes.count || 0;
  const notifs = notifRes.data || [];

  const kpi = (label, value, sub) => `
    <div class="card kpi">
      <div class="kpi-label">${esc(label)}</div>
      <div class="kpi-value">${esc(value)}</div>
      ${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ''}
    </div>`;

  const strong = matches.filter((m) => m.score >= 70).length;
  const awaiting = apps.filter((a) => ['awaiting_approval', 'approved'].includes(a.status)).length;
  const submitted = apps.filter((a) => ['submitted', 'interview', 'offer'].includes(a.status)).length;
  const interviews = apps.filter((a) => a.status === 'interview').length;

  const upcoming = (await sb.from('opportunities')
    .select('id,title,organization,deadline')
    .eq('availability_status', 'open')
    .not('deadline', 'is', null)
    .gte('deadline', todayISO())
    .order('deadline', { ascending: true })
    .limit(5)).data || [];

  return `
    <div class="stack" style="gap:20px">
      <div class="grid cols-4">
        ${kpi('Opportunities', oppsCount, 'open in database')}
        ${kpi('Strong matches', strong, 'score ≥ 70')}
        ${kpi('Awaiting review', awaiting, 'applications')}
        ${kpi('Submitted', submitted, interviews ? interviews + ' interview(s)' : 'confirmed only')}
      </div>
      <div class="split">
        <div class="stack">
          <div class="card">
            <div class="card-header"><h3>Daily briefing</h3><span class="pill accent">AI</span></div>
            ${await renderBriefing()}
          </div>
          <div class="card">
            <div class="card-header"><h3>Upcoming deadlines</h3><a href="#discover" class="btn btn-ghost btn-sm">Discover</a></div>
            ${upcoming.length ? `<div class="list">${upcoming.map((o) => `
              <div class="list-item">
                <div class="list-item-header">
                  <div>
                    <div class="list-item-title">${esc(o.title)}</div>
                    <div class="list-item-sub">${esc(o.organization || '')}</div>
                  </div>
                  <span class="pill warn">${fmtDate(o.deadline)}</span>
                </div>
              </div>`).join('')}</div>` : `<div class="empty"><p>No upcoming deadlines yet. Add opportunities or run a source sync.</p></div>`}
          </div>
        </div>
        <div class="stack">
          <div class="card">
            <div class="card-header"><h3>Notifications</h3></div>
            ${notifs.length ? notifs.map((n) => `
              <div class="list-item" style="padding:10px">
                <div class="list-item-title" style="font-size:13px">${esc(n.title)}</div>
                <div class="list-item-sub">${esc(n.body || '')}</div>
              </div>`).join('') : `<p class="muted">No unread notifications.</p>`}
          </div>
          <div class="card">
            <div class="card-header"><h3>Profile completeness</h3></div>
            ${profileCompletenessHTML()}
          </div>
        </div>
      </div>
    </div>`;
}

async function renderBriefing() {
  const recs = await sb.from('opportunity_matches')
    .select('score,opportunity_id,opportunities(id,title,organization,deadline)')
    .eq('user_id', state.user.id)
    .order('score', { ascending: false })
    .limit(5);
  const rows = recs.data || [];
  if (!rows.length) {
    return `<div class="empty"><p>No matches yet. Add opportunities and run matching from the Discover page.</p></div>`;
  }
  return `<div class="list">${rows.map((m) => `
    <div class="list-item">
      <div class="list-item-header">
        <div>
          <div class="list-item-title">${esc(m.opportunities?.title || 'Opportunity')}</div>
          <div class="list-item-sub">${esc(m.opportunities?.organization || '')} · Deadline ${fmtDate(m.opportunities?.deadline)}</div>
        </div>
        <div class="score-badge">${m.score}</div>
      </div>
    </div>`).join('')}</div>`;
}

function profileCompletenessHTML() {
  const checks = [
    [state.profile?.full_name, 'Personal name'],
    [state.profile?.phone, 'Contact phone'],
    [state.profile?.country, 'Country'],
    [state.profile?.summary, 'Professional summary'],
  ];
  const done = checks.filter(([v]) => !!v).length;
  const pct = Math.round((done / checks.length) * 100);
  return `
    <div style="height:8px;background:var(--surface-2);border-radius:99px;overflow:hidden;margin-bottom:10px">
      <div style="width:${pct}%;height:100%;background:var(--accent)"></div>
    </div>
    <p class="muted" style="margin-bottom:10px">${pct}% of key fields completed.</p>
    <div class="list">${checks.map(([v, label]) => `
      <div style="display:flex;justify-content:space-between;font-size:13px">
        <span>${esc(label)}</span><span>${v ? '✓' : '—'}</span>
      </div>`).join('')}</div>
    <div style="margin-top:12px"><a href="#profile" class="btn btn-secondary btn-sm">Edit profile</a></div>`;
}

// ---------- Discover ----------
async function renderDiscover() {
  const query = state.cache.discoverQuery || '';
  const category = state.cache.discoverCategory || '';
  if (!state.cache.discoverAttempted) state.cache.discoverAttempted = new Set();
  const [{ data: opps, error }, { data: matches }, { data: apps }] = await Promise.all([
    sb.from('opportunities')
      .select('id,title,organization,category,country,location,remote,deadline,availability_status,application_url,source_url')
      .order('created_at', { ascending: false })
      .limit(200),
    sb.from('opportunity_matches').select('opportunity_id,score,eligibility_status').eq('user_id', state.user.id),
    sb.from('applications').select('id,opportunity_id,status').eq('user_id', state.user.id),
  ]);
  if (error) throw error;

  const matchMap = new Map((matches || []).map((m) => [m.opportunity_id, m]));
  const appMap = new Map((apps || []).map((a) => [a.opportunity_id, a]));
  const allOpps = opps || [];
  const pending = allOpps.filter((o) => !matchMap.has(o.id) && o.availability_status === 'open' && !state.cache.discoverAttempted.has(o.id)).slice(0, 20);

  if (pending.length && !state.cache.discoverMatching) {
    state.cache.discoverMatching = true;
    (async () => {
      for (const o of pending) {
        state.cache.discoverAttempted.add(o.id);
        try {
          const { data, error: e } = await sb.functions.invoke('eligibility-engine', { body: { opportunity_id: o.id } });
          if (!e && data && !data.error) matchMap.set(o.id, { opportunity_id: o.id, score: data.score, eligibility_status: data.eligibility_status });
        } catch (_) { }
      }
      state.cache.discoverMatching = false;
      if (state.currentPage === 'discover') navigate('discover');
    })();
  }

  const list = allOpps.filter((o) => {
    if (category && o.category !== category) return false;
    if (!query) return true;
    const q = query.toLowerCase();
    return (o.title || '').toLowerCase().includes(q) || (o.organization || '').toLowerCase().includes(q);
  });

  const rows = list.map((o) => {
    const m = matchMap.get(o.id);
    const a = appMap.get(o.id);
    const score = m ? m.score : '—';
    const elig = m ? m.eligibility_status : 'pending';
    const eligPill = { eligible: 'ok', possibly_eligible: 'warn', not_eligible: 'err' }[elig] || '';
    const appStatus = a ? a.status : '';
    const appPill = { submitted: 'ok', interview: 'ok', offer: 'ok', rejected: 'err', awaiting_approval: 'warn', approved: 'accent', drafting: 'warn' }[appStatus] || '';
    const action = a
      ? `<span class="pill ${appPill}">${esc(appStatus)}</span> <button class="btn btn-secondary btn-sm" data-view-app="${a.id}">View</button>`
      : `<button class="btn btn-primary btn-sm" data-apply="${o.id}">Apply</button>`;
    return `
    <tr>
      <td>
        <div style="font-weight:600">${esc(o.title)}</div>
        <div class="muted" style="font-size:12px">${esc(o.organization || '')}</div>
      </td>
      <td>${esc(o.category || '—')}</td>
      <td>${esc(o.country || '—')}${o.remote ? ' <span class="tag">Remote</span>' : ''}</td>
      <td>${fmtDate(o.deadline)}</td>
      <td>${m ? `<span class="pill ${eligPill}">${esc(elig)}</span> <span class="score-badge">${score}</span>` : `<span class="pill">analysing…</span>`}</td>
      <td class="actions">
        ${action}
        <a class="btn btn-ghost btn-sm" href="${esc(o.application_url || o.source_url || '#')}" target="_blank" rel="noopener">Open</a>
      </td>
    </tr>`;
  }).join('');

  return `
    <div class="stack" style="gap:16px">
      <div class="section-title">
        <h2>Explore opportunities</h2>
        <div style="display:flex;gap:8px">
          <button class="btn btn-secondary" id="add-opp-btn">Add manually</button>
          <button class="btn btn-primary" id="sync-sources-btn">Sync sources</button>
          <button class="btn btn-primary" id="global-analyse-btn" style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); box-shadow: 0 2px 6px rgba(16, 185, 129, 0.3);">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:4px;"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            Analyse & Search Web
          </button>
        </div>
      </div>
      <div class="card">
        <div class="row">
          <div class="field"><label>Search</label><input type="text" id="discover-q" value="${esc(query)}" placeholder="Title or organization…" /></div>
          <div class="field"><label>Category</label>
            <select id="discover-cat">
              <option value="">All categories</option>
              ${['Internship', 'Job', 'Scholarship', 'Fellowship', 'Research', 'Competition', 'Open Source', 'Startup', 'Grant', 'Student Programme', 'International', 'College'].map((c) => `<option value="${c}" ${category === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
      <div class="card">
        ${list.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Opportunity</th><th>Category</th><th>Location</th><th>Deadline</th><th>Match</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>` : `<div class="empty">
          <h3>No opportunities yet</h3>
          <p>Add one manually, or configure a source on the Sources page and run a sync.</p>
          <button class="btn btn-primary" id="empty-add-opp">Add opportunity</button>
        </div>`}
      </div>
    </div>`;
}

function bindDiscover() {
  const q = $('#discover-q');
  const cat = $('#discover-cat');
  const apply = () => {
    if (!q || !cat) return;
    state.cache.discoverQuery = q.value;
    state.cache.discoverCategory = cat.value;
    navigate('discover');
  };
  if (q) q.addEventListener('input', () => { clearTimeout(q._t); q._t = setTimeout(apply, 300); });
  if (cat) cat.addEventListener('change', apply);

  const addOpp = () => openOpportunityModal();
  $('#add-opp-btn')?.addEventListener('click', addOpp);
  $('#empty-add-opp')?.addEventListener('click', addOpp);

  $('#global-analyse-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Searching the web...';

    try {
      // 1. Fetch new opportunities via SerpAPI (discover-web edge function)
      const { data: web, error: webErr } = await sb.functions.invoke('discover-web', { body: {} });
      if (webErr) throw webErr;

      const added = web?.added || 0;
      if (added) toast(`Found ${added} new opportunities. Analysing...`, 'ok');

      // 2. Fetch unanalysed opportunities
      const { data: fresh } = await sb.from('opportunities')
        .select('id').eq('availability_status', 'open')
        .order('created_at', { ascending: false }).limit(30);

      // 3. Analyse them using the AI matching engine
      for (const o of fresh || []) {
        await sb.functions.invoke('eligibility-engine', { body: { opportunity_id: o.id } }).catch(() => { });
      }

      toast('Analysis complete!', 'ok');
      navigate('discover');
    } catch (err) {
      toast(err.message || 'Search failed. Ensure SERPAPI_KEY is configured.', 'err');
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  });
  $('#sync-sources-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Syncing…';
    try {
      const { data, error } = await sb.functions.invoke('opportunity-sync', { body: {} });
      if (error) throw error;
      toast(`Sync complete. ${data?.new_records || 0} new opportunities.`, 'ok');
      navigate('discover');
    } catch (err) { toast(err.message || 'Sync failed', 'err'); }
    finally { btn.disabled = false; btn.textContent = 'Sync sources'; }
  });
  $$('[data-apply]').forEach((b) => b.addEventListener('click', async () => {
    const oppId = b.dataset.apply;
    let appId = null;
    b.disabled = true; b.innerHTML = '<span class="spinner"></span> Preparing…';
    try {
      const { data: prep, error: prepErr } = await sb.functions.invoke('application-preparation', { body: { opportunity_id: oppId, mode: 'draft_only' } });
      if (prepErr) throw prepErr;
      if (prep?.error) throw new Error(prep.error);
      appId = prep.application.id;
      const { data: r, error: rErr } = await sb.functions.invoke('document-generator', { body: { opportunity_id: oppId, application_id: appId, type: 'resume' } });
      if (rErr || r?.error) throw new Error((rErr?.message || r?.error) || 'Resume generation failed');
      const { data: c, error: cErr } = await sb.functions.invoke('document-generator', { body: { opportunity_id: oppId, application_id: appId, type: 'cover_letter' } });
      if (cErr || c?.error) throw new Error((cErr?.message || c?.error) || 'Cover letter generation failed');
      await sb.from('applications').update({ status: 'awaiting_approval' }).eq('id', appId).eq('user_id', state.user.id);
      await sb.from('application_events').insert({ user_id: state.user.id, application_id: appId, type: 'documents_generated' });
      toast('Application prepared — review in Approval Queue', 'ok');
      navigate('approvals');
    } catch (err) {
      if (appId) {
        await sb.from('applications').update({ status: 'submission_failed' }).eq('id', appId).eq('user_id', state.user.id);
        await sb.from('application_events').insert({ user_id: state.user.id, application_id: appId, type: 'partial_failure', payload: { error: err.message } }).catch(() => { });
      }
      toast(err.message || 'Preparation failed', 'err');
      b.disabled = false; b.textContent = 'Apply';
    }
  }));
  $$('[data-view-app]').forEach((b) => b.addEventListener('click', () => openApplicationReview(b.dataset.viewApp)));
}

async function openOpportunityModal() {
  openModal({
    title: 'Add opportunity',
    body: `
      <div class="stack">
        <div class="field"><label>Title *</label><input data-name="title" required /></div>
        <div class="field"><label>Organization</label><input data-name="organization" /></div>
        <div class="row">
          <div class="field"><label>Category</label>
            <select data-name="category">
              <option>Internship</option><option>Job</option><option>Scholarship</option>
              <option>Fellowship</option><option>Research</option><option>Competition</option>
              <option>Open Source</option><option>Startup</option><option>Grant</option>
              <option>Student Programme</option><option>International</option><option>College</option>
            </select>
          </div>
          <div class="field"><label>Country</label><input data-name="country" /></div>
          <div class="field"><label>Location</label><input data-name="location" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Deadline</label><input type="date" data-name="deadline" /></div>
          <div class="field"><label>Remote</label><select data-name="remote"><option value="false">No</option><option value="true">Yes</option></select></div>
          <div class="field"><label>Availability</label><select data-name="availability_status"><option>open</option><option>closed</option><option>unknown</option></select></div>
        </div>
        <div class="field"><label>Official application URL</label><input type="url" data-name="application_url" /></div>
        <div class="field"><label>Description</label><textarea data-name="description"></textarea></div>
        <div class="field"><label>Eligibility requirements</label><textarea data-name="eligibility_requirements"></textarea></div>
        <div class="field"><label>Required skills (comma-separated)</label><input data-name="required_skills" /></div>
        <div class="field"><label>Compensation</label><input data-name="compensation" /></div>
      </div>`,
    footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
             <button class="btn btn-primary" id="save-opp">Save</button>`,
    onMount: ({ close }) => {
      $('#modal-cancel').onclick = close;
      $('#save-opp').onclick = async () => {
        const body = $('#modal-root .modal-body');
        const raw = readForm(body);
        if (!raw.title) return toast('Title required', 'err');
        const payload = {
          user_id: state.user.id,
          submitted_by: state.user.id,
          title: raw.title,
          organization: raw.organization || null,
          category: raw.category || null,
          country: raw.country || null,
          location: raw.location || null,
          remote: raw.remote === 'true',
          deadline: raw.deadline || null,
          availability_status: raw.availability_status || 'open',
          application_url: raw.application_url || null,
          source_url: raw.application_url || null,
          description: raw.description || null,
          eligibility_requirements: raw.eligibility_requirements || null,
          required_skills: arrayFromComma(raw.required_skills),
          compensation: raw.compensation || null,
          discovered_at: new Date().toISOString(),
          last_verified_at: new Date().toISOString(),
        };
        const { error } = await sb.from('opportunities').insert(payload);
        if (error) return toast(error.message, 'err');
        toast('Opportunity added', 'ok');
        close();
        navigate(state.currentPage);
      };
    },
  });
}

async function runMatch(oppId, btn) {
  btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>';
  try {
    const { data, error } = await sb.functions.invoke('eligibility-engine', { body: { opportunity_id: oppId } });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    toast(`Match: ${data.score}/100 — ${data.eligibility_status}`, 'ok');
    navigate('recommended');
  } catch (err) {
    toast(err.message || 'Matching failed. Configure AI provider in Edge Function secrets.', 'err');
  } finally {
    btn.disabled = false; btn.textContent = 'Analyse';
  }
}

// ---------- Recommended ----------
async function renderRecommended() {
  const { data, error } = await sb.from('opportunity_matches')
    .select('*, opportunities(*)')
    .eq('user_id', state.user.id)
    .order('score', { ascending: false })
    .limit(100);
  if (error) throw error;
  const rows = data || [];
  if (!rows.length) {
    return `<div class="empty">
      <h3>No matches yet</h3>
      <p>Run "Analyse" on an opportunity from Discover to generate a scored match.</p>
      <a href="#discover" class="btn btn-primary">Go to Discover</a>
    </div>`;
  }
  return `
    <div class="stack">
      <div class="section-title"><h2>Recommended opportunities</h2></div>
      ${rows.map((m) => {
    const o = m.opportunities || {};
    const eligPill = { eligible: 'ok', possibly_eligible: 'warn', not_eligible: 'err', insufficient_information: '' }[m.eligibility_status] || '';
    return `
          <div class="card">
            <div class="list-item-header">
              <div>
                <div class="list-item-title">${esc(o.title || '')}</div>
                <div class="list-item-sub">${esc(o.organization || '')} · Deadline ${fmtDate(o.deadline)}</div>
              </div>
              <div style="display:flex;gap:8px;align-items:center">
                <span class="pill ${eligPill}">${esc(m.eligibility_status || '')}</span>
                <div class="score-badge">${m.score}</div>
              </div>
            </div>
            <p style="margin-top:10px">${esc(m.explanation || '')}</p>
            ${(m.missing_qualifications || []).length ? `<div style="margin-top:8px"><strong style="font-size:12.5px">Gaps:</strong> ${m.missing_qualifications.map((g) => `<span class="tag">${esc(g)}</span>`).join('')}</div>` : ''}
            ${(m.relevant_projects || []).length ? `<div style="margin-top:6px"><strong style="font-size:12.5px">Relevant projects:</strong> ${m.relevant_projects.map((p) => `<span class="tag">${esc(p)}</span>`).join('')}</div>` : ''}
            <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-primary btn-sm" data-prepare="${o.id}">Prepare application</button>
              <a class="btn btn-secondary btn-sm" href="${esc(o.application_url || o.source_url || '#')}" target="_blank" rel="noopener">View opportunity</a>
            </div>
          </div>`;
  }).join('')}
    </div>`;
}

function bindRecommended() {
  $$('[data-prepare]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true; b.innerHTML = '<span class="spinner"></span> Preparing…';
    try {
      const oppId = b.dataset.prepare;
      const { data, error } = await sb.functions.invoke('application-preparation', {
        body: { opportunity_id: oppId, mode: 'draft_only' },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast('Draft created — review in Approval Queue', 'ok');
      navigate('approvals');
    } catch (err) {
      toast(err.message || 'Preparation failed', 'err');
      b.disabled = false; b.textContent = 'Prepare application';
    }
  }));
}

// ---------- Approval Queue ----------
async function renderApprovals() {
  const { data, error } = await sb.from('applications')
    .select('*, opportunities(*), generated_documents(*)')
    .eq('user_id', state.user.id)
    .in('status', ['drafting', 'awaiting_approval', 'approved'])
    .order('created_at', { ascending: false });
  if (error) throw error;
  const apps = data || [];
  if (!apps.length) {
    return `<div class="empty">
      <h3>Nothing in the approval queue</h3>
      <p>Prepare an application from Recommended or Discover to see it here.</p>
      <a href="#recommended" class="btn btn-primary">Go to Recommended</a>
    </div>`;
  }
  return `
    <div class="stack">
      <div class="section-title"><h2>Approval queue</h2><span class="pill">${apps.length}</span></div>
      ${apps.map((a) => {
    const o = a.opportunities || {};
    const docs = a.generated_documents || [];
    return `
          <div class="card">
            <div class="list-item-header">
              <div>
                <div class="list-item-title">${esc(o.title || '')}</div>
                <div class="list-item-sub">${esc(o.organization || '')} · Deadline ${fmtDate(o.deadline)}</div>
              </div>
              <span class="pill ${a.status === 'approved' ? 'ok' : a.status === 'awaiting_approval' ? 'warn' : ''}">${esc(a.status)}</span>
            </div>
            <div style="margin-top:10px">
              <strong style="font-size:12.5px">Documents:</strong>
              ${docs.length ? docs.map((d) => `<span class="tag">${esc(d.type)}: ${esc(d.title || '')}</span>`).join('') : '<span class="muted">No documents generated yet</span>'}
            </div>
            <div class="list-item-actions" style="margin-top:12px">
              <button class="btn btn-secondary btn-sm" data-view-app="${a.id}">Review</button>
              <button class="btn btn-secondary btn-sm" data-gen-doc="${a.id}">Generate documents</button>
              <button class="btn btn-primary btn-sm" data-approve="${a.id}">Approve</button>
              <button class="btn btn-danger btn-sm" data-reject="${a.id}">Reject</button>
              <a class="btn btn-ghost btn-sm" href="${esc(o.application_url || '#')}" target="_blank" rel="noopener">Official page</a>
            </div>
          </div>`;
  }).join('')}
    </div>`;
}

function bindApprovals() {
  $$('[data-approve]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.approve;
    b.disabled = true;
    const { error } = await sb.from('applications').update({
      status: 'approved', approved_at: new Date().toISOString(),
    }).eq('id', id).eq('user_id', state.user.id);
    if (error) { toast(error.message, 'err'); b.disabled = false; return; }
    await sb.from('application_events').insert({
      user_id: state.user.id, application_id: id, type: 'approved',
    });
    toast('Application approved', 'ok');
    navigate('approvals');
  }));
  $$('[data-reject]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Reject this application?')) return;
    const id = b.dataset.reject;
    const { error } = await sb.from('applications').update({ status: 'rejected' }).eq('id', id).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    await sb.from('application_events').insert({ user_id: state.user.id, application_id: id, type: 'rejected' });
    toast('Application rejected', 'ok');
    navigate('approvals');
  }));
  $$('[data-gen-doc]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.genDoc;
    b.disabled = true; b.innerHTML = '<span class="spinner"></span>';
    try {
      const app = (await sb.from('applications').select('opportunity_id').eq('id', id).single()).data;
      if (!app?.opportunity_id) throw new Error('Application missing opportunity');
      for (const type of ['resume', 'cover_letter']) {
        const { data, error } = await sb.functions.invoke('document-generator', {
          body: { opportunity_id: app.opportunity_id, application_id: id, type },
        });
        if (error) throw error;
        if (data?.error) throw new Error(data.error);
      }
      await sb.from('application_events').insert({ user_id: state.user.id, application_id: id, type: 'documents_generated' });
      toast('Documents generated', 'ok');
      navigate('approvals');
    } catch (err) {
      toast(err.message || 'Generation failed. Configure AI provider.', 'err');
      b.disabled = false; b.textContent = 'Generate documents';
    }
  }));
  $$('[data-view-app]').forEach((b) => b.addEventListener('click', () => openApplicationReview(b.dataset.viewApp)));
}

async function openApplicationReview(id) {
  try {
    const { data: app, error: appErr } = await sb
      .from('applications')
      .select('*, opportunities(*), generated_documents(*)')
      .eq('id', id)
      .eq('user_id', state.user.id)
      .single();
    if (appErr || !app) return toast('Application not found or not accessible', 'err');

    const { data: answers } = await sb.from('application_answers').select('*').eq('application_id', id).eq('user_id', state.user.id);
    const o = app.opportunities || {};
    const returnTo = state.currentPage;
    const canSubmit = app.status === 'approved';

    openModal({
      title: 'Review application',
      body: `
        <div class="stack">
          <div class="card" style="box-shadow:none">
            <div class="list-item-title">${esc(o.title || '')}</div>
            <div class="list-item-sub">${esc(o.organization || '')} · Deadline ${fmtDate(o.deadline)} · Status ${esc(app.status)}</div>
          </div>
          <div>
            <h3 style="margin-bottom:8px">Documents</h3>
            ${(app.generated_documents || []).length ? (app.generated_documents || []).map((d) => `
              <div class="list-item">
                <div class="list-item-header"><div><div class="list-item-title">${esc(d.type)}</div><div class="list-item-sub">v${d.version || 1}</div></div></div>
                <textarea data-doc-edit="${d.id}" style="min-height:160px;font-family:ui-monospace,monospace;font-size:12.5px">${esc(d.content || '')}</textarea>
                <button class="btn btn-secondary btn-sm" data-save-doc="${d.id}">Save</button>
              </div>`).join('') : `<p class="muted">No documents. Click "Generate documents" first.</p>`}
          </div>
          <div>
            <h3 style="margin-bottom:8px">Answers</h3>
            ${(answers || []).length ? answers.map((a) => `
              <div class="list-item">
                <div class="list-item-title">${esc(a.question)}</div>
                <p>${esc(a.answer || '')}</p>
              </div>`).join('') : `<p class="muted">No answers generated yet.</p>`}
          </div>
        </div>`,
      footer: `<button class="btn btn-secondary" id="modal-cancel">Close</button>
               ${canSubmit
          ? `<button class="btn btn-primary" id="mark-submitted">Mark submitted</button>`
          : `<span class="pill warn">Approve first to enable submission</span>`}`,
      onMount: ({ close }) => {
        $('#modal-cancel').onclick = close;
        $$('[data-save-doc]').forEach((btn) => btn.addEventListener('click', async () => {
          const docId = btn.dataset.saveDoc;
          const ta = $(`[data-doc-edit="${docId}"]`);
          const { error } = await sb.from('generated_documents').update({ content: ta.value, updated_at: new Date().toISOString() }).eq('id', docId).eq('user_id', state.user.id);
          if (error) return toast(error.message, 'err');
          toast('Document saved', 'ok');
        }));
        const submitBtn = $('#mark-submitted');
        if (submitBtn) submitBtn.onclick = async () => {
          const ref = prompt('Submission confirmation reference (required):');
          if (!ref) return toast('Reference required — not marked as submitted', 'err');
          const { error } = await sb.from('applications').update({
            status: 'submitted', submitted_at: new Date().toISOString(), confirmation_reference: ref,
          }).eq('id', id).eq('user_id', state.user.id);
          if (error) return toast(error.message, 'err');
          await sb.from('application_events').insert({ user_id: state.user.id, application_id: id, type: 'submitted', payload: { reference: ref } });
          toast('Application marked submitted', 'ok');
          close();
          navigate(returnTo);
        };
      },
    });
  } catch (e) {
    console.error(e);
    toast(e.message || 'Failed to open review', 'err');
  }
}

// ---------- Applications (tracker) ----------
async function renderApplications() {
  const { data, error } = await sb.from('applications')
    .select('*, opportunities(title,organization,deadline,application_url)')
    .eq('user_id', state.user.id)
    .order('created_at', { ascending: false });
  if (error) throw error;
  const apps = data || [];
  if (!apps.length) {
    return `<div class="empty"><h3>No applications yet</h3><p>Prepare one from a matched opportunity.</p><a href="#recommended" class="btn btn-primary">Go to Recommended</a></div>`;
  }
  return `
    <div class="card">
      <div class="card-header"><h3>Applications (${apps.length})</h3></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Opportunity</th><th>Status</th><th>Submitted</th><th>Deadline</th><th></th></tr></thead>
        <tbody>${apps.map((a) => `
          <tr>
            <td><div style="font-weight:600">${esc(a.opportunities?.title || '')}</div><div class="muted" style="font-size:12px">${esc(a.opportunities?.organization || '')}</div></td>
            <td><span class="pill">${esc(a.status)}</span></td>
            <td>${fmtDate(a.submitted_at)}</td>
            <td>${fmtDate(a.opportunities?.deadline)}</td>
            <td class="actions">
              <select data-status-for="${a.id}" style="padding:4px 8px">
                ${['drafting', 'awaiting_approval', 'approved', 'submitted', 'interview', 'assessment', 'offer', 'rejected', 'withdrawn', 'expired', 'submission_failed'].map((s) => `<option value="${s}" ${a.status === s ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </td>
          </tr>`).join('')}</tbody>
      </table></div>
    </div>`;
}

function bindApplications() {
  $$('[data-status-for]').forEach((sel) => sel.addEventListener('change', async () => {
    const id = sel.dataset.statusFor;
    const { error } = await sb.from('applications').update({ status: sel.value }).eq('id', id).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    await sb.from('application_events').insert({ user_id: state.user.id, application_id: id, type: 'status_changed', payload: { to: sel.value } });
    toast('Status updated', 'ok');
  }));
}

// ---------- Resume Studio / Document Studio ----------
async function renderResumeStudio() { return renderDocStudio('resume'); }
async function renderDocumentStudio() { return renderDocStudio('any'); }

async function renderDocStudio(typeFilter) {
  const { data, error } = await sb.from('generated_documents')
    .select('*, opportunities(title,organization)')
    .eq('user_id', state.user.id)
    .order('updated_at', { ascending: false });
  if (error) throw error;
  const docs = (data || []).filter((d) => typeFilter === 'any' || d.type === typeFilter);
  return `
    <div class="stack">
      <div class="section-title">
        <h2>${typeFilter === 'any' ? 'Document Studio' : 'Resume Studio'}</h2>
        <button class="btn btn-secondary" id="new-doc-btn">Generate from opportunity</button>
      </div>
      ${docs.length ? `<div class="list">${docs.map((d) => `
        <div class="card">
          <div class="list-item-header">
            <div>
              <div class="list-item-title">${esc(d.title || d.type)}</div>
              <div class="list-item-sub">${esc(d.opportunities?.title || '—')} · ${fmtDateTime(d.updated_at)}</div>
            </div>
            <span class="pill accent">${esc(d.type)}</span>
          </div>
          <div style="margin-top:12px"><button class="btn btn-secondary btn-sm" data-edit-doc="${d.id}">Edit</button></div>
        </div>`).join('')}</div>` : `<div class="empty"><h3>No documents yet</h3><p>Generate a resume, CV, cover letter or SOP from a matched opportunity.</p><button class="btn btn-primary" id="new-doc-btn-empty">Generate now</button></div>`}
    </div>`;
}

function bindDocStudio() {
  const openGen = () => {
    openModal({
      title: 'Generate document',
      body: `
        <div class="stack">
          <div class="field"><label>Opportunity ID (from Recommended / Discover)</label><input data-name="opp" placeholder="paste opportunity UUID" /></div>
          <div class="field"><label>Document type</label>
            <select data-name="type">
              <option value="resume">ATS Resume</option>
              <option value="cv">Academic CV</option>
              <option value="cover_letter">Cover Letter</option>
              <option value="sop">Statement of Purpose</option>
              <option value="portfolio">Project Portfolio</option>
            </select>
          </div>
        </div>`,
      footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
               <button class="btn btn-primary" id="gen-doc-run">Generate</button>`,
      onMount: ({ close }) => {
        $('#modal-cancel').onclick = close;
        $('#gen-doc-run').onclick = async () => {
          const body = $('#modal-root .modal-body');
          const raw = readForm(body);
          if (!raw.opp) return toast('Opportunity ID required', 'err');
          try {
            const { data, error } = await sb.functions.invoke('document-generator', {
              body: { opportunity_id: raw.opp, type: raw.type },
            });
            if (error) throw error;
            if (data?.error) throw new Error(data.error);
            toast('Document generated', 'ok');
            close();
            navigate(state.currentPage);
          } catch (err) { toast(err.message || 'Generation failed', 'err'); }
        };
      },
    });
  };
  $('#new-doc-btn')?.addEventListener('click', openGen);
  $('#new-doc-btn-empty')?.addEventListener('click', openGen);
  $$('[data-edit-doc]').forEach((b) => b.addEventListener('click', async () => {
    const { data } = await sb.from('generated_documents').select('*').eq('id', b.dataset.editDoc).single();
    if (!data) return;
    openModal({
      title: data.title || data.type,
      body: `<textarea id="edit-doc-content" style="min-height:400px;font-family:ui-monospace,monospace;font-size:12.5px">${esc(data.content || '')}</textarea>`,
      footer: `<button class="btn btn-secondary" id="modal-cancel">Close</button>
               <button class="btn btn-primary" id="save-edit-doc">Save</button>`,
      onMount: ({ close }) => {
        $('#modal-cancel').onclick = close;
        $('#save-edit-doc').onclick = async () => {
          const content = $('#edit-doc-content').value;
          const { error } = await sb.from('generated_documents').update({ content, updated_at: new Date().toISOString() }).eq('id', data.id).eq('user_id', state.user.id);
          if (error) return toast(error.message, 'err');
          toast('Saved', 'ok'); close(); navigate(state.currentPage);
        };
      },
    });
  }));
}

// ---------- Profile ----------
async function renderProfile() {
  return `
    <div class="stack" style="gap:16px">
      <div class="section-title"><h2>Master profile</h2></div>
      <div class="tabs">
        ${['personal', 'education', 'skills', 'experience', 'achievements', 'certifications', 'preferences'].map((t, i) => `<button class="tab ${i === 0 ? 'active' : ''}" data-ptab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}
      </div>
      <div id="profile-tab-body"></div>
    </div>`;
}

function bindProfile() {
  $$('[data-ptab]').forEach((t) => t.addEventListener('click', () => {
    $$('[data-ptab]').forEach((x) => x.classList.toggle('active', x === t));
    loadProfileTab(t.dataset.ptab);
  }));
  loadProfileTab('personal');
}

async function loadProfileTab(name) {
  const body = $('#profile-tab-body');
  body.innerHTML = `<div class="empty"><p><span class="spinner dark"></span> Loading…</p></div>`;
  const render = {
    personal: renderPersonalTab,
    education: () => renderListTab('education', ['institution', 'degree', 'branch', 'cgpa', 'graduation_date'], educationFields),
    skills: () => renderListTab('skills', ['name', 'category', 'proficiency', 'evidence'], skillFields),
    experience: () => renderListTab('experience', ['company', 'position', 'type', 'start_date', 'end_date', 'current'], experienceFields),
    achievements: () => renderListTab('achievements', ['title', 'type', 'issuer', 'date', 'description', 'url'], achievementFields),
    certifications: () => renderListTab('certifications', ['name', 'provider', 'completion_date', 'certificate_url', 'credential_id'], certFields),
    preferences: renderPreferencesTab,
  }[name];
  body.innerHTML = await render();
  bindListTab(name);
}

async function renderPersonalTab() {
  const p = state.profile || {};
  return `
    <div class="card">
      <div class="stack">
        <div class="row">
          <div class="field"><label>Full name</label><input data-name="full_name" value="${esc(p.full_name || '')}" /></div>
          <div class="field"><label>Email</label><input type="email" data-name="email" value="${esc(p.email || '')}" /></div>
          <div class="field"><label>Phone</label><input data-name="phone" value="${esc(p.phone || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>City</label><input data-name="city" value="${esc(p.city || '')}" /></div>
          <div class="field"><label>State</label><input data-name="state" value="${esc(p.state || '')}" /></div>
          <div class="field"><label>Country</label><input data-name="country" value="${esc(p.country || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>LinkedIn</label><input data-name="linkedin_url" value="${esc(p.linkedin_url || '')}" /></div>
          <div class="field"><label>GitHub</label><input data-name="github_url" value="${esc(p.github_url || '')}" /></div>
          <div class="field"><label>Portfolio</label><input data-name="portfolio_url" value="${esc(p.portfolio_url || '')}" /></div>
        </div>
        <div class="field"><label>Professional summary</label><textarea data-name="summary">${esc(p.summary || '')}</textarea></div>
        <div class="form-actions"><button class="btn btn-primary" id="save-personal">Save profile</button></div>
      </div>
    </div>`;
}

function bindListTab(name) {
  if (name === 'personal') {
    $('#save-personal')?.addEventListener('click', async () => {
      const raw = readForm($('#profile-tab-body'));
      const payload = { ...raw, user_id: state.user.id, updated_at: new Date().toISOString() };
      const { error } = await sb.from('profiles').upsert(payload, { onConflict: 'user_id' });
      if (error) return toast(error.message, 'err');
      try {
        await loadProfile();
      } finally {
        await invalidateMatches();
        toast('Profile saved — searching for new opportunities…', 'ok');
        $('#user-name').textContent = state.profile?.full_name || state.user.email;
        (async () => {
          try {
            const { data: web } = await sb.functions.invoke('discover-web', { body: {} });
            const added = web?.added || 0;
            if (added) toast(`Found ${added} new opportunities — analysing…`, 'ok');
            const { data: fresh } = await sb.from('opportunities')
              .select('id').eq('availability_status', 'open')
              .order('created_at', { ascending: false }).limit(30);
            for (const o of fresh || []) {
              await sb.functions.invoke('eligibility-engine', { body: { opportunity_id: o.id } }).catch(() => { });
            }
            navigate('discover');
          } catch (e) {
            console.error('Auto-discovery failed', e);
          }
        })();
      }
    });
    return;
  }
  if (name === 'preferences') {
    $('#save-preferences')?.addEventListener('click', async () => {
      const raw = readForm($('#profile-tab-body'));
      const payload = {
        user_id: state.user.id,
        categories: arrayFromComma(raw.categories),
        countries: arrayFromComma(raw.countries),
        remote_preference: raw.remote_preference,
        willing_to_relocate: raw.willing_to_relocate === 'true',
        min_stipend: raw.min_stipend ? Number(raw.min_stipend) : null,
        weekly_hours: raw.weekly_hours,
        internship_duration: raw.internship_duration,
        notes: raw.notes,
      };
      const { error } = await sb.from('preferences').upsert(payload, { onConflict: 'user_id' });
      if (error) return toast(error.message, 'err');
      await invalidateMatches();
      toast('Preferences saved', 'ok');
    });
    return;
  }
  // generic list tabs
  $('#add-item-btn')?.addEventListener('click', () => openItemModal(name));
  $$('[data-edit]').forEach((b) => b.addEventListener('click', () => openItemModal(name, b.dataset.edit)));
  $$('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this item?')) return;
    const { error } = await sb.from(name).delete().eq('id', b.dataset.del).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    await invalidateMatches();
    toast('Deleted', 'ok');
    loadProfileTab(name);
  }));
}

async function renderListTab(table, columns, fieldsDef) {
  const { data } = await sb.from(table).select('*').eq('user_id', state.user.id).order('created_at', { ascending: false });
  const rows = data || [];
  return `
    <div class="card">
      <div class="card-header">
        <h3>${table[0].toUpperCase() + table.slice(1)} (${rows.length})</h3>
        <button class="btn btn-primary btn-sm" id="add-item-btn">Add</button>
      </div>
      ${rows.length ? `<div class="list">${rows.map((r) => `
        <div class="list-item">
          <div class="list-item-header">
            <div>
              <div class="list-item-title">${esc(r[columns[0]] || r.title || r.name || 'Record')}</div>
              <div class="list-item-sub">${columns.slice(1, 4).map((c) => `${esc(c)}: ${esc(r[c] ?? '—')}`).join(' · ')}</div>
            </div>
            <div class="list-item-actions">
              <button class="btn btn-secondary btn-sm" data-edit="${r.id}">Edit</button>
              <button class="btn btn-danger btn-sm" data-del="${r.id}">Delete</button>
            </div>
          </div>
        </div>`).join('')}</div>` : `<div class="empty"><p>No records yet.</p></div>`}
    </div>`;
}

const educationFields = [
  ['institution', 'text'], ['degree', 'text'], ['branch', 'text'],
  ['start_year', 'number'], ['end_year', 'number'], ['cgpa', 'number'],
  ['graduation_date', 'date'], ['achievements', 'textarea'],
];
const skillFields = [
  ['category', 'select', ['Language', 'Framework', 'Library', 'Database', 'Tool', 'AI/ML', 'Cloud', 'Other']],
  ['name', 'text'], ['proficiency', 'select', ['Beginner', 'Intermediate', 'Advanced', 'Expert']], ['evidence', 'textarea'],
];
const experienceFields = [
  ['company', 'text'], ['position', 'text'], ['type', 'select', ['Internship', 'Full-time', 'Part-time', 'Freelance', 'Volunteer']],
  ['start_date', 'date'], ['end_date', 'date'], ['responsibilities', 'textarea'], ['achievements', 'textarea'],
];
const achievementFields = [
  ['title', 'text'], ['type', 'select', ['Award', 'Hackathon', 'Publication', 'Competition', 'Scholarship', 'Research']],
  ['issuer', 'text'], ['date', 'date'], ['description', 'textarea'], ['url', 'url'],
];
const certFields = [
  ['name', 'text'], ['provider', 'text'], ['completion_date', 'date'], ['certificate_url', 'url'], ['credential_id', 'text'],
];

const TABLE_LABELS = {
  education: 'education entry',
  skills: 'skill',
  experience: 'experience entry',
  achievements: 'achievement',
  certifications: 'certification',
};

async function openItemModal(table, editId) {
  const fieldsDef = {
    education: educationFields,
    skills: skillFields,
    experience: experienceFields,
    achievements: achievementFields,
    certifications: certFields,
  }[table];

  let existing = {};
  if (editId) {
    const { data, error } = await sb.from(table).select('*').eq('id', editId).single();
    if (error) return toast(error.message, 'err');
    existing = data || {};
  }

  const label = TABLE_LABELS[table] || table;

  const fieldsHTML = fieldsDef.map(([name, type, opts]) => {
    const fieldLabel = name.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const val = existing[name] ?? '';

    if (type === 'textarea') {
      return `<div class="field"><label>${fieldLabel}</label><textarea data-name="${name}">${esc(val)}</textarea></div>`;
    }
    if (type === 'select') {
      return `<div class="field"><label>${fieldLabel}</label><select data-name="${name}">${opts.map((o) => `<option value="${esc(o)}" ${String(val) === String(o) ? 'selected' : ''}>${esc(o)}</option>`).join('')
        }</select></div>`;
    }
    return `<div class="field"><label>${fieldLabel}</label><input type="${type}" data-name="${name}" value="${esc(val)}" /></div>`;
  }).join('');

  openModal({
    title: `${editId ? 'Edit' : 'Add'} ${label}`,
    body: `<div class="stack">${fieldsHTML}</div>`,
    footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
             <button class="btn btn-primary" id="save-item">Save</button>`,
    onMount: ({ close }) => {
      $('#modal-cancel').onclick = close;
      $('#save-item').onclick = async () => {
        const raw = readForm($('#modal-root .modal-body'));
        const payload = { ...raw, user_id: state.user.id };
        Object.keys(payload).forEach((k) => { if (payload[k] === '') payload[k] = null; });
        const op = editId
          ? sb.from(table).update(payload).eq('id', editId).eq('user_id', state.user.id)
          : sb.from(table).insert(payload);
        const { error } = await op;
        if (error) return toast(error.message, 'err');
        await invalidateMatches();
        toast('Saved', 'ok');
        close();
        loadProfileTab(table);
      };
    },
  });
}

async function renderPreferencesTab() {
  const { data } = await sb.from('preferences').select('*').eq('user_id', state.user.id).maybeSingle();
  const p = data || {};
  return `
    <div class="card">
      <div class="stack">
        <div class="field"><label>Preferred categories (comma separated)</label><input data-name="categories" value="${esc((p.categories || []).join(', '))}" /></div>
        <div class="field"><label>Preferred countries (comma separated)</label><input data-name="countries" value="${esc((p.countries || []).join(', '))}" /></div>
        <div class="row">
          <div class="field"><label>Remote preference</label><select data-name="remote_preference"><option ${p.remote_preference === 'any' ? 'selected' : ''}>any</option><option ${p.remote_preference === 'remote' ? 'selected' : ''}>remote</option><option ${p.remote_preference === 'onsite' ? 'selected' : ''}>onsite</option></select></div>
          <div class="field"><label>Willing to relocate</label><select data-name="willing_to_relocate"><option value="true" ${p.willing_to_relocate === true ? 'selected' : ''}>Yes</option><option value="false" ${p.willing_to_relocate !== true ? 'selected' : ''}>No</option></select></div>
          <div class="field"><label>Minimum stipend</label><input type="number" data-name="min_stipend" value="${esc(p.min_stipend ?? '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Weekly hours available</label><input data-name="weekly_hours" value="${esc(p.weekly_hours || '')}" /></div>
          <div class="field"><label>Internship duration</label><input data-name="internship_duration" value="${esc(p.internship_duration || '')}" /></div>
        </div>
        <div class="field"><label>Notes</label><textarea data-name="notes">${esc(p.notes || '')}</textarea></div>
        <div class="form-actions"><button class="btn btn-primary" id="save-preferences">Save</button></div>
      </div>
    </div>`;
}

// ---------- Projects ----------
async function renderProjects() {
  const { data, error } = await sb.from('projects').select('*').eq('user_id', state.user.id).eq('archived', false).order('created_at', { ascending: false });
  if (error) throw error;
  const projects = data || [];
  return `
    <div class="stack">
      <div class="section-title"><h2>My Projects (${projects.length})</h2>
        <button class="btn btn-primary" id="add-project-btn">Add project</button></div>
      ${projects.length ? `<div class="list">${projects.map((p) => `
        <div class="card">
          <div class="list-item-header">
            <div>
              <div class="list-item-title">${esc(p.name)}</div>
              <div class="list-item-sub">${esc(p.category || '')} ${p.start_date ? '· ' + fmtDate(p.start_date) : ''}</div>
            </div>
            <div class="list-item-actions">
              <button class="btn btn-secondary btn-sm" data-edit-project="${p.id}">Edit</button>
              <button class="btn btn-danger btn-sm" data-del-project="${p.id}">Delete</button>
            </div>
          </div>
          <p class="muted" style="margin-top:8px">${esc((p.description || '').slice(0, 220))}</p>
          <div style="margin-top:8px">${(p.technologies || []).slice(0, 8).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
        </div>`).join('')}</div>` : `<div class="empty"><h3>No projects yet</h3><p>Add your projects to power accurate resume and match generation.</p><button class="btn btn-primary" id="empty-add-project">Add project</button></div>`}
    </div>`;
}

function bindProjects() {
  $('#add-project-btn')?.addEventListener('click', () => openProjectModal());
  $('#empty-add-project')?.addEventListener('click', () => openProjectModal());
  $$('[data-edit-project]').forEach((b) => b.addEventListener('click', () => openProjectModal(b.dataset.editProject)));
  $$('[data-del-project]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this project?')) return;
    const { error } = await sb.from('projects').delete().eq('id', b.dataset.delProject).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    await invalidateMatches();
    toast('Deleted', 'ok');
    navigate('projects');
  }));
}

async function openProjectModal(id) {
  let p = {};
  if (id) p = (await sb.from('projects').select('*').eq('id', id).single()).data || {};
  openModal({
    title: id ? 'Edit project' : 'Add project',
    body: `
      <div class="stack">
        <div class="field"><label>Project name *</label><input data-name="name" value="${esc(p.name || '')}" /></div>
        <div class="row">
          <div class="field"><label>Category</label><input data-name="category" value="${esc(p.category || '')}" /></div>
          <div class="field"><label>Start date</label><input type="date" data-name="start_date" value="${esc(p.start_date || '')}" /></div>
          <div class="field"><label>End date</label><input type="date" data-name="end_date" value="${esc(p.end_date || '')}" /></div>
        </div>
        <div class="field"><label>Description</label><textarea data-name="description">${esc(p.description || '')}</textarea></div>
        <div class="field"><label>Problem solved</label><textarea data-name="problem">${esc(p.problem || '')}</textarea></div>
        <div class="field"><label>Solution</label><textarea data-name="solution">${esc(p.solution || '')}</textarea></div>
        <div class="field"><label>Technologies (comma separated)</label><input data-name="technologies" value="${esc((p.technologies || []).join(', '))}" /></div>
        <div class="field"><label>Your contribution</label><textarea data-name="contribution">${esc(p.contribution || '')}</textarea></div>
        <div class="field"><label>Measurable results</label><textarea data-name="results">${esc(p.results || '')}</textarea></div>
        <div class="row">
          <div class="field"><label>GitHub URL</label><input type="url" data-name="github_url" value="${esc(p.github_url || '')}" /></div>
          <div class="field"><label>Live URL</label><input type="url" data-name="live_url" value="${esc(p.live_url || '')}" /></div>
        </div>
        <div class="field"><label>Skills demonstrated (comma separated)</label><input data-name="skills_demonstrated" value="${esc((p.skills_demonstrated || []).join(', '))}" /></div>
      </div>`,
    footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
             <button class="btn btn-primary" id="save-project">Save</button>`,
    onMount: ({ close }) => {
      $('#modal-cancel').onclick = close;
      $('#save-project').onclick = async () => {
        const raw = readForm($('#modal-root .modal-body'));
        if (!raw.name) return toast('Name required', 'err');
        const payload = {
          user_id: state.user.id,
          name: raw.name,
          category: raw.category || null,
          start_date: raw.start_date || null,
          end_date: raw.end_date || null,
          description: raw.description || null,
          problem: raw.problem || null,
          solution: raw.solution || null,
          technologies: arrayFromComma(raw.technologies),
          contribution: raw.contribution || null,
          results: raw.results || null,
          github_url: raw.github_url || null,
          live_url: raw.live_url || null,
          skills_demonstrated: arrayFromComma(raw.skills_demonstrated),
        };
        const op = id
          ? sb.from('projects').update(payload).eq('id', id).eq('user_id', state.user.id)
          : sb.from('projects').insert(payload);
        const { error } = await op;
        if (error) return toast(error.message, 'err');
        await invalidateMatches();
        toast('Project saved — refreshing opportunities…', 'ok');
        close();
        sb.functions.invoke('discover-web', { body: {} }).then(async () => {
          const { data: fresh } = await sb.from('opportunities')
            .select('id').eq('availability_status', 'open')
            .order('created_at', { ascending: false }).limit(30);
          for (const o of fresh || []) {
            await sb.functions.invoke('eligibility-engine', { body: { opportunity_id: o.id } }).catch(() => { });
          }
          navigate('discover');
        }).catch(() => navigate('projects'));
      };
    },
  });
}

// ---------- Documents ----------
async function renderDocuments() {
  const { data } = await sb.from('documents').select('*').eq('user_id', state.user.id).order('created_at', { ascending: false });
  const docs = data || [];
  return `
    <div class="stack">
      <div class="section-title"><h2>Documents (${docs.length})</h2>
        <label class="btn btn-primary" style="cursor:pointer">Upload<input type="file" id="upload-input" class="hidden" /></label>
      </div>
      ${docs.length ? `<div class="card"><div class="list">${docs.map((d) => `
        <div class="list-item">
          <div class="list-item-header">
            <div>
              <div class="list-item-title">${esc(d.name)}</div>
              <div class="list-item-sub">${esc(d.type || '')} · ${Number.isFinite(Number(d.size)) ? (Number(d.size) / 1024).toFixed(1) : '—'} KB · ${fmtDate(d.created_at)}</div>
            </div>
            <div class="list-item-actions">
              <button class="btn btn-secondary btn-sm" data-download="${d.id}">Download</button>
              <button class="btn btn-danger btn-sm" data-del-doc="${d.id}">Delete</button>
            </div>
          </div>
        </div>`).join('')}</div></div>` : `<div class="empty"><h3>No documents</h3><p>Upload resumes, transcripts and certificates.</p></div>`}
    </div>`;
}

function bindDocuments() {
  $('#upload-input')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return toast('Max 10 MB', 'err');
    const path = `${state.user.id}/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_')}`;
    const { error: upErr } = await sb.storage.from('documents').upload(path, file);
    if (upErr) return toast(upErr.message, 'err');
    const { error } = await sb.from('documents').insert({
      user_id: state.user.id, name: file.name, type: file.type,
      size: file.size, storage_path: path,
    });
    if (error) return toast(error.message, 'err');
    toast('Uploaded', 'ok');
    navigate('documents');
  });
  $$('[data-download]').forEach((b) => b.addEventListener('click', async () => {
    const doc = (await sb.from('documents').select('storage_path').eq('id', b.dataset.download).single()).data;
    if (!doc) return;
    const { data, error } = await sb.storage.from('documents').createSignedUrl(doc.storage_path, 60);
    if (error) return toast(error.message, 'err');
    window.open(data.signedUrl, '_blank');
  }));
  $$('[data-del-doc]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete document?')) return;
    const doc = (await sb.from('documents').select('storage_path').eq('id', b.dataset.delDoc).single()).data;
    if (doc) await sb.storage.from('documents').remove([doc.storage_path]);
    const { error } = await sb.from('documents').delete().eq('id', b.dataset.delDoc).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    toast('Deleted', 'ok');
    navigate('documents');
  }));
}

// ---------- Calendar ----------
async function renderCalendar() {
  const { data } = await sb.from('opportunities')
    .select('id,title,deadline')
    .not('deadline', 'is', null)
    .gte('deadline', todayISO())
    .order('deadline', { ascending: true })
    .limit(50);
  const items = data || [];
  return `
    <div class="card">
      <div class="card-header"><h3>Upcoming deadlines</h3></div>
      ${items.length ? `<div class="list">${items.map((o) => `
        <div class="list-item">
          <div class="list-item-header"><div class="list-item-title">${esc(o.title)}</div><span class="pill warn">${fmtDate(o.deadline)}</span></div>
        </div>`).join('')}</div>` : `<div class="empty"><p>No upcoming deadlines.</p></div>`}
    </div>`;
}

// ---------- Sources ----------
async function renderSources() {
  const { data } = await sb.from('opportunity_sources').select('*').eq('user_id', state.user.id);
  const sources = data || [];
  return `
    <div class="stack">
      <div class="section-title"><h2>Opportunity sources</h2>
        <button class="btn btn-primary" id="add-source-btn">Add source</button></div>
      <div class="card">
        <p class="muted" style="margin-bottom:12px">Sources are per-user configured connectors. Real, verified integrations require credentials — do not label a source as "connected" until a test has succeeded.</p>
        ${sources.length ? `<div class="list">${sources.map((s) => `
          <div class="list-item">
            <div class="list-item-header">
              <div>
                <div class="list-item-title">${esc(s.name)}</div>
                <div class="list-item-sub">${esc(s.integration_type)} · ${s.enabled ? 'enabled' : 'disabled'} · Last sync ${fmtDateTime(s.last_synced_at)}</div>
              </div>
              <div class="list-item-actions">
                <button class="btn btn-secondary btn-sm" data-test-source="${s.id}">Test</button>
                <button class="btn btn-danger btn-sm" data-del-source="${s.id}">Delete</button>
              </div>
            </div>
            ${s.last_error ? `<div class="muted" style="font-size:12px;color:var(--danger)">Last error: ${esc(s.last_error)}</div>` : ''}
          </div>`).join('')}</div>` : `<div class="empty"><p>No sources configured. Add a manual URL source or configure an authorized API connector.</p></div>`}
      </div>
    </div>`;
}

function bindSources() {
  $('#add-source-btn')?.addEventListener('click', () => {
    openModal({
      title: 'Add source',
      body: `
        <div class="stack">
          <div class="field"><label>Name</label><input data-name="name" /></div>
          <div class="field"><label>Integration type</label>
            <select data-name="integration_type">
              <option value="manual">Manual (user-submitted)</option>
              <option value="rss">RSS feed</option>
              <option value="api">Official API</option>
            </select>
          </div>
          <div class="field"><label>Endpoint / feed URL (optional)</label><input data-name="endpoint" /></div>
        </div>`,
      footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
               <button class="btn btn-primary" id="save-source">Save</button>`,
      onMount: ({ close }) => {
        $('#modal-cancel').onclick = close;
        $('#save-source').onclick = async () => {
          const raw = readForm($('#modal-root .modal-body'));
          if (!raw.name) return toast('Name required', 'err');
          const { error } = await sb.from('opportunity_sources').insert({
            user_id: state.user.id, name: raw.name, integration_type: raw.integration_type,
            config: { endpoint: raw.endpoint || null }, enabled: true,
          });
          if (error) return toast(error.message, 'err');
          toast('Source added', 'ok'); close(); navigate('sources');
        };
      },
    });
  });
  $$('[data-test-source]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    const { data, error } = await sb.functions.invoke('opportunity-sync', { body: { source_id: b.dataset.testSource, test_only: true } });
    b.disabled = false;
    if (error) return toast(error.message, 'err');
    toast(data?.message || 'Source test complete', data?.ok ? 'ok' : 'err');
  }));
  $$('[data-del-source]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete source?')) return;
    const { error } = await sb.from('opportunity_sources').delete().eq('id', b.dataset.delSource).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    toast('Deleted', 'ok'); navigate('sources');
  }));
}

// ---------- Automation ----------
async function renderAutomation() {
  return `
    <div class="card">
      <div class="card-header"><h3>Automation mode</h3></div>
      <div class="stack">
        <div class="list-item">
          <div class="list-item-title">Mode 1 — Draft only (default)</div>
          <p class="muted">Documents and answers are prepared. Nothing is submitted.</p>
          <span class="pill ok">Active</span>
        </div>
        <div class="list-item">
          <div class="list-item-title">Mode 2 — Review and approve</div>
          <p class="muted">The assistant prepares the application; you review every field and approve before opening the official page. Browser automation is not enabled by default.</p>
        </div>
        <div class="list-item">
          <div class="list-item-title">Mode 3 — Authorized auto-submit</div>
          <p class="muted">Only available for official platform integrations that explicitly support automated submission. No such integration is configured for this deployment.</p>
          <span class="pill warn">Requires connector</span>
        </div>
        <div class="list-item">
          <div class="list-item-title">Safety rules</div>
          <ul class="muted" style="margin:8px 0 0 18px;padding:0">
            <li>CAPTCHAs, OTPs and declarations are always completed by you.</li>
            <li>No application is marked as Submitted without a confirmation reference.</li>
            <li>Legal declarations are never auto-accepted.</li>
          </ul>
        </div>
      </div>
    </div>`;
}

// ---------- Analytics ----------
async function renderAnalytics() {
  const apps = (await sb.from('applications').select('status,created_at').eq('user_id', state.user.id)).data || [];
  const matches = (await sb.from('opportunity_matches').select('score').eq('user_id', state.user.id)).data || [];
  const byStatus = apps.reduce((acc, a) => { acc[a.status] = (acc[a.status] || 0) + 1; return acc; }, {});
  const buckets = ['0-20', '21-40', '41-60', '61-80', '81-100'];
  const matchBuckets = buckets.map((b) => {
    const [lo, hi] = b.split('-').map(Number);
    return matches.filter((m) => m.score >= lo && m.score <= hi).length;
  });
  return `
    <div class="stack">
      <div class="grid cols-2">
        <div class="card">
          <div class="card-header"><h3>Applications by status</h3></div>
          ${Object.keys(byStatus).length ? `<table><tbody>${Object.entries(byStatus).map(([k, v]) => `<tr><td>${esc(k)}</td><td style="text-align:right">${v}</td></tr>`).join('')}</tbody></table>` : `<div class="empty"><p>No applications yet.</p></div>`}
        </div>
        <div class="card">
          <div class="card-header"><h3>Match score distribution</h3></div>
          <table><tbody>${buckets.map((b, i) => `<tr><td>${b}</td><td style="text-align:right">${matchBuckets[i]}</td></tr>`).join('')}</tbody></table>
        </div>
      </div>
    </div>`;
}

// ---------- Settings ----------
async function renderSettings() {
  return `
    <div class="stack">
      <div class="card">
        <div class="card-header"><h3>Connection status</h3></div>
        <div class="list">
          <div class="list-item"><div class="list-item-header"><div class="list-item-title">Database</div><span class="pill ok">${SUPABASE_URL.includes('YOUR-') ? 'Not configured' : 'Configured'}</span></div></div>
          <div class="list-item"><div class="list-item-header"><div class="list-item-title">Authentication</div><span class="pill ok">${state.user ? 'Signed in' : 'Not signed in'}</span></div></div>
          <div class="list-item"><div class="list-item-header"><div class="list-item-title">AI provider</div><button class="btn btn-secondary btn-sm" id="test-ai">Test</button></div><p class="muted" style="font-size:12px">Configured in Edge Function secrets (AI_API_KEY, AI_BASE_URL, AI_MODEL).</p></div>
          <div class="list-item"><div class="list-item-header"><div class="list-item-title">Edge Functions</div><button class="btn btn-secondary btn-sm" id="test-edge">Test</button></div></div>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h3>Account</h3></div>
        <p class="muted">${esc(state.user.email || '')}</p>
        <div style="margin-top:12px"><button class="btn btn-danger btn-sm" id="delete-account">Delete account data</button></div>
      </div>
    </div>`;
}

function bindSettings() {
  $('#test-ai')?.addEventListener('click', async () => {
    const { data, error } = await sb.functions.invoke('health-check', { body: {} });
    if (error) return toast('Edge Functions unreachable', 'err');
    if (!data?.ok) return toast('Backend error', 'err');
    if (!data.ai_configured) return toast('AI provider not configured — set AI_API_KEY in Supabase Edge Function secrets', 'err');
    toast(`AI ready (model: ${data.ai_model || 'unknown'})`, 'ok');
  });
  $('#test-edge')?.addEventListener('click', async () => {
    const { data, error } = await sb.functions.invoke('health-check', { body: {} });
    toast(error ? 'Edge Functions failed' : 'OK', error ? 'err' : 'ok');
  });
  $('#delete-account')?.addEventListener('click', async () => {
    const phrase = prompt('Type DELETE in capitals to permanently remove all of your data:');
    if (phrase !== 'DELETE') return toast('Cancelled', 'err');

    const { data: docs } = await sb.from('documents').select('storage_path').eq('user_id', state.user.id);
    const paths = (docs || []).map((d) => d.storage_path).filter(Boolean);
    if (paths.length) {
      const { error: stErr } = await sb.storage.from('documents').remove(paths);
      if (stErr) console.error('Storage removal failed', stErr);
    }

    const tables = [
      'application_events', 'application_answers', 'application_approvals',
      'applications', 'opportunity_matches', 'generated_documents',
      'projects', 'skills', 'education', 'experience', 'achievements',
      'certifications', 'preferences', 'documents', 'notifications',
      'audit_logs', 'opportunity_sources',
    ];
    const failures = [];
    for (const t of tables) {
      const { error } = await sb.from(t).delete().eq('user_id', state.user.id);
      if (error) failures.push(`${t}: ${error.message}`);
    }
    const { error: pErr } = await sb.from('profiles').delete().eq('user_id', state.user.id);
    if (pErr) failures.push(`profiles: ${pErr.message}`);

    state.profile = null;
    state.cache = {};

    if (failures.length) {
      console.error('Delete failures', failures);
      return toast('Some records failed to delete — see console', 'err');
    }

    await loadProfile();
    toast('Your data has been deleted. Auth account remains — remove it from Supabase dashboard.', 'ok');
    navigate('overview');
  });
}

// ============================================================
// Page-ready dispatch (binders)
// ============================================================
const BINDERS = {
  discover: bindDiscover,
  recommended: bindRecommended,
  approvals: bindApprovals,
  applications: bindApplications,
  'resume-studio': bindDocStudio,
  'document-studio': bindDocStudio,
  profile: bindProfile,
  projects: bindProjects,
  documents: bindDocuments,
  sources: bindSources,
  settings: bindSettings,
};

window.addEventListener('page-ready', (e) => {
  const b = BINDERS[e.detail.page];
  if (b) { try { b(); } catch (err) { console.error(err); } }
});

// ============================================================
// Boot
// ============================================================
initAuth();