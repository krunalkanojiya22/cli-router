import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RiCheckLine, RiCloseLine, RiFileCopyLine, RiRefreshLine } from "@remixicon/react";
import type { BackendHealth } from "@agent-router/schema";
import { adminApi, gatewayUrl } from "@/lib/api";
import { backendLabel, copy } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Select, SelectItem } from "@/components/base/select/select";
import { ComboBox, ComboBoxItem } from "@/components/base/combobox/combobox";
import { toast } from "@/components/base/toast/toast";
import { Card, ErrorState, LoadingRows, Mono, PageHeader } from "@/components/ui/kit";

type Choice = { backend: string; id: string };

function CliRow({ cli }: { cli: BackendHealth }) {
  return (
    <li className="flex items-start gap-3 rounded-2xl border border-border-button-default p-3">
      {cli.ready
        ? <RiCheckLine className="mt-0.5 size-5 shrink-0 text-foreground-icon-primary" aria-label="ready" />
        : <RiCloseLine className="mt-0.5 size-5 shrink-0 text-foreground-icon-tertiary" aria-label="not ready" />}
      <div className="min-w-0">
        <p className="text-body-medium text-text-primary">{backendLabel(cli.id)}</p>
        {cli.ready ? (
          <p className="text-caption-1-regular text-text-tertiary">
            {cli.version ?? "Installed"} · {cli.loggedIn === false ? "logged out" : cli.loggedIn ? "logged in" : "login unknown"} · {cli.models.length} {cli.models.length === 1 ? "model" : "models"}
          </p>
        ) : (
          <>
            <p className="text-caption-1-regular text-text-secondary">{cli.error}</p>
            {cli.hint && <p className="text-caption-1-regular text-text-tertiary">{cli.hint}</p>}
          </>
        )}
        {cli.modelsError && <p role="status" className="text-caption-1-regular text-text-secondary">{cli.modelsError} You can still type a model ID below.</p>}
      </div>
    </li>
  );
}

function MainModelPicker({ ready, choice, onChange }: { ready: BackendHealth[]; choice: Choice; onChange: (c: Choice) => void }) {
  const models = ready.find((cli) => cli.id === choice.backend)?.models ?? [];
  return (
    <div className="grid grid-cols-[160px_minmax(0,1fr)] items-end gap-3">
      <Select label="CLI" selectedKey={choice.backend} onSelectionChange={(key) => {
        if (typeof key === "string" && key !== choice.backend) onChange({ backend: key, id: "" });
      }} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
        {ready.map((cli) => <SelectItem key={cli.id} id={cli.id} textValue={backendLabel(cli.id)}>{backendLabel(cli.id)}</SelectItem>)}
      </Select>
      <ComboBox aria-label="Main model ID" placeholder="Choose or enter a model ID" className="min-w-0"
        defaultItems={models} allowsCustomValue inputValue={choice.id}
        value={models.some(({ id }) => id === choice.id) ? choice.id : null}
        onInputChange={(id) => onChange({ ...choice, id })} onChange={(key) => { if (typeof key === "string") onChange({ ...choice, id: key }); }}
        emptyMessage="No matching model IDs">
        {(model) => <ComboBoxItem id={model.id} textValue={model.id}>
          <span className="min-w-0 flex-1">
            <span className="block truncate">{model.label}</span>
            {model.label !== model.id && <span className="block truncate text-caption-1-regular text-text-secondary">{model.id}</span>}
          </span>
        </ComboBoxItem>}
      </ComboBox>
    </div>
  );
}

const aliasOf = (c: Choice) => `${c.backend}:${c.id}`;

/** Which discovered models the main model may delegate to. Empty saved list = all of them. */
function ModelSelection({ ready, main, saved, busy, onSave }: {
  ready: BackendHealth[]; main: Choice | null; saved: Choice[]; busy: boolean; onSave: (models: Choice[]) => void;
}) {
  const all = ready.flatMap((cli) => cli.models.map((m) => ({ backend: cli.id, id: m.id, label: m.label })));
  const allAliases = all.map(aliasOf);
  const savedSet = new Set(saved.length ? saved.map(aliasOf) : allAliases);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const current = picked ?? savedSet;
  const mainAlias = main ? aliasOf(main) : null;
  const dirty = !!picked && (picked.size !== savedSet.size || [...picked].some((a) => !savedSet.has(a)));
  const toggle = (alias: string, on: boolean) => {
    const next = new Set(current);
    if (on) next.add(alias); else next.delete(alias);
    setPicked(next);
  };
  const setCli = (cli: BackendHealth, on: boolean) => {
    const next = new Set(current);
    for (const m of cli.models) { if (on) next.add(`${cli.id}:${m.id}`); else next.delete(`${cli.id}:${m.id}`); }
    setPicked(next);
  };
  const save = () => {
    const chosen = new Set(current);
    if (mainAlias) chosen.add(mainAlias); // the main model is always allowed
    const everything = allAliases.every((a) => chosen.has(a));
    onSave(everything ? [] : [...chosen].map((a) => { const i = a.indexOf(":"); return { backend: a.slice(0, i), id: a.slice(i + 1) }; }));
    setPicked(null);
  };
  const enabled = new Set([...current, ...(mainAlias ? [mainAlias] : [])]);
  const count = allAliases.filter((a) => enabled.has(a)).length;

  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <p role="status" className="text-caption-1-regular text-text-secondary">
        {count === allAliases.length ? `All ${count} models are enabled.` : `${count} of ${allAliases.length} models are enabled.`} The main model is always allowed, so it can keep a task itself.
      </p>
      {ready.map((cli) => (
        <fieldset key={cli.id} className="flex flex-col gap-1.5">
          <div className="mb-1 flex items-center justify-between gap-2">
            <legend className="text-body-medium text-text-primary">{backendLabel(cli.id)}</legend>
            <div className="flex gap-1.5">
              <Button variant="secondary" size="xs" aria-label={`Select all ${backendLabel(cli.id)} models`} disabled={cli.models.length === 0}
                onClick={() => setCli(cli, true)}>Select all</Button>
              <Button variant="secondary" size="xs" aria-label={`Clear all ${backendLabel(cli.id)} models`} disabled={cli.models.length === 0}
                onClick={() => setCli(cli, false)}>Clear</Button>
            </div>
          </div>
          <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto rounded-2xl border border-border-button-default p-3">
            {cli.models.length === 0 && <p className="text-caption-1-regular text-text-secondary">No models discovered.</p>}
            {cli.models.map((m) => {
              const alias = `${cli.id}:${m.id}`;
              const isMain = alias === mainAlias;
              return (
                <Checkbox key={alias} isSelected={isMain || current.has(alias)} isDisabled={isMain} onChange={(on) => toggle(alias, on)}>
                  {m.label}{m.label.toLowerCase().includes(m.id.toLowerCase()) ? "" : ` (${m.id})`}{isMain ? " · main model" : ""}
                </Checkbox>
              );
            })}
          </div>
        </fieldset>
      ))}
      <div className="flex gap-2">
        <Button disabled={!dirty || busy} onClick={save}>{busy ? "Saving…" : "Save selection"}</Button>
        <Button variant="secondary" disabled={busy || (saved.length === 0 && !dirty)} onClick={() => { setPicked(null); onSave([]); }}>Use all models</Button>
      </div>
    </div>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-border-button-default px-3 py-1.5">
      <div className="min-w-0"><p className="text-caption-1-regular text-text-tertiary">{label}</p><Mono>{value}</Mono></div>
      <Button variant="secondary" size="xs" leadingIcon={RiFileCopyLine} onClick={async () => toast((await copy(value)) ? "Copied" : "Copy failed. Select and copy manually.")}>Copy</Button>
    </div>
  );
}

export default function Setup() {
  const qc = useQueryClient();
  const health = useQuery({ queryKey: ["health"], queryFn: adminApi.health, refetchInterval: 15_000 });
  const settings = useQuery({ queryKey: ["settings"], queryFn: adminApi.settings });
  const [picked, setPicked] = useState<Choice | null>(null);

  const recheck = useMutation({
    mutationFn: adminApi.refreshHealth,
    onSuccess: (doc) => { qc.setQueryData(["health"], doc); void qc.invalidateQueries({ queryKey: ["settings"] }); },
    onError: (error) => toast.error("Could not check the CLIs", { description: (error as Error).message }),
  });
  const save = useMutation({
    mutationFn: (mainModel: Choice | null) => adminApi.saveSettings({ mainModel }),
    onSuccess: (doc) => {
      setPicked(null);
      qc.setQueryData(["settings"], doc);
      void qc.invalidateQueries({ queryKey: ["health"] });
      toast.success(doc.settings.mainModel ? "Main model saved" : "The main model is now chosen automatically");
    },
    onError: (error) => toast.error("Could not save", { description: (error as Error).message }),
  });

  const saveModels = useMutation({
    mutationFn: (allowedModels: Choice[]) => adminApi.saveSettings({ allowedModels }),
    onSuccess: (doc) => {
      qc.setQueryData(["settings"], doc);
      void qc.invalidateQueries({ queryKey: ["health"] });
      toast.success(doc.settings.allowedModels.length ? "Model selection saved" : "The router may use every model");
    },
    onError: (error) => toast.error("Could not save", { description: (error as Error).message }),
  });

  if (health.isError) return <ErrorState error={health.error} onRetry={() => health.refetch()} />;
  if (!health.data || !settings.data) return <LoadingRows rows={6} />;

  const { backends, main } = health.data;
  const ready = backends.filter((cli) => cli.ready);
  const saved = settings.data.settings.mainModel;
  const current: Choice = picked && ready.some((cli) => cli.id === picked.backend) ? picked
    : main ? { backend: main.backend, id: main.id } : { backend: ready[0]?.id ?? "", id: "" };
  const dirty = !!picked && (picked.backend !== saved?.backend || picked.id.trim() !== saved?.id);

  return (
    <>
      <PageHeader title="Setup" description="Connect your coding CLIs and choose the model that routes every request."
        actions={<Button variant="secondary" size="small" leadingIcon={RiRefreshLine} disabled={recheck.isPending} onClick={() => recheck.mutate()}>{recheck.isPending ? "Checking…" : "Check again"}</Button>} />

      {!health.data.ready && (
        <p role="alert" className="rounded-2xl border border-border-button-default p-4 text-body-regular text-text-primary">
          {ready.length ? "The CLI is ready, but no models were found. Enter a model ID below." : "No CLI is ready yet. Install and log in to Claude Code or Codex below, then check again. One is enough."}
        </p>
      )}

      <Card title="Coding CLIs" description="The router runs requests through these. At least one must be installed and logged in.">
        <ul className="flex flex-col gap-2">{backends.map((cli) => <CliRow key={cli.id} cli={cli} />)}</ul>
      </Card>

      <Card title="Main model" description="It reads each request and delegates it to the best-fit model among everything your CLIs offer.">
        {ready.length === 0 ? <p className="text-body-regular text-text-secondary">Available once a CLI is ready.</p> : (
          <div className="flex max-w-2xl flex-col gap-3">
            <MainModelPicker ready={ready} choice={current} onChange={setPicked} />
            <p role="status" className="text-caption-1-regular text-text-secondary">
              {main ? <>Routing through <Mono>{backendLabel(main.backend)} / {main.id}</Mono>{main.source === "auto" ? (saved ? ". Your saved choice is unavailable, so one was picked automatically." : ", chosen automatically.") : "."}</> : "No main model yet."}
            </p>
            <div className="flex gap-2">
              <Button disabled={!dirty || !current.id.trim() || save.isPending} onClick={() => save.mutate({ backend: current.backend, id: current.id.trim() })}>{save.isPending ? "Saving…" : "Save main model"}</Button>
              <Button variant="secondary" disabled={!saved || save.isPending} onClick={() => save.mutate(null)}>Choose automatically</Button>
            </div>
          </div>
        )}
      </Card>

      {ready.length > 0 && (
        <Card title="Models the router may use" description="Limit delegation and X-Route-Model overrides to the models you tick. Fewer models mean a cheaper, faster routing call.">
          <ModelSelection key={JSON.stringify(settings.data.settings.allowedModels)} ready={ready} main={main ? { backend: main.backend, id: main.id } : null}
            saved={settings.data.settings.allowedModels} busy={saveModels.isPending} onSave={(models) => saveModels.mutate(models)} />
        </Card>
      )}

      <Card title="Connect a client" description="Point Cursor, the OpenAI SDK or curl at the router.">
        <div className="flex max-w-2xl flex-col gap-2">
          <CopyRow label="Base URL" value={`${gatewayUrl()}/v1`} />
          <CopyRow label="Model" value="auto" />
          <p className="text-caption-1-regular text-text-secondary">You need an API key. <Link to="/settings?tab=keys" className="underline">Create one in Settings</Link>. To use the router from another computer on your network, <Link to="/settings" className="underline">turn on network access</Link>.</p>
        </div>
      </Card>
    </>
  );
}
