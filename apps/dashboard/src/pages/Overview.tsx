import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Link, useNavigate } from "react-router-dom";
import type { LifecycleEvent } from "@agent-router/schema";
import { adminApi } from "@/lib/api";
import { useAdminEvents } from "@/lib/sse";
import { ms, pct, usd, uptime, ago, backendLabel } from "@/lib/format";
import { CHART, Card, EmptyState, ErrorState, Kpi, LoadingRows, PageHeader, StatusChip } from "@/components/ui/kit";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { StatusDot } from "@/components/base/badges/status-dot";

const axis = { stroke: "var(--color-foreground-icon-tertiary)", tick: { fill: "var(--color-text-secondary)" }, fontSize: 12 };
const legendLabel = (label: string) => <span className="text-body-regular text-text-secondary">{label}</span>;
const hour = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const tip = { contentStyle: { background: "var(--color-background-primary-default)", border: "1px solid var(--color-border-button-default)", borderRadius: 12, color: "var(--color-text-primary)" } };

export default function Overview() {
  const qc = useQueryClient(), nav = useNavigate();
  const ov = useQuery({ queryKey: ["overview"], queryFn: adminApi.overview, refetchInterval: 15_000 });
  const be = useQuery({ queryKey: ["backends"], queryFn: adminApi.backends, refetchInterval: 15_000 });
  const feed = useQuery({ queryKey: ["feed"], queryFn: () => adminApi.decisions({ limit: "12" }) });
  const [live, setLive] = useState<LifecycleEvent[]>([]);
  useAdminEvents((_t, e: LifecycleEvent) => {
    setLive((l) => [e, ...l].slice(0, 30));
    if (e.type === "finished" || e.type === "failed" || e.type === "cancelled") { void qc.invalidateQueries({ queryKey: ["overview"] }); void qc.invalidateQueries({ queryKey: ["feed"] }); }
  });

  const backends = useMemo(() => Object.keys(ov.data?.byBackend ?? {}), [ov.data]);
  const series = useMemo(() => (ov.data?.series ?? []).map((s) => ({ ...s, ...s.byBackend, p50: Math.round(s.p50), p95: Math.round(s.p95), errorPct: +(s.errorRate * 100).toFixed(1) })), [ov.data]);
  const donut = useMemo(() => Object.entries(ov.data?.byModel ?? {}).map(([name, value]) => ({ name, value })), [ov.data]);

  if (ov.isError) return <ErrorState error={ov.error} onRetry={() => ov.refetch()} />;
  const o = ov.data;
  return (
    <>
      <PageHeader title="Overview" description={o ? `Gateway up ${uptime(o.uptimeSec)} · last 24 hours` : "Loading…"}
        actions={<Button variant="secondary" size="small" onClick={() => nav("/chat")}>Open chat</Button>} />
      {!o ? <LoadingRows rows={2} /> : (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
          <Kpi label="Requests (24h)" value={o.requests24h.toLocaleString()} />
          <Kpi label="Success rate" value={pct(o.successRate)} />
          <Kpi label="Latency p50 / p95" value={<>{ms(o.p50)} <span className="whitespace-nowrap text-body-regular text-text-tertiary">/ {ms(o.p95)}</span></>} />
          <Kpi label="Estimated cost" value={usd(o.costUsd)} hint="Only where the CLI reports it" />
          <Kpi label="Active runs" value={o.activeRuns} />
          <Kpi label="Queue depth" value={o.queueDepth} />
        </div>
      )}

      <Card title="Backends" bodyClassName="flex flex-wrap gap-3">
        {be.isLoading ? <LoadingRows rows={1} /> : be.isError ? <ErrorState error={be.error} /> : be.data?.filter((b) => b.enabled && b.id !== "fake").length === 0 ? (
          <EmptyState title="No backend enabled" description="Enable one in Models & backends, or open setup." action={<Link to="/onboarding" className="text-body-medium text-text-accent underline">Open setup</Link>} />
        ) : be.data?.filter((b) => b.enabled && b.id !== "fake").map((b) => (
          <div key={b.id} className="flex min-w-56 items-center gap-3 rounded-2xl border border-border-button-default px-4 py-3">
            <StatusDot color={b.ok ? "green" : "yellow"} />
            <div className="min-w-0">
              <p className="text-body-medium text-text-primary">{backendLabel(b.id)}</p>
              <p className="truncate text-caption-1-regular text-text-tertiary">{b.ok ? b.version : b.error ?? "unavailable"} · {b.active}/{b.maxConcurrency} running</p>
            </div>
          </div>
        ))}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Requests over time" description="Stacked by backend">
          {series.length === 0 ? <EmptyState title="No traffic yet" description="Send a request or open Chat." /> : (
            <div role="img" aria-label="Stacked area chart of requests per hour by backend" className="h-64">
              <ResponsiveContainer><AreaChart data={series}>
                <CartesianGrid stroke="var(--color-separator-border)" vertical={false} />
                <XAxis dataKey="t" tickFormatter={hour} {...axis} /><YAxis allowDecimals={false} {...axis} width={32} /><Tooltip labelFormatter={(t) => hour(Number(t))} {...tip} /><Legend formatter={legendLabel} />
                {backends.map((b, i) => <Area key={b} type="monotone" dataKey={b} name={backendLabel(b)} stackId="1" stroke={CHART[i % 5]} fill={CHART[i % 5]} fillOpacity={0.5} />)}
              </AreaChart></ResponsiveContainer>
            </div>)}
        </Card>
        <Card title="Routing distribution" description="Requests by model">
          {donut.length === 0 ? <EmptyState title="Nothing routed yet" /> : (
            <div role="img" aria-label={`Donut chart of routing by model: ${donut.map((d) => `${d.name} ${d.value}`).join(", ")}`} className="h-64">
              <ResponsiveContainer><PieChart>
                <Pie data={donut} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="85%" stroke="var(--color-background-primary-default)" strokeWidth={3}>
                  {donut.map(({ name, value }, i) => <Cell key={name} fill={CHART[i % 5]} aria-label={`${name}: ${value} requests`} />)}
                </Pie><Tooltip {...tip} /><Legend formatter={legendLabel} />
              </PieChart></ResponsiveContainer>
            </div>)}
        </Card>
        <Card title="Latency percentiles" description="p50 and p95, milliseconds">
          {series.length === 0 ? <EmptyState title="No data" /> : (
            <div role="img" aria-label="Line chart of p50 and p95 latency per hour" className="h-56">
              <ResponsiveContainer><LineChart data={series}>
                <CartesianGrid stroke="var(--color-separator-border)" vertical={false} />
                <XAxis dataKey="t" tickFormatter={hour} {...axis} /><YAxis {...axis} width={44} /><Tooltip labelFormatter={(t) => hour(Number(t))} {...tip} /><Legend />
                <Line type="monotone" dataKey="p50" stroke={CHART[0]} strokeWidth={2} dot={series.length === 1} /><Line type="monotone" dataKey="p95" stroke={CHART[2]} strokeWidth={2} dot={series.length === 1} />
              </LineChart></ResponsiveContainer>
            </div>)}
        </Card>
        <Card title="Error rate" description="Percent of requests that did not succeed">
          {series.length === 0 ? <EmptyState title="No data" /> : (
            <div role="img" aria-label="Line chart of hourly error rate" className="h-56">
              <ResponsiveContainer><LineChart data={series}>
                <CartesianGrid stroke="var(--color-separator-border)" vertical={false} />
                <XAxis dataKey="t" tickFormatter={hour} {...axis} /><YAxis unit="%" {...axis} width={44} /><Tooltip labelFormatter={(t) => hour(Number(t))} {...tip} />
                <Line type="monotone" dataKey="errorPct" name="Error %" stroke={CHART[2]} strokeWidth={2} dot={series.length === 1} />
              </LineChart></ResponsiveContainer>
            </div>)}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Latest decisions" actions={<Link className="text-body-medium text-text-accent hover:underline" to="/decisions">View all</Link>}>
          {feed.isLoading ? <LoadingRows /> : feed.isError ? <ErrorState error={feed.error} /> : !feed.data?.items.length ? <EmptyState title="No decisions yet" /> : (
            <ul className="divide-y divide-separator-border">
              {feed.data.items.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0"><p className="truncate text-body-medium text-text-primary">{d.virtualModel} → {d.model ?? "–"}</p>
                    <p className="text-caption-1-regular text-text-tertiary">{backendLabel(d.backend)} · {d.type ?? "?"}/{d.complexity ?? "?"} · {ms(d.latencyMs)} · {ago(d.createdAt)}</p></div>
                  <StatusChip status={d.status} />
                </li>))}
            </ul>)}
        </Card>
        <Card title="Live activity" description="Streaming from the gateway">
          {live.length === 0 ? <EmptyState title="Waiting for activity" description="Lifecycle events appear here as requests run." /> : (
            <ul aria-live="polite" className="max-h-80 divide-y divide-separator-border overflow-y-auto">
              {live.map((e, i) => (
                <li key={i} className="flex items-center gap-3 py-2"><Chip variant="caption" color="cyan">{e.type}</Chip>
                  <span className="truncate font-mono text-caption-1-regular text-text-secondary">{e.decisionId}{e.data?.model ? ` · ${String(e.data.model)}` : ""}</span></li>))}
            </ul>)}
        </Card>
      </div>
    </>
  );
}
