// app.js — Core logic for GitHub Script Tag Generator
// Organized as an IIFE to avoid globals. Exposes nothing.
(function () {
  'use strict';

  // ===== Utilities =====
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const logEl = $('#log');
  function log(msg) {
    const li = document.createElement('li');
    li.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    logEl.appendChild(li);
    logEl.scrollTop = logEl.scrollHeight;
  }
  function setStatus(kind, head, body) {
    const el = $('#status');
    el.className = `status ${kind}`;
    $('#status-head').textContent = head;
    $('#status-body').textContent = body || '';
  }
  function setDetails(rows) {
    const t = $('#details');
    t.innerHTML = '';
    for (const [k, v] of rows) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td style="padding:6px 8px; color: rgb(var(--c-muted)); width:160px">${k}</td>
                      <td style="padding:6px 8px;">${v}</td>`;
      t.appendChild(tr);
    }
  }
  function copyToClipboard(text) {
    return navigator.clipboard.writeText(text);
  }
  function saveForm() {
    const data = serializeForm();
    localStorage.setItem('gstg.inputs', JSON.stringify(data));
  }
  function restoreForm() {
    const raw = localStorage.getItem('gstg.inputs');
    if (!raw) return;
    try {
      const d = JSON.parse(raw);
      if (d.url) $('#url').value = d.url;
      if (d.stype) $$('input[name="stype"]').forEach(r => { r.checked = (r.value === d.stype); });
      if (d.host) $('#host').value = d.host;
      if (d.ref) $('#ref').value = d.ref;
      $('#pin').checked = !!d.pin;
    } catch {}
  }
  function serializeForm() {
    const stype = $$('input[name="stype"]').find(r => r.checked)?.value || 'module';
    return {
      url: $('#url').value.trim(),
      stype,
      host: $('#host').value,
      ref: $('#ref').value.trim(),
      pin: $('#pin').checked
    };
  }
  function looksLikeSha(s) { return /^[a-f0-9]{7,40}$/i.test(s || ''); }

  // ===== Parsing =====
  /**
   * parseGitHubUrl
   * @param {string} input
   * @returns {{owner:string, repo:string, branchOrRef:string, path:string}}
   * @throws Error with message
   */
  function parseGitHubUrl(input) {
    log('Parsing input URL');
    let url;
    try { url = new URL(input.trim()); }
    catch { throw new Error('Invalid URL'); }

    const host = url.hostname;
    const parts = url.pathname.split('/').filter(Boolean);

    let owner, repo, branchOrRef, pathParts = [];

    if (host === 'github.com') {
      // shapes: /owner/repo/blob/<branch>/path or /owner/repo/raw/<branch>/path
      if (parts.length < 5) throw new Error('URL missing path to a file. Include /blob/<branch>/path/file.js');
      [owner, repo] = parts;
      const kind = parts[2]; // blob or raw
      if (!['blob', 'raw'].includes(kind)) throw new Error('Unsupported GitHub URL shape. Use /blob/ or /raw/.');
      branchOrRef = decodeURIComponent(parts[3]);
      pathParts = parts.slice(4);
    } else if (host === 'raw.githubusercontent.com') {
      // shapes: /owner/repo/<branch>/path or /owner/repo/refs/heads/<branch>/path
      if (parts.length < 4) throw new Error('Raw URL missing parts. Expected /owner/repo/<branch>/path/file.js');
      [owner, repo] = parts;
      if (parts[2] === 'refs' && parts[3] === 'heads') {
        if (parts.length < 6) throw new Error('refs/heads shape requires branch then path.');
        branchOrRef = decodeURIComponent(parts[4]);
        pathParts = parts.slice(5);
      } else {
        branchOrRef = decodeURIComponent(parts[2]);
        pathParts = parts.slice(3);
      }
    } else {
      throw new Error('Host not supported. Use github.com or raw.githubusercontent.com');
    }

    const path = pathParts.join('/');
    if (!path) throw new Error('Add a path to a .js file.');

    const ext = path.split('.').pop().toLowerCase();
    if (!['js', 'mjs'].includes(ext)) {
      // We allow, but mark as non-module safe
      log('Extension is not .js/.mjs; proceeding with caution.');
    }

    return { owner, repo, branchOrRef, path };
  }

  // ===== GitHub API =====
  async function getRepoMeta(owner, repo) {
    log(`Fetching repo meta for ${owner}/${repo}`);
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: { 'Accept': 'application/vnd.github+json' }
    });
    if (res.status === 404) throw new Error('Repo not found (404). Did it move or is the owner/repo wrong?');
    if (res.status === 403 || res.status === 429) throw new Error('GitHub rate limit hit. Wait a while or try again later.');
    if (!res.ok) throw new Error(`GitHub error: ${res.status}`);
    const j = await res.json();
    return { private: !!j.private, default_branch: j.default_branch || 'main' };
  }

  async function getCommitSha(owner, repo, ref) {
    // Resolve any ref (branch/tag/sha) to a commit sha.
    log(`Resolving ref "${ref}" to commit SHA`);
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`, {
      headers: { 'Accept': 'application/vnd.github+json' }
    });
    if (!res.ok) throw new Error(`Failed to resolve ref "${ref}" → ${res.status}`);
    const j = await res.json();
    return j.sha || ref;
  }

  // ===== Ref Resolution =====
  function resolveRef({ overrideRef, pinToCommit, parsedBranch, defaultBranch }) {
    // Precedence: commit SHA > override tag/branch > parsed branch > default branch
    if (looksLikeSha(overrideRef)) return overrideRef;
    if (overrideRef) return overrideRef;
    if (parsedBranch) return parsedBranch;
    return defaultBranch;
  }

  // ===== CDN URL Construction =====
  function makeCdnUrl(host, owner, repo, ref, path) {
    switch (host) {
      case 'jsdelivr':
        return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${path}`;
      case 'unpkg':
        // Unpkg is for npm packages. We approximate as owner-repo and warn separately.
        return `https://unpkg.com/${owner}-${repo}@${ref}/${path}`;
      case 'raw':
        return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${path}`;
      default:
        throw new Error('Unknown host');
    }
  }

  function makeScriptTag(src, isModule, allowModule) {
    if (isModule && !allowModule) {
      // Force classic if extension is not .js/.mjs or host problematic
      return `<script src="${src}"></script>`;
    }
    return isModule ? `<script type="module" src="${src}"></script>` : `<script src="${src}"></script>`;
  }

  function wrapPreset(snippet, preset) {
    switch (preset) {
      case 'webflow-embed':
        return `<div class="w-embed">\n  ${snippet}\n</div>`;
      case 'head':
        return `<!-- In <head> -->\n${snippet}`;
      case 'footer':
        return `<!-- Before </body> -->\n${snippet}`;
      default:
        return snippet;
    }
  }

  // ===== UI Wiring =====
  const modeBtn = $('#toggle-theme');
  modeBtn.addEventListener('click', () => {
    const root = document.documentElement;
    const nextIsDark = !root.classList.contains('dark');
    root.classList.toggle('dark', nextIsDark);
    localStorage.setItem('pref-theme', nextIsDark ? 'dark' : 'light');
    modeBtn.setAttribute('aria-pressed', String(nextIsDark));
  });

  $('#open-help').addEventListener('click', () => $('#help-modal').setAttribute('open', ''));
  $$('[data-close-modal]').forEach(b => b.addEventListener('click', () => $('#help-modal').removeAttribute('open')));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('#help-modal').removeAttribute('open');
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') $('#generate').click();
  });

  $('#clear-log').addEventListener('click', () => { logEl.innerHTML = ''; });

  // Persist & restore
  restoreForm();
  $('#form').addEventListener('input', saveForm);

  // Copy
  $('#copy').addEventListener('click', async () => {
    const text = $('#snippet').innerText.trim();
    try {
      await copyToClipboard(text);
      const m = $('#copy-msg');
      m.textContent = 'Copied.';
      setTimeout(() => m.textContent = '', 1500);
    } catch {
      $('#copy-msg').textContent = 'Copy failed.';
    }
  });

  // Form submit
  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#copy-msg').textContent = '';
    setStatus('info', 'Working…', 'Parsing URL and fetching repo info.');
    const { url, stype, host, ref, pin } = serializeForm();
    const isModule = (stype === 'module');
    let parsed;
    try {
      parsed = parseGitHubUrl(url);
      log(`Parsed → owner=${parsed.owner} repo=${parsed.repo} ref=${parsed.branchOrRef} path=${parsed.path}`);
    } catch (err) {
      setStatus('error', 'Invalid URL', err.message);
      log(`Error: ${err.message}`);
      setDetails([
        ['Owner', '—'], ['Repo', '—'], ['Ref', '—'], ['Path', '—'],
        ['Host', host], ['Script Type', isModule ? 'Module' : 'Classic']
      ]);
      $('#snippet').textContent = '';
      return;
    }

    // Extension check
    const ext = parsed.path.split('.').pop().toLowerCase();
    const extOk = ['js', 'mjs'].includes(ext);
    if (!extOk) {
      log('Warning: File extension is not .js/.mjs; forcing Classic if Module selected.');
    }

    // Repo meta
    let meta;
    try {
      meta = await getRepoMeta(parsed.owner, parsed.repo);
    } catch (err) {
      setStatus('error', 'GitHub error', err.message);
      log(`GitHub error: ${err.message}`);
      setDetails([
        ['Owner', parsed.owner], ['Repo', parsed.repo], ['Ref (parsed)', parsed.branchOrRef], ['Path', parsed.path],
        ['Host', host], ['Script Type', isModule ? 'Module' : 'Classic']
      ]);
      $('#snippet').textContent = '';
      return;
    }

    if (meta.private) {
      setStatus('error', 'Private repo', 'Make the repository public or use a backend proxy.');
      log('Blocked: private repo');
      setDetails([
        ['Owner', parsed.owner], ['Repo', `${parsed.repo} (private)`], ['Default Branch', meta.default_branch], ['Path', parsed.path]
      ]);
      $('#snippet').textContent = '';
      return;
    }

    // Resolve ref with precedence
    let refToUse = resolveRef({
      overrideRef: ref,
      pinToCommit: pin,
      parsedBranch: parsed.branchOrRef,
      defaultBranch: meta.default_branch
    });

    // Pin to commit if requested and not already a sha
    if (pin && !looksLikeSha(refToUse)) {
      try {
        const sha = await getCommitSha(parsed.owner, parsed.repo, refToUse);
        log(`Pinned ref "${refToUse}" → ${sha}`);
        refToUse = sha;
      } catch (err) {
        log(`Pinning failed: ${err.message}`);
        // Non-fatal
      }
    }

    // Construct CDN URL
    const cdnUrl = makeCdnUrl(host, parsed.owner, parsed.repo, refToUse, parsed.path);
    log(`CDN URL → ${cdnUrl}`);

    // Warnings
    let warnings = [];
    if (host === 'raw' && isModule) {
      warnings.push('raw.githubusercontent.com may set text/plain; ESM may fail.');
    }
    if (host === 'unpkg') {
      warnings.push('unpkg expects an npm package. Ensure package name matches owner-repo and is published.');
    }

    // Script snippet
    const allowModule = extOk && !(host === 'raw');
    const snippet = makeScriptTag(cdnUrl, isModule, allowModule);
    const preset = $('#preset').value;
    const wrapped = wrapPreset(snippet, preset);
    $('#snippet').textContent = wrapped;

    // Status
    const head = 'Public repo detected. Default branch: ' + meta.default_branch;
    if (warnings.length) {
      setStatus('warn', 'Generated with warnings', warnings.join(' '));
    } else {
      setStatus('ok', 'OK', head);
    }

    // Details
    setDetails([
      ['Owner', parsed.owner],
      ['Repo', parsed.repo],
      ['Repo Visibility', 'public'],
      ['Default Branch', meta.default_branch],
      ['Parsed Ref', parsed.branchOrRef],
      ['Override Ref', ref || '—'],
      ['Resolved Ref', refToUse],
      ['Path', parsed.path],
      ['Host', host],
      ['Script Type', isModule ? 'Module' : 'Classic'],
      ['CDN URL', `<code>${cdnUrl}</code>`]
    ]);
  });

  // ===== Self Tests (tiny) =====
  (function selfTests() {
    const urls = [
      'https://github.com/foo/bar/blob/main/dir/file.js',
      'https://github.com/foo/bar/raw/main/dir/file.js',
      'https://raw.githubusercontent.com/foo/bar/main/dir/file.js',
      'https://raw.githubusercontent.com/foo/bar/refs/heads/main/dir/file.js',
    ];
    const parsed = urls.map(u => {
      try { return parseGitHubUrl(u); }
      catch (e) { return { error: e.message }; }
    });
    const allOk = parsed.every(p => !p.error && p.owner === 'foo' && p.repo === 'bar' && p.path === 'dir/file.js');
    if (allOk) log('Self-test: URL parsing PASS (shapes unify)');
    else log('Self-test: URL parsing FAIL → ' + JSON.stringify(parsed));
  })();

  // Rate badge (simple)
  (function setRateBadge() {
    const b = $('#rate-badge');
    b.textContent = 'GitHub: ~60/hr unauth';
  })();

})();