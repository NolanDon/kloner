// components/PreviewDashboard.tsx
"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion, useAnimation } from "framer-motion";
import {
    Rocket,
    CheckCircle2,
    Hand,
    ListChecks,
    TimerOff,
    MousePointer,
    ArrowRight,
    LoaderCircle,
    Download,
    X,
    MessageSquare,
    Images,
    Paintbrush,
    Palette,
    Check,
    RotateCcw,
} from "lucide-react";
import { EDITOR_COLOR_PRESETS } from "@/src/lib/editorColorPresets";
import { useUrlOverlay } from "./UrlOverlayProvider";
import KlonerWordmark from "@/components/KlonerWordmark";

/**
 * Responsive, alignment-safe layout:
 * - Removes fragile absolute top offsets (top-40/top-45/etc).
 * - Uses a single flow layout inside BrowserFrame.
 * - Header panel is sticky within the browser viewport.
 * - Grid sits below header with consistent spacing on all breakpoints.
 */


type Phase =
    | "idle"
    | "typing"
    | "cloneClick"
    | "loading"
    | "generating"
    | "preview"
    | "editor"
    | "colorClick"
    | "colorApplied"
    | "deployClick"
    | "deploying"
    | "success"
    | "cooldown";

/* ------------------------------ Mini features strip (static) ----------------- */
function FeaturesStrip() {
    const items = [
        {
            icon: <TimerOff className="h-5 w-5 text-neutral-800" />,
            title: "No setup",
            sub: "Paste a URL, get a project",
        },
        {
            icon: <ListChecks className="h-5 w-5 text-neutral-800" />,
            title: "Instant preview",
            sub: "Preview the result",
        },
        {
            icon: <Hand className="h-5 w-5 text-neutral-800" />,
            title: "One-click deploy",
            sub: "Live hosting",
        },
    ];

    return (
        <div className="mt-10 md:mt-20 mb-10 md:mb-20 px-1">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 md:gap-10">
                {items.map((it, i) => (
                    <motion.div
                        key={it.title}
                        initial={{ opacity: 0, y: 6 }}
                        whileInView={{ opacity: 1, y: 0 }}
                        viewport={{ once: true, amount: 0.5 }}
                        transition={{ duration: 0.25, delay: i * 0.02 }}
                        className="flex md:justify-center items-start gap-3"
                    >
                        <div className="mt-0.5 shrink-0">{it.icon}</div>
                        <div>
                            <div className="text-base md:text-xl font-semibold leading-tight text-neutral-800">
                                {it.title}
                            </div>
                            <div className="text-sm text-neutral-500 mt-1">{it.sub}</div>
                        </div>
                    </motion.div>
                ))}
            </div>
        </div>
    );
}

export default function PreviewDashboard({
    url = "https://groundedtherapy.ca",
    timings = {
        startDelayMs: 300,
        typeMsPerChar: 18,
        skeletonMs: 1250,
        revealStaggerMs: 1020,
        highlightMs: 1000,
        deployingMs: 1500,
        successMs: 2200,
        cooldownMs: 800,
    },
}: {
    url?: string;
    timings?: Partial<{
        startDelayMs: number;
        typeMsPerChar: number;
        skeletonMs: number;
        revealStaggerMs: number;
        highlightMs: number;
        deployingMs: number;
        successMs: number;
        cooldownMs: number;
    }>;
}) {
    const T = {
        startDelayMs: timings.startDelayMs ?? 300,
        typeMsPerChar: timings.typeMsPerChar ?? 18,
        skeletonMs: timings.skeletonMs ?? 1250,
        revealStaggerMs: timings.revealStaggerMs ?? 1020,
        highlightMs: timings.highlightMs ?? 1000,
        deployingMs: timings.deployingMs ?? 1500,
        successMs: timings.successMs ?? 2200,
        cooldownMs: timings.cooldownMs ?? 800,
    };

    const [phase, setPhase] = useState<Phase>("idle");
    const [typed, setTyped] = useState<string>("");
    const [selectedPaletteId, setSelectedPaletteId] = useState<string | null>(null);
    const [reducedMotion, setReducedMotion] = useState(false);
    const sceneRef = useRef<HTMLDivElement>(null);
    const previewButtonRef = useRef<HTMLButtonElement>(null);
    const paletteButtonRef = useRef<HTMLButtonElement>(null);
    const deployButtonRef = useRef<HTMLButtonElement>(null);
    const { openUrlOverlay } = useUrlOverlay();
    const ocean = EDITOR_COLOR_PRESETS.find((item) => item.id === "ocean") ?? EDITOR_COLOR_PRESETS[0];
    const selectedPalette = EDITOR_COLOR_PRESETS.find((item) => item.id === selectedPaletteId) ?? null;
    const colorApplied = ["colorApplied", "deployClick", "deploying", "success", "cooldown"].includes(phase) || Boolean(selectedPalette);
    const editorVisible = ["generating", "preview", "editor", "colorClick", "colorApplied", "deployClick", "deploying", "success", "cooldown"].includes(phase);
    const previewEnabled = typed === url;
    const CANVAS_CLASS = "relative overflow-hidden";

    useEffect(() => {
        const media = window.matchMedia("(prefers-reduced-motion: reduce)");
        const update = () => setReducedMotion(media.matches);
        update();
        media.addEventListener("change", update);
        return () => media.removeEventListener("change", update);
    }, []);

    useEffect(() => {
        // The phase loop always runs while the demo is on screen, including
        // under prefers-reduced-motion (the fake cursor stays hidden then).
        // Pinning reduced-motion users to the success frame made the demo
        // look frozen on mobile. Visibility is polled from the element rect
        // instead of relying only on IntersectionObserver wake-ups, which
        // can be missed on mobile Safari and leave the loop asleep forever.
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const isVisible = () => {
            const el = sceneRef.current;
            if (!el || document.visibilityState !== "visible") return false;
            const rect = el.getBoundingClientRect();
            if (rect.height === 0) return false;
            const visibleHeight = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
            return visibleHeight / rect.height > 0.05;
        };
        const sleep = async (ms: number) => {
            let remaining = ms;
            while (remaining > 0 && !cancelled) {
                const started = Date.now();
                await new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.min(remaining, 200)); });
                if (isVisible()) remaining -= Date.now() - started;
            }
        };
        const runLoop = async () => {
            while (!cancelled) {
                setPhase("idle"); setTyped(""); setSelectedPaletteId(null);
                await sleep(T.startDelayMs); if (cancelled) return;
                setPhase("typing");
                for (let i = 1; i <= url.length; i++) { setTyped(url.slice(0, i)); await sleep(T.typeMsPerChar); if (cancelled) return; }
                await sleep(650); if (cancelled) return;
                setPhase("cloneClick"); await sleep(350); if (cancelled) return;
                setPhase("loading"); await sleep(T.skeletonMs); if (cancelled) return;
                setPhase("generating"); await sleep(1800); if (cancelled) return;
                setPhase("preview"); await sleep(900); if (cancelled) return;
                setPhase("editor"); await sleep(1300); if (cancelled) return;
                setPhase("colorClick"); await sleep(350); if (cancelled) return;
                setSelectedPaletteId("ocean"); setPhase("colorApplied"); await sleep(1600); if (cancelled) return;
                setPhase("deployClick"); await sleep(350); if (cancelled) return;
                setPhase("deploying"); await sleep(T.deployingMs); if (cancelled) return;
                setPhase("success"); await sleep(T.successMs); if (cancelled) return;
                setPhase("cooldown"); await sleep(T.cooldownMs); if (cancelled) return;
            }
        };
        void runLoop();
        return () => { cancelled = true; if (timer) clearTimeout(timer); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [url]);

    const controls = useAnimation();
    useEffect(() => { controls.start({ opacity: 1 }); }, [controls]);
    const isDeployedState = phase === "success" || phase === "cooldown";

    return (
        <section className="starts-with-labs section bg-white text-neutral-800">
            <div className="container-soft">
                <FeaturesStrip />
            </div>

            <div className="mx-auto grid w-full max-w-[1440px] gap-10 px-4 sm:px-6 lg:grid-cols-[minmax(0,952px)_minmax(300px,1fr)] lg:items-center lg:gap-12">
                {/* Single focused browser demo, left on desktop */}
                <div className="relative order-2 lg:order-1">
                    <div className="mx-auto w-[85%] max-w-[952px] lg:w-full">
                        <BrowserFrame
                            // urlDisplay={url}
                            className="mx-auto"
                            contentClassName={CANVAS_CLASS}
                        >
                            {/* Inner app layout (flow-based, no absolute offsets) */}
                            <div ref={sceneRef} className="relative aspect-[3/4] w-full overflow-hidden bg-white sm:aspect-[16/10]" data-demo-phase={phase}>
                                {!reducedMotion && <SequenceCursor phase={phase} sceneRef={sceneRef} previewButtonRef={previewButtonRef} paletteButtonRef={paletteButtonRef} deployButtonRef={deployButtonRef} />}

                                {/* Step 1: paste URL, same pill and Clone button as homepage hero */}
                                <motion.div initial={false} animate={{ opacity: editorVisible ? 0 : 1 }} transition={{ duration: reducedMotion ? 0 : 0.25 }} aria-hidden={editorVisible} className={`absolute inset-0 z-10 flex items-center justify-center px-4 sm:px-8 ${editorVisible ? "pointer-events-none" : ""}`}>
                                    <div className="w-full max-w-3xl">
                                        <p className="mb-4 text-center text-sm font-semibold uppercase tracking-[0.12em] text-neutral-500">Paste a website URL</p>
                                        <div className="relative flex h-[64px] items-center rounded-full bg-white/95 p-2 pl-4 shadow-[0_20px_50px_rgba(0,0,0,0.08)] ring-1 ring-neutral-200 backdrop-blur-md sm:h-[72px] sm:pl-6">
                                            <input readOnly value={typed} placeholder="groundedtherapy.ca" aria-label="URL preview" className="min-w-0 flex-1 bg-transparent pr-14 text-base font-medium text-neutral-700 outline-none placeholder:text-neutral-400 sm:pr-0 sm:text-lg" />
                                            <motion.button type="button" ref={previewButtonRef} disabled={!previewEnabled} onClick={() => setPhase("loading")} aria-label="Clone website" className={`absolute inset-y-2 right-2 inline-flex w-10 items-center justify-center rounded-full transition-all duration-200 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-orange-200 sm:static sm:h-full sm:w-[190px] sm:shrink-0 sm:px-10 ${previewEnabled ? "cursor-pointer bg-[#FF8D21] text-white shadow-sm hover:scale-[1.03] hover:shadow-[0_8px_20px_rgba(255,141,33,0.28)]" : "bg-neutral-100 text-neutral-400 ring-1 ring-neutral-200"}`} animate={{ scale: phase === "cloneClick" ? 0.94 : 1, y: phase === "cloneClick" ? 1 : 0 }} transition={{ duration: 0.14 }}>
                                                {phase === "loading" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4 sm:hidden" />}
                                                <span className="hidden sm:inline">{phase === "loading" ? "Cloning…" : "Clone"}</span>
                                            </motion.button>
                                        </div>
                                        <div className="mt-6 flex h-6 items-center justify-center text-sm text-neutral-500" aria-live="polite">
                                            {phase === "loading" ? <span className="inline-flex items-center gap-2"><LoaderCircle className="h-4 w-4 animate-spin text-[#FF8D21]" /> Creating your preview…</span> : <span>Preview before you pay</span>}
                                        </div>
                                    </div>
                                </motion.div>

                                {/* Steps 2-4: actual editor shell styles, tabs, color schemes, Deploy */}
                                <motion.div initial={false} animate={{ opacity: editorVisible ? 1 : 0 }} transition={{ duration: reducedMotion ? 0 : 0.3 }} aria-hidden={!editorVisible} className={`absolute inset-0 z-20 flex flex-col bg-white ${editorVisible ? "" : "pointer-events-none"}`}>
                                    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-neutral-200 bg-white px-3 sm:px-4">
                                        <KlonerWordmark className="mr-auto text-xl sm:text-2xl" />
                                        <button type="button" tabIndex={editorVisible ? 0 : -1} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-neutral-300 bg-white px-2 py-1 text-[12px] font-semibold text-neutral-700 shadow-md hover:bg-neutral-50 xl:px-3" aria-label="Download code"><Download className="h-3.5 w-3.5" /><span className="hidden xl:inline">Download code</span></button>
                                        <motion.button type="button" ref={deployButtonRef} tabIndex={editorVisible ? 0 : -1} onClick={() => setPhase("success")} className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2 py-1 text-[12px] font-semibold text-white shadow-md transition hover:opacity-90 xl:px-3 xl:text-[13px] ${isDeployedState ? "border-emerald-600 bg-emerald-600" : "border-[#FF8D21] bg-[#FF8D21]"}`} animate={{ scale: phase === "deployClick" ? 0.94 : 1, y: phase === "deployClick" ? 1 : 0 }} transition={{ duration: 0.14 }} aria-label="Deploy">
                                            {phase === "deploying" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : isDeployedState ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Rocket className="h-3.5 w-3.5" />}
                                            <span className="hidden sm:inline">{phase === "deploying" ? "Deploying…" : isDeployedState ? "Deployed" : "Deploy"}</span>
                                        </motion.button>
                                        <button type="button" tabIndex={editorVisible ? 0 : -1} className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-300 bg-white text-neutral-700 shadow-md hover:bg-neutral-50" aria-label="Close editor"><X className="h-4 w-4" /></button>
                                    </div>

                                    <div className="relative flex min-h-0 flex-1 flex-col">
                                        <div className="relative min-h-0 flex-1 overflow-hidden transition-colors duration-500" style={{ background: colorApplied ? (selectedPalette ?? ocean).background : "#f7f7f5", color: colorApplied ? (selectedPalette ?? ocean).text : "#262626" }}>
                                            <div className="flex items-center justify-between px-4 py-3 text-[10px] font-semibold uppercase tracking-[0.14em] sm:px-6 sm:text-xs"><span className="font-serif text-base normal-case tracking-[0.2em]">TGC</span><span className="hidden gap-4 md:flex"><span>Home</span><span>Services</span><span>Contact</span><span>Blog</span></span><span className="rounded-sm px-2 py-1 text-[9px] text-white transition-colors duration-500 sm:text-[10px]" style={{ background: colorApplied ? (selectedPalette ?? ocean).primary : "#7d8b94" }}>Book an Appointment</span></div>
                                            <motion.div initial={false} animate={phase === "generating" ? { y: [26, -8, 4, 0], opacity: [0.35, 1, 1, 1] } : { y: 0, opacity: 1 }} transition={{ duration: reducedMotion ? 0 : 0.9, ease: "easeOut" }} className="relative z-10 px-4 pt-5 text-center sm:pt-10">
                                                <p className="text-[9px] uppercase tracking-[0.22em] sm:text-[11px]">Welcome to</p>
                                                <h3 className="mt-2 font-serif text-2xl leading-tight sm:text-5xl">The Grounded Collective</h3>
                                                <p className="mt-2 text-[10px] uppercase tracking-[0.2em] sm:text-xs">Therapy Group</p>
                                                <span className="mt-4 inline-block px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-white transition-colors duration-500 sm:mt-6" style={{ background: colorApplied ? (selectedPalette ?? ocean).primary : "#8a9ba3" }}>Book Now →</span>
                                                <p className="mt-3 text-[9px] uppercase tracking-[0.18em]">Alberta | Canada</p>
                                            </motion.div>
                                            {/* Live-UI picture (no PNG): leaves recolor with the selected scheme */}
                                            <svg aria-hidden="true" viewBox="0 0 800 260" preserveAspectRatio="xMidYMax slice" className="pointer-events-none absolute inset-x-0 bottom-14 h-[38%] w-full sm:bottom-16">
                                                <path d="M60 260 C40 150 90 70 190 30 C210 130 160 220 60 260Z" style={{ fill: colorApplied ? (selectedPalette ?? ocean).primary : "#33565e", transition: "fill 500ms" }} opacity="0.92" />
                                                <path d="M150 260 C170 170 250 120 340 130 C320 210 240 255 150 260Z" style={{ fill: colorApplied ? (selectedPalette ?? ocean).accent : "#527a72", transition: "fill 500ms" }} opacity="0.85" />
                                                <path d="M740 260 C760 150 710 70 610 30 C590 130 640 220 740 260Z" style={{ fill: colorApplied ? (selectedPalette ?? ocean).primary : "#2c4f57", transition: "fill 500ms" }} opacity="0.92" />
                                                <path d="M650 260 C630 170 550 120 460 130 C480 210 560 255 650 260Z" style={{ fill: colorApplied ? (selectedPalette ?? ocean).accent : "#6b8f83", transition: "fill 500ms" }} opacity="0.85" />
                                            </svg>
                                            {phase === "generating" && (
                                                <div className="absolute inset-x-4 bottom-24 z-20 space-y-2 sm:inset-x-10" aria-live="polite">
                                                    {[0, 1, 2].map((i) => (
                                                        <motion.div key={i} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: [14, -4, 0] }} transition={{ delay: reducedMotion ? 0 : i * 0.35, duration: 0.55 }} className="h-3 rounded-full bg-neutral-900/15" style={{ width: `${88 - i * 18}%` }} />
                                                    ))}
                                                    <p className="pt-1 text-xs font-semibold text-neutral-600">Generating your page…</p>
                                                </div>
                                            )}
                                            {phase === "deploying" && <div className="absolute inset-0 z-20 grid place-items-center bg-white/70 backdrop-blur-[2px]"><span className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-neutral-800 shadow-lg"><LoaderCircle className="h-4 w-4 animate-spin text-[#FF8D21]" />Deploying your site…</span></div>}
                                            {isDeployedState && <div className="absolute bottom-20 left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-lg" role="status"><CheckCircle2 className="mr-1.5 inline h-4 w-4" />Deployed successfully</div>}
                                        </div>
                                        {/* Compact color bottom sheet: one small row, never half the UI */}
                                        <motion.div initial={false} animate={{ y: ["editor", "colorClick", "colorApplied", "deployClick", "deploying", "success", "cooldown"].includes(phase) ? 0 : 72, opacity: ["editor", "colorClick", "colorApplied", "deployClick", "deploying", "success", "cooldown"].includes(phase) ? 1 : 0 }} transition={{ duration: reducedMotion ? 0 : 0.3 }} className="absolute inset-x-2 bottom-2 z-30 flex h-14 items-center gap-2 rounded-2xl border border-neutral-200 bg-white/95 px-3 shadow-[0_10px_30px_rgba(15,23,42,0.14)] backdrop-blur sm:inset-x-4 sm:bottom-3" data-color-sheet>
                                            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-neutral-800"><Palette className="h-4 w-4" /><span className="hidden sm:inline">Colors</span></span>
                                            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                                                {EDITOR_COLOR_PRESETS.slice(0, 6).map((palette) => (
                                                    <button key={palette.id} ref={palette.id === "ocean" ? paletteButtonRef : undefined} type="button" tabIndex={editorVisible ? 0 : -1} aria-label={palette.name} aria-pressed={selectedPaletteId === palette.id} title={palette.name} onClick={() => { setSelectedPaletteId(palette.id); setPhase("colorApplied"); }} className="h-9 w-11 shrink-0 overflow-hidden rounded-lg border-2 transition hover:-translate-y-0.5" style={{ borderColor: selectedPaletteId === palette.id ? "#FF8D21" : "#e5e5e5" }}>
                                                        <span className="flex h-full">{[palette.background, palette.primary, palette.accent].map((color, index) => <span key={index} className="flex-1" style={{ background: color }} />)}</span>
                                                    </button>
                                                ))}
                                            </div>
                                            <button type="button" tabIndex={editorVisible ? 0 : -1} onClick={() => setSelectedPaletteId(null)} aria-label="Reset colors" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-200 text-neutral-700"><RotateCcw className="h-4 w-4" /></button>
                                        </motion.div>
                                    </div>
                                </motion.div>
                            </div>
                        </BrowserFrame>
                    </div>
                </div>

                <motion.div
                    initial={{ opacity: 0 }}
                    animate={controls}
                    transition={{ duration: 0.35 }}
                    className="order-1 lg:order-2"
                >
                    <div className="flex flex-wrap items-center justify-start gap-x-3 gap-y-1 text-base text-neutral-600 sm:text-lg">
                        <span className="block font-sans text-[16px] uppercase tracking-[0.1em] text-neutral-500">
                            Website Cloner
                        </span>
                        <KlonerWordmark className="text-2xl sm:text-3xl" />
                    </div>

                    <h2 className="mt-8 max-w-xl text-4xl leading-tight tracking-tight text-neutral-900 sm:text-4xl md:text-6xl">
                        Clone a website from a URL
                    </h2>

                    <p className="mt-6 max-w-2xl text-base leading-relaxed text-neutral-600 sm:mt-10 sm:text-lg">
                        Paste a public URL. Kloner creates a supported website preview you can
                        customize with AI and deploy when it is ready.
                    </p>

                    <button
                        type="button"
                        onClick={openUrlOverlay}
                        className="group mt-8 inline-flex min-h-14 items-center rounded-full bg-[#FF8D21] px-7 py-3 text-base font-semibold text-white whitespace-nowrap shadow-sm transition-all duration-200 ease-out hover:scale-[1.04] hover:shadow-[0_8px_20px_rgba(255,141,33,0.28)] active:scale-[0.98]"
                    >
                        <span>Clone a website</span>
                        <span
                            className="ml-0 w-0 overflow-hidden inline-flex items-center transition-[width,margin] duration-200 ease-out group-hover:w-4 group-hover:ml-1"
                            aria-hidden="true"
                        >
                            <svg
                                viewBox="0 0 20 20"
                                className="h-4 w-4 -translate-x-1 opacity-0 transition-all duration-200 ease-out group-hover:translate-x-0 group-hover:opacity-100"
                            >
                                <path
                                    d="M7 4l6 6-6 6"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </svg>
                        </span>
                    </button>
                </motion.div>
            </div>
        </section>
    );
}

/* ---------- subcomponents ---------- */

function InlineKlonerLoader() {
    return (
        <div className="absolute inset-0 z-10 grid place-items-center">
            <motion.div
                className="relative h-20 w-20"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.25 }}
            >
                <motion.span
                    className="absolute inset-0 rounded-full border-2 border-t-transparent"
                    style={{
                        borderColor: "#FF8D21",
                        borderTopColor: "transparent",
                    }}
                    initial={{ rotate: 0 }}
                    animate={{ rotate: 360 }}
                    transition={{
                        duration: 1.1,
                        repeat: Infinity,
                        repeatType: "loop",
                        ease: "linear",
                    }}
                />
            </motion.div>
        </div>
    );
}

function SequenceCursor({
    phase,
    sceneRef,
    previewButtonRef,
    paletteButtonRef,
    deployButtonRef,
}: {
    phase: Phase;
    sceneRef: React.RefObject<HTMLDivElement>;
    previewButtonRef: React.RefObject<HTMLButtonElement>;
    paletteButtonRef: React.RefObject<HTMLButtonElement>;
    deployButtonRef: React.RefObject<HTMLButtonElement>;
}) {
    const [target, setTarget] = useState({ x: 0, y: 0 });
    const clickPhase = phase === "cloneClick" || phase === "colorClick" || phase === "deployClick";
    const isResetting = phase === "idle";

    useLayoutEffect(() => {
        const scene = sceneRef.current;
        if (!scene) return;
        const updateTarget = () => {
            const button = phase === "editor" || phase === "colorClick" ? paletteButtonRef.current
                : phase === "colorApplied" || phase === "deployClick" || phase === "deploying" || phase === "success" || phase === "cooldown" ? deployButtonRef.current
                : previewButtonRef.current;
            if (!button) return;
            const bounds = scene.getBoundingClientRect();
            const buttonBounds = button.getBoundingClientRect();
            const approaching = phase === "idle" || phase === "typing" || phase === "preview" || phase === "editor" || phase === "colorApplied";
            setTarget({
                x: buttonBounds.left - bounds.left + buttonBounds.width / 2 - (approaching ? 70 : 0),
                y: buttonBounds.top - bounds.top + buttonBounds.height / 2 + (approaching ? 65 : 0),
            });
        };
        updateTarget();
        const observer = new ResizeObserver(updateTarget);
        observer.observe(scene);
        if (previewButtonRef.current) observer.observe(previewButtonRef.current);
        if (paletteButtonRef.current) observer.observe(paletteButtonRef.current);
        if (deployButtonRef.current) observer.observe(deployButtonRef.current);
        return () => observer.disconnect();
    }, [phase, sceneRef, previewButtonRef, paletteButtonRef, deployButtonRef]);

    return (
        <motion.div
            className="pointer-events-none absolute z-30 will-change-transform"
            initial={false}
            animate={{
                left: target.x,
                top: target.y,
                opacity: isResetting ? 0 : 1,
            }}
            transition={{
                left: {
                    duration: isResetting ? 0 : 0.62,
                    ease: [0.25, 0.1, 0.25, 1],
                },
                top: {
                    duration: isResetting ? 0 : 0.62,
                    ease: [0.25, 0.1, 0.25, 1],
                },
                opacity: { duration: isResetting ? 0.12 : 0.2, ease: "easeOut" },
            }}
        >
            <motion.div
                key={clickPhase ? `click-${phase}` : "idle"}
                className="relative"
                animate={
                    clickPhase
                        ? { scale: [1, 0.92, 1], y: [0, 1, 0] }
                        : { scale: 1, y: 0 }
                }
                transition={
                    clickPhase
                        ? {
                              duration: 0.3,
                              ease: "easeOut",
                          }
                        : { duration: 0.2, ease: "easeOut" }
                }
            >
                <MousePointer className="sequence-demo-cursor h-7 w-7 fill-white text-neutral-900 drop-shadow-[0_2px_3px_rgba(0,0,0,0.2)]" />
                {clickPhase ? (
                    <>
                        <motion.span
                            className="absolute -left-1 -top-1 h-4 w-4 rounded-full"
                            style={{ boxShadow: "0 0 0 2px rgba(0,0,0,0.3)" }}
                            animate={{ opacity: [0.8, 0], scale: [0.55, 2.2] }}
                            transition={{ duration: 0.55, ease: "easeOut" }}
                        />
                    </>
                ) : null}
            </motion.div>
        </motion.div>
    );
}

function AnimatedCaret({
    text,
    showCaret,
    className = "",
}: {
    text: string;
    showCaret?: boolean;
    className?: string;
}) {
    return (
        <span className={className}>
            {text}
            <span
                className={[
                    "inline-block w-[0.55ch] -mb-[2px]",
                    showCaret ? "opacity-100" : "opacity-0",
                ].join(" ")}
            >
                <motion.span
                    aria-hidden
                    className="inline-block h-[1.05em] w-[1px] align-middle bg-neutral-800"
                    animate={{ opacity: [0, 1, 0] }}
                    transition={{ duration: 0.6, repeat: Infinity }}
                />
            </span>
        </span>
    );
}

/* ---------- browser chrome + side demos ---------- */

function BrowserFrame({
    children,
    // urlDisplay,
    className = "",
    contentClassName = "",
}: {
    children: React.ReactNode;
    // urlDisplay: string;
    className?: string;
    contentClassName?: string;
}) {
    return (
        <div
            className={[
                "relative rounded-[34px] border border-neutral-200 bg-white shadow-[0_0_32px_rgba(255,255,255,0.12)]",
                className,
            ].join(" ")}
        >
            {/* chrome */}
            <div className="h-12 flex items-center gap-3 px-4 border-b border-neutral-200 bg-white rounded-t-[34px]">
                <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full bg-rose-400" />
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                </div>

                <div className="flex-1">
                    <div className="mx-auto max-w-[820px]">
                        <div className="h-8 rounded-full bg-neutral-50 border border-neutral-200 px-4 flex items-center">
                            <div className="text-[12px] text-neutral-500 truncate">
                                https://kloner.app
                            </div>
                        </div>
                    </div>
                </div>

            </div>

            {/* content viewport */}
            <div
                className={[
                    "relative rounded-b-[34px] overflow-hidden",
                    contentClassName,
                ].join(" ")}
            >
                <div className="absolute inset-0 bg-white" />
                <div className="relative">{children}</div>
            </div>
        </div>
    );
}
