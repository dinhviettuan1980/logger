// Quét các thư mục gốc, tìm repo git của chủ sở hữu GitHub đã cấu hình,
// rồi tìm các backend service bên trong (Node, Python, Java, Go).
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'venv', '.venv', 'env', '__pycache__',
  'android', 'ios', 'Library', 'Applications', 'Pictures', 'Music', 'Movies', 'Public', 'vendor', 'Pods',
]);
const REPO_DEPTH = 4; // độ sâu tìm repo dưới mỗi gốc
const MANIFEST_DEPTH = 3; // độ sâu tìm manifest trong một repo

const NODE_FRAMEWORKS = [
  ['@nestjs/core', 'nestjs'], ['fastify', 'fastify'], ['express', 'express'], ['koa', 'koa'],
  ['hono', 'hono'], ['@hapi/hapi', 'hapi'], ['socket.io', 'socket.io'], ['ws', 'ws'],
];
const NODE_LOGGERS = [['pino', 'pino'], ['winston', 'winston'], ['bunyan', 'bunyan'], ['log4js', 'log4js']];
const PY_FRAMEWORKS = ['fastapi', 'flask', 'django', 'aiohttp', 'starlette', 'tornado', 'sanic'];

function readJson(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}
function readText(f) {
  try { return fs.readFileSync(f, 'utf8'); } catch { return ''; }
}
function subdirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name) && !/node_modules/i.test(d.name))
      .map((d) => path.join(dir, d.name));
  } catch { return []; }
}

export function originUrl(repoDir) {
  const cfg = readText(path.join(repoDir, '.git', 'config'));
  const m = cfg.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/);
  return m ? m[1] : null;
}

/** "git@github.com:owner/name.git" | "https://github.com/owner/name(.git)" | "git@github-alias:owner/name.git" → { owner, name } */
export function parseGithub(url) {
  // Chấp nhận cả host alias SSH kiểu "git@github-kinhdichapi:owner/name.git" (khai báo trong ~/.ssh/config).
  const m = url && url.match(/github(?:\.com|-[\w.-]+)?[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1], name: m[2] } : null;
}

const SELF_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const isSelf = (dir) => path.resolve(dir) === SELF_DIR;

export function findRepos(root, owner) {
  const repos = [];
  const walk = (dir, depth) => {
    if (fs.existsSync(path.join(dir, '.git'))) {
      const gh = parseGithub(originUrl(dir));
      const mine = gh && (!owner || gh.owner.toLowerCase() === owner.toLowerCase());
      // Bỏ chính repo logger: logger không tự gửi log cho mình (tránh vòng lặp).
      if (mine && !isSelf(dir)) repos.push({ dir, ...gh });
      return; // không tìm repo lồng trong repo
    }
    if (depth >= REPO_DEPTH) return;
    for (const d of subdirs(dir)) walk(d, depth + 1);
  };
  walk(root, 0);
  return repos;
}

function detectNode(dir) {
  const pkg = readJson(path.join(dir, 'package.json'));
  if (!pkg) return null;
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const prod = pkg.dependencies || {};
  if (prod['react-native'] || prod.expo || deps.electron) return null; // app di động / desktop
  const fw = NODE_FRAMEWORKS.find(([d]) => prod[d]);
  if (!fw) return null;
  let logging = (NODE_LOGGERS.find(([d]) => deps[d]) || [])[1];
  if (!logging) logging = fw[1] === 'fastify' ? 'pino' : fw[1] === 'nestjs' ? 'nest-logger' : 'console';
  if (fw[1] === 'nestjs' && prod.fastify && !deps.pino) logging = 'nest-logger';
  return { language: 'node', framework: fw[1], logging_lib: logging, supported: true, start: pkg.scripts?.start || null, pkgName: pkg.name };
}

function detectPython(dir) {
  const text = ['requirements.txt', 'pyproject.toml', 'setup.py', 'Pipfile']
    .map((f) => readText(path.join(dir, f)).toLowerCase())
    .join('\n');
  if (!text.trim()) return null;
  const fw = PY_FRAMEWORKS.find((f) => new RegExp(`(^|[\\s"'\\[])${f}([\\s=<>~!\\[;"',]|$)`, 'm').test(text));
  if (!fw) return null;
  return { language: 'python', framework: fw, logging_lib: /loguru/.test(text) ? 'loguru' : 'logging', supported: true, start: null };
}

function detectJava(dir) {
  const text = ['pom.xml', 'build.gradle', 'build.gradle.kts'].map((f) => readText(path.join(dir, f))).join('\n');
  if (!text.trim() || /com\.android\.(application|library)/.test(text)) return null;
  const fw = /spring-boot/.test(text) ? 'spring-boot' : /quarkus/.test(text) ? 'quarkus' : /micronaut/.test(text) ? 'micronaut' : null;
  if (!fw) return null;
  const logging = /log4j-core|spring-boot-starter-log4j2/.test(text) ? 'log4j2' : fw === 'quarkus' ? 'jboss-logging' : 'logback';
  return { language: 'java', framework: fw, logging_lib: logging, supported: false, start: null };
}

function detectGo(dir) {
  if (!fs.existsSync(path.join(dir, 'go.mod'))) return null;
  const goFiles = [dir, ...subdirs(dir)].flatMap((d) => {
    try { return fs.readdirSync(d).filter((f) => f.endsWith('.go')).map((f) => path.join(d, f)); } catch { return []; }
  });
  if (!goFiles.some((f) => /ListenAndServe|gin\.Default|echo\.New|fiber\.New/.test(readText(f)))) return null;
  return { language: 'go', framework: 'net/http', logging_lib: 'log', supported: false, start: null };
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Trả về danh sách service phát hiện được trong một repo. */
export function scanRepo(repo) {
  const found = [];
  const walk = (dir, depth) => {
    const det = detectNode(dir) || detectPython(dir) || detectJava(dir) || detectGo(dir);
    if (det) {
      const rel = path.relative(repo.dir, dir);
      const name = slug(rel ? `${repo.name}-${rel}` : repo.name);
      found.push({
        id: name,
        name,
        repo: `${repo.owner}/${repo.name}`,
        path: dir,
        rel_path: rel || '.',
        ...det,
      });
    }
    if (depth >= MANIFEST_DEPTH) return;
    for (const d of subdirs(dir)) walk(d, depth + 1);
  };
  walk(repo.dir, 0);
  return found;
}

export function scan({ roots, owner }) {
  const services = [];
  const seenDirs = new Set();
  for (const root of roots) {
    for (const repo of findRepos(root, owner)) {
      for (const s of scanRepo(repo)) {
        if (seenDirs.has(s.path)) continue;
        seenDirs.add(s.path);
        services.push(s);
      }
    }
  }
  // Tên trùng (hai bản clone khác nhau của cùng repo): thêm hậu tố.
  const count = new Map();
  for (const s of services) {
    const n = (count.get(s.id) || 0) + 1;
    count.set(s.id, n);
    if (n > 1) s.id = s.name = `${s.id}-${n}`;
  }
  return services;
}
