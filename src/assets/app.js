const pub = window.chrome.webview ? window.chrome.webview.hostObjects.pub : null;

const $ = (id) => document.getElementById(id);

const state = {
  projects: [],
  settings: { interval: 5, autoDetect: true, autoRepo: true, detectRoots: [] },
  currentId: null,
  log: [],
  running: false,
  queue: [],
  nextAt: 0,
  baseDir: '',
  cfgPath: ''
};

/* ---------------- 灵动岛联动：把实时发布进度写进 data\live.json ---------------- */
let liveState = 'idle';
let liveText = '待命';
let liveVersion = '';
let liveDoneAt = 0;
let liveFails = [];   // 这轮「可能还没改完」的项目名
let liveLast = '';    // 上一个跑完的项目名

function livePayload(current) {
  const list = state.projects.filter((p) => p.enabled !== false);
  const done = list.filter((p) => p.status === 'ok' || p.status === 'clean' || p.status === 'err').length;
  return {
    state: liveState,
    done: done,
    total: list.length,
    current: current || '',
    text: liveText,
    version: liveVersion,
    fail: liveFails.length,
    failNames: liveFails.join('、'),
    last: liveLast,
    ts: Date.now()
  };
}

async function pushLive(current) {
  try {
    if (!pub) return;
    const dir = await pub.DataDir();
    await pub.WriteText(dir + '\\live.json', JSON.stringify(livePayload(current)));
  } catch (e) { }
}

/* ---------------- 基础工具 ---------------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function hhmmss(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function uid() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function q(s) { return '"' + String(s || '').replace(/"/g, "'") + '"'; }

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
}

/* ---------------- 动效工具 ---------------- */
const REDUCE = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

function openMask(id) {
  const m = $(id);
  if (!m) return;
  m.classList.add('on');
}
function closeMask(id) {
  const m = $(id);
  if (!m) return;
  m.classList.remove('on');
}
/* 重播一次动画：先摘掉类，强制重排，再加回去 */
function retrigger(el, cls) {
  if (!el || REDUCE) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}
function flashItem(id) {
  if (REDUCE) return;
  const el = document.querySelector('.pitem[data-id="' + id + '"]');
  if (!el) return;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 960);
}

/* 按钮点击水波纹 */
const RIPPLE_SEL = '.btn,.tb-btn,.presets button,.field .pick,.side-head .add';
document.addEventListener('pointerdown', (e) => {
  if (REDUCE) return;
  const el = e.target.closest ? e.target.closest(RIPPLE_SEL) : null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const size = Math.max(r.width, r.height) * 1.1;
  const s = document.createElement('span');
  s.className = 'ripple';
  s.style.width = s.style.height = size + 'px';
  s.style.left = (e.clientX - r.left - size / 2) + 'px';
  s.style.top = (e.clientY - r.top - size / 2) + 'px';
  el.appendChild(s);
  setTimeout(() => s.remove(), 640);
});


/* ---------------- 日志 ---------------- */
/* 终端实时流：引擎跑到哪，代码就打到哪，像黑客终端一样一行行敲出来 */
const term = { tag: null, pid: null, seen: 0, queue: [], raf: 0, caret: null, idleTimer: 0 };

function lineCls(t) {
  if (t.includes('[FAIL]')) return 'err';
  if (t.includes('[OK]') || t.includes('[DONE]')) return 'ok';
  if (t.includes('[SKIP]') || t.includes('[INFO]')) return 'warn';
  if (/^\[CMD\]/.test(t) || /^\[RUN\]/.test(t) || /^命令[:：]/.test(t)) return 'cmd';
  return 'dim';
}

function pushLog(projectId, text, cls, opts) {
  const entry = { t: hhmmss(), text, cls: cls || '', pid: projectId || null };
  state.log.push(entry);
  if (state.log.length > 1500) state.log.splice(0, state.log.length - 1500);
  if (projectId == null || projectId === state.currentId) {
    if (opts && opts.type) termQueue(entry);
    else appendLogDom([entry], true);
  } else updateSideBadge();
}
function appendLogDom(entries, animate) {
  const box = $('log');
  if (!box) return;
  const emptyNode = box.querySelector('.log-empty');
  if (emptyNode) emptyNode.remove();
  const frag = document.createDocumentFragment();
  entries.forEach((e, i) => {
    const line = document.createElement('div');
    line.className = 'ln ' + e.cls;
    if (animate && i >= entries.length - 8) line.classList.add('anim-in');
    const name = e.pid ? (state.projects.find((p) => p.id === e.pid) || {}).name || '' : '系统';
    line.innerHTML = `<span class="t">${e.t}</span><span class="p">[${esc(name)}]</span>${esc(e.text)}`;
    frag.appendChild(line);
  });
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.appendChild(frag);
  if (atBottom) box.scrollTop = box.scrollHeight;
}
function renderLog() {
  const box = $('log');
  if (!box) return;
  box.innerHTML = '';
  term.queue.length = 0;
  term.caret = null;
  const rows = state.log.filter((e) => e.pid == null || e.pid === state.currentId);
  if (!rows.length) {
    box.innerHTML = '<div class="log-empty">还没有日志。点「立即检查这个项目」跑一次看看。</div>';
    return;
  }
  appendLogDom(rows, true);
}

function termLineDom(e) {
  const line = document.createElement('div');
  line.className = 'ln ' + e.cls + ' anim-in term';
  const name = e.pid ? (state.projects.find((p) => p.id === e.pid) || {}).name || '' : '系统';
  line.innerHTML = `<span class="t">${e.t}</span><span class="p">[${esc(name)}]</span><span class="body"></span>`;
  return line;
}

function termCaret() {
  if (!term.caret) {
    term.caret = document.createElement('span');
    term.caret.className = 'caret';
  }
  const c = term.caret;
  if (!c.parentNode && term.host) term.host.appendChild(c);
  return c;
}

function termQueue(entry) {
  const box = $('log');
  if (!box) return;
  const empty = box.querySelector('.log-empty');
  if (empty) empty.remove();
  term.queue.push({ entry, node: termLineDom(entry), shown: 0 });
  // 积压太多时提速（而不是一次性补齐），保住「一行行流动」的观感
  termPump();
}

function termPump() {
  if (term.raf) return;
  const step = () => {
    term.raf = 0;
    const box = $('log');
    if (!box) { term.queue.length = 0; return; }
    const cur = term.queue[0];
    if (!cur) { termRest(); return; }
    if (!cur.node.isConnected) {
      if (box.querySelector('.log-empty')) box.querySelector('.log-empty').remove();
      box.appendChild(cur.node);
      cur.body = cur.node.querySelector('.body');
    }
    const full = cur.entry.text;
    const backlog = term.queue.length;
    const boost = backlog > 10 ? 5 : backlog > 5 ? 2.4 : 1;
    const per = Math.max(2, Math.ceil((full.length / 16) * boost));
    cur.shown = Math.min(full.length, cur.shown + per);
    cur.body.textContent = full.slice(0, cur.shown);
    if (cur.shown < full.length) {
      term.host = cur.body.parentNode;
      const c = termCaret();
      if (c.previousSibling !== cur.body) cur.body.parentNode.insertBefore(c, cur.body.nextSibling);
    } else {
      if (term.caret && term.caret.parentNode) term.caret.remove();
      term.queue.shift();
    }
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (atBottom) box.scrollTop = box.scrollHeight;
    if (term.queue.length) { term.raf = requestAnimationFrame(step); return; }
    termRest();
  };
  term.raf = requestAnimationFrame(step);
}

function termRest() {
  clearTimeout(term.idleTimer);
  term.idleTimer = setTimeout(() => {
    if (!term.queue.length && term.caret && term.caret.parentNode) term.caret.remove();
  }, 900);
}

// 宿主每跑出一行就调这里，代码像终端一样实时滚出来
window.onEngineLine = (tag, line) => {
  if (!term.tag || tag !== term.tag) return;
  term.seen += 1;
  const t = String(line == null ? '' : line).replace(/\s+$/, '');
  if (!t) return;
  pushLog(term.pid, t, lineCls(t), { type: true });
};

/* ---------------- 配置读写 ---------------- */
async function loadConfig() {
  if (!pub) {
    pushLog(null, '宿主桥没加载：请从 exe 启动，不要用浏览器打开', 'err');
    return;
  }
  state.baseDir = await pub.BaseDir();
  state.cfgPath = (await pub.DataDir()) + '\\projects.json';
  const raw = await pub.ReadText(state.cfgPath);
  if (raw && raw.trim()) {
    try {
      const cfg = JSON.parse(raw);
      state.projects = Array.isArray(cfg.projects) ? cfg.projects : [];
      state.settings = Object.assign({ interval: 5, autoDetect: true, autoRepo: true, detectRoots: [] }, cfg.settings || {});
    } catch (e) {
      pushLog(null, '配置文件解析失败，已忽略：' + e.message, 'err');
    }
  }
  for (const p of state.projects) {
    // 上次没跑完就退出（关程序/重启）时状态会停在 run，启动时一律归位，
    // 否则这一项会被当成"还在跑"永久跳过检查
    if (p.status === 'run') p.status = 'idle';
    // 「处理完成」只在跑完那 10 秒里留着，重启后统一落回「无改动」
    if (p.status === 'ok') { p.status = 'clean'; p.lastRun = String(p.lastRun || '').replace('处理完成', '无改动'); }
    p.status = p.status || 'idle';
    p.log = [];
  }
  if (state.projects.length) state.currentId = state.projects[0].id;
  $('btn-interval').textContent = '每 ' + fmtInterval(state.settings.interval || 5);
  syncIntervalUI(state.settings.interval || 5);
  await pub.SetInterval(Number(state.settings.interval || 5));
  const auto = await pub.GetAutoStart();
  $('s-autostart').classList.toggle('on', !!auto);
  $('s-detect').classList.toggle('on', state.settings.autoDetect !== false);
  $('s-autorepo').classList.toggle('on', state.settings.autoRepo !== false);
  const roots = detectRoots();
  if ($('s-roots-tip')) $('s-roots-tip').textContent = '扫描范围：' + roots.map((r) => r.split('|')[0].replace('%USERPROFILE%', '用户目录')).join('、');
}

async function persist() {
  if (!pub) return;
  const cfg = {
    settings: state.settings,
    projects: state.projects.map((p) => ({
      id: p.id, name: p.name, path: p.path, mode: p.mode,
      check: p.check || '', build: p.build || '', script: p.script || '',
      artifact: p.artifact || '', assetName: p.assetName || '', ghRepo: p.ghRepo || '',
      enabled: p.enabled !== false, status: p.status || 'idle', lastRun: p.lastRun || ''
    }))
  };
  await pub.WriteText(state.cfgPath, JSON.stringify(cfg, null, 2));
}

/* ---------------- 自动检测本机已写的 App ---------------- */
function detectRoots() {
  const r = state.settings.detectRoots;
  if (Array.isArray(r) && r.length) return r;
  return ['%USERPROFILE%\\Doubao\\chats|4', '%USERPROFILE%\\Desktop|3', '%USERPROFILE%\\Documents|3', 'D:\\|4'];
}

let detecting = false;
function setDetectBusy(on) {
  const btn = $('btn-detect');
  if (!btn) return;
  btn.classList.toggle('busy', on);
  btn.textContent = on ? '检测中…' : '自动检测';
  btn.disabled = on;
}

async function scanRepos(roots, depth) {
  if (!pub) return { dirs: 0, repos: [] };
  if (!pub.ScanStart) {
    try { return JSON.parse(await pub.ScanRepos(roots, depth)); } catch (e) { return { dirs: 0, repos: [] }; }
  }
  await pub.ScanStart(roots, depth);
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 250));
    let s;
    try { s = JSON.parse(await pub.ScanState()); } catch (e) { s = null; }
    if (s && s.done) return s.data || { dirs: 0, repos: [] };
  }
  return { dirs: 0, repos: [] };
}

async function describeRepo(path) {
  const folder = path.split(/[\\\/]/).filter(Boolean).pop() || path;
  let name = folder, version = '', gh = '';
  let readme = '';
  for (const f of ['README.md', 'readme.md', 'Readme.md', 'README.MD']) {
    readme = await pub.ReadText(path + '\\' + f);
    if (readme && readme.trim()) break;
  }
  if (readme) {
    const h = readme.match(/^\s*#\s+(.{1,40})$/m);
    if (h) name = h[1].trim();
    const v = readme.match(/\*\*v(\d+\.\d+\.\d+)\*\*/);
    if (v) version = v[1];
    const g = readme.match(/github\.com[\/:]([\w.\-]+\/[\w.\-]+)/i);
    if (g) gh = g[1].replace(/\.git$/, '');
  }
  if (!gh) {
    const cfg = await pub.ReadText(path + '\\.git\\config');
    if (cfg) {
      const m = cfg.match(/github\.com[:\/]([\w.\-]+\/[\w.\-]+)/i);
      if (m) gh = m[1].replace(/\.git$/, '');
    }
  }
  return {
    name: name.replace(/["']/g, '').slice(0, 40) || folder,
    path,
    mode: 'push',
    check: '', build: '', script: '', artifact: '', assetName: '',
    ghRepo: gh || '',
    enabled: false, // 只认进列表，不替你上传；要发就自己点「启用」
    detected: true,
    detectedVersion: version,
    status: 'idle',
    lastRun: ''
  };
}

/* 自动接管：给「有 build.ps1 但还不是 git 仓库」的新 App 自己建仓库、推送、入列 */
const ONBOARD_SKIP = ['\\doubao\\chats\\', '\\temp\\', '\\downloads\\', '\\node_modules\\', '\\appdata\\', '\\lively\\', '\\壁纸素材\\'];
function onboardAllowed(path) {
  const l = String(path).toLowerCase().replace(/\//g, '\\');
  return !ONBOARD_SKIP.some((s) => l.indexOf(s) >= 0);
}

async function onboardProject(path) {
  const script = state.baseDir + '\\tools\\onboard.ps1';
  const args = `-NoProfile -ExecutionPolicy Bypass -File ${q(script)} -Path ${q(path)}`;
  pushLog(null, `发现还没建仓库的 App：${path}`, 'warn');
  pushLog(null, '命令：powershell.exe ' + args, 'cmd', { type: true });
  const res = await sh('powershell.exe', args, state.baseDir, 300, '');
  const lines = String(res.out || '').split(/\r?\n/);
  for (const line of lines) {
    const t = line.replace(/\s+$/, '');
    if (!t) continue;
    pushLog(null, t, lineCls(t));
  }
  const rl = lines.find((l) => l.indexOf('[RESULT]') >= 0);
  if (!rl) return null;
  let j = null;
  try { j = JSON.parse(rl.slice(rl.indexOf('[RESULT]') + 8).trim()); } catch (e) { j = null; }
  return j && j.ok ? j : null;
}

async function autoDetect(opts = {}) {
  if (detecting || !pub) return;
  const silent = !!opts.silent;
  detecting = true;
  setDetectBusy(true);
  if (!silent) pushLog(null, '自动检测：正在扫本机已写的 App…', 'warn');
  const started = Date.now();
  const res = await scanRepos(detectRoots().join('\n'), 4);
  const known = new Set(state.projects.map((p) => String(p.path).toLowerCase().replace(/\\+$/, '')));
  const fresh = [];
  for (const path of res.repos || []) {
    const key = String(path).toLowerCase().replace(/\\+$/, '');
    if (known.has(key)) continue;
    known.add(key);
    if (!onboardAllowed(path)) continue;   // 壁纸素材/附件/临时目录里的仓库不收
    fresh.push(await describeRepo(path));
  }

  // 有 build.ps1 却还不是 git 仓库的新 App：自己给它建仓库并入列
  const freshApps = [];
  const lowerPaths = state.projects.map((p) => String(p.path || '').toLowerCase().replace(/\//g, '\\').replace(/\\+$/, ''));
  for (const path of res.apps || []) {
    const key = String(path).toLowerCase().replace(/\\+$/, '');
    if (known.has(key)) continue;
    known.add(key);
    // 这个目录下面已经有登记过的项目（比如 D:\虚拟实验室 下面有 D:\虚拟实验室\GitHub上传），说明它只是个父目录
    if (lowerPaths.some((lp) => lp.indexOf(key + '\\') === 0)) {
      pushLog(null, `自动检测：${path} 是已有项目的上层目录，不重复接入`, 'dim');
      continue;
    }
    if (!onboardAllowed(path)) {
      pushLog(null, `自动检测：跳过 ${path}（附件/临时目录，不建仓库）`, 'dim');
      continue;
    }
    freshApps.push(path);
  }

  const onboarded = [];
  if (state.settings.autoRepo !== false) {
    for (const path of freshApps.slice(0, 3)) {
      const j = await onboardProject(path);
      if (!j) { pushLog(null, '自动建仓库没成功，这个 App 先不动（原因见上面日志）', 'err'); continue; }
      const short = String(j.repo || '').split('/').pop();
      const entry = {
        id: uid(),
        name: j.name || short,
        path: j.path || path,
        mode: 'release',
        check: '', build: j.build || '', script: '',
        artifact: j.artifact || '',
        assetName: (short || 'App') + '-Windows-v{ver}.zip',
        ghRepo: j.repo || '',
        enabled: true, detected: true, status: 'idle', lastRun: ''
      };
      onboarded.push(entry);
      pushLog(null, `已自动建仓库并入列「${entry.name}」· ${entry.ghRepo}${entry.build ? '（构建 ' + entry.build + '）' : ''}${entry.artifact ? '（产物 ' + entry.artifact + '）' : ''}`, 'ok');
    }
  } else if (freshApps.length) {
    pushLog(null, `自动检测：${freshApps.length} 个 App 还没建 git 仓库（设置里「自动建仓库」是关的，所以没动它们）`, 'warn');
  }

  detecting = false;
  setDetectBusy(false);
  const secs = ((Date.now() - started) / 1000).toFixed(1);

  const added = fresh.concat(onboarded);
  if (!added.length) {
    pushLog(null, `自动检测：扫了 ${res.dirs || 0} 个文件夹（${secs}s），找到 ${(res.repos || []).length} 个 git 项目，没有新的 App`, 'dim');
    if (!silent) toast('没发现新的 App');
    return;
  }

  for (const n of added) state.projects.push(n);
  if (!state.currentId) state.currentId = (state.projects[0] || {}).id;
  await persist();
  renderList(); renderDetail(); renderLog();
  const glow = added;
  glow.forEach((n, i) => {
    if (REDUCE) return;
    const el = document.querySelector('.pitem[data-id="' + n.id + '"]');
    if (!el) return;
    el.classList.add('fresh');
    el.style.animationDelay = i * 70 + 'ms';
    setTimeout(() => { el.classList.remove('fresh'); el.style.animationDelay = ''; }, 1100 + i * 70);
  });
  for (const n of fresh) {
    pushLog(null, `自动检测：发现新 App「${n.name}」${n.detectedVersion ? ' v' + n.detectedVersion : ''}${n.ghRepo ? ' · ' + n.ghRepo : ''}（只加进列表，不上传；要发就点「启用」）`, 'ok');
  }
  toast(`检测到 ${added.length} 个新 App${onboarded.length ? '，' + onboarded.length + ' 个已自动建仓库并发第一版' : '（未上传）'}`);
  // 自动接入的那几个：直接发首版，发完就有 Release 可下载
  for (const n of onboarded) await runProject(n, { silent: false });
}

function flashProject(id) {
  const el = document.querySelector('.pitem[data-id="' + id + '"]');
  if (!el || REDUCE) return;
  el.classList.add('fresh');
  setTimeout(() => el.classList.remove('fresh'), 1100);
}

/* ---------------- 渲染 ---------------- */
const STATUS_TEXT = { idle: '空闲', clean: '无改动', ok: '处理完成', warn: '等待中', err: '可能还没改完', run: '正在处理' };

const seenProjects = new Set();
let lastSum = null;

function renderList() {
  const box = $('plist');
  box.innerHTML = '';
  state.projects.forEach((p, i) => {
    const el = document.createElement('div');
    const paused = p.enabled === false;
    el.className = 'pitem' + (p.id === state.currentId ? ' active' : '') + (paused ? ' off' : '');
    el.dataset.id = p.id;
    const mode = p.mode === 'script' ? '脚本' : p.mode === 'release' ? '发版' : '推送';
    el.innerHTML = `
      <span class="sdot ${p.status === 'run' ? 'run' : p.status === 'err' ? 'err' : p.status === 'ok' ? 'ok' : p.status === 'warn' || p.status === 'clean' ? 'warn' : ''}"></span>
      <span class="meta"><span class="nm">${esc(p.name)}</span><span class="sub">${paused ? '已暂停 · ' : ''}${esc(mode)} · ${esc(p.lastRun || '还没跑过')}</span></span>`;
    if (!seenProjects.has(p.id)) {
      seenProjects.add(p.id);
      el.classList.add('enter');
      el.style.animationDelay = Math.min(i, 12) * 45 + 'ms';
      setTimeout(() => { el.classList.remove('enter'); el.style.animationDelay = ''; }, 700);
    }
    el.addEventListener('click', () => selectProject(p.id));
    box.appendChild(el);
  });
  const sumTxt = state.projects.length + ' 个项目';
  if ($('sum').textContent !== sumTxt) {
    $('sum').textContent = sumTxt;
    if (lastSum !== null) retrigger($('sum'), 'bump');
  }
  lastSum = state.projects.length;
  const bad = state.projects.filter((p) => p.status === 'err').length;
  const badTxt = bad ? bad + ' 个可能还没改完' : '';
  if ($('sum2').textContent !== badTxt) {
    $('sum2').textContent = badTxt;
    if (bad) retrigger($('sum2'), 'bump');
  }
  $('sum2').style.color = bad ? 'var(--err)' : '';
}

function updateSideBadge() { renderList(); }

function selectProject(id) {
  state.currentId = id;
  renderList();
  renderDetail();
  renderLog();
}

let lastDetailId = null;
let lastPillText = '';

function renderDetail() {
  const p = state.projects.find((x) => x.id === state.currentId);
  const has = !!p;
  const swapped = lastDetailId !== state.currentId;
  lastDetailId = state.currentId;
  $('empty').style.display = has ? 'none' : 'grid';
  $('detail').style.display = has ? 'flex' : 'none';
  if (!has) return;
  $('d-name').textContent = p.name;
  $('d-path').textContent = p.path;
  const pill = $('d-pill');
  pill.className = 'pill ' + ({ run: 'run', ok: 'ok', err: 'err', warn: 'warn', clean: 'warn', idle: 'idle' }[p.status] || '');
  const txt = STATUS_TEXT[p.status] || '空闲';
  pill.textContent = txt;
  if (!swapped && lastPillText && lastPillText !== txt) retrigger(pill, 'pop');
  lastPillText = txt;
  if (swapped) {
    const d = $('detail').querySelector('.detail');
    setTimeout(() => retrigger(d, 'swap'), 0);
  }
  $('d-mode').textContent = p.mode === 'script' ? '跑项目脚本' : p.mode === 'release' ? '推送 + GitHub Release' : '只提交推送';
  $('d-check-k').textContent = p.mode === 'script' ? '项目脚本' : '检查命令';
  $('d-build-k').textContent = p.mode === 'script' ? '构建方式' : '构建命令';
  $('d-check').textContent = p.mode === 'script' ? (p.script || '未设置') : (p.check || '未设置（只做括号粗检）');
  $('d-build').textContent = p.mode === 'script' ? '由脚本决定' : (p.build || '未设置');
  $('d-gh').textContent = p.ghRepo || (p.mode === 'release' ? '未设置' : '—');
  const en = $('d-enable');
  en.textContent = p.enabled === false ? '启用' : '暂停';
  en.classList.toggle('primary', p.enabled === false);
  $('d-run').classList.toggle('primary', p.enabled !== false);
}

/* ---------------- 执行 ---------------- */
async function sh(exe, args, cwd, timeoutSec, tag) {
  const raw = await pub.Run(exe, args, cwd, timeoutSec || 300, tag || '');
  try { return JSON.parse(raw); } catch (e) { return { code: -1, out: raw }; }
}

function buildEngineArgs(p, now = false) {
  const engine = state.baseDir + '\\tools\\engine.ps1';
  let a = `-NoProfile -ExecutionPolicy Bypass -File ${q(engine)} -Repo ${q(p.path)}`;
  a += ` -Mode ${p.mode === 'release' ? 'release' : 'push'}`;
  if (p.check) a += ` -Check ${q(p.check)}`;
  if (p.build) a += ` -Build ${q(p.build)}`;
  if (now) a += ' -QuietSeconds 0'
  if (p.mode === 'release') {
    if (p.artifact) a += ` -Artifact ${q(p.artifact)}`;
    if (p.assetName) a += ` -AssetName ${q(p.assetName)}`;
    if (p.ghRepo) a += ` -GhRepo ${q(p.ghRepo)}`;
    if (p.note) a += ` -Note ${q(p.note)}`;
  }
  return a;
}

function buildScriptArgs(p) {
  // 先把控制台输出编码切到 UTF-8，避免脚本里的中文在日志里变成乱码
  const sp = String(p.script).replace(/'/g, "''");
  return `-NoProfile -ExecutionPolicy Bypass -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; & '${sp}' -Auto; exit $LASTEXITCODE"`;
}

async function runProject(p, opts = {}) {
  if (!pub) { toast('请从 exe 启动程序'); return; }
  if (p.status === 'run') return;
  const prev = p.status;
  p.status = 'run';
  renderList(); if (p.id === state.currentId) renderDetail();

  liveState = 'run'; liveText = '发布中';
  pushLive(p.name);

  pushLog(p.id, `开始检查 · ${p.mode === 'script' ? '项目脚本' : p.mode === 'release' ? '推送 + 发版' : '只推送'}`);
  runQueueStart();

  // 这一轮的终端流标记：引擎跑出的每一行都会带着它回来
  const tag = p.id + ':' + Date.now().toString(36);
  term.tag = tag; term.pid = p.id; term.seen = 0; term.queue.length = 0;

  let res;
  try {
    if (!(await pub.Exists(p.path))) {
      throw new Error('项目文件夹不存在：' + p.path);
    }
    if (p.mode === 'script') {
      if (!p.script) throw new Error('没配置项目脚本路径');
      if (!(await pub.Exists(p.script))) throw new Error('脚本不存在：' + p.script);
      const sa = buildScriptArgs(p);
      pushLog(p.id, '命令：powershell.exe ' + sa, 'cmd', { type: true });
      res = await sh('powershell.exe', sa, p.path, 600, tag);
    } else {
      const ea = buildEngineArgs(p, !!opts.now);
      pushLog(p.id, '命令：powershell.exe ' + ea, 'cmd', { type: true });
      res = await sh('powershell.exe', ea, p.path, 600, tag);
    }
  } catch (e) {
    res = { code: -1, out: '[异常] ' + e.message };
  }

  term.tag = null;
  runQueueEnd();
  // 已经在终端里实时打过的行不再重复；万一没流成功（seen=0）就整段补上
  const seen = term.seen;
  const lines = String(res.out || '').split(/\r?\n/);
  const tail = seen > 0 ? lines.slice(seen) : lines;
  for (const line of tail) {
    const t = line.replace(/\s+$/, '');
    if (!t) continue;
    pushLog(p.id, t, lineCls(t));
  }

  const failLine = lines.find((l) => l.includes('[FAIL]'));
  const skipLine = lines.find((l) => l.includes('[SKIP]'));
  const doneLine = lines.find((l) => l.includes('[DONE]'));
  const verLine = String(res.out || '').match(/\[DONE\]\s*(v[\d.]+)/);
  if (verLine) liveVersion = verLine[1];


  if (res.code === 0 && doneLine) {
    p.status = 'ok';
    p.lastRun = hhmmss() + ' 处理完成';
    pushLog(p.id, '处理完成', 'ok');
    if (!opts.silent) toast(p.name + '：处理完成');
    settleTo(p, false);
  } else if (res.code === 0 && skipLine) {
    const waiting = /还在改/.test(skipLine);
    p.status = 'ok';
    p.lastRun = hhmmss() + ' 处理完成';
    pushLog(p.id, waiting ? '处理完成（刚改完，稍后自动补发）' : '处理完成', 'ok');
    if (waiting) scheduleRetry(p);
    if (!opts.silent) toast(p.name + '：处理完成');
    settleTo(p, waiting);
  } else if (res.code === 0) {
    p.status = 'ok';
    p.lastRun = hhmmss() + ' 处理完成';
    settleTo(p, false);
  } else {
    p.status = 'err';
    p.lastRun = hhmmss() + ' 可能还没改完';
    pushLog(p.id, '可能还没改完：' + (failLine || '退出码 ' + res.code), 'err');
    if (liveFails.indexOf(p.name) < 0) liveFails.push(p.name);
    await pub.Notify(p.name + ' 自检没过', (failLine || '见程序内日志').slice(0, 220));
  }
  liveLast = p.name;
  renderList(); if (p.id === state.currentId) renderDetail();
  persist();
  flashItem(p.id);
  pushLive('');
}

/* 串行队列：同一时间只跑一个项目，避免抢 git 锁 */
let activeRun = 0;
function runQueueStart() {
  activeRun++;
  if (activeRun === 1) { liveFails = []; liveLast = ''; }
  $('btn-run-all').textContent = '发布中…'; syncRunBar();
}
function runQueueEnd() {
  activeRun = Math.max(0, activeRun - 1);
  if (!activeRun) {
    $('btn-run-all').textContent = '一键发布';
    liveState = 'done';
    liveText = liveFails.length
      ? (liveFails.length + ' 个没改完')
      : (liveVersion ? ('已发布 ' + liveVersion) : '本轮完成 · 无新版本');
    liveDoneAt = Date.now();
    pushLive('');
    setTimeout(() => {
      if (activeRun || Date.now() - liveDoneAt < 55000) return;
      liveState = 'idle'; liveText = '待命';
      pushLive('');
    }, 60000);
  }
  syncRunBar();
}
function syncRunBar() {
  const bar = $('runbar');
  if (bar) bar.classList.toggle('on', activeRun > 0);
}

/* 刚改完的文件触发安静期跳过时，不必等下一次定时检查，过一会儿自己再发一次 */
const retryTimers = {};
/* 处理完成后先在界面上留一会儿「处理完成」，隔 10 秒再落回「无改动」 */
const SETTLE_MS = 10000;
function settleTo(p, waiting) {
  if (!p) return;
  const stamp = p.lastRun;
  setTimeout(() => {
    if (!p || p.status !== 'ok' || p.lastRun !== stamp) return;
    p.status = 'clean';
    p.lastRun = hhmmss() + (waiting ? ' 等改完再发' : ' 无改动');
    renderList(); if (p.id === state.currentId) renderDetail();
    persist();
  }, SETTLE_MS);
}

function scheduleRetry(p, ms = 75000) {
  if (!p || retryTimers[p.id]) return;
  const wait = Math.round(ms / 1000);
  pushLog(p.id, '改动刚落盘，' + wait + ' 秒后自动再发一次', 'warn');
  retryTimers[p.id] = setTimeout(async () => {
    delete retryTimers[p.id];
    const cur = state.projects.find((x) => x.id === p.id);
    if (!cur || cur.status === 'run' || cur.enabled === false) return;
    await runProject(cur, { silent: true });
  }, ms);
}

async function runAll(forced, now = false) {
  const list = state.projects.filter((p) => p.enabled !== false && p.status !== 'run');
  if (!list.length) { if (forced) toast('没有可检查的项目'); return; }
  for (const p of list) {
    await runProject(p, { silent: !forced, now });
  }
}

/* ---------------- 宿主回调 ---------------- */
window.onReady = async function () {
  await loadConfig();
  renderList(); renderDetail(); renderLog();
  pushLog(null, '启动完成 · 每 ' + fmtInterval(state.settings.interval || 5) + '检查一次', 'ok');
  liveState = 'idle'; liveText = '待命'; pushLive('');
  if (state.settings.autoDetect !== false) {
    setTimeout(() => { autoDetect({ silent: true }); }, 600);
  }
};

window.onTick = async function (forced) {
  await runAll(!!forced);
};

window.onTickInfo = function (minutes) {
  state.nextAt = Date.now() + minutes * 60000;
  tickCountdown();
};

function tickCountdown() {
  const el = $('countdown');
  if (!state.nextAt) { el.textContent = '下次检查：--'; el.classList.remove('urgent'); return; }
  const left = Math.max(0, state.nextAt - Date.now());
  const h = Math.floor(left / 3600000);
  const m = Math.floor((left % 3600000) / 60000);
  const s = Math.floor((left % 60000) / 1000);
  const txt = h > 0
    ? h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0')
    : String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  el.textContent = '下次检查：' + txt;
  el.classList.toggle('urgent', left > 0 && left <= 60000);
}
setInterval(tickCountdown, 1000);

/* ---------------- 事件绑定 ---------------- */
function bind() {
  $('win-min').onclick = () => pub && pub.MinimizeToTray();
  $('win-max').onclick = () => window.chrome.webview.postMessage('max');
  $('win-close').onclick = () => pub && pub.Quit();
  $('titlebar').addEventListener('mousedown', (e) => {
    if (e.target.closest('button,select,input')) return;
    if (e.button === 0) window.chrome.webview.postMessage('drag');
  });
  $('btn-run-all').onclick = () => runAll(true, true);
  // 全局热键（宿主注册的 F1 = 一键发布、F2 = 一键检测）：窗口在后台/托盘里也能用
  window.doPublish = () => runAll(true, true);
  window.doDetect = () => { retrigger($('btn-detect'), 'bump'); autoDetect({}); };
  window.onHotkeyReady = (ok, name) => {
    pushLog(null, ok
      ? '全局热键 ' + (name || 'F1') + ' 已注册：窗口在后台、收进托盘也能一键发布'
      : '全局热键没注册上（F1 已被别的程序占用），窗口在前台时按 F1 仍然可用', ok ? 'ok' : 'warn');
  };
  window.onDetectHotkeyReady = (ok, name) => {
    pushLog(null, ok
      ? '全局热键 ' + (name || 'F2') + ' 已注册：窗口在后台、收进托盘也能一键检测'
      : '全局热键没注册上（F2 已被别的程序占用），窗口在前台时按 F2 仍然可用', ok ? 'ok' : 'warn');
  };
  $('btn-detect').onclick = () => autoDetect({});
  $('d-enable').onclick = async () => {
    const p = cur();
    if (!p) return;
    p.enabled = p.enabled === false;
    await persist();
    renderList(); renderDetail();
    toast(p.enabled ? p.name + '：已启用自动发布' : p.name + '：已暂停');
    pushLog(p.id, p.enabled ? '已启用自动发布' : '已暂停，不再自动检查', p.enabled ? 'ok' : 'warn');
  };
  $('btn-clear').onclick = () => { state.log = state.log.filter((e) => e.pid && e.pid !== state.currentId); renderLog(); };
  $('btn-add').onclick = () => openProject(null);
  $('btn-add2').onclick = () => openProject(null);
  $('btn-detect2').onclick = () => autoDetect({});
  $('btn-settings').onclick = () => { openMask('mask-set'); };
  $('set-close').onclick = () => closeMask('mask-set');
  $('btn-interval').onclick = () => { openMask('mask-set'); };
  $('s-interval').oninput = () => { $('s-interval-val').textContent = fmtInterval(Number($('s-interval').value)); };
  $('s-interval').onchange = () => setIntervalSetting(Number($('s-interval').value));
  $('s-presets').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-min]');
    if (!b) return;
    syncIntervalUI(Number(b.dataset.min));
    setIntervalSetting(Number(b.dataset.min));
  });
  $('s-autostart').onclick = async () => {
    const on = !$('s-autostart').classList.contains('on');
    $('s-autostart').classList.toggle('on', on);
    if (pub) await pub.SetAutoStart(on);
    toast(on ? '已开启开机自启' : '已关闭开机自启');
  };
  $('s-detect').onclick = async () => {
    const on = !$('s-detect').classList.contains('on');
    $('s-detect').classList.toggle('on', on);
    state.settings.autoDetect = on;
    await persist();
    toast(on ? '已开启启动时自动检测' : '已关闭启动时自动检测');
  };
  $('s-autorepo').onclick = async () => {
    const on = !$('s-autorepo').classList.contains('on');
    $('s-autorepo').classList.toggle('on', on);
    state.settings.autoRepo = on;
    await persist();
    toast(on ? '已开启：发现没建仓库的新 App 自己建仓库并入列' : '已关闭自动建仓库');
  };

  $('d-run').onclick = () => { const p = cur(); if (p) runProject(p); };
  $('d-open').onclick = () => { const p = cur(); if (p && pub) pub.OpenPath(p.path); };
  $('d-edit').onclick = () => openProject(cur());
  $('d-del').onclick = async () => {
    const p = cur(); if (!p) return;
    if (!confirm('确定删除项目「' + p.name + '」？（只删配置，不动磁盘文件）')) return;
    state.projects = state.projects.filter((x) => x.id !== p.id);
    state.currentId = state.projects[0] ? state.projects[0].id : null;
    await persist(); renderList(); renderDetail(); renderLog();
  };

  $('btn-seed').onclick = seedProjects;

  $('f-mode').onchange = () => syncModalMode();
  $('f-path-pick').onclick = async () => { const v = await pub.PickFolder($('f-path').value); if (v) $('f-path').value = v; };
  $('f-script-pick').onclick = async () => {
    const v = await pub.PickFile($('f-path').value, 'PowerShell 脚本|*.ps1|所有文件|*.*');
    if (v) $('f-script').value = v;
  };
  $('f-artifact-pick').onclick = async () => { const v = await pub.PickFolder($('f-artifact').value); if (v) $('f-artifact').value = v; };
  $('pm-cancel').onclick = () => closeMask('mask-proj');
  $('pm-save').onclick = saveProject;
  $('mask-proj').addEventListener('mousedown', (e) => { if (e.target === $('mask-proj')) closeMask('mask-proj'); });
  $('mask-set').addEventListener('mousedown', (e) => { if (e.target === $('mask-set')) closeMask('mask-set'); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F1') {
      // F1 = 一键发布
      e.preventDefault();
      retrigger($('btn-run-all'), 'bump');
      runAll(true, true);
      return;
    }
    if (e.key === 'F2') {
      // F2 = 一键检测（扫本机已写的 App，只入列不上传）
      e.preventDefault();
      retrigger($('btn-detect'), 'bump');
      autoDetect({});
      return;
    }
    if (e.key !== 'Escape') return;
    if ($('mask-proj').classList.contains('on')) closeMask('mask-proj');
    else if ($('mask-set').classList.contains('on')) closeMask('mask-set');
  });
}

function cur() { return state.projects.find((p) => p.id === state.currentId); }

function fmtInterval(min) {
  const m = Math.max(1, Math.round(Number(min) || 1));
  if (m < 60) return m + ' 分钟';
  if (m % 60 === 0) return (m / 60) + ' 小时';
  return Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分';
}

function syncIntervalUI(min) {
  const m = Math.max(1, Math.min(300, Math.round(Number(min) || 5)));
  $('s-interval').value = String(m);
  $('s-interval-val').textContent = fmtInterval(m);
  $('btn-interval').textContent = '每 ' + fmtInterval(m);
  const box = $('s-presets');
  if (box) {
    Array.prototype.forEach.call(box.querySelectorAll('button[data-min]'), (b) => {
      b.classList.toggle('on', Number(b.dataset.min) === m);
    });
  }
}

async function setIntervalSetting(min) {
  const m = Math.max(1, Math.min(300, Math.round(Number(min) || 5)));
  state.settings.interval = m;
  syncIntervalUI(m);
  if (pub) await pub.SetInterval(m);
  await persist();
  pushLog(null, '检查间隔改为每 ' + fmtInterval(m) + '一次', 'ok');
  toast('已改为每 ' + fmtInterval(m) + '检查');
}

/* ---------------- 项目表单 ---------------- */
let editingId = null;
function syncModalMode() {
  const m = $('f-mode').value;
  $('box-generic').style.display = m === 'script' ? 'none' : 'block';
  $('box-release').style.display = m === 'release' ? 'block' : 'none';
  $('box-script').style.display = m === 'script' ? 'block' : 'none';
}
function openProject(p) {
  editingId = p ? p.id : null;
  $('pm-title').textContent = p ? '编辑项目' : '添加项目';
  $('f-name').value = p ? p.name : '';
  $('f-path').value = p ? p.path : '';
  $('f-mode').value = p ? p.mode : 'push';
  $('f-check').value = p ? (p.check || '') : '';
  $('f-build').value = p ? (p.build || '') : '';
  $('f-script').value = p ? (p.script || '') : '';
  $('f-artifact').value = p ? (p.artifact || '') : '';
  $('f-asset').value = p ? (p.assetName || '') : '';
  $('f-gh').value = p ? (p.ghRepo || '') : '';
  syncModalMode();
  openMask('mask-proj');
  setTimeout(() => $('f-name').focus(), 30);
}
async function saveProject() {
  const name = $('f-name').value.trim();
  const path = $('f-path').value.trim().replace(/\\+$/, '');
  if (!name) return toast('请填项目名称');
  if (!path) return toast('请选择项目文件夹');
  const data = {
    name, path,
    mode: $('f-mode').value,
    check: $('f-check').value.trim(),
    build: $('f-build').value.trim(),
    script: $('f-script').value.trim(),
    artifact: $('f-artifact').value.trim(),
    assetName: $('f-asset').value.trim(),
    ghRepo: $('f-gh').value.trim()
  };
  if (editingId) {
    const p = state.projects.find((x) => x.id === editingId);
    Object.assign(p, data);
  } else {
    state.projects.push(Object.assign({ id: uid(), status: 'idle', lastRun: '', enabled: true }, data));
    state.currentId = state.projects[state.projects.length - 1].id;
  }
  await persist();
  closeMask('mask-proj');
  renderList(); renderDetail(); renderLog();
  toast(editingId ? '已保存' : '已添加');
}

async function seedProjects() {
  const defs = [
    { name: '天气 · Weather', path: 'C:\\Users\\USER280327\\Doubao\\chats\\2026-12-22\\new-chat-6\\天气应用-源码', mode: 'script', script: '' },
    { name: '北京时间小窗', path: 'D:\\北京时间小窗', mode: 'push' },
    { name: '空格键模拟器', path: 'D:\\空格键模拟器', mode: 'push' },
    { name: '鼠标模拟器', path: 'D:\\鼠标模拟器', mode: 'push' },
    { name: '虚拟实验室', path: 'D:\\虚拟实验室\\GitHub上传', mode: 'push' }
  ];
  defs[0].script = defs[0].path + '\\auto-publish.ps1';
  let added = 0;
  for (const d of defs) {
    if (!pub) break;
    if (!(await pub.Exists(d.path))) continue;
    if (state.projects.some((p) => p.path.toLowerCase() === d.path.toLowerCase())) continue;
    state.projects.push(Object.assign({ id: uid(), status: 'idle', lastRun: '', enabled: true, check: '', build: '', artifact: '', assetName: '', ghRepo: '' }, d));
    added++;
  }
  if (!state.projects.length) { toast('这些项目路径都不在本机，请手动添加'); return; }
  state.currentId = state.currentId || state.projects[0].id;
  await persist();
  renderList(); renderDetail(); renderLog();
  toast('已导入 ' + added + ' 个项目');
}

/* ---------------- 启动 ---------------- */
bind();
if (pub) {
  loadConfig().then(() => { renderList(); renderDetail(); renderLog(); });
} else {
  document.body.innerHTML = '<div style="padding:40px;color:#f87171">请通过 exe 启动本程序（不能直接用浏览器打开）。</div>';
}
