// Desk model: a plain textbook estimate of the chance that "Up" wins – spot vs the price to beat under a
// normal random walk with the recent volatility: P(Up) = Φ( ln(spot / price to beat) / (σ · √seconds left) ).

export function phi(x) {
  // Standard normal CDF (Abramowitz-Stegun 7.1.26 via erf), |error| < 1.5e-7.
  const s = x < 0 ? -1 : 1, z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + s * y);
}

export function upProb({ K, S, t, sigma }) {
  if (!(K > 0 && S > 0)) return null;
  if (!(sigma > 0) || !(t > 0)) return S > K ? 1 : S < K ? 0 : 0.5;
  return phi(Math.log(S / K) / (sigma * Math.sqrt(t)));
}
