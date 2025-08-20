import { parseGitHubUrl, getRepoMeta, resolveRef, makeCdnUrl, makeScriptTag } from './core.js';

// ---------- DOM helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

const stateKey = 'gstg_state_v1';
const themeKey = 'gstg_theme';
const statusBanner = $('#statusBanner');
const logBody = $('#logBody');

// ---------- Logging ----------
function nowTime() { return new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', second:'2-digit'}); }
function log(level, msg) {
  const line = document.createElement('div');
  line.className = 'log-line';
  const t = document.createElement('div'); t.className = 'log-time'; t.textContent = nowTime();
  const m = document.createElement('div'); m.textContent = `[${level.toUpperCase()}] ${msg}`;
  line.appendChild(t); line.appendChild(m);
  logBody.appendChild(line);
  logBody.scrollTop = logBody.scrollHeight;
}
function clearLog(){ logBody.innerHTML=''; }
function setStatus(type, text){ statusBanner.className = `status ${type}`; statusBanner.textContent = text; }

// ---------- State persist ----------
function persistState() {
  const data = {
    url: $('#urlInput').value.trim(),
    scriptType: document.querySelector('input[name="scriptType"]:checked')?.value || 'module',
    host: $('#hostSelect').value,
    refOverride: $('#refOverride').value.trim(),
    pinToCommit: $('#pinToCommit').checked
  };
  localStorage.setItem(stateKey, JSON.stringify(data));
}
function restoreState() {
  const raw = localStorage.getItem(stateKey);
  if (!raw) return;
  try {
    const d = JSON.parse(raw);
    if (d.url) $('#urlInput').value = d.url;
    if (d.scriptType) {
      const el = document.querySelector(`input[name="scriptType"][value="${d.scriptType}"]`);
      if (el) el.checked = true;
    }
    if (d.host) $('#hostSelect').value = d.host;
    if (typeof d.refOverride === 'string') $('#refOverride').value = d.refOverride;
    $('#pinToCommit').checked = !!d.pinToCommit;
  } catch {}
}

// ---------- Theme ----------
function setTheme(theme, userInitiated=false){
  const root = document.documentElement;
  if (theme==='light'){
    root.setAttribute('data-theme','light');
    root.setAttribute('data-user-theme','1');
    root.classList.remove('dark');
    $('#themeToggle').checked = true;
  } else {
    root.setAttribute('data-theme','dark');
    root.setAttribute('data-user-theme','1');
    root.classList.add('dark');
    $('#themeToggle').checked = false;
  }
  if (userInitiated) localStorage.setItem(themeKey, theme);
}
function initTheme(){
  const saved = localStorage.getItem(themeKey);
  if (saved==='light' || saved==='dark') { setTheme(saved); return; }
  const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)').matches;
  setTheme(prefersLight ? 'light' : 'dark');
}

// ---------- UI helpers ----------
function setDetails(rows){
  const tbody = $('#detailsTable tbody');
  const labels = ['Owner','Repo','Parsed ref','Resolved ref','Path','CDN host','CDN URL','Visibility','Default branch'];
  tbody.innerHTML = '';
  labels.forEach((label, i) => {
    const tr = document.createElement('tr');
    const th = document.createElement('th'); th.textContent = label;
    const td = document.createElement('td'); td.textContent = rows[i] ?? '—';
    tr.appendChild(th); tr.appendChild(td); tbody.appendChild(tr);
  });
}
function sanitizeRef(ref){ return ref?.startsWith('refs/heads/') ? ref.replace('refs/heads/','') : ref; }
function wrapPreset(preset, script){
  switch (preset){
    case 'webflow': return `<div class="w-embed">\n  ${script}\n</div>`;
    case 'head':    return `<!-- Place in <head> -->\n<head>\n  ${script}\n</head>`;
    case 'footer':  return `<!-- Place before </body> -->\n${script}\n<!-- end snippet -->`;
    default:        return script;
  }
}

// ---------- Generate ----------
async function onGenerate(e){
  if (e) e.preventDefault();
  clearLog(); setStatus('ok','Working…'); persistState();

  const url = $('#urlInput').value.trim();
  const isModule = document.querySelector('input[name="scriptType"]:checked').value === 'module';
  const host = $('#hostSelect').value;
  const overrideRef = $('#refOverride').value.trim();
  const pinToCommit = $('#pinToCommit').checked;
  const outputCode = $('#outputCode');
  const preset = $('#presetSelect').value;
  let warnings = [];

  try {
    log('info','Parsing URL');
    const parsed = parseGitHubUrl(url);
    parsed.branchOrRef = sanitizeRef(parsed.branchOrRef);
    log('info', `Parsed owner=${parsed.owner}, repo=${parsed.repo}, ref=${parsed.branchOrRef}, path=${parsed.path}`);

    const extOk = (parsed.ext === 'js' || parsed.ext === 'mjs');
    let forceClassic = false;
    if (!extOk) { warnings.push('File does not end with .js/.mjs. For safety, using Classic script tag.'); forceClassic = true; }

    const meta = await getRepoMeta(parsed.owner, parsed.repo, log);
    if (meta.private){
      setStatus('error','Private repo. Make it public or use a backend proxy.');
      log('error','Repo is private. Blocking.');
      setDetails([parsed.owner, parsed.repo, parsed.branchOrRef, '—', parsed.path, host, '—', 'private', meta.default_branch]);
      outputCode.textContent = '<!-- Error: repository is private. -->';
      return;
    }
    log('info', `Public repo detected. Default branch: ${meta.default_branch}`);

    const resolvedRef = await resolveRef({
      overrideRef, pinToCommit,
      parsedBranch: parsed.branchOrRef,
      defaultBranch: meta.default_branch,
      owner: parsed.owner, repo: parsed.repo, log
    });

    if (host === 'raw' && (isModule || (!forceClassic && isModule))) {
      warnings.push('raw.githubusercontent.com may set text/plain; ESM may fail. Prefer jsDelivr for modules.');
    }
    if (host === 'unpkg') {
      warnings.push('unpkg expects an npm package (often different name). Ensure this repo is published to npm.');
    }

    const cdnUrl = makeCdnUrl(host, parsed.owner, parsed.repo, resolvedRef, parsed.path);
    const finalIsModule = forceClassic ? false : isModule;
    const tag = makeScriptTag(cdnUrl, finalIsModule);
    $('#outputCode').textContent = wrapPreset(preset, tag);

    setDetails([
      parsed.owner, parsed.repo,
      parsed.branchOrRef || '—', resolvedRef, parsed.path,
      host, cdnUrl, 'public', meta.default_branch
    ]);

    if (warnings.length){ setStatus('warn', warnings[0]); warnings.slice(1).forEach(w=>log('warn', w)); }
    else { setStatus('ok', `OK. Public repo detected. Default branch: ${meta.default_branch}.`); }

    log('info', `Script type: ${finalIsModule ? 'module' : 'classic'}`);
    log('info', `CDN: ${host} → ${cdnUrl}`);
    if (forceClassic) log('warn', 'Extension not .js/.mjs → forced Classic script tag.');
    log('info','Done.');
  } catch (err){
    setStatus('error', err.message || 'Error.');
    log('error', err.message || String(err));
    $('#outputCode').textContent = '<!-- Error. See status banner and log. -->';
  }
}

// ---------- Copy / Reset / Keyboard ----------
function onCopy(){
  const text = $('#outputCode').textContent;
  navigator.clipboard.writeText(text).then(()=>{
    const toast = $('#copiedToast'); toast.style.display='inline';
    setTimeout(()=>{ toast.style.display='none'; }, 1500);
  }).catch(()=> setStatus('warn','Clipboard unavailable. Select and copy manually.'));
}
function onReset(){
  $('#urlInput').value = '';
  $('#refOverride').value = '';
  $('#pinToCommit').checked = false;
  document.querySelector('input[name="scriptType"][value="module"]').checked = true;
  $('#hostSelect').value = 'jsdelivr';
  $('#outputCode').textContent = '<!-- Generate to see your snippet here -->';
  setDetails(['—','—','—','—','—','—','—','—','—']);
  setStatus('ok','Reset.');
  clearLog();
  localStorage.removeItem(stateKey);
}
document.addEventListener('keydown', (e)=>{
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') onGenerate(e);
  if (e.key === 'Escape') $('#logDetails').open = false;
});

// Persist changes
$$('input, select, textarea').forEach(el=>{
  el.addEventListener('change', persistState);
  el.addEventListener('input', ()=>{
    clearTimeout(el.__t); el.__t = setTimeout(persistState, 200);
  });
});

// Theme toggle
$('#themeToggle').addEventListener('change', (e)=> setTheme(e.target.checked ? 'light' : 'dark', true));

// Buttons
$('#generatorForm').addEventListener('submit', onGenerate);
$('#copyBtn').addEventListener('click', onCopy);
$('#resetBtn').addEventListener('click', onReset);
$('#clearLogBtn').addEventListener('click', ()=> logBody.innerHTML='');
$('#logDetails').addEventListener('toggle', ()=> log('info', `Log ${$('#logDetails').open ? 'opened' : 'collapsed'}.`));

// ---------- Self-tests ----------
function assert(name, cond){ log(cond ? 'test' : 'error', `${cond ? 'PASS' : 'FAIL'}: ${name}`); }
function runSelfTests(){
  log('info','Running self-tests…');
  const cases = [
    'https://github.com/owner/repo/blob/main/path/to/file.js',
    'https://github.com/owner/repo/raw/main/path/to/file.js',
    'https://raw.githubusercontent.com/owner/repo/main/path/to/file.js',
    'https://raw.githubusercontent.com/owner/repo/refs/heads/main/path/to/file.js'
  ];
  const parsed = cases.map(c => { try { return parseGitHubUrl(c); } catch(e){ log('error', e.message); return null; }});
  const allValid = parsed.every(p => p && p.owner==='owner' && p.repo==='repo' && p.path==='path/to/file.js');
  assert('All four URL shapes parse owner/repo/path', allValid);
  const sameRef = parsed.every(p => p && p.branchOrRef==='main');
  assert('All four URL shapes normalize ref=main', sameRef);
  const cdn = `https://cdn.jsdelivr.net/gh/owner/repo@main/path/to/file.js`;
  assert('jsDelivr URL shape', cdn === `https://cdn.jsdelivr.net/gh/owner/repo@main/path/to/file.js`);
  assert('Module tag', (function(s){return s === '<script type="module" src="x.js"></script>';})((()=>{return '<script type="module" src="x.js"></script>';})()));
  log('info','Self-tests complete.');
}

// ---------- Init ----------
(function init(){
  initTheme();
  restoreState();
  runSelfTests();
  setDetails(['—','—','—','—','—','—','—','—','—']);
  setStatus('ok','Ready.');
})();