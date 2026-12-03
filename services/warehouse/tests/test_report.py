from datetime import UTC, date, datetime

from warehouse.report import Day, Merchant, chart, euros, render

DAYS = [
    Day(date(2026, 11, 16), 10, 6, 120_050, 0, 120_050),
    Day(date(2026, 11, 17), 8, 1, 1_000, 5_000, -4_000),
]
MERCHANTS = [Merchant("<script>alert(1)</script>", 18, 7, 121_050, 5_000, 116_050)]


def test_money_reads_as_euros_with_cents_and_a_real_minus():
    assert euros(120_050) == "€1,200.50"
    assert euros(-4_000) == "−€40.00"
    assert euros(0) == "€0.00"


def test_the_page_carries_the_totals_and_escapes_what_it_did_not_write():
    html = render(DAYS, MERCHANTS, datetime(2026, 12, 3, 10, 0, tzinfo=UTC))

    assert "€1,160.50" in html  # net across merchants
    assert "<script>alert(1)</script>" not in html
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html


def test_a_negative_day_is_drawn_below_the_baseline_with_its_label():
    svg = chart(DAYS)

    assert svg.count('class="bar"') == 2
    assert "net −€40.00" in svg
    assert 'class="grid zero"' in svg


def test_a_small_scale_keeps_its_cents_on_the_axis():
    svg = chart([Day(date(2026, 11, 16), 1, 1, 150, 0, 150)])

    assert "€0.50" in svg or "€1.00" in svg


def test_no_days_is_said_in_words_not_drawn_empty():
    assert "No days with activity yet" in chart([])
