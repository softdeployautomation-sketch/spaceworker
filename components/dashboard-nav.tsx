"use client";

import { useEffect, useState } from "react";

import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  Cloud,
  FlaskConical,
  Globe,
  LayoutDashboard,
  Megaphone,
  Monitor,
  Search,
  Settings,
  ShieldCheck,
  Zap,
  type LucideIcon,
} from "lucide-react";

import { useBuildTarget } from "@/components/build-target-context";
import { useWrapperMode } from "@/components/wrapper-mode-context";
import { cn } from "@/lib/cn";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
}

// Single source of truth for every real nav destination. Both the dock and the
// inline mobile nav row render from here so the two can never drift from each
// other (or from the destinations each dashboard page actually implements).
// TASK_100 MK5 (owner, 2026-09-22) — Advanced Search and Licenses removed from
// the nav: Advanced Search is a tab inside Extract (its old standalone page
// now just redirects there — app/dashboard/advanced-search/page.tsx), and
// Licenses is now a section inside Settings (app/dashboard/settings/licenses-section.tsx;
// /dashboard/licenses redirects there for a full session). Both old URLs keep
// working — only the nav entries are gone.
const NAV_ITEMS: Omit<NavItem, "active">[] = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  // Task 92 — devices placeholder (grid/detail arrive with Task 95). Web-only:
  // the extractor build's BUILD_ALLOWED_HREFS set below already excludes it.
  { href: "/dashboard/devices", label: "Devices", icon: Monitor },
  { href: "/dashboard/extract", label: "Extract", icon: Search },
  { href: "/dashboard/campaigns", label: "Campaigns", icon: Megaphone },
  { href: "/dashboard/automations", label: "Automations", icon: Zap },
  { href: "/dashboard/browser", label: "Private Browser", icon: Globe },
  // TASK_155 P1 — hosting (files / pages / links). Web-only, so it is absent
  // from the extractor build's BUILD_ALLOWED_HREFS set below (auto-excluded).
  { href: "/dashboard/hosting", label: "Hosting", icon: Cloud },
  // TASK_156 (Cyber Lab) — nav entry + dashboard card land NOW (owner,
  // 2026-10-01: "the cyberlab and workers should be added to the menu and
  // dashboard cards"), but the engine itself is C1/C2 work. The page is a dark
  // "not available yet" placeholder until AdminSetting.cyberlabEnabled is on and
  // the lab ships, exactly like Hosting was before P1 was switched on.
  { href: "/dashboard/cyberlab", label: "Cyber Lab", icon: FlaskConical },
  // PLAN_TASK_165 P1 (owner, 2026-10-05) — Billing left the nav entirely. It is
  // now a "Wallet" chip in the top bar, beside the date (components/wallet-chip.tsx,
  // rendered from components/shell.tsx). /dashboard/billing stays reachable by URL
  // and by that chip; nothing else points at it any more, and the chip is NOT in
  // NAV_ITEMS, so it cannot come back as a second dock/mobile entry.
  //
  // The entry is DELETED, not hidden. NAV_ITEMS is the single source of truth for
  // the dock, the mobile row, the Window menu and (since P2) the overview sidebar,
  // so a hidden-but-present entry would still render in all of them.
  //
  // Mailboxes is deliberately NOT an entry here, and that is correct rather than a
  // bug: app/dashboard/mailboxes/page.tsx is a redirect to
  // /dashboard/campaigns?tab=mailboxes — mailboxes are a TAB inside Campaigns.
  // Same for /dashboard/browser-profiles -> /dashboard/browser?tab=profiles and
  // /dashboard/licenses -> /dashboard/settings#licenses. An earlier handoff
  // (TASK_161_DASHBOARD_OS.md §2 D1) called that an orphaned page and asked for a
  // nav entry; the owner corrected it and that sentence has been fixed in the doc.
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];

// Build-target nav narrowing (Task 27 Part A "four build targets, one core"): the
// Extractor EXE ships the Extract page only — Campaigns/Automations/Browser are
// excluded. The web app passes no build target and sees the full nav. Keys are the
// exact ExeBuildTarget values from lib/exe-build-target.ts.
const BUILD_ALLOWED_HREFS: Record<string, Set<string> | undefined> = {
  extractor: new Set(["/dashboard", "/dashboard/extract", "/dashboard/settings"]),
  // TASK_201 merged: the mailer EXE now ships the embedded local DB, so
  // Overview (/dashboard) is backed again; Campaigns + Settings stay the
  // mailer-native surfaces. Keep all three so the startup route resolves.
  mailer: new Set(["/dashboard", "/dashboard/campaigns", "/dashboard/settings"]),
};

// TASK_181 D1 (owner, 2026-10-07, Option B) — the wrapper build's nav: Devices +
// Settings ONLY. Consulted BEFORE BUILD_ALLOWED_HREFS in useNavItems: a wrapper
// EXE still runs with a buildTarget in its context (the license gate needs one),
// but the wrapper's narrowing is the whole point of the build — and it must also
// override BUILD_ALLOWED_HREFS' extractor set (which contains Overview/Extract
// and would otherwise win the filter below).
const WRAPPER_ALLOWED_HREFS: Record<string, Set<string>> = {
  devices: new Set(["/dashboard/devices", "/dashboard/settings"]),
};

export function useNavItems(buildTargetArg?: string): NavItem[] {
  const pathname = usePathname();
  // Explicit arg wins; otherwise fall back to the EXE build target provided by the
  // dashboard layout's context. This is the safety net that stops a consumer that
  // forgets to thread buildTarget from leaking the full web nav into an EXE build.
  const contextTarget = useBuildTarget();
  const buildTarget = buildTargetArg ?? contextTarget;
  // TASK_181 — wrapper mode outranks buildTarget (see WRAPPER_ALLOWED_HREFS).
  // null context (every hosted-web request, flag unset) ⇒ falls straight through
  // to today's behaviour, byte for byte.
  const wrapper = useWrapperMode();
  const allowed = wrapper
    ? WRAPPER_ALLOWED_HREFS[wrapper]
    : buildTarget
      ? BUILD_ALLOWED_HREFS[buildTarget]
      : undefined;
  return NAV_ITEMS
    .filter((item) => !allowed || allowed.has(item.href))
    .map((item) => ({
      ...item,
      active:
        item.href === "/dashboard"
          ? pathname === "/dashboard"
          : pathname.startsWith(item.href),
    }));
}

export function DashboardNav({
  variant = "sidebar",
  buildTarget,
}: {
  variant?: "sidebar" | "mobile";
  buildTarget?: string;
}) {
  const items = useNavItems(buildTarget);

  const isMobile = variant === "mobile";

  return (
    <nav
      className={cn(
        "flex gap-1",
        isMobile ? "flex-row items-center" : "flex-col",
      )}
    >
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={cn(
            "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
            isMobile && "shrink-0 whitespace-nowrap",
            item.active
              ? "bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300"
              : "text-fg-muted hover:bg-black/5 hover:text-fg dark:hover:bg-white/5",
          )}
        >
          <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{item.label}</span>
        </Link>
      ))}
      <SpacebreakerNavLink isMobile={isMobile} />
    </nav>
  );
}

export function useSpacebreakerEligible(): boolean {
  const [eligible, setEligible] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/spacebreaker/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (alive && data?.eligible) setEligible(true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return eligible;
}

function SpacebreakerNavLink({ isMobile }: { isMobile: boolean }) {
  const eligible = useSpacebreakerEligible();

  if (!eligible) return null;

  return (
    <a
      href="/api/spacebreaker"
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
        isMobile && "shrink-0 whitespace-nowrap",
        "text-fg-muted hover:bg-black/5 hover:text-fg dark:hover:bg-white/5",
      )}
    >
      <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Spacebreaker</span>
    </a>
  );
}