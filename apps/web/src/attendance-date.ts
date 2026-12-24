const MALAWI_TIME_ZONE = "Africa/Blantyre";

function datePartsInMalawi(now: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MALAWI_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { year: values.year, month: values.month, day: values.day };
}

export function localDate(now = new Date()): string {
  const { year, month, day } = datePartsInMalawi(now);
  return `${year}-${month}-${day}`;
}

export function monthStart(now = new Date()): string {
  return `${localDate(now).slice(0, 7)}-01`;
}

export function displayDate(value: string): string {
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(value);
  if (!match) return value;
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12));
  return new Intl.DateTimeFormat("en-MW", {
    timeZone: MALAWI_TIME_ZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}
