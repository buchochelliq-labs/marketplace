import { hubConfig } from "@/hub.config";

const TIER_STYLE: Record<string, string> = {
  official: "bg-accent-soft text-accent",
  reviewed: "bg-good-soft text-good",
  community: "bg-surface-2 text-muted",
};

export function TierBadge({ tier }: { tier: string }) {
  const t = hubConfig.tiers.find((x) => x.id === tier);
  return (
    <span title={t?.description} className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TIER_STYLE[tier] ?? TIER_STYLE.community}`}>
      {t?.label ?? tier}
    </span>
  );
}

export function VerifiedMark({ verified, className = "" }: { verified: boolean; className?: string }) {
  if (!verified) return null;
  return <span title="Verified publisher" aria-label="verified publisher" className={`text-accent ${className}`}>✔</span>;
}

export function Pill({ children, tone = "plain", title }: { children: React.ReactNode; tone?: "plain" | "warn" | "bad" | "good"; title?: string }) {
  const style = { plain: "bg-surface-2 text-muted", warn: "bg-warn-soft text-warn", bad: "bg-bad-soft text-bad", good: "bg-good-soft text-good" }[tone];
  return <span title={title} className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>{children}</span>;
}

export function Stars({ value, count, size = "sm" }: { value: number | string | null; count?: number; size?: "sm" | "lg" }) {
  const v = value === null ? 0 : Number(value);
  const full = Math.round(v);
  return (
    <span className={`inline-flex items-center gap-1 ${size === "lg" ? "text-lg" : "text-sm"}`} aria-label={value === null ? "no ratings" : `${v.toFixed(1)} out of 5`}>
      <span aria-hidden className="text-star">{"★".repeat(full)}<span className="text-line">{"★".repeat(5 - full)}</span></span>
      {count !== undefined && <span className="text-xs text-muted">{value === null ? "no ratings" : `${v.toFixed(1)} (${count})`}</span>}
    </span>
  );
}

export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function StatusPill({ status }: { status: string }) {
  const tone = { open: "plain", changes_requested: "warn", approved: "good", merged: "good", closed: "bad" }[status] as "plain" | "warn" | "good" | "bad";
  return <Pill tone={tone}>{status.replace("_", " ")}</Pill>;
}
