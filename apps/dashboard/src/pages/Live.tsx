import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Decision, LifecycleEvent } from "@agent-router/schema";
import { adminApi } from "@/lib/api";
import { useAdminEvents } from "@/lib/sse";
import { backendLabel, ms } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Select, SelectItem } from "@/components/base/select/select";
import { TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { TableText, VirtualizedTable } from "@/components/ui/virtualized-table";
import { toast } from "@/components/base/toast/toast";
import { AlertDialog, ModalTrigger } from "@/components/base/modal/modal";
import { Card, EmptyState, ErrorState, LoadingRows, Mono, PageHeader, StatusChip } from "@/components/ui/kit";

const STATUSES = ["all", "queued", "running", "ok", "error", "timeout", "cancelled"];
const Clock = createContext(0);

function LiveClock({ children }: PropsWithChildren) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return <Clock.Provider value={now}>{children}</Clock.Provider>;
}

function LiveElapsed({ createdAt }: { createdAt: number }) {
  return ms(useContext(Clock) - createdAt);
}

export default function Live() {
  const act = useQuery({ queryKey: ["active"], queryFn: adminApi.active, refetchInterval: 4000 });
  const recent = useQuery({ queryKey: ["recent"], queryFn: () => adminApi.decisions({ limit: "40" }), refetchInterval: 4000 });
  const [filter, setFilter] = useState("all");
  const [paused, setPaused] = useState(false);
  const box = useRef<HTMLTableElement>(null);
  useAdminEvents((_t: string, _e: LifecycleEvent) => { void act.refetch(); void recent.refetch(); });

  const rows = useMemo(() => {
    const m = new Map<string, Decision>();
    for (const d of recent.data?.items ?? []) m.set(d.id, d);
    for (const d of act.data ?? []) m.set(d.id, d); // live state wins
    return [...m.values()].sort((a, b) => b.createdAt - a.createdAt).filter((d) => filter === "all" || d.status === filter);
  }, [act.data, recent.data, filter]);
  useEffect(() => { if (!paused) box.current?.scrollTo({ top: 0 }); }, [rows, paused]);

  const refetchActive = act.refetch;
  const cancel = useCallback(async (id: string) => {
    try { await adminApi.cancel(id); toast.success("Cancelled", { description: "The backend process was killed." }); void refetchActive(); }
    catch (e) { toast.error("Could not cancel", { description: (e as Error).message }); }
  }, [refetchActive]);

  return (
    <>
      <PageHeader title="Live requests" description="In-flight and recently finished requests."
        actions={<>
          <Select aria-label="Filter by status" selectedKey={filter} onSelectionChange={(k) => setFilter(String(k))} size="sm">
            {STATUSES.map((s) => <SelectItem key={s} id={s} textValue={s}>{s === "all" ? "All statuses" : s}</SelectItem>)}
          </Select>
          <Button variant="secondary" size="small" onClick={() => setPaused((p) => !p)}>{paused ? "Resume auto-scroll" : "Pause auto-scroll"}</Button>
        </>} />
      <Card className="overflow-hidden" bodyClassName="p-0">
        {act.isError ? <ErrorState error={act.error} onRetry={() => act.refetch()} /> : recent.isLoading ? <div className="p-5"><LoadingRows /></div> : rows.length === 0 ? <EmptyState title="No requests" description="Nothing matches this filter yet." /> : (
          <LiveClock>
            <VirtualizedTable ref={box} aria-label="Live requests" className="max-h-[70vh]">
              <TableHeader>
                <TableColumn isRowHeader width={92}>Status</TableColumn><TableColumn width="1fr" minWidth={110}>Route</TableColumn>
                <TableColumn width={68}>Elapsed</TableColumn><TableColumn width="2fr" minWidth={160}>Workdir</TableColumn>
                <TableColumn width={76}>Mode</TableColumn><TableColumn width={80}>Action</TableColumn>
              </TableHeader>
              <TableBody items={rows} dependencies={[cancel]}>
                {(d) => {
                  const live = d.status === "running" || d.status === "queued";
                  return (
                    <TableRow id={d.id}>
                      <TableCell><StatusChip status={d.status} /></TableCell>
                      <TableCell><TableText>{`${d.virtualModel} → ${backendLabel(d.backend)}/${d.model ?? "?"}`}</TableText></TableCell>
                      <TableCell className="tabular-nums">{live ? <LiveElapsed createdAt={d.createdAt} /> : ms(d.latencyMs)}</TableCell>
                      <TableCell><span className="line-clamp-2 wrap-anywhere" title={d.workdir ?? undefined}><Mono>{d.workdir ?? "–"}</Mono></span></TableCell>
                      <TableCell><Chip variant="caption" color={d.mode === "edit" ? "orange" : "gray"}>{d.mode}</Chip></TableCell>
                      <TableCell>{live && (
                        <ModalTrigger>
                          <Button variant="secondary" size="xs">Cancel</Button>
                          <AlertDialog title="Cancel this request?" description="The agent process is killed immediately. Partial work in edit mode is not rolled back." confirmLabel="Cancel request" cancelLabel="Keep running" onConfirm={() => cancel(d.id)} />
                        </ModalTrigger>)}</TableCell>
                    </TableRow>);
                }}
              </TableBody>
            </VirtualizedTable>
          </LiveClock>)}
      </Card>
    </>
  );
}
