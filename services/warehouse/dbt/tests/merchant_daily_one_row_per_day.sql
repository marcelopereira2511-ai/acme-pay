-- A merchant has one row a day. Rows returned fail the test.
select merchant_id, day, count(*) as rows_for_day
from {{ ref('merchant_daily') }}
group by merchant_id, day
having count(*) > 1
