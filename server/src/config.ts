import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CONFIG_FILE = path.join(ROOT, "usage-collector.config.json");
const REVIEW_FILE = path.join(ROOT, "ai-manager-review.json");
const HISTORY_FILE = path.join(ROOT, "scripts", "refresh-history.jsonl");
const EVENTS_FILE = path.join(ROOT, "scripts", "refresh-events.json");

// PowerShell's `-Encoding utf8` (5.1) prepends a BOM; strip it before JSON.parse.
const readText = (p: string): string => fs.readFileSync(p, "utf-8").replace(/^﻿/, "");

export interface AppConfig {
  name: string;
  email: string;
  plan: string;
  planPriceUsd: number;
  weeklyLimitUsd: number; // weekly allowance in estimated-$ (0 = not set; bar falls back to busiest week)
  weekResetWeekday: number; // 0=Sun .. 6=Sat — when your weekly window resets
  weekResetHour: number; // local hour of the reset
}

const DEFAULT: AppConfig = {
  name: process.env.USERNAME || process.env.USER || "You",
  email: "",
  plan: "Claude (subscription)",
  planPriceUsd: 100,
  weeklyLimitUsd: 0,
  weekResetWeekday: 1, // Monday
  weekResetHour: 0,
};

export function getConfig(): AppConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
    return { ...DEFAULT, ...raw };
  } catch {
    // seed a default file so the user has something editable
    try {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT, null, 2));
    } catch {
      /* read-only fs — ignore */
    }
    return DEFAULT;
  }
}

export type RefreshStatus = "ok" | "failed" | "skipped";
export interface RefreshDay {
  date: string; // YYYY-MM-DD (local)
  status: RefreshStatus;
  reason: string;
  ts?: string;
}

const localDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Per-day refresh history. The wrapper script records an outcome (ok/failed) for every
// day the scheduled task actually fires; days with no record at all are gap-filled here as
// "skipped" — the task never ran (machine off/asleep, on battery, or not logged in).
// Task-Scheduler event-log reasons (battery, asleep, not logged on...) for days the task
// never fired, keyed by date. Produced by the wrapper script; empty/absent on non-Windows.
function getSkipReasons(): Map<string, string> {
  const m = new Map<string, string>();
  try {
    const parsed = JSON.parse(readText(EVENTS_FILE));
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    for (const r of rows) if (r?.date && r?.reason) m.set(r.date, r.reason);
  } catch {
    /* no events snapshot yet */
  }
  return m;
}

function getRefreshHistory(windowDays = 14): RefreshDay[] {
  const byDate = new Map<string, RefreshDay>();
  try {
    for (const line of readText(HISTORY_FILE).split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        const date: string | undefined = r.date ?? (r.ts ? localDate(new Date(r.ts)) : undefined);
        if (!date) continue;
        const prev = byDate.get(date);
        // Latest record for a given day wins (a retry can supersede an earlier failure).
        if (!prev || !prev.ts || (r.ts && r.ts >= prev.ts)) {
          byDate.set(date, { date, status: r.status ?? "failed", reason: r.reason ?? "", ts: r.ts });
        }
      } catch {
        /* skip malformed line */
      }
    }
  } catch {
    /* no history file yet */
  }

  const skipReasons = getSkipReasons();
  const today = new Date();
  const todayStr = localDate(today);
  const known = [...byDate.keys()].sort();
  const earliestMs = known.length ? new Date(`${known[0]}T00:00:00`).getTime() : today.getTime();
  const startMs = Math.max(earliestMs, today.getTime() - windowDays * 86_400_000);

  const out: RefreshDay[] = [];
  for (let t = startMs; ; t += 86_400_000) {
    const ds = localDate(new Date(t));
    if (ds > todayStr) break;
    const rec = byDate.get(ds);
    if (rec) {
      out.push(rec);
    } else if (ds < todayStr) {
      // Don't fabricate a "skipped" for today — its scheduled slot may not have passed yet.
      // Prefer the real Task Scheduler reason when we have one; else a generic fallback.
      out.push({
        date: ds,
        status: "skipped",
        reason:
          skipReasons.get(ds) ??
          "Scheduled refresh did not run this day (machine off/asleep, on battery, or not logged in at 11:30).",
      });
    }
    if (ds === todayStr) break;
  }
  return out.reverse(); // most recent first
}

// The AI Manager review is produced out-of-band (by Claude Code, e.g. on a daily schedule)
// and dropped here as JSON. The server just reads it and reports how stale it is.
export function getReview(): {
  review: any | null;
  ageDays: number | null;
  stale: boolean;
  generatedAt: string | null;
  history: RefreshDay[];
} {
  const history = getRefreshHistory();
  try {
    const review = JSON.parse(fs.readFileSync(REVIEW_FILE, "utf-8"));
    const gen = review.generatedAt ? new Date(review.generatedAt).getTime() : null;
    const ageDays = gen ? (Date.now() - gen) / 86_400_000 : null;
    return { review, ageDays, stale: ageDays !== null && ageDays > 1, generatedAt: review.generatedAt ?? null, history };
  } catch {
    return { review: null, ageDays: null, stale: true, generatedAt: null, history };
  }
}
