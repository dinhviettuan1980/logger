// Form đăng ký. Có mã trong #… thì là sửa lại yêu cầu đã gửi.
const $ = (s) => document.querySelector(s);
const FW = {
  node: ['express', 'fastify', 'nestjs', 'koa', 'khác'],
  python: ['fastapi', 'flask', 'django', 'khác'],
  java: ['spring-boot', 'quarkus', 'khác'],
  go: ['net/http', 'gin', 'khác'],
  other: ['khác'],
};
const LIB = {
  node: ['console', 'pino', 'winston', 'nest-logger', 'khác'],
  python: ['logging', 'loguru', 'khác'],
  java: ['logback', 'log4j2', 'khác'],
  go: ['log', 'zap', 'zerolog', 'khác'],
  other: ['khác'],
};
const FIELDS = ['org', 'contact', 'contact_info', 'service_name', 'description', 'language', 'framework', 'logging_lib', 'host', 'environment', 'level', 'mode', 'volume_per_day'];
const token = location.hash.slice(1);

const fill = (sel, list) => { sel.innerHTML = ['', ...list].map((v) => `<option value="${v}">${v || '— chọn —'}</option>`).join(''); };
function onLang() {
  const l = $('#language').value;
  fill($('#framework'), FW[l] || []);
  fill($('#logging_lib'), LIB[l] || []);
}
$('#language').addEventListener('change', onLang);
onLang();

async function loadExisting() {
  const r = await fetch('api/v1/registration', { headers: { 'x-track-token': token } });
  if (!r.ok) return;
  const d = await r.json();
  if (!['pending', 'changes'].includes(d.status)) { location.replace(`track.html#${token}`); return; }
  for (const k of FIELDS) {
    const el = $(`#${k}`);
    if (!el || d.request[k] === undefined) continue;
    el.value = d.request[k];
    if (k === 'language') onLang();
  }
  $('h1').textContent = 'Sửa yêu cầu đăng ký';
  $('#submit').textContent = 'Gửi lại';
}
if (token) loadExisting();

$('#f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(FIELDS.map((k) => [k, $(`#${k}`).value]));
  const err = $('#err');
  err.classList.add('hidden');
  $('#submit').disabled = true;
  try {
    const r = await fetch(token ? 'api/v1/registration' : 'api/v1/registrations', {
      method: token ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { 'x-track-token': token } : {}) },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.message || `Lỗi ${r.status}`);
    location.href = `track.html#${token || d.token}`;
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove('hidden');
    $('#submit').disabled = false;
  }
});
