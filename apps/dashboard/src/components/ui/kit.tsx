import type { ReactNode } from "react";
import { RiErrorWarningLine, RiInboxLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { cx } from "@/utils/cx";

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-title-1-medium text-text-primary">{title}</h1>
        {description && <p className="mt-1 text-body-regular text-text-secondary">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Description and actions for a section inside a page (a tab), where the page already has a title. */
export function SectionBar({ description, actions }: { description?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="min-w-0 text-body-regular text-text-secondary">{description}</p>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, description, actions, children, className, bodyClassName }: {
  title?: string; description?: string; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string;
}) {
  return (
    <section className={cx("rounded-3xl border border-border-button-default bg-background-primary-default", className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 px-5 pt-5">
          <div className="min-w-0">
            {title && <h2 className="text-headline-medium text-text-primary">{title}</h2>}
            {description && <p className="text-body-regular text-text-secondary">{description}</p>}
          </div>
          {actions}
        </div>
      )}
      <div className={cx("p-5", bodyClassName)}>{children}</div>
    </section>
  );
}

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <RiInboxLine className="size-8 text-foreground-icon-tertiary" aria-hidden />
      <p className="text-headline-medium text-text-primary">{title}</p>
      {description && <p className="max-w-md text-body-regular text-text-secondary">{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <RiErrorWarningLine className="size-8 text-foreground-icon-tertiary" aria-hidden />
      <p className="text-headline-medium text-text-primary">Something went wrong</p>
      <p className="max-w-md text-body-regular text-text-secondary">{error instanceof Error ? error.message : String(error)}</p>
      {onRetry && <Button variant="secondary" size="small" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3" role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-8 w-full" />)}
    </div>
  );
}

const STATUS: Record<string, ChipColor> = { ok: "lime", running: "cyan", queued: "yellow", error: "rose", timeout: "orange", cancelled: "gray" };
export function StatusChip({ status }: { status: string }) {
  return <Chip variant="subtle" color={STATUS[status] ?? "neutral"}>{status}</Chip>;
}

export const Mono = ({ children, className }: { children: ReactNode; className?: string }) =>
  <code className={cx("font-mono text-caption-1-medium text-text-secondary", className)}>{children}</code>;

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-body-medium text-text-primary">{label}</span>
      {children}
      {hint && <span className="text-caption-1-regular text-text-tertiary">{hint}</span>}
    </div>
  );
}

/** Chart palette comes from BoardUI's chart tokens so it flips with dark mode. */
export const CHART = ["var(--color-chart-1)", "var(--color-chart-2)", "var(--color-chart-3)", "var(--color-chart-4)", "var(--color-chart-5)"];

export function Kpi({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-3xl border border-border-button-default bg-background-primary-default p-5">
      <p className="text-body-regular text-text-secondary">{label}</p>
      <p className="mt-1 text-title-1-semibold text-text-primary tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-caption-1-regular text-text-tertiary">{hint}</p>}
    </div>
  );
}
