import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { RiAddLine, RiFileCopyLine } from "@remixicon/react";
import { Area, AreaChart, ResponsiveContainer } from "recharts";
import type { KeyInfo } from "@agent-router/schema";
import { adminApi, gatewayUrl } from "@/lib/api";
import { ago, copy, when } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { NumberField } from "@/components/base/number-field/number-field";
import { Switch } from "@/components/base/switch/switch";
import { Tag, TagGroup } from "@/components/base/tag-group/tag-group";
import { Chip } from "@/components/base/badges/chip";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { AlertDialog, Modal, ModalBody, ModalFooter, ModalHeader, ModalTrigger } from "@/components/base/modal/modal";
import { toast } from "@/components/base/toast/toast";
import { Card, CHART, EmptyState, ErrorState, LoadingRows, Mono, PageHeader } from "@/components/ui/kit";

export default function Keys() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const keys = useQuery({ queryKey: ["keys"], queryFn: adminApi.keys });
  const cfg = useQuery({ queryKey: ["config"], queryFn: adminApi.config });
  const dec = useQuery({ queryKey: ["key-usage"], queryFn: () => adminApi.decisions({ limit: "500", from: String(Date.now() - 24 * 3.6e6) }) });
  const [creating, setCreating] = useState(params.get("new") === "1");
  useEffect(() => { if (params.get("new")) { setCreating(true); setParams({}, { replace: true }); } }, [params, setParams]);
  const [created, setCreated] = useState<{ key: KeyInfo; secret: string } | null>(null);

  const revoke = useMutation({ mutationFn: adminApi.revokeKey, onSuccess: () => { toast.success("Key revoked"); void qc.invalidateQueries({ queryKey: ["keys"] }); } });
  const usage = (name: string) => {
    const buckets = Array.from({ length: 12 }, (_, i) => ({ i, n: 0 })), now = Date.now();
    for (const d of dec.data?.items ?? []) if (d.keyName === name) { const b = 11 - Math.floor((now - d.createdAt) / 7_200_000); if (b >= 0) buckets[b]!.n++; }
    return buckets;
  };

  return (
    <>
      <PageHeader title="API keys" description="Clients authenticate to the gateway with these. Separate from the admin token."
        actions={<Button leadingIcon={RiAddLine} onClick={() => setCreating(true)}>Create key</Button>} />
      <Card bodyClassName="p-0">
        {keys.isError ? <ErrorState error={keys.error} onRetry={() => keys.refetch()} /> : keys.isLoading ? <div className="p-5"><LoadingRows /></div> : !keys.data?.filter((k) => !k.revoked).length ? (
          <EmptyState title="No API keys" description="Create one to point Cursor, Continue or the OpenAI SDK at this gateway." action={<Button onClick={() => setCreating(true)}>Create your first key</Button>} />
        ) : (
          <Table aria-label="API keys" size="sm">
            <TableHeader><TableColumn isRowHeader>Name</TableColumn><TableColumn>Prefix</TableColumn><TableColumn>Created</TableColumn><TableColumn>Last used</TableColumn><TableColumn>Profiles</TableColumn><TableColumn>Rate limit</TableColumn><TableColumn>Edit mode</TableColumn><TableColumn>24h usage</TableColumn><TableColumn>Actions</TableColumn></TableHeader>
            <TableBody>{keys.data.filter((k) => !k.revoked).map((k) => (
              <TableRow key={k.id} id={k.id}>
                <TableCell>{k.name}</TableCell><TableCell><Mono>{k.prefix}…</Mono></TableCell><TableCell>{when(k.createdAt)}</TableCell><TableCell>{k.lastUsedAt ? ago(k.lastUsedAt) : "never"}</TableCell>
                <TableCell>{k.allowedProfiles?.join(", ") ?? "all"}</TableCell><TableCell>{k.rateLimitPerMin ? `${k.rateLimitPerMin}/min` : "none"}</TableCell>
                <TableCell>{k.canEdit ? <Chip variant="caption" color="orange">allowed</Chip> : <Chip variant="caption" color="gray">no</Chip>}</TableCell>
                <TableCell><div role="img" aria-label={`Requests in the last 24 hours for ${k.name}`} className="h-6 w-24"><ResponsiveContainer><AreaChart data={usage(k.name)}><Area dataKey="n" stroke={CHART[0]} fill={CHART[0]} fillOpacity={0.3} isAnimationActive={false} /></AreaChart></ResponsiveContainer></div></TableCell>
                <TableCell><ModalTrigger><Button variant="secondary" size="xs">Revoke</Button>
                  <AlertDialog title={`Revoke “${k.name}”?`} description="Clients using this key will immediately get 401 errors. This cannot be undone." confirmLabel="Revoke key" onConfirm={() => revoke.mutateAsync(k.id)} /></ModalTrigger></TableCell>
              </TableRow>))}</TableBody>
          </Table>)}
      </Card>
      <CreateKey open={creating} onClose={() => setCreating(false)} profiles={Object.keys(cfg.data?.parsed.profiles ?? {})} onCreated={(r) => { setCreating(false); setCreated(r); void qc.invalidateQueries({ queryKey: ["keys"] }); }} />
      <SecretDialog value={created} onClose={() => setCreated(null)} />
    </>
  );
}

export function CreateKey({ open, onClose, profiles, onCreated }: { open: boolean; onClose: () => void; profiles: string[]; onCreated: (r: { key: KeyInfo; secret: string }) => void }) {
  const [name, setName] = useState(""), [rate, setRate] = useState<number | null>(null), [edit, setEdit] = useState(false), [sel, setSel] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setErr("Give the key a name so you can recognise it later."); return; }
    setBusy(true); setErr(null);
    try {
      const r = await adminApi.createKey({ name: name.trim(), canEdit: edit, rateLimitPerMin: rate && rate > 0 ? rate : null, allowedProfiles: sel.size ? [...sel] : null });
      setName(""); setRate(null); setEdit(false); setSel(new Set()); onCreated(r);
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal isOpen={open} onOpenChange={(o) => !o && onClose()}>
      {() => (<>
        <ModalHeader title="Create API key" description="The secret is shown once, right after you create it." />
        <ModalBody>
          <form id="create-key" onSubmit={submit} className="flex flex-col gap-4" noValidate>
            <Input label="Name" value={name} onChange={setName} placeholder="e.g. cursor-laptop" isInvalid={!!err} errorMessage={err ?? undefined} autoFocus />
            <NumberField label="Rate limit (requests per minute, optional)" minValue={0} value={rate ?? NaN} onChange={(v) => setRate(Number.isNaN(v) ? null : v)} />
            {profiles.length > 0 && <TagGroup label="Allowed profiles (none selected = all)" selectionMode="multiple" selectedKeys={sel} onSelectionChange={(s) => setSel(s === "all" ? new Set(profiles) : new Set([...s].map(String)))} size="small">{profiles.map((p) => <Tag key={p} id={p}>{p}</Tag>)}</TagGroup>}
            <Switch isSelected={edit} onChange={setEdit}>May use edit mode (agent can modify files)</Switch>
          </form>
        </ModalBody>
        <ModalFooter><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="create-key" disabled={busy}>{busy ? "Creating…" : "Create key"}</Button></ModalFooter>
      </>)}
    </Modal>
  );
}

export function SecretDialog({ value, onClose }: { value: { key: KeyInfo; secret: string } | null; onClose: () => void }) {
  return (
    <Modal isOpen={!!value} onOpenChange={() => {}} isDismissable={false}>
      {() => value && (<>
        <ModalHeader title="Copy your key now" description="This is the only time the full secret is shown. Store it in a password manager." />
        <ModalBody><div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 rounded-2xl bg-background-secondary-default p-3"><code data-testid="secret" className="min-w-0 flex-1 break-all font-mono text-body-regular text-text-primary">{value.secret}</code>
            <Button variant="secondary" size="small" leadingIcon={RiFileCopyLine} onClick={async () => toast((await copy(value.secret)) ? "Key copied" : "Copy failed — select and copy manually")}>Copy</Button></div>
          <p role="alert" className="text-body-regular text-text-secondary">If you lose it, revoke this key and create a new one.</p>
          <pre className="overflow-auto rounded-2xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary">{`export OPENAI_BASE_URL=${gatewayUrl()}/v1\nexport OPENAI_API_KEY=${value.secret}`}</pre>
        </div></ModalBody>
        <ModalFooter><Button onClick={onClose}>I’ve saved it</Button></ModalFooter>
      </>)}
    </Modal>
  );
}
