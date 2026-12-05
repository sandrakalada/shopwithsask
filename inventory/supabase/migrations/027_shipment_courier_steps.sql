-- every Bosta step so far plus the ones still to come, saved by the hourly check and when a shipment is opened
alter table public.shipments add column if not exists nok_steps jsonb;
