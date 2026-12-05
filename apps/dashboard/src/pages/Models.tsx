import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RiAddLine, RiDeleteBinLine, RiEditLine } from "@remixicon/react";
import { adminApi } from "@/lib/api";
import { patchConfig } from "@/lib/configPatch";
import type { RouterConfig } from "@agent-router/schema";
import { Button } from "@/components/base/buttons/button";
import { IconButton } from "@/components/base/buttons/icon-button";
import { Input } from "@/components/base/input/input";
import { NumberField } from "@/components/base/number-field/number-field";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { AlertDialog, Modal, ModalBody, ModalFooter, ModalHeader, ModalTrigger } from "@/components/base/modal/modal";
import { toast } from "@/components/base/toast/toast";
import { Card, EmptyState, ErrorState, LoadingRows, Mono, PageHeader } from "@/components/ui/kit";

type Issue = { path: string; message: string };

export default function Models() {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ["config"], queryFn: adminApi.config });
  const be = useQuery({ queryKey: ["backends"], queryFn: adminApi.backends });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["config"] }); void qc.invalidateQueries({ queryKey: ["backends"] }); };
  const [checkOut, setCheckOut] = useState<Record<string, string>>({});
  const [verify, setVerify] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ alias: string; backend: string; id: string; notes: string; isNew: boolean } | null>(null);
  const [vmEdit, setVmEdit] = useState<{ name: string; profile: string } | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);

  const saveBackend = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => patchConfig(cfg.data!.raw, (doc) => { for (const [k, v] of Object.entries(patch)) { if (v === "" || v === undefined) doc.deleteIn(["backends", id, k]); else doc.setIn(["backends", id, k], v); } }),
    onSuccess: (r) => { if (r.ok) { toast.success("Backend updated"); refresh(); } else toast.error("Not saved", { description: r.issues[0]?.message }); },
  });
  const check = useMutation({
    mutationFn: (id: string) => adminApi.checkBackend(id),
    onSuccess: (r) => { setCheckOut((o) => ({ ...o, [r.id]: r.ok ? `OK · ${r.version ?? "version unknown"}` : `Failed · ${r.error ?? "unknown error"}` })); refresh(); },
  });
  const saveModel = useMutation({
    mutationFn: (m: NonNullable<typeof editing>) => adminApi.putModel(m.alias, { backend: m.backend, id: m.id, ...(m.notes ? { notes: m.notes } : {}) }),
    onSuccess: (r) => { if (r.ok) { setEditing(null); setIssues([]); toast.success("Model saved"); refresh(); } else setIssues(r.issues); },
  });
  const saveVm = useMutation({
    mutationFn: (v: NonNullable<typeof vmEdit>) => adminApi.putVirtual(v.name, { profile: v.profile }),
    onSuccess: (r) => { if (r.ok) { setVmEdit(null); setIssues([]); toast.success("Virtual model saved"); refresh(); } else setIssues(r.issues); },
  });
  const saveAuto = useMutation({
    mutationFn: async ({ profile, primary, economy }: { profile: string; primary?: string; economy?: string | null }) => {
      const fresh = await adminApi.config();
      const result = await patchConfig(fresh.raw, (doc) => {
        if (primary) doc.setIn(["profiles", profile, "default", "route"], primary);
        if (economy) doc.setIn(["profiles", profile, "economy"], economy);
        if (economy === null) doc.deleteIn(["profiles", profile, "economy"]);
      });
      if (!result.ok) throw new Error(result.issues[0]?.message);
      await qc.invalidateQueries({ queryKey: ["config"] });
      toast.success("Auto routing updated");
    },
    onError: (error) => toast.error("Could not update Auto", { description: error.message }),
  });

  if (cfg.isError) return <ErrorState error={cfg.error} onRetry={() => cfg.refetch()} />;
  if (!cfg.data || !be.data) return <LoadingRows rows={5} />;
  const c: RouterConfig = cfg.data.parsed;
  const backendIds = Object.keys(c.backends), profiles = Object.keys(c.profiles);
  const autoProfile = c.virtual_models.auto?.profile;
  const auto = autoProfile ? c.profiles[autoProfile] : undefined;
  const modelAliases = Object.keys(c.models);

  return (
    <>
      <PageHeader title="Models & backends" description="Concrete model ids live in router.yaml. Nothing is hardcoded." />

      {auto && autoProfile && <Card title="Auto routing" description="The primary handles general work. Auto can use an economy model for lightweight tasks and applies any configured routing rules.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="Primary model" selectedKey={auto.default.route} isDisabled={saveAuto.isPending}
            onSelectionChange={(key) => { if (key && key !== auto.default.route) saveAuto.mutate({ profile: autoProfile, primary: String(key) }); }}
            triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
            {modelAliases.map((alias) => <SelectItem key={alias} id={alias} isDisabled={!c.backends[c.models[alias]!.backend]?.enabled}>{alias}</SelectItem>)}
          </Select>
          <Select label="Economy model" selectedKey={auto.economy ?? ":none"} isDisabled={saveAuto.isPending}
            onSelectionChange={(key) => { if (key) saveAuto.mutate({ profile: autoProfile, economy: key === ":none" ? null : String(key) }); }}
            triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
            {[<SelectItem key=":none" id=":none">Use primary model</SelectItem>, ...modelAliases.filter((alias) => alias !== auto.default.route || alias === auto.economy).map((alias) =>
              <SelectItem key={alias} id={alias} isDisabled={!c.backends[c.models[alias]!.backend]?.enabled}>{alias}</SelectItem>)]}
          </Select>
        </div>
      </Card>}

      <Card title="Backends">
        <div className="flex flex-col gap-3">
          {be.data.map((b) => (
            <div key={b.id} className="rounded-2xl border border-border-button-default p-4">
              <div className="flex flex-wrap items-center gap-4">
                <StatusDot color={!b.enabled ? "indigo" : b.ok ? "green" : "yellow"} />
                <div className="min-w-40"><p className="text-body-medium text-text-primary">{b.id}</p><p className="text-caption-1-regular text-text-tertiary">{!b.enabled ? "disabled" : b.ok ? b.version : b.error}</p></div>
                <Switch isSelected={b.enabled} onChange={(v) => saveBackend.mutate({ id: b.id, patch: { enabled: v } })}>Enabled</Switch>
                <NumberField aria-label={`${b.id} max concurrency`} label="Max concurrency" minValue={1} maxValue={64} value={b.maxConcurrency} onChange={(v) => !Number.isNaN(v) && v !== b.maxConcurrency && saveBackend.mutate({ id: b.id, patch: { maxConcurrency: v } })} />
                {b.id !== "fake" && <CommandField id={b.id} value={b.command ?? ""} onSave={(v) => saveBackend.mutate({ id: b.id, patch: { command: v } })} />}
                <div className="ml-auto flex items-center gap-2"><span className="text-caption-1-regular text-text-tertiary">{b.active}/{b.maxConcurrency} running</span>
                  <Button variant="secondary" size="small" onClick={() => check.mutate(b.id)} disabled={check.isPending}>Run check</Button></div>
              </div>
              {checkOut[b.id] && <pre aria-live="polite" className="mt-3 rounded-xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary">{checkOut[b.id]}</pre>}
            </div>))}
        </div>
      </Card>

      <Card title="Models" description="Aliases used by rules. Verify sends a tiny prompt to the real CLI." actions={<Button size="small" leadingIcon={RiAddLine} onClick={() => { setIssues([]); setEditing({ alias: "", backend: backendIds[0] ?? "", id: "", notes: "", isNew: true }); }}>Add model</Button>} bodyClassName="p-0">
        {Object.keys(c.models).length === 0 ? <EmptyState title="No models" description="Add a model alias, then route to it from a rule." /> : (
          <Table aria-label="Models" size="sm">
            <TableHeader><TableColumn isRowHeader>Alias</TableColumn><TableColumn>Backend</TableColumn><TableColumn>Concrete model id</TableColumn><TableColumn>Notes</TableColumn><TableColumn>Verify</TableColumn><TableColumn>Actions</TableColumn></TableHeader>
            <TableBody>{Object.entries<any>(c.models).map(([alias, m]) => (
              <TableRow key={alias} id={alias}>
                <TableCell>{alias}</TableCell><TableCell>{m.backend}</TableCell><TableCell><Mono>{m.id}</Mono></TableCell><TableCell>{m.notes ?? ""}</TableCell>
                <TableCell><div className="flex items-center gap-2"><Button variant="secondary" size="xs" onClick={async () => { setVerify((v) => ({ ...v, [alias]: "checking…" })); try { const r = await adminApi.verifyModel(alias); setVerify((v) => ({ ...v, [alias]: r.ok ? `✓ ${r.output?.trim().slice(0, 40)}` : `✗ ${r.error}` })); } catch (e) { setVerify((v) => ({ ...v, [alias]: `✗ ${(e as Error).message}` })); } }}>Verify</Button><span aria-live="polite" className="max-w-56 truncate text-caption-1-regular text-text-secondary">{verify[alias]}</span></div></TableCell>
                <TableCell><div className="flex gap-1">
                  <IconButton aria-label={`Edit ${alias}`} icon={RiEditLine} onClick={() => { setIssues([]); setEditing({ alias, backend: m.backend, id: m.id, notes: m.notes ?? "", isNew: false }); }} />
                  <ModalTrigger><IconButton aria-label={`Delete ${alias}`} icon={RiDeleteBinLine} />
                    <AlertDialog title={`Delete ${alias}?`} description="Rules still routing to it will make the config invalid, and the delete will be rejected." confirmLabel="Delete" onConfirm={async () => { const r = await adminApi.deleteModel(alias); if (r.ok) { toast.success("Deleted"); refresh(); } else { toast.error("Cannot delete", { description: r.issues[0]?.message }); throw new Error("rejected"); } }} /></ModalTrigger>
                </div></TableCell>
              </TableRow>))}</TableBody>
          </Table>)}
      </Card>

      <Card title="Virtual models" description="What clients put in the `model` field." actions={<Button size="small" leadingIcon={RiAddLine} onClick={() => { setIssues([]); setVmEdit({ name: "", profile: profiles[0] ?? "" }); }}>Add</Button>} bodyClassName="p-0">
        <Table aria-label="Virtual models" size="sm">
          <TableHeader><TableColumn isRowHeader>Name</TableColumn><TableColumn>Profile</TableColumn><TableColumn>Actions</TableColumn></TableHeader>
          <TableBody>{Object.entries<any>(c.virtual_models).map(([name, v]) => (
            <TableRow key={name} id={name}><TableCell>{name}</TableCell><TableCell>{v.profile}</TableCell>
              <TableCell><div className="flex gap-1"><IconButton aria-label={`Edit ${name}`} icon={RiEditLine} onClick={() => { setIssues([]); setVmEdit({ name, profile: v.profile }); }} />
                <IconButton aria-label={`Delete ${name}`} icon={RiDeleteBinLine} onClick={async () => { const r = await adminApi.deleteVirtual(name); if (r.ok) { toast.success("Deleted"); refresh(); } else toast.error("Cannot delete", { description: r.issues[0]?.message }); }} /></div></TableCell></TableRow>))}</TableBody>
        </Table>
        <div className="border-t border-separator-border p-5"><p className="mb-2 text-body-medium text-text-primary">Preview: <Mono>GET /v1/models</Mono></p>
          <pre className="rounded-xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary">{JSON.stringify({ object: "list", data: Object.keys(c.virtual_models).map((id) => ({ id, object: "model", owned_by: "agent-router" })) }, null, 2)}</pre></div>
      </Card>

      <Modal isOpen={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        {() => editing && (<>
          <ModalHeader title={editing.isNew ? "Add model" : `Edit ${editing.alias}`} />
          <ModalBody><div className="flex flex-col gap-4">
            <Input label="Alias" value={editing.alias} onChange={(v) => setEditing({ ...editing, alias: v })} isDisabled={!editing.isNew} hint="Letters, digits, . _ -" />
            <Select label="Backend" selectedKey={editing.backend} onSelectionChange={(k) => setEditing({ ...editing, backend: String(k) })} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">{backendIds.map((b) => <SelectItem key={b} id={b} textValue={b}>{b}</SelectItem>)}</Select>
            <Input label="Concrete model id" value={editing.id} onChange={(v) => setEditing({ ...editing, id: v })} hint="Exactly what the CLI accepts for --model" />
            <Input label="Notes" value={editing.notes} onChange={(v) => setEditing({ ...editing, notes: v })} />
            {issues.map((i) => <p key={i.path} role="alert" className="text-caption-1-regular text-text-primary">{i.path}: {i.message}</p>)}
          </div></ModalBody>
          <ModalFooter><Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button onClick={() => saveModel.mutate(editing)} disabled={!editing.alias || !editing.id || saveModel.isPending}>Save</Button></ModalFooter>
        </>)}
      </Modal>
      <Modal isOpen={!!vmEdit} onOpenChange={(o) => !o && setVmEdit(null)} size="sm">
        {() => vmEdit && (<>
          <ModalHeader title="Virtual model" />
          <ModalBody><div className="flex flex-col gap-4">
            <Input label="Name" value={vmEdit.name} onChange={(v) => setVmEdit({ ...vmEdit, name: v })} hint="What clients send as `model`" />
            <Select label="Profile" selectedKey={vmEdit.profile} onSelectionChange={(k) => setVmEdit({ ...vmEdit, profile: String(k) })} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">{profiles.map((p) => <SelectItem key={p} id={p} textValue={p}>{p}</SelectItem>)}</Select>
            {issues.map((i) => <p key={i.path} role="alert" className="text-caption-1-regular text-text-primary">{i.path}: {i.message}</p>)}
          </div></ModalBody>
          <ModalFooter><Button variant="secondary" onClick={() => setVmEdit(null)}>Cancel</Button><Button onClick={() => saveVm.mutate(vmEdit)} disabled={!vmEdit.name || saveVm.isPending}>Save</Button></ModalFooter>
        </>)}
      </Modal>
    </>
  );
}

function CommandField({ id, value, onSave }: { id: string; value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <Input aria-label={`${id} command path`} label="Command" value={v} onChange={setV} onBlur={() => v !== value && onSave(v)} className="w-48" />;
}
