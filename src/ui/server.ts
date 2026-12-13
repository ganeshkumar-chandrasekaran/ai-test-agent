/**
 * Local agent server used by the desktop UI.
 *
 * The Electron window (desktop/main.cjs) loads this server's page. The same UI
 * can be opened in a normal browser with `npm run ui` (useful when Electron is
 * not installed). The server only listens on 127.0.0.1.
 *
 *   GET  /                         desktop UI
 *   GET  /api/samples              sample test-case files
 *   POST /api/upload               {name, base64} -> saved under output/uploads
 *   POST /api/import               {file} -> validation result (Phase 1, no browser)
 *   POST /api/run                  {file, frameworks, provider, maxRepairs, aiReview, simulateUiChange, only}
 *   GET  /api/events/:runId        Server-Sent Events with pipeline progress
 *   GET  /api/runs/:runId          final result (summary, outcomes, plans)
 *   GET  /api/demo/status | /api/demo/start?version=v1 | /api/demo/version?set=v2 | /api/demo/stop
 *   GET  /api/configs               sample app config files (step 0)
 *   POST /api/upload-config        {name, base64} -> saved under output/uploads/configs
 *   POST /api/author               {config, request, provider} -> AI writes test cases to an Excel (step 0)
 *   GET  /api/author-events/:id    Server-Sent Events with authoring progress
 *   GET  /api/author/:id           authoring result (generated file id, cases, issues, review notes)
 *   GET  /files/<path>             files inside output/ (reports, scripts, generated Excel)
 */
import http from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT, loadEnv } from '../core/env.js';
import { importTestCases } from '../core/validator.js';
import { runPipeline, type PipelineEvent, type PipelineResult } from '../pipeline.js';
import { startDemoServer, type DemoServer } from '../demo/server.js';
import { variantByName } from '../demo/variants.js';
import { cypressAvailable } from '../run/runner.js';
import { loadAppConfig } from '../author/config.js';
import { authorTestCases } from '../author/author.js';
import { createProviderFromEnv } from '../ai/provider.js';
import type { Framework } from '../core/types.js';
import type { ProviderName } from '../ai/provider.js';

const UI_DIR = path.join(PROJECT_ROOT, 'desktop', 'ui');
const OUTPUT = path.join(PROJECT_ROOT, 'output');
const SAMPLES = path.join(PROJECT_ROOT, 'sample-data', 'testcases');
const SAMPLE_CONFIGS = path.join(PROJECT_ROOT, 'sample-data', 'configs');
const GENERATED = path.join(OUTPUT, 'generated');
const CONFIG_UPLOADS = path.join(OUTPUT, 'uploads', 'configs');
const TYPES: Record<string, string> = { '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ts': 'text/plain; charset=utf-8', '.csv': 'text/csv', '.png': 'image/png', '.md': 'text/plain; charset=utf-8', '.zip': 'application/zip' };

interface RunState {
  events: PipelineEvent[];
  listeners: Set<http.ServerResponse>;
  done: boolean;
  result?: PipelineResult;
  error?: string;
}
const runs = new Map<string, RunState>();
let demo: DemoServer | null = null;

const send = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function body(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

/** Only allow files inside the given root (no ../ escapes). */
function inside(root: string, rel: string): string | null {
  const p = path.resolve(root, rel);
  return p === root || p.startsWith(root + path.sep) ? p : null;
}

/** "sample:Login_TestCases.xlsx" or "upload:<saved name>" -> absolute path */
function resolveInput(id: string): string | null {
  if (id.startsWith('sample:')) return inside(SAMPLES, path.basename(id.slice('sample:'.length)));
  if (id.startsWith('upload:')) return inside(path.join(OUTPUT, 'uploads'), path.basename(id.slice('upload:'.length)));
  if (id.startsWith('generated:')) return inside(GENERATED, path.basename(id.slice('generated:'.length)));
  return null;
}

/** "sample:demoshop.config.json" or "upload:<saved name>" -> absolute config path */
function resolveConfig(id: string): string | null {
  if (id.startsWith('sample:')) return inside(SAMPLE_CONFIGS, path.basename(id.slice('sample:'.length)));
  if (id.startsWith('upload:')) return inside(CONFIG_UPLOADS, path.basename(id.slice('upload:'.length)));
  return null;
}

interface AuthorState {
  events: { level: string; message: string }[];
  listeners: Set<http.ServerResponse>;
  done: boolean;
  result?: unknown;
  error?: string;
}
const authorRuns = new Map<string, AuthorState>();

function serialiseResult(r: PipelineResult) {
  return {
    runDir: path.relative(OUTPUT, r.runDir),
    summary: r.summary,
    reportUrl: r.reportHtml ? `/files/${path.relative(OUTPUT, r.reportHtml).split(path.sep).join('/')}` : null,
    outcomes: r.outcomes.map((o) => ({ ...o, script_url: `/files/${path.relative(OUTPUT, path.join(r.runDir, o.script_path)).split(path.sep).join('/')}` })),
    plans: Object.fromEntries(r.plans),
    issues: r.importResult.issues,
  };
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const p = url.pathname;

  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'content-type': TYPES['.html'] });
    return res.end(await readFile(path.join(UI_DIR, 'index.html')));
  }

  if (p === '/api/info') {
    const env = loadEnv();
    return send(res, 200, {
      cypressInstalled: cypressAvailable(),
      envFile: env.file ? path.basename(env.file) : null,
      defaultProvider: env.values.AI_PROVIDER ?? 'rule-based',
      defaultGeneration: env.values.GENERATION_MODE ?? 'ai',
      providersConfigured: { anthropic: !!env.values.ANTHROPIC_API_KEY, openai: !!env.values.OPENAI_API_KEY, ollama: true, 'rule-based': true },
    });
  }

  if (p === '/api/samples') {
    const files = (await readdir(SAMPLES)).filter((f) => /\.(xlsx|csv)$/i.test(f));
    return send(res, 200, files.map((f) => ({ id: `sample:${f}`, name: f })));
  }

  if (p === '/api/upload' && req.method === 'POST') {
    const { name, base64 } = await body(req);
    if (!/\.(xlsx|csv)$/i.test(name ?? '')) return send(res, 400, { error: 'Only .xlsx and .csv files are supported' });
    const dir = path.join(OUTPUT, 'uploads');
    await mkdir(dir, { recursive: true });
    const safe = `${Date.now()}-${path.basename(name).replace(/[^\w.\- ]/g, '_')}`;
    await writeFile(path.join(dir, safe), Buffer.from(base64, 'base64'));
    return send(res, 200, { id: `upload:${safe}`, name });
  }

  if (p === '/api/import' && req.method === 'POST') {
    const { file } = await body(req);
    const input = resolveInput(file ?? '');
    if (!input) return send(res, 400, { error: 'Unknown file' });
    try {
      return send(res, 200, await importTestCases(input));
    } catch (e) {
      return send(res, 400, { error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (p === '/api/run' && req.method === 'POST') {
    const b = await body(req);
    const input = resolveInput(b.file ?? '');
    if (!input) return send(res, 400, { error: 'Unknown file' });
    const runId = Date.now().toString(36);
    const state: RunState = { events: [], listeners: new Set(), done: false };
    runs.set(runId, state);
    const push = (e: PipelineEvent | { stage: 'end'; level: 'done'; message: string }) => {
      if (e.stage !== 'end') state.events.push(e as PipelineEvent);
      for (const l of state.listeners) l.write(`data: ${JSON.stringify(e)}\n\n`);
    };
    runPipeline({
      input,
      frameworks: (b.frameworks as Framework[])?.length ? b.frameworks : ['playwright'],
      provider: (b.provider ?? 'rule-based') as ProviderName,
      maxRepairAttempts: Number(b.maxRepairs ?? 2),
      aiReview: b.aiReview === undefined ? undefined : !!b.aiReview,
      generation: b.generation === 'template' ? 'template' : 'ai',
      only: b.only?.length ? b.only : undefined,
      stopAfter: b.stopAfter || undefined,
      onEvent: push,
      beforeRun: () => {
        if (b.simulateUiChange && demo) {
          demo.setVersion('v2');
          push({ stage: 'run', level: 'warn', message: 'Demo: DemoShop v2 deployed before running (login button renamed, error text changed)' });
        }
      },
    })
      .then((r) => (state.result = r))
      .catch((e) => {
        state.error = e instanceof Error ? e.message : String(e);
        push({ stage: 'report', level: 'error', message: `Run failed: ${state.error}` });
      })
      .finally(() => {
        state.done = true;
        push({ stage: 'end', level: 'done', message: 'finished' });
        for (const l of state.listeners) l.end();
      });
    return send(res, 200, { runId });
  }

  const ev = p.match(/^\/api\/events\/(\w+)$/);
  if (ev) {
    const state = runs.get(ev[1]);
    if (!state) return send(res, 404, { error: 'Unknown run' });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    for (const e of state.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
    if (state.done) {
      res.write(`data: ${JSON.stringify({ stage: 'end', level: 'done', message: 'finished' })}\n\n`);
      return res.end();
    }
    state.listeners.add(res);
    req.on('close', () => state.listeners.delete(res));
    return;
  }

  const rr = p.match(/^\/api\/runs\/(\w+)$/);
  if (rr) {
    const state = runs.get(rr[1]);
    if (!state) return send(res, 404, { error: 'Unknown run' });
    if (!state.done) return send(res, 202, { done: false });
    return send(res, 200, { done: true, error: state.error, ...(state.result ? serialiseResult(state.result) : {}) });
  }

  /* ---------------- Step 0: AI test-case authoring ---------------- */
  if (p === '/api/configs') {
    const files = (await readdir(SAMPLE_CONFIGS).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
    return send(res, 200, files.map((f) => ({ id: `sample:${f}`, name: f })));
  }

  if (p === '/api/upload-config' && req.method === 'POST') {
    const { name, base64 } = await body(req);
    if (!/\.json$/i.test(name ?? '')) return send(res, 400, { error: 'The config must be a .json file' });
    await mkdir(CONFIG_UPLOADS, { recursive: true });
    const safe = `${Date.now()}-${path.basename(name).replace(/[^\w.\- ]/g, '_')}`;
    await writeFile(path.join(CONFIG_UPLOADS, safe), Buffer.from(base64, 'base64'));
    return send(res, 200, { id: `upload:${safe}`, name });
  }

  if (p === '/api/author' && req.method === 'POST') {
    const b = await body(req);
    const cfgPath = resolveConfig(b.config ?? '');
    if (!cfgPath) return send(res, 400, { error: 'Unknown config file' });
    if (!String(b.request ?? '').trim()) return send(res, 400, { error: 'Describe what you want to test' });
    const id = Date.now().toString(36);
    const state: AuthorState = { events: [], listeners: new Set(), done: false };
    authorRuns.set(id, state);
    const push = (level: string, message: string) => {
      const e = { level, message };
      state.events.push(e);
      for (const l of state.listeners) l.write(`data: ${JSON.stringify(e)}\n\n`);
    };
    (async () => {
      const loaded = await loadAppConfig(cfgPath);
      loaded.warnings.forEach((w) => push('warn', w));
      if (loaded.envWritten.length) push('info', `Written to .env: ${loaded.envWritten.join(', ')}`);
      // the sample configs point at DemoShop: start it if needed
      if (/^http:\/\/localhost:4173\//.test(loaded.config.start_url) && !demo) {
        demo = await startDemoServer(4173, 'v1');
        push('info', 'DemoShop started (v1)');
      } else if (demo && /^http:\/\/localhost:4173\//.test(loaded.config.start_url)) {
        demo.setVersion('v1');
      }
      const env = loadEnv();
      const providerName = (b.provider ?? env.values.AI_PROVIDER ?? 'rule-based') as ProviderName;
      const provider = createProviderFromEnv(providerName, { ...process.env, ...env.values });
      const r = await authorTestCases({ loaded, request: String(b.request), ai: provider, onEvent: push });
      state.result = {
        mode: r.mode,
        attempts: r.attempts,
        problems: r.problems,
        fileId: `generated:${path.basename(r.excelPath)}`,
        fileName: path.basename(r.excelPath),
        downloadUrl: `/files/generated/${encodeURIComponent(path.basename(r.excelPath))}`,
        importResult: r.importResult,
        notes: Object.fromEntries(r.cases.map((c) => [c.test_case_id, c.review_notes])),
      };
    })()
      .catch((e) => {
        state.error = e instanceof Error ? e.message : String(e);
        push('error', `Authoring failed: ${state.error}`);
      })
      .finally(() => {
        state.done = true;
        for (const l of state.listeners) {
          l.write(`data: ${JSON.stringify({ level: 'end', message: 'finished' })}\n\n`);
          l.end();
        }
      });
    return send(res, 200, { authorId: id });
  }

  const aev = p.match(/^\/api\/author-events\/(\w+)$/);
  if (aev) {
    const state = authorRuns.get(aev[1]);
    if (!state) return send(res, 404, { error: 'Unknown authoring run' });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    for (const e of state.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
    if (state.done) {
      res.write(`data: ${JSON.stringify({ level: 'end', message: 'finished' })}\n\n`);
      return res.end();
    }
    state.listeners.add(res);
    req.on('close', () => state.listeners.delete(res));
    return;
  }

  const ares = p.match(/^\/api\/author\/(\w+)$/);
  if (ares) {
    const state = authorRuns.get(ares[1]);
    if (!state) return send(res, 404, { error: 'Unknown authoring run' });
    return send(res, 200, { done: state.done, error: state.error, result: state.result });
  }

  if (p === '/api/demo/status') return send(res, 200, { running: !!demo, url: demo?.url, version: demo?.getVersion() });
  if (p === '/api/demo/start') {
    if (!demo) {
      try {
        demo = await startDemoServer(Number(url.searchParams.get('port') ?? 4173), url.searchParams.get('version') ?? 'v1');
      } catch (e) {
        return send(res, 500, { error: `Could not start DemoShop: ${e instanceof Error ? e.message : e}` });
      }
    }
    return send(res, 200, { running: true, url: demo.url, version: demo.getVersion() });
  }
  if (p === '/api/demo/version') {
    const v = url.searchParams.get('set');
    if (demo && v && variantByName(v)) demo.setVersion(v);
    return send(res, 200, { running: !!demo, url: demo?.url, version: demo?.getVersion() });
  }
  if (p === '/api/demo/stop') {
    await demo?.close();
    demo = null;
    return send(res, 200, { running: false });
  }

  if (p.startsWith('/files/')) {
    const file = inside(OUTPUT, decodeURIComponent(p.slice(7)));
    if (!file) return send(res, 400, { error: 'bad path' });
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      return res.end(data);
    } catch {
      return send(res, 404, { error: 'not found' });
    }
  }

  send(res, 404, { error: 'not found' });
}

export function startUiServer(port = 5174): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () =>
      resolve({
        url: `http://localhost:${port}`,
        close: async () => {
          await demo?.close();
          demo = null;
          await new Promise<void>((r) => server.close(() => r()));
        },
      }),
    );
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.env.UI_PORT ?? 5174);
  startUiServer(port).then((s) => console.log(`AI Test Agent UI: ${s.url}`));
}
