import { FilingStatus, FederalTaxMethod, RateAssumptions } from '../types';

export interface TaxBracketTier {
  /** Upper bound of taxable income in base-year (2025) dollars; Infinity for top tier */
  upTo: number;
  rate: number;
}

// 2025 IRS Revenue Procedure 2024-40 federal ordinary income tax brackets (indexed annually by CPI)
export const IRS_ORDINARY_BRACKETS_2025: Record<FilingStatus, TaxBracketTier[]> = {
  single: [
    { upTo: 11925, rate: 0.10 },
    { upTo: 48475, rate: 0.12 },
    { upTo: 103350, rate: 0.22 },
    { upTo: 197300, rate: 0.24 },
    { upTo: 250525, rate: 0.32 },
    { upTo: 626350, rate: 0.35 },
    { upTo: Infinity, rate: 0.37 },
  ],
  mfj: [
    { upTo: 23850, rate: 0.10 },
    { upTo: 96950, rate: 0.12 },
    { upTo: 206700, rate: 0.22 },
    { upTo: 394600, rate: 0.24 },
    { upTo: 501050, rate: 0.32 },
    { upTo: 751600, rate: 0.35 },
    { upTo: Infinity, rate: 0.37 },
  ],
};

// 2025 IRS standard deduction & age 65+ additional standard deduction (indexed annually by CPI)
export const IRS_STANDARD_DEDUCTION_2025: Record<
  FilingStatus,
  { base: number; age65AddonPerPerson: number }
> = {
  single: { base: 15000, age65AddonPerPerson: 2000 },
  mfj: { base: 30000, age65AddonPerPerson: 1600 },
};

// 2025 IRS Long-Term Capital Gains brackets (stacked on top of ordinary taxable income, indexed by CPI)
export const IRS_LTCG_BRACKETS_2025: Record<FilingStatus, TaxBracketTier[]> = {
  single: [
    { upTo: 48350, rate: 0.0 },
    { upTo: 533400, rate: 0.15 },
    { upTo: Infinity, rate: 0.20 },
  ],
  mfj: [
    { upTo: 96700, rate: 0.0 },
    { upTo: 600050, rate: 0.15 },
    { upTo: Infinity, rate: 0.20 },
  ],
};

// Statutory IRS Provisional Income thresholds for Social Security taxability (IRC §86 — NOT inflation indexed)
export const IRS_SS_THRESHOLDS: Record<FilingStatus, { base1: number; base2: number }> = {
  single: { base1: 25000, base2: 34000 },
  mfj: { base1: 32000, base2: 44000 },
};

export function resolveFilingStatus(
  rates: RateAssumptions,
  hasSpouse: boolean
): FilingStatus {
  if (rates.filingStatus === 'single' || rates.filingStatus === 'mfj') {
    return rates.filingStatus;
  }
  return hasSpouse ? 'mfj' : 'single';
}

export function resolveFederalTaxMethod(rates: RateAssumptions): FederalTaxMethod {
  return rates.federalTaxMethod === 'flat' ? 'flat' : 'progressive';
}

export function isSocialSecuritySource(s: {
  monthly: string;
  name: string;
  taxType?: string;
}): boolean {
  if (s.monthly !== 'Y') return false;
  const lower = (s.name || '').toLowerCase();
  return lower.includes('social security') || /\bss\b/.test(lower);
}

/**
 * Computes federally taxable Social Security benefits under IRC §86 (0% / up to 50% / up to 85%).
 */
export function calculateTaxableSocialSecurity(
  ssBenefits: number,
  otherAgi: number,
  filingStatus: FilingStatus
): number {
  if (ssBenefits <= 0) return 0;
  const { base1, base2 } = IRS_SS_THRESHOLDS[filingStatus];
  const provisionalIncome = Math.max(0, otherAgi) + 0.5 * ssBenefits;

  if (provisionalIncome <= base1) {
    return 0;
  }

  if (provisionalIncome <= base2) {
    return Math.min(0.5 * ssBenefits, 0.5 * (provisionalIncome - base1));
  }

  const tier1Max = Math.min(0.5 * ssBenefits, 0.5 * (base2 - base1));
  const tier2Add = 0.85 * (provisionalIncome - base2);
  return Math.min(0.85 * ssBenefits, tier1Max + tier2Add);
}

export function getStandardDeduction({
  filingStatus,
  primaryAge,
  spouseAge,
  hasSpouse,
  cumInflation = 1,
}: {
  filingStatus: FilingStatus;
  primaryAge: number;
  spouseAge?: number;
  hasSpouse: boolean;
  cumInflation?: number;
}): number {
  const infl = cumInflation > 0 ? cumInflation : 1;
  const cfg = IRS_STANDARD_DEDUCTION_2025[filingStatus];
  let seniors = primaryAge >= 65 ? 1 : 0;
  if (filingStatus === 'mfj' && hasSpouse && spouseAge !== undefined && spouseAge >= 65) {
    seniors += 1;
  }
  return (cfg.base + seniors * cfg.age65AddonPerPerson) * infl;
}

export function computeProgressiveOrdinaryFederalTax(
  taxableOrdinaryIncome: number,
  filingStatus: FilingStatus,
  cumInflation = 1
): { tax: number; marginalRate: number } {
  const income = Math.max(0, taxableOrdinaryIncome);
  if (income <= 0) {
    return { tax: 0, marginalRate: 0 };
  }

  const infl = cumInflation > 0 ? cumInflation : 1;
  const tiers = IRS_ORDINARY_BRACKETS_2025[filingStatus];
  let tax = 0;
  let prevCap = 0;
  let marginalRate = tiers[0].rate;

  for (const tier of tiers) {
    const cap = Number.isFinite(tier.upTo) ? tier.upTo * infl : Infinity;
    if (income > prevCap) {
      const slice = Math.min(income, cap) - prevCap;
      tax += slice * tier.rate;
      marginalRate = tier.rate;
    }
    if (income <= cap) break;
    prevCap = cap;
  }

  return { tax, marginalRate };
}

/**
 * Computes progressive federal long-term capital gains tax by stacking taxable LTCG
 * on top of ordinary taxable income across IRS 0% / 15% / 20% tiers.
 */
export function computeProgressiveLtcgTax(
  ordinaryTaxableIncome: number,
  taxableCapitalGains: number,
  filingStatus: FilingStatus,
  cumInflation = 1
): { tax: number; marginalLtcgRate: number } {
  const gains = Math.max(0, taxableCapitalGains);
  if (gains <= 0) {
    return { tax: 0, marginalLtcgRate: 0 };
  }

  const infl = cumInflation > 0 ? cumInflation : 1;
  const tiers = IRS_LTCG_BRACKETS_2025[filingStatus];
  const stackStart = Math.max(0, ordinaryTaxableIncome);
  const stackEnd = stackStart + gains;

  let tax = 0;
  let prevCap = 0;
  let marginalLtcgRate = tiers[0].rate;

  for (const tier of tiers) {
    const cap = Number.isFinite(tier.upTo) ? tier.upTo * infl : Infinity;
    const overlapStart = Math.max(stackStart, prevCap);
    const overlapEnd = Math.min(stackEnd, cap);
    if (overlapEnd > overlapStart) {
      tax += (overlapEnd - overlapStart) * tier.rate;
      marginalLtcgRate = tier.rate;
    }
    if (stackEnd <= cap) break;
    prevCap = cap;
  }

  return { tax, marginalLtcgRate };
}

export interface ProgressiveTaxBreakdown {
  standardDeduction: number;
  taxableSS: number;
  ordinaryTaxableIncome: number;
  taxableCapitalGainsAfterDeduction: number;
  fedOrdinaryTax: number;
  fedCapGainTax: number;
  stateTax: number;
  totalTax: number;
  marginalFedRate: number;
  marginalLtcgRate: number;
  effectiveTaxRate: number;
}

/**
 * Full IRS progressive federal + state tax breakdown for a single simulation year.
 */
export function calculateProgressiveAnnualTaxes({
  ordinaryExclSS,
  ssBenefits,
  capitalGains,
  filingStatus,
  primaryAge,
  spouseAge,
  hasSpouse,
  cumInflation = 1,
  stateRate,
}: {
  ordinaryExclSS: number;
  ssBenefits: number;
  capitalGains: number;
  filingStatus: FilingStatus;
  primaryAge: number;
  spouseAge?: number;
  hasSpouse: boolean;
  cumInflation?: number;
  stateRate: number;
}): ProgressiveTaxBreakdown {
  const otherAgi = Math.max(0, ordinaryExclSS) + Math.max(0, capitalGains);
  const taxableSS = calculateTaxableSocialSecurity(ssBenefits, otherAgi, filingStatus);
  const grossOrdinary = Math.max(0, ordinaryExclSS) + taxableSS;

  const standardDeduction = getStandardDeduction({
    filingStatus,
    primaryAge,
    spouseAge,
    hasSpouse,
    cumInflation,
  });

  const ordinaryTaxableIncome = Math.max(0, grossOrdinary - standardDeduction);
  const unusedDeduction = Math.max(0, standardDeduction - grossOrdinary);
  const taxableCapitalGainsAfterDeduction = Math.max(0, Math.max(0, capitalGains) - unusedDeduction);

  const ordRes = computeProgressiveOrdinaryFederalTax(
    ordinaryTaxableIncome,
    filingStatus,
    cumInflation
  );
  const cgRes = computeProgressiveLtcgTax(
    ordinaryTaxableIncome,
    taxableCapitalGainsAfterDeduction,
    filingStatus,
    cumInflation
  );

  // State tax applies to ordinary taxable income (excluding SS in most states, or taxable ordinary) + capital gains
  // Using gross ordinary excluding SS (most states exempt Social Security) + realized gains after basic deduction
  const safeStateRate = Math.min(0.30, Math.max(0, stateRate));
  const stateTaxableIncome = Math.max(0, ordinaryExclSS) + Math.max(0, capitalGains);
  const stateTax = stateTaxableIncome * safeStateRate;

  const totalTax = ordRes.tax + cgRes.tax + stateTax;
  const totalGrossInflow = Math.max(0, ordinaryExclSS) + Math.max(0, ssBenefits) + Math.max(0, capitalGains);
  const effectiveTaxRate = totalGrossInflow > 0 ? totalTax / totalGrossInflow : 0;

  return {
    standardDeduction,
    taxableSS,
    ordinaryTaxableIncome,
    taxableCapitalGainsAfterDeduction,
    fedOrdinaryTax: ordRes.tax,
    fedCapGainTax: cgRes.tax,
    stateTax,
    totalTax,
    marginalFedRate: ordRes.marginalRate,
    marginalLtcgRate: cgRes.marginalLtcgRate,
    effectiveTaxRate,
  };
}
