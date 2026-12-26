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

/**
 * Clamp upper-tail outliers (Winsorization) at the given percentile.
 * `percentile` is in (0, 1), e.g. 0.99 caps the top 1% long-tail values.
 */
export function winsorizeValues(values: number[], percentile = 0.99): number[] {
  if (values.length === 0 || !(percentile > 0 && percentile < 1)) {
    return [...values];
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * percentile) - 1),
  );
  const cap = sorted[index]!;
  return values.map((value) => (value > cap ? cap : value));
}

/** Sorted percentile helper (nearest-rank, p in (0, 100]). */
export function percentileValue(values: number[], percentile: number): number | null {
  if (values.length === 0 || !Number.isFinite(percentile)) return null;
  const clamped = Math.min(100, Math.max(0.01, percentile));
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((clamped / 100) * sorted.length) - 1),
  );
  return sorted[index]!;
}

const LANCZOS_COEFFICIENTS = [
  76.18009172947146,
  -86.50532032941677,
  24.01409824083091,
  -1.231739572450155,
  0.1208650973866179e-2,
  -0.5395239384953e-5,
];

function gammaLog(x: number): number {
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const coefficient of LANCZOS_COEFFICIENTS) {
    y += 1;
    ser += coefficient / y;
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-300;
  let qab = a + b;
  let qap = a + 1;
  let qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 200; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return h;
}

/** Regularized incomplete beta function I_x(a, b). */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (!(a > 0) || !(b > 0) || !Number.isFinite(x)) return Number.NaN;
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const logBeta =
    gammaLog(a + b) - gammaLog(a) - gammaLog(b) + a * Math.log(x) + b * Math.log(1 - x);
  const bt = Math.exp(logBeta);
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(a, b, x)) / a;
  }
  return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

/** Two-sided p-value for a Student's t statistic with `df` degrees of freedom. */
export function studentTPValue(t: number, df: number): number {
  if (!Number.isFinite(t)) return t === 0 ? 1 : 0;
  if (!(df > 0) || !Number.isFinite(df)) return 2 * normalCdf(-Math.abs(t));
  const x = df / (df + t * t);
  const p = regularizedIncompleteBeta(x, df / 2, 0.5);
  return Math.max(0, Math.min(1, Number.isFinite(p) ? p : 2 * normalCdf(-Math.abs(t))));
}

/** Critical value t such that two-sided P(|T| > t) = alpha. */
export function studentTCritical(df: number, alpha = 0.05): number {
  if (!(df > 0) || !(alpha > 0 && alpha < 1)) return Z_95_TWO_SIDED;
  if (df > 200_000) return normalQuantile(1 - alpha / 2);
  let low = 0;
  let high = 1;
  while (studentTPValue(high, df) > alpha && high < 1e6) high *= 2;
  for (let i = 0; i < 80; i += 1) {
    const mid = (low + high) / 2;
    if (studentTPValue(mid, df) > alpha) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

export interface WelchTTestResult {
  t: number;
  df: number;
  p: number;
  diff: number;
  ci_low: number | null;
  ci_high: number | null;
  relative_lift: number | null;
  relative_lift_ci_low: number | null;
  relative_lift_ci_high: number | null;
}

/**
 * Welch's unequal-variance t-test for continuous means.
 * Follows zTestTwoProps ordering: mean1/var1/n1 is the control baseline and
 * mean2/var2/n2 is the treatment arm, so diff = mean2 - mean1.
 */
export function welchTTest(
  mean1: number,
  var1: number,
  n1: number,
  mean2: number,
  var2: number,
  n2: number,
  alpha = 0.05,
): WelchTTestResult {
  const diff = Number.isFinite(mean2 - mean1) ? mean2 - mean1 : 0;
  const relativeLift =
    Number.isFinite(mean1) && mean1 !== 0 && Number.isFinite(diff)
      ? diff / Math.abs(mean1)
      : null;
  if (
    !(n1 > 1) ||
    !(n2 > 1) ||
    !Number.isFinite(mean1) ||
    !Number.isFinite(mean2) ||
    !Number.isFinite(var1) ||
    !Number.isFinite(var2) ||
    var1 < 0 ||
    var2 < 0
  ) {
    return {
      t: 0,
      df: 0,
      p: 1,
      diff: Number.isFinite(diff) ? diff : 0,
      ci_low: null,
      ci_high: null,
      relative_lift: relativeLift,
      relative_lift_ci_low: null,
      relative_lift_ci_high: null,
    };
  }
  const v1n = var1 / n1;
  const v2n = var2 / n2;
  const se = Math.sqrt(v1n + v2n);
  if (!(se > 0)) {
    const p = diff === 0 ? 1 : 0;
    return {
      t: diff === 0 ? 0 : diff > 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY,
      df: n1 + n2 - 2,
      p,
      diff,
      ci_low: diff,
      ci_high: diff,
      relative_lift: relativeLift,
      relative_lift_ci_low: relativeLift,
      relative_lift_ci_high: relativeLift,
    };
  }
  const denominator = Math.pow(v1n, 2) / (n1 - 1) + Math.pow(v2n, 2) / (n2 - 1);
  const df =
    denominator > 0 ? Math.pow(v1n + v2n, 2) / denominator : n1 + n2 - 2;
  const t = diff / se;
  const p = studentTPValue(t, df);
  const critical = studentTCritical(df, alpha);
  const ciLow = diff - critical * se;
  const ciHigh = diff + critical * se;
  const baselineAbs = Math.abs(mean1);
  return {
    t,
    df,
    p,
    diff,
    ci_low: ciLow,
    ci_high: ciHigh,
    relative_lift: relativeLift,
    relative_lift_ci_low: mean1 !== 0 && Number.isFinite(baselineAbs) ? ciLow / baselineAbs : null,
    relative_lift_ci_high: mean1 !== 0 && Number.isFinite(baselineAbs) ? ciHigh / baselineAbs : null,
  };
}

/** Required sample size per arm for a continuous mean metric at relative MDE. */
export function requiredSamplePerArmMean(
  baselineMean: number,
  baselineStd: number,
  mdeRel: number,
  alpha: number,
  power: number,
): number | null {
  if (
    !Number.isFinite(baselineMean) ||
    baselineMean === 0 ||
    !(baselineStd > 0) ||
    !Number.isFinite(baselineStd) ||
    !(mdeRel > 0 && mdeRel < 1) ||
    !(alpha > 0 && alpha < 1) ||
    !(power > 0 && power < 1)
  ) {
    return null;
  }
  const effect = Math.abs(baselineMean) * mdeRel;
  if (!(effect > 0)) return null;
  const zAlpha = normalQuantile(1 - alpha / 2);
  const zBeta = normalQuantile(power);
  const numerator = 2 * Math.pow(zAlpha + zBeta, 2) * baselineStd * baselineStd;
  const denominator = effect * effect;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return Math.ceil(numerator / denominator);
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
