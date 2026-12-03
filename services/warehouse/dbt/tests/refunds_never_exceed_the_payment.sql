-- What succeeded in refunds for a payment is never more than was paid for it, and
-- only a paid payment has a successful refund. The database enforces both; this
-- checks that the warehouse did not lose or double an event on the way.
select payments.payment_id, payments.status, payments.amount_minor,
       sum(refunds.amount_minor) as refunded_minor
from {{ ref('fct_refunds') }} as refunds
join {{ ref('fct_payments') }} as payments on payments.payment_id = refunds.payment_id
where refunds.status = 'succeeded'
group by payments.payment_id, payments.status, payments.amount_minor
having sum(refunds.amount_minor) > payments.amount_minor or payments.status <> 'paid'
