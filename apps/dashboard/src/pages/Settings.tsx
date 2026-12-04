import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RiAddLine, RiCloseLine, RiFolderOpenLine } from "@remixicon/react";
import { adminApi, isDesktop, type ConfigIssue } from "@/lib/api";
import { patchYaml } from "@/lib/configPatch";
import { Button } from "@/components/base/buttons/button";
import { IconButton } from "@/components/base/buttons/icon-button";
import { Input } from "@/components/base/input/input";
import { NumberField } from "@/components/base/number-field/number-field";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { Tabs, TabList, Tab, TabPanel } from "@/components/base/tabs/tabs";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { toast } from "@/components/base/toast/toast";
import { Card, ErrorState, LoadingRows, Mono, PageHeader } from "@/components/ui/kit";
import { DiffView } from "./Rules";

const CodeEditor = lazy(() => import("@/components/ui/CodeEditor"));

interface S { roots: string[]; defaultDir: string; mode: string; timeoutMs: number; cors: string[]; retentionDays: number; redactPrompts: boolean; redactResponses: boolean }
const fromCfg = (p: any): S => ({
  roots: p.workdir.allowedRoots, defaultDir: p.workdir.default, mode: p.defaults.mode, timeoutMs: p.defaults.timeoutMs, cors: p.server.cors,
  retentionDays: p.logging.retentionDays, redactPrompts: p.logging.redactPrompts, redactResponses: p.logging.redactResponses,
});
const rootProblem = (p: string) => (!p.trim() ? "Enter a path" : !/^(~|\/)/.test(p.trim()) ? "Use an absolute path (or start with ~/)" : /\.\.(\/|$)/.test(p) ? "Parent-directory segments (..) are not allowed" : null);
const originProblem = (o: string) => { try { const u = new URL(o); return u.origin === o ? null : "Use just the origin, e.g. http://localhost:5173"; } catch { return "Not a valid URL"; } };

export default function Settings() {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ["config"], queryFn: adminApi.config });
  const [s, setS] = useState<S | null>(null);
  const [newRoot, setNewRoot] = useState(""), [newOrigin, setNewOrigin] = useState("");
  const [raw, setRaw] = useState(""), [rawIssues, setRawIssues] = useState<ConfigIssue[]>([]);
  const [review, setReview] = useState<{ before: string; after: string; kind: "form" | "raw" } | null>(null);
  const [issues, setIssues] = useState<ConfigIssue[]>([]);

  useEffect(() => { if (cfg.data) { setS(fromCfg(cfg.data.parsed)); setRaw(cfg.data.raw); setRawIssues([]); setIssues([]); } }, [cfg.data]);
  const dirty = useMemo(() => !!(cfg.data && s) && JSON.stringify(s) !== JSON.stringify(fromCfg(cfg.data.parsed)), [cfg.data, s]);
  const rawDirty = !!cfg.data && raw !== cfg.data.raw;

  // Debounced live validation of the raw editor.
  useEffect(() => {
    if (!rawDirty) { setRawIssues([]); return; }
    const t = setTimeout(() => { void adminApi.validateConfig(raw).then((r) => setRawIssues(r.ok ? [] : r.issues)).catch(() => {}); }, 400);
    return () => clearTimeout(t);
  }, [raw, rawDirty]);

  if (cfg.isError) return <ErrorState error={cfg.error} onRetry={() => cfg.refetch()} />;
  if (!cfg.data || !s) return <LoadingRows rows={6} />;

  const formYaml = () => patchYaml(cfg.data!.raw, (doc) => {
    doc.setIn(["workdir", "allowedRoots"], doc.createNode(s.roots)); doc.setIn(["workdir", "default"], s.defaultDir);
    doc.setIn(["defaults", "mode"], s.mode); doc.setIn(["defaults", "timeoutMs"], s.timeoutMs);
    doc.setIn(["server", "cors"], doc.createNode(s.cors));
    doc.setIn(["logging", "retentionDays"], s.retentionDays); doc.setIn(["logging", "redactPrompts"], s.redactPrompts); doc.setIn(["logging", "redactResponses"], s.redactResponses);
  });
  const commit = async () => {
    if (!review) return;
    const r = await adminApi.saveConfig(review.after);
    if (r.ok) { toast.success("Saved to router.yaml"); setReview(null); void qc.invalidateQueries({ queryKey: ["config"] }); void qc.invalidateQueries({ queryKey: ["history"] }); }
    else { setReview(null); if (review.kind === "raw") setRawIssues(r.issues); else setIssues(r.issues); toast.error("Not saved", { description: r.issues[0]?.message }); }
  };
  const addRoot = async (p: string) => { const e = rootProblem(p); if (e) return toast.error("Invalid path", { description: e }); if (s.roots.includes(p.trim())) return; setS({ ...s, roots: [...s.roots, p.trim()] }); setNewRoot(""); };
  const browse = async () => { const p = await window.agentRouter?.pickDirectory?.(); if (p) await addRoot(p); };

  return (
    <>
      <PageHeader title="Settings" description={`Stored in ${cfg.data.file}`} actions={isDesktop ? <Button variant="secondary" size="small" onClick={() => window.agentRouter?.revealConfig?.()}>Reveal in Finder</Button> : undefined} />
      <Tabs>
        <TabList aria-label="Settings sections"><Tab id="general">General</Tab><Tab id="raw">router.yaml</Tab></TabList>
        <TabPanel id="general" className="flex flex-col gap-4 pt-4">
          <Card title="Workdir allowlist" description="Agents may only run inside these folders. Symlinks and .. are resolved before checking.">
            <div className="flex max-w-2xl flex-col gap-3">
              {s.roots.length === 0 && <p className="text-body-regular text-text-secondary">No roots yet — every workdir will be rejected.</p>}
              <ul className="flex flex-col gap-1.5">{s.roots.map((r) => (
                <li key={r} className="flex items-center justify-between gap-2 rounded-xl border border-border-button-default px-3 py-1.5"><Mono>{r}</Mono><IconButton aria-label={`Remove ${r}`} icon={RiCloseLine} onClick={() => setS({ ...s, roots: s.roots.filter((x) => x !== r) })} /></li>))}</ul>
              <div className="flex items-end gap-2"><Input label="Add a root" value={newRoot} onChange={setNewRoot} placeholder="~/projects" className="flex-1" isInvalid={!!newRoot && !!rootProblem(newRoot)} errorMessage={rootProblem(newRoot) ?? undefined}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addRoot(newRoot); } }} />
                <Button variant="secondary" leadingIcon={RiAddLine} onClick={() => addRoot(newRoot)} disabled={!newRoot.trim()}>Add</Button>
                {isDesktop && <Button variant="secondary" leadingIcon={RiFolderOpenLine} onClick={browse}>Browse…</Button>}</div>
              <Input label="Default workdir" value={s.defaultDir} onChange={(v) => setS({ ...s, defaultDir: v })} hint="Used when a request sends no X-Workdir. Must be inside a root." />
            </div>
          </Card>
          <Card title="Execution defaults"><div className="grid max-w-2xl gap-4 sm:grid-cols-2">
            <Select label="Default mode" selectedKey={s.mode} onSelectionChange={(k) => setS({ ...s, mode: String(k) })} triggerClassName="w-full" popoverClassName="w-(--trigger-width)"><SelectItem id="readonly" textValue="Read-only">Read-only (safe)</SelectItem><SelectItem id="edit" textValue="Edit">Edit</SelectItem></Select>
            <NumberField label="Request timeout (seconds)" minValue={1} value={Math.round(s.timeoutMs / 1000)} onChange={(v) => !Number.isNaN(v) && setS({ ...s, timeoutMs: v * 1000 })} />
          </div></Card>
          <Card title="CORS origins" description="Browser origins allowed to call the admin API. The desktop app does not need any.">
            <div className="flex max-w-2xl flex-col gap-3">
              <ul className="flex flex-col gap-1.5">{s.cors.map((o) => <li key={o} className="flex items-center justify-between rounded-xl border border-border-button-default px-3 py-1.5"><Mono>{o}</Mono><IconButton aria-label={`Remove ${o}`} icon={RiCloseLine} onClick={() => setS({ ...s, cors: s.cors.filter((x) => x !== o) })} /></li>)}</ul>
              <div className="flex items-end gap-2"><Input label="Add origin" value={newOrigin} onChange={setNewOrigin} placeholder="http://localhost:5173" className="flex-1" isInvalid={!!newOrigin && !!originProblem(newOrigin)} errorMessage={originProblem(newOrigin) ?? undefined} />
                <Button variant="secondary" disabled={!newOrigin || !!originProblem(newOrigin)} onClick={() => { if (!s.cors.includes(newOrigin)) setS({ ...s, cors: [...s.cors, newOrigin] }); setNewOrigin(""); }}>Add</Button></div>
            </div>
          </Card>
          <Card title="Logs & privacy"><div className="flex max-w-2xl flex-col gap-4">
            <NumberField label="Decision log retention (days)" minValue={1} value={s.retentionDays} onChange={(v) => !Number.isNaN(v) && setS({ ...s, retentionDays: v })} />
            <Switch isSelected={s.redactPrompts} onChange={(v) => setS({ ...s, redactPrompts: v })}>Redact prompts in stored decisions</Switch>
            <Switch isSelected={s.redactResponses} onChange={(v) => setS({ ...s, redactResponses: v })}>Redact responses in stored decisions</Switch>
          </div></Card>
          {issues.length > 0 && <div role="alert" className="rounded-2xl border border-border-button-default p-4">{issues.map((i) => <p key={i.path} className="text-body-regular text-text-primary">{i.path}: {i.message}</p>)}</div>}
          <div className="flex gap-2"><Button disabled={!dirty} onClick={() => setReview({ before: cfg.data!.raw, after: formYaml(), kind: "form" })}>Review & save</Button><Button variant="secondary" disabled={!dirty} onClick={() => setS(fromCfg(cfg.data!.parsed))}>Discard</Button></div>
        </TabPanel>
        <TabPanel id="raw" className="flex flex-col gap-3 pt-4">
          <Suspense fallback={<LoadingRows rows={8} />}><CodeEditor value={raw} onChange={setRaw} /></Suspense>
          <div aria-live="polite">{rawDirty && (rawIssues.length === 0 ? <p className="text-body-regular text-text-secondary">✓ Valid</p> : <ul role="alert">{rawIssues.map((i, k) => <li key={k} className="text-body-regular text-text-primary">{i.path}: {i.message}</li>)}</ul>)}</div>
          <div className="flex gap-2"><Button disabled={!rawDirty || rawIssues.length > 0} onClick={() => setReview({ before: cfg.data!.raw, after: raw, kind: "raw" })}>Review & save</Button><Button variant="secondary" disabled={!rawDirty} onClick={() => setRaw(cfg.data!.raw)}>Discard</Button></div>
        </TabPanel>
      </Tabs>
      <Modal isOpen={!!review} onOpenChange={(o) => !o && setReview(null)} size="lg">
        {() => review && (<><ModalHeader title="Review changes" description="Written to router.yaml and recorded in history (one-click revert)." /><ModalBody><DiffView before={review.before} after={review.after} /></ModalBody>
          <ModalFooter><Button variant="secondary" onClick={() => setReview(null)}>Back</Button><Button onClick={commit}>Save</Button></ModalFooter></>)}
      </Modal>
    </>
  );
}
