-- One row per refund: its latest status, and when it succeeded if it did.
with latest as (
  select
    refund_id,
    payment_id,
    merchant_id,
    amount_minor,
    currency,
    status,
    row_number() over (partition by refund_id order by event_seq desc) as recency
  from {{ ref('stg_refund_events') }}
),

times as (
  select
    refund_id,
    min(occurred_at) as requested_at,
    min(case when status = 'succeeded' then occurred_at end) as succeeded_at
  from {{ ref('stg_refund_events') }}
  group by refund_id
)

select
  latest.refund_id,
  latest.payment_id,
  latest.merchant_id,
  latest.amount_minor,
  latest.currency,
  latest.status,
  times.requested_at,
  times.succeeded_at
from latest
join times on times.refund_id = latest.refund_id
where latest.recency = 1
