const aliases = {
  hour: ["hourly"],
  week: ["weekly"],
  month: ["monthly"],
  year: ["annual", "yearly"],
};

export type PayPeriod = keyof typeof aliases;
const periods = Object.keys(aliases) as PayPeriod[];
export const PAY_PERIOD_USAGE = periods.join("|");

export function normalizePayPeriod(value: unknown): PayPeriod | undefined {
  if (typeof value !== "string") return undefined;
  const unit = value.trim().toLowerCase();
  return periods.find((period) => unit === period || aliases[period].includes(unit));
}
