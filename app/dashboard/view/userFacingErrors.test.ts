import { getUserFacingUrlErrorMessage } from "@/src/lib/userFacingErrors";

describe("getUserFacingUrlErrorMessage", () => {
    it("never exposes a raw fetch error", () => {
        expect(getUserFacingUrlErrorMessage({ status: 502, message: "Failed to fetch" })).toBe(
            "We couldn’t reach this website right now. Check that it opens publicly, then try again in a moment.",
        );
    });

    it("handles blocked websites with the exact blocked-site wording", () => {
        expect(getUserFacingUrlErrorMessage({ status: 403, code: "BLOCKED_URL" })).toBe(
            "could not open the page, some sites block tools like ours, and your free scan was not used",
        );
        expect(
            getUserFacingUrlErrorMessage({ status: 403, message: "The site blocked the snapshot request." }),
        ).toBe("could not open the page, some sites block tools like ours, and your free scan was not used");
    });

    it("handles cross-domain redirects", () => {
        expect(getUserFacingUrlErrorMessage({ status: 422, code: "CROSS_DOMAIN_REDIRECT" })).toContain(
            "final destination URL",
        );
    });

    it("handles scan limits without exposing backend details", () => {
        expect(getUserFacingUrlErrorMessage({ status: 429, code: "MONTHLY_SNAPSHOT_LIMIT" })).toContain(
            "monthly scan limit",
        );
    });
});
