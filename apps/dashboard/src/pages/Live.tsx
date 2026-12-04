import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Decision, LifecycleEvent } from "@agent-router/schema";
import { adminApi } from "@/lib/api";
import { useAdminEvents } from "@/lib/sse";
import { ms } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Select, SelectItem } from "@/components/base/select/select";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { toast } from "@/components/base/toast/toast";
import { AlertDialog, ModalTrigger } from "@/components/base/modal/modal";
import { Card, EmptyState, ErrorState, LoadingRows, Mono, PageHeader, StatusChip } from "@/components/ui/kit";

const STATUSES = ["all", "queued", "running", "ok", "error", "timeout", "cancelled"];

export default function Live() {
  const act = useQuery({ queryKey: ["active"], queryFn: adminApi.active, refetchInterval: 4000 });
  const recent = useQuery({ queryKey: ["recent"], queryFn: () => adminApi.decisions({ limit: "40" }), refetchInterval: 4000 });
  const [filter, setFilter] = useState("all");
  const [paused, setPaused] = useState(false);
  const [now, setNow] = useState(Date.now());
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, []);
  useAdminEvents((_t: string, _e: LifecycleEvent) => { void act.refetch(); void recent.refetch(); });

  const rows = useMemo(() => {
    const m = new Map<string, Decision>();
    for (const d of recent.data?.items ?? []) m.set(d.id, d);
    for (const d of act.data ?? []) m.set(d.id, d); // live state wins
    return [...m.values()].sort((a, b) => b.createdAt - a.createdAt).filter((d) => filter === "all" || d.status === filter);
  }, [act.data, recent.data, filter]);
  useEffect(() => { if (!paused) box.current?.scrollTo({ top: 0 }); }, [rows, paused]);

  const cancel = async (id: string) => { try { await adminApi.cancel(id); toast.success("Cancelled", { description: "The backend process was killed." }); void act.refetch(); } catch (e) { toast.error("Could not cancel", { description: (e as Error).message }); } };

  return (
    <>
      <PageHeader title="Live requests" description="In-flight and recently finished requests."
        actions={<>
          <Select aria-label="Filter by status" selectedKey={filter} onSelectionChange={(k) => setFilter(String(k))} size="sm">
            {STATUSES.map((s) => <SelectItem key={s} id={s} textValue={s}>{s === "all" ? "All statuses" : s}</SelectItem>)}
          </Select>
          <Button variant="secondary" size="small" onClick={() => setPaused((p) => !p)}>{paused ? "Resume auto-scroll" : "Pause auto-scroll"}</Button>
        </>} />
      <Card bodyClassName="p-0">
        {act.isError ? <ErrorState error={act.error} onRetry={() => act.refetch()} /> : recent.isLoading ? <div className="p-5"><LoadingRows /></div> : rows.length === 0 ? <EmptyState title="No requests" description="Nothing matches this filter yet." /> : (
          <div ref={box} className="max-h-[70vh] overflow-y-auto">
            <Table aria-label="Live requests" size="sm">
              <TableHeader>
                <TableColumn isRowHeader>Status</TableColumn><TableColumn>Route</TableColumn><TableColumn>Elapsed</TableColumn>
                <TableColumn>Workdir</TableColumn><TableColumn>Mode</TableColumn><TableColumn>Action</TableColumn>
              </TableHeader>
              <TableBody>
                {rows.map((d) => {
                  const live = d.status === "running" || d.status === "queued";
                  return (
                    <TableRow key={d.id} id={d.id}>
                      <TableCell><StatusChip status={d.status} /></TableCell>
                      <TableCell>{d.virtualModel} → <b className="font-medium">{d.backend ?? "?"}</b>/{d.model ?? "?"}</TableCell>
                      <TableCell className="tabular-nums">{live ? ms(now - d.createdAt) : ms(d.latencyMs)}</TableCell>
                      <TableCell><Mono>{d.workdir ?? "–"}</Mono></TableCell>
                      <TableCell><Chip variant="caption" color={d.mode === "edit" ? "orange" : "gray"}>{d.mode}</Chip></TableCell>
                      <TableCell>{live && (
                        <ModalTrigger>
                          <Button variant="secondary" size="xs">Cancel</Button>
                          <AlertDialog title="Cancel this request?" description="The agent process is killed immediately. Partial work in edit mode is not rolled back." confirmLabel="Cancel request" cancelLabel="Keep running" onConfirm={() => cancel(d.id)} />
                        </ModalTrigger>)}</TableCell>
                    </TableRow>);
                })}
              </TableBody>
            </Table>
          </div>)}
      </Card>
    </>
  );
}
