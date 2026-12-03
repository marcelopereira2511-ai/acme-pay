{#-
  A text field out of a JSON column, by path ('$.data.amount_minor'). The one
  place the two warehouses differ in what the models use.
-#}
{% macro json_text(column, path) -%}
  {{ return(adapter.dispatch('json_text')(column, path)) }}
{%- endmacro %}

{% macro default__json_text(column, path) -%}
  json_extract_string({{ column }}, '{{ path }}')
{%- endmacro %}

{% macro bigquery__json_text(column, path) -%}
  json_value({{ column }}, '{{ path }}')
{%- endmacro %}
