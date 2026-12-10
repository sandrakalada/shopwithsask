-- Hourly audit: Bosta's own view of each open shipment (state, masked state, returning or not, attempts, last exception).
-- The app trusts this over its own reading of the steps.
alter table public.shipments add column if not exists bosta_state jsonb;
