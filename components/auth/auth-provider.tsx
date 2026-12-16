"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "firebase/auth";

// Firebase Auth is loaded lazily, after the page is interactive, so the auth
// bundle and its iframe do not block first paint on public pages like the
// homepage. Signed-in behavior is unchanged: the same subscription runs,
// just after hydration instead of in the first bundle.
//
// Stronger gate (Dec 3): lazy is not enough. The lazy import still fires on
// every page load, inside the Lighthouse window, so the 93 KB auth iframe,
// the Google API loader, and ~270 KB of unused JS still land on the homepage
// for visitors who never sign in (Lighthouse Dec 3 01:45: perf 42, iframe.js
// 93.4 KiB still in the trace). So before importing anything Firebase, check
// the signed-in marker Firebase itself leaves in localStorage
// ("firebase:authUser:<apiKey>:[DEFAULT]", browserLocalPersistence). No
// marker means no session: render the signed-out state and load nothing.
// A visitor who signs in on /login gets the marker, and the next page load
// takes the lazy path below, unchanged.
function hasSignedInSession(): boolean {
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith("firebase:authUser:")) return true;
        }
    } catch {
        // Storage is blocked (private mode, etc.). Fall through to the lazy
        // path so a signed-in user still gets their session.
        return true;
    }
    return false;
}

export type UserTier = "free" | "pro" | "agency" | "enterprise" | null;

type AuthContextType = {
    user: (User & Record<string, any>) | null;
    loading: boolean;
    isAdmin: boolean;
    userTier: UserTier;
};

export const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<(User & Record<string, any>) | null>(null);
    const [loading, setLoading] = useState(true);
    const [isAdmin, setIsAdmin] = useState(false);
    const [userTier, setUserTier] = useState<UserTier>(null);

    const bootstrappedOnceRef = useRef(false);
    const lastUidRef = useRef<string | null>(null);

    useEffect(() => {
        if (!hasSignedInSession()) {
            // Visitor, no session on this browser: stay signed out and never
            // import the Firebase SDK, its iframe, or the Google API loader.
            // Sign-in is a plain link to /login, which loads auth itself.
            setLoading(false);
            return;
        }
        let unsub: (() => void) | undefined;
        let cancelled = false;
        void (async () => {
            const { onIdTokenChanged, getIdTokenResult } = await import("firebase/auth");
            const { auth, db } = await import("@/lib/firebase");
            const { doc, getDoc } = await import("firebase/firestore");
            const { bootstrapServerSession, resetAuthClientCaches } = await import("@/lib/auth-client");
            if (cancelled || !auth) {
                setLoading(false);
                return;
            }
            unsub = onIdTokenChanged(auth, async (authUser) => {
            try {
                if (authUser) {
                    // Switching accounts in the same tab should start from a clean
                    // client auth cache so stale CSRF/session state cannot leak across users.
                    // CPU trim (Dec 16, 2026): only reset on an actual uid change.
                    // This callback also fires on first load and hourly token
                    // refresh for the same user, and resetting then wiped the
                    // sessionStorage bootstrap stamp and billing tier cache,
                    // forcing a /api/auth/session POST on every reload.
                    if (lastUidRef.current && lastUidRef.current !== authUser.uid) {
                        resetAuthClientCaches();
                        bootstrappedOnceRef.current = false;
                    }
                    lastUidRef.current = authUser.uid;

                    // no forced refresh here; if token refresh fails, keep the
                    // signed-in user and fall back to conservative defaults.
                    let tokenResult: Awaited<ReturnType<typeof getIdTokenResult>> | null = null;
                    try {
                        tokenResult = await getIdTokenResult(authUser);
                    } catch (err) {
                        console.warn("[auth-provider] Firebase token refresh failed; using fallback auth state", err);
                    }

                    let firestoreData: Record<string, any> = {};
                    try {
                        const snap = await getDoc(doc(db, "users", authUser.uid));
                        if (snap.exists()) firestoreData = snap.data() || {};
                    } catch { }

                    setUser(Object.assign(authUser, firestoreData));
                    setIsAdmin(!!tokenResult?.claims?.admin);
                    setUserTier((tokenResult?.claims?.userTier as UserTier) || "free");

                    // Establish the server session cookie at most once per page load
                    // (and then rely on the global de-dupe + throttle in bootstrapServerSession).
                    if (!bootstrappedOnceRef.current) {
                        bootstrappedOnceRef.current = true;
                        void bootstrapServerSession({
                            forceRefresh: false,
                            minIntervalMs: 30 * 60 * 1000,
                            timeoutMs: 12_000,
                            reason: "auth_provider_init",
                        });
                    }
                } else {
                    lastUidRef.current = null;
                    resetAuthClientCaches();
                    setUser(null);
                    setIsAdmin(false);
                    setUserTier(null);
                    bootstrappedOnceRef.current = false;
                }
            } finally {
                setLoading(false);
            }
        });
        })();
        return () => {
            cancelled = true;
            unsub?.();
        };
    }, []);

    const value = useMemo(() => ({ user, loading, isAdmin, userTier }), [user, loading, isAdmin, userTier]);
    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// Optional: convenient re-export so both imports work
export function useAuthFromProvider() {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
    return ctx;
}
