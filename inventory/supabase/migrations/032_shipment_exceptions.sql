-- History of Bosta exceptions per shipment (refused / postponed / no answer ...), kept after the shipment moves on.
alter table public.shipments add column if not exists exceptions jsonb not null default '[]'::jsonb;
