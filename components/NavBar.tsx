// components/NavBar.tsx
"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { brand } from "@/lib/config";
import { motion, AnimatePresence } from "framer-motion";
import {
  Menu,
  X,
  LogOut,
  User2,
  LayoutGrid,
  Home,
  ChevronRight,
  Hammer,
  ScanSearch,
  Users,
  Settings as SettingsIcon,
  BookText,
  CreditCard,
  Sparkles,
} from "lucide-react";
import { useAuth } from "@/src/hooks/useAuth";
import type { User } from "firebase/auth";
// No Firebase imports at module scope here: the nav renders on every public
// page, and a static import of firebase/auth, @/lib/firebase, or
// @/lib/auth-client pulls the whole Firebase stack (and its auth iframe)
// into the homepage first bundle even when AuthProvider loads nothing.
// Auth is loaded inside the sign-out handler below instead, on click only.
import KlonerWordmark from "@/components/KlonerWordmark";
import { useUrlOverlay } from "@/components/UrlOverlayProvider";
import ThemeToggle from "@/components/ThemeToggle";

const ACCENT = "#FF8D21";

type NavItem = { label: string; href: string };
type BrandShape = { nav: NavItem[]; cta: { href: string } };

export default function NavBar(): JSX.Element {
  const [scrolled, setScrolled] = useState(false);
  const [heroInView, setHeroInView] = useState(false);
  const [open, setOpen] = useState(false);
  const [mOpen, setMOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const { user, loading: authLoading } = (useAuth() ?? {}) as { user: User | null; loading?: boolean };
  const { openUrlOverlay } = useUrlOverlay();

  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 800);
    on();
    window.addEventListener("scroll", on);
    return () => window.removeEventListener("scroll", on);
  }, []);

  useEffect(() => {
    const hero = document.getElementById("hero");
    if (!hero) {
      setHeroInView(false);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => setHeroInView(Boolean(entry?.isIntersecting)),
      { threshold: 0.12 },
    );
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = document.documentElement;
    const prev = el.style.overflow;
    el.style.overflow = mOpen ? "hidden" : prev || "";
    return () => {
      el.style.overflow = prev;
    };
  }, [mOpen]);

  const initials = useMemo(() => {
    if (!user) return "";
    const name = user.displayName || user.email || "";
    const parts = name
      .replace(/@.*/, "")
      .replace(/[_.\-]+/g, " ")
      .trim()
      .split(/\s+/)
      .slice(0, 2);
    if (parts.length === 0) return "";
    if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
    return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  }, [user]);

  const shellClasses =
    "rounded-[999px] " +
    (scrolled
      ? "bg-smoke/70 border-white/10 backdrop-blur"
      : "bg-smoke/40 border-white/10 backdrop-blur");

  const onSignOut = async (): Promise<boolean> => {
    setSignOutError(null);
    try {
      // Firebase loads here, on click only. Sign-out is the one place the
      // nav needs auth, and a visitor who never signs out never pays for it.
      // The imports run first, before the server session is deleted, so a
      // failed import leaves the user signed in on both sides and a retry
      // works, instead of deleting the server session and then never
      // signing out client-side.
      const { resetAuthClientCaches } = await import("@/lib/auth-client");
      const { auth } = await import("@/lib/firebase");
      const { signOut } = await import("firebase/auth");
      const sessionResponse = await fetch("/api/auth/session", {
        method: "DELETE",
        credentials: "include",
      });
      // fetch only rejects on network failure: a 500 from the session
      // route would otherwise fall through, sign out client-side, close
      // the menu, and leave the server session cookie alive, so the
      // user looks signed out while the server still trusts them.
      if (!sessionResponse.ok) {
        throw new Error("Server session could not be cleared.");
      }
      resetAuthClientCaches();
      await signOut(auth);
      setUserMenuOpen(false);
      return true;
    } catch {
      // A failed sign-out must be visible: without this the user clicks
      // Sign out, nothing happens, and they walk away still signed in.
      setSignOutError("Sign out did not work. Please try again.");
      return false;
    }
  };

  const br = brand as unknown as BrandShape;
  const baseNav: NavItem[] = br?.nav ?? [];

  const extraNav: NavItem[] = [
    // { label: "Community", href: "/community-builds" },
    { label: "Docs", href: "/dashboard/docs" },
    { label: "Blog", href: "/blog" },
    { label: "Pricing", href: "/price" },
  ];

  const navItems: NavItem[] = useMemo(() => {
    const seen = new Set(baseNav.map((i) => i.label));
    const merged = [...baseNav];
    for (const item of extraNav) {
      if (!seen.has(item.label)) {
        merged.push(item);
        seen.add(item.label);
      }
    }
    return merged;
  }, [baseNav, extraNav]);

  const mobilePrimaryNav: NavItem[] = useMemo(() => {
    if (user) {
      return [
        { label: "Dashboard", href: "/dashboard/view" },
        { label: "Pricing", href: "/price" },
        { label: "Community", href: "/community-builds" },
      ];
    }

    return [
      { label: "Login", href: "/login" },
      { label: "Pricing", href: "/price" },
      { label: "Community", href: "/community-builds" },
    ];
  }, [user]);

  const resolveNavIcon = (label: string): React.ComponentType<
    React.SVGProps<SVGSVGElement>
  > | null => {
    const s = label.toLowerCase().trim();

    if (s === "home") return Home;
    if (s.includes("tools")) return Hammer;
    if (s.includes("community")) return Sparkles;
    if (s.includes("docs") || s.includes("documentation")) return BookText;
    if (s.includes("pricing") || s.includes("price") || s.includes("plans"))
      return CreditCard;
    if (s.includes("affiliate")) return Users;
    if (s.includes("settings")) return SettingsIcon;
    if (s.includes("dashboard")) return LayoutGrid;

    return null;
  };

  return (
    <div
      className="site-navbar-wrap p-3 md:p-4 fixed left-0 right-0 z-50"
      onMouseLeave={() => setOpen(false)}
    >
      <div className="mx-auto max-w-6xl">
        <div
          className={`site-navbar relative flex items-center gap-3 px-3 py-2.5 md:px-1 mx-2 ${shellClasses} ${heroInView ? "site-navbar-hero-glow" : ""}`}
          style={{ height: "4.25rem" }}
        >
          <Link
            href="/"
            className="ml-5 flex items-center gap-0 font-black tracking-tight text-xl md:text-2xl shrink-0"
          >
            <KlonerWordmark className="text-2xl md:text-3xl" />
          </Link>

          {/* Tablet nav */}
          <nav className="hidden md:flex lg:hidden flex-1 min-w-0 items-center justify-center">
            <ul className="flex items-center gap-2 text-[13px] text-white/85">
              <li>
                <Link
                  href="/price"
                  className="inline-flex items-center rounded-full border border-white/10 px-3 py-1.5 hover:bg-white/10 hover:text-white transition whitespace-nowrap"
                >
                  Pricing
                </Link>
              </li>
              <li>
                <Link
                  href="/#how"
                  className="inline-flex items-center rounded-full border border-white/10 px-3 py-1.5 hover:bg-white/10 hover:text-white transition whitespace-nowrap"
                >
                  How it Works
                </Link>
              </li>
            </ul>
          </nav>

          {/* Desktop nav */}
          <nav className="hidden lg:flex flex-1 items-center justify-center">
            <ul className="flex items-center gap-6 text-[15px] text-white/85">
              {navItems.map((i, idx) => (
                <li key={i.label} className="flex items-center">
                  <Link
                    href={i.href}
                    className="relative hover:text-white transition whitespace-nowrap"
                    onMouseEnter={() => {
                      if (i.label === "Docs") setOpen(true);
                      else setOpen(false);
                    }}
                    onFocus={() => {
                      setOpen(i.label === "Docs");
                    }}
                    aria-haspopup={i.label === "Docs" ? "menu" : undefined}
                    aria-expanded={i.label === "Docs" ? Boolean(open) : undefined}
                  >
                    {i.label}
                  </Link>
                  {idx === 2 && (
                    <span
                      className="ml-5 h-5 w-px bg-white/15 rounded-full"
                      aria-hidden
                    />
                  )}
                </li>
              ))}
            </ul>
          </nav>

          {/* Right side */}
          <div className="ml-auto flex items-center gap-2 md:gap-4">
            <ThemeToggle className="text-white" />
            {/* Mobile hamburger */}
            <button
              aria-label={mOpen ? "Close menu" : "Open menu"}
              aria-expanded={mOpen}
              onClick={() => {
                setMOpen((v) => !v);
                setOpen(false);
              }}
              className="md:hidden mr-1 inline-flex h-10 w-10 items-center justify-center rounded-full text-white/90 hover:bg-white/10 ring-1 ring-white/10"
            >
              {mOpen ? (
                <X size={18} strokeWidth={2.2} />
              ) : (
                <Menu size={18} strokeWidth={2.2} />
              )}
            </button>

            {/* Auth (desktop) */}
            {!user && authLoading ? (
              <span className="hidden md:inline text-[15px] text-white/40" aria-hidden="true">
                Login
              </span>
            ) : !user ? (
              <a
                href="/login"
                className="hidden md:inline text-[15px] text-white/85 hover:text-white"
              >
                Login
              </a>
            ) : (
              <>
                <Link
                  href="/dashboard/view"
                  className="hidden md:inline text-[15px] text-white/85 hover:text-white"
                >
                  Dashboard
                </Link>

                <div className="relative hidden lg:block">
                  <button
                    onClick={() => setUserMenuOpen((v) => !v)}
                    aria-haspopup="menu"
                    aria-expanded={userMenuOpen}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full text-white ring-1 ring-white/20 hover:bg-white/10"
                  >
                    <span className="text-[11px]">{initials || "ME"}</span>
                  </button>

                  <AnimatePresence>
                    {userMenuOpen && (
                      <motion.div
                        key="user-menu"
                        initial={{ opacity: 0, y: -6, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -6, scale: 0.98 }}
                        transition={{ duration: 0.16, ease: "easeOut" }}
                        className="absolute right-0 mt-2 w-56 rounded-2xl border border-white/10 bg-white/95 backdrop-blur shadow-2xl overflow-hidden"
                        onMouseLeave={() => setUserMenuOpen(false)}
                      >
                        <div className="px-4 py-3">
                          <div className="text-sm text-neutral-500">
                            Signed in
                          </div>
                          <div className="text-sm text-neutral-800 truncate">
                            {user.displayName || user.email}
                          </div>
                        </div>
                        <div className="h-px bg-neutral-200/70" />
                        <div className="py-1 text-sm">
                          <MenuLink href="/dashboard/view" label="Dashboard" />
                          <MenuLink href="/dashboard/settings" label="Settings" />
                          <button
                            onClick={() => void onSignOut()}
                            className="w-full text-left px-4 py-2 text-sm text-neutral-800 hover:bg-neutral-100 transition"
                          >
                            Sign out
                          </button>
                          {signOutError && (
                            <div
                              className="px-4 py-2 text-xs text-red-700"
                              role="alert"
                            >
                              {signOutError}
                            </div>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </>
            )}

            {/* Desktop CTA uses overlay */}
            <button
              type="button"
              onClick={openUrlOverlay}
              className="hidden md:inline-flex items-center justify-center h-14 mr-1.5 rounded-full px-7 text-base font-semibold text-white whitespace-nowrap"
              style={{ backgroundColor: ACCENT }}
            >
              Start project
            </button>
          </div>

          {/* Desktop mega dropdown (lg and up) */}
          <AnimatePresence>
            {open && (
              <motion.div
                key="dropdown"
                initial={{ opacity: 0, y: -8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.98 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="absolute left-4 right-4 top-full mt-3 hidden lg:block"
                onMouseEnter={() => setOpen(true)}
              >
                <MegaPanel />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Mobile Menu: right-side drawer + pinned quick actions + proper icons */}
        <AnimatePresence>
          {mOpen && (
            <>
              <motion.div
                key="mb-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-sm"
                onClick={() => setMOpen(false)}
              />

              <motion.aside
                key="mb-drawer"
                initial={{ x: 22, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: 16, opacity: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="fixed right-[max(10px,env(safe-area-inset-right))] top-[max(10px,env(safe-area-inset-top))] z-[70] flex w-[min(420px,calc(100dvw-20px-env(safe-area-inset-right)))] max-h-[calc(100dvh-20px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-col overflow-hidden rounded-3xl border border-white/15 bg-white/95 shadow-2xl backdrop-blur"
                role="dialog"
                aria-modal="true"
              >
                {/* Header */}
                <div className="sticky top-0 z-10 bg-white/90 backdrop-blur border-b border-neutral-200/70">
                  <div className="flex items-center justify-between px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span
                        className="inline-grid h-8 w-8 place-items-center rounded-xl border border-neutral-200 bg-white"
                      >
                        <LayoutGrid className="h-4 w-4 text-neutral-700" />
                      </span>
                      <div className="leading-tight">
                        <div className="text-sm font-semibold text-neutral-900">
                          Menu
                        </div>
                        <div className="text-[11px] text-neutral-500">
                          Navigate fast
                        </div>
                      </div>
                    </div>

                    <button
                      onClick={() => setMOpen(false)}
                      aria-label="Close menu"
                      className="inline-flex h-9 w-9 items-center justify-center rounded-full text-neutral-700 hover:bg-neutral-100"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>

                  {/* Primary actions (pinned) */}
                  <div className="px-4 pb-3">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setMOpen(false);
                          openUrlOverlay();
                        }}
                        className="inline-flex min-h-14 items-center justify-center gap-2 rounded-2xl border border-[#FF8D21] bg-[#FF8D21] px-5 py-3 text-base font-semibold text-white shadow-sm transition-all duration-200 hover:scale-[1.03] hover:shadow-[0_8px_20px_rgba(255,141,33,0.28)] active:scale-[0.98]"
                      >
                        <ScanSearch className="h-4 w-4" />
                        Start project
                      </button>

                      {!user && authLoading ? null : !user ? (
                        <Link
                          href="/login"
                          onClick={() => setMOpen(false)}
                          className="inline-flex items-center justify-center gap-2 rounded-2xl border border-neutral-300 bg-white px-3 py-3 text-sm font-semibold text-neutral-900"
                        >
                          <User2 className="h-4 w-4" />
                          Login
                        </Link>
                      ) : (
                        <Link
                          href="/dashboard/view"
                          onClick={() => setMOpen(false)}
                          className="inline-flex items-center justify-center gap-2 rounded-2xl border border-neutral-300 bg-white px-3 py-3 text-sm font-semibold text-neutral-900"
                        >
                          <LayoutGrid className="h-4 w-4" />
                          Dashboard
                        </Link>
                      )}
                    </div>
                  </div>
                </div>

                {/* Content */}
                <div className="flex-1 min-h-0 overflow-y-auto">
                  {/* Secondary nav list (clean, consistent, icon-mapped) */}
                  <div className="px-2 py-2">
                    <ul className="space-y-1">
                      {navItems.map((i) => (
                        <li key={i.label}>
                          <MobileNavLink
                            href={i.href}
                            label={i.label}
                            icon={resolveNavIcon(i.label)}
                            onNavigate={() => setMOpen(false)}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="pb-2" />
                </div>

                <div className="shrink-0 border-t border-neutral-200/70 bg-white/90 px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
                  {user ? (
                    <div className="rounded-2xl border border-neutral-200 bg-white/70 p-3">
                      <div className="flex items-center gap-3">
                        <div
                          className="h-10 w-10 rounded-full grid place-items-center border border-neutral-300 bg-white text-neutral-800 text-[12px] font-semibold"
                        >
                          {initials || "ME"}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-neutral-900 truncate">
                            {user.displayName || user.email}
                          </div>
                          <div className="text-[11px] text-neutral-500 truncate">
                            Signed in
                          </div>
                        </div>
                      </div>

                      <button
                        onClick={async () => {
                          const ok = await onSignOut();
                          if (ok) setMOpen(false);
                        }}
                        className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-2xl border border-neutral-300 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-900"
                      >
                        <LogOut className="h-4 w-4" />
                        Sign out
                      </button>
                      {signOutError && (
                        <div className="mt-2 text-xs text-red-700" role="alert">
                          {signOutError}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[12px] text-neutral-500">
                      Sign in for Dashboard.
                    </div>
                  )}
                </div>
              </motion.aside>
            </>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

/* ------------------------------- pieces -------------------------------- */

function MobileNavLink({
  href,
  label,
  icon: Icon,
  onNavigate,
}: {
  href: string;
  label: string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>> | null;
  onNavigate: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className="group flex items-center gap-3 rounded-2xl px-3 py-3 text-neutral-900 hover:bg-neutral-50"
    >
      {Icon ? (
        <span className="grid h-9 w-9 place-items-center rounded-xl border border-neutral-200 bg-white">
          <Icon className="h-4 w-4" />
        </span>
      ) : (
        <span className="grid h-9 w-9 place-items-center rounded-xl border border-neutral-200 bg-white">
          <ChevronRight className="h-4 w-4 text-neutral-400" />
        </span>
      )}

      <div className="min-w-0 flex-1">
        <div className="text-[15px] leading-tight truncate">{label}</div>
      </div>

      <ChevronRight className="h-4 w-4 text-neutral-400 group-hover:translate-x-0.5 transition-transform" />
    </Link>
  );
}

function MenuLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      className="block px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-100 transition"
    >
      {label}
    </a>
  );
}

function MegaPanel(): JSX.Element {
  return (
    <div className="ml-auto max-w-3xl rounded-2xl border border-white/10 bg-white/95 backdrop-blur shadow-2xl overflow-hidden">
      <div className="grid gap-6 p-5 text-neutral-800 sm:grid-cols-[1fr_auto] sm:p-6">
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <div className="space-y-3">
            <div className="text-xs font-semibold text-neutral-500 tracking-wider">GET STARTED</div>
            <SimpleLink href="/dashboard/docs#quick-start" label="10-minute Quickstart" />
            <SimpleLink href="/dashboard/docs#features" label="Capture and preview" />
            <SimpleLink href="/dashboard/docs#export-options" label="Export and library" />
          </div>
          <div className="space-y-3">
            <div className="text-xs font-semibold text-neutral-500 tracking-wider">GUIDES</div>
            <SimpleLink href="/dashboard/docs#credits" label="Credits and plans" />
            <SimpleLink href="/dashboard/docs#safety" label="Safety and fairness" />
            <SimpleLink href="/dashboard/docs#routing-guides" label="Routing guides" />
            <SimpleLink href="/dashboard/docs#deploy-checklists" label="Deploy checklists" />
          </div>
        </div>
        <div className="flex gap-4 border-t border-neutral-200 pt-4 text-xs sm:flex-col sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
          <SimpleLink href="/terms" label="Terms" />
          <SimpleLink href="/privacy" label="Privacy" />
        </div>
      </div>
    </div>
  );
}

function SimpleLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      className="block text-neutral-700 transition hover:text-neutral-950 text-[13px]"
    >
      {label}
    </a>
  );
}

function AnimatedPromoCard(): JSX.Element {
  return (
    <div className="relative w-full max-w-sm rounded-2xl border border-neutral-200 bg-gradient-to-br from-orange-50/70 via-white to-white shadow-sm overflow-hidden h-[220px]">
      <div className="pointer-events-none absolute -inset-x-1/2 -top-1/3 h-1/2 rotate-12 bg-white/50 blur-2xl animate-[sheen_5s_linear_infinite]" />
      <div className="flex items-center gap-2 px-4 pt-4">
        <BookText className="h-4 w-4" style={{ color: ACCENT }} />
        <h3 className="text-sm font-semibold text-neutral-800 tracking-tight">
          Kloner Workflow
        </h3>
      </div>
      <div className="absolute left-4 top-12 space-y-2 ">
        <MetricPill icon={ScanSearch} label="Crawl" delay={0} />
        <MetricPill icon={LayoutGrid} label="Snapshot" delay={0.25} />
        <MetricPill icon={Hammer} label="Generate" delay={0.5} />
        <MetricPill icon={Users} label="Share" delay={0.75} />
        <MetricPill icon={CreditCard} label="Deploy" delay={1.0} />
      </div>
      <style jsx>{`
        @keyframes sheen {
          0% {
            transform: translateX(-20%) rotate(12deg);
            opacity: 0.6;
          }
          50% {
            transform: translateX(40%) rotate(12deg);
            opacity: 0.2;
          }
          100% {
            transform: translateX(100%) rotate(12deg);
            opacity: 0.6;
          }
        }
        @keyframes popin {
          0% {
            transform: translateY(6px) scale(0.98);
            opacity: 0;
          }
          100% {
            transform: translateY(0) scale(1);
            opacity: 1;
          }
        }
      `}</style>
    </div>
  );
}

function MetricPill({
  icon: Icon,
  label,
  delay = 0,
}: {
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  label: string;
  delay?: number;
}) {
  return (
    <div
      className="flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-neutral-700 shadow-sm backdrop-blur"
      style={{
        animation: "popin .4s ease forwards",
        animationDelay: `${delay}s`,
        opacity: 0,
      }}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </div>
  );
}
