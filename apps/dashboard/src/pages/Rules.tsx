import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import YAML from "yaml";
import { diffLines } from "diff";
import { Button as AriaButton, GridList, GridListItem, useDragAndDrop } from "react-aria-components";
import type { Selection } from "react-aria-components";
import { RiAddLine, RiArrowDownLine, RiArrowUpLine, RiCloseLine, RiDraggable, RiDeleteBinLine } from "@remixicon/react";
import { TASK_TYPES, COMPLEXITIES, CONTEXT_SIZES, MODES, type Simulation } from "@agent-router/schema";
import { adminApi, type ConfigIssue } from "@/lib/api";
import { ago } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { IconButton } from "@/components/base/buttons/icon-button";
import { Input } from "@/components/base/input/input";
import { Textarea } from "@/components/base/textarea/textarea";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { NumberField } from "@/components/base/number-field/number-field";
import { Tag, TagGroup } from "@/components/base/tag-group/tag-group";
import { Tabs, TabList, Tab, TabPanel } from "@/components/base/tabs/tabs";
import { Chip } from "@/components/base/badges/chip";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { toast } from "@/components/base/toast/toast";
import { cx } from "@/utils/cx";
import { Card, EmptyState, ErrorState, LoadingRows, PageHeader } from "@/components/ui/kit";

interface When { type?: string[]; complexity?: string[]; contextSize?: string[]; keywords?: string[]; regex?: string; mode?: string[] }
interface RuleD { _id: string; name: string; when: When; route: string; fallbacks: string[] }
interface ProfileD {
  classifier: { llmFallback: boolean; confidenceThreshold: number; model?: string; timeoutMs?: number };
  economy?: string;
  mode?: string; default: { route: string; fallbacks: string[] }; rules: RuleD[];
}
let uid = 0;
const withIds = (p: any): ProfileD => ({ ...p, rules: (p.rules ?? []).map((r: any) => ({ ...r, _id: `r${++uid}`, fallbacks: r.fallbacks ?? [], when: r.when ?? {} })) });
const stripIds = (p: ProfileD) => {
  const clean = (w: When) => Object.fromEntries(Object.entries(w).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0) && v !== ""));
  return { ...p, rules: p.rules.map(({ _id, ...r }) => ({ ...r, when: clean(r.when), fallbacks: r.fallbacks })) };
};
const sel = (s: Selection): string[] => (s === "all" ? [] : [...s].map(String));

function MultiTags({ label, options, value, onChange }: { label: string; options: readonly string[]; value: string[] | undefined; onChange: (v: string[]) => void }) {
  return (
    <TagGroup label={label} selectionMode="multiple" selectedKeys={new Set(value ?? [])} onSelectionChange={(s) => onChange(sel(s))} size="small">
      {options.map((o) => <Tag key={o} id={o}>{o}</Tag>)}
    </TagGroup>
  );
}

export default function Rules() {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ["config"], queryFn: adminApi.config });
  const hist = useQuery({ queryKey: ["history"], queryFn: adminApi.history });
  const [profile, setProfile] = useState<string>("");
  const [draft, setDraft] = useState<ProfileD | null>(null);
  const [orig, setOrig] = useState<string>("");
  const [selected, setSelected] = useState<string | null>(null);
  const [issues, setIssues] = useState<ConfigIssue[]>([]);
  const [showDiff, setShowDiff] = useState(false);

  // (Re)load the draft whenever the saved config or the chosen profile changes.
  useEffect(() => {
    if (!cfg.data) return;
    const names = Object.keys(cfg.data.parsed.profiles);
    const name = profile && names.includes(profile) ? profile : names[0] ?? "";
    if (name !== profile) setProfile(name);
    if (!name) return;
    const p = withIds(cfg.data.parsed.profiles[name]);
    setDraft(p); setOrig(JSON.stringify(stripIds(p))); setIssues([]);
    setSelected((s) => (p.rules.some((r) => r._id === s) ? s : p.rules[0]?._id ?? null));
  }, [cfg.data, profile]);

  const models = useMemo(() => Object.keys(cfg.data?.parsed.models ?? {}), [cfg.data]);
  const dirty = !!draft && JSON.stringify(stripIds(draft)) !== orig;

  const nextYaml = useMemo(() => {
    if (!cfg.data || !draft) return "";
    const doc = YAML.parseDocument(cfg.data.raw);
    doc.setIn(["profiles", profile], doc.createNode(stripIds(draft)));
    return doc.toString();
  }, [cfg.data, draft, profile]);

  const validate = useMutation({
    mutationFn: () => adminApi.validateConfig(nextYaml),
    onSuccess: (r) => { if (r.ok) { setIssues([]); toast.success("Valid", { description: "This draft passes validation." }); } else setIssues(r.issues); },
  });
  const save = useMutation({
    mutationFn: () => adminApi.saveConfig(nextYaml),
    onSuccess: (r) => {
      if (r.ok) { setIssues([]); setShowDiff(false); toast.success("Saved to router.yaml", { description: "Hot-reloaded. A history entry was recorded." }); void qc.invalidateQueries({ queryKey: ["config"] }); void qc.invalidateQueries({ queryKey: ["history"] }); }
      else { setIssues(r.issues); setShowDiff(false); toast.error("Not saved", { description: `${r.issues.length} problem(s) — see the highlighted fields.` }); }
    },
    onError: (e) => toast.error("Save failed", { description: (e as Error).message }),
  });
  const revert = useMutation({
    mutationFn: (id: number) => adminApi.revert(id),
    onSuccess: (r) => { if (r.ok) { toast.success("Reverted"); void qc.invalidateQueries({ queryKey: ["config"] }); void qc.invalidateQueries({ queryKey: ["history"] }); } else toast.error("Revert failed", { description: r.issues[0]?.message }); },
  });

  const update = (fn: (d: ProfileD) => ProfileD) => setDraft((d) => (d ? fn(d) : d));
  const updateRule = (id: string, patch: Partial<RuleD>) => update((d) => ({ ...d, rules: d.rules.map((r) => (r._id === id ? { ...r, ...patch } : r)) }));
  const setWhen = (id: string, patch: Partial<When>) => update((d) => ({ ...d, rules: d.rules.map((r) => (r._id === id ? { ...r, when: { ...r.when, ...patch } } : r)) }));

  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((k) => ({ "text/plain": String(k) })),
    onReorder(e) {
      update((d) => {
        const moving = d.rules.filter((r) => e.keys.has(r._id)), rest = d.rules.filter((r) => !e.keys.has(r._id));
        const idx = rest.findIndex((r) => r._id === e.target.key);
        const at = e.target.dropPosition === "before" ? idx : idx + 1;
        return { ...d, rules: [...rest.slice(0, at), ...moving, ...rest.slice(at)] };
      });
    },
  });

  if (cfg.isError) return <ErrorState error={cfg.error} onRetry={() => cfg.refetch()} />;
  if (!cfg.data || !draft) return <LoadingRows rows={5} />;

  const profileIdx = (i: number, field: string) => `profiles.${profile}.rules[${i}].${field}`;
  const errFor = (path: string) => issues.find((x) => x.path === path)?.message;
  const profileErr = (field: string) => errFor(`profiles.${profile}.${field}`);
  const ruleIdx = draft.rules.findIndex((r) => r._id === selected);
  const rule = ruleIdx >= 0 ? draft.rules[ruleIdx] : null;
  const regexErr = rule?.when.regex !== undefined && rule.when.regex !== "" ? (() => { try { new RegExp(rule.when.regex!); return undefined; } catch (e) { return (e as Error).message; } })() : undefined;
  const otherIssues = issues.filter((i) => !i.path.startsWith(`profiles.${profile}`));

  const addRule = () => {
    const r: RuleD = { _id: `r${++uid}`, name: `rule ${draft.rules.length + 1}`, when: { type: [] }, route: models[0] ?? "", fallbacks: [] };
    update((d) => ({ ...d, rules: [...d.rules, r] })); setSelected(r._id);
  };
  const removeRule = (id: string) => { update((d) => ({ ...d, rules: d.rules.filter((r) => r._id !== id) })); if (selected === id) setSelected(null); };

  return (
    <>
      <PageHeader title="Routing rules" description="Ordered rules decide which model handles a task. First match wins."
        actions={<Select aria-label="Profile" selectedKey={profile} onSelectionChange={(k) => dirty ? toast.error("Unsaved changes", { description: "Save or discard before switching profile." }) : setProfile(String(k))}>
          {Object.keys(cfg.data.parsed.profiles).map((p) => <SelectItem key={p} id={p} textValue={p}>{p}</SelectItem>)}
        </Select>} />

      {cfg.data.reloadError && <div role="alert" className="rounded-2xl border border-border-button-default bg-background-secondary-default p-4 text-body-regular text-text-primary">
        router.yaml on disk is invalid, so the previous config is still active: {cfg.data.reloadError[0]?.path}: {cfg.data.reloadError[0]?.message}</div>}

      <Tabs>
        <TabList aria-label="Rules sections"><Tab id="rules">Rules</Tab><Tab id="profile">Profile settings</Tab><Tab id="history" count={hist.data?.length}>History</Tab></TabList>

        <TabPanel id="rules" className="pt-4">
          <div className="grid gap-4 xl:grid-cols-[320px_1fr]">
            <Card title="Rule order" actions={<Button size="xs" variant="secondary" leadingIcon={RiAddLine} onClick={addRule}>Add</Button>} bodyClassName="p-3">
              {draft.rules.length === 0 ? <EmptyState title="No rules" description="Every request uses the profile default." /> : (
                <GridList aria-label="Rules, drag to reorder" dragAndDropHooks={dragAndDropHooks} selectionMode="single" disallowEmptySelection
                  selectedKeys={selected ? new Set([selected]) : new Set()} onSelectionChange={(s) => setSelected(sel(s)[0] ?? null)} className="flex flex-col gap-1.5 outline-none">
                  {draft.rules.map((r, i) => {
                    const bad = issues.some((x) => x.path.startsWith(`profiles.${profile}.rules[${i}]`));
                    return (
                      <GridListItem key={r._id} id={r._id} textValue={r.name}
                        className={({ isSelected, isFocusVisible, isDropTarget }) => cx("flex cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-2 outline-none",
                          isSelected ? "border-accent-600 bg-background-secondary-default" : "border-border-button-default hover:bg-background-secondary-hover",
                          isFocusVisible && "ring-2 ring-border-focus-ring", isDropTarget && "ring-2 ring-accent-400")}>
                        <AriaButton slot="drag" className="cursor-grab text-foreground-icon-tertiary outline-none" aria-label={`Reorder ${r.name}`}><RiDraggable className="size-4" aria-hidden /></AriaButton>
                        <span className="w-5 text-caption-1-medium text-text-tertiary tabular-nums">{i + 1}</span>
                        <div className="min-w-0 flex-1"><p className="truncate text-body-medium text-text-primary">{r.name}</p><p className="truncate text-caption-1-regular text-text-tertiary">→ {r.route}</p></div>
                        {bad && <Chip variant="caption" color="rose">error</Chip>}
                      </GridListItem>);
                  })}
                </GridList>)}
            </Card>

            {rule ? (
              <Card title="Edit rule" actions={<Button size="xs" variant="ghost" leadingIcon={RiDeleteBinLine} onClick={() => removeRule(rule._id)}>Delete</Button>}>
                <div className="flex flex-col gap-5">
                  <Input label="Name" value={rule.name} onChange={(v) => updateRule(rule._id, { name: v })} isInvalid={!!errFor(profileIdx(ruleIdx, "name"))} errorMessage={errFor(profileIdx(ruleIdx, "name"))} />
                  <fieldset className="flex flex-col gap-4 rounded-2xl border border-border-button-default p-4"><legend className="px-1 text-body-medium text-text-primary">When all of these match</legend>
                    <MultiTags label="Task type" options={TASK_TYPES} value={rule.when.type} onChange={(v) => setWhen(rule._id, { type: v })} />
                    <MultiTags label="Complexity" options={COMPLEXITIES} value={rule.when.complexity} onChange={(v) => setWhen(rule._id, { complexity: v })} />
                    <MultiTags label="Context size" options={CONTEXT_SIZES} value={rule.when.contextSize} onChange={(v) => setWhen(rule._id, { contextSize: v })} />
                    <MultiTags label="Mode" options={MODES} value={rule.when.mode} onChange={(v) => setWhen(rule._id, { mode: v })} />
                    <KeywordEditor value={rule.when.keywords ?? []} onChange={(v) => setWhen(rule._id, { keywords: v })} />
                    <Input label="Regex (case-insensitive, tested on the last user message)" value={rule.when.regex ?? ""} onChange={(v) => setWhen(rule._id, { regex: v })}
                      isInvalid={!!regexErr || !!errFor(profileIdx(ruleIdx, "when.regex"))} errorMessage={regexErr ?? errFor(profileIdx(ruleIdx, "when.regex"))} hint={!regexErr && rule.when.regex ? "Valid regex" : undefined} />
                  </fieldset>
                  <Select label="Route to model" selectedKey={rule.route || null} onSelectionChange={(k) => updateRule(rule._id, { route: String(k) })} isInvalid={!!errFor(profileIdx(ruleIdx, "route"))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
                    {models.map((m) => <SelectItem key={m} id={m} textValue={m}>{m} <span className="text-text-tertiary">· {cfg.data!.parsed.models[m].backend}</span></SelectItem>)}
                  </Select>
                  {errFor(profileIdx(ruleIdx, "route")) && <p role="alert" className="-mt-3 text-caption-1-regular text-text-primary">{errFor(profileIdx(ruleIdx, "route"))}</p>}
                  <FallbackEditor models={models} value={rule.fallbacks} onChange={(v) => updateRule(rule._id, { fallbacks: v })} error={issues.find((x) => x.path.startsWith(profileIdx(ruleIdx, "fallbacks")))?.message} />
                </div>
              </Card>
            ) : <Card><EmptyState title="Select a rule" description="Pick one on the left, or add a new rule." /></Card>}
          </div>
          <TestPanel profile={profile} yaml={nextYaml} ruleName={rule?.name} dirty={dirty} />
        </TabPanel>

        <TabPanel id="profile" className="pt-4">
          <Card title={`Profile “${profile}”`}>
            <div className="flex max-w-xl flex-col gap-5">
              <Select label="Default route" selectedKey={draft.default.route} onSelectionChange={(k) => update((d) => ({ ...d, default: { ...d.default, route: String(k) } }))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
                {models.map((m) => <SelectItem key={m} id={m} textValue={m}>{m}</SelectItem>)}
              </Select>
              {profileErr("default.route") && <p role="alert" className="text-caption-1-regular text-text-primary">{profileErr("default.route")}</p>}
              <FallbackEditor models={models} value={draft.default.fallbacks} onChange={(v) => update((d) => ({ ...d, default: { ...d.default, fallbacks: v } }))} />
              <Select label="Default mode" selectedKey={draft.mode ?? "inherit"} onSelectionChange={(k) => update((d) => ({ ...d, mode: k === "inherit" ? undefined : String(k) }))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
                <SelectItem id="inherit" textValue="inherit">Inherit global default</SelectItem><SelectItem id="readonly" textValue="readonly">Read-only</SelectItem><SelectItem id="edit" textValue="edit">Edit (also needs an edit-permitted key)</SelectItem>
              </Select>
              <Switch isSelected={draft.classifier.llmFallback} onChange={(v) => update((d) => ({ ...d, classifier: { ...d.classifier, llmFallback: v } }))}>LLM classifier fallback for other virtual models</Switch>
              <NumberField label="Confidence threshold" minValue={0} maxValue={1} step={0.05} value={draft.classifier.confidenceThreshold} onChange={(v) => update((d) => ({ ...d, classifier: { ...d.classifier, confidenceThreshold: Number.isNaN(v) ? 0.6 : v } }))} />
              <Select label="Classifier model" selectedKey={draft.classifier.model ?? null} onSelectionChange={(k) => update((d) => ({ ...d, classifier: { ...d.classifier, model: String(k) } }))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" isInvalid={!!profileErr("classifier.model")}>
                {models.map((m) => <SelectItem key={m} id={m} textValue={m}>{m}</SelectItem>)}
              </Select>
              {profileErr("classifier.model") && <p role="alert" className="text-caption-1-regular text-text-primary">{profileErr("classifier.model")}</p>}
            </div>
          </Card>
        </TabPanel>

        <TabPanel id="history" className="pt-4">
          <Card title="Config history" description="Every save and external edit. Revert restores the config as it was before that change.">
            {hist.isLoading ? <LoadingRows /> : !hist.data?.length ? <EmptyState title="No history yet" /> : (
              <ul className="divide-y divide-separator-border">{hist.data.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0"><p className="text-body-medium text-text-primary">#{h.id} · {h.source}</p><p className="text-caption-1-regular text-text-tertiary">{ago(h.at)} · {h.diff.split("\n").filter((l) => /^[+-][^+-]/.test(l)).length} changed lines</p></div>
                  <Button variant="secondary" size="small" onClick={() => revert.mutate(h.id)} disabled={revert.isPending}>Revert to before</Button>
                </li>))}</ul>)}
          </Card>
        </TabPanel>
      </Tabs>

      {otherIssues.length > 0 && <div role="alert" className="rounded-2xl border border-border-button-default p-4 text-body-regular text-text-primary">{otherIssues.map((i) => <p key={i.path}>{i.path}: {i.message}</p>)}</div>}

      {dirty && (
        <div role="region" aria-label="Unsaved changes" className="sticky bottom-4 z-10 mx-auto flex w-full max-w-2xl items-center justify-between gap-3 rounded-2xl border border-border-button-default bg-background-primary-default p-3 shadow-lg">
          <span className="px-2 text-body-medium text-text-primary">Unsaved changes</span>
          <div className="flex gap-2">
            <Button variant="ghost" size="small" onClick={() => cfg.data && setProfile((p) => (setDraft(withIds(cfg.data!.parsed.profiles[p])), setIssues([]), p))}>Discard</Button>
            <Button variant="secondary" size="small" onClick={() => validate.mutate()} disabled={validate.isPending}>Validate</Button>
            <Button size="small" onClick={() => setShowDiff(true)}>Review & save</Button>
          </div>
        </div>)}

      <Modal isOpen={showDiff} onOpenChange={setShowDiff} size="lg">
        {() => (<>
          <ModalHeader title="Review changes" description="This is exactly what will be written to router.yaml." />
          <ModalBody><DiffView before={cfg.data.raw} after={nextYaml} /></ModalBody>
          <ModalFooter><Button variant="secondary" onClick={() => setShowDiff(false)}>Back</Button><Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button></ModalFooter>
        </>)}
      </Modal>
    </>
  );
}

export function DiffView({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffLines(before, after), [before, after]);
  if (before === after) return <p className="text-body-regular text-text-secondary">No changes.</p>;
  return (
    <pre aria-label="Config diff" className="max-h-96 overflow-auto rounded-2xl bg-background-secondary-default p-3 font-mono text-caption-1-regular">
      {parts.filter((p) => p.added || p.removed).map((p, i) => p.value.replace(/\n$/, "").split("\n").map((l, j) => (
        <div key={`${i}-${j}`} className={cx(p.added ? "text-text-primary" : "text-text-tertiary line-through")}>{p.added ? "+ " : "- "}{l}</div>)))}
    </pre>
  );
}

function KeywordEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState("");
  const add = () => { const t = text.trim(); if (t && !value.includes(t)) onChange([...value, t]); setText(""); };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-end gap-2">
        <Input label="Keywords (any match)" value={text} onChange={setText} placeholder="type and press Enter" className="flex-1"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <Button variant="secondary" onClick={add} disabled={!text.trim()}>Add</Button>
      </div>
      {value.length > 0 && <TagGroup label="Keywords" aria-label="Keywords" onRemove={(keys) => onChange(value.filter((k) => !keys.has(k)))} size="small">{value.map((k) => <Tag key={k} id={k}>{k}</Tag>)}</TagGroup>}
    </div>
  );
}

function FallbackEditor({ models, value, onChange, error }: { models: string[]; value: string[]; onChange: (v: string[]) => void; error?: string }) {
  const avail = models.filter((m) => !value.includes(m));
  const move = (i: number, d: number) => { const n = [...value]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x!); onChange(n); };
  return (
    <div className="flex flex-col gap-2">
      <span className="text-body-medium text-text-primary">Fallbacks, in order</span>
      {value.length === 0 ? <p className="text-caption-1-regular text-text-tertiary">None. If this model fails, the request fails.</p> : (
        <ol className="flex flex-col gap-1.5">{value.map((m, i) => (
          <li key={m} className="flex items-center gap-2 rounded-xl border border-border-button-default px-3 py-1.5">
            <span className="w-4 text-caption-1-medium text-text-tertiary">{i + 1}</span><span className="flex-1 text-body-regular">{m}</span>
            <IconButton aria-label={`Move ${m} up`} icon={RiArrowUpLine} disabled={i === 0} onClick={() => move(i, -1)} />
            <IconButton aria-label={`Move ${m} down`} icon={RiArrowDownLine} disabled={i === value.length - 1} onClick={() => move(i, 1)} />
            <IconButton aria-label={`Remove ${m}`} icon={RiCloseLine} onClick={() => onChange(value.filter((x) => x !== m))} />
          </li>))}</ol>)}
      {avail.length > 0 && <Select aria-label="Add fallback" placeholder="Add fallback…" selectedKey={null} onSelectionChange={(k) => k && onChange([...value, String(k)])} size="sm">
        {avail.map((m) => <SelectItem key={m} id={m} textValue={m}>{m}</SelectItem>)}</Select>}
      {error && <p role="alert" className="text-caption-1-regular text-text-primary">{error}</p>}
    </div>
  );
}

function TestPanel({ profile, yaml, ruleName, dirty }: { profile: string; yaml: string; ruleName?: string; dirty: boolean }) {
  const [prompt, setPrompt] = useState("Fix the failing test in src/auth/login.ts — it throws a TypeError");
  const run = useMutation({ mutationFn: () => adminApi.simulate({ profile, messages: [{ role: "user", content: prompt }], draft_yaml: dirty ? yaml : undefined }) });
  const r: Simulation | undefined = run.data;
  return (
    <Card title="Test this rule" description={dirty ? "Runs against your unsaved draft. Nothing is executed." : "Runs against the saved config. Nothing is executed."} className="mt-4">
      <div className="flex flex-col gap-3">
        <Textarea aria-label="Test prompt" value={prompt} onChange={setPrompt} rows={3} />
        <div><Button size="small" onClick={() => run.mutate()} disabled={run.isPending || !prompt.trim()}>{run.isPending ? "Simulating…" : "Simulate"}</Button></div>
        {run.isError && <p role="alert" className="text-body-regular text-text-primary">{(run.error as Error).message}</p>}
        {r && (
          <div className="flex flex-col gap-2 rounded-2xl bg-background-secondary-default p-4" aria-live="polite">
            <p className="text-body-medium text-text-primary">→ {r.route.model} <span className="text-text-tertiary">({r.route.backend}/{r.route.modelId})</span>{r.route.matchedRule ? <> via rule <b>{r.route.matchedRule}</b></> : " via profile default"}</p>
            <p className="text-caption-1-regular text-text-secondary">type {r.classification.type} · {r.classification.complexity} · confidence {r.classification.confidence}{r.llmClassifierUsed ? " · LLM classifier consulted" : ""}</p>
            <ul className="text-caption-1-regular text-text-secondary">{r.evaluations.map((e) => <li key={e.name}>{e.matched ? "✓" : "✗"} <b className={ruleName === e.name ? "text-text-primary" : ""}>{e.name}</b> — {e.checks.map((c) => `${c.field}: ${c.pass ? "ok" : c.detail}`).join("; ")}</li>)}</ul>
          </div>)}
      </div>
    </Card>
  );
}
