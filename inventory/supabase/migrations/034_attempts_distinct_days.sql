-- Bosta counts one delivery attempt per day; a second "Picked up" on the same day (after a WhatsApp restart) is not a new attempt.
-- An explicit value (Bosta's attemptsCount, written by bosta-reasons) wins.
create or replace function public.shipment_attempts_from_steps()
 returns trigger language plpgsql as $function$
begin
  if tg_op = 'UPDATE' and new.attempts is distinct from old.attempts then
    return new;
  end if;
  if new.nok_steps is not null and jsonb_typeof(new.nok_steps) = 'array' then
    new.attempts := (
      select count(distinct ((e->>'time')::timestamptz at time zone 'Africa/Cairo')::date) from jsonb_array_elements(new.nok_steps) e
      where coalesce((e->>'done')::boolean, false) and e->>'time' is not null
        and (e->>'label' ~* '^picked up$' or e->>'label' ~* '^out for delivery$')
    )::int;
  end if;
  return new;
end $function$;
update public.shipments set nok_steps = nok_steps where nok_steps is not null;
