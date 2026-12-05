"""Read-only detailed chart data; stored power remains watts."""
import math
from datetime import datetime

KEYS = ("power_w", "temperature_c", "humidity_pct", "light_lux")
MAX_RAW_ROWS = 25000


def finite(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None


def chart_sample(row):
    voltage, current = finite(row.get("panel_voltage_v")), finite(row.get("panel_current_ma"))
    return {
        "at": row["received_at"],
        "power_w": None if voltage is None or current is None else voltage * current / 1000,
        "temperature_c": finite(row.get("temperature_c")),
        "humidity_pct": finite(row.get("humidity_pct")),
        "light_lux": finite(row.get("ambient_light_lux")),
        "wet": row.get("rain_detected") if isinstance(row.get("rain_detected"), bool) else None,
    }


def select_chart_points(samples, limit):
    """Keep original points and extrema; never replace measurements with averages."""
    if len(samples) <= limit:
        return samples
    buckets = max(1, (limit - 2) // 20)
    size = math.ceil((len(samples) - 2) / buckets)
    selected = {0, len(samples) - 1}
    for start in range(1, len(samples) - 1, size):
        end = min(start + size, len(samples) - 1)
        selected.update((start, end - 1))
        for key in KEYS:
            valid = [i for i in range(start, end) if samples[i][key] is not None]
            if valid:
                selected.add(min(valid, key=lambda i: samples[i][key]))
                selected.add(max(valid, key=lambda i: samples[i][key]))
            # Keep an unavailable value so the chart does not hide every data gap.
            missing = next((i for i in range(start, end) if samples[i][key] is None), None)
            if missing is not None:
                selected.add(missing)
        for wet in (True, False, None):
            index = next((i for i in range(start, end) if samples[i]["wet"] is wet), None)
            if index is not None:
                selected.add(index)
    # Downsampling must not invent outages merely because selected points are
    # far apart. Carry real >2-minute source gaps through the reduced series.
    gap_prefix = [0]
    for before, after in zip(samples, samples[1:]):
        gap = (datetime.fromisoformat(after["at"].replace("Z", "+00:00")) -
               datetime.fromisoformat(before["at"].replace("Z", "+00:00"))).total_seconds() > 120
        gap_prefix.append(gap_prefix[-1] + int(gap))
    result, previous = [], 0
    for index in sorted(selected):
        result.append({**samples[index], "gap_before": gap_prefix[index] > gap_prefix[previous]})
        previous = index
    return result
