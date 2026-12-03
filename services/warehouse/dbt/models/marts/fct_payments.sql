-- One row per payment: where it stands now, and when it was first seen and paid.
-- "Now" is its latest event by the outbox's own order, not by arrival.
with latest as (
  select
    payment_id,
    merchant_id,
    amount_minor,
    currency,
    to_status as status,
    row_number() over (partition by payment_id order by event_seq desc) as recency
  from {{ ref('stg_payment_events') }}
),

times as (
  select
    payment_id,
    min(occurred_at) as first_seen_at,
    min(case when to_status = 'paid' then occurred_at end) as paid_at
  from {{ ref('stg_payment_events') }}
  group by payment_id
)

select
  latest.payment_id,
  latest.merchant_id,
  latest.amount_minor,
  latest.currency,
  latest.status,
  times.first_seen_at,
  times.paid_at
from latest
join times on times.payment_id = latest.payment_id
where latest.recency = 1
