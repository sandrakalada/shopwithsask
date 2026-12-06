-- New Bosta shipment: set the refusal fee (FlexShip, customer opens and refuses) to that region's website delivery fee.
create or replace function public.bosta_region_fee() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://tsyxbnotjjhgxvzlresr.supabase.co/functions/v1/bosta-edit',
    headers := jsonb_build_object('content-type','application/json','x-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='sask_cron_secret')),
    body := jsonb_build_object('action','flex-auto','tracking',new.tracking,'shipmentId',new.id),
    timeout_milliseconds := 90000);
  return null;
end $$;
drop trigger if exists shipments_bosta_region_fee on public.shipments;
create trigger shipments_bosta_region_fee after insert on public.shipments
  for each row when (new.courier ilike 'bosta%' and new.tracking is not null and new.status <> 'cancelled') execute function public.bosta_region_fee();
drop trigger if exists shipments_bosta_region_fee_upd on public.shipments;
create trigger shipments_bosta_region_fee_upd after update of tracking on public.shipments
  for each row when (new.courier ilike 'bosta%' and new.tracking is not null and new.tracking is distinct from old.tracking and new.status <> 'cancelled') execute function public.bosta_region_fee();
