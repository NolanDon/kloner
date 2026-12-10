// app/extension-auth/page.tsx
//
// Sign-in handoff for the Kloner Chrome extension (spec section 4).
// No pasted tokens: the user signs in here with their normal Kloner login,
// and this page hands the extension a Firebase ID token + refresh token
// through externally_connectable messaging. The extension stores them and
// refreshes the ID token itself.
//
// Opened by the extension as /extension-auth?ext=<extension id>.
"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { getIdTokenResult, onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";

type HandoffState =
  | { kind: "waiting" }
  | { kind: "needs-sign-in"; nextUrl: string }
  | { kind: "no-extension" }
  | { kind: "sent"; email: string }
  | { kind: "failed"; message: string };

function sendToExtension(
  extensionId: string,
  message: Record<string, unknown>,
): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const chromeApi = (window as any)?.chrome;
      const sendMessage = chromeApi?.runtime?.sendMessage;
      if (typeof sendMessage !== "function") {
        resolve(false);
        return;
      }
      sendMessage(extensionId, message, () => {
        const err = chromeApi?.runtime?.lastError;
        resolve(!err);
      });
    } catch {
      resolve(false);
    }
  });
}

function ExtensionAuthInner() {
  const searchParams = useSearchParams();
  const extId = searchParams.get("ext") || "";
  const [state, setState] = useState<HandoffState>({ kind: "waiting" });

  useEffect(() => {
    if (!extId) {
      setState({ kind: "no-extension" });
      return;
    }
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setState({
          kind: "needs-sign-in",
          nextUrl: `/login?next=${encodeURIComponent(`/extension-auth?ext=${encodeURIComponent(extId)}`)}`,
        });
        return;
      }
      try {
        const idToken = await user.getIdToken();
        const tokenResult = await getIdTokenResult(user).catch(() => null);
        const expiresAt = tokenResult?.expirationTime
          ? Date.parse(tokenResult.expirationTime)
          : Date.now() + 3600 * 1000;
        const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "";
        const storageBucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || "";
        const ok = await sendToExtension(extId, {
          type: "kloner-auth",
          idToken,
          refreshToken: user.refreshToken,
          email: user.email || "",
          uid: user.uid,
          apiKey,
          storageBucket,
          tokenExpiresAt: expiresAt,
        });
        if (!ok) {
          setState({
            kind: "failed",
            message:
              "The Kloner extension did not answer. Check it is installed, then try again from the extension popup.",
          });
          return;
        }
        setState({ kind: "sent", email: user.email || "" });
        window.setTimeout(() => window.close(), 1500);
      } catch {
        setState({
          kind: "failed",
          message: "Could not connect the extension. Try again from the extension popup.",
        });
      }
    });
    return () => unsubscribe();
  }, [extId]);

  return (
    <main style={{ maxWidth: 480, margin: "80px auto", padding: "0 20px", fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 22, marginBottom: 8 }}>Connect the Kloner extension</h1>
      {state.kind === "waiting" && <p>Checking your Kloner sign-in…</p>}
      {state.kind === "needs-sign-in" && (
        <p>
          Sign in to Kloner first, then the extension connects automatically.{" "}
          <a href={state.nextUrl}>Sign in to Kloner</a>
        </p>
      )}
      {state.kind === "no-extension" && (
        <p>
          This page connects the Kloner Chrome extension to your account. Open it from the
          extension popup instead of visiting it directly.
        </p>
      )}
      {state.kind === "sent" && (
        <p>
          Connected{state.email ? ` as ${state.email}` : ""}. You can close this tab and
          clone from the extension popup.
        </p>
      )}
      {state.kind === "failed" && <p>{state.message}</p>}
    </main>
  );
}

export default function ExtensionAuthPage() {
  return (
    <Suspense fallback={<main style={{ maxWidth: 480, margin: "80px auto", padding: "0 20px" }}><p>Loading…</p></main>}>
      <ExtensionAuthInner />
    </Suspense>
  );
}
