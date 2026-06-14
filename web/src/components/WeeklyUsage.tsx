import { useEffect, useState } from "react";
import type { Weekly } from "../types.js";
import { Card, HelpTip } from "./ui.js";
import { usd } from "../lib.js";

function fmtReset(ms: number): string {
  if (ms <= 0) return "resetting…";
  const totalMin = Math.floor(ms / 60000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d >= 1) return `${d}d ${h}h`;
  return `${h}h ${m}m`;
}

export function WeeklyUsage({ w }: { w: Weekly }) {
  const [ms, setMs] = useState(w.resetsInMs);
  useEffect(() => {
    const tick = () => setMs(w.windowEnd - Date.now());
    tick();
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, [w.windowEnd]);

  const denom = w.configured ? w.limit : w.peak;
  const pct = denom > 0 ? Math.min(1, w.used / denom) : 0;
  const color = pct >= 0.9 ? "#f87171" : pct >= 0.7 ? "#fbbf24" : "#34d399";

  return (
    <Card>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-fg/80">
          <span>⏳ Weekly Usage</span>
          <HelpTip text="Estimated value used in the current weekly window (across all projects), vs your configured weekly limit. The transcripts don't expose your real plan quota — set weeklyLimitUsd in usage-collector.config.json to track it; until then the bar compares against your busiest week. The countdown shows when the window resets (weekResetWeekday/Hour in config)." />
          <span className="text-xs font-normal text-fg/45">resets in {fmtReset(ms)}</span>
        </div>
        <div className="text-xs text-fg/55 tabular-nums">
          <span className="font-semibold text-fg/85">{usd(w.used)}</span>
          {w.configured
            ? ` / ${usd(w.limit)} limit · ${Math.round(pct * 100)}%`
            : w.peak > 0
              ? ` · ${Math.round(pct * 100)}% of your busiest week`
              : " this week"}
        </div>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-fg/10">
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${Math.max(2, pct * 100)}%`, background: color }}
        />
      </div>
      {!w.configured && (
        <p className="mt-2 text-[11px] text-fg/40">
          Showing this week vs your busiest week. Set <code className="text-fg/60">weeklyLimitUsd</code> in{" "}
          <code className="text-fg/60">usage-collector.config.json</code> to track your real weekly limit.
        </p>
      )}
    </Card>
  );
}
