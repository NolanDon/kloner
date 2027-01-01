// app/api/stripe/webhook/route.test.ts

export {};
jest.mock("server-only", () => ({}), { virtual: true });

const firestoreStore = new Map<string, Record<string, any>>();
const resendSend = jest.fn();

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

jest.mock("../../_lib/stripeCheckoutAbuse", () => ({ __esModule: true, checkStripeCheckoutAbuse: jest.fn(async () => ({ outcome: "allowed" })) }));
jest.mock("../../_lib/freeTrial", () => ({ __esModule: true, markFreeTrialUsed: jest.fn(async () => {}), hasPriorSubscriptionHistoryForAccount: jest.fn(async () => false) }));
jest.mock("resend", () => {
  return {
    __esModule: true,
    Resend: jest.fn(() => ({
      emails: {
        send: resendSend,
      },
    })),
  };
});

const linkCustomerToUid = jest.fn<Promise<void>, [string, string]>(
  async () => {},
);
const setUserTierFromStripe = jest.fn<Promise<void>, [string, string, any]>(
  async () => {},
);
const mapPriceToTier = jest.fn<string, [string | null]>(
  (priceId: string | null) => (priceId ? "pro" : "free"),
);
const effectiveTierFromStripeSubscription = jest.fn<string, [any]>(
  (args: any) => {
    const status = typeof args?.status === "string" ? args.status : "";
    return status === "active" || status === "trialing"
      ? args?.mappedTier || "free"
      : "free";
  },
);
const getUidForStripeCustomer = jest.fn<Promise<string | null>, [string]>(
  async () => "uid_1",
);

jest.mock("../../_lib/billing", () => {
  return {
    __esModule: true,
    getUidForStripeCustomer: (customerId: string) =>
      getUidForStripeCustomer(customerId),
    linkCustomerToUid: (customerId: string, uid: string) =>
      linkCustomerToUid(customerId, uid),
    mapPriceToTier: (priceId: string | null) => mapPriceToTier(priceId),
    effectiveTierFromStripeSubscription: (args: any) =>
      effectiveTierFromStripeSubscription(args),
    setUserTierFromStripe: (uid: string, tier: string, stripeData: any) =>
      setUserTierFromStripe(uid, tier, stripeData),
  };
});

// Avoid firebase-admin init requiring FIREBASE_SERVICE_ACCOUNT
jest.mock("firebase-admin", () => {
  const keyFor = (name: string, id: string) => `${name}/${id}`;
  const getData = (key: string) => {
    const data = firestoreStore.get(key);
    return data ? { ...data } : undefined;
  };
  const setData = (key: string, data: any, opts?: { merge?: boolean }) => {
    const prev = firestoreStore.get(key) ?? {};
    firestoreStore.set(key, opts?.merge ? { ...prev, ...data, ...(data.offers ? { offers: { ...prev.offers, ...data.offers } } : {}) } : { ...data });
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => {
        const key = keyFor(name, id);
        return {
          id,
          _collection: name,
          get: async () => {
            const data = getData(key);
            return {
              exists: !!data,
              data: () => (data ? { ...data } : undefined),
            };
          },
          set: async (data: any, opts?: { merge?: boolean }) => {
            setData(key, data, opts);
          },
        };
      },
    }),
    runTransaction: async (handler: any) => {
      const tx = {
        get: async (ref: any) => {
          return ref.get();
        },
        set: (ref: any, data: any, opts?: { merge?: boolean }) => {
          const name = String((ref as any)?._collection || "kloner_users");
          const id = String((ref as any)?.id || "uid_1");
          const key = keyFor(name, id);
          setData(key, data, opts);
        },
      };
      return handler(tx);
    },
  };
  const firestore = () => db;
  (firestore as any).FieldValue = {
    serverTimestamp: () => ({ __serverTimestamp: true }),
  };
  return {
    __esModule: true,
    default: {
      apps: [{}],
      firestore,
      auth: () => ({
        getUser: async (uid: string) => ({
          uid,
          email: `${uid}@example.com`,
          displayName: "Nolan",
        }),
      }),
    },
  };
});

describe("POST /api/stripe/webhook", () => {
  beforeEach(() => {
    jest.resetModules();
    linkCustomerToUid.mockClear();
    setUserTierFromStripe.mockClear();
    mapPriceToTier.mockClear();
    effectiveTierFromStripeSubscription.mockClear();
    getUidForStripeCustomer.mockClear();
    resendSend.mockReset().mockResolvedValue({ data: { id: "email_1" } });
    firestoreStore.clear();

    process.env.STRIPE_WEBHOOK_SECRET_TEST = "whsec_test";
    process.env.STRIPE_WEBHOOK_SECRET_LIVE = "";
    process.env.STRIPE_SECRET_KEY_TEST = "sk_test_123";
    process.env.STRIPE_SECRET_KEY_LIVE = "";
    process.env.STRIPE_SECRET_KEY = "";
    process.env.EMAIL_LINK_SECRET = "email-secret";
    process.env.RESEND_API_KEY = "resend_test";
    process.env.NEXT_PUBLIC_SITE_URL = "https://kloner.app";
  });

  it("checkout.session.completed links customer to firebaseUid", async () => {
    const constructEvent = jest.fn(() => ({
      id: "evt_1",
      type: "checkout.session.completed",
      livemode: false,
      data: {
        object: {
          metadata: { firebaseUid: "uid_abc" },
          customer: "cus_abc",
        },
      },
    }));

    jest.doMock("stripe", () => {
      return {
        __esModule: true,
        default: function StripeCtor() {
          return {
            subscriptions: { list: async () => ({ data: [] }) },
            webhooks: { constructEvent },
            invoices: { retrieve: async () => ({}) },
          };
        },
      };
    });

    const { POST } = await import("./route");

    const req = {
      headers: {
        get: (k: string) => (k === "stripe-signature" ? "sig" : null),
      },
      text: async () => "{}",
    } as any;

    const res: any = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(linkCustomerToUid).toHaveBeenCalledWith("cus_abc", "uid_abc");
  });

  it("checkout.session.completed sends the trial welcome email when the checkout is trial-eligible", async () => {
    firestoreStore.set("kloner_users/uid_abc", {});

    const constructEvent = jest.fn(() => ({
      id: "evt_trial",
      type: "checkout.session.completed",
      livemode: false,
      data: {
        object: {
          id: "cs_trial",
          metadata: {
            firebaseUid: "uid_abc",
            plan: "pro",
            trialWelcomeEmail: "1",
          },
          customer: "cus_trial",
          subscription: "sub_trial",
          mode: "subscription",
          payment_status: "no_payment_required",
        },
      },
    }));

    jest.doMock("stripe", () => {
      return {
        __esModule: true,
        default: function StripeCtor() {
          return {
            subscriptions: { list: async () => ({ data: [] }) },
            webhooks: { constructEvent },
            invoices: { retrieve: async () => ({}) },
          };
        },
      };
    });

    const { POST } = await import("./route");

    const req = {
      headers: {
        get: (k: string) => (k === "stripe-signature" ? "sig" : null),
      },
      text: async () => "{}",
    } as any;

    const res: any = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(resendSend).toHaveBeenCalledTimes(1);

    const payload = resendSend.mock.calls[0]?.[0];
    expect(payload.subject).toBe("Welcome to your Kloner trial");
    expect(String(payload.text)).toContain(
      "Visit the dashboard and enter a URL in the top field",
    );
    expect(String(payload.text)).toContain("Open your dashboard:");
    expect(String(payload.text)).not.toContain("Generate website");
    expect(String(payload.text)).not.toContain("Next.js");
    expect(String(payload.text)).not.toContain("reply to this email");

    const userDoc = firestoreStore.get("kloner_users/uid_abc") || {};
    expect(userDoc.trialWelcomeEmailSessionId).toBe("cs_trial");
    expect(userDoc.trialWelcomeEmailSentAt).toBeTruthy();
  });

  it("customer.subscription.updated sets tier to paid tier when status is trialing", async () => {
    const constructEvent = jest.fn(() => ({
      id: "evt_2",
      type: "customer.subscription.updated",
      livemode: false,
      data: {
        object: {
          id: "sub_1",
          status: "trialing",
          customer: "cus_1",
          items: { data: [{ price: { id: "price_live_pro" } }] },
          current_period_end: 123,
          trial_end: 456,
          cancel_at_period_end: false,
        },
      },
    }));

    jest.doMock("stripe", () => {
      return {
        __esModule: true,
        default: function StripeCtor() {
          return {
            subscriptions: { list: async () => ({ data: [] }) },
            webhooks: { constructEvent },
            invoices: { retrieve: async () => ({}) },
          };
        },
      };
    });

    mapPriceToTier.mockReturnValueOnce("pro");
    getUidForStripeCustomer.mockResolvedValueOnce("uid_1");

    const { POST } = await import("./route");

    const req = {
      headers: {
        get: (k: string) => (k === "stripe-signature" ? "sig" : null),
      },
      text: async () => "{}",
    } as any;

    const res: any = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);

    expect(setUserTierFromStripe).toHaveBeenCalledWith(
      "uid_1",
      "pro",
      expect.objectContaining({
        customerId: "cus_1",
        subscriptionId: "sub_1",
        priceId: "price_live_pro",
        status: "trialing",
      }),
    );
  });

  it("invoice.paid syncs tier from the live subscription without subscription.updated", async () => {
    const constructEvent = jest.fn(() => ({
      id: "evt_paid",
      type: "invoice.paid",
      livemode: false,
      data: {
        object: {
          id: "in_1",
          status: "paid",
          customer: "cus_1",
          amount_paid: 2900,
          currency: "usd",
          payment_intent: "pi_1",
          charge: "ch_1",
          parent: { subscription_details: { subscription: "sub_1", metadata: {} } },
          lines: { data: [{ price: { id: "price_live_pro" } }] },
        },
      },
    }));
    jest.doMock("stripe", () => ({
      __esModule: true,
      default: function StripeCtor() {
        return {
          subscriptions: {
            list: async () => ({ data: [] }),
            retrieve: async () => ({
              id: "sub_1",
              status: "active",
              customer: "cus_1",
              created: 100,
              trial_end: 456,
              cancel_at_period_end: false,
              items: { data: [{ price: { id: "price_live_pro" }, current_period_end: 999 }] },
            }),
          },
          webhooks: { constructEvent },
          invoices: { retrieve: async () => ({}) },
          charges: { retrieve: async () => ({ id: "ch_1", payment_intent: "pi_1", metadata: {} }) },
          paymentIntents: { retrieve: async () => ({ id: "pi_1", metadata: {} }) },
          customers: { retrieve: async () => ({ id: "cus_1", metadata: {} }) },
        };
      },
    }));
    getUidForStripeCustomer.mockResolvedValueOnce("uid_1");
    const { POST } = await import("./route");
    const req = {
      headers: { get: (k: string) => (k === "stripe-signature" ? "sig" : null) },
      text: async () => "{}",
    } as any;
    const res: any = await POST(req);
    expect(res.status).toBe(200);
    expect(setUserTierFromStripe).toHaveBeenCalledWith(
      "uid_1",
      "pro",
      expect.objectContaining({
        customerId: "cus_1",
        subscriptionId: "sub_1",
        priceId: "price_live_pro",
        status: "active",
        currentPeriodEnd: 999,
      }),
    );
  });

  it.each(["checkout.session.expired", "checkout.session.async_payment_failed"])("%s sends a one-time recovery email for abandoned pro checkout", async (eventType) => {
    firestoreStore.set("kloner_users/uid_abc", {
      stripeCustomerId: "cus_abc",
      notificationPrefs: {
        journeyEmails: true,
      },
    });

    const constructEvent = jest.fn(() => ({
      id: "evt_expired",
      type: eventType,
      livemode: false,
      data: {
        object: {
          id: "cs_expired",
          metadata: {
            firebaseUid: "uid_abc",
            plan: "pro",
          },
          customer: "cus_abc",
        },
      },
    }));

    jest.doMock("stripe", () => {
      return {
        __esModule: true,
        default: function StripeCtor() {
          return {
            subscriptions: { list: async () => ({ data: [] }) },
            checkout: { sessions: { list: async () => ({ data: [{
              id: "cs_expired",
              mode: "subscription",
              status: eventType === "checkout.session.expired" ? "expired" : "complete",
              payment_status: "unpaid",
              created: 1,
              expires_at: 0,
            }] }) } },
            webhooks: { constructEvent },
            invoices: { retrieve: async () => ({}) },
          };
        },
      };
    });

    const { POST } = await import("./route");

    const req = {
      headers: {
        get: (k: string) => (k === "stripe-signature" ? "sig" : null),
      },
      text: async () => "{}",
    } as any;

    const res: any = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(resendSend).toHaveBeenCalledTimes(1);
    const payload = resendSend.mock.calls[0]?.[0];
    expect(payload.subject).toMatch(/ready|waiting/i);
    expect(String(payload.text)).toContain("/api/billing/recovery-checkout?t=");
    expect(String(payload.text)).toContain("/api/email/unsubscribe?t=");
    const userDoc = firestoreStore.get("kloner_users/uid_abc") || {};
    expect(userDoc.offers?.exitOffer40RecoveryEmailSentAt).toBeTruthy();
  });

  it("returns a retryable error when Resend rejects an expired-checkout email", async () => {
    firestoreStore.set("kloner_users/uid_abc", { stripeCustomerId: "cus_abc" });
    resendSend.mockResolvedValueOnce({ error: { message: "Resend unavailable" } });
    jest.doMock("stripe", () => ({
      __esModule: true,
      default: function StripeCtor() {
        return {
          subscriptions: { list: async () => ({ data: [] }) },
          checkout: { sessions: { list: async () => ({ data: [{
            id: "cs_retry",
            mode: "subscription",
            status: "expired",
            payment_status: "unpaid",
            created: 1,
            expires_at: 0,
          }] }) } },
          webhooks: { constructEvent: () => ({
            id: "evt_expired_retry", type: "checkout.session.expired", livemode: false,
            data: { object: { id: "cs_retry", customer: "cus_abc", metadata: { firebaseUid: "uid_abc", plan: "pro" } } },
          }) },
        };
      },
    }));
    const { POST } = await import("./route");
    const req = { headers: { get: () => "sig" }, text: async () => "{}" } as any;
    const first: any = await POST(req);
    expect(first.status).toBe(500);
    expect(firestoreStore.get("kloner_users/uid_abc")?.offers.exitOffer40RecoveryEmailSentAt).toBeFalsy();
    const retry: any = await POST(req);
    expect(retry.status).toBe(200);
    expect(resendSend).toHaveBeenCalledTimes(2);
  });

  it("does not send the recovery email when the user was recently active", async () => {
    firestoreStore.set("kloner_users/uid_abc", {
      stripeCustomerId: "cus_abc",
      notificationPrefs: {
        journeyEmails: true,
      },
      lastAppActivityAt: Date.now(),
    });

    const constructEvent = jest.fn(() => ({
      id: "evt_expired",
      type: "checkout.session.expired",
      livemode: false,
      data: {
        object: {
          id: "cs_expired",
          metadata: {
            firebaseUid: "uid_abc",
            plan: "pro",
          },
          customer: "cus_abc",
        },
      },
    }));

    jest.doMock("stripe", () => {
      return {
        __esModule: true,
        default: function StripeCtor() {
          return {
            subscriptions: { list: async () => ({ data: [] }) },
            webhooks: { constructEvent },
            invoices: { retrieve: async () => ({}) },
          };
        },
      };
    });

    const { POST } = await import("./route");

    const req = {
      headers: {
        get: (k: string) => (k === "stripe-signature" ? "sig" : null),
      },
      text: async () => "{}",
    } as any;

    const res: any = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(resendSend).not.toHaveBeenCalled();
  });

  it("does not send the recovery email when journey emails are unsubscribed", async () => {
    firestoreStore.set("kloner_users/uid_abc", {
      stripeCustomerId: "cus_abc",
      notificationPrefs: {
        journeyEmails: false,
      },
    });

    const constructEvent = jest.fn(() => ({
      id: "evt_expired",
      type: "checkout.session.expired",
      livemode: false,
      data: {
        object: {
          id: "cs_expired",
          metadata: {
            firebaseUid: "uid_abc",
            plan: "pro",
          },
          customer: "cus_abc",
        },
      },
    }));

    jest.doMock("stripe", () => {
      return {
        __esModule: true,
        default: function StripeCtor() {
          return {
            subscriptions: { list: async () => ({ data: [] }) },
            webhooks: { constructEvent },
            invoices: { retrieve: async () => ({}) },
          };
        },
      };
    });

    const { POST } = await import("./route");

    const req = {
      headers: {
        get: (k: string) => (k === "stripe-signature" ? "sig" : null),
      },
      text: async () => "{}",
    } as any;

    const res: any = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(resendSend).not.toHaveBeenCalled();
  });

  it.each([
    ["scanned", { freeFirstScanUsedAt: Date.now(), stripeStatus: "trialing", tier: "pro" }, 1],
    ["unscanned", { stripeStatus: "trialing", tier: "pro" }, 0],
  ])("invoice.payment_action_required payment recovery is %s-gated", async (_label, userData, expectedSends) => {
    firestoreStore.set("kloner_users/uid_1", userData as any);
    const invoice = {
      id: "in_action", customer: "cus_1", subscription: "sub_1", status: "open",
      amount_remaining: 2900, amount_due: 2900, currency: "usd", billing_reason: "subscription_update",
      hosted_invoice_url: "https://invoice.stripe.com/pay/hosted", lines: { data: [{ price: { id: "price_pro" } }] },
    };
    const constructEvent = jest.fn(() => ({ id: "evt_action", type: "invoice.payment_action_required", livemode: false, data: { object: invoice } }));
    jest.doMock("stripe", () => ({ __esModule: true, default: function StripeCtor() { return {
      subscriptions: { list: async () => ({ data: [] }), retrieve: async () => ({ id: "sub_1", status: "trialing" }) },
      webhooks: { constructEvent },
      invoices: { retrieve: async () => ({ ...invoice, payments: { data: [{ payment: { payment_intent: { id: "pi_1", status: "requires_action", next_action: { type: "redirect_to_url" } } } }] } }) },
      paymentIntents: { retrieve: async () => ({ id: "pi_1", status: "requires_action" }) },
    }; } }));
    const { POST } = await import("./route");
    const req = { headers: { get: (k: string) => (k === "stripe-signature" ? "sig" : null) }, text: async () => "{}" } as any;
    const res: any = await POST(req);
    expect(res.status).toBe(200);
    expect(resendSend).toHaveBeenCalledTimes(expectedSends as number);
    if (expectedSends) {
      expect(resendSend.mock.calls[0][0].text).toContain("Complete payment and go live");
      expect(resendSend.mock.calls[0][0].text).toContain("https://invoice.stripe.com/pay/hosted");
    }
  });
});
