select
  event_id,
  event_seq,
  aggregate_id as refund_id,
  {{ json_text('data', '$.data.payment_id') }} as payment_id,
  merchant_id,
  {{ json_text('data', '$.data.status') }} as status,
  cast({{ json_text('data', '$.data.amount_minor') }} as {{ dbt.type_bigint() }}) as amount_minor,
  {{ json_text('data', '$.data.currency') }} as currency,
  created_at as occurred_at
from {{ ref('stg_outbox_events') }}
where aggregate_type = 'refund'
