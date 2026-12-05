/**
 * A client's Idempotency-Key, namespaced. Deal idempotency keys are unique per deal
 * and shared with the system's own (`paystack:<reference>`, `paystack-late:…`), and
 * a buyer can see a Paystack reference — so a client key is prefixed and can never
 * collide with (and pre-empt) a system transition.
 */
export const idem = (c: { req: { header: (n: string) => string | undefined } }): string | undefined => {
  const k = c.req.header("idempotency-key");
  return k ? `c:${k}` : undefined;
};
