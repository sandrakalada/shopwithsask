-- Bosta delivery attempts so far (shown as x/3, used for the customer score)
alter table public.shipments add column if not exists attempts integer not null default 0;

-- attempts = courier runs in the saved Bosta steps (a hub "Picked up" by a courier, or "Out for delivery")
create or replace function public.shipment_attempts_from_steps() returns trigger language plpgsql as $$
begin
  if new.nok_steps is not null and jsonb_typeof(new.nok_steps) = 'array' then
    new.attempts := greatest(coalesce(new.attempts, 0), (
      select count(*) from jsonb_array_elements(new.nok_steps) e
      where coalesce((e->>'done')::boolean, false)
        and (e->>'label' ~* '^picked up$' or e->>'label' ~* '^out for delivery$')
    )::int);
  end if;
  return new;
end $$;
drop trigger if exists shipments_attempts on public.shipments;
create trigger shipments_attempts before insert or update of nok_steps, attempts on public.shipments
  for each row execute function public.shipment_attempts_from_steps();
update public.shipments set nok_steps = nok_steps where nok_steps is not null;
