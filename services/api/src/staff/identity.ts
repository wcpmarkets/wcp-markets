/**
 * Staff and marketplace identities are separate accounts (0046_staff_separation).
 *
 *   marketplace  buyers and sellers: the app, signed in by phone.
 *   staff        WCP Markets people: the browser console at /admin only, signed in by
 *                an emailed code to a company address. No phone on the account.
 *
 * A staff identity is decided from the verified token, never from a table alone: an
 * account is staff-shaped only if its email is on the company domain AND it has no
 * phone. staff_roles then says what that staff account may do. So a marketplace
 * account can't act as staff even if it somehow got a role row, and the database
 * refuses to give it one (0046's trigger) in the first place.
 */
export const STAFF_EMAIL_DOMAIN = "wcpmarkets.com";

export function isCompanyEmail(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase().endsWith(`@${STAFF_EMAIL_DOMAIN}`);
}

export function isStaffIdentity(email: string | null, phone: string | null): boolean {
  return isCompanyEmail(email) && !phone;
}

/**
 * The endpoints a staff token may call: the console's own (/admin/…), and resolving a
 * dispute (its route predates the /admin prefix). Everything else is the marketplace.
 */
const STAFF_PATHS: { method: string; re: RegExp }[] = [
  { method: "*", re: /^\/admin(\/|$)/ },
  { method: "POST", re: /^\/deals\/[^/]+\/dispute\/resolve$/ },
];

export function staffMayCall(method: string, path: string): boolean {
  return STAFF_PATHS.some((p) => (p.method === "*" || p.method === method.toUpperCase()) && p.re.test(path));
}

/**
 * Test suites' throwaway staff (clitest+…@wcpmarkets.com) aren't real mailboxes: never
 * email them — a bounce on our own domain hurts its sending reputation.
 */
export function isTestAddress(email: string): boolean {
  return /^clitest\+/i.test(email);
}
