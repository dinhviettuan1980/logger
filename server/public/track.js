// Trang theo dõi một yêu cầu. Mã nằm sau dấu # (không gửi lên server khi tải trang, không vào log truy cập).
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const token = location.hash.slice(1);
let key = null; // khóa vừa lấy (chỉ giữ trong trang này)
let keyKit = null; // gói đã điền khóa
let timer = null;

const STATUS = {
  pending: ['Chờ duyệt', 'Quản trị Logger sẽ xem yêu cầu. Giữ lại link trang này: mọi thông tin tiếp theo sẽ hiện ở đây.'],
  changes: ['Cần sửa', 'Quản trị Logger cần bạn sửa lại một số thông tin (xem ghi chú).'],
  rejected: ['Bị từ chối', ''],
  approved: ['Đã duyệt', 'Làm theo các bước dưới đây. Trang tự chuyển sang "Đã kết nối" khi Logger nhận được log đầu tiên.'],
};

function toast(m) {
  const t = $('#toast');
  t.textContent = m;
  t.classList.remove('hidden');
  setTimeout(() => t.classList.add('hidden'), 2500);
}
const code = (text) => (text ? `<div class="copywrap"><pre>${esc(text)}</pre><button class="small" data-copy>Copy</button></div>` : '');

async function api(path, opts = {}) {
  const r = await fetch(`api/v1/${path}`, { ...opts, headers: { 'x-track-token': token, ...(opts.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.message || `Lỗi ${r.status}`);
  return d;
}

function render(d) {
  const [label, desc] = d.connected ? ['Đã kết nối', `Logger đã nhận log từ service này (lần gần nhất: ${new Date(d.last_log_at).toLocaleString('vi-VN')}).`] : STATUS[d.status] || [d.status, ''];
  const r = d.request || {};
  const kit = key && keyKit ? keyKit : d.kit;
  $('#view').innerHTML = `
    <h1>${esc(r.service_name || d.name)}</h1>
    <div class="status st-${d.connected ? 'connected' : esc(d.status)}">${esc(label)}</div>
    <p>${esc(desc)}</p>
    ${d.review_note ? `<div class="note"><b>Ghi chú của quản trị:</b> ${esc(d.review_note)}</div>` : ''}
    ${['pending', 'changes'].includes(d.status) ? `<p><a class="btn" href="register.html#${esc(token)}">Sửa yêu cầu</a></p>` : ''}
    ${d.status === 'approved' ? `
      <h2>Khóa của service</h2>
      ${key ? `<div class="keybox"><b>Khóa chỉ hiện lần này.</b> Đã điền sẵn vào bước 2 bên dưới; hãy làm xong các bước trước khi đóng trang.${code(key)}</div>`
        : d.key?.available ? `<p><button class="primary big" id="reveal">Hiện khóa</button> <span class="muted small">Khóa chỉ hiện một lần; lần sau mở trang sẽ không còn.</span></p>`
          : `<p class="muted">Khóa đã được lấy ${d.key?.revealed_at ? `lúc ${esc(new Date(d.key.revealed_at).toLocaleString('vi-VN'))}` : ''}. Nếu mất, liên hệ quản trị Logger để cấp khóa mới.</p>`}
      <h2>Các bước tích hợp</h2>
      ${kit.frameworkNote ? `<p class="muted">${esc(kit.frameworkNote)}</p>` : ''}
      <ol class="steps">${kit.steps.map((s) => `<li><b>${esc(s.title)}</b>${code(s.code)}${s.note ? `<div class="muted small">${esc(s.note)}</div>` : ''}</li>`).join('')}</ol>` : ''}
    <h2>Thông tin đã đăng ký</h2>
    <dl class="kv">${[
      ['Đơn vị', r.org], ['Người phụ trách', r.contact], ['Liên lạc', r.contact_info], ['Mô tả', r.description],
      ['Ngôn ngữ / framework', [r.language, r.framework, r.logging_lib].filter(Boolean).join(' · ')], ['Máy chạy', r.host],
      ['Môi trường', r.environment], ['Mức / chế độ', `${r.level || ''} · ${r.mode === 'exclusive' ? 'chỉ gửi về Logger' : 'song song'}`],
      ['Số dòng/ngày', r.volume_per_day], ['Gửi lúc', d.requested_at && new Date(d.requested_at).toLocaleString('vi-VN')],
    ].filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <p class="muted small">Lưu lại địa chỉ trang này: đây là cách duy nhất để xem trạng thái và lấy khóa.</p>`;

  const btn = $('#reveal');
  if (btn) btn.onclick = async () => {
    btn.disabled = true;
    try {
      const k = await api('registration/key', { method: 'POST' });
      key = k.key;
      keyKit = k.kit;
      render(d);
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) navigator.clipboard.writeText(b.parentElement.querySelector('pre').innerText).then(() => toast('Đã copy'));
});

async function load() {
  if (!token) { $('#view').innerHTML = '<h1>Thiếu mã theo dõi</h1><p><a href="register.html">Gửi đăng ký mới</a></p>'; return; }
  try {
    const d = await api('registration');
    render(d); // khóa đã lấy vẫn nằm trong biến của trang nên làm mới không làm mất
    clearTimeout(timer);
    if (!d.connected && ['pending', 'approved'].includes(d.status)) timer = setTimeout(load, 10000);
  } catch (e) {
    $('#view').innerHTML = `<h1>Không mở được yêu cầu</h1><p>${esc(e.message)}</p>`;
  }
}
load();
