import { useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { RiDownload2Line } from "@remixicon/react";
import type { Decision } from "@agent-router/schema";
import { adminApi, gatewayUrl } from "@/lib/api";
import { copy, ms, num, usd, when } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { SearchField } from "@/components/base/search-field/search-field";
import { Select, SelectItem } from "@/components/base/select/select";
import { TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { TableText, VirtualizedTable } from "@/components/ui/virtualized-table";
import { Drawer, DrawerBody, DrawerHeader } from "@/components/base/drawer/drawer";
import { Chip } from "@/components/base/badges/chip";
import { Tabs, TabList, Tab, TabPanel } from "@/components/base/tabs/tabs";
import { toast } from "@/components/base/toast/toast";
import { Card, EmptyState, ErrorState, LoadingRows, Mono, PageHeader, StatusChip } from "@/components/ui/kit";

const STATUS = ["all", "ok", "error", "timeout", "cancelled", "running"];
const RANGE: Record<string, number | undefined> = { "1h": 3.6e6, "24h": 8.64e7, "7d": 6.048e8, all: undefined };

function download(name: string, text: string, type: string) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
const csvCell = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export default function Decisions() {
  const [q, setQ] = useState(""), [status, setStatus] = useState("all"), [range, setRange] = useState("24h"), [backend, setBackend] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["decisions", q, status, range, backend],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => adminApi.decisions({
      q: q || undefined, status: status === "all" ? undefined : status, backend: backend === "all" ? undefined : backend,
      from: RANGE[range] ? String(Date.now() - RANGE[range]!) : undefined, cursor: pageParam, limit: "50",
    }),
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);

  const exportCsv = () => {
    const cols = ["id", "createdAt", "keyName", "virtualModel", "profile", "backend", "model", "type", "complexity", "confidence", "mode", "status", "latencyMs", "promptTokens", "completionTokens", "costUsd", "error"] as const;
    download("decisions.csv", [cols.join(","), ...items.map((d) => cols.map((c) => csvCell((d as any)[c])).join(","))].join("\n"), "text/csv");
  };

  return (
    <>
      <PageHeader title="Decisions" description="Every routing decision, with the evidence behind it."
        actions={<>
          <Button variant="secondary" size="small" leadingIcon={RiDownload2Line} onClick={exportCsv} disabled={!items.length}>CSV</Button>
          <Button variant="secondary" size="small" leadingIcon={RiDownload2Line} onClick={() => download("decisions.json", JSON.stringify(items, null, 2), "application/json")} disabled={!items.length}>JSON</Button>
        </>} />
      <Card className="overflow-hidden" bodyClassName="p-0">
        <div className="flex flex-wrap items-end gap-3 p-4">
          <SearchField aria-label="Search decisions" placeholder="Search prompt, model, key…" value={q} onChange={setQ} className="w-72" />
          <Select aria-label="Status" selectedKey={status} onSelectionChange={(k) => setStatus(String(k))} size="sm">{STATUS.map((s) => <SelectItem key={s} id={s} textValue={s}>{s === "all" ? "Any status" : s}</SelectItem>)}</Select>
          <Select aria-label="Backend" selectedKey={backend} onSelectionChange={(k) => setBackend(String(k))} size="sm">{["all", "claude-code", "codex", "fake"].map((s) => <SelectItem key={s} id={s} textValue={s}>{s === "all" ? "Any backend" : s}</SelectItem>)}</Select>
          <Select aria-label="Time range" selectedKey={range} onSelectionChange={(k) => setRange(String(k))} size="sm">{Object.keys(RANGE).map((s) => <SelectItem key={s} id={s} textValue={s}>{s === "all" ? "All time" : `Last ${s}`}</SelectItem>)}</Select>
        </div>
        {query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : query.isLoading ? <div className="p-5"><LoadingRows rows={6} /></div> : !items.length ? <EmptyState title="No decisions match" description="Adjust the filters or send a request." /> : (
          <>
            <VirtualizedTable key={JSON.stringify([q, status, range, backend])} aria-label="Decisions"
              className="max-h-[min(65vh,calc(100vh-15rem))]" selectionMode="single" onRowAction={(k) => setOpen(String(k))}>
              <TableHeader>
                <TableColumn isRowHeader minWidth={128}>Time</TableColumn><TableColumn minWidth={70}>Key</TableColumn>
                <TableColumn minWidth={96}>Virtual model</TableColumn><TableColumn minWidth={122}>Backend / model</TableColumn>
                <TableColumn minWidth={88}>Type</TableColumn><TableColumn minWidth={62}>Latency</TableColumn>
                <TableColumn minWidth={60}>Tokens</TableColumn><TableColumn minWidth={68}>Status</TableColumn>
              </TableHeader>
              <TableBody items={items}>
                {(d) => (
                  <TableRow id={d.id}>
                    <TableCell className="whitespace-nowrap">{when(d.createdAt)}</TableCell>
                    <TableCell><TableText>{d.keyName ?? "–"}</TableText></TableCell>
                    <TableCell><TableText>{d.virtualModel}</TableText></TableCell>
                    <TableCell><TableText>{`${d.backend ?? "–"} / ${d.model ?? "–"}`}</TableText></TableCell>
                    <TableCell>
                      <span className="block truncate" title={d.type ?? undefined}>{d.type ?? "–"}</span>
                      <span className="block truncate text-text-secondary" title={d.complexity ?? undefined}>{d.complexity ?? "–"}</span>
                    </TableCell>
                    <TableCell className="tabular-nums">{ms(d.latencyMs)}</TableCell>
                    <TableCell className="tabular-nums">{num((d.promptTokens ?? 0) + (d.completionTokens ?? 0))}{d.usageEstimated ? "~" : ""}</TableCell>
                    <TableCell><StatusChip status={d.status} /></TableCell>
                  </TableRow>)}
              </TableBody>
            </VirtualizedTable>
            {query.hasNextPage && <div className="flex justify-center p-3"><Button variant="secondary" size="small" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>{query.isFetchingNextPage ? "Loading…" : "Load more"}</Button></div>}
          </>)}
      </Card>
      <DecisionDrawer id={open} onClose={() => setOpen(null)} />
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="flex flex-col gap-2"><h3 className="text-body-medium text-text-primary">{title}</h3>{children}</section>;
}
const Pre = ({ children }: { children: string }) => <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary">{children}</pre>;

function DecisionDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ["decision", id], queryFn: () => adminApi.decision(id!), enabled: !!id });
  const [redact, setRedact] = useState(true);
  const d = q.data as (Decision & { details?: any }) | undefined;
  const curl = d && `curl ${gatewayUrl()}/v1/chat/completions \\\n  -H "Authorization: Bearer $ROUTER_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Mode: ${d.mode}" \\\n  -d '${JSON.stringify({ model: d.virtualModel, messages: [{ role: "user", content: d.details?.promptPreview ?? "" }] }).replace(/'/g, "'\\''")}'`;
  return (
    <Drawer isOpen={!!id} onOpenChange={(o) => !o && onClose()} size="lg">
      {() => (<>
        <DrawerHeader title={d ? `${d.virtualModel} → ${d.model ?? "?"}` : "Decision"} description={d?.id} />
        <DrawerBody>
          {q.isLoading ? <LoadingRows /> : q.isError ? <ErrorState error={q.error} /> : d && (
            <Tabs>
              <TabList aria-label="Decision sections"><Tab id="route">Routing</Tab><Tab id="io">Prompt & response</Tab><Tab id="raw">Raw events</Tab></TabList>
              <TabPanel id="route" className="flex flex-col gap-5 pt-4">
                <div className="flex flex-wrap gap-2"><StatusChip status={d.status} /><Chip variant="caption" color="cyan">{d.profile}</Chip><Chip variant="caption" color="gray">{d.mode}</Chip>
                  {d.details?.memory === "native" && <Chip variant="caption" color="gray">CLI session resumed</Chip>}
                  {d.details?.memory === "handoff" && <Chip variant="caption" color="gray">Conversation handoff</Chip>}
                  {d.details?.llmClassifierUsed && <Chip variant="caption" color="purple">LLM classifier used</Chip>}</div>
                {d.error && <p role="alert" className="rounded-2xl bg-background-secondary-default p-3 text-body-regular text-text-primary">{d.error}</p>}
                <Section title="Classification">
                  <p className="text-body-regular text-text-secondary">type <b>{d.type}</b> · complexity <b>{d.complexity}</b> · confidence <b>{d.confidence}</b> · source <b>{d.details?.classification?.source}</b></p>
                  <p className="text-body-regular text-text-secondary">{d.details?.reason}</p>
                </Section>
                <Section title="Rules evaluated">
                  {!d.details?.evaluations?.length ? <p className="text-body-regular text-text-tertiary">No rules ran (override or empty profile).</p> : (
                    <ol className="flex flex-col gap-2">{d.details.evaluations.map((e: any, i: number) => (
                      <li key={i} className="rounded-2xl border border-border-button-default p-3">
                        <div className="flex items-center gap-2"><Chip variant="caption" color={e.matched ? "lime" : "gray"}>{e.matched ? "matched" : "no match"}</Chip><span className="text-body-medium">{e.name}</span></div>
                        <ul className="mt-1 text-caption-1-regular text-text-secondary">{e.checks.map((c: any, j: number) => <li key={j}>{c.pass ? "✓" : "✗"} {c.field}: {c.detail}</li>)}</ul>
                      </li>))}</ol>)}
                </Section>
                <Section title="Fallbacks tried">
                  {d.details?.fallbacksTried?.length ? <ul>{d.details.fallbacksTried.map((f: any, i: number) => <li key={i} className="text-body-regular text-text-secondary"><b>{f.model}</b>: {f.error}</li>)}</ul> : <p className="text-body-regular text-text-tertiary">None.</p>}
                </Section>
                <Section title="Features"><Pre>{JSON.stringify(d.details?.features, null, 2)}</Pre></Section>
                <Section title="Tool activity">{d.details?.toolActivity?.length ? <ul>{d.details.toolActivity.map((t: any, i: number) => <li key={i} className="text-body-regular text-text-secondary"><Mono>{t.tool}</Mono> {t.summary}</li>)}</ul> : <p className="text-body-regular text-text-tertiary">None.</p>}</Section>
                <p className="text-caption-1-regular text-text-tertiary">{ms(d.latencyMs)} · {num(d.promptTokens)} in / {num(d.completionTokens)} out{d.usageEstimated ? " (estimated)" : ""} · {usd(d.costUsd)}</p>
              </TabPanel>
              <TabPanel id="io" className="flex flex-col gap-4 pt-4">
                <Button variant="secondary" size="small" onClick={() => setRedact((r) => !r)}>{redact ? "Show contents" : "Redact contents"}</Button>
                <Section title="Prompt (preview)"><Pre>{redact ? "[hidden — press “Show contents”]" : d.details?.promptPreview ?? ""}</Pre></Section>
                <Section title="Response (preview)"><Pre>{redact ? "[hidden]" : d.details?.responsePreview ?? ""}</Pre></Section>
                <Button variant="secondary" size="small" onClick={async () => toast((await copy(curl ?? "")) ? "cURL copied" : "Copy failed")}>Copy cURL replay</Button>
              </TabPanel>
              <TabPanel id="raw" className="pt-4"><Pre>{JSON.stringify(d.details?.rawEvents ?? [], null, 2)}</Pre></TabPanel>
            </Tabs>)}
        </DrawerBody>
      </>)}
    </Drawer>
  );
}
