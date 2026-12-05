// Pure helpers shared by the interactive charts and the Dashboard.
export const MIN_RANGE_MS = 10_000;
export const MAX_RANGE_MS = 24 * 60 * 60_000;
export const MAX_LIVE_POINTS = 12000;

export function rangeFor(view, now = Date.now()) {
  return view.follow ? { start: now - view.duration, end: now } : { start: view.start, end: view.end };
}

export function limitRange(start, end) {
  const middle = (start + end) / 2;
  const span = Math.min(MAX_RANGE_MS, Math.max(MIN_RANGE_MS, end - start));
  return { start: Math.round(middle - span / 2), end: Math.round(middle + span / 2) };
}

export function zoomRange(range, factor, anchor = 0.5) {
  const span = Math.min(MAX_RANGE_MS, Math.max(MIN_RANGE_MS, (range.end - range.start) * factor));
  const center = range.start + (range.end - range.start) * anchor;
  return limitRange(center - span * anchor, center + span * (1 - anchor));
}

export function liveChartPoint(frame) {
  const timestamp = Date.parse(frame.received_at);
  if (!Number.isFinite(timestamp)) return null;
  const voltage = frame.panel_voltage_v, current = frame.panel_current_ma;
  return { at: new Date(timestamp).toISOString(), _live: true,
    power_w: Number.isFinite(voltage) && Number.isFinite(current) ? voltage * current / 1000 : null,
    temperature_c: Number.isFinite(frame.temperature_c) ? frame.temperature_c : null,
    humidity_pct: Number.isFinite(frame.humidity_pct) ? frame.humidity_pct : null,
    light_lux: Number.isFinite(frame.ambient_light_lux) ? frame.ambient_light_lux : null,
    wet: typeof frame.rain_detected === "boolean" ? frame.rain_detected : null };
}

export function mergeChartSamples(history, live) {
  const recent = live.filter(row => Number.isFinite(Date.parse(row.at)));
  if (!recent.length) return history;
  // Prefer live data where the live stream is continuous, while retaining saved
  // data before/after the buffer and through stream disconnections.
  let cursor = 0;
  const saved = history.filter(row => {
    const at = Date.parse(row.at);
    while (cursor + 1 < recent.length && Date.parse(recent[cursor + 1].at) <= at) cursor++;
    const before = recent[cursor], after = recent[cursor + 1];
    if (Math.abs(Date.parse(before.at) - at) < 500) return false;
    return !(after && Date.parse(before.at) <= at && Date.parse(after.at) >= at
      && Date.parse(after.at) - Date.parse(before.at) <= 2000);
  });
  return [...saved, ...recent].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function bangkokDay(now = Date.now()) {
  const shifted = new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
  const start = Date.parse(`${shifted}T00:00:00+07:00`);
  return { start, end: start + MAX_RANGE_MS };
}

export function localInput(timestamp) {
  return new Date(timestamp + 7 * 3600_000).toISOString().slice(0, 19);
}

export function parseLocalInput(value) {
  return Date.parse(`${value}+07:00`);
}
