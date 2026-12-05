/** Money is integer paise. Tax rounding: half-up to the nearest paisa on the final line amount. */
export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}
export function formatInr(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
}
/** rateBp = basis points (18% = 1800). Half-up rounding, integer math only. */
export function taxPaise(basePaise: number, rateBp: number): number {
  return Math.floor((basePaise * rateBp + 5000) / 10000);
}
