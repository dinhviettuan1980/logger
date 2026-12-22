// Giao diện Logger — JS thuần, không cần build. Mọi đường dẫn đều tương đối để chạy được dưới một subpath của nginx.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
const LEVEL_NUM = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };

async function api(path, opts = {}) {
  const res = await fetch(`admin/api/${path}`, {
    ...opts,
    headers: opts.body ? { 'content-type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    const token = prompt('Nhập ADMIN_TOKEN của Logger:');
    if (token) {
      const r = await fetch('admin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      if (r.ok) return api(path, opts);
    }
    throw new Error('Chưa đăng nhập');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 3500);
}

function modal(html) {
  $('#modal-body').innerHTML = html;
  $('#modal').classList.remove('hidden');
}
document.addEventListener('click', (e) => {
  if (e.target.matches('[data-close]') || e.target.id === 'modal') $('#modal').classList.add('hidden');
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    const text = copy.parentElement.querySelector('pre').innerText;
    navigator.clipboard.writeText(text).then(() => toast('Đã copy'));
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#modal').classList.add('hidden'); });

const fmtTime = (t) => (t ? new Date(t).toLocaleString('vi-VN', { hour12: false }) : '—');
function ago(t) {
  if (!t) return '—';
  const s = (Date.now() - new Date(t).getTime()) / 1000;
  if (s < 60) return `${Math.max(0, Math.round(s))} giây trước`;
  if (s < 3600) return `${Math.round(s / 60)} phút trước`;
  if (s < 86400) return `${Math.round(s / 3600)} giờ trước`;
  return `${Math.round(s / 86400)} ngày trước`;
}
const codeBlock = (text) => `<div class="copywrap"><pre>${esc(text)}</pre><button class="small" data-copy>Copy</button></div>`;

async function refreshStats() {
  try {
    const s = await api('stats');
    $('#stats').textContent = `${s.enabled}/${s.services} service đang bật · ${s.logs_24h} log/24h · ${s.errors_24h} lỗi/24h`;
  } catch { /* bỏ qua */ }
}

// ---------------------------------------------------------------- Services
let servicesCache = [];

async function viewServices() {
  const v = $('#view');
  v.innerHTML = `
    <div class="bar">
      <button id="formlink" title="Gửi link này cho bên muốn đẩy log (kể cả chính mình)">Copy link form đăng ký</button>
      <button id="scan">Quét lại repo</button>
      <span class="muted small" id="scaninfo"></span>
      <span class="grow"></span>
      <label class="small"><input type="checkbox" id="onlySupported" checked> Chỉ hiện service có SDK</label>
      <input id="filter" placeholder="Lọc theo tên/repo…">
    </div>
    <div id="req"></div>
    <div id="svc"></div>`;
  $('#formlink').onclick = () => {
    const url = new URL('register.html', location.href.split('#')[0]).href;
    navigator.clipboard.writeText(url).then(() => toast(`Đã copy: ${url}`), () => prompt('Link form đăng ký:', url));
  };
  $('#scan').onclick = async () => {
    $('#scan').disabled = true;
    try {
      const r = await api('scan', { method: 'POST', body: {} });
      toast(`Tìm thấy ${r.found} service, thêm mới ${r.added}${r.missing.length ? `, ${r.missing.length} không còn thấy` : ''}`);
      await loadServices();
    } catch (e) { toast(e.message); } finally { $('#scan').disabled = false; }
  };
  $('#onlySupported').onchange = renderServices;
  $('#filter').oninput = renderServices;
  api('me').then((m) => { $('#scaninfo').textContent = `Quét: ${m.scanRoots.join(', ')} · chủ repo: ${m.owner || 'tất cả'}`; }).catch(() => {});
  await loadServices();
}

async function loadServices() {
  servicesCache = await api('services');
  renderServices();
  refreshStats();
}

function renderServices() {
  const only = $('#onlySupported')?.checked;
  const f = ($('#filter')?.value || '').toLowerCase();
  renderRequests();
  const list = servicesCache.filter((s) => !['pending', 'changes', 'rejected'].includes(s.request_status))
    .filter((s) => (!only || s.supported) && (!f || `${s.id} ${s.repo} ${s.requester?.org || ''}`.toLowerCase().includes(f)));
  if (!list.length) {
    $('#svc').innerHTML = `<div class="empty">Chưa có service nào. Bấm “Quét lại repo”.</div>`;
    return;
  }
  $('#svc').innerHTML = `<table>
    <thead><tr><th>Bật</th><th>Service</th><th>Ngôn ngữ / framework / log</th><th>Khóa</th><th>Log 24h</th><th>Log gần nhất</th><th></th></tr></thead>
    <tbody>${list.map((s) => `
      <tr class="${s.missing || !s.supported ? 'dim' : ''}">
        <td><label class="switch" title="${s.supported ? '' : 'Chưa có SDK cho ngôn ngữ này'}">
          <input type="checkbox" data-toggle="${esc(s.id)}" ${s.enabled ? 'checked' : ''} ${s.supported || s.enabled ? '' : 'disabled'}><span></span></label></td>
        <td><b>${esc(s.name)}</b>
          ${s.missing ? '<span class="tag warn">không còn thấy</span>' : ''}${s.source === 'manual' ? '<span class="tag">thêm tay</span>' : ''}
          ${s.request_status ? '<span class="tag">qua form</span>' : ''}
          <div class="muted small">${s.requester ? `${esc(s.requester.org)} · ${esc(s.requester.contact)}` : esc(s.repo || '')}${s.path ? ` · <span class="mono">${esc(s.path)}</span>` : ''}</div></td>
        <td><span class="tag">${esc(s.language)}</span><span class="tag">${esc(s.framework)}</span>${s.logging_lib ? `<span class="tag">${esc(s.logging_lib)}</span>` : ''}
          ${s.supported ? '' : '<div class="muted small">chưa có SDK</div>'}</td>
        <td class="small">${s.keys.length ? s.keys.map((k) => `<div><span class="mono">${esc(k.prefix)}…</span> <span class="muted">${k.last_used_at ? `dùng ${ago(k.last_used_at)}` : 'chưa dùng'}</span></div>`).join('') : '<span class="muted">—</span>'}</td>
        <td>${s.logs_24h}${s.errors_24h ? ` <span class="num-err">(${s.errors_24h} lỗi)</span>` : ''}</td>
        <td class="small">${ago(s.last_log_at)}${s.sdk_info?.version ? `<div class="muted">sdk ${esc(s.sdk_info.name || '')} ${esc(s.sdk_info.version)}</div>` : ''}</td>
        <td><button class="small" data-config="${esc(s.id)}">Tích hợp</button>
          <button class="small" data-logs="${esc(s.id)}">Log</button></td>
      </tr>`).join('')}</tbody></table>`;

  for (const el of document.querySelectorAll('[data-toggle]')) {
    el.onchange = async () => {
      const id = el.dataset.toggle;
      try {
        const r = await api(`services/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled: el.checked } });
        toast(el.checked ? `Đã bật ${id}` : `Đã tắt ${id} — log gửi tới sẽ bị từ chối`);
        await loadServices();
        if (r.newKey) showIntegration(id, r.newKey, r.snippet);
      } catch (e) { toast(e.message); el.checked = !el.checked; }
    };
  }
  for (const el of document.querySelectorAll('[data-config]')) el.onclick = () => showIntegration(el.dataset.config);
  for (const el of document.querySelectorAll('[data-logs]')) el.onclick = () => { location.hash = `#/logs?service=${encodeURIComponent(el.dataset.logs)}`; };
}

// Yêu cầu đăng ký qua form: Duyệt = bật + cấp khóa (bên kia lấy khóa ở trang theo dõi của họ).
function renderRequests() {
  const reqs = servicesCache.filter((s) => ['pending', 'changes'].includes(s.request_status));
  if (!reqs.length) { $('#req').innerHTML = ''; return; }
  $('#req').innerHTML = `<h3 class="sec">Yêu cầu đăng ký (${reqs.length})</h3><table style="margin-bottom:18px">
    <thead><tr><th>Service</th><th>Bên đăng ký</th><th>Ngôn ngữ / framework / log</th><th>Gửi log</th><th>Gửi lúc</th><th></th></tr></thead>
    <tbody>${reqs.map((s) => {
      const r = s.request || {};
      const q = s.requester || {};
      return `<tr>
        <td><b>${esc(s.name)}</b>${r.description ? `<div class="muted small">${esc(r.description)}</div>` : ''}${r.host ? `<div class="muted small">máy: ${esc(r.host)}</div>` : ''}</td>
        <td>${esc(q.org)}<div class="muted small">${esc(q.contact)}${q.contact_info ? ` · ${esc(q.contact_info)}` : ''}</div></td>
        <td><span class="tag">${esc(r.language)}</span>${r.framework ? `<span class="tag">${esc(r.framework)}</span>` : ''}${r.logging_lib ? `<span class="tag">${esc(r.logging_lib)}</span>` : ''}</td>
        <td class="small">${esc(r.environment)} · ≥ ${esc(r.level)} · ${r.mode === 'exclusive' ? 'chỉ Logger' : 'song song'}${r.volume_per_day ? `<div class="muted">~${esc(r.volume_per_day)} dòng/ngày</div>` : ''}</td>
        <td class="small">${ago(s.requested_at)}${s.request_status === 'changes' ? `<div class="tag warn">chờ bên kia sửa</div><div class="muted">${esc(s.review_note || '')}</div>` : ''}</td>
        <td style="white-space:nowrap">
          <button class="small primary" data-review="approve" data-id="${esc(s.id)}">Duyệt</button>
          <button class="small" data-review="changes" data-id="${esc(s.id)}">Cần sửa</button>
          <button class="small danger" data-review="reject" data-id="${esc(s.id)}">Từ chối</button></td></tr>`;
    }).join('')}</tbody></table>`;
  for (const b of document.querySelectorAll('[data-review]')) {
    b.onclick = async () => {
      const action = b.dataset.review;
      let note = '';
      if (action !== 'approve') {
        note = prompt(action === 'changes' ? 'Cần bên kia sửa gì?' : 'Lý do từ chối (bên kia sẽ thấy):') ?? null;
        if (note === null) return;
      }
      try {
        await api(`services/${encodeURIComponent(b.dataset.id)}/review`, { method: 'POST', body: { action, note } });
        toast(action === 'approve' ? 'Đã duyệt: khóa và hướng dẫn đã hiện trên trang theo dõi của bên kia' : 'Đã gửi phản hồi');
        await loadServices();
      } catch (e) { toast(e.message); }
    };
  }
}

async function showIntegration(id, newKey, snippet) {
  const s = servicesCache.find((x) => x.id === id);
  snippet = snippet || (await api(`services/${encodeURIComponent(id)}/snippet`));
  const keys = s?.keys || [];
  modal(`
    <h2>Tích hợp ${esc(id)}</h2>
    <div class="muted">${esc(s?.repo || '')} · ${esc(s?.language)} / ${esc(s?.framework)} / ${esc(s?.logging_lib)} · trạng thái: <b>${s?.enabled ? 'đang bật' : 'đang tắt'}</b></div>
    ${newKey ? `<div class="keybox"><b>Khóa mới — chỉ hiện một lần này.</b> Logger chỉ lưu hash; nếu mất thì tạo khóa mới.
      ${codeBlock(newKey.key)}</div>` : ''}

    <h3>Cách nhanh nhất: để CLI ghi thẳng vào .env của service</h3>
    ${codeBlock(snippet.cli)}
    <div class="muted small">${esc(snippet.cliNote)}</div>

    <h3>Hoặc chép tay vào ${esc(snippet.envFile)}</h3>
    ${codeBlock(snippet.env)}
    <div class="muted small">LOGGER_MODE=tee: output cũ (console/file) giữ nguyên và log được gửi thêm về Logger. exclusive: chỉ gửi về Logger
      (nếu Logger tắt hoặc không có khóa thì vẫn in ra như cũ).</div>

    <h3>${esc(snippet.activation.title)}</h3>
    ${codeBlock(snippet.activation.lines.join('\n'))}
    <div class="muted small">${esc(snippet.activation.note)}</div>

    <h3>Khóa đang active (${keys.length}/2)</h3>
    ${keys.length ? `<table><tbody>${keys.map((k) => `<tr><td class="mono">${esc(k.prefix)}…</td><td class="small">tạo ${fmtTime(k.created_at)}</td>
      <td class="small">${k.last_used_at ? `dùng lần cuối ${ago(k.last_used_at)}` : 'chưa dùng'}</td>
      <td><button class="small danger" data-revoke="${k.id}">Thu hồi</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">Chưa có khóa.</div>'}
    <div class="bar" style="margin-top:10px"><button id="newkey" ${keys.length >= 2 ? 'disabled' : ''}>Tạo khóa ${keys.length ? 'mới (xoay vòng)' : ''}</button>
      <span class="muted small">Xoay vòng: tạo khóa mới → deploy service với khóa mới → khi khóa cũ thôi “dùng lần cuối” thì thu hồi.</span></div>`);

  const nk = $('#newkey');
  if (nk) nk.onclick = async () => {
    try {
      const r = await api(`services/${encodeURIComponent(id)}/keys`, { method: 'POST' });
      await loadServices();
      showIntegration(id, r.newKey, r.snippet);
    } catch (e) { toast(e.message); }
  };
  for (const el of document.querySelectorAll('[data-revoke]')) {
    el.onclick = async () => {
      if (!confirm('Thu hồi khóa này? Service đang dùng nó sẽ không gửi log được nữa.')) return;
      try {
        await api(`keys/${el.dataset.revoke}`, { method: 'DELETE' });
        await loadServices();
        showIntegration(id);
      } catch (e) { toast(e.message); }
    };
  }
}

// ---------------------------------------------------------------- Logs
let liveTimer = null;

function hashParams() {
  const i = location.hash.indexOf('?');
  return new URLSearchParams(i >= 0 ? location.hash.slice(i + 1) : '');
}

async function viewLogs() {
  const p = hashParams();
  if (!servicesCache.length) servicesCache = await api('services').catch(() => []);
  const v = $('#view');
  const svcOpts = servicesCache.filter((s) => s.enabled || s.logs_24h || s.id === p.get('service'))
    .map((s) => `<option value="${esc(s.id)}" ${s.id === p.get('service') ? 'selected' : ''}>${esc(s.id)}</option>`).join('');
  v.innerHTML = `
    <div class="bar">
      <select id="f-service"><option value="">Mọi service</option>${svcOpts}</select>
      <select id="f-level">${LEVELS.map((l) => `<option value="${l}" ${l === (p.get('level') || 'debug') ? 'selected' : ''}>≥ ${l}</option>`).join('')}</select>
      <select id="f-range">${[['15m', '15 phút'], ['1h', '1 giờ'], ['24h', '24 giờ'], ['7d', '7 ngày'], ['30d', '30 ngày']]
        .map(([k, t]) => `<option value="${k}" ${k === (p.get('range') || '24h') ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <input id="f-q" class="grow" placeholder="Tìm trong nội dung, loại lỗi, logger…" value="${esc(p.get('q') || '')}">
      <input id="f-env" placeholder="environment" size="10" value="${esc(p.get('env') || '')}">
      <label class="small"><input type="checkbox" id="f-live"> Theo dõi trực tiếp</label>
    </div>
    ${p.get('request_id') ? `<div class="bar"><span class="tag">request_id = ${esc(p.get('request_id'))}</span><a href="#/logs">bỏ lọc</a></div>` : ''}
    ${p.get('fingerprint') ? `<div class="bar"><span class="tag">nhóm lỗi = ${esc(p.get('fingerprint'))}</span><a href="#/logs">bỏ lọc</a></div>` : ''}
    <div id="logs"></div>
    <div class="bar" style="margin-top:10px"><button id="more" class="hidden">Xem cũ hơn</button></div>`;

  const RANGE = { '15m': 9e5, '1h': 3.6e6, '24h': 8.64e7, '7d': 6.048e8, '30d': 2.592e9 };
  let rows = [];
  let next = null;

  const params = (extra = {}) => {
    const sp = new URLSearchParams();
    const val = (id) => $(id).value.trim();
    if (val('#f-service')) sp.set('service', val('#f-service'));
    sp.set('level', val('#f-level'));
    if (val('#f-q')) sp.set('q', val('#f-q'));
    if (val('#f-env')) sp.set('env', val('#f-env'));
    for (const k of ['request_id', 'fingerprint']) if (p.get(k)) sp.set(k, p.get(k));
    sp.set('from', new Date(Date.now() - RANGE[val('#f-range')]).toISOString());
    for (const [k, x] of Object.entries(extra)) sp.set(k, x);
    return sp;
  };

  const render = () => {
    if (!rows.length) { $('#logs').innerHTML = '<div class="empty">Không có log nào khớp bộ lọc.</div>'; return; }
    $('#logs').innerHTML = `<table><thead><tr><th style="width:150px">Thời gian</th><th style="width:60px">Mức</th><th style="width:200px">Service</th><th>Nội dung</th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr class="clickable" data-i="${i}">
        <td class="small mono">${fmtTime(r.ts)}</td><td><span class="lvl ${r.level}">${r.level}</span></td>
        <td class="small">${esc(r.service_id)}${r.environment ? ` <span class="muted">${esc(r.environment)}</span>` : ''}</td>
        <td><div class="msg mono">${r.http_method ? `<span class="muted">${esc(r.http_method)} ${esc(r.http_path || '')} ${r.http_status || ''}</span> ` : ''}${r.exc_type ? `<b>${esc(r.exc_type)}</b> ` : ''}${esc(r.message)}</div>
          ${r.logger ? `<div class="muted small">${esc(r.logger)}</div>` : ''}</td></tr>`).join('')}</tbody></table>`;
    for (const tr of document.querySelectorAll('tr[data-i]')) tr.onclick = () => showLog(rows[tr.dataset.i]);
  };

  const load = async (append = false) => {
    const sp = params(append && next ? next : {});
    const r = await api(`logs?${sp}`);
    rows = append ? rows.concat(r.rows) : r.rows;
    next = r.next;
    $('#more').classList.toggle('hidden', !next);
    render();
  };

  const syncHash = () => {
    const sp = new URLSearchParams();
    for (const [id, k] of [['#f-service', 'service'], ['#f-level', 'level'], ['#f-range', 'range'], ['#f-q', 'q'], ['#f-env', 'env']]) {
      if ($(id).value) sp.set(k, $(id).value);
    }
    history.replaceState(null, '', `#/logs?${sp}`);
  };

  for (const id of ['#f-service', '#f-level', '#f-range', '#f-env']) $(id).onchange = () => { syncHash(); load(); };
  let qt;
  $('#f-q').oninput = () => { clearTimeout(qt); qt = setTimeout(() => { syncHash(); load(); }, 300); };
  $('#more').onclick = () => load(true);
  $('#f-live').onchange = (e) => {
    clearInterval(liveTimer);
    if (e.target.checked) liveTimer = setInterval(() => load().catch(() => {}), 3000);
  };
  await load();
}

async function showLog(r) {
  const d = await api(`logs/${encodeURIComponent(r.service_id)}/${r.id}`);
  const kv = [
    ['Thời gian', fmtTime(d.ts)], ['Nhận lúc', fmtTime(d.received_at)], ['Mức', `<span class="lvl ${d.level}">${d.level}</span>`],
    ['Service', esc(d.service_id)], ['Environment', esc(d.environment)], ['Host', esc(d.host)], ['Logger', esc(d.logger)],
    ['HTTP', d.http_method ? esc(`${d.http_method} ${d.http_path || ''} ${d.http_route ? `(${d.http_route})` : ''} → ${d.http_status || '?'}`) : ''],
    ['Request ID', d.request_id ? `<a href="#/logs?request_id=${encodeURIComponent(d.request_id)}&level=trace">${esc(d.request_id)}</a>` : ''],
    ['Trace ID', esc(d.trace_id)], ['User', esc(d.user_ref)],
    ['Nhóm lỗi', d.fingerprint ? `<a href="#/logs?fingerprint=${d.fingerprint}&level=error&range=30d">${d.fingerprint}</a>` : ''],
    ['ID', `<span class="mono">${d.id}</span>`],
  ].filter(([, x]) => x);
  modal(`<h2><span class="lvl ${d.level}">${d.level}</span> ${esc(d.exc_type || d.logger || d.service_id)}</h2>
    <h3>Nội dung</h3><pre>${esc(d.message)}</pre>
    ${d.exc_message ? `<h3>Exception</h3><pre>${esc(`${d.exc_type || ''}: ${d.exc_message}`)}</pre>` : ''}
    ${d.stacktrace ? `<h3>Stacktrace</h3><pre>${esc(d.stacktrace)}</pre>` : ''}
    <h3>Thông tin</h3><dl class="kv">${kv.map(([k, x]) => `<dt>${k}</dt><dd>${x}</dd>`).join('')}</dl>
    ${d.attributes ? `<h3>Attributes</h3><pre>${esc(JSON.stringify(d.attributes, null, 2))}</pre>` : ''}`);
}

// ---------------------------------------------------------------- Groups
async function viewGroups() {
  const p = hashParams();
  const hours = p.get('hours') || '24';
  $('#view').innerHTML = `<div class="bar"><select id="g-hours">${[['1', '1 giờ'], ['24', '24 giờ'], ['168', '7 ngày'], ['720', '30 ngày']]
    .map(([k, t]) => `<option value="${k}" ${k === hours ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <span class="muted small">Lỗi (error/fatal) được gom theo fingerprint: loại lỗi + vài frame đầu của stacktrace, đã bỏ số dòng.</span></div><div id="groups"></div>`;
  $('#g-hours').onchange = (e) => { location.hash = `#/groups?hours=${e.target.value}`; };
  const rows = await api(`groups?hours=${hours}`);
  $('#groups').innerHTML = rows.length ? `<table><thead><tr><th>Lỗi</th><th>Service</th><th>Số lần</th><th>Lần đầu</th><th>Lần cuối</th></tr></thead>
    <tbody>${rows.map((g) => `<tr class="clickable" data-fp="${g.fingerprint}">
      <td><span class="lvl ${LEVEL_NUM[g.max_level]}">${LEVEL_NUM[g.max_level]}</span> <b>${esc(g.exc_type || '')}</b> <span class="mono">${esc(g.message)}</span></td>
      <td class="small">${esc(g.service_id)}</td><td><b>${g.count}</b></td>
      <td class="small">${ago(g.first_seen)}</td><td class="small">${ago(g.last_seen)}</td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">Không có lỗi nào trong khoảng này.</div>';
  for (const tr of document.querySelectorAll('tr[data-fp]')) {
    tr.onclick = () => { location.hash = `#/logs?fingerprint=${tr.dataset.fp}&level=error&range=30d`; };
  }
}

// ---------------------------------------------------------------- Router
async function route() {
  clearInterval(liveTimer);
  const tab = (location.hash.match(/^#\/(\w+)/) || [, 'services'])[1];
  for (const a of document.querySelectorAll('nav a')) a.classList.toggle('active', a.dataset.tab === tab);
  try {
    await ({ services: viewServices, logs: viewLogs, groups: viewGroups }[tab] || viewServices)();
  } catch (e) {
    $('#view').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', route);
route();
refreshStats();
setInterval(refreshStats, 30000);
