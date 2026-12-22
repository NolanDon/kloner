// components/UrlOverlayProvider.tsx
"use client";

import { createContext, useContext, useState, ReactNode } from "react";
import dynamic from "next/dynamic";

// Speed (Dec 21, 2026): the overlay is closed on first paint everywhere,
// but its static import put framer-motion in the first bundle of public
// pages. Load it on first open and keep it mounted after, so the close
// animation still runs.
const UrlOverlay = dynamic(() => import("./UrlOverlay"), { ssr: false });

type Ctx = {
    openUrlOverlay: () => void;
};

const UrlOverlayContext = createContext<Ctx | null>(null);

export function UrlOverlayProvider({ children }: { children: ReactNode }) {
    const [open, setOpen] = useState(false);
    const [everOpened, setEverOpened] = useState(false);

    const value: Ctx = {
        openUrlOverlay: () => {
            setEverOpened(true);
            setOpen(true);
        },
    };

    return (
        <UrlOverlayContext.Provider value={value}>
            {children}
            {everOpened ? (
                <UrlOverlay open={open} onClose={() => setOpen(false)} />
            ) : null}
        </UrlOverlayContext.Provider>
    );
}

export function useUrlOverlay() {
    const ctx = useContext(UrlOverlayContext);
    if (!ctx) {
        throw new Error("useUrlOverlay must be used within UrlOverlayProvider");
    }
    return ctx;
}
