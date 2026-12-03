-- Per merchant and day (UTC): payments started, payments paid and their volume,
-- refunds that succeeded, and what is left. Money is counted on the day it moved:
-- a payment on the day it was paid, a refund on the day it succeeded.
with activity as (
  select merchant_id, cast(first_seen_at as date) as day,
         1 as payments_created, 0 as payments_paid, 0 as paid_minor, 0 as refunded_minor
  from {{ ref('fct_payments') }}

  union all

  select merchant_id, cast(paid_at as date) as day,
         0 as payments_created, 1 as payments_paid, amount_minor as paid_minor,
         0 as refunded_minor
  from {{ ref('fct_payments') }}
  where paid_at is not null

  union all

  select merchant_id, cast(succeeded_at as date) as day,
         0 as payments_created, 0 as payments_paid, 0 as paid_minor,
         amount_minor as refunded_minor
  from {{ ref('fct_refunds') }}
  where succeeded_at is not null
)

select
  merchant_id,
  day,
  sum(payments_created) as payments_created,
  sum(payments_paid) as payments_paid,
  sum(paid_minor) as paid_minor,
  sum(refunded_minor) as refunded_minor,
  sum(paid_minor) - sum(refunded_minor) as net_minor
from activity
group by merchant_id, day
