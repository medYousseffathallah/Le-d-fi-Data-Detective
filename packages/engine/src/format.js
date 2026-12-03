/** Utilitaires numériques et de formatage déterministes (indépendants de l'ICU). */

/** Normalise -0 en 0. */
export function normalizeZero(value) {
  return Object.is(value, -0) ? 0 : value;
}

/** Arrondi déterministe à 2 décimales (`Math.round(v * 100) / 100`, -0 -> 0). */
export function round2(value) {
  return normalizeZero(Math.round(value * 100) / 100);
}

/** Supprime le bruit flottant d'une somme (ex. 0.1 + 0.2) sans arrondir les données réelles. */
export function cleanFloat(value) {
  return normalizeZero(Number(value.toPrecision(15)));
}

/** Somme déterministe (ordre d'entrée) nettoyée du bruit flottant. */
export function sum(values) {
  let total = 0;
  for (const v of values) total += v;
  return cleanFloat(total);
}

/** Formatage français : séparateur de milliers espace, virgule décimale, ≤ 2 décimales. */
export function formatNumber(value) {
  if (value === null || value === undefined) return "—";
  const rounded = round2(value);
  const negative = rounded < 0;
  const [intPart, decPart] = Math.abs(rounded).toFixed(2).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const decimals = decPart.replace(/0+$/, "");
  return `${negative ? "-" : ""}${grouped}${decimals ? `,${decimals}` : ""}`;
}

/** Valeur avec unité optionnelle (ex. « 3 400 M »). */
export function formatValue(value, unit) {
  const formatted = formatNumber(value);
  return unit ? `${formatted} ${unit}` : formatted;
}

/** Pourcentage signé (ex. « -25 % », « +33,33 % »). */
export function formatPercent(value) {
  if (value === null || value === undefined) return "non calculable (résultat initial nul)";
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNumber(value)} %`;
}

/** Accord simple singulier/pluriel. */
export function plural(count, singular, pluralForm) {
  return count > 1 ? pluralForm : singular;
}
