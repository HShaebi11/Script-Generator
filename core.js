// Core logic (pure functions + small fetch helpers)

/** Parse supported GitHub/raw URLs into parts. */
export function parseGitHubUrl(input) {
    let u;
    try { u = new URL(input); }
    catch { throw new Error('Invalid URL.'); }
  
    const host = u.hostname.toLowerCase();
    const segs = u.pathname.split('/').filter(Boolean);
    let owner, repo, branchOrRef, path;
  
    if (host === 'github.com') {
      if (segs.length < 5) throw new Error('Unsupported GitHub URL shape. Use blob/raw with a file path.');
      owner = segs[0];
      repo = segs[1];
      const mode = segs[2];
      if (mode !== 'blob' && mode !== 'raw') throw new Error('Unsupported GitHub URL shape. Expected /blob/ or /raw/.');
      branchOrRef = segs[3];
      path = segs.slice(4).join('/');
    } else if (host === 'raw.githubusercontent.com') {
      if (segs.length < 4) throw new Error('Unsupported raw URL shape. Missing ref or path.');
      owner = segs[0];
      repo = segs[1];
  
      if (segs[2] === 'refs' && segs[3] === 'heads') {
        if (segs.length < 6) throw new Error('Unsupported refs/heads URL shape. Missing branch or path.');
        branchOrRef = segs[4];
        path = segs.slice(5).join('/');
      } else {
        branchOrRef = segs[2];
        path = segs.slice(3).join('/');
      }
    } else {
      throw new Error('Host not supported. Use github.com or raw.githubusercontent.com.');
    }
  
    if (!path) throw new Error('Add a path to a .js file.');
    const m = path.match(/\.([a-z0-9]+)$/i);
    const ext = m ? m[1].toLowerCase() : '';
  
    return { owner, repo, branchOrRef, path, ext };
  }
  
  export async function getRepoMeta(owner, repo, log) {
    const url = `https://api.github.com/repos/${owner}/${repo}`;
    log?.('info', `GET ${url}`);
    let res;
    try { res = await fetch(url); }
    catch { throw new Error('Network error while contacting GitHub.'); }
  
    if (res.status === 404) throw new Error('Repo not found (404). Did it move or is the owner/repo wrong?');
    if (res.status === 403 || res.status === 429) throw new Error('GitHub rate limit hit. Wait a while or try a different IP.');
    if (!res.ok) throw new Error(`GitHub error: ${res.status}`);
  
    const json = await res.json();
    return { private: !!json.private, default_branch: json.default_branch || 'main' };
  }
  
  export async function getCommitSha(owner, repo, ref, log) {
    const url = `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`;
    log?.('info', `GET ${url}`);
    try {
      const res = await fetch(url);
      if (!res.ok) { log?.('warn', `Could not resolve commit for "${ref}" (status ${res.status}).`); return null; }
      const data = await res.json();
      const sha = data?.sha || data?.commit?.tree?.sha || null;
      return sha || null;
    } catch {
      log?.('warn', 'Network error while resolving commit SHA.');
      return null;
    }
  }
  
  export async function resolveRef({ overrideRef, pinToCommit, parsedBranch, defaultBranch, owner, repo, log }) {
    const shaRe = /^[0-9a-f]{40}$/i;
  
    if (overrideRef) {
      if (shaRe.test(overrideRef)) return overrideRef;
      if (pinToCommit) {
        const sha = await getCommitSha(owner, repo, overrideRef, log);
        return sha || overrideRef;
      }
      return overrideRef;
    }
  
    let ref = parsedBranch || defaultBranch;
    if (pinToCommit && !shaRe.test(ref)) {
      const sha = await getCommitSha(owner, repo, ref, log);
      if (sha) return sha;
    }
    return ref;
  }
  
  export function makeCdnUrl(host, owner, repo, ref, path) {
    if (host === 'jsdelivr') return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${path}`;
    if (host === 'unpkg')  return `https://unpkg.com/${owner}-${repo}@${ref}/${path}`;
    return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${path}`;
  }
  
  export function makeScriptTag(src, isModule) {
    return isModule ? `<script type="module" src="${src}"></script>` : `<script src="${src}"></script>`;
  }
  