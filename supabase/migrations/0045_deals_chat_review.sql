-- Deals + chat review (2026-12-05).
--
-- 1. payments.status gains 'mismatch': a Paystack charge for the wrong amount or
--    currency is parked there (and recorded in reconciliation_exceptions) instead of
--    staying 'initialized', where the sweeper re-verified it every minute forever and
--    it took a slot in its 20-row batch.
-- 2. Conversations behind a deal but with no activity (an offer made without chatting
--    first) were hidden from the inbox, which lists only threads with last_message_at.
--    The API now stamps it on offers and deal moves; this backfills the ones already there.
--
-- Safe to re-run.

alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments add constraint payments_status_check
  check (status in ('initialized', 'success', 'failed', 'abandoned', 'refunded_late', 'mismatch'));

update public.conversations c
set last_message_at = d.last_at
from (
  select listing_id, buyer_id, max(updated_at) as last_at
  from public.deals
  group by listing_id, buyer_id
) d
where c.last_message_at is null
  and d.listing_id = c.listing_id and d.buyer_id = c.buyer_id;
