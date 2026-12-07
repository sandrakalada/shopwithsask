-- "New order" alert in the app whenever a new order reaches the database (website or manual).
create or replace function public.new_order_alert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.created_at > now() - interval '1 day' and new.cancelled_at is null
     and not exists (select 1 from wa_alerts where order_id = new.id and kind = 'New order') then
    insert into wa_alerts (order_name, order_id, customer, phone, total, kind, detail)
    values (
      new.name, new.id,
      coalesce(new.shipping_address->>'name', ''),
      coalesce(new.shipping_address->>'phone', new.phone),
      new.total, 'New order',
      (select string_agg((li->>'title') || coalesce(' (' || nullif(li->>'variant_title', '') || ')', '') || ' x' || (li->>'quantity'), ', ')
         from jsonb_array_elements(case when jsonb_typeof(new.line_items::jsonb) = 'array' then new.line_items::jsonb else '[]'::jsonb end) li)
    );
  end if;
  return new;
end $$;

drop trigger if exists orders_new_order_alert on public.orders;
create trigger orders_new_order_alert after insert on public.orders
for each row execute function public.new_order_alert();
