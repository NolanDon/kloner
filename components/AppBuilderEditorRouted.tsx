"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@/src/hooks/useAuth";
import AppBuilderEditor from "./AppBuilderEditor";
import AppBuilderEditorV3 from "./AppBuilderEditorV3";

const TEST_UID = "FJPVD2BuHrXBLhOFOBWi9oW7Apt1";
const TEST_EMAIL = "nolan796@live.ca";

export default function AppBuilderEditorRouted(props: React.ComponentProps<typeof AppBuilderEditor>) {
    const { user } = useAuth();
    const wakeSentForRef = useRef("");
    const appId = String((props as { appId?: string }).appId || "");
    // Wake one edit-plan worker on editor open so it is ready by the first
    // edit, instead of keeping a warm worker machine running 24/7.
    useEffect(() => {
        if (!user?.uid || !appId) return;
        const key = `${user.uid}:${appId}`;
        if (wakeSentForRef.current === key) return;
        wakeSentForRef.current = key;
        void fetch("/api/app-embeddings/wake", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ appId }),
            credentials: "include",
            keepalive: true,
        }).catch(() => {});
    }, [user?.uid, appId]);
    // V3 is the production default now. Set the env flag to "false" to roll
    // back to the legacy editor without changing routing code.
    const allUsers = process.env.NEXT_PUBLIC_WORKSPACE_AUTONOMY_V3_ENABLED_FOR_ALL !== "false";
    const v3User = allUsers && Boolean(user?.uid) || user?.uid === TEST_UID || user?.email?.toLowerCase() === TEST_EMAIL;
    return v3User ? <AppBuilderEditorV3 {...props} /> : <AppBuilderEditor {...props} />;
}
