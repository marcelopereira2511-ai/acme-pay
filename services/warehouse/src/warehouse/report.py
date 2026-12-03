"""A one-page report from the marts: what was paid, refunded and kept, day by day.

The laptop's dashboard for phase 7: one self-contained HTML file, no scripts or
fonts fetched from anywhere, light and dark. In the cloud the same marts are in
BigQuery, where Looker Studio reads them (the owner's to connect).

    python -m warehouse.report --database warehouse.duckdb --out out/report.html
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import UTC, date, datetime
from html import escape
from pathlib import Path

import duckdb

CHART_WIDTH = 760
CHART_HEIGHT = 240
PAD_LEFT = 64
PAD_RIGHT = 12
PAD_TOP = 12
PAD_BOTTOM = 28
BAR_GAP = 2
GRID_LINES = 4
MINOR_PER_EURO = 100


@dataclass(frozen=True)
class Day:
    day: date
    payments_created: int
    payments_paid: int
    paid_minor: int
    refunded_minor: int
    net_minor: int


@dataclass(frozen=True)
class Merchant:
    merchant_id: str
    payments_created: int
    payments_paid: int
    paid_minor: int
    refunded_minor: int
    net_minor: int


def read_days(connection: duckdb.DuckDBPyConnection) -> list[Day]:
    rows = connection.execute(
        """
        SELECT day, sum(payments_created), sum(payments_paid), sum(paid_minor),
               sum(refunded_minor), sum(net_minor)
        FROM merchant_daily GROUP BY day ORDER BY day
        """
    ).fetchall()
    return [Day(*(row[0], *(int(value) for value in row[1:]))) for row in rows]


def read_merchants(connection: duckdb.DuckDBPyConnection) -> list[Merchant]:
    rows = connection.execute(
        """
        SELECT merchant_id, sum(payments_created), sum(payments_paid), sum(paid_minor),
               sum(refunded_minor), sum(net_minor)
        FROM merchant_daily GROUP BY merchant_id ORDER BY sum(net_minor) DESC, merchant_id
        """
    ).fetchall()
    return [Merchant(str(row[0]), *(int(value) for value in row[1:])) for row in rows]


def euros(minor: int) -> str:
    sign = "−" if minor < 0 else ""
    whole, cents = divmod(abs(minor), 100)
    return f"{sign}€{whole:,}.{cents:02d}"


def _nice_step(span: int) -> int:
    """A round gridline step (1, 2 or 5 times a power of ten) for the span."""
    raw = max(span / GRID_LINES, 1)
    power = 10 ** (len(str(int(raw))) - 1)
    for factor in (1, 2, 5, 10):
        if factor * power >= raw:
            return factor * power
    return 10 * power


def chart(days: list[Day]) -> str:
    """Bars of net volume a day, from a zero baseline (a day can be negative)."""
    if not days:
        return '<p class="empty">No days with activity yet.</p>'
    low = min(0, *(d.net_minor for d in days))
    high = max(0, *(d.net_minor for d in days))
    step = _nice_step(high - low)
    low = (low // step) * step
    high = -((-high) // step) * step or step
    plot_w = CHART_WIDTH - PAD_LEFT - PAD_RIGHT
    plot_h = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM

    def y(value: int) -> float:
        return PAD_TOP + (high - value) / (high - low) * plot_h

    parts = []
    for tick in range(low, high + 1, step):
        parts.append(
            f'<line class="grid{" zero" if tick == 0 else ""}" '
            f'x1="{PAD_LEFT}" x2="{CHART_WIDTH - PAD_RIGHT}" '
            f'y1="{y(tick):.1f}" y2="{y(tick):.1f}"/>'
            f'<text class="tick" x="{PAD_LEFT - 8}" y="{y(tick) + 4:.1f}" text-anchor="end">'
            f"{escape(euros(tick) if step < MINOR_PER_EURO else euros(tick).split('.')[0])}</text>"
        )
    slot = plot_w / len(days)
    width = max(slot - BAR_GAP, 1)
    radius = min(4, width / 2)
    for index, d in enumerate(days):
        x = PAD_LEFT + index * slot + BAR_GAP / 2
        top, bottom = sorted((y(d.net_minor), y(0)))
        height = max(bottom - top, 0.5)
        label = (
            f"{d.day.isoformat()}: net {euros(d.net_minor)} "
            f"(paid {euros(d.paid_minor)}, refunded {euros(d.refunded_minor)})"
        )
        # Rounded only at the end away from the baseline.
        rounded_top = d.net_minor >= 0
        parts.append(
            f'<g class="bar" tabindex="0" data-tip="{escape(label)}">'
            f'<rect class="hit" x="{PAD_LEFT + index * slot:.1f}" y="{PAD_TOP}" '
            f'width="{slot:.1f}" height="{plot_h}"/>'
            f'<path class="mark" d="{_bar_path(x, top, width, height, radius, rounded_top)}"/>'
            f"<title>{escape(label)}</title></g>"
        )
    first, last = days[0].day.isoformat(), days[-1].day.isoformat()
    parts.append(
        f'<text class="tick" x="{PAD_LEFT}" y="{CHART_HEIGHT - 8}">{first}</text>'
        f'<text class="tick" x="{CHART_WIDTH - PAD_RIGHT}" y="{CHART_HEIGHT - 8}" '
        f'text-anchor="end">{last}</text>'
    )
    return (
        f'<svg class="chart" viewBox="0 0 {CHART_WIDTH} {CHART_HEIGHT}" role="group" '
        f'aria-label="Net volume a day, {first} to {last}. The same numbers are in the table '
        f'below.">{"".join(parts)}</svg>'
    )


def _bar_path(x: float, top: float, width: float, height: float, r: float, up: bool) -> str:
    r = min(r, height)
    right, bottom = x + width, top + height
    if up:
        return (
            f"M{x:.1f},{bottom:.1f}V{top + r:.1f}Q{x:.1f},{top:.1f} {x + r:.1f},{top:.1f}"
            f"H{right - r:.1f}Q{right:.1f},{top:.1f} {right:.1f},{top + r:.1f}V{bottom:.1f}Z"
        )
    return (
        f"M{x:.1f},{top:.1f}V{bottom - r:.1f}Q{x:.1f},{bottom:.1f} {x + r:.1f},{bottom:.1f}"
        f"H{right - r:.1f}Q{right:.1f},{bottom:.1f} {right:.1f},{bottom - r:.1f}V{top:.1f}Z"
    )


def _tile(label: str, value: str) -> str:
    return (
        f'<div class="tile"><p class="label">{escape(label)}</p>'
        f'<p class="value">{escape(value)}</p></div>'
    )


def render(days: list[Day], merchants: list[Merchant], generated: datetime) -> str:
    total = Merchant(
        "all",
        sum(m.payments_created for m in merchants),
        sum(m.payments_paid for m in merchants),
        sum(m.paid_minor for m in merchants),
        sum(m.refunded_minor for m in merchants),
        sum(m.net_minor for m in merchants),
    )
    tiles = "".join(
        [
            _tile("Payments started", f"{total.payments_created:,}"),
            _tile("Payments paid", f"{total.payments_paid:,}"),
            _tile("Paid", euros(total.paid_minor)),
            _tile("Refunded", euros(total.refunded_minor)),
            _tile("Net", euros(total.net_minor)),
        ]
    )
    day_rows = "".join(
        f"<tr><td>{d.day.isoformat()}</td><td>{d.payments_created:,}</td>"
        f"<td>{d.payments_paid:,}</td><td>{euros(d.paid_minor)}</td>"
        f"<td>{euros(d.refunded_minor)}</td><td>{euros(d.net_minor)}</td></tr>"
        for d in days
    )
    merchant_rows = "".join(
        f"<tr><td><code>{escape(m.merchant_id)}</code></td><td>{m.payments_created:,}</td>"
        f"<td>{m.payments_paid:,}</td><td>{euros(m.paid_minor)}</td>"
        f"<td>{euros(m.refunded_minor)}</td><td>{euros(m.net_minor)}</td></tr>"
        for m in merchants
    )
    head = (
        "<tr><th scope=col>{first}</th><th scope=col>Started</th><th scope=col>Paid</th>"
        "<th scope=col>Paid volume</th><th scope=col>Refunded</th><th scope=col>Net</th></tr>"
    )
    return TEMPLATE.format(
        generated=generated.strftime("%Y-%m-%d %H:%M UTC"),
        tiles=tiles,
        chart=chart(days),
        day_head=head.format(first="Day (UTC)"),
        day_rows=day_rows,
        merchant_head=head.format(first="Merchant"),
        merchant_rows=merchant_rows,
    )


TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Acme Pay: payments report</title>
<style>
:root {{ color-scheme: light dark; --bg: #f8fafc; --surface: #ffffff; --border: #e2e8f0;
  --text: #0f172a; --muted: #64748b; --grid: #e2e8f0; --zero: #94a3b8; --mark: #1d4ed8; }}
@media (prefers-color-scheme: dark) {{ :root {{ --bg: #020617; --surface: #0b1220;
  --border: #1f2a3d; --text: #f1f5f9; --muted: #94a3b8; --grid: #1f2a3d; --zero: #475569;
  --mark: #3b82f6; }} }}
body {{ margin: 0; background: var(--bg); color: var(--text);
  font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }}
main {{ max-width: 840px; margin: 0 auto; padding: 32px 24px; }}
h1 {{ font-size: 20px; margin: 0 0 4px; }} h2 {{ font-size: 14px; margin: 32px 0 8px; }}
.meta {{ color: var(--muted); margin: 0 0 24px; }}
.tiles {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; }}
.tile {{ background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
  padding: 12px; }}
.tile .label {{ margin: 0; color: var(--muted); font-size: 12px; }}
.tile .value {{ margin: 4px 0 0; font-size: 20px; font-variant-numeric: tabular-nums; }}
.panel {{ background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
  padding: 12px; position: relative; }}
.chart {{ width: 100%; height: auto; display: block; }}
.grid {{ stroke: var(--grid); stroke-width: 1; }} .grid.zero {{ stroke: var(--zero); }}
.tick {{ fill: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }}
.mark {{ fill: var(--mark); }} .hit {{ fill: transparent; }}
.bar:hover .mark, .bar:focus .mark {{ opacity: .75; }} .bar:focus {{ outline: none; }}
.bar:focus .hit {{ stroke: var(--mark); stroke-width: 1; }}
.tip {{ position: absolute; pointer-events: none; background: var(--text); color: var(--bg);
  border-radius: 6px; padding: 6px 8px; font-size: 12px; white-space: nowrap; display: none; }}
table {{ width: 100%; border-collapse: collapse; background: var(--surface);
  border: 1px solid var(--border); border-radius: 8px; font-variant-numeric: tabular-nums; }}
th, td {{ text-align: right; padding: 6px 10px; border-bottom: 1px solid var(--border); }}
th:first-child, td:first-child {{ text-align: left; }}
th {{ color: var(--muted); font-weight: 500; }}
code {{ font-size: 12px; }} .empty {{ color: var(--muted); }}
.scroll {{ overflow-x: auto; }} th, td {{ white-space: nowrap; }}
</style>
</head>
<body>
<main>
<h1>Payments report</h1>
<p class="meta">Test mode, synthetic data. Built from the warehouse's marts on {generated}.
Money is counted on the day it moved: a payment on the day it was paid, a refund on the day
it succeeded.</p>
<section class="tiles" aria-label="Totals">{tiles}</section>
<h2>Net volume a day</h2>
<div class="panel">{chart}<div class="tip" role="presentation"></div></div>
<h2>Every day</h2>
<div class="scroll"><table aria-label="Every day"><thead>{day_head}</thead>
<tbody>{day_rows}</tbody></table></div>
<h2>Every merchant</h2>
<div class="scroll"><table aria-label="Every merchant"><thead>{merchant_head}</thead>
<tbody>{merchant_rows}</tbody></table></div>
</main>
<script>
(() => {{
  const panel = document.querySelector(".panel");
  const tip = panel && panel.querySelector(".tip");
  if (!tip) return;
  const show = (bar, x, y) => {{
    tip.textContent = bar.dataset.tip;
    tip.style.display = "block";
    const box = panel.getBoundingClientRect();
    const left = Math.min(x - box.left + 12, box.width - tip.offsetWidth - 8);
    tip.style.left = Math.max(8, left) + "px";
    tip.style.top = Math.max(8, y - box.top - tip.offsetHeight - 12) + "px";
  }};
  for (const bar of panel.querySelectorAll(".bar")) {{
    bar.addEventListener("mousemove", (e) => show(bar, e.clientX, e.clientY));
    bar.addEventListener("focus", () => {{
      const r = bar.getBoundingClientRect();
      show(bar, r.left + r.width / 2, r.top + r.height / 3);
    }});
    for (const name of ["mouseleave", "blur"]) {{
      bar.addEventListener(name, () => {{ tip.style.display = "none"; }});
    }}
  }}
}})();
</script>
</body>
</html>
"""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", default="warehouse.duckdb")
    parser.add_argument("--out", default="out/report.html")
    args = parser.parse_args()
    connection = duckdb.connect(args.database, read_only=True)
    html = render(read_days(connection), read_merchants(connection), datetime.now(UTC))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    print(f"wrote {out}")  # noqa: T201


if __name__ == "__main__":
    main()
