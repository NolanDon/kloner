"use client";

// Self-hosted Monaco (board 373). The old @monaco-editor/react wrapper
// loads Monaco from the jsDelivr CDN by default; the Dec 5 CSP (f924f672)
// blocks that, which broke the code editor. Importing monaco-editor
// directly bundles every script, style, font, and worker same-origin, so
// the CSP needs no CDN allowance at all.
import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";

declare global {
    interface Window {
        MonacoEnvironment?: monaco.Environment;
    }
}

if (typeof window !== "undefined" && !window.MonacoEnvironment) {
    window.MonacoEnvironment = {
        getWorker(_workerId: string, label: string) {
            if (label === "json") {
                return new Worker(
                    new URL("monaco-editor/language/json/json.worker", import.meta.url),
                    { type: "module" }
                );
            }
            if (label === "css" || label === "scss" || label === "less") {
                return new Worker(
                    new URL("monaco-editor/language/css/css.worker", import.meta.url),
                    { type: "module" }
                );
            }
            if (label === "html" || label === "handlebars" || label === "razor") {
                return new Worker(
                    new URL("monaco-editor/language/html/html.worker", import.meta.url),
                    { type: "module" }
                );
            }
            if (label === "typescript" || label === "javascript") {
                return new Worker(
                    new URL("monaco-editor/language/typescript/ts.worker", import.meta.url),
                    { type: "module" }
                );
            }
            return new Worker(
                new URL("monaco-editor/editor/editor.worker", import.meta.url),
                { type: "module" }
            );
        },
    };
}

export default function LocalMonacoEditor({
    language,
    value,
    onChange,
}: {
    language: string;
    value: string;
    onChange: (value: string | undefined) => void;
}) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const initialRef = useRef({ language, value });

    useEffect(() => {
        if (!containerRef.current) return;
        const editor = monaco.editor.create(containerRef.current, {
            value: initialRef.current.value,
            language: initialRef.current.language,
            theme: "vs-dark",
            automaticLayout: true,
            minimap: { enabled: false },
            fontSize: 12,
            lineNumbers: "off",
            scrollBeyondLastLine: false,
        });
        editorRef.current = editor;
        const subscription = editor.onDidChangeModelContent(() => {
            onChangeRef.current(editor.getValue());
        });
        return () => {
            subscription.dispose();
            editor.getModel()?.dispose();
            editor.dispose();
            editorRef.current = null;
        };
    }, []);

    useEffect(() => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return;
        if (model.getLanguageId() !== language) {
            monaco.editor.setModelLanguage(model, language);
        }
        if (editor.getValue() !== value) {
            editor.setValue(value);
        }
    }, [language, value]);

    return <div ref={containerRef} style={{ height: "100%", width: "100%" }} />;
}
