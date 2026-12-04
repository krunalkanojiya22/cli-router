const BUCKETS = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600];

export class Metrics {
  private counts = new Map<string, number>();
  private hist = new Map<string, { buckets: number[]; sum: number; count: number }>();
  inc(name: string, labels: Record<string, string> = {}, by = 1) {
    const k = key(name, labels); this.counts.set(k, (this.counts.get(k) ?? 0) + by);
  }
  observe(name: string, labels: Record<string, string>, seconds: number) {
    const k = key(name, labels);
    const h = this.hist.get(k) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    BUCKETS.forEach((b, i) => { if (seconds <= b) h.buckets[i]!++; });
    h.sum += seconds; h.count++; this.hist.set(k, h);
  }
  render(gauges: Record<string, number | { labels: Record<string, string>; value: number }[]>): string {
    const lines: string[] = [];
    for (const [k, v] of this.counts) lines.push(`${k} ${v}`);
    for (const [k, h] of this.hist) {
      const [name, lbl] = split(k);
      BUCKETS.forEach((b, i) => lines.push(`${name}_bucket${merge(lbl, `le="${b}"`)} ${h.buckets[i]}`));
      lines.push(`${name}_bucket${merge(lbl, 'le="+Inf"')} ${h.count}`, `${name}_sum${lbl} ${h.sum}`, `${name}_count${lbl} ${h.count}`);
    }
    for (const [n, v] of Object.entries(gauges)) {
      if (typeof v === "number") lines.push(`${n} ${v}`);
      else for (const s of v) lines.push(`${key(n, s.labels)} ${s.value}`);
    }
    return lines.join("\n") + "\n";
  }
}
const esc = (v: string) => v.replace(/[\\"\n]/g, (c) => (c === "\n" ? "\\n" : "\\" + c));
const key = (name: string, labels: Record<string, string>) => {
  const e = Object.entries(labels);
  return e.length ? `${name}{${e.map(([k, v]) => `${k}="${esc(v)}"`).join(",")}}` : name;
};
const split = (k: string): [string, string] => { const i = k.indexOf("{"); return i < 0 ? [k, ""] : [k.slice(0, i), k.slice(i)]; };
const merge = (lbl: string, extra: string) => (lbl ? lbl.slice(0, -1) + "," + extra + "}" : `{${extra}}`);
