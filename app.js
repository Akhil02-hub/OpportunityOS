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
let navSeq = 0;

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
const isRecentlyVerified = (value) => {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && timestamp <= Date.now() && Date.now() - timestamp <= 7 * 24 * 60 * 60 * 1000;
};
const uid = () => crypto.randomUUID();
const sanitizeUrl = (url) => {
  if (!url) return '#';
  const trimmed = String(url).trim();
  if (!trimmed) return '#';
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '#';
    return trimmed;
  } catch {
    return '#';
  }
};

async function reviewListing(opportunityId, url) {
  if (!state.user) return { ok: false, cancelled: false, open: false };
  const safeUrl = sanitizeUrl(url);
  if (safeUrl !== '#') window.open(safeUrl, '_blank', 'noopener,noreferrer');
  const answer = prompt('After checking the official listing, type OPEN if applications are currently accepted or CLOSED if they are not. Leave blank to cancel.');
  const status = (answer || '').trim().toLowerCase();
  if (!['open', 'closed'].includes(status)) return { ok: false, cancelled: true, open: false };
  const { data, error } = await sb.from('opportunities')
    .update({ availability_status: status, last_verified_at: new Date().toISOString() })
    .eq('id', opportunityId)
    .select('id, availability_status')
    .maybeSingle();
  if (error) {
    toast(error.message, 'err');
    return { ok: false, cancelled: false, open: false };
  }
  if (!data) {
    toast('Listing not found or you do not have permission to update it.', 'err');
    return { ok: false, cancelled: false, open: false };
  }
  toast(`Listing marked ${status} based on your review`, 'ok');
  navigate(state.currentPage);
  return { ok: true, cancelled: false, open: status === 'open' };
}

async function confirmEligibility(opportunityId, url, eligibilityStatus) {
  if (!state.user) return false;
  const safeUrl = sanitizeUrl(url);
  if (safeUrl !== '#') window.open(safeUrl, '_blank', 'noopener,noreferrer');
  const warning = eligibilityStatus === 'not_eligible' || eligibilityStatus === 'insufficient_information'
    ? ` The AI estimate is "${eligibilityStatus}", so review the official criteria carefully.`
    : '';
  if (!confirm(`I reviewed the official eligibility requirements and confirm I may apply.${warning}`)) return false;
  const { data, error } = await sb.from('opportunity_matches')
    .update({ eligibility_verified_at: new Date().toISOString() })
    .eq('user_id', state.user.id)
    .eq('opportunity_id', opportunityId)
    .select('opportunity_id')
    .maybeSingle();
  if (error) {
    toast(error.message, 'err');
    return false;
  }
  if (!data) {
    toast('Match record not found.', 'err');
    return false;
  }
  toast('Eligibility review saved', 'ok');
  navigate(state.currentPage);
  return true;
}

async function ensureApplicationReadiness(opportunityId) {
  if (!state.user) throw new Error('Session expired. Please sign in again.');
  const { data: opportunity, error: opportunityError } = await sb.from('opportunities')
    .select('id,availability_status,last_verified_at,application_url,source_url')
    .eq('id', opportunityId)
    .maybeSingle();
  if (opportunityError) throw opportunityError;
  if (!opportunity) throw new Error('Opportunity not found');

  const url = opportunity.application_url || opportunity.source_url;
  if (opportunity.availability_status !== 'open' || !isRecentlyVerified(opportunity.last_verified_at)) {
    const review = await reviewListing(opportunityId, url);
    if (review.cancelled) throw new Error('Listing review cancelled — cannot prepare application.');
    if (!review.ok) throw new Error('Listing could not be verified — cannot prepare application.');
    if (!review.open) throw new Error('Listing is marked closed — cannot prepare application.');
  }

  let { data: match, error: matchError } = await sb.from('opportunity_matches')
    .select('eligibility_status,computed_at,eligibility_verified_at')
    .eq('user_id', state.user.id)
    .eq('opportunity_id', opportunityId)
    .maybeSingle();
  if (matchError) throw matchError;
  if (!match || !isRecentlyVerified(match.computed_at)) {
    const { data, error } = await sb.functions.invoke('main-api/eligibility-engine', { body: { opportunity_id: opportunityId } });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    ({ data: match, error: matchError } = await sb.from('opportunity_matches')
      .select('eligibility_status,computed_at,eligibility_verified_at')
      .eq('user_id', state.user.id)
      .eq('opportunity_id', opportunityId)
      .maybeSingle());
    if (matchError) throw matchError;
  }
  if (!match || !isRecentlyVerified(match.computed_at)) {
    throw new Error('The eligibility engine ran but did not persist a fresh score. Try "Analyse" on this opportunity once more, then prepare.');
  }
  if (!isRecentlyVerified(match.eligibility_verified_at)) {
    return confirmEligibility(opportunityId, url, match.eligibility_status);
  }
  return true;
}

function toast(msg, kind = '') {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.remove('ok', 'err');
  if (kind === 'ok' || kind === 'err') t.classList.add(kind);
  t.classList.remove('hidden');
  if (!t.hasAttribute('role')) t.setAttribute('role', 'status');
  if (!t.hasAttribute('aria-live')) t.setAttribute('aria-live', 'polite');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), 3200);
}

let activeModal = null;
function openModal({ title, body, footer = '', onMount }) {
  if (activeModal) {
    try { activeModal.close(); } catch (_) { }
  }
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-header">
          <h3 id="modal-title">${esc(title)}</h3>
          <button class="btn btn-ghost btn-sm" id="modal-close" aria-label="Close">✕</button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-footer">${footer || '<button class="btn btn-secondary" id="modal-cancel">Close</button>'}</div>
      </div>
    </div>`;
  const previousFocus = document.activeElement;
  const onKey = (e) => {
    if (e.key === 'Escape') {
      wrappedClose();
      return;
    }
    if (e.key === 'Tab') {
      const focusable = Array.from(root.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href]'))
        .filter((element) => element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const wrappedClose = () => {
    document.removeEventListener('keydown', onKey);
    root.innerHTML = '';
    activeModal = null;
    if (previousFocus && previousFocus.focus) previousFocus.focus();
  };
  document.addEventListener('keydown', onKey);
  $('#modal-close').onclick = wrappedClose;
  const cancel = $('#modal-cancel');
  if (cancel) cancel.onclick = wrappedClose;
  $('#modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') wrappedClose();
  });
  activeModal = { close: wrappedClose };
  const firstFocusable = root.querySelector('input, select, textarea, button');
  if (firstFocusable) firstFocusable.focus();
  if (onMount) onMount({ close: wrappedClose });
  return activeModal;
}

function readForm(container) {
  const data = {};
  $$('[data-name]', container).forEach((el) => {
    data[el.dataset.name] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return data;
}

function applyPdfFields(container, values) {
  if (!container) return 0;
  let applied = 0;
  for (const [name, rawValue] of Object.entries(values)) {
    const field = $$('[data-name]', container).find((element) => element.dataset.name === name);
    if (!field || field.type === 'file') continue;
    const value = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue || '').trim();
    if (!value || field.value.trim()) continue;
    field.value = value;
    applied++;
  }
  return applied;
}

async function insertImportedProfileRows(table, rows, identityFields) {
  if (!rows.length) return 0;
  const { data: existing, error: existingError } = await sb.from(table)
    .select(identityFields.join(','))
    .eq('user_id', state.user.id);
  if (existingError) throw existingError;

  const keyFor = (row) => identityFields
    .map((field) => String(row[field] ?? '').trim().toLowerCase())
    .join('|');
  const known = new Set((existing || []).map(keyFor));
  const pending = [];
  for (const row of rows) {
    const key = keyFor(row);
    if (known.has(key)) continue;
    known.add(key);
    pending.push({ ...row, user_id: state.user.id });
  }
  if (!pending.length) return 0;
  const { error } = await sb.from(table).insert(pending);
  if (error) throw error;
  return pending.length;
}

async function importProfileSections(suggestions) {
  const sections = [
    ['skills', suggestions.skills || [], ['name']],
    ['education', suggestions.education || [], ['institution', 'degree', 'start_year', 'end_year']],
    ['experience', suggestions.experience || [], ['company', 'position', 'start_date']],
    ['achievements', suggestions.achievements || [], ['title', 'issuer']],
    ['certifications', suggestions.certifications || [], ['name', 'provider']],
  ];
  const imported = {};
  for (const [table, rows, identityFields] of sections) {
    imported[table] = await insertImportedProfileRows(table, rows, identityFields);
  }
  if (Object.values(imported).some((count) => count > 0)) await invalidateMatches();
  return imported;
}

function arrayFromComma(str) {
  return (str || '').split(',').map((s) => s.trim()).filter(Boolean);
}

const EXPORT_FORMATS = [
  ['pdf', 'PDF'],
  ['docx', 'DOCX (Word)'],
  ['txt', 'TXT'],
  ['odt', 'ODT'],
  ['rtf', 'RTF'],
];

function exportFormatSelect(id, label) {
  return `<select id="${id}" aria-label="${esc(label)}">${EXPORT_FORMATS.map(([value, name]) =>
    `<option value="${value}">${name}</option>`
  ).join('')}</select>`;
}

async function downloadExport(title, text, format) {
  if (!window.OpportunityDocumentExport) {
    throw new Error('Export tools are unavailable. Reload the page and try again.');
  }
  await window.OpportunityDocumentExport.downloadDocument({ title, text, format });
}

function appendExportFields(lines, fields) {
  for (const [label, rawValue] of fields) {
    const value = Array.isArray(rawValue)
      ? rawValue.filter(Boolean).join(', ')
      : (rawValue && typeof rawValue === 'object'
        ? Object.entries(rawValue).filter(([, entry]) => entry).map(([key, entry]) => `${key}: ${entry}`).join(', ')
        : String(rawValue ?? '').trim());
    if (value) lines.push(`${label}: ${value}`);
  }
}

function appendExportRecords(lines, heading, records, fields) {
  if (!records?.length) return;
  lines.push(heading.toUpperCase());
  for (const record of records) {
    const values = fields.map(([label, key]) => {
      const value = Array.isArray(record[key])
        ? record[key].join(', ')
        : (record[key] && typeof record[key] === 'object' ? JSON.stringify(record[key]) : record[key]);
      return value ? `${label}: ${value}` : '';
    }).filter(Boolean);
    if (values.length) lines.push(values.join('\n'));
    lines.push('');
  }
}

function profileExportText(data) {
  const lines = [];
  appendExportFields(lines, [
    ['Full name', data.profile.full_name],
    ['Email', data.profile.email],
    ['Phone', data.profile.phone],
    ['Date of birth', data.profile.birth_date],
    ['Gender', data.profile.gender],
    ['Nationality', data.profile.nationality],
    ['College email', data.profile.college_email],
    ['Address', [data.profile.current_address, data.profile.city, data.profile.district, data.profile.state, data.profile.postal_code, data.profile.country].filter(Boolean).join(', ')],
    ['Permanent address', data.profile.permanent_address],
    ['Other links', data.profile.other_links],
    ['LinkedIn', data.profile.linkedin_url],
    ['GitHub', data.profile.github_url],
    ['Portfolio', data.profile.portfolio_url],
    ['Website', data.profile.personal_website],
    ['Coding profiles', data.profile.coding_profiles],
    ['Social links', data.profile.social_links],
    ['Summary', data.profile.summary],
    ['Research interests', data.profile.research_interests],
    ['Research experience', data.profile.research_experience],
    ['Leadership experience', data.profile.leadership_experience],
    ['Event organisation experience', data.profile.event_organisation_experience],
    ['Public speaking experience', data.profile.public_speaking_experience],
    ['Community experience', data.profile.community_experience],
  ]);
  appendExportRecords(lines, 'Education', data.education, [
    ['Institution', 'institution'], ['Degree', 'degree'], ['Branch', 'branch'],
    ['Years', 'start_year'], ['Graduation year', 'end_year'], ['CGPA', 'cgpa'],
    ['Graduation date', 'graduation_date'], ['Current semester', 'current_semester'],
    ['Class rank', 'class_rank'], ['Attendance', 'attendance_percentage'],
    ['College AICTE ID', 'college_aicte_id'], ['Backlog details', 'backlog_details'], ['Achievements', 'achievements'],
  ]);
  appendExportRecords(lines, 'Skills', data.skills, [
    ['Skill', 'name'], ['Category', 'category'], ['Proficiency', 'proficiency'], ['Evidence', 'evidence'],
  ]);
  appendExportRecords(lines, 'Experience', data.experience, [
    ['Position', 'position'], ['Company', 'company'], ['Type', 'type'],
    ['Start date', 'start_date'], ['End date', 'end_date'], ['Current', 'current'],
    ['Responsibilities', 'responsibilities'], ['Achievements', 'achievements'], ['Skills used', 'skills_used'], ['Reference', 'reference_url'],
  ]);
  appendExportRecords(lines, 'Achievements', data.achievements, [
    ['Title', 'title'], ['Type', 'type'], ['Issuer', 'issuer'], ['Date', 'date'], ['Description', 'description'], ['URL', 'url'],
  ]);
  appendExportRecords(lines, 'Certifications', data.certifications, [
    ['Name', 'name'], ['Provider', 'provider'], ['Completed', 'completion_date'], ['Certificate', 'certificate_url'], ['Credential ID', 'credential_id'],
  ]);
  appendExportRecords(lines, 'Projects', data.projects, [
    ['Name', 'name'], ['Category', 'category'], ['Description', 'description'], ['Problem', 'problem'],
    ['Solution', 'solution'], ['Architecture', 'architecture'], ['Technologies', 'technologies'],
    ['Contribution', 'contribution'], ['Team details', 'team_details'], ['Results', 'results'],
    ['Metrics', 'project_metrics'], ['Skills demonstrated', 'skills_demonstrated'],
    ['GitHub', 'github_url'], ['Live demo', 'live_url'], ['Demo video', 'demo_url'],
    ['Documentation', 'documentation_url'], ['Testing report', 'testing_report_url'], ['Screenshots', 'screenshots'],
  ]);
  appendExportFields(lines, [
    ['Preferred categories', data.preferences.categories],
    ['Preferred countries', data.preferences.countries],
    ['Preferred roles', data.preferences.preferred_roles],
    ['Preferred locations', data.preferences.preferred_locations],
    ['Preferred institutions', data.preferences.preferred_institutions],
    ['Remote preference', data.preferences.remote_preference],
    ['Willing to relocate', data.preferences.willing_to_relocate === null ? '' : (data.preferences.willing_to_relocate ? 'Yes' : 'No')],
    ['Minimum stipend', data.preferences.min_stipend],
    ['Salary expectation', data.preferences.salary_expectation],
    ['Weekly hours', data.preferences.weekly_hours],
    ['Internship duration', data.preferences.internship_duration],
    ['Availability', data.preferences.joining_availability],
    ['Availability start', data.preferences.availability_start],
    ['Work authorisation', data.preferences.work_authorisation],
    ['Faculty preferences', data.preferences.faculty_preferences],
    ['Academic calendar', data.preferences.academic_calendar],
    ['Research interests', data.preferences.research_interests],
    ['Notes', data.preferences.notes],
  ]);
  return lines.join('\n').trim();
}

async function loadProfileExportData() {
  const userId = state.user.id;
  const results = await Promise.all([
    sb.from('profiles').select('*').eq('user_id', userId).maybeSingle(),
    sb.from('education').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
    sb.from('skills').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
    sb.from('experience').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
    sb.from('achievements').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
    sb.from('certifications').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
    sb.from('projects').select('*').eq('user_id', userId).eq('archived', false).order('created_at', { ascending: true }),
    sb.from('preferences').select('*').eq('user_id', userId).maybeSingle(),
  ]);
  const error = results.find((result) => result.error)?.error;
  if (error) throw error;
  return {
    profile: results[0].data || {},
    education: results[1].data || [],
    skills: results[2].data || [],
    experience: results[3].data || [],
    achievements: results[4].data || [],
    certifications: results[5].data || [],
    projects: results[6].data || [],
    preferences: results[7].data || {},
  };
}

function projectExportText(projects) {
  return projects.map((project, index) => [
    projects.length > 1 ? `PROJECT ${index + 1}` : '',
    `Name: ${project.name || ''}`,
    `Category: ${project.category || ''}`,
    `Dates: ${[project.start_date, project.end_date].filter(Boolean).join(' - ')}`,
    `Description: ${project.description || ''}`,
    `Problem: ${project.problem || ''}`,
    `Solution: ${project.solution || ''}`,
    `Architecture: ${project.architecture || ''}`,
    `Technologies: ${(project.technologies || []).join(', ')}`,
    `Contribution: ${project.contribution || ''}`,
    `Team: ${project.team_details || ''}`,
    `Results: ${project.results || ''}`,
    `Metrics: ${project.project_metrics || ''}`,
    `Skills: ${(project.skills_demonstrated || []).join(', ')}`,
    `GitHub: ${project.github_url || ''}`,
    `Live URL: ${project.live_url || ''}`,
    `Demo: ${project.demo_url || ''}`,
    `Documentation: ${project.documentation_url || ''}`,
    `Testing report: ${project.testing_report_url || ''}`,
    `Screenshots: ${project.screenshots ? JSON.stringify(project.screenshots) : ''}`,
    `Archived: ${project.archived ? 'Yes' : ''}`,
  ].filter((line) => !line.endsWith(': ')).join('\n')).join('\n\n');
}

const getFavicon = (url, org) => {
  let domain = '';
  try { if (url) domain = new URL(url).hostname; } catch (e) { }
  if (!domain && org) domain = org.toLowerCase().replace(/[^a-z0-9]/g, '') + '.com';
  if (!domain) return '';
  return `<img data-favicon src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=32" width="16" height="16" alt="" style="border-radius:4px;margin-right:8px;vertical-align:-3px;" loading="lazy">`;
};
document.addEventListener('error', (e) => {
  if (e.target && e.target.matches && e.target.matches('img[data-favicon]')) e.target.style.display = 'none';
}, true);

async function invalidateMatches() {
  if (!state.user) return;
  try {
    const { error } = await sb.from('opportunity_matches').delete().eq('user_id', state.user.id);
    if (error) {
      console.error('Failed to invalidate matches:', error);
      toast('Warning: could not clear old matches', 'err');
    }
  } finally {
    state.cache.discoverMatching = false;
    state.cache.discoverAttempted = new Set();
  }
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
  sb.auth.onAuthStateChange(async (event, session) => {
    try {
      if (event === 'SIGNED_OUT') showAuth();
      if (event === 'SIGNED_IN' && session?.user && !state.user) {
        state.user = session.user;
        await onSignedIn();
      }
      if (event === 'PASSWORD_RECOVERY') {
        openPasswordResetModal();
      }
    } catch (e) {
      console.error('[auth]', e);
      toast(e.message || 'Auth error', 'err');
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
  if (!data) {
    const { error: upsertError } = await sb.from('profiles').upsert({ user_id: state.user.id }, { onConflict: 'user_id' });
    if (upsertError) { console.error(upsertError); return; }
    state.profile = { user_id: state.user.id };
    return;
  }
  state.profile = data;
}

function openPasswordResetModal() {
  openModal({
    title: 'Set new password',
    body: `
      <div class="stack">
        <div class="field"><label>New password (min 8 chars)</label><input type="password" id="reset-pw" autocomplete="new-password" minlength="8" /></div>
        <div class="field"><label>Confirm password</label><input type="password" id="reset-pw-confirm" autocomplete="new-password" minlength="8" /></div>
        <p class="muted" id="reset-msg"></p>
      </div>`,
    footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
             <button class="btn btn-primary" id="reset-save">Update password</button>`,
    onMount: ({ close }) => {
      $('#modal-cancel').onclick = close;
      $('#reset-save').onclick = async () => {
        const pw = $('#reset-pw').value;
        const pw2 = $('#reset-pw-confirm').value;
        const msg = $('#reset-msg');
        msg.textContent = '';
        if (pw.length < 8) { msg.textContent = 'Password must be at least 8 characters.'; return; }
        if (pw !== pw2) { msg.textContent = 'Passwords do not match.'; return; }
        const { error } = await sb.auth.updateUser({ password: pw });
        if (error) { msg.textContent = error.message; return; }
        toast('Password updated successfully', 'ok');
        close();
      };
    },
  });
}

// Auth form
let authMode = 'signin';
$$('[data-authtab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    authMode = btn.dataset.authtab;
    const isSignup = authMode === 'signup';
    $$('[data-authtab]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('#auth-name-wrap').classList.toggle('hidden', !isSignup);
    $('#auth-name').required = isSignup;
    const pw = $('#auth-password');
    pw.setAttribute('autocomplete', isSignup ? 'new-password' : 'current-password');
    if (isSignup) pw.setAttribute('minlength', '8');
    else pw.removeAttribute('minlength');
    $('#auth-forgot').classList.toggle('hidden', isSignup);
    $('#auth-submit').textContent = isSignup ? 'Create account' : 'Sign in';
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

async function navigate(page) {
  if (!state.user) return;
  if (!PAGES[page]) page = 'overview';
  const seq = ++navSeq;
  state.currentPage = page;
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === page));
  $('#topbar-title').textContent = PAGE_TITLES[page] || 'Overview';
  const view = $('#view');
  $('#modal-root').innerHTML = '';
  view.innerHTML = `<div class="empty"><p><span class="spinner dark"></span> Loading…</p></div>`;
  try {
    const html = await PAGES[page]();
    if (seq !== navSeq) return;
    view.innerHTML = html;
    if (window.innerWidth < 820) {
      $('#sidebar').classList.remove('open');
      $('#menu-toggle')?.setAttribute('aria-expanded', 'false');
      $('#sidebar-backdrop')?.classList.remove('show');
    }
    view.focus({ preventScroll: true });
    const binder = BINDERS[page];
    if (binder) {
      try { binder(); }
      catch (binderErr) {
        console.error('[binder]', page, binderErr);
        toast('Some actions on this page may not work — see console', 'err');
      }
    }
  } catch (err) {
    if (seq !== navSeq) return;
    console.error(err);
    view.innerHTML = `<div class="empty"><h3>Something went wrong</h3><p>${esc(err.message || err)}</p></div>`;
  }
}

window.addEventListener('hashchange', () => navigate(location.hash.replace('#', '') || 'overview'));
function setSidebarOpen(open) {
  $('#sidebar').classList.toggle('open', open);
  $('#menu-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
  $('#sidebar-backdrop')?.classList.toggle('show', open);
}
$('#menu-toggle').addEventListener('click', () => {
  setSidebarOpen(!$('#sidebar').classList.contains('open'));
});
$('#sidebar-backdrop')?.addEventListener('click', () => setSidebarOpen(false));
// ============================================================
// PAGES
// ============================================================

// ---------- Overview ----------
async function renderOverview() {
  const [appsRes, matchesRes, oppsRes, notifRes] = await Promise.all([
    sb.from('applications').select('id,status,opportunity_id,created_at').eq('user_id', state.user.id),
    sb.from('opportunity_matches').select('id,score,eligibility_status').eq('user_id', state.user.id),
    sb.from('opportunities').select('id', { count: 'exact', head: true }).eq('availability_status', 'open'),
    sb.from('notifications').select('*').eq('user_id', state.user.id).eq('read', false).order('created_at', { ascending: false }).limit(5),
  ]);
  const queryError = [appsRes, matchesRes, oppsRes, notifRes].find((result) => result.error)?.error;
  if (queryError) throw queryError;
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

  const { data: upcomingData, error: upcomingError } = await sb.from('opportunities')
    .select('id,title,organization,deadline')
    .eq('availability_status', 'open')
    .not('deadline', 'is', null)
    .gte('deadline', todayISO())
    .order('deadline', { ascending: true })
    .limit(5);
  if (upcomingError) throw upcomingError;
  const upcoming = upcomingData || [];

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
  if (recs.error) throw recs.error;
  const rows = recs.data || [];
  if (!rows.length) {
    return `<div class="empty"><p>No matches yet. Add opportunities and run matching from the Discover page.</p></div>`;
  }
  return `<div class="list">${rows.map((m) => `
    <div class="list-item">
      <div class="list-item-header">
        <div>
          <div class="list-item-title" style="display:flex;align-items:center;">
            ${getFavicon(null, m.opportunities?.organization)} ${esc(m.opportunities?.title || 'Opportunity')}
          </div>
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
  const [{ data: opps, error }, { data: matches, error: matchesError }, { data: apps, error: appsError }] = await Promise.all([
    sb.from('opportunities')
      .select('id,title,organization,category,target_group,country,location,remote,deadline,availability_status,application_url,source_url,last_verified_at,description')
      .order('created_at', { ascending: false })
      .limit(200),
    sb.from('opportunity_matches').select('opportunity_id,score,eligibility_status,computed_at,eligibility_verified_at').eq('user_id', state.user.id),
    sb.from('applications').select('id,opportunity_id,status').eq('user_id', state.user.id),
  ]);
  if (error) throw error;
  if (matchesError) throw matchesError;
  if (appsError) throw appsError;

  const matchMap = new Map((matches || []).map((m) => [m.opportunity_id, m]));
  const appMap = new Map((apps || []).map((a) => [a.opportunity_id, a]));
  const allOpps = opps || [];
  const selectedTargetGroup = state.cache.discoverTargetGroup || 'all';
  const pending = allOpps.filter((o) =>
    o.availability_status === 'open' &&
    (!matchMap.has(o.id) || !isRecentlyVerified(matchMap.get(o.id)?.computed_at)) &&
    !state.cache.discoverAttempted.has(o.id)
  ).slice(0, 20);

  if (pending.length && !state.cache.discoverMatching) {
    state.cache.discoverMatching = true;
    (async () => {
      for (const o of pending) {
        state.cache.discoverAttempted.add(o.id);
        try {
          const { data, error: e } = await sb.functions.invoke('main-api/eligibility-engine', { body: { opportunity_id: o.id } });
          if (!e && data && !data.error) matchMap.set(o.id, { opportunity_id: o.id, score: data.score, eligibility_status: data.eligibility_status, computed_at: new Date().toISOString() });
        } catch (_) { }
      }
      state.cache.discoverMatching = false;
      if (state.currentPage === 'discover') navigate('discover');
    })();
  }

  const list = allOpps.filter((o) => {
    if (category && o.category !== category) return false;
    if (selectedTargetGroup !== 'all' && o.target_group !== selectedTargetGroup) return false;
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
    const listingVerified = o.availability_status === 'open' && isRecentlyVerified(o.last_verified_at);
    const matchFresh = m && isRecentlyVerified(m.computed_at);
    const eligibilityVerified = matchFresh && isRecentlyVerified(m.eligibility_verified_at);
    const action = a
      ? `<span class="pill ${appPill}">${esc(appStatus)}</span> <button class="btn btn-secondary btn-sm" data-view-app="${a.id}">View</button>`
      : !listingVerified
        ? `<button class="btn btn-secondary btn-sm" data-verify-listing="${o.id}" data-url="${esc(o.application_url || o.source_url || '')}">Review listing</button>`
        : !matchFresh
          ? `<span class="pill">Analysing eligibility…</span>`
          : !eligibilityVerified
            ? `<button class="btn btn-secondary btn-sm" data-verify-eligibility="${o.id}" data-status="${esc(elig)}" data-url="${esc(o.application_url || o.source_url || '')}">Review eligibility</button>`
            : `<button class="btn btn-primary btn-sm" data-apply="${o.id}">Prepare application</button>`;
    return `
    <tr>
      <td>
        <div style="font-weight:600; display:flex; align-items:center;">
          ${getFavicon(o.application_url || o.source_url, o.organization)}
          ${esc(o.title)}
        </div>
        <div class="muted" style="font-size:12px">${esc(o.organization || '')}</div>
      </td>
      <td>${esc(o.category || '—')}</td>
      <td>${esc(o.country || '—')}${o.remote ? ' <span class="tag">Remote</span>' : ''}</td>
      <td>${fmtDate(o.deadline)}</td>
      <td><span class="pill ${listingVerified ? 'ok' : o.availability_status === 'closed' ? 'err' : 'warn'}">${listingVerified ? 'Open · reviewed' : esc(o.availability_status || 'Needs review')}</span></td>
      <td>${m ? `<span class="pill ${eligPill}">${esc(elig)}</span> <span class="score-badge">${score}</span>` : `<span class="pill">analysing…</span>`}</td>
      <td class="actions">
        ${action}
        <a class="btn btn-ghost btn-sm" href="${esc(sanitizeUrl(o.application_url || o.source_url))}" target="_blank" rel="noopener">Open</a>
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
          <div class="field"><label>Search target group</label>
            <select id="discover-target-group">
              <option value="all">All targets</option>
              <option value="software_engineering">Full-stack &amp; software engineering</option>
              <option value="ai_data_science">AI &amp; data science</option>
              <option value="cloud_infrastructure">Cloud &amp; infrastructure</option>
              <option value="scholarships_fellowships">Scholarships &amp; fellowships</option>
              <option value="open_source_programmes">Open-source programmes</option>
              <option value="hackathons_competitions">Hackathons &amp; competitions</option>
              <option value="student_programmes">Student programmes</option>
              <option value="government_internships">Government internships</option>
              <option value="company_careers">Company career portals</option>
            </select>
          </div>
        </div>
        <p class="muted" style="margin-top:8px">Search results are not confirmed openings. Check the official listing and eligibility before preparing an application. Searching all targets uses one provider query per group.</p>
      </div>
      <div class="card">
        ${list.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Opportunity</th><th>Category</th><th>Location</th><th>Deadline</th><th>Availability</th><th>Match</th><th></th></tr></thead>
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
  if (!state.user) return;
  const q = $('#discover-q');
  const cat = $('#discover-cat');
  const targetGroup = $('#discover-target-group');
  const apply = () => {
    if (!q || !cat) return;
    state.cache.discoverQuery = q.value;
    state.cache.discoverCategory = cat.value;
    state.cache.discoverTargetGroup = targetGroup?.value || 'all';
    navigate('discover');
  };
  if (q) q.addEventListener('input', () => {
    const caret = q.selectionStart;
    clearTimeout(q._t);
    q._t = setTimeout(async () => {
      state.cache.discoverQuery = q.value;
      state.cache.discoverCategory = cat?.value || '';
      state.cache.discoverTargetGroup = targetGroup?.value || 'all';
      await navigate('discover');
      setTimeout(() => {
        const fresh = $('#discover-q');
        if (!fresh) return;
        fresh.focus();
        const pos = Math.min(caret, fresh.value.length);
        try { fresh.setSelectionRange(pos, pos); } catch (_) { }
      }, 0);
    }, 300);
  });
  if (cat) cat.addEventListener('change', apply);
  if (targetGroup) {
    targetGroup.value = state.cache.discoverTargetGroup || 'all';
    targetGroup.addEventListener('change', apply);
  }

  const addOpp = () => openOpportunityModal();
  $('#add-opp-btn')?.addEventListener('click', addOpp);
  $('#empty-add-opp')?.addEventListener('click', addOpp);

  $('#global-analyse-btn')?.addEventListener('click', async (e) => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const btn = e.currentTarget;
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Searching the web...';

    try {
      // 1. Fetch new opportunities via SerpAPI (discover-web edge function)
      const selectedGroup = targetGroup?.value || 'all';
      const { data: web, error: webErr } = await sb.functions.invoke('main-api/discover-web', {
        body: {
          groups: selectedGroup === 'all' ? undefined : [selectedGroup],
          query: q?.value || '',
        },
      });
      if (webErr) throw webErr;
      if (web?.error) throw new Error(web.error);

      const added = web?.added || 0;
      if (web?.errors?.length) console.warn('Some opportunity searches failed:', web.errors);

      // 2. Fetch unanalysed opportunities
      const { data: fresh, error: freshError } = await sb.from('opportunities')
        .select('id').eq('availability_status', 'needs_review')
        .order('created_at', { ascending: false }).limit(30);
      if (freshError) throw freshError;

      // 3. Analyse them using the AI matching engine
      for (const o of fresh || []) {
        try { await sb.functions.invoke('main-api/eligibility-engine', { body: { opportunity_id: o.id } }); }
        catch (error) { console.error('Opportunity analysis failed:', error); }
      }

      const msg = web?.errors?.length
        ? `Found ${added} new opportunities (${web.errors.length} search group(s) failed — see console).`
        : `Found ${added} new opportunities. Verify openings and eligibility before applying.`;
      toast(msg, 'ok');
      navigate('discover');
    } catch (err) {
      toast(err.message || 'Search failed. Ensure SERPAPI_KEY is configured.', 'err');
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  });
  $('#sync-sources-btn')?.addEventListener('click', async (e) => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const btn = e.currentTarget;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Syncing…';
    try {
      const { data, error } = await sb.functions.invoke('main-api/opportunity-sync', { body: {} });
      if (error) throw error;
      toast(`Sync complete. ${data?.new_records || 0} new opportunities.`, 'ok');
      navigate('discover');
    } catch (err) { toast(err.message || 'Sync failed', 'err'); }
    finally { btn.disabled = false; btn.textContent = 'Sync sources'; }
  });
  $$('[data-verify-listing]').forEach((button) => button.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    await reviewListing(button.dataset.verifyListing, button.dataset.url);
  }));
  $$('[data-verify-eligibility]').forEach((button) => button.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    await confirmEligibility(button.dataset.verifyEligibility, button.dataset.url, button.dataset.status);
  }));
  $$('[data-apply]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const oppId = b.dataset.apply;
    let appId = null;

    // Prevent duplicates check
    const { data: existing, error: existingError } = await sb.from('applications').select('id,status').eq('user_id', state.user.id).eq('opportunity_id', oppId).maybeSingle();
    if (existingError) return toast(existingError.message, 'err');
    if (existing && !['submission_failed', 'rejected', 'drafting', 'withdrawn', 'expired'].includes(existing.status)) {
      toast('You have already applied for this opportunity!', 'err');
      navigate('discover');
      return;
    }

    b.disabled = true; b.innerHTML = '<span class="spinner"></span> Preparing…';
    try {
      if (!await ensureApplicationReadiness(oppId)) {
        b.disabled = false;
        b.textContent = 'Prepare application';
        return;
      }
      const { data: prep, error: prepErr } = await sb.functions.invoke('main-api/application-preparation', { body: { opportunity_id: oppId, mode: 'draft_only' } });
      if (prepErr) throw prepErr;
      if (prep?.error) throw new Error(prep.error);
      appId = prep?.application?.id;
      if (!appId) throw new Error('Application preparation did not return an application id.');
      const { data: r, error: rErr } = await sb.functions.invoke('main-api/document-generator', { body: { opportunity_id: oppId, application_id: appId, type: 'resume' } });
      if (rErr || r?.error) throw new Error((rErr?.message || r?.error) || 'Resume generation failed');
      const { data: c, error: cErr } = await sb.functions.invoke('main-api/document-generator', { body: { opportunity_id: oppId, application_id: appId, type: 'cover_letter' } });
      if (cErr || c?.error) throw new Error((cErr?.message || c?.error) || 'Cover letter generation failed');
      await sb.from('applications').update({ status: 'awaiting_approval' }).eq('id', appId).eq('user_id', state.user.id);
      await sb.from('application_events').insert({ user_id: state.user.id, application_id: appId, type: 'documents_generated' });
      toast('Application prepared — review in Approval Queue', 'ok');
      navigate('approvals');
    } catch (err) {
      if (appId) {
        await sb.from('applications').update({ status: 'submission_failed' }).eq('id', appId).eq('user_id', state.user.id);
        try { await sb.from('application_events').insert({ user_id: state.user.id, application_id: appId, type: 'partial_failure', payload: { error: err.message } }); } catch (_) { }
      }
      toast(err.message || 'Preparation failed', 'err');
      b.disabled = false; b.textContent = 'Prepare application';
    }
  }));
  $$('[data-view-app]').forEach((b) => b.addEventListener('click', () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    openApplicationReview(b.dataset.viewApp);
  }));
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
          <div class="field"><label>Availability</label><select data-name="availability_status"><option value="needs_review">Needs official review</option><option value="open">Open (not verified)</option><option value="closed">Closed</option></select></div>
        </div>
        <p class="muted">New entries are unverified until you check the official listing in Discover.</p>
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
        if (!state.user) return toast('Session expired. Please sign in again.', 'err');
        const body = $('#modal-root .modal-body');
        const raw = readForm(body);
        if (!raw.title) return toast('Title required', 'err');
        const payload = {
          submitted_by: state.user.id,
          title: raw.title,
          organization: raw.organization || null,
          category: raw.category || null,
          country: raw.country || null,
          location: raw.location || null,
          remote: raw.remote === 'true',
          deadline: raw.deadline || null,
          availability_status: raw.availability_status || 'needs_review',
          application_url: raw.application_url || null,
          source_url: raw.application_url || null,
          description: raw.description || null,
          eligibility_requirements: raw.eligibility_requirements || null,
          required_skills: arrayFromComma(raw.required_skills),
          compensation: raw.compensation || null,
          discovered_at: new Date().toISOString(),
          last_verified_at: null,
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
  if (!state.user) return toast('Session expired. Please sign in again.', 'err');
  btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span>';
  try {
    const { data, error } = await sb.functions.invoke('main-api/eligibility-engine', { body: { opportunity_id: oppId } });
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
                <div class="list-item-title" style="display:flex;align-items:center;">
                  ${getFavicon(o.application_url || o.source_url, o.organization)} ${esc(o.title || '')}
                </div>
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
              <button class="btn btn-primary btn-sm" data-prepare="${o.id}">Review &amp; prepare</button>
              <a class="btn btn-secondary btn-sm" href="${esc(sanitizeUrl(o.application_url || o.source_url))}" target="_blank" rel="noopener">View opportunity</a>
            </div>
          </div>`;
  }).join('')}
    </div>`;
}

function bindRecommended() {
  if (!state.user) return;
  $$('[data-prepare]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    b.disabled = true; b.innerHTML = '<span class="spinner"></span> Preparing…';
    try {
      const oppId = b.dataset.prepare;
      const { data: existing, error: existingError } = await sb.from('applications').select('id,status').eq('user_id', state.user.id).eq('opportunity_id', oppId).maybeSingle();
      if (existingError) throw existingError;
      if (existing && !['submission_failed', 'rejected', 'drafting', 'withdrawn', 'expired'].includes(existing.status)) {
        toast('You have already applied for this opportunity!', 'err');
        navigate('recommended');
        return;
      }
      if (!await ensureApplicationReadiness(oppId)) {
        b.disabled = false;
        b.textContent = 'Review & prepare';
        return;
      }
      const { data, error } = await sb.functions.invoke('main-api/application-preparation', {
        body: { opportunity_id: oppId, mode: 'draft_only' },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      toast('Draft created — review in Approval Queue', 'ok');
      navigate('approvals');
    } catch (err) {
      toast(err.message || 'Preparation failed', 'err');
      b.disabled = false; b.textContent = 'Review & prepare';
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
                <div class="list-item-title" style="display:flex;align-items:center;">
                  ${getFavicon(o.application_url || o.source_url, o.organization)} ${esc(o.title || '')}
                </div>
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
              <button class="btn btn-primary btn-sm" data-approve="${a.id}" ${docs.length ? '' : 'disabled title="Generate documents first"'}>Approve</button>
              <button class="btn btn-danger btn-sm" data-reject="${a.id}">Reject</button>
              <a class="btn btn-ghost btn-sm" href="${esc(sanitizeUrl(o.application_url))}" target="_blank" rel="noopener">Official page</a>
            </div>
          </div>`;
  }).join('')}
    </div>`;
}

function bindApprovals() {
  if (!state.user) return;
  $$('[data-approve]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const id = b.dataset.approve;
    b.disabled = true;
    const { error } = await sb.from('applications').update({
      status: 'approved', approved_at: new Date().toISOString(),
    }).eq('id', id).eq('user_id', state.user.id);
    if (error) { toast(error.message, 'err'); b.disabled = false; return; }
    const { error: evErr } = await sb.from('application_events').insert({
      user_id: state.user.id, application_id: id, type: 'approved',
    });
    if (evErr) console.error('Event log failed:', evErr);
    toast('Application approved', 'ok');
    navigate('approvals');
  }));
  $$('[data-reject]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    if (!confirm('Reject this application?')) return;
    const id = b.dataset.reject;
    const { error } = await sb.from('applications').update({ status: 'rejected' }).eq('id', id).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    const { error: evErr } = await sb.from('application_events').insert({ user_id: state.user.id, application_id: id, type: 'rejected' });
    if (evErr) console.error('Event log failed:', evErr);
    toast('Application rejected', 'ok');
    navigate('approvals');
  }));
  $$('[data-gen-doc]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const id = b.dataset.genDoc;
    b.disabled = true; b.innerHTML = '<span class="spinner"></span>';
    try {
      const app = (await sb.from('applications').select('opportunity_id').eq('id', id).single()).data;
      if (!app?.opportunity_id) throw new Error('Application missing opportunity');
      for (const type of ['resume', 'cover_letter']) {
        const { data, error } = await sb.functions.invoke('main-api/document-generator', {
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
  if (!state.user) return toast('Session expired. Please sign in again.', 'err');
  try {
    const { data: app, error: appErr } = await sb
      .from('applications')
      .select('*, opportunities(*), generated_documents(*)')
      .eq('id', id)
      .eq('user_id', state.user.id)
      .single();
    if (appErr || !app) return toast('Application not found or not accessible', 'err');

    const { data: answers, error: answersError } = await sb.from('application_answers').select('*').eq('application_id', id).eq('user_id', state.user.id);
    if (answersError) throw answersError;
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
          if (!state.user) return toast('Session expired. Please sign in again.', 'err');
          const docId = btn.dataset.saveDoc;
          const ta = $(`[data-doc-edit="${docId}"]`);
          const { error } = await sb.from('generated_documents').update({ content: ta.value, updated_at: new Date().toISOString() }).eq('id', docId).eq('user_id', state.user.id);
          if (error) return toast(error.message, 'err');
          toast('Document saved', 'ok');
        }));
        const submitBtn = $('#mark-submitted');
        if (submitBtn) submitBtn.onclick = async () => {
          if (!state.user) return toast('Session expired. Please sign in again.', 'err');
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
            <td><div style="font-weight:600; display:flex; align-items:center;">${getFavicon(a.opportunities?.application_url, a.opportunities?.organization)} ${esc(a.opportunities?.title || '')}</div><div class="muted" style="font-size:12px">${esc(a.opportunities?.organization || '')}</div></td>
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
  if (!state.user) return;
  $$('[data-status-for]').forEach((sel) => sel.addEventListener('change', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const id = sel.dataset.statusFor;
    const { error } = await sb.from('applications').update({ status: sel.value }).eq('id', id).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    const { error: evErr } = await sb.from('application_events').insert({ user_id: state.user.id, application_id: id, type: 'status_changed', payload: { to: sel.value } });
    if (evErr) console.error('Event log failed:', evErr);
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
  const docs = (data || []).filter((d) => typeFilter === 'any' || ['resume', 'cv'].includes(d.type));
  return `
    <div class="stack">
      <div class="section-title export-section-title">
        <h2>${typeFilter === 'any' ? 'Document Studio' : 'Resume &amp; CV Studio'}</h2>
        <div class="export-actions">
          ${exportFormatSelect('document-export-format', 'Document export format')}
          <button class="btn btn-secondary" id="new-doc-btn">Generate from opportunity</button>
        </div>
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
          <div class="list-item-actions" style="margin-top:12px">
            <button class="btn btn-secondary btn-sm" data-export-document="${d.id}">Download</button>
            <button class="btn btn-secondary btn-sm" data-edit-doc="${d.id}">Edit</button>
          </div>
        </div>`).join('')}</div>` : `<div class="empty"><h3>No documents yet</h3><p>Generate a resume, CV, cover letter or SOP from a matched opportunity.</p><button class="btn btn-primary" id="new-doc-btn-empty">Generate now</button></div>`}
    </div>`;
}

function bindDocStudio() {
  if (!state.user) return;
  const openGen = async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const { data: opportunities, error: opportunitiesError } = await sb.from('opportunities')
      .select('id,title,organization')
      .order('created_at', { ascending: false })
      .limit(200);
    if (opportunitiesError) return toast(opportunitiesError.message, 'err');
    if (!opportunities?.length) return toast('Search for opportunities before generating a tailored document.', 'err');
    openModal({
      title: 'Generate document',
      body: `
        <div class="stack">
          <div class="field"><label>Target opportunity</label>
            <select data-name="opp">${opportunities.map((opportunity) => `<option value="${esc(opportunity.id)}">${esc(opportunity.title)}${opportunity.organization ? ` — ${esc(opportunity.organization)}` : ''}</option>`).join('')}</select>
          </div>
          <div class="field"><label>Document type</label>
            <select data-name="type">
              <option value="resume">ATS Resume</option>
              <option value="cv">Academic CV</option>
              <option value="cover_letter">Cover Letter</option>
              <option value="sop">Statement of Purpose</option>
              <option value="portfolio">Project Portfolio</option>
              <option value="founder_profile">Founder Profile</option>
              <option value="personal_statement">Personal Statement</option>
            </select>
          </div>
          <p class="muted">Documents use only the information in your profile and the selected opportunity. Review and edit the result before using it.</p>
        </div>`,
      footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
               <button class="btn btn-primary" id="gen-doc-run">Generate</button>`,
      onMount: ({ close }) => {
        $('#modal-cancel').onclick = close;
        $('#gen-doc-run').onclick = async () => {
          if (!state.user) return toast('Session expired. Please sign in again.', 'err');
          const body = $('#modal-root .modal-body');
          const raw = readForm(body);
          if (!raw.opp) return toast('Opportunity ID required', 'err');
          try {
            const { data, error } = await sb.functions.invoke('main-api/document-generator', {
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
  $$('[data-export-document]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const { data, error } = await sb.from('generated_documents').select('title,type,content')
        .eq('id', button.dataset.exportDocument).eq('user_id', state.user.id).single();
      if (error) throw error;
      const title = data.title || data.type || 'Document';
      await downloadExport(title, data.content || '', $('#document-export-format').value);
      toast('Document downloaded', 'ok');
    } catch (error) {
      toast(error.message || 'Document export failed', 'err');
    } finally {
      button.disabled = false;
    }
  }));
  $$('[data-edit-doc]').forEach((b) => b.addEventListener('click', async () => {
    const { data, error } = await sb.from('generated_documents').select('*').eq('id', b.dataset.editDoc).eq('user_id', state.user.id).single();
    if (error) return toast(error.message, 'err');
    if (!data) return toast('Document not found or not accessible', 'err');
    openModal({
      title: data.title || data.type,
      body: `<textarea id="edit-doc-content" style="min-height:400px;font-family:ui-monospace,monospace;font-size:12.5px">${esc(data.content || '')}</textarea>`,
      footer: `<button class="btn btn-secondary" id="modal-cancel">Close</button>
               <button class="btn btn-primary" id="save-edit-doc">Save</button>`,
      onMount: ({ close }) => {
        $('#modal-cancel').onclick = close;
        $('#save-edit-doc').onclick = async () => {
          if (!state.user) return toast('Session expired. Please sign in again.', 'err');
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
      <div class="section-title export-section-title">
        <h2>Master profile</h2>
        <div class="export-actions">
          ${exportFormatSelect('profile-export-format', 'Profile export format')}
          <button class="btn btn-secondary" id="export-profile">Export profile</button>
        </div>
      </div>
      <div class="pdf-import-panel card">
        <h3>Import profile from PDF</h3>
        <p class="muted">Extract contact details, profile links, education, skills, experience, achievements, and certifications locally in your browser. Personal fields are filled for review; other sections are previewed and added only after confirmation. The PDF is not uploaded. Text-based PDFs only (10 MB max).</p>
        <div class="pdf-import-actions">
          <label class="btn btn-secondary btn-sm" for="profile-pdf-input">Choose resume PDF</label>
          <input id="profile-pdf-input" class="hidden" type="file" accept="application/pdf,.pdf" />
          <span id="profile-pdf-status" class="pdf-import-status muted" role="status" aria-live="polite">No PDF selected.</span>
        </div>
      </div>
      <div class="tabs">
        ${['personal', 'education', 'skills', 'experience', 'achievements', 'certifications', 'preferences'].map((t, i) => `<button class="tab ${i === 0 ? 'active' : ''}" data-ptab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}
      </div>
      <div id="profile-tab-body"></div>
    </div>`;
}

function bindProfile() {
  if (!state.user) return;
  $('#export-profile')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const data = await loadProfileExportData();
      const title = `${data.profile.full_name || 'Master'} Profile`;
      await downloadExport(title, profileExportText(data), $('#profile-export-format').value);
      toast('Profile export downloaded', 'ok');
    } catch (error) {
      toast(error.message || 'Profile export failed', 'err');
    } finally {
      button.disabled = false;
    }
  });
  $$('[data-ptab]').forEach((t) => t.addEventListener('click', () => {
    $$('[data-ptab]').forEach((x) => x.classList.toggle('active', x === t));
    loadProfileTab(t.dataset.ptab);
  }));
  $('#profile-pdf-input')?.addEventListener('change', async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const status = $('#profile-pdf-status');
    input.disabled = true;
    status.textContent = 'Extracting PDF locally…';
    try {
      if (!window.OpportunityPdfImport) throw new Error('PDF import is unavailable. Reload the page and try again.');
      const text = await window.OpportunityPdfImport.extractPdfText(file);
      const suggestions = window.OpportunityPdfImport.extractProfile(text);
      const hasData = Object.values(suggestions).some((value) =>
        (typeof value === 'string' && value.trim()) || (Array.isArray(value) && value.length > 0)
      );
      if (!hasData) {
        throw new Error('No recognizable profile details were found in this PDF.');
      }
      if (!input.isConnected) return;
      $$('[data-ptab]').forEach((tab) => tab.classList.toggle('active', tab.dataset.ptab === 'personal'));
      await loadProfileTab('personal');
      const applied = applyPdfFields($('#profile-tab-body'), suggestions);
      const importableSections = [
        ['skills', 'skill', suggestions.skills || []],
        ['education', 'education', suggestions.education || []],
        ['experience', 'experience', suggestions.experience || []],
        ['achievements', 'achievement', suggestions.achievements || []],
        ['certifications', 'certification', suggestions.certifications || []],
      ].filter(([, , rows]) => rows.length);
      let sectionMessage = '';
      if (importableSections.length) {
        const preview = importableSections.map(([table, label, rows]) => {
          const names = rows.slice(0, 4).map((row) => row.name || row.title || row.institution || row.company).filter(Boolean);
          return `${label}: ${rows.length}${names.length ? ` (${names.join(', ')})` : ''}`;
        }).join('\n');
        if (confirm(`Import these resume sections into your profile? Existing entries are kept and duplicates are skipped.\n\n${preview}`)) {
          const imported = await importProfileSections(suggestions);
          const total = Object.values(imported).reduce((sum, count) => sum + count, 0);
          sectionMessage = ` Imported ${total} new profile record${total === 1 ? '' : 's'}; duplicates were skipped.`;
        } else {
          sectionMessage = ' Other sections were not saved.';
        }
      }
      status.textContent = `${applied ? `Filled ${applied} empty personal field${applied === 1 ? '' : 's'}. Review and save those fields.` : 'Existing personal values were preserved.'}${sectionMessage}`;
      toast(applied ? 'Resume details extracted. Review the personal fields and save them.' : 'Resume details extracted; existing personal values were preserved.', applied ? 'ok' : '');
    } catch (error) {
      status.textContent = error.message || 'PDF extraction failed.';
      toast(status.textContent, 'err');
    } finally {
      input.disabled = false;
    }
  });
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
  const coding = p.coding_profiles || {};
  const socials = p.social_links || {};
  return `
    <div class="card">
      <div class="stack">
        <div class="row">
          <div class="field"><label>Full legal name</label><input data-name="full_name" autocomplete="name" value="${esc(p.full_name || '')}" /></div>
          <div class="field"><label>Personal email</label><input type="email" data-name="email" autocomplete="email" value="${esc(p.email || '')}" /></div>
          <div class="field"><label>Mobile number</label><input type="tel" data-name="phone" autocomplete="tel" value="${esc(p.phone || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Date of birth (optional)</label><input type="date" data-name="birth_date" value="${esc(p.birth_date || '')}" /></div>
          <div class="field"><label>Gender (optional)</label><input data-name="gender" value="${esc(p.gender || '')}" /></div>
          <div class="field"><label>Nationality</label><input data-name="nationality" value="${esc(p.nationality || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>College email</label><input type="email" data-name="college_email" value="${esc(p.college_email || '')}" /></div>
          <div class="field"><label>District</label><input data-name="district" value="${esc(p.district || '')}" /></div>
          <div class="field"><label>PIN / postal code</label><input data-name="postal_code" autocomplete="postal-code" value="${esc(p.postal_code || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>City</label><input data-name="city" value="${esc(p.city || '')}" /></div>
          <div class="field"><label>State</label><input data-name="state" value="${esc(p.state || '')}" /></div>
          <div class="field"><label>Country</label><input data-name="country" value="${esc(p.country || '')}" /></div>
        </div>
        <div class="field"><label>Current address (optional)</label><textarea data-name="current_address" autocomplete="street-address">${esc(p.current_address || '')}</textarea></div>
        <div class="field"><label>Permanent address (optional)</label><textarea data-name="permanent_address">${esc(p.permanent_address || '')}</textarea></div>
        <div class="row">
          <div class="field"><label>LinkedIn</label><input data-name="linkedin_url" value="${esc(p.linkedin_url || '')}" /></div>
          <div class="field"><label>GitHub</label><input data-name="github_url" value="${esc(p.github_url || '')}" /></div>
          <div class="field"><label>Portfolio</label><input data-name="portfolio_url" value="${esc(p.portfolio_url || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Personal website</label><input type="url" data-name="personal_website" value="${esc(p.personal_website || '')}" /></div>
          <div class="field"><label>LeetCode</label><input type="url" data-name="leetcode_profile" value="${esc(coding.leetcode || '')}" /></div>
          <div class="field"><label>HackerRank</label><input type="url" data-name="hackerrank_profile" value="${esc(coding.hackerrank || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>CodeChef</label><input type="url" data-name="codechef_profile" value="${esc(coding.codechef || '')}" /></div>
          <div class="field"><label>Codeforces</label><input type="url" data-name="codeforces_profile" value="${esc(coding.codeforces || '')}" /></div>
          <div class="field"><label>Kaggle</label><input type="url" data-name="kaggle_profile" value="${esc(coding.kaggle || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Devfolio</label><input type="url" data-name="devfolio_profile" value="${esc(coding.devfolio || '')}" /></div>
          <div class="field"><label>Unstop</label><input type="url" data-name="unstop_profile" value="${esc(coding.unstop || '')}" /></div>
          <div class="field"><label>Other coding profile URLs (one URL per line)</label><textarea data-name="other_coding_profiles">${esc((coding.other || []).join('\n'))}</textarea></div>
        </div>
        <div class="row">
          <div class="field"><label>Social profile links (comma separated)</label><input data-name="social_links" value="${esc(Object.values(socials).join(', '))}" /></div>
          <div class="field"><label>Research interests</label><textarea data-name="research_interests">${esc(p.research_interests || '')}</textarea></div>
        </div>
        <div class="row">
          <div class="field"><label>Research experience</label><textarea data-name="research_experience">${esc(p.research_experience || '')}</textarea></div>
          <div class="field"><label>Leadership experience</label><textarea data-name="leadership_experience">${esc(p.leadership_experience || '')}</textarea></div>
        </div>
        <div class="row">
          <div class="field"><label>Event organisation experience</label><textarea data-name="event_organisation_experience">${esc(p.event_organisation_experience || '')}</textarea></div>
          <div class="field"><label>Public speaking experience</label><textarea data-name="public_speaking_experience">${esc(p.public_speaking_experience || '')}</textarea></div>
          <div class="field"><label>Community experience</label><textarea data-name="community_experience">${esc(p.community_experience || '')}</textarea></div>
        </div>
        <div class="field"><label>Professional summary</label><textarea data-name="summary">${esc(p.summary || '')}</textarea></div>
        <p class="muted">Do not store passport, bank, caste/disability or family-income details here. Upload sensitive records only when a specific official application requires them; use the private Documents area and delete them when no longer needed.</p>
        <div class="form-actions"><button class="btn btn-primary" id="save-personal">Save profile</button></div>
      </div>
    </div>`;
}

function bindListTab(name) {
  if (name === 'personal') {
    $('#save-personal')?.addEventListener('click', async () => {
      if (!state.user) return toast('Session expired. Please sign in again.', 'err');
      const raw = readForm($('#profile-tab-body'));
      const otherCodingProfiles = (raw.other_coding_profiles || '').split(/\r?\n/).map((url) => url.trim()).filter(Boolean);
      const codingProfiles = {
        leetcode: raw.leetcode_profile || null,
        hackerrank: raw.hackerrank_profile || null,
        codechef: raw.codechef_profile || null,
        codeforces: raw.codeforces_profile || null,
        kaggle: raw.kaggle_profile || null,
        devfolio: raw.devfolio_profile || null,
        unstop: raw.unstop_profile || null,
        other: otherCodingProfiles,
      };
      const socialLinks = arrayFromComma(raw.social_links).reduce((links, url, index) => {
        links[`link_${index + 1}`] = url;
        return links;
      }, {});
      const payload = {
        ...raw,
        coding_profiles: codingProfiles,
        social_links: socialLinks,
        user_id: state.user.id,
        updated_at: new Date().toISOString(),
      };
      [
        'leetcode_profile', 'hackerrank_profile', 'codechef_profile',
        'codeforces_profile', 'kaggle_profile', 'devfolio_profile',
        'unstop_profile', 'other_coding_profiles',
      ].forEach((key) => delete payload[key]);
      delete payload.social_links_input;
      payload.birth_date = payload.birth_date || null;
      const { error } = await sb.from('profiles').upsert(payload, { onConflict: 'user_id' });
      if (error) return toast(error.message, 'err');
      try {
        await loadProfile();
        await invalidateMatches();
      } catch (err) {
        return toast(err.message || 'Profile saved, but refreshing your profile failed', 'err');
      }
      toast('Profile saved. Reanalyse opportunities from Discover when ready.', 'ok');
      $('#user-name').textContent = state.profile?.full_name || state.user.email;
    });
    return;
  }
  if (name === 'preferences') {
    $('#save-preferences')?.addEventListener('click', async () => {
      if (!state.user) return toast('Session expired. Please sign in again.', 'err');
      const raw = readForm($('#profile-tab-body'));
      const payload = {
        user_id: state.user.id,
        categories: arrayFromComma(raw.categories),
        countries: arrayFromComma(raw.countries),
        preferred_roles: arrayFromComma(raw.preferred_roles),
        preferred_locations: arrayFromComma(raw.preferred_locations),
        preferred_institutions: arrayFromComma(raw.preferred_institutions),
        remote_preference: raw.remote_preference,
        willing_to_relocate: raw.willing_to_relocate === 'true',
        min_stipend: raw.min_stipend ? Number(raw.min_stipend) : null,
        weekly_hours: raw.weekly_hours,
        internship_duration: raw.internship_duration,
        joining_availability: raw.joining_availability || null,
        work_authorisation: raw.work_authorisation || null,
        faculty_preferences: raw.faculty_preferences || null,
        academic_calendar: raw.academic_calendar || null,
        research_interests: raw.research_interests || null,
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
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    if (!confirm('Delete this item?')) return;
    const { error } = await sb.from(name).delete().eq('id', b.dataset.del).eq('user_id', state.user.id);
    if (error) return toast(error.message, 'err');
    await invalidateMatches();
    toast('Deleted', 'ok');
    loadProfileTab(name);
  }));
}

async function renderListTab(table, columns, fieldsDef) {
  const { data, error } = await sb.from(table).select('*').eq('user_id', state.user.id).order('created_at', { ascending: false });
  if (error) throw error;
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
  ['graduation_date', 'date'], ['current_semester', 'number'],
  ['class_rank', 'text'], ['attendance_percentage', 'number'],
  ['college_aicte_id', 'text'], ['backlog_details', 'textarea'], ['achievements', 'textarea'],
];
const skillFields = [
  ['category', 'select', ['Programming Language', 'Framework', 'Library', 'Database', 'Tool', 'AI/ML', 'Cloud', 'Other']],
  ['name', 'text'], ['proficiency', 'select', ['Beginner', 'Intermediate', 'Advanced', 'Expert']], ['evidence', 'textarea'],
];
const experienceFields = [
  ['company', 'text'], ['position', 'text'], ['type', 'select', ['Internship', 'Full-time', 'Part-time', 'Freelance', 'Volunteer']],
  ['start_date', 'date'], ['end_date', 'date'], ['responsibilities', 'textarea'], ['achievements', 'textarea'],
];
const achievementFields = [
  ['title', 'text'], ['type', 'select', ['Award', 'Hackathon', 'Publication', 'Competition', 'Scholarship', 'Research', 'Open Source', 'Leadership', 'Ambassador']],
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
        if (!state.user) return toast('Session expired. Please sign in again.', 'err');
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
  const { data, error } = await sb.from('preferences').select('*').eq('user_id', state.user.id).maybeSingle();
  if (error) throw error;
  const p = data || {};
  return `
    <div class="card">
      <div class="stack">
        <div class="field"><label>Preferred categories (comma separated)</label><input data-name="categories" value="${esc(Array.isArray(p.categories) ? p.categories.join(', ') : (p.categories || ''))}" /></div>
        <div class="field"><label>Preferred countries (comma separated)</label><input data-name="countries" value="${esc(Array.isArray(p.countries) ? p.countries.join(', ') : (p.countries || ''))}" /></div>
        <div class="row">
          <div class="field"><label>Preferred job roles (comma separated)</label><input data-name="preferred_roles" value="${esc(Array.isArray(p.preferred_roles) ? p.preferred_roles.join(', ') : (p.preferred_roles || ''))}" /></div>
          <div class="field"><label>Preferred locations (comma separated)</label><input data-name="preferred_locations" value="${esc(Array.isArray(p.preferred_locations) ? p.preferred_locations.join(', ') : (p.preferred_locations || ''))}" /></div>
          <div class="field"><label>Preferred IITs / NITs / institutions</label><input data-name="preferred_institutions" value="${esc(Array.isArray(p.preferred_institutions) ? p.preferred_institutions.join(', ') : (p.preferred_institutions || ''))}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Remote preference</label><select data-name="remote_preference"><option ${p.remote_preference === 'any' ? 'selected' : ''}>any</option><option ${p.remote_preference === 'remote' ? 'selected' : ''}>remote</option><option ${p.remote_preference === 'onsite' ? 'selected' : ''}>onsite</option></select></div>
          <div class="field"><label>Willing to relocate</label><select data-name="willing_to_relocate"><option value="true" ${p.willing_to_relocate === true ? 'selected' : ''}>Yes</option><option value="false" ${p.willing_to_relocate !== true ? 'selected' : ''}>No</option></select></div>
          <div class="field"><label>Minimum stipend</label><input type="number" data-name="min_stipend" value="${esc(p.min_stipend ?? '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Weekly hours available</label><input data-name="weekly_hours" value="${esc(p.weekly_hours || '')}" /></div>
          <div class="field"><label>Internship duration</label><input data-name="internship_duration" value="${esc(p.internship_duration || '')}" /></div>
          <div class="field"><label>Joining availability</label><input data-name="joining_availability" value="${esc(p.joining_availability || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Work authorisation (optional)</label><input data-name="work_authorisation" value="${esc(p.work_authorisation || '')}" /></div>
          <div class="field"><label>Faculty preferences</label><textarea data-name="faculty_preferences">${esc(p.faculty_preferences || '')}</textarea></div>
          <div class="field"><label>Academic calendar / availability constraints</label><textarea data-name="academic_calendar">${esc(p.academic_calendar || '')}</textarea></div>
        </div>
        <div class="field"><label>Research interests</label><textarea data-name="research_interests">${esc(p.research_interests || '')}</textarea></div>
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
      <div class="section-title export-section-title">
        <h2>My Projects (${projects.length})</h2>
        <div class="export-actions">
          ${exportFormatSelect('projects-export-format', 'Project export format')}
          <button class="btn btn-secondary" id="export-projects" ${projects.length ? '' : 'disabled'}>Export all</button>
          <button class="btn btn-primary" id="add-project-btn">Add project</button>
        </div>
      </div>
      ${projects.length ? `<div class="list">${projects.map((p) => `
        <div class="card">
          <div class="list-item-header">
            <div>
              <div class="list-item-title">${esc(p.name)}</div>
              <div class="list-item-sub">${esc(p.category || '')} ${p.start_date ? '· ' + fmtDate(p.start_date) : ''}</div>
            </div>
            <div class="list-item-actions">
              <button class="btn btn-secondary btn-sm" data-export-project="${p.id}">Export</button>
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
  if (!state.user) return;
  $('#add-project-btn')?.addEventListener('click', () => openProjectModal());
  $('#empty-add-project')?.addEventListener('click', () => openProjectModal());
  $('#export-projects')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const { data, error } = await sb.from('projects').select('*').eq('user_id', state.user.id)
        .eq('archived', false).order('created_at', { ascending: true });
      if (error) throw error;
      if (!data?.length) throw new Error('There are no projects to export.');
      await downloadExport('My Projects', projectExportText(data), $('#projects-export-format').value);
      toast('Projects export downloaded', 'ok');
    } catch (error) {
      toast(error.message || 'Project export failed', 'err');
    } finally {
      button.disabled = false;
    }
  });
  $$('[data-export-project]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const { data, error } = await sb.from('projects').select('*').eq('id', button.dataset.exportProject)
        .eq('user_id', state.user.id).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Project not found or not accessible.');
      await downloadExport(data.name || 'Project', projectExportText([data]), $('#projects-export-format').value);
      toast('Project export downloaded', 'ok');
    } catch (error) {
      toast(error.message || 'Project export failed', 'err');
    } finally {
      button.disabled = false;
    }
  }));
  $$('[data-edit-project]').forEach((b) => b.addEventListener('click', () => openProjectModal(b.dataset.editProject)));
  $$('[data-del-project]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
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
  if (id) {
    const { data, error } = await sb.from('projects').select('*').eq('id', id).eq('user_id', state.user.id).maybeSingle();
    if (error) return toast(error.message, 'err');
    if (!data) return toast('Project not found or not accessible', 'err');
    p = data;
  }
  openModal({
    title: id ? 'Edit project' : 'Add project',
    body: `
      <div class="stack">
        <div class="pdf-import-panel">
          <h3>Fill project from PDF</h3>
          <p class="muted">Text is extracted in this browser only. Existing fields are not overwritten; review the imported details before saving.</p>
          <div class="pdf-import-actions">
            <label class="btn btn-secondary btn-sm" for="project-pdf-input">Choose project PDF</label>
            <input id="project-pdf-input" class="hidden" type="file" accept="application/pdf,.pdf" />
            <span id="project-pdf-status" class="pdf-import-status muted" role="status" aria-live="polite">No PDF selected.</span>
          </div>
        </div>
        <div class="field"><label>Project name *</label><input data-name="name" value="${esc(p.name || '')}" /></div>
        <div class="row">
          <div class="field"><label>Category</label><input data-name="category" value="${esc(p.category || '')}" /></div>
          <div class="field"><label>Start date</label><input type="date" data-name="start_date" value="${esc(p.start_date || '')}" /></div>
          <div class="field"><label>End date</label><input type="date" data-name="end_date" value="${esc(p.end_date || '')}" /></div>
        </div>
        <div class="field"><label>Description</label><textarea data-name="description">${esc(p.description || '')}</textarea></div>
        <div class="field"><label>Problem solved</label><textarea data-name="problem">${esc(p.problem || '')}</textarea></div>
        <div class="field"><label>Solution</label><textarea data-name="solution">${esc(p.solution || '')}</textarea></div>
        <div class="field"><label>Architecture / design</label><textarea data-name="architecture">${esc(p.architecture || '')}</textarea></div>
        <div class="field"><label>Technologies (comma separated)</label><input data-name="technologies" value="${esc((p.technologies || []).join(', '))}" /></div>
        <div class="field"><label>Your contribution</label><textarea data-name="contribution">${esc(p.contribution || '')}</textarea></div>
        <div class="field"><label>Team details</label><textarea data-name="team_details">${esc(p.team_details || '')}</textarea></div>
        <div class="field"><label>Measurable results</label><textarea data-name="results">${esc(p.results || '')}</textarea></div>
        <div class="row">
          <div class="field"><label>GitHub URL</label><input type="url" data-name="github_url" value="${esc(p.github_url || '')}" /></div>
          <div class="field"><label>Live URL</label><input type="url" data-name="live_url" value="${esc(p.live_url || '')}" /></div>
          <div class="field"><label>Demo video URL</label><input type="url" data-name="demo_url" value="${esc(p.demo_url || '')}" /></div>
        </div>
        <div class="row">
          <div class="field"><label>Documentation / architecture diagram URL</label><input type="url" data-name="documentation_url" value="${esc(p.documentation_url || '')}" /></div>
          <div class="field"><label>Testing report URL</label><input type="url" data-name="testing_report_url" value="${esc(p.testing_report_url || '')}" /></div>
        </div>
        <div class="field"><label>Project metrics</label><textarea data-name="project_metrics">${esc(p.project_metrics || '')}</textarea></div>
        <div class="field"><label>Skills demonstrated (comma separated)</label><input data-name="skills_demonstrated" value="${esc((p.skills_demonstrated || []).join(', '))}" /></div>
      </div>`,
    footer: `<button class="btn btn-secondary" id="modal-cancel">Cancel</button>
             <button class="btn btn-primary" id="save-project">Save</button>`,
    onMount: ({ close }) => {
      $('#modal-cancel').onclick = close;
      $('#project-pdf-input')?.addEventListener('change', async (event) => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        const status = $('#project-pdf-status');
        const modalBody = $('#modal-root .modal-body');
        input.disabled = true;
        status.textContent = 'Extracting PDF locally…';
        try {
          if (!window.OpportunityPdfImport) throw new Error('PDF import is unavailable. Reload the page and try again.');
          const text = await window.OpportunityPdfImport.extractPdfText(file);
          const suggestions = window.OpportunityPdfImport.extractProject(text, file.name);
          if (!modalBody?.isConnected) return;
          const applied = applyPdfFields(modalBody, suggestions);
          status.textContent = applied
            ? `Filled ${applied} empty field${applied === 1 ? '' : 's'}. Review and save the project.`
            : 'No empty fields were filled. Existing values were preserved.';
          toast(applied ? 'Project details extracted for review.' : 'Existing project values were preserved.', applied ? 'ok' : '');
        } catch (error) {
          status.textContent = error.message || 'PDF extraction failed.';
          toast(status.textContent, 'err');
        } finally {
          input.disabled = false;
        }
      });
      $('#save-project').onclick = async () => {
        if (!state.user) return toast('Session expired. Please sign in again.', 'err');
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
          architecture: raw.architecture || null,
          technologies: arrayFromComma(raw.technologies),
          contribution: raw.contribution || null,
          team_details: raw.team_details || null,
          results: raw.results || null,
          github_url: raw.github_url || null,
          live_url: raw.live_url || null,
          demo_url: raw.demo_url || null,
          documentation_url: raw.documentation_url || null,
          testing_report_url: raw.testing_report_url || null,
          project_metrics: raw.project_metrics || null,
          skills_demonstrated: arrayFromComma(raw.skills_demonstrated),
        };
        const op = id
          ? sb.from('projects').update(payload).eq('id', id).eq('user_id', state.user.id)
          : sb.from('projects').insert(payload);
        const { error } = await op;
        if (error) return toast(error.message, 'err');
        await invalidateMatches();
        toast('Project saved. Reanalyse opportunities from Discover when ready.', 'ok');
        close();
        navigate('projects');
      };
    },
  });
}

// ---------- Documents ----------
async function renderDocuments() {
  const { data, error } = await sb.from('documents').select('*').eq('user_id', state.user.id).order('created_at', { ascending: false });
  if (error) throw error;
  const docs = data || [];
  return `
    <div class="stack">
      <div class="section-title"><h2>Documents (${docs.length})</h2>
        <div style="display:flex;gap:8px;align-items:center">
          <select id="document-category" aria-label="Document category">
            <option value="resume">Resume / CV</option>
            <option value="portfolio">Portfolio / project evidence</option>
            <option value="academic_record">Academic record / certificate</option>
            <option value="recommendation">Recommendation letter</option>
            <option value="photograph">Photograph</option>
            <option value="identity_document">Identity document (only when required)</option>
            <option value="financial_document">Financial / scholarship document (only when required)</option>
            <option value="other">Other</option>
          </select>
          <label class="btn btn-primary" style="cursor:pointer">Upload<input type="file" id="upload-input" class="hidden" /></label>
        </div>
      </div>
      <p class="muted">Files are stored in your private account bucket until you delete them. Do not upload passport, bank, caste/disability or family-income records unless a specific official application requires them. Maximum file size: 10 MB.</p>
      ${docs.length ? `<div class="card"><div class="list">${docs.map((d) => `
        <div class="list-item">
          <div class="list-item-header">
            <div>
              <div class="list-item-title">${esc(d.name)}</div>
              <div class="list-item-sub">${esc(d.document_category || d.type || '')} · ${Number.isFinite(Number(d.size)) ? (Number(d.size) / 1024).toFixed(1) : '—'} KB · ${fmtDate(d.created_at)}</div>
            </div>
            <div class="list-item-actions">
              <button class="btn btn-secondary btn-sm" data-download="${d.id}">Download</button>
              <button class="btn btn-danger btn-sm" data-del-doc="${d.id}">Delete</button>
            </div>
          </div>
        </div>`).join('')}</div></div>` : `<div class="empty"><h3>No documents</h3><p>Upload documents only when you need them for an application.</p></div>`}
    </div>`;
}

function bindDocuments() {
  if (!state.user) return;
  $('#upload-input')?.addEventListener('change', async (e) => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return toast('Max 10 MB', 'err');
    const path = `${state.user.id}/${uid()}-${file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_')}`;
    const { error: upErr } = await sb.storage.from('documents').upload(path, file);
    if (upErr) return toast(upErr.message, 'err');
    const { error } = await sb.from('documents').insert({
      user_id: state.user.id, name: file.name, type: file.type,
      document_category: $('#document-category')?.value || 'other',
      size: file.size, storage_path: path,
    });
    if (error) {
      const { error: cleanupError } = await sb.storage.from('documents').remove([path]);
      if (cleanupError) console.error('Failed to clean up uploaded file after metadata insert failed:', cleanupError);
      return toast(cleanupError ? `${error.message}; uploaded file cleanup failed` : error.message, 'err');
    }
    toast('Uploaded', 'ok');
    navigate('documents');
  });
  $$('[data-download]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const { data: doc, error: docError } = await sb.from('documents')
      .select('storage_path')
      .eq('id', b.dataset.download)
      .eq('user_id', state.user.id)
      .maybeSingle();
    if (docError) return toast(docError.message, 'err');
    if (!doc) return;
    const { data, error } = await sb.storage.from('documents').createSignedUrl(doc.storage_path, 60);
    if (error) return toast(error.message, 'err');
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
  }));
  $$('[data-del-doc]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    if (!confirm('Delete document?')) return;
    const { data: doc, error: docError } = await sb.from('documents')
      .select('storage_path')
      .eq('id', b.dataset.delDoc)
      .eq('user_id', state.user.id)
      .maybeSingle();
    if (docError) return toast(docError.message, 'err');
    if (!doc) return toast('Document not found', 'err');
    const { error: storageError } = await sb.storage.from('documents').remove([doc.storage_path]);
    if (storageError) return toast(`Could not delete the stored file: ${storageError.message}`, 'err');
    const { error } = await sb.from('documents').delete().eq('id', b.dataset.delDoc).eq('user_id', state.user.id);
    if (error) return toast(`File deleted, but its document record could not be removed: ${error.message}`, 'err');
    toast('Deleted', 'ok');
    navigate('documents');
  }));
}

// ---------- Calendar ----------
async function renderCalendar() {
  const { data, error } = await sb.from('opportunities')
    .select('id,title,deadline')
    .eq('submitted_by', state.user.id)
    .not('deadline', 'is', null)
    .gte('deadline', todayISO())
    .order('deadline', { ascending: true })
    .limit(50);
  if (error) throw error;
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
  const { data, error } = await sb.from('opportunity_sources').select('*').eq('user_id', state.user.id);
  if (error) throw error;
  const sources = data || [];
  return `
    <div class="stack">
        <div class="section-title"><h2>Opportunity sources</h2>
        <div style="display:flex; gap:8px;">
          <button class="btn btn-secondary" id="seed-sources-btn">Load Standard Sources</button>
          <button class="btn btn-primary" id="add-source-btn">Add custom source</button>
        </div>
      </div>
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
  if (!state.user) return;
  $('#seed-sources-btn')?.addEventListener('click', async (e) => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    const btn = e.currentTarget;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Loading...';

    const seedOpps = [
      { title: 'HDFC Parivartan ECSS', org: 'HDFC Bank', url: 'https://www.parivartanecss.com/', cat: 'Scholarship' },
      { title: 'Buddy4Study India Foundation Engineering Scholarship', org: 'Buddy4Study', url: 'https://www.buddy4study.com/page/buddy4study-india-foundation-scholarship', cat: 'Scholarship' },
      { title: 'Social Winter of Code', org: 'SWoC', url: 'https://www.swoc.in/', cat: 'Open Source' },
      { title: 'Telangana ePASS', org: 'Telangana Govt', url: 'https://telanganaepass.cgg.gov.in/', cat: 'Scholarship' },
      { title: 'AICTE Internship Portal', org: 'AICTE', url: 'https://internship.aicte-india.org/', cat: 'Internship' },
      { title: 'Internshala Internships', org: 'Internshala', url: 'https://internshala.com/internships/', cat: 'Internship' },
      { title: 'LinkedIn Jobs', org: 'LinkedIn', url: 'https://www.linkedin.com/jobs/', cat: 'Job' },
      { title: 'Unstop Competitions', org: 'Unstop', url: 'https://unstop.com/', cat: 'Competition' },
      { title: 'Wellfound Startup Jobs', org: 'Wellfound', url: 'https://wellfound.com/jobs', cat: 'Job' },
      { title: 'Y Combinator Jobs', org: 'YC', url: 'https://www.ycombinator.com/jobs', cat: 'Job' },
      { title: 'IIT Hyderabad SURE', org: 'IIT Hyderabad', url: 'https://ee.iith.ac.in/Admissions/Research_Positions_Internships/Research-Positions-Internships.html', cat: 'Research' },
      { title: 'IIT Kanpur SURGE', org: 'IIT Kanpur', url: 'https://surge.iitk.ac.in/', cat: 'Research' },
      { title: 'Google Summer of Code', org: 'Google', url: 'https://summerofcode.withgoogle.com/', cat: 'Open Source' },
      { title: 'LFX Mentorship', org: 'Linux Foundation', url: 'https://mentorship.lfx.linuxfoundation.org/', cat: 'Open Source' },
      { title: 'Kaggle Competitions', org: 'Kaggle', url: 'https://www.kaggle.com/competitions', cat: 'Competition' },
      { title: 'Devfolio Hackathons', org: 'Devfolio', url: 'https://devfolio.co/hackathons', cat: 'Competition' },
      { title: 'Microsoft Learn Student Ambassadors', org: 'Microsoft', url: 'https://studentambassadors.microsoft.com/', cat: 'Student Programme' },
      { title: 'GitHub Student Developer Pack', org: 'GitHub', url: 'https://education.github.com/pack', cat: 'Student Programme' },
    ];

    const titles = seedOpps.map((o) => o.title);
    const { data: existingRows, error: existingError } = await sb.from('opportunities')
      .select('title')
      .eq('submitted_by', state.user.id)
      .in('title', titles);
    if (existingError) {
      toast(existingError.message, 'err');
      btn.disabled = false;
      btn.textContent = 'Load Standard Sources';
      return;
    }
    const existingTitles = new Set((existingRows || []).map((row) => row.title));
    const toInsert = seedOpps.filter((o) => !existingTitles.has(o.title)).map((o) => ({
      submitted_by: state.user.id,
      title: o.title,
      organization: o.org,
      category: o.cat,
      deadline: null,
      description: 'Check the official programme page for current openings, eligibility, and deadlines.',
      application_url: o.url,
      source_url: o.url,
      availability_status: 'needs_review',
      discovered_at: new Date().toISOString(),
      last_verified_at: null,
    }));
    let inserted = 0;
    if (toInsert.length) {
      const { data: insertedRows, error: insertError } = await sb.from('opportunities').insert(toInsert).select('id');
      if (insertError) {
        toast(insertError.message, 'err');
        btn.disabled = false;
        btn.textContent = 'Load Standard Sources';
        return;
      }
      inserted = (insertedRows || []).length;
    }

    toast(`Loaded ${inserted} new opportunities into your database!`, 'ok');
    navigate('discover');
  });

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
          if (!state.user) return toast('Session expired. Please sign in again.', 'err');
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
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    b.disabled = true;
    const { data, error } = await sb.functions.invoke('main-api/opportunity-sync', { body: { source_id: b.dataset.testSource, test_only: true } });
    b.disabled = false;
    if (error) return toast(error.message, 'err');
    toast(data?.message || 'Source test complete', data?.ok ? 'ok' : 'err');
  }));
  $$('[data-del-source]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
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
  const [appsResult, matchesResult] = await Promise.all([
    sb.from('applications').select('status,created_at').eq('user_id', state.user.id),
    sb.from('opportunity_matches').select('score').eq('user_id', state.user.id),
  ]);
  if (appsResult.error) throw appsResult.error;
  if (matchesResult.error) throw matchesResult.error;
  const apps = appsResult.data || [];
  const matches = matchesResult.data || [];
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
  if (!state.user) return;
  $('#test-ai')?.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    try {
      const { data, error } = await sb.functions.invoke('main-api/health-check', { body: {} });
      if (error) throw error;
      if (!data?.ok) return toast('Backend error', 'err');
      if (!data.ai_configured) return toast('AI provider not configured — set AI_API_KEY in Supabase Edge Function secrets', 'err');
      toast(`AI ready (model: ${data.ai_model || 'unknown'})`, 'ok');
    } catch (e) {
      toast(e.message || 'Health check failed', 'err');
    }
  });
  $('#test-edge')?.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    try {
      const { data, error } = await sb.functions.invoke('main-api/health-check', { body: {} });
      if (error) throw error;
      toast(data?.ok ? 'Edge Functions reachable' : 'Backend unhealthy', data?.ok ? 'ok' : 'err');
    } catch (e) {
      toast(e.message || 'Edge Functions unreachable', 'err');
    }
  });
  $('#delete-account')?.addEventListener('click', async () => {
    if (!state.user) return toast('Session expired. Please sign in again.', 'err');
    if (!confirm('Delete your account and all data? This cannot be undone.')) return;
    const typed = prompt('Type DELETE to confirm:');
    if (typed !== 'DELETE') return toast('Cancelled', 'err');
    try {
      const { error } = await sb.functions.invoke('main-api/delete-account', { body: {} });
      if (error) throw error;
      await sb.auth.signOut();
      location.reload();
    } catch (e) {
      toast(e.message || 'Delete failed', 'err');
    }
  });
}

// ---------- Bootstrap ----------
// Clear fatal banner (in case a harmless earlier error triggered it)
document.getElementById('fatal-banner')?.setAttribute('hidden', '');
initAuth();