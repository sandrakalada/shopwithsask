-- Bosta's own money figures per shipment (wallet.cashCycle from GET /deliveries/business/{tracking}):
-- cod, bosta_fees (taken from the cash), shipping_fees, bundle_discount (shipping paid by the prepaid bundle),
-- collection/insurance/opening_package fees, vat, deposited_amt, deposited_at, size.
alter table public.shipments add column if not exists bosta_wallet jsonb;
