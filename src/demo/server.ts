/**
 * Local server for the synthetic test sites in sample-data/demo-site:
 *   DemoShop  – login.html, dashboard.html, products.html
 *   ClinicBook – book.html (appointment booking form)
 *
 * The served "version" can be any variant from variants.ts:
 *   v1                     – original UI
 *   v2                     – demo UI change (folder sample-data/demo-site/v2)
 *   ui-* / defect-*        – v1 with small text patches (evaluation scenarios)
 *
 * Switch at runtime with GET /__version?set=<name>, so the same URLs keep
 * working (as in a real application after a new deployment).
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT } from '../core/env.js';
import { VARIANTS, variantByName } from './variants.js';

const SITE_ROOT = path.join(PROJECT_ROOT, 'sample-data', 'demo-site');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
};

export interface DemoServer {
  url: string;
  port: number;
  setVersion(v: string): void;
  getVersion(): string;
  close(): Promise<void>;
}

async function exists(p: string) {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Fails fast if a patch no longer matches the v1 files (keeps scenarios honest). */
export async function verifyVariants(): Promise<string[]> {
  const problems: string[] = [];
  for (const v of VARIANTS) {
    for (const p of v.patches) {
      const text = await readFile(path.join(SITE_ROOT, 'v1', p.file), 'utf8').catch(() => '');
      if (!text.includes(p.find)) problems.push(`${v.name}: patch for ${p.file} does not match`);
    }
  }
  return problems;
}

async function serveFile(version: string, rel: string): Promise<Buffer | null> {
  const variant = variantByName(version) ?? variantByName('v1')!;
  if (variant.folder) {
    const f = path.join(SITE_ROOT, variant.folder, rel);
    if (await exists(f)) return readFile(f);
  }
  const base = path.join(SITE_ROOT, 'v1', rel);
  if (!(await exists(base))) return null;
  const patches = variant.patches.filter((p) => p.file === rel);
  if (!patches.length) return readFile(base);
  let text = await readFile(base, 'utf8');
  for (const p of patches) text = text.replace(p.find, p.replace);
  return Buffer.from(text, 'utf8');
}

export function startDemoServer(port = 4173, initialVersion = 'v1'): Promise<DemoServer> {
  let version = initialVersion;
  const setVersion = (v: string) => {
    if (!variantByName(v)) throw new Error(`Unknown site version "${v}"`);
    version = v;
  };
  setVersion(initialVersion);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://localhost:${port}`);
    if (reqUrl.pathname === '/__version') {
      const set = reqUrl.searchParams.get('set');
      try {
        if (set) setVersion(set);
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e) }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify({ version, available: VARIANTS.map((v) => v.name) }));
      return;
    }
    const rel = path.normalize(decodeURIComponent(reqUrl.pathname)).replace(/^([/\\])+/, '') || 'index.html';
    if (rel.includes('..')) {
      res.writeHead(400).end('bad path');
      return;
    }
    const data = await serveFile(version, rel.split(path.sep).join('/'));
    if (!data) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(rel)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () =>
      resolve({
        url: `http://localhost:${port}`,
        port,
        setVersion,
        getVersion: () => version,
        close: () => new Promise((r) => server.close(() => r())),
      }),
    );
  });
}

/**
 * Start DemoShop, or – if one is already running on that port (for example
 * inside the desktop app) – control the running one over HTTP instead of failing.
 */
export async function startOrConnectDemoServer(port = 4173, initialVersion = 'v1'): Promise<DemoServer & { reused: boolean }> {
  try {
    return { ...(await startDemoServer(port, initialVersion)), reused: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    const url = `http://localhost:${port}`;
    const call = async (v?: string) => {
      const res = await fetch(`${url}/__version${v ? `?set=${encodeURIComponent(v)}` : ''}`);
      if (!res.ok) throw new Error(`Port ${port} is in use by something that is not DemoShop`);
      return ((await res.json()) as { version: string }).version;
    };
    let version = await call(initialVersion);
    return {
      url,
      port,
      reused: true,
      setVersion: (v: string) => {
        version = v;
        void call(v);
      },
      getVersion: () => version,
      close: async () => {
        await call('v1').catch(() => undefined); // leave the shared site in its original state
      },
    };
  }
}

// CLI: npm run demo:site [-- --port 4173 --version v2]
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : undefined;
  };
  const port = Number(arg('port') ?? 4173);
  const v = arg('version') ?? 'v1';
  const problems = await verifyVariants();
  if (problems.length) console.warn('Variant problems:\n' + problems.join('\n'));
  startDemoServer(port, v).then((s) => {
    console.log(`Test sites (${v}) running:`);
    console.log(`  DemoShop   ${s.url}/login.html`);
    console.log(`  ClinicBook ${s.url}/book.html`);
    console.log(`Switch version: ${s.url}/__version?set=<name>  (${VARIANTS.map((x) => x.name).join(', ')})`);
  });
}
