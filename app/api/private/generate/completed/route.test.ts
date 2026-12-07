export {};

jest.mock("next/server", () => {
    return {
        __esModule: true,
        NextResponse: {
            json: (body: any, init?: { status?: number; headers?: Record<string, string> }) => ({
                status: init?.status ?? 200,
                headers: init?.headers ?? {},
                async json() {
                    return body;
                },
            }),
        },
    };
});

const captureUrlScanSuccessMock = jest.fn();

jest.mock("../scanAlerts", () => ({
    __esModule: true,
    captureUrlScanSuccess: (...args: any[]) => captureUrlScanSuccessMock(...args),
}));

jest.mock("../../../_lib/route-guard", () => ({
    __esModule: true,
    requireSessionAndMaybeCsrf: async (_req: any, handler: any) =>
        handler({ uid: "uid_1", req: _req }),
}));

const mockGetAdminDb = jest.fn();

jest.mock("../../../_lib/auth", () => ({
    __esModule: true,
    getAdminDb: (...args: any[]) => mockGetAdminDb(...args),
}));

jest.mock("@/src/lib/publicHttpUrl", () => ({
    __esModule: true,
    validateAndNormalizePublicHttpUrl: (url: string) =>
        typeof url === "string" && /^https?:\/\//.test(url) ? url : null,
}));

function makeDoc(data: any) {
    const store = { ...data };
    const ref = {
        __store: store,
        set: jest.fn(async (patch: any) => {
            Object.assign(store, patch);
        }),
    };
    return {
        ref,
        data: () => ({ ...store }),
        __store: store,
    };
}

function makeDb(doc: any | null) {
    return {
        collection: jest.fn(() => ({
            doc: jest.fn(() => ({
                collection: jest.fn(() => ({
                    where: jest.fn(() => ({
                        limit: jest.fn(() => ({
                            get: jest.fn(async () =>
                                doc
                                    ? { empty: false, docs: [doc] }
                                    : { empty: true, docs: [] }
                            ),
                        })),
                    })),
                })),
            })),
        })),
        runTransaction: jest.fn(async (fn: any) => {
            const tx = {
                get: jest.fn(async (ref: any) => ({ data: () => ({ ...ref.__store }) })),
                set: jest.fn((ref: any, patch: any) => {
                    Object.assign(ref.__store, patch);
                }),
            };
            return fn(tx);
        }),
    };
}

const readyDocData = {
    url: "https://leaderbicycles.com/",
    requestId: "req_async_1",
    finished: true,
    status: "ready",
    zipPath: "archives/uid_1/abc123.zip",
};

describe("POST /api/private/generate/completed", () => {
    beforeEach(() => {
        captureUrlScanSuccessMock.mockReset();
        mockGetAdminDb.mockReset();
    });

    it("requires a requestId", async () => {
        mockGetAdminDb.mockReturnValue(makeDb(null));
        const { POST } = await import("./route");
        const req: any = { json: async () => ({ url: "https://leaderbicycles.com/" }) };
        const res: any = await POST(req);
        expect(res.status).toBe(400);
        expect(captureUrlScanSuccessMock).not.toHaveBeenCalled();
    });

    it("returns 404 when no scan document exists for the URL", async () => {
        mockGetAdminDb.mockReturnValue(makeDb(null));
        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({ requestId: "req_async_1", url: "https://leaderbicycles.com/" }),
        };
        const res: any = await POST(req);
        expect(res.status).toBe(404);
        expect(captureUrlScanSuccessMock).not.toHaveBeenCalled();
    });

    it("does not report when the scan is not ready yet", async () => {
        const doc = makeDoc({ ...readyDocData, finished: false, status: "processing" });
        mockGetAdminDb.mockReturnValue(makeDb(doc));
        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({ requestId: "req_async_1", url: "https://leaderbicycles.com/" }),
        };
        const res: any = await POST(req);
        const body = await res.json();
        expect(res.status).toBe(409);
        expect(body.reported).toBe(false);
        expect(captureUrlScanSuccessMock).not.toHaveBeenCalled();
    });

    it("does not report when the requestId does not match the scan", async () => {
        const doc = makeDoc(readyDocData);
        mockGetAdminDb.mockReturnValue(makeDb(doc));
        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({ requestId: "req_someone_else", url: "https://leaderbicycles.com/" }),
        };
        const res: any = await POST(req);
        const body = await res.json();
        expect(res.status).toBe(409);
        expect(body.reported).toBe(false);
        expect(captureUrlScanSuccessMock).not.toHaveBeenCalled();
    });

    it("reports the Completed alert once for a ready async scan", async () => {
        const doc = makeDoc(readyDocData);
        mockGetAdminDb.mockReturnValue(makeDb(doc));
        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({ requestId: "req_async_1", url: "https://leaderbicycles.com/" }),
        };
        const res: any = await POST(req);
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.reported).toBe(true);
        expect(captureUrlScanSuccessMock).toHaveBeenCalledTimes(1);
        expect(captureUrlScanSuccessMock).toHaveBeenCalledWith(
            expect.objectContaining({
                uid: "uid_1",
                targetUrl: "https://leaderbicycles.com/",
                requestId: "req_async_1",
            })
        );
    });

    it("does not report twice for the same requestId", async () => {
        const doc = makeDoc({ ...readyDocData, scanSuccessAlertRequestId: "req_async_1" });
        mockGetAdminDb.mockReturnValue(makeDb(doc));
        const { POST } = await import("./route");
        const req: any = {
            json: async () => ({ requestId: "req_async_1", url: "https://leaderbicycles.com/" }),
        };
        const res: any = await POST(req);
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(body.reported).toBe(false);
        expect(body.reason).toBe("already_reported");
        expect(captureUrlScanSuccessMock).not.toHaveBeenCalled();
    });
});
