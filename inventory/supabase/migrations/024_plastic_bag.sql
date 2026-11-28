-- plastic bag number inside the storage bag (Bag 1..n -> plastic bag 1..n)
alter table public.products add column if not exists plastic_bag integer;
