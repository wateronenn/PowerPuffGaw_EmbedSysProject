# Dashboard chart ranges and update rates

Power, temperature/humidity and ambient-light graphs share one time range.
Use 5 min, 15 min (default), 1 hour, 6 hours or Today. Custom From/To inputs
use Bangkok time (ICT) and support windows from 10 seconds to 24 hours,
including older dates. Zoom buttons and Ctrl + mouse wheel zoom the time axis;
drag horizontally to pan. Hover or tap a graph for the nearest reading and
its timestamp. Follow live resumes the moving time window at the current zoom.
Daily energy continues to show the last seven days independently.

## Data path

- Existing Gateway live uploads target 75 ms. The browser listens to the existing
  `/solarMoving/live` SSE connection and buffers each valid delivered frame.
  Time charts draw at most four times per second, including the buffered points;
  they do not issue a database request per live frame.
- The browser keeps at most 12,000 live points in memory (about 15 minutes at the
  target rate). This buffer disappears on page reload. Slow links or the server's
  existing latest-only queue may skip frames; delivery of every ADC sample is
  not guaranteed. Weather and power readings retain their native update periods.
- Persistent telemetry is uploaded about every five seconds. The new read-only
  `/solarMoving/chart-data?start=<ISO timestamp>&end=<ISO timestamp>&max_points=5000`
  endpoint reads saved chart fields from `solar_readings`. Timestamps require
  timezone offsets. The Dashboard loads it on a range change (300 ms debounce)
  and every 60 seconds while the page is open.
- The endpoint pages through up to the newest 25,000 source rows in the chosen
  window. Larger results select original points including channel extrema,
  unavailable values and wet/dry states. No five-minute averaging is applied.
  Metadata reports selection and truncation; zoom into a smaller window for
  full detail. Genuine source gaps longer than two minutes remain disconnected.
- Existing `/latest` and decision-history polls remain at five seconds;
  daily energy/peak summaries remain at 30 seconds. Power is displayed in mW,
  persisted power remains W, and energy remains Wh.

## Running and verification

Restart the backend if it was started without auto-reload, then refresh the
Dashboard. No schema migration or Arduino upload is required for these changes.
Firmware, pins, servo timing and AI control permissions are unchanged.

Focused tests: `python -m unittest discover -s test/unit/backend -p test_chart_data.py` and
`node test/unit/dashboard/test_chart_data.mjs` from the project root.
