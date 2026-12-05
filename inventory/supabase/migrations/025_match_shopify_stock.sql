-- Make app quantities equal Shopify's, one locked row at a time, so two syncs running together
-- cannot both add the same difference (they used to: a new product got +1 twice).
create or replace function public.match_shopify_stock(items jsonb, note text default 'Matched to Shopify')
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  it record;
  cur integer;
  pend integer;
  diff integer;
  changed integer := 0;
begin
  for it in
    select (e->>'id')::uuid as id, (e->>'qty')::integer as qty
    from jsonb_array_elements(items) e
    order by 1
  loop
    select quantity into cur from variants where id = it.id for update;
    if not found then continue; end if;
    -- app changes still on their way to Shopify are kept
    select coalesce(sum(delta), 0) into pend from stock_movements
      where variant_id = it.id and source = 'app' and shopify_pushed_at is null;
    diff := it.qty - (cur - pend);
    if diff <> 0 then
      insert into stock_movements (id, variant_id, delta, reason, note, source, user_email, shopify_pushed_at)
      values (gen_random_uuid(), it.id, diff, 'shopify', note, 'shopify', 'Shopify', now());
      changed := changed + 1;
    end if;
  end loop;
  return changed;
end $$;

revoke all on function public.match_shopify_stock(jsonb, text) from public, anon, authenticated;
grant execute on function public.match_shopify_stock(jsonb, text) to service_role;
