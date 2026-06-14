import type { Waste } from "../types.js";
import { Card, CardTitle, Stat, Bar } from "./ui.js";
import { usd, compact } from "../lib.js";

const SEV: Record<string, { ring: string; chip: string; label: string }> = {
  high: { ring: "border-red-500/40", chip: "bg-red-500/15 text-bad", label: "HIGH" },
  med: { ring: "border-amber-500/40", chip: "bg-amber-500/15 text-warn", label: "MEDIUM" },
  low: { ring: "border-fg/15", chip: "bg-fg/10 text-fg/55", label: "LOW" },
};

const ALLOC = [
  { key: "cacheRead", label: "Cache reads", color: "#7c5cff", note: "cheap — context reuse" },
  { key: "cacheCreate", label: "Cache writes", color: "#f472b6", note: "1.25–2× input" },
  { key: "output", label: "Output", color: "#fbbf24", note: "most expensive / token" },
  { key: "input", label: "Fresh input", color: "#60a5fa", note: "re-sent context" },
] as const;

export function TokenEconomy({ w }: { w: Waste }) {
  const h = w.headline;
  const allocTotal = w.allocation.cacheRead + w.allocation.cacheCreate + w.allocation.output + w.allocation.input || 1;
  const sinkMax = Math.max(...w.topSinks.map((s) => s.tokens), 1);

  return (
    <div className="space-y-4">
      <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat
          label="Recoverable"
          value={usd(h.recoverableUsd)}
          accent="text-good"
          sub={`${h.recoverablePct}% of estimated spend`}
          help="Sum of estimated savings across the leaks below. Heuristic — a directional target, not a guaranteed refund. On a flat subscription it's wasted capacity you could redirect."
        />
        <Stat label="Est. spend" value={usd(h.totalCost)} sub="this view" help="Estimated API-equivalent value of all usage in the current view." />
        <Stat label="Tool calls" value={compact(h.toolCalls)} sub="analyzed" help="Total tool calls (Read/Bash/Grep/Edit/MCP…) joined with their result sizes." />
        <Stat label="Total tokens" value={compact(h.totalTokens)} help="Input + output + cache reads + cache writes." />
      </section>

      <Card>
        <CardTitle help="Where your tokens actually go. Cache reads usually dominate and are cheap; output tokens and cache writes are where the real cost is. The goal isn't fewer tokens — it's fewer EXPENSIVE tokens.">
          Where your tokens go
        </CardTitle>
        <div className="mb-3 flex h-5 w-full overflow-hidden rounded-md">
          {ALLOC.map((a) => {
            const v = (w.allocation as any)[a.key] as number;
            const pct = (v / allocTotal) * 100;
            return pct > 0 ? <div key={a.key} title={`${a.label}: ${compact(v)} (${pct.toFixed(1)}%)`} style={{ width: `${pct}%`, background: a.color }} /> : null;
          })}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {ALLOC.map((a) => {
            const v = (w.allocation as any)[a.key] as number;
            return (
              <div key={a.key} className="text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ background: a.color }} />
                  <span className="text-fg/70">{a.label}</span>
                </div>
                <div className="mt-0.5 tabular-nums font-semibold text-fg/85">
                  {compact(v)} <span className="font-normal text-fg/40">({((v / allocTotal) * 100).toFixed(0)}%)</span>
                </div>
                <div className="text-[10px] text-fg/40">{a.note}</div>
              </div>
            );
          })}
        </div>
      </Card>

      <Card>
        <CardTitle hint={`${w.leaks.length} leaks · ${usd(h.recoverableUsd)} recoverable`} help="Ranked token leaks with an estimated saving and a concrete fix. Tackle the HIGH one first — it usually dwarfs the rest.">
          🩹 Leak Board
        </CardTitle>
        <div className="space-y-3">
          {w.leaks.map((l) => {
            const s = SEV[l.severity];
            return (
              <div key={l.key} className={`rounded-lg border ${s.ring} bg-fg/[0.02] p-4`}>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${s.chip}`}>{s.label}</span>
                    <span className="text-sm font-semibold text-fg/90">{l.title}</span>
                  </div>
                  <div className="text-right">
                    <span className="text-sm font-bold text-good">~{usd(l.wastedUsd)}</span>
                    <span className="text-[11px] text-fg/40">
                      {" "}
                      saveable{l.wastedTokens > 0 ? ` · ${compact(l.wastedTokens)} tok` : ""}
                    </span>
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-fg/55">{l.detail}</p>
                <p className="mt-1.5 text-xs leading-relaxed text-fg/75">
                  <span className="font-semibold text-accent">Fix: </span>
                  {l.fix}
                </p>
              </div>
            );
          })}
        </div>
      </Card>

      <Card>
        <CardTitle hint="result tokens pulled into context" help="Which tools ingest the most tokens. Big ingesters (whole-file Reads, broad greps, fat MCP payloads) are prime targets for narrowing.">
          Where tokens are pulled in
        </CardTitle>
        <div className="space-y-2.5">
          {w.topSinks.map((s) => (
            <div key={s.name}>
              <div className="mb-1 flex justify-between text-xs">
                <span className="truncate text-fg/70">{s.name}</span>
                <span className="tabular-nums text-fg/50">
                  {compact(s.tokens)} tok · {s.calls} calls
                </span>
              </div>
              <Bar value={s.tokens} max={sinkMax} color="#60a5fa" />
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
