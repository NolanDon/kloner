export {};
const requireAdmin = jest.fn();
jest.mock("next/server", () => ({
    __esModule: true,
    NextResponse: { json: (body: any, init?: { status?: number }) => ({ status: init?.status ?? 200, async json() { return body; } }) },
}));
jest.mock("../../_lib/auth", () => ({
    __esModule: true,
    requireAdmin: (...a: any[]) => requireAdmin(...a),
    getAdminDb: () => { throw new Error("db must not be reached unauthenticated"); },
}));
import { POST } from "./route";
describe("admin refund gate", () => {
    it("rejects non-admin before touching db or Stripe", async () => {
        requireAdmin.mockResolvedValue({ ok: false });
        const res: any = await POST({ json: async () => ({ invoiceId: "in_1" }), headers: { get: () => null } } as any);
        expect(res.status).toBe(403);
    });
});
