// hooks/useVercelIntegration.ts
import { useCallback, useEffect, useState } from "react";

export type VercelStatus = "loading" | "connected" | "disconnected" | "error";

type VercelStatusResponse = {
    connected: boolean;
    blobConfigured?: boolean;
    reason?: string;
    transientError?: boolean;
    user?: { id?: string; email?: string; name?: string } | null;
};

// Module cache: every mount used to pay a fresh /api/vercel/status lookup
// (Firestore read server-side). CPU trim (Dec 16, 2026): TTL 60s to
// 10 minutes + in-flight dedupe for mounts; the exported refresh() still
// forces, and connect/disconnect/OAuth actions already call it, so the
// longer TTL only affects ordinary mounts.
const STATUS_TTL_MS = 10 * 60_000;
let cached: { data: VercelStatusResponse; atMs: number } | null = null;
let inflight: Promise<VercelStatusResponse | null> | null = null;

async function fetchVercelStatus(force: boolean): Promise<VercelStatusResponse | null> {
    if (!force && cached && Date.now() - cached.atMs < STATUS_TTL_MS) {
        return cached.data;
    }
    if (inflight) return inflight;
    inflight = (async () => {
        try {
            const res = await fetch("/api/vercel/status", {
                method: "GET",
                cache: "no-store",
            });
            if (!res.ok) return null;
            const json = (await res.json()) as VercelStatusResponse;
            cached = { data: json, atMs: Date.now() };
            return json;
        } catch {
            return null;
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

export function useVercelIntegration() {
    const [status, setStatus] = useState<VercelStatus>("loading");
    const [meta, setMeta] = useState<VercelStatusResponse | null>(null);
    const [checking, setChecking] = useState(false);

    const load = useCallback(async (force: boolean) => {
        setChecking(true);
        try {
            const json = await fetchVercelStatus(force);
            if (!json) {
                setStatus("error");
                setMeta(null);
                return;
            }
            setMeta(json);
            setStatus(json.connected ? "connected" : "disconnected");
        } finally {
            setChecking(false);
        }
    }, []);

    const refresh = useCallback(async () => load(true), [load]);

    useEffect(() => {
        void load(false);
    }, [load]);

    return {
        status,
        meta,
        checking,
        refresh,
    };
}
