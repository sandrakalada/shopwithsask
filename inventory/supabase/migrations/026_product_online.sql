-- false = ACTIVE in Shopify but not on the Online Store channel (hidden from the website); the app lists these with the drafts
alter table public.products add column if not exists online boolean;
