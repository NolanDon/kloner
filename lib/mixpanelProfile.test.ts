import { buildMixpanelProfileProps } from "./mixpanel";

describe("buildMixpanelProfileProps", () => {
    it("sends $email/$name when present", () => {
        expect(buildMixpanelProfileProps({ email: " a@b.com ", displayName: "A B", userTier: "pro", isAdmin: false }))
            .toEqual({ $email: "a@b.com", $name: "A B", userTier: "pro", isAdmin: false });
    });
    it("omits absent values instead of undefined/null", () => {
        expect(buildMixpanelProfileProps({ email: null, displayName: undefined, userTier: null }))
            .toEqual({});
        expect(buildMixpanelProfileProps({ email: "  ", userTier: "free" })).toEqual({ userTier: "free" });
    });
});
