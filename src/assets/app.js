const pub = window.chrome.webview ? window.chrome.webview.hostObjects.pub : null;

const $ = (id) => document.getElementById(id);

const state = {
  projects: [],
  settings: { interval: 5 },
  currentId: null,
  log: [],
  running: false,
  queue: [],
  nextAt: 0,
  baseDir: '',
  cfgPath: ''
};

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

/* ---------------- 日志 ---------------- */
function pushLog(projectId, text, cls) {
  const entry = { t: hhmmss(), text, cls: cls || '', pid: projectId || null };
  state.log.push(entry);
  if (state.log.length > 1500) state.log.splice(0, state.log.length - 1500);
  if (projectId == null || projectId === state.currentId) appendLogDom([entry]);
  else updateSideBadge();
}
function appendLogDom(entries) {
  const box = $('log');
  if (!box) return;
  const emptyNode = box.querySelector('.log-empty');
  if (emptyNode) emptyNode.remove();
  const frag = document.createDocumentFragment();
  for (const e of entries) {
    const line = document.createElement('div');
    line.className = 'ln ' + e.cls;
    const name = e.pid ? (state.projects.find((p) => p.id === e.pid) || {}).name || '' : '系统';
    line.innerHTML = `<span class="t">${e.t}</span><span class="p">[${esc(name)}]</span>${esc(e.text)}`;
    frag.appendChild(line);
  }
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.appendChild(frag);
  if (atBottom) box.scrollTop = box.scrollHeight;
}
function renderLog() {
  const box = $('log');
  if (!box) return;
  box.innerHTML = '';
  const rows = state.log.filter((e) => e.pid == null || e.pid === state.currentId);
  if (!rows.length) {
    box.innerHTML = '<div class="log-empty">还没有日志。点「立即检查这个项目」跑一次看看。</div>';
    return;
  }
  appendLogDom(rows);
}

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
      state.settings = Object.assign({ interval: 5 }, cfg.settings || {});
    } catch (e) {
      pushLog(null, '配置文件解析失败，已忽略：' + e.message, 'err');
    }
  }
  for (const p of state.projects) {
    p.status = p.status || 'idle';
    p.log = [];
  }
  if (state.projects.length) state.currentId = state.projects[0].id;
  $('btn-interval').textContent = '每 ' + fmtInterval(state.settings.interval || 5);
  syncIntervalUI(state.settings.interval || 5);
  await pub.SetInterval(Number(state.settings.interval || 5));
  const auto = await pub.GetAutoStart();
  $('s-autostart').classList.toggle('on', !!auto);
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

/* ---------------- 渲染 ---------------- */
const STATUS_TEXT = { idle: '空闲', clean: '没有改动', ok: '已上传', warn: '等待中', err: '出错', run: '运行中' };

function renderList() {
  const box = $('plist');
  box.innerHTML = '';
  state.projects.forEach((p) => {
    const el = document.createElement('div');
    el.className = 'pitem' + (p.id === state.currentId ? ' active' : '');
    el.dataset.id = p.id;
    const mode = p.mode === 'script' ? '脚本' : p.mode === 'release' ? '发版' : '推送';
    el.innerHTML = `
      <span class="sdot ${p.status === 'run' ? 'run' : p.status === 'err' ? 'err' : p.status === 'ok' ? 'ok' : p.status === 'warn' || p.status === 'clean' ? 'warn' : ''}"></span>
      <span class="meta"><span class="nm">${esc(p.name)}</span><span class="sub">${esc(mode)} · ${esc(p.lastRun || '还没跑过')}</span></span>`;
    el.addEventListener('click', () => selectProject(p.id));
    box.appendChild(el);
  });
  $('sum').textContent = state.projects.length + ' 个项目';
  const bad = state.projects.filter((p) => p.status === 'err').length;
  $('sum2').textContent = bad ? bad + ' 个出错' : '';
  $('sum2').style.color = bad ? 'var(--err)' : '';
}

function updateSideBadge() { renderList(); }

function selectProject(id) {
  state.currentId = id;
  renderList();
  renderDetail();
  renderLog();
}

function renderDetail() {
  const p = state.projects.find((x) => x.id === state.currentId);
  const has = !!p;
  $('empty').style.display = has ? 'none' : 'grid';
  $('detail').style.display = has ? 'flex' : 'none';
  if (!has) return;
  $('d-name').textContent = p.name;
  $('d-path').textContent = p.path;
  const pill = $('d-pill');
  pill.className = 'pill ' + ({ run: 'run', ok: 'ok', err: 'err', warn: 'warn', clean: 'warn' }[p.status] || '');
  pill.textContent = STATUS_TEXT[p.status] || '空闲';
  $('d-mode').textContent = p.mode === 'script' ? '跑项目脚本' : p.mode === 'release' ? '推送 + GitHub Release' : '只提交推送';
  $('d-check-k').textContent = p.mode === 'script' ? '项目脚本' : '检查命令';
  $('d-build-k').textContent = p.mode === 'script' ? '构建方式' : '构建命令';
  $('d-check').textContent = p.mode === 'script' ? (p.script || '未设置') : (p.check || '未设置（只做括号粗检）');
  $('d-build').textContent = p.mode === 'script' ? '由脚本决定' : (p.build || '未设置');
  $('d-gh').textContent = p.ghRepo || (p.mode === 'release' ? '未设置' : '—');
}

/* ---------------- 执行 ---------------- */
async function sh(exe, args, cwd, timeoutSec) {
  const raw = await pub.Run(exe, args, cwd, timeoutSec || 300);
  try { return JSON.parse(raw); } catch (e) { return { code: -1, out: raw }; }
}

function buildEngineArgs(p) {
  const engine = state.baseDir + '\\tools\\engine.ps1';
  let a = `-NoProfile -ExecutionPolicy Bypass -File ${q(engine)} -Repo ${q(p.path)}`;
  a += ` -Mode ${p.mode === 'release' ? 'release' : 'push'}`;
  if (p.check) a += ` -Check ${q(p.check)}`;
  if (p.build) a += ` -Build ${q(p.build)}`;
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

  pushLog(p.id, `开始检查 · ${p.mode === 'script' ? '项目脚本' : p.mode === 'release' ? '推送 + 发版' : '只推送'}`);
  runQueueStart();

  let res;
  try {
    if (!(await pub.Exists(p.path))) {
      throw new Error('项目文件夹不存在：' + p.path);
    }
    if (p.mode === 'script') {
      if (!p.script) throw new Error('没配置项目脚本路径');
      if (!(await pub.Exists(p.script))) throw new Error('脚本不存在：' + p.script);
      res = await sh('powershell.exe', buildScriptArgs(p), p.path, 600);
    } else {
      res = await sh('powershell.exe', buildEngineArgs(p), p.path, 600);
    }
  } catch (e) {
    res = { code: -1, out: '[异常] ' + e.message };
  }

  runQueueEnd();
  const lines = String(res.out || '').split('\n');
  for (const line of lines) {
    const t = line.replace(/\s+$/, '');
    if (!t) continue;
    let cls = 'dim';
    if (t.includes('[FAIL]')) cls = 'err';
    else if (t.includes('[OK]')) cls = 'ok';
    else if (t.includes('[SKIP]') || t.includes('[INFO]')) cls = 'warn';
    else if (t.includes('[DONE]')) cls = 'ok';
    pushLog(p.id, t, cls);
  }

  const failLine = lines.find((l) => l.includes('[FAIL]'));
  const skipLine = lines.find((l) => l.includes('[SKIP]'));
  const doneLine = lines.find((l) => l.includes('[DONE]'));
  if (res.code === 0 && doneLine) {
    p.status = 'ok';
    p.lastRun = hhmmss() + ' 已处理';
    pushLog(p.id, '本轮完成', 'ok');
    if (!opts.silent) toast(p.name + '：已提交上传');
  } else if (res.code === 0 && skipLine) {
    p.status = 'clean';
    p.lastRun = hhmmss() + ' 无改动';
    if (!opts.silent) toast(p.name + '：没有改动，不用上传');
  } else if (res.code === 0) {
    p.status = 'ok';
    p.lastRun = hhmmss() + ' 完成';
  } else {
    p.status = 'err';
    p.lastRun = hhmmss() + ' 出错';
    pushLog(p.id, '出错：' + (failLine || '退出码 ' + res.code), 'err');
    await pub.Notify(p.name + ' 自检没过', (failLine || '见程序内日志').slice(0, 220));
  }
  renderList(); if (p.id === state.currentId) renderDetail();
  persist();
}

/* 串行队列：同一时间只跑一个项目，避免抢 git 锁 */
let activeRun = 0;
function runQueueStart() { activeRun++; $('btn-run-all').textContent = '运行中…'; }
function runQueueEnd() {
  activeRun = Math.max(0, activeRun - 1);
  if (!activeRun) $('btn-run-all').textContent = '立即检查';
}

async function runAll(forced) {
  const list = state.projects.filter((p) => p.enabled !== false && p.status !== 'run');
  if (!list.length) { if (forced) toast('没有可检查的项目'); return; }
  for (const p of list) {
    await runProject(p, { silent: !forced });
  }
}

/* ---------------- 宿主回调 ---------------- */
window.onReady = async function () {
  await loadConfig();
  renderList(); renderDetail(); renderLog();
  pushLog(null, '启动完成 · 每 ' + fmtInterval(state.settings.interval || 5) + '检查一次', 'ok');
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
  if (!state.nextAt) { el.textContent = '下次检查：--'; return; }
  const left = Math.max(0, state.nextAt - Date.now());
  const h = Math.floor(left / 3600000);
  const m = Math.floor((left % 3600000) / 60000);
  const s = Math.floor((left % 60000) / 1000);
  const txt = h > 0
    ? h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0')
    : String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  el.textContent = '下次检查：' + txt;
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
  $('btn-run-all').onclick = () => runAll(true);
  $('btn-clear').onclick = () => { state.log = state.log.filter((e) => e.pid && e.pid !== state.currentId); renderLog(); };
  $('btn-add').onclick = () => openProject(null);
  $('btn-add2').onclick = () => openProject(null);
  $('btn-settings').onclick = () => { $('mask-set').classList.add('on'); };
  $('set-close').onclick = () => $('mask-set').classList.remove('on');
  $('btn-interval').onclick = () => { $('mask-set').classList.add('on'); };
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
  $('pm-cancel').onclick = () => $('mask-proj').classList.remove('on');
  $('pm-save').onclick = saveProject;
  $('mask-proj').addEventListener('mousedown', (e) => { if (e.target === $('mask-proj')) $('mask-proj').classList.remove('on'); });
  $('mask-set').addEventListener('mousedown', (e) => { if (e.target === $('mask-set')) $('mask-set').classList.remove('on'); });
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
  $('mask-proj').classList.add('on');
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
  $('mask-proj').classList.remove('on');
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
