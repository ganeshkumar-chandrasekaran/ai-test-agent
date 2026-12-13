/**
 * Loads local configuration and test secrets from .env.
 * Secrets stay on this machine: they are given to the test runners as
 * environment variables and are never sent to the AI model.
 */
import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..').replace(/[\\/]dist$/, '');

export interface LoadedEnv {
  file: string | null;
  usedExample: boolean;
  values: Record<string, string>;
}

export function loadEnv(root = PROJECT_ROOT): LoadedEnv {
  const envFile = path.join(root, '.env');
  const example = path.join(root, '.env.example');
  const file = existsSync(envFile) ? envFile : existsSync(example) ? example : null;
  const values: Record<string, string> = {};
  if (file) Object.assign(values, dotenv.config({ path: file, quiet: true }).parsed ?? {});
  // Real environment variables win over the file
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k in values) values[k] = v;
  return { file, usedExample: file === example, values };
}

/** Values that must never appear in scripts, prompts or reports. */
export function secretValuesFor(refs: string[], env: Record<string, string>): string[] {
  return refs.map((r) => env[r]).filter((v): v is string => !!v);
}
