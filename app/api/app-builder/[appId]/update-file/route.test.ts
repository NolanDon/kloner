export {};

jest.mock("next/server", () => {
    return {
        __esModule: true,
        NextResponse: {
            json: (body: any, init?: { status?: number }) => {
                return {
                    status: init?.status ?? 200,
                    async json() {
                        return body;
                    },
                };
            },
        },
    };
});

const appRefGet = jest.fn();
const appRefUpdate = jest.fn();
const blobWhere = jest.fn();
const blobLimit = jest.fn();
const blobGet = jest.fn();
const blobAdd = jest.fn();
const blobSet = jest.fn();
const buildAppBuilderFileStoragePath = jest.fn(() => "kloner_app_files/uid_1/app_123/storage-object.txt");
const writeStorageText = jest.fn().mockResolvedValue(undefined);
const hydrateAppBuilderFiles = jest.fn(async ({ files }: any) => files);
const readAppBuilderHtmlStorageText = jest.fn(async (_storagePath: string) => {
    const writes = writeStorageText.mock.calls.filter((c: any) => c[0]?.storagePath === _storagePath);
    return writes.length ? writes[writes.length - 1][0].content : null;
});
const blobCol = {
    where: (...args: any[]) => blobWhere(...args),
    add: (...args: any[]) => blobAdd(...args),
};
const restoreAdd = jest.fn().mockResolvedValue(undefined);
const appRef = {
    get: (...args: any[]) => appRefGet(...args),
    update: (...args: any[]) => appRefUpdate(...args),
    collection: jest.fn((name: string) => name === "restore_points" ? { add: restoreAdd } : blobCol),
};

const collectionKlonerApps = jest.fn(() => ({
    doc: () => appRef,
}));
const collectionKlonerUsers = jest.fn(() => ({
    doc: () => ({
        collection: collectionKlonerApps,
    }),
}));
const getAdminDb = jest.fn(() => ({
    collection: collectionKlonerUsers,
}));

jest.mock("../../../_lib/route-guard", () => {
    return {
        __esModule: true,
        requireSessionAndMaybeCsrf: async (_req: any, handler: any) => handler({ uid: "uid_1", req: _req }),
    };
});

jest.mock("../../../_lib/auth", () => {
    return {
        __esModule: true,
        getAdminDb: () => getAdminDb(),
    };
});

jest.mock("../../../_lib/appBuilderScope", () => {
    return {
        __esModule: true,
        assertAppBuilderScope: () => undefined,
    };
});

jest.mock("../../../_lib/htmlStorage", () => {
    return {
        __esModule: true,
        buildAppBuilderFileStoragePath,
        writeStorageText,
        hydrateAppBuilderFiles,
        readAppBuilderHtmlStorageText,
    };
});

describe("POST /api/app-builder/[appId]/update-file", () => {
    beforeEach(() => {
        appRefGet.mockReset();
        appRefUpdate.mockReset();
        blobWhere.mockReset();
        blobLimit.mockReset();
        blobGet.mockReset();
        blobAdd.mockReset();
        blobSet.mockReset();
        restoreAdd.mockClear();
        collectionKlonerUsers.mockClear();
        collectionKlonerApps.mockClear();
        getAdminDb.mockClear();

        blobWhere.mockReturnValue({ limit: blobLimit, get: blobGet });
        blobLimit.mockReturnValue({ get: blobGet });
        blobGet.mockResolvedValue({ empty: true, docs: [] });
        blobAdd.mockResolvedValue(undefined);
        blobSet.mockResolvedValue(undefined);
        buildAppBuilderFileStoragePath.mockClear();
        writeStorageText.mockClear();
        hydrateAppBuilderFiles.mockClear();
        readAppBuilderHtmlStorageText.mockClear();
        // Read-back sees the doc after docRef.update, like real Firestore.
        hydrateAppBuilderFiles.mockImplementation(async ({ files }: any) => {
            const updates = appRefUpdate.mock.calls;
            const lastFiles = updates.length ? updates[updates.length - 1][0]?.files : null;
            if (!lastFiles) return files;
            // Oversized records hydrate from storage; simulate that read.
            const storageWrites = writeStorageText.mock.calls;
            const stored = storageWrites.length ? storageWrites[storageWrites.length - 1][0]?.content : null;
            if (!stored) return lastFiles;
            const hydrated: any = {};
            for (const [path, record] of Object.entries<any>(lastFiles)) {
                hydrated[path] = record?.storagePath && !record?.content
                    ? { ...record, content: stored }
                    : record;
            }
            return hydrated;
        });
        appRefUpdate.mockResolvedValue(undefined);
    });

    it("writes sharded files to shard, files map, and manifest so hydration cannot resurrect stale content", async () => {
        appRefGet.mockResolvedValue({
            exists: true,
            data: () => ({
                fileStorageMode: "sharded",
                fileStorageCollection: "file_blobs",
                fileManifest: {
                    files: [
                        { path: "index.html", content: "<html><body>old</body></html>", inline: true, lastModified: 1 },
                    ],
                },
                files: {
                    "index.html": { content: "", lastModified: 1 },
                },
            }),
        });

        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({
                path: "index.html",
                content: "<html><body>updated</body></html>",
            }),
        };

        const res: any = await POST(req, { params: Promise.resolve({ appId: "app_123" }) });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(blobWhere).toHaveBeenCalledWith("path", "==", "index.html");
        expect(blobAdd).toHaveBeenCalledTimes(1);
        expect(blobAdd.mock.calls[0][0]).toMatchObject({
            path: "index.html",
            content: "<html><body>updated</body></html>",
            encoding: "utf8",
            kind: "text",
            inline: true,
        });
        expect(appRefUpdate).toHaveBeenCalledTimes(1);
        expect(appRefUpdate.mock.calls[0][0]).toMatchObject({
            files: {
                "index.html": { content: "<html><body>updated</body></html>", lastModified: expect.any(Number) },
            },
            fileManifest: {
                files: [
                    expect.objectContaining({ path: "index.html", content: "<html><body>updated</body></html>", inline: true }),
                ],
            },
            updatedAt: expect.any(Date),
        });
    });

    it("fails loudly when read-back hydration does not return the saved content", async () => {
        appRefGet.mockResolvedValue({
            exists: true,
            data: () => ({
                files: {
                    "index.html": { content: "<html>old</html>", lastModified: 1 },
                },
            }),
        });
        hydrateAppBuilderFiles.mockResolvedValue({
            "index.html": { content: "<html>old</html>", lastModified: 1 },
        });

        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({
                path: "index.html",
                content: "<html>new</html>",
            }),
        };

        const res: any = await POST(req, { params: Promise.resolve({ appId: "app_123" }) });
        expect(res.status).toBe(500);
    });

    it("still rewrites inline files for non-sharded apps", async () => {
        appRefGet.mockResolvedValue({
            exists: true,
            data: () => ({
                files: {
                    "index.html": { content: "<html>old</html>", lastModified: 1 },
                },
            }),
        });

        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({
                path: "index.html",
                content: "<html>new</html>",
            }),
        };

        const res: any = await POST(req, { params: Promise.resolve({ appId: "app_123" }) });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(blobAdd).not.toHaveBeenCalled();
        expect(appRefUpdate).toHaveBeenCalledTimes(1);
        expect(appRefUpdate.mock.calls[0][0]).toMatchObject({
            files: {
                "index.html": { content: "<html>new</html>", lastModified: expect.any(Number) },
            },
            updatedAt: expect.any(Date),
        });
    });

    it("stores oversized sharded files in storage instead of Firestore content fields", async () => {
        const oversizedContent = "<html>" + "x".repeat(900_500) + "</html>";
        appRefGet.mockResolvedValue({
            exists: true,
            data: () => ({
                fileStorageMode: "sharded",
                fileStorageCollection: "file_blobs",
                files: {},
            }),
        });

        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({
                path: "index.html",
                content: oversizedContent,
            }),
        };

        const res: any = await POST(req, { params: Promise.resolve({ appId: "app_123" }) });
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(buildAppBuilderFileStoragePath).toHaveBeenCalledWith({
            uid: "uid_1",
            appId: "app_123",
            filePath: "index.html",
        });
        expect(writeStorageText).toHaveBeenCalledWith({
            storagePath: "kloner_app_files/uid_1/app_123/storage-object.txt",
            content: oversizedContent,
            contentType: "text/html; charset=utf-8",
        });
        expect(blobAdd).toHaveBeenCalledTimes(1);
        expect(blobAdd.mock.calls[0][0]).toMatchObject({
            path: "index.html",
            storagePath: "kloner_app_files/uid_1/app_123/storage-object.txt",
            content: "",
            inline: false,
        });
    });

    it("mirrors entry saves to duplicate entry copies and always refreshes htmlStoragePath blob", async () => {
        appRefGet.mockResolvedValue({
            exists: true,
            data: () => ({
                htmlStoragePath: "kloner_app_files/uid_1/app_123/index.html",
                fileManifest: {
                    files: [
                        { path: "index.html", content: "<html><h1>Welcome</h1><p>para</p></html>", inline: true, lastModified: 1 },
                        { path: "public/index.html", content: "<html><h1>Welcome</h1><p>para</p></html>", inline: true, lastModified: 1 },
                        { path: "about.html", content: "<html>about</html>", inline: true, lastModified: 1 },
                    ],
                },
                files: {
                    "index.html": { content: "<html><h1>Welcome</h1><p>para</p></html>", lastModified: 1 },
                    "public/index.html": { content: "<html><h1>Welcome</h1><p>para</p></html>", lastModified: 1 },
                    "about.html": { content: "<html>about</html>", lastModified: 1 },
                },
            }),
        });

        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({
                path: "public/index.html",
                content: "<html><h1>SYNC TEST 123</h1><p>para</p></html>",
            }),
        };

        const res: any = await POST(req, { params: Promise.resolve({ appId: "app_123" }) });
        expect(res.status).toBe(200);
        // Blob refreshed even though multiple HTML files exist and the
        // saved path already had content (the old gate skipped this).
        expect(writeStorageText).toHaveBeenCalledWith({
            storagePath: "kloner_app_files/uid_1/app_123/index.html",
            content: "<html><h1>SYNC TEST 123</h1><p>para</p></html>",
            contentType: "text/html; charset=utf-8",
        });
        const update = appRefUpdate.mock.calls[0][0];
        expect(update.files["public/index.html"].content).toContain("SYNC TEST 123");
        expect(update.files["index.html"].content).toContain("SYNC TEST 123");
        expect(update.files["about.html"].content).toBe("<html>about</html>");
        const manifestByPath = Object.fromEntries(update.fileManifest.files.map((f: any) => [f.path, f.content]));
        expect(manifestByPath["index.html"]).toContain("SYNC TEST 123");
        expect(manifestByPath["public/index.html"]).toContain("SYNC TEST 123");
        expect(manifestByPath["about.html"]).toBe("<html>about</html>");
    });

    it("refuses an entry save whose visible text collapses versus the fullest copy (card 386)", async () => {
        const full = "<html><body><h1>Welcome</h1>" + "<p>" + "Real paragraph text that must not vanish. ".repeat(10) + "</p></body></html>";
        appRefGet.mockResolvedValue({
            exists: true,
            data: () => ({
                files: {
                    "index.html": { content: full, lastModified: 1 },
                    "public/index.html": { content: "<html><body><h1>Welcome</h1></body></html>", lastModified: 1 },
                },
            }),
        });

        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({
                path: "public/index.html",
                content: "<html><body><h1>Welcome edited</h1></body></html>",
            }),
        };

        const res: any = await POST(req, { params: Promise.resolve({ appId: "app_123" }) });
        expect(res.status).toBe(409);
        // Nothing was mirrored over the fuller copy.
        expect(appRefUpdate).not.toHaveBeenCalled();
        expect(writeStorageText).not.toHaveBeenCalled();
    });

    it("snapshots a restore point before an entry save overwrites the copies", async () => {
        const full = "<html><body><h1>Welcome</h1><p>" + "Body copy stays. ".repeat(20) + "</p></body></html>";
        appRefGet.mockResolvedValue({
            exists: true,
            data: () => ({
                files: { "index.html": { content: full, lastModified: 1 } },
            }),
        });

        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({
                path: "index.html",
                content: full.replace("Welcome", "Welcome edited"),
            }),
        };

        const res: any = await POST(req, { params: Promise.resolve({ appId: "app_123" }) });
        expect(res.status).toBe(200);
        expect(restoreAdd).toHaveBeenCalledTimes(1);
        expect(restoreAdd.mock.calls[0][0]).toMatchObject({
            source: "visual-editor",
            paths: ["index.html"],
            before: { "index.html": full },
        });
    });
});
