alter table inbound_webhook_events
  add column if not exists locked_at timestamptz;

alter table push_deliveries
  add column if not exists next_attempt_at timestamptz;

alter table push_deliveries
  alter column next_attempt_at set default now();

update inbound_webhook_events
set locked_at = coalesce(locked_at, updated_at, created_at, now())
where status = 'processing'
  and locked_at is null;

update push_deliveries
set next_attempt_at = case
  when status = 'failed' and attempts >= 5 then null
  else now()
end
where status in ('pending', 'failed')
  and next_attempt_at is null;

create index if not exists inbound_webhook_events_claim_idx
  on inbound_webhook_events (status, next_attempt_at, locked_at, created_at);

create index if not exists push_deliveries_claim_next_attempt_idx
  on push_deliveries (status, next_attempt_at, locked_at, created_at asc);
