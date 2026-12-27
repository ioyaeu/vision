// Formatage par Intl : durées, dates, tailles, nombres.

const unit = (locale, name, digits = 0) =>
  new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short", maximumFractionDigits: digits });

export function formatDuration(ms, locale) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const seconds = ms / 1000;
  if (seconds < 10 && seconds > 0) return unit(locale, "second", 1).format(seconds);
  const whole = Math.round(seconds);
  if (whole < 60) return unit(locale, "second").format(whole);
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${unit(locale, "minute").format(minutes)} ${unit(locale, "second").format(whole % 60)}`;
  return `${unit(locale, "hour").format(Math.floor(minutes / 60))} ${unit(locale, "minute").format(minutes % 60)}`;
}

export function formatDateTime(iso, locale) {
  const date = new Date(iso);
  if (typeof iso !== "string" || Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/** Jour « AAAA-MM-JJ » (ce qui suit est ignoré), écrit selon la langue ; en temps universel, pour ne pas glisser d'un jour. */
export function formatDay(value, locale) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return "";
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

export function formatBytes(bytes, locale) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) return "";
  if (bytes < 1000) return new Intl.NumberFormat(locale, { style: "unit", unit: "byte", unitDisplay: "long" }).format(bytes);
  if (bytes < 1e6) return unit(locale, "kilobyte").format(bytes / 1e3);
  if (bytes < 1e9) return unit(locale, "megabyte", 1).format(bytes / 1e6);
  return unit(locale, "gigabyte", 1).format(bytes / 1e9);
}

export function formatNumber(value, locale) {
  return new Intl.NumberFormat(locale).format(value);
}

/** Part entre 0 et 1, en pour cent entiers ; une part ni nulle ni entière ne s'affiche jamais 0 % ou 100 %. */
export function formatPercent(share, locale) {
  if (typeof share !== "number" || !Number.isFinite(share)) return "";
  let percent = Math.round(share * 100);
  if (percent === 0 && share > 0) percent = 1;
  if (percent === 100 && share < 1) percent = 99;
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(percent / 100);
}
