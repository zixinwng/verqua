/** Dependency-free statistics helpers (two-proportion z test). */

const A1 = 0.254829592;
const A2 = -0.284496736;
const A3 = 1.421413741;
const A4 = -1.453152027;
const A5 = 1.061405429;
const P = 0.3275911;

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const abs = Math.abs(x);
  const t = 1 / (1 + P * abs);
  const y =
    1 -
    (((((A5 * t + A4) * t + A3) * t + A2) * t + A1) * t) * Math.exp(-abs * abs);
  return sign * y;
}

/** Standard normal CDF Phi(z). */
export function normalCdf(z: number): number {
  if (z === 0) return 0.5;
  if (z === Number.POSITIVE_INFINITY) return 1;
  if (z === Number.NEGATIVE_INFINITY) return 0;
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/**
 * Two-proportion z test (pooled standard error, two-sided p-value).
 * Inputs are proportions in [0, 1] with per-arm sample sizes.
 */
export function zTestTwoProps(
  p1: number,
  n1: number,
  p2: number,
  n2: number,
): { z: number; p: number } {
  if (!(n1 > 0) || !(n2 > 0)) return { z: 0, p: 1 };
  const pooled = (p1 * n1 + p2 * n2) / (n1 + n2);
  const standardError = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (!(standardError > 0)) return { z: 0, p: 1 };
  const z = (p2 - p1) / standardError;
  const p = 2 * normalCdf(-Math.abs(z));
  return { z, p };
}
