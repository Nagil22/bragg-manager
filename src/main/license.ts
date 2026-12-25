/**
 * License + trial management.
 *
 * Free tier: 4 scans per 3-week period with a 3-hour cooldown, plus 3 deletes, 3 moves and 1 AI question.
 * Paid: unlimited scans, all features. Paid through Paystack; keys are checked by our store (server/).
 */
import { app } from 'electron';
import * as fs from 'fs-extra';
import * as path from 'path';
import { STORE_URL } from '../shared/store';

export const FREE_SCAN_LIMIT  = 4;
export const SCAN_COOLDOWN_MS = 3 * 60 * 60 * 1000;       // 3 hours between scans
const RESET_INTERVAL_MS       = 21 * 24 * 60 * 60 * 1000; // 3 weeks trial reset

// BRAGG_STORE_URL lets an unpackaged build talk to a local test store
const storeUrl = () => (!app.isPackaged && process.env.BRAGG_STORE_URL) || STORE_URL;

export const FREE_AI_CHAT_LIMIT  = 1;
export const FREE_MOVE_LIMIT     = 3;
export const FREE_DELETE_LIMIT   = 3;

export interface LicenseState {
  scanCount:          number;
  isPro:              boolean;
  licenseKey?:        string;
  activatedAt?:       number;
  trialExpired:       boolean;
  scanCooldownActive: boolean;
  nextScanAllowedAt?: number;
  resetsAt?:          number;
  aiChatCount:        number;
  moveCount:          number;
  deleteCount:        number;
}

interface PersistedState {
  scanCount:    number;
  isPro:        boolean;
  licenseKey?:  string;
  instanceId?:  string; // this device's activation on the store
  activatedAt?: number;
  lastScanAt?:  number;
  lastResetAt?: number;
  aiChatCount?: number;
  moveCount?:   number;
  deleteCount?: number;
}

function licensePath(): string {
  return path.join(app.getPath('userData'), 'license.json');
}

function readRaw(): PersistedState {
  try {
    const raw = fs.readJsonSync(licensePath());
    return {
      scanCount:    raw.scanCount    ?? 0,
      // Shipped builds only honour Pro when it came from a licence key
      isPro:        raw.isPro === true && (!app.isPackaged || !!raw.licenseKey),
      licenseKey:   raw.licenseKey,
      instanceId:   raw.instanceId,
      activatedAt:  raw.activatedAt,
      lastScanAt:   raw.lastScanAt,
      lastResetAt:  raw.lastResetAt ?? Date.now(),
      aiChatCount:  raw.aiChatCount  ?? 0,
      moveCount:    raw.moveCount    ?? 0,
      deleteCount:  raw.deleteCount  ?? 0,
    };
  } catch {
    const now = Date.now();
    const initial: PersistedState = { scanCount: 0, isPro: false, lastResetAt: now, aiChatCount: 0, moveCount: 0, deleteCount: 0 };
    fs.outputJsonSync(licensePath(), initial, { spaces: 2 });
    return initial;
  }
}

function writeState(s: PersistedState): void {
  fs.outputJsonSync(licensePath(), s, { spaces: 2 });
}

export function getLicenseState(): LicenseState {
  let s = readRaw();
  const now = Date.now();

  // Auto-reset scan counter every 3 weeks for free users
  if (!s.isPro) {
    const lastReset = s.lastResetAt ?? 0;
    if (now - lastReset >= RESET_INTERVAL_MS) {
      s = { ...s, scanCount: 0, lastScanAt: undefined, lastResetAt: now };
      writeState(s);
    }
  }

  const trialExpired       = !s.isPro && s.scanCount >= FREE_SCAN_LIMIT;
  const msSinceLast        = s.lastScanAt !== undefined ? now - s.lastScanAt : Infinity;
  const scanCooldownActive = !s.isPro && !trialExpired && msSinceLast < SCAN_COOLDOWN_MS;
  const nextScanAllowedAt  = scanCooldownActive && s.lastScanAt
    ? s.lastScanAt + SCAN_COOLDOWN_MS
    : undefined;
  const resetsAt = s.isPro ? undefined : (s.lastResetAt ?? now) + RESET_INTERVAL_MS;

  return {
    scanCount:          s.scanCount,
    isPro:              s.isPro,
    licenseKey:         s.licenseKey,
    activatedAt:        s.activatedAt,
    trialExpired,
    scanCooldownActive,
    nextScanAllowedAt,
    resetsAt,
    aiChatCount:        s.isPro ? 0 : (s.aiChatCount  ?? 0),
    moveCount:          s.isPro ? 0 : (s.moveCount    ?? 0),
    deleteCount:        s.isPro ? 0 : (s.deleteCount  ?? 0),
  };
}

export async function incrementScanCount(): Promise<void> {
  const s = readRaw();
  if (s.isPro) return;
  writeState({ ...s, scanCount: s.scanCount + 1, lastScanAt: Date.now() });
}

export function resetScanCount(): void {
  const s = readRaw();
  writeState({ ...s, scanCount: 0, lastScanAt: undefined, aiChatCount: 0, moveCount: 0, deleteCount: 0 });
}

export function incrementAiChatCount(): void {
  const s = readRaw();
  if (s.isPro) return;
  writeState({ ...s, aiChatCount: (s.aiChatCount ?? 0) + 1 });
}

export function incrementMoveCount(): void {
  const s = readRaw();
  if (s.isPro) return;
  writeState({ ...s, moveCount: (s.moveCount ?? 0) + 1 });
}

export function incrementDeleteCount(): void {
  const s = readRaw();
  if (s.isPro) return;
  writeState({ ...s, deleteCount: (s.deleteCount ?? 0) + 1 });
}

export function setProMode(isPro: boolean): void {
  const s = readRaw();
  writeState({ ...s, isPro, licenseKey: isPro ? s.licenseKey : undefined, activatedAt: isPro ? s.activatedAt : undefined });
}

/** What a free user may still do. Checked here, in the main process, before anything runs. */
export function canUse(kind: 'move' | 'delete' | 'chat'): boolean {
  const s = getLicenseState();
  if (s.isPro) return true;
  if (kind === 'move')   return s.moveCount   < FREE_MOVE_LIMIT;
  if (kind === 'delete') return s.deleteCount < FREE_DELETE_LIMIT;
  return s.aiChatCount < FREE_AI_CHAT_LIMIT;
}

async function callLicenseApi(endpoint: 'activate' | 'validate' | 'deactivate', params: Record<string, string | undefined>): Promise<any> {
  const res = await fetch(`${storeUrl()}/api/license/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Licence server ${res.status}`); // the store answers 200 for every clear yes/no
  return res.json();
}

const deviceLabel = () => (process.platform === 'win32' ? 'Windows PC' : 'Mac');

export async function activateLicense(rawKey: string): Promise<{ success: boolean; message: string }> {
  const key = rawKey.trim().toUpperCase();
  if (!key) return { success: false, message: 'Enter your licence key.' };
  try {
    const data = await callLicenseApi('activate', { key, device: deviceLabel() });
    if (!data.activated) return { success: false, message: data.error ?? 'Invalid licence key.' };
    writeState({ ...readRaw(), isPro: true, licenseKey: key, instanceId: data.instanceId, activatedAt: Date.now() });
    return { success: true, message: 'Licence activated. Welcome to Pro!' };
  } catch {
    return { success: false, message: 'Could not reach the activation server. Check your internet connection and try again.' };
  }
}

/** Free this device's activation so the key can be used on another one. */
export async function deactivateLicense(): Promise<{ success: boolean; message: string }> {
  const s = readRaw();
  if (!s.licenseKey) return { success: false, message: 'No licence on this device.' };
  try {
    if (s.instanceId) await callLicenseApi('deactivate', { key: s.licenseKey, instanceId: s.instanceId });
    writeState({ ...readRaw(), isPro: false, licenseKey: undefined, instanceId: undefined, activatedAt: undefined });
    return { success: true, message: 'Licence removed from this device.' };
  } catch {
    return { success: false, message: 'Could not reach the licence server. Try again when online.' };
  }
}

/**
 * Background check on launch: drops Pro for refunded or made-up keys.
 * Being offline, or any unclear answer, never takes Pro away from a paying user.
 */
export async function revalidateLicense(): Promise<void> {
  const s = readRaw();
  if (!s.isPro || !s.licenseKey) return;
  try {
    const data = await callLicenseApi('validate', { key: s.licenseKey });
    if (data.revoked === true) writeState({ ...readRaw(), isPro: false });
  } catch { /* offline — keep Pro */ }
}
