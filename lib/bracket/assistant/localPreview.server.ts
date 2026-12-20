import "server-only";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { assistantConfig } from "./config";

// Deliberately independent of production Supabase and the production flag.
export function localPreviewConfig(env = process.env, model?: string, effort?: string) {
  if (env.NODE_ENV !== "development" || env.ASK_BRACKET_LOCAL_PREVIEW !== "true" ||
    !env.ASK_BRACKET_LOCAL_PREVIEW_LEDGER || !isAbsolute(env.ASK_BRACKET_LOCAL_PREVIEW_LEDGER)) return null;
  const config = assistantConfig({ ...env, ASK_BRACKET_ENABLED: "true",
    ...(model === undefined ? {} : { ASK_BRACKET_MODEL: model }), ...(effort === undefined ? {} : { ASK_BRACKET_REASONING_EFFORT: effort }) });
  return config ? { ...config, ledger: env.ASK_BRACKET_LOCAL_PREVIEW_LEDGER } : null;
}
type Ledger = { charged: number; reported: number; requests: number; times: number[]; evaluationTimes?: number[]; comparisonTimes?: number[] };
export const localPreviewCap = 350000; // original $0.10 plus approved $0.25 comparison
async function readLedger(path: string): Promise<Ledger> {
  const ledger = JSON.parse(await readFile(path, "utf8")) as Ledger;
  if (![ledger.charged, ledger.reported, ledger.requests].every((value) => Number.isSafeInteger(value) && value >= 0) ||
    ledger.charged > localPreviewCap || ledger.reported > ledger.charged || !Array.isArray(ledger.times) ||
    !ledger.times.every((time) => Number.isSafeInteger(time) && time >= 0) ||
    ledger.evaluationTimes !== undefined && (!Array.isArray(ledger.evaluationTimes) || !ledger.evaluationTimes.every((time) => Number.isSafeInteger(time) && time >= 0)) ||
    ledger.comparisonTimes !== undefined && (!Array.isArray(ledger.comparisonTimes) || !ledger.comparisonTimes.every((time) => Number.isSafeInteger(time) && time >= 0))) throw new Error("Invalid local preview ledger");
  return ledger;
}
async function saveLedger(path: string, ledger: Ledger) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try { await file.writeFile(JSON.stringify(ledger)); await file.sync(); } finally { await file.close(); }
  await rename(temporary, path);
  const directory = await open(dirname(path), "r");
  try { await directory.sync(); } finally { await directory.close(); }
}
export async function reserveLocalPreview(path: string, amount: number, evaluation = false, cap = localPreviewCap, options: { minimum?: number; comparison?: boolean } = {}) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(cap) || cap > localPreviewCap) return null;
  // A process-independent exclusive lock stays held throughout the turn.
  // A crash leaves the maximum reservation charged and the preview closed.
  const lockPath = path + ".lock";
  const lock = await open(lockPath, "wx", 0o600).catch(() => null);
  if (!lock) return null;
  let retained = false;
  try {
    const ledger = await readLedger(path);
    const now = Date.now();
    const times = (evaluation ? ledger.evaluationTimes ?? [] : options.comparison ? ledger.comparisonTimes ?? [] : ledger.times).filter((time) => time > now - 86400000);
    const reservedAmount = Math.min(amount, cap - ledger.charged);
    if (reservedAmount < (options.minimum ?? amount) || times.length >= 20 || !evaluation && times.filter((time) => time > now - 60000).length >= 5) return null;
    const reserved = { ...ledger, charged: ledger.charged + reservedAmount, requests: ledger.requests + 1,
      ...(evaluation ? { evaluationTimes: [...times, now] } : options.comparison ? { comparisonTimes: [...times, now] } : { times: [...times, now] }) };
    await saveLedger(path, reserved);
    retained = true;
    return {
      amount: reservedAmount,
      async finish(usage: { charged: number; reported: number }) {
        try {
          if (!Number.isSafeInteger(usage.charged) || !Number.isSafeInteger(usage.reported) ||
            usage.charged < 0 || usage.charged > reservedAmount || usage.reported < 0 || usage.reported > usage.charged) throw new Error("Invalid preview usage");
          await saveLedger(path, { ...reserved, charged: reserved.charged - reservedAmount + usage.charged, reported: reserved.reported + usage.reported });
        } finally { await lock.close(); await unlink(lockPath); }
      },
    };
  } finally {
    if (!retained) { await lock.close(); await unlink(lockPath); }
  }
}
