import type { Dataset } from "./metrics.js";
import { rateFor } from "./pricing.js";

const round = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;
const M = 1_000_000;

export interface Leak {
  key: string;
  title: string;
  severity: "high" | "med" | "low";
  count: number;
  detail: string;
  wastedTokens: number;
  wastedUsd: number;
  fix: string;
}

// Heuristic token-waste analysis. Estimates are deliberately conservative and clearly framed as
// signals, not exact billing. Marginal rates use Opus tier (the dominant model) as the yardstick.
export function buildWaste(ds: Dataset) {
  const ev = ds.events;
  const turns = ev.length || 1;
  const totalOutput = ev.reduce((s, e) => s + e.tokens.output, 0);
  const avgOutputPerTurn = totalOutput / turns;
  const totalCost = ev.reduce((s, e) => s + e.cost, 0);
  const opus = rateFor("opus").rate;
  const sonnet = rateFor("sonnet").rate;

  const alloc = ev.reduce(
    (a, e) => {
      a.input += e.tokens.input;
      a.output += e.tokens.output;
      a.cacheRead += e.tokens.cacheRead;
      a.cacheCreate += e.tokens.cacheCreate5m + e.tokens.cacheCreate1h;
      return a;
    },
    { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 },
  );

  const calls = ds.toolCalls;
  const leaks: Omit<Leak, "severity">[] = [];

  // 1) Failed tool calls — each wastes the turn that produced it + a corrective turn.
  const errors = calls.filter((c) => c.isError).length;
  if (errors > 0) {
    const errTok = Math.round(errors * avgOutputPerTurn);
    leaks.push({
      key: "tool-errors",
      title: "Failed tool calls",
      count: errors,
      detail: `${errors} of ${calls.length.toLocaleString()} tool calls returned an error (${round(
        (100 * errors) / Math.max(calls.length, 1),
        1,
      )}%). Each one burns the generation that produced it plus a corrective turn.`,
      wastedTokens: errTok,
      wastedUsd: round((errTok * opus.output) / M),
      fix: "Verify file paths before editing, prefer Edit over re-Write, and give exact shell commands. Bad paths and not-found edits are the usual culprits.",
    });
  }

  // 2) Re-reading the same file within a session — full re-ingestion of content already in context.
  const bySession = new Map<string, Map<string, number[]>>();
  for (const c of calls) {
    if (c.name !== "Read" || !c.fileKey) continue;
    const m = bySession.get(c.sessionId) ?? new Map<string, number[]>();
    const arr = m.get(c.fileKey) ?? [];
    arr.push(c.resultTokens);
    m.set(c.fileKey, arr);
    bySession.set(c.sessionId, m);
  }
  let dupTok = 0;
  let dupFiles = 0;
  for (const m of bySession.values())
    for (const arr of m.values())
      if (arr.length > 1) {
        dupFiles++;
        const keepLargest = Math.max(...arr);
        dupTok += arr.reduce((s, x) => s + x, 0) - keepLargest; // tokens re-ingested beyond the first read
      }
  if (dupFiles > 0) {
    leaks.push({
      key: "redundant-reads",
      title: "Re-reading the same files",
      count: dupFiles,
      detail: `${dupFiles} files were read more than once inside a single session, re-ingesting ~${dupTok.toLocaleString()} tokens that were already in context.`,
      wastedTokens: dupTok,
      wastedUsd: round((dupTok * opus.input) / M),
      fix: "Once a file is read it stays in the cached context — re-Reading pays full price again. Trust the context, or read a specific range (offset/limit) instead of the whole file twice.",
    });
  }

  // 3) Oversized tool outputs — big results get cached and re-read every later turn (carry cost).
  const BIG = 4000;
  const big = calls.filter((c) => c.resultTokens >= BIG);
  const bigTok = big.reduce((s, c) => s + c.resultTokens, 0);
  const turnsBySession = new Map<string, number>();
  for (const e of ev) turnsBySession.set(e.sessionId, (turnsBySession.get(e.sessionId) ?? 0) + 1);
  let carryTok = 0;
  for (const c of big) {
    const tn = turnsBySession.get(c.sessionId) ?? 1;
    carryTok += c.resultTokens * Math.min(tn, 40) * 0.5; // ~half the (capped) session re-reads it
  }
  if (big.length > 0) {
    leaks.push({
      key: "heavy-payloads",
      title: "Oversized tool outputs bloating context",
      count: big.length,
      detail: `${big.length} tool results were ≥${BIG.toLocaleString()} tokens (≈${bigTok.toLocaleString()} tokens loaded). Big payloads get cached and re-read on every later turn, so their true cost is multiplied by how long the session runs.`,
      wastedTokens: Math.round(carryTok),
      wastedUsd: round((carryTok * opus.cacheRead) / M),
      fix: "Fetch narrower: read file ranges not whole files, scope MCP queries to the fields you need (work-item attachments and design-context dumps are the biggest offenders), and /clear once a big payload is no longer needed so it stops riding along.",
    });
  }

  // 4) Large pasted prompts — paste content re-enters (and re-caches) context each turn.
  const PASTE = 4000;
  const pasted = ds.prompts.filter((p) => p.chars > PASTE);
  if (pasted.length > 0) {
    const pasteTok = pasted.reduce((s, p) => s + Math.max(0, Math.round((p.chars - 1500) / 4)), 0);
    leaks.push({
      key: "pasted-context",
      title: "Large pasted prompts",
      count: pasted.length,
      detail: `${pasted.length} prompts were over ${PASTE.toLocaleString()} characters — pasted text is re-ingested instead of referenced.`,
      wastedTokens: pasteTok,
      wastedUsd: round((pasteTok * opus.input) / M),
      fix: "Reference files with @path instead of pasting their contents. Claude reads and caches the file once instead of carrying a giant prompt every turn.",
    });
  }

  // 5) Premium model on trivial turns — Opus/Fable doing work a cheaper tier handles.
  const trivial = ev.filter(
    (e) => /opus|fable|mythos/i.test(e.model) && !e.hasThinking && e.tools.length <= 1 && e.tokens.output < 300,
  );
  if (trivial.length > 0) {
    const trivCost = trivial.reduce((s, e) => s + e.cost, 0);
    const save = trivCost * (1 - sonnet.output / opus.output); // ~80%
    leaks.push({
      key: "premium-trivial",
      title: "Premium model on trivial turns",
      count: trivial.length,
      detail: `${trivial.length} top-tier (Opus/Fable) turns were tiny, no-thinking, single-tool actions that a cheaper model handles identically.`,
      wastedTokens: 0,
      wastedUsd: round(save),
      fix: "Run mechanical edits/reads/greps on Sonnet or Haiku and reserve Opus for reasoning-heavy work. Switch mid-session with /model.",
    });
  }

  leaks.sort((a, b) => b.wastedUsd - a.wastedUsd);
  const maxUsd = leaks[0]?.wastedUsd || 1;
  const ranked: Leak[] = leaks.map((l) => ({
    ...l,
    severity: l.wastedUsd >= maxUsd * 0.5 ? "high" : l.wastedUsd >= maxUsd * 0.2 ? "med" : "low",
  }));
  const recoverableUsd = round(ranked.reduce((s, l) => s + l.wastedUsd, 0));

  // where ingestion happens: tokens pulled in by each tool
  const sink = new Map<string, { name: string; tokens: number; calls: number }>();
  for (const c of calls) {
    const s = sink.get(c.name) ?? { name: c.name, tokens: 0, calls: 0 };
    s.tokens += c.resultTokens;
    s.calls++;
    sink.set(c.name, s);
  }
  const topSinks = [...sink.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 8);

  return {
    headline: {
      totalCost: round(totalCost),
      recoverableUsd,
      recoverablePct: totalCost > 0 ? round((100 * recoverableUsd) / totalCost, 1) : 0,
      toolCalls: calls.length,
      totalTokens: alloc.input + alloc.output + alloc.cacheRead + alloc.cacheCreate,
    },
    allocation: alloc,
    leaks: ranked,
    topSinks,
  };
}
