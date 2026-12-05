import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { RiAddLine, RiCloseLine, RiFolderOpenLine } from "@remixicon/react";
import type { Settings as SettingsData } from "@agent-router/schema";
import { adminApi, isDesktop } from "@/lib/api";
import { Button } from "@/components/base/buttons/button";
import { IconButton } from "@/components/base/buttons/icon-button";
import { Input } from "@/components/base/input/input";
import { NumberField } from "@/components/base/number-field/number-field";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { Tabs, TabList, Tab, TabPanel } from "@/components/base/tabs/tabs";
import { toast } from "@/components/base/toast/toast";
import { Card, ErrorState, LoadingRows, Mono, PageHeader } from "@/components/ui/kit";
import { ApiKeys } from "./Keys";

type Form = Pick<SettingsData, "mode" | "timeoutMs" | "workdir" | "logging">;
const toForm = (s: SettingsData): Form => ({ mode: s.mode, timeoutMs: s.timeoutMs, workdir: s.workdir, logging: s.logging });
const rootProblem = (p: string) => (!p.trim() ? "Enter a path" : !/^(~|\/)/.test(p.trim()) ? "Use an absolute path (or start with ~/)" : /\.\.(\/|$)/.test(p) ? "Parent-directory segments (..) are not allowed" : null);

function General() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: adminApi.settings });
  const [form, setForm] = useState<Form | null>(null);
  const [newRoot, setNewRoot] = useState("");
  useEffect(() => { if (settings.data) setForm(toForm(settings.data.settings)); }, [settings.data]);
  const dirty = useMemo(() => !!settings.data && !!form && JSON.stringify(form) !== JSON.stringify(toForm(settings.data.settings)), [settings.data, form]);

  const save = useMutation({
    mutationFn: (f: Form) => adminApi.saveSettings(f),
    onSuccess: async (doc) => {
      qc.setQueryData(["settings"], doc);
      toast.success("Settings saved");
      // The default workdir must sit inside an allowed root, or every request without X-Workdir is refused.
      const check = await adminApi.checkWorkdir(doc.settings.workdir.default).catch(() => null);
      if (check && !check.ok) toast.error("Default workdir is not usable", { description: check.message });
    },
    onError: (error) => toast.error("Not saved", { description: (error as Error).message }),
  });

  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />;
  if (!settings.data || !form) return <LoadingRows rows={6} />;

  const setWorkdir = (patch: Partial<Form["workdir"]>) => setForm({ ...form, workdir: { ...form.workdir, ...patch } });
  const setLogging = (patch: Partial<Form["logging"]>) => setForm({ ...form, logging: { ...form.logging, ...patch } });
  const addRoot = (p: string) => {
    const problem = rootProblem(p);
    if (problem) return toast.error("Invalid path", { description: problem });
    if (!form.workdir.allowedRoots.includes(p.trim())) setWorkdir({ allowedRoots: [...form.workdir.allowedRoots, p.trim()] });
    setNewRoot("");
  };
  const browse = async () => { const p = await window.agentRouter?.pickDirectory?.(); if (p) addRoot(p); };

  return (
    <div className="flex flex-col gap-4 pt-4">
      <Card title="Workdir allowlist" description="Agents may only run inside these folders. Symlinks and .. are resolved before checking.">
        <div className="flex max-w-2xl flex-col gap-3">
          {form.workdir.allowedRoots.length === 0 && <p className="text-body-regular text-text-secondary">No roots yet. Every workdir will be rejected.</p>}
          <ul className="flex flex-col gap-1.5">{form.workdir.allowedRoots.map((r) => (
            <li key={r} className="flex items-center justify-between gap-2 rounded-xl border border-border-button-default px-3 py-1.5">
              <Mono>{r}</Mono>
              <IconButton aria-label={`Remove ${r}`} icon={RiCloseLine} onClick={() => setWorkdir({ allowedRoots: form.workdir.allowedRoots.filter((x) => x !== r) })} />
            </li>))}</ul>
          <div className="flex items-end gap-2">
            <Input label="Add a root" value={newRoot} onChange={setNewRoot} placeholder="~/projects" className="flex-1" isInvalid={!!newRoot && !!rootProblem(newRoot)} errorMessage={rootProblem(newRoot) ?? undefined}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addRoot(newRoot); } }} />
            <Button variant="secondary" leadingIcon={RiAddLine} onClick={() => addRoot(newRoot)} disabled={!newRoot.trim()}>Add</Button>
            {isDesktop && <Button variant="secondary" leadingIcon={RiFolderOpenLine} onClick={browse}>Browse…</Button>}
          </div>
          <Input label="Default workdir" value={form.workdir.default} onChange={(v) => setWorkdir({ default: v })} hint="Used when a request sends no X-Workdir. Must be inside a root." />
        </div>
      </Card>
      <Card title="Execution defaults">
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <Select label="Default mode" selectedKey={form.mode} onSelectionChange={(k) => setForm({ ...form, mode: k === "edit" ? "edit" : "readonly" })} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
            <SelectItem id="readonly" textValue="Read-only">Read-only (safe)</SelectItem><SelectItem id="edit" textValue="Edit">Edit</SelectItem>
          </Select>
          <NumberField label="Request timeout (seconds)" minValue={1} value={Math.round(form.timeoutMs / 1000)} onChange={(v) => !Number.isNaN(v) && setForm({ ...form, timeoutMs: Math.max(1, v) * 1000 })} />
        </div>
      </Card>
      <Card title="Logs & privacy">
        <div className="flex max-w-2xl flex-col gap-4">
          <NumberField label="Decision log retention (days)" minValue={1} value={form.logging.retentionDays} onChange={(v) => !Number.isNaN(v) && setLogging({ retentionDays: Math.max(1, v) })} />
          <Switch isSelected={form.logging.redactPrompts} onChange={(v) => setLogging({ redactPrompts: v })}>Redact prompts in stored decisions</Switch>
          <Switch isSelected={form.logging.redactResponses} onChange={(v) => setLogging({ redactResponses: v })}>Redact responses in stored decisions</Switch>
        </div>
      </Card>
      <div className="flex gap-2">
        <Button disabled={!dirty || save.isPending} onClick={() => save.mutate(form)}>{save.isPending ? "Saving…" : "Save changes"}</Button>
        <Button variant="secondary" disabled={!dirty} onClick={() => setForm(toForm(settings.data.settings))}>Discard</Button>
      </div>
    </div>
  );
}

export default function Settings() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "keys" ? "keys" : "general";
  return (
    <>
      <PageHeader title="Settings" description="Where agents may run, safety defaults, and API keys. Stored in the app's database."
        actions={isDesktop ? <Button variant="secondary" size="small" onClick={() => window.agentRouter?.revealData?.()}>Reveal data folder</Button> : undefined} />
      <Tabs selectedKey={tab} onSelectionChange={(key) => setParams(key === "keys" ? { tab: "keys" } : {}, { replace: true })}>
        <TabList aria-label="Settings sections"><Tab id="general">General</Tab><Tab id="keys">API keys</Tab></TabList>
        <TabPanel id="general"><General /></TabPanel>
        <TabPanel id="keys" className="flex flex-col gap-4 pt-4"><ApiKeys /></TabPanel>
      </Tabs>
    </>
  );
}
