-- Owner's comments on the Shopify order timeline (copied by edge function order-comments); they count in the customer score.
alter table public.orders add column if not exists comments jsonb not null default '[]'::jsonb;
