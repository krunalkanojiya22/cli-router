import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  RiDashboardLine, RiFlashlightLine, RiHistoryLine, RiRouteLine, RiCpuLine, RiTerminalBoxLine, RiKey2Line, RiSettings3Line, RiSearchLine,
} from "@remixicon/react";
import { ThemeToggle } from "@/components/application/theme/theme-toggle";
import { CommandPalette, CommandPaletteItem, CommandPaletteSection } from "@/components/base/command-palette/command-palette";
import { Kbd } from "@/components/base/kbd/kbd";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";

export const NAV = [
  { to: "/", label: "Overview", icon: RiDashboardLine },
  { to: "/live", label: "Live requests", icon: RiFlashlightLine },
  { to: "/decisions", label: "Decisions", icon: RiHistoryLine },
  { to: "/rules", label: "Routing rules", icon: RiRouteLine },
  { to: "/models", label: "Models & backends", icon: RiCpuLine },
  { to: "/playground", label: "Playground", icon: RiTerminalBoxLine },
  { to: "/keys", label: "API keys", icon: RiKey2Line },
  { to: "/settings", label: "Settings", icon: RiSettings3Line },
] as const;

export function Shell() {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const { onScroll, progress, reset } = useScrollFade();
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
    reset();
  }, [pathname, reset]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => !o); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  return (
    <div className="flex h-screen overflow-hidden bg-background-full text-text-primary">
      <a href="#main" onClick={(event) => { event.preventDefault(); main.current?.focus(); }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-background-primary-default focus:px-3 focus:py-2">Skip to content</a>
      <aside className="m-3 mr-0 flex w-60 shrink-0 flex-col rounded-3xl border border-border-button-default bg-background-primary-default p-3">
        <div className="flex items-center gap-2 px-3 pt-3 pb-4">
          <span className="grid size-8 place-items-center rounded-xl bg-accent-700 text-body-medium text-text-white" aria-hidden>R</span>
          <span className="text-headline-medium">Agent Router</span>
        </div>
        <button type="button" onClick={() => setOpen(true)}
          className="mb-3 flex items-center gap-2 rounded-xl border border-border-button-default px-3 py-2 text-body-regular text-text-tertiary outline-none hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring">
          <RiSearchLine className="size-4" aria-hidden /> <span className="flex-1 text-left">Search…</span> <Kbd>⌘K</Kbd>
        </button>
        <nav aria-label="Primary" className="flex flex-1 flex-col gap-0.5">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"}
              className={({ isActive }) => cx(
                "flex items-center gap-2.5 rounded-xl px-3 py-2 text-body-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                isActive ? "bg-background-secondary-default text-text-primary" : "text-text-secondary hover:bg-background-secondary-hover")}>
              <Icon className="size-[18px] text-foreground-icon-secondary" aria-hidden /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="px-3 pt-3"><ThemeToggle /></div>
      </aside>
      <div className="relative min-w-0 flex-1">
        <main id="main" ref={main} onScroll={onScroll} className="h-full overflow-y-auto overscroll-contain p-6" tabIndex={-1}>
          <div className="mx-auto flex max-w-[1400px] flex-col gap-6"><Outlet /></div>
        </main>
        <ScrollFade progress={progress} surfaceClassName="from-background-full" />
      </div>
      <CommandPalette isOpen={open} onOpenChange={setOpen} onAction={(k) => { setOpen(false); nav(String(k)); }}>
        <CommandPaletteSection title="Go to">
          {NAV.map(({ to, label, icon }) => <CommandPaletteItem key={to} id={to} icon={icon}>{label}</CommandPaletteItem>)}
        </CommandPaletteSection>
        <CommandPaletteSection title="Quick actions">
          <CommandPaletteItem id="/playground?dry=1" icon={RiRouteLine} description="Simulate">Simulate a prompt</CommandPaletteItem>
          <CommandPaletteItem id="/keys?new=1" icon={RiKey2Line} description="Create">New API key</CommandPaletteItem>
        </CommandPaletteSection>
      </CommandPalette>
    </div>
  );
}
