-- The daily table adds up to the fact tables it is built from.
with daily as (
  select sum(paid_minor) as paid, sum(refunded_minor) as refunded from {{ ref('merchant_daily') }}
),
facts as (
  select
    (select coalesce(sum(amount_minor), 0) from {{ ref('fct_payments') }} where paid_at is not null) as paid,
    (select coalesce(sum(amount_minor), 0) from {{ ref('fct_refunds') }} where succeeded_at is not null) as refunded
)
select * from daily, facts
where coalesce(daily.paid, 0) <> facts.paid or coalesce(daily.refunded, 0) <> facts.refunded
