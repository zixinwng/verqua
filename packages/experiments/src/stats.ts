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

export const Z_95_TWO_SIDED = 1.959963984540054;

/** Inverse standard normal CDF (Acklam rational approximation). */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) {
    if (p <= 0) return Number.NEGATIVE_INFINITY;
    if (p >= 1) return Number.POSITIVE_INFINITY;
    return Number.NaN;
  }
  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416,
  ];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let q: number;
  let r: number;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
    );
  }
  if (p > pHigh) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(
      (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
    );
  }
  q = p - 0.5;
  r = q * q;
  return (
    (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) *
      q /
    (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  );
}

/** Unpooled Wald 95% confidence interval for p2 - p1. */
export function proportionsDiffCi(
  p1: number,
  n1: number,
  p2: number,
  n2: number,
  z: number = Z_95_TWO_SIDED,
): { low: number; high: number } | null {
  if (!(n1 > 0) || !(n2 > 0)) return null;
  if (![p1, p2].every((value) => Number.isFinite(value))) return null;
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  if (!Number.isFinite(se)) return null;
  const diff = p2 - p1;
  return { low: diff - z * se, high: diff + z * se };
}

/** Required sample size per arm for a two-proportion test at relative MDE. */
export function requiredSamplePerArm(
  baselineRate: number,
  mdeRel: number,
  alpha: number,
  power: number,
): number | null {
  if (
    !(baselineRate > 0 && baselineRate < 1) ||
    !(mdeRel > 0 && mdeRel < 1) ||
    !(alpha > 0 && alpha < 1) ||
    !(power > 0 && power < 1)
  ) {
    return null;
  }
  const p1 = baselineRate;
  const p2 = p1 * (1 + mdeRel);
  if (!(p2 > 0 && p2 < 1) || p2 === p1) return null;
  const zAlpha = normalQuantile(1 - alpha / 2);
  const zBeta = normalQuantile(power);
  const numerator = Math.pow(zAlpha + zBeta, 2) * (p1 * (1 - p1) + p2 * (1 - p2));
  const denominator = Math.pow(p2 - p1, 2);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return Math.ceil(numerator / denominator);
}
