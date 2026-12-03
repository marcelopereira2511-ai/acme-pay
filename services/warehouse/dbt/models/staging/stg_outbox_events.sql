-- Every event once. Pub/Sub delivers at least once, so one event can arrive in
-- several messages; the event's own id (the outbox row's id) is what is unique.
with parsed as (
  select
    {{ json_text('data', '$.id') }} as event_id,
    cast({{ json_text('data', '$.id') }} as {{ dbt.type_bigint() }}) as event_seq,
    {{ json_text('data', '$.type') }} as event_type,
    {{ json_text('data', '$.merchant_id') }} as merchant_id,
    {{ json_text('data', '$.aggregate_type') }} as aggregate_type,
    {{ json_text('data', '$.aggregate_id') }} as aggregate_id,
    cast({{ json_text('data', '$.created_at') }} as {{ dbt.type_timestamp() }}) as created_at,
    data,
    message_id,
    publish_time
  from {{ source('raw', 'payment_events') }}
),

ranked as (
  select
    *,
    row_number() over (partition by event_id order by publish_time, message_id) as copy_number
  from parsed
)

select
  event_id, event_seq, event_type, merchant_id, aggregate_type, aggregate_id, created_at,
  data, message_id, publish_time
from ranked
where copy_number = 1
