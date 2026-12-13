/**
 * Step 0 (optional): AI test-case authoring – the application config file.
 *
 * Example (sample-data/configs/demoshop.config.json):
 * {
 *   "app_name": "DemoShop",
 *   "start_url": "http://localhost:4173/login.html",
 *   "credentials": { "username": "demo_user", "password": "env:DEMO_PASSWORD" },
 *   "id_prefix": { "requirement": "REQ", "test_case": "TC", "start": 401 },
 *   "exploration": { "submit_empty_form": true, "try_wrong_password": true, "log_in": true },
 *   "max_test_cases": 8
 * }
 *
 * Credentials: a value "env:NAME" is read from .env. A plain value is copied into
 * .env under a generated name (e.g. DEMOSHOP_PASSWORD). Either way, only the NAME
 * is ever shown to the AI model or written into the generated Excel.
 */
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PROJECT_ROOT, loadEnv } from '../core/env.js';
import { ENV_REF_PATTERN } from '../core/types.js';

export const AppConfigSchema = z.object({
  app_name: z.string().min(1),
  start_url: z.string().url(),
  credentials: z.record(z.string(), z.string()).default({}),
  id_prefix: z
    .object({ requirement: z.string().default('REQ'), test_case: z.string().default('TC'), start: z.number().int().positive().default(1) })
    .default({ requirement: 'REQ', test_case: 'TC', start: 1 }),
  exploration: z
    .object({
      /** Click the submit button on an empty form to capture validation messages (harmless) */
      submit_empty_form: z.boolean().default(true),
      /** Try a wrong password once to capture the error message (off by default: may lock real accounts) */
      try_wrong_password: z.boolean().default(false),
      /** Log in with the credentials to see the page that follows */
      log_in: z.boolean().default(true),
    })
    .default({ submit_empty_form: true, try_wrong_password: false, log_in: true }),
  max_test_cases: z.number().int().min(1).max(30).default(8),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

export interface LoadedConfig {
  config: AppConfig;
  /** credential key -> env reference name, e.g. { username: "DEMOSHOP_USERNAME", invalid_password: "DEMOSHOP_INVALID_PASSWORD" } */
  refs: Record<string, string>;
  /** env reference -> value (local only; never sent to the AI or written to Excel) */
  values: Record<string, string>;
  /** names written or updated in .env by this load */
  envWritten: string[];
  warnings: string[];
}

const slug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'APP';

/** Sets NAME=value lines in an env file (creating it from .env.example if needed). */
export async function upsertEnv(entries: Record<string, string>, envFile = path.join(PROJECT_ROOT, '.env')): Promise<string[]> {
  if (!existsSync(envFile)) {
    const example = path.join(path.dirname(envFile), '.env.example');
    if (existsSync(example)) await copyFile(example, envFile);
    else await writeFile(envFile, '');
  }
  let text = await readFile(envFile, 'utf8');
  const changed: string[] = [];
  for (const [name, value] of Object.entries(entries)) {
    const line = `${name}=${value}`;
    const re = new RegExp(`^${name}=.*$`, 'm');
    if (re.test(text)) {
      if (!text.match(re)![0].endsWith(`=${value}`)) {
        text = text.replace(re, line);
        changed.push(name);
      }
    } else {
      text += `${text.endsWith('\n') || text === '' ? '' : '\n'}${line}\n`;
      changed.push(name);
    }
  }
  if (changed.length) await writeFile(envFile, text);
  return changed;
}

export async function loadAppConfig(file: string, options: { envFile?: string } = {}): Promise<LoadedConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read config ${path.basename(file)}: ${e instanceof Error ? e.message : e}`);
  }
  const parsed = AppConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid config: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  const config = parsed.data;

  const envFile = options.envFile ?? path.join(PROJECT_ROOT, '.env');
  const existing = loadEnv(path.dirname(envFile)).values;
  const app = slug(config.app_name);
  const refs: Record<string, string> = {};
  const values: Record<string, string> = {};
  const toWrite: Record<string, string> = {};
  const warnings: string[] = [];

  for (const [key, value] of Object.entries(config.credentials)) {
    const k = key.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (value.startsWith('env:')) {
      const name = value.slice(4).trim();
      if (!ENV_REF_PATTERN.test(name)) throw new Error(`credentials.${key}: "${name}" is not a valid environment name`);
      if (!existing[name]) warnings.push(`credentials.${key}: ${name} is not set in .env`);
      refs[k] = name;
      values[name] = existing[name] ?? '';
    } else {
      const name = `${app}_${slug(k)}`;
      refs[k] = name;
      values[name] = value;
      toWrite[name] = value;
      if (/pass|pwd|secret|token|key/.test(k)) {
        warnings.push(`credentials.${key} is plain text in the config file. It was copied to .env as ${name}; consider replacing it in the config with "env:${name}".`);
      }
    }
  }

  // A deliberately wrong password for negative tests (never a real one)
  if (refs.password) {
    const name = `${app}_INVALID_PASSWORD`;
    refs.invalid_password = name;
    values[name] = existing[name] ?? `wrong-${randomBytes(3).toString('hex')}`;
    if (!existing[name]) toWrite[name] = values[name];
  }

  const envWritten = Object.keys(toWrite).length ? await upsertEnv(toWrite, envFile) : [];
  return { config, refs, values, envWritten, warnings };
}
