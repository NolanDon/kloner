import { checkRateLimit, clientIp, ruleForPath } from './ipRateLimit';

describe('ipRateLimit (card 307)', () => {
  it('allows up to the limit, then blocks with a retry delay', () => {
    const rule = { limit: 3, windowMs: 60_000 };
    const t = 1_000_000;
    expect(checkRateLimit('a', rule, t).allowed).toBe(true);
    expect(checkRateLimit('a', rule, t + 1).allowed).toBe(true);
    expect(checkRateLimit('a', rule, t + 2).allowed).toBe(true);
    const blocked = checkRateLimit('a', rule, t + 3);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it('resets after the window and keeps keys separate', () => {
    const rule = { limit: 1, windowMs: 60_000 };
    const t = 2_000_000;
    expect(checkRateLimit('b', rule, t).allowed).toBe(true);
    expect(checkRateLimit('b', rule, t + 1).allowed).toBe(false);
    expect(checkRateLimit('c', rule, t + 1).allowed).toBe(true);
    expect(checkRateLimit('b', rule, t + 60_000).allowed).toBe(true);
  });

  it('never throttles the Stripe webhook at a low ceiling', () => {
    expect(ruleForPath('/api/stripe/webhook')?.limit).toBeGreaterThanOrEqual(300);
    expect(ruleForPath('/api/admin/users')?.limit).toBe(60);
    expect(ruleForPath('/api/contact')?.limit).toBe(20);
    expect(ruleForPath('/api/ai-edit')).toBeNull();
    expect(ruleForPath('/blog')).toBeNull();
  });

  it('reads the first forwarded IP and falls back safely', () => {
    expect(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }))).toBe('1.2.3.4');
    expect(clientIp(new Headers({ 'cf-connecting-ip': '9.9.9.9' }))).toBe('9.9.9.9');
    expect(clientIp(new Headers())).toBe('unknown');
  });
});
