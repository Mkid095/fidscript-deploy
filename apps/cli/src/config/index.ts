/**
 * Phase 18 — FIDScript CLI config and credential management.
 * Stores API key + current project in ~/.fidscript/
 */
import { homedir } from 'os';
import { join } from 'path';
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'fs';
import { loadLocalProjectId } from './project-context-loader';

export const CONFIG_DIR = join(homedir(), '.fidscript');
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');
export const CREDENTIALS_FILE = join(CONFIG_DIR, 'credentials.json');

export interface CliConfig {
  apiUrl: string;
  currentProject?: string;
  outputFormat: 'table' | 'json' | 'raw';
}

export interface CliCredentials {
  /**
   * v2 — named account keys, minted by `fidscript login` or created in the
   * dashboard. `activeKey` selects which one the commands use.
   */
  keys?: Record<string, string>;
  /**
   * The id of each key the platform minted, when it said so at delivery
   * (the device-login face carries it back). A key with an id here is one
   * `fidscript logout` can revoke server-side; a raw key pasted by hand
   * has no id, and its revocation stays a dashboard act.
   */
  keyIds?: Record<string, string>;
  activeKey?: string;
  /**
   * v1 — a raw key pasted with `fidscript login <key>`. Kept so an existing
   * install keeps working after an upgrade; a v2 key wins when present.
   */
  apiKey?: string;
}

export function ensureDir() {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { mode: 0o700 });
  }
}

export function loadConfig(): CliConfig {
  ensureDir();
  // FIDScript_API_URL env var takes priority — open-source consumers set their own host.
  // No hardcoded default: if neither env nor config file is present, the CLI will
  // prompt the user to configure their API URL on first run.
  if (!existsSync(CONFIG_FILE)) {
    return {
      apiUrl: process.env.FIDScript_API_URL ?? '',
      currentProject: loadLocalProjectId(),
      outputFormat: 'table',
    };
  }
  try {
    const raw = readFileSync(CONFIG_FILE, 'utf8');
    const config = JSON.parse(raw) as CliConfig;
    return {
      ...config,
      apiUrl: process.env.FIDScript_API_URL ?? config.apiUrl,
      currentProject: loadLocalProjectId() ?? config.currentProject,
    };
  } catch {
    return {
      apiUrl: process.env.FIDScript_API_URL ?? '',
      currentProject: loadLocalProjectId(),
      outputFormat: 'table',
    };
  }
}

export function saveConfig(cfg: CliConfig): void {
  ensureDir();
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  chmodSync(CONFIG_FILE, 0o600);
}

export function loadCredentials(): CliCredentials {
  ensureDir();
  if (!existsSync(CREDENTIALS_FILE)) return {};
  try {
    const raw = readFileSync(CREDENTIALS_FILE, 'utf8');
    return JSON.parse(raw) as CliCredentials;
  } catch {
    return {};
  }
}

export function saveCredentials(creds: CliCredentials): void {
  ensureDir();
  writeFileSync(CREDENTIALS_FILE, JSON.stringify(creds, null, 2), 'utf8');
  chmodSync(CREDENTIALS_FILE, 0o600);
}

/**
 * The key the commands authenticate with.
 *
 * A v2 named key selected by `activeKey` wins; otherwise the v1 raw key.
 * Both live in the same file, so an install from either era keeps working.
 */
export function resolveApiKey(creds: CliCredentials): string | undefined {
  if (creds.activeKey && creds.keys?.[creds.activeKey]) return creds.keys[creds.activeKey];
  return creds.apiKey;
}

export function getApiKey(): string | undefined {
  return resolveApiKey(loadCredentials());
}

/** Store a named account key and make it active. `keyId`, when the platform
 *  minted it (the device-login delivery carries it), is remembered so that
 *  `fidscript logout` can revoke it server-side. */
export function addKey(name: string, key: string, keyId?: string): void {
  const creds = loadCredentials();
  creds.keys = { ...(creds.keys ?? {}), [name]: key };
  creds.activeKey = name;
  if (keyId) {
    creds.keyIds = { ...(creds.keyIds ?? {}), [name]: keyId };
  }
  saveCredentials(creds);
}

/** Point the active selection at an existing named key. */
export function setActiveKey(name: string): void {
  const creds = loadCredentials();
  if (creds.keys?.[name]) {
    creds.activeKey = name;
    saveCredentials(creds);
  }
}

/** Drop a named key; clear the active pointer if it was the one in use. */
export function removeKey(name: string): void {
  const creds = loadCredentials();
  if (creds.keys) {
    delete creds.keys[name];
    if (creds.activeKey === name) creds.activeKey = undefined;
    if (Object.keys(creds.keys).length === 0) delete creds.keys;
    saveCredentials(creds);
  }
}

/** The named keys on this machine, and which is active. */
export function listKeys(): Array<{ name: string; active: boolean }> {
  const creds = loadCredentials();
  const names = Object.keys(creds.keys ?? {});
  const out = names.map((name) => ({ name, active: name === creds.activeKey }));
  if (creds.apiKey) out.push({ name: '(raw)', active: out.length === 0 });
  return out;
}

export function setApiKey(key: string): void {
  saveCredentials({ apiKey: key });
}

export function clearCredentials(): void {
  saveCredentials({});
}
