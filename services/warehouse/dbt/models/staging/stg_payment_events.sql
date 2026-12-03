select
  event_id,
  event_seq,
  aggregate_id as payment_id,
  merchant_id,
  {{ json_text('data', '$.data.from_status') }} as from_status,
  {{ json_text('data', '$.data.to_status') }} as to_status,
  cast({{ json_text('data', '$.data.amount_minor') }} as {{ dbt.type_bigint() }}) as amount_minor,
  {{ json_text('data', '$.data.currency') }} as currency,
  {{ json_text('data', '$.data.source') }} as source,
  created_at as occurred_at
from {{ ref('stg_outbox_events') }}
where aggregate_type = 'payment'
