export type TaxType = 'Income' | 'Capital Gain' | 'N/a';
export type MonthlyIndicator = 'Y' | 'N';
export type SourceOwner = 'primary' | 'spouse' | 'joint';
export type DollarDisplayMode = 'nominal' | 'real';
export type StressPreset = 'baseline' | 'crash2008' | 'stagflation' | 'earlyBear' | 'bull';

export interface StressPresetConfig {
  id: StressPreset;
  name: string;
  description: string;
  tag: string;
}

export type AccountType = '401k' | 'ira' | 'roth' | 'brokerage' | 'cash' | 'annuity' | 'other';
export type AccountTypeReturnMap = Record<AccountType, number>;

export interface IncomeSource {
  id: string;
  name: string;
  balance: number;
  priority: number;
  monthly: MonthlyIndicator;
  taxType: TaxType;
  annualPayment: number;
  startAge: number;
  notes: string;
  owner?: SourceOwner;
  accountType?: AccountType;
}

export interface ScenarioParams {
  userName: string;
  birthDate: string;
  retSalary: number;
  retDate: string;
  ssStartDate: string;
  pensionStartDate: string;
  taxablePct: number;
  lifeExpAge: number;
  // 2-person household fields
  hasSpouse?: boolean;
  spouseName?: string;
  spouseBirthDate?: string;
  spouseRetSalary?: number;
  spouseRetDate?: string;
  spouseLifeExpAge?: number;
  spouseSsStartDate?: string;
}

export interface MilestoneAges {
  rmdAge: number;
  medicareAge: number;
  ssMinAge: number;
  four01kAge: number;
  iraAge: number;
  spouseFour01kAge?: number;
  spouseIraAge?: number;
  spouseSsMinAge?: number;
  retireAcctAge?: number; // legacy fallback
}

export type FederalTaxMethod = 'progressive' | 'flat';
export type FilingStatus = 'single' | 'mfj';

export interface RateAssumptions {
  investRate: number;
  useAccountTypeReturns?: boolean;
  accountTypeReturnRates?: AccountTypeReturnMap;
  inflationRate: number;
  medicalInflationRate?: number;
  federalTaxMethod?: FederalTaxMethod;
  filingStatus?: FilingStatus;
  fedBracket: number;
  stateRate: number;
  capgainRate: number;
  capgainPct: number;
}

export type PhaseKey =
  | 'retirement'
  | 'earlyRetirement'
  | 'four01k'
  | 'ira'
  | 'socialSecurity'
  | 'medicare'
  | 'rmd';

export type PhaseExpenseMap = Record<PhaseKey, number>;

export interface MonthlyExpenses {
  expDaily: number;
  usePhaseExpenses?: boolean;
  phaseExpDaily?: PhaseExpenseMap;
  expMedPremium: number;
  expMedOop: number;
  hasMedicarePostExp?: boolean;
  expMedPremiumPost?: number;
  expMedOopPost?: number;
}

export interface MajorExpenseFundingAllocation {
  sourceId: string;
  percentage: number; // 0 to 100
}

export interface MajorExpense {
  id: string;
  name: string;
  age: number;
  amount: number;
  inflationAdjusted?: boolean;
  notes?: string;
  fundingSources?: MajorExpenseFundingAllocation[];
}

export interface RothConversionConfig {
  enabled: boolean;
  startAge: number;
  endAge: number;
  targetBracketRate: number;
  bracketRoomMaxIncome: number;
  annualCap: number;
  taxPaymentMethod: 'outsideBrokerage' | 'withhold';
  sourceAccountId?: string;
  targetRothAccountId?: string;
}

export interface TaxDeferredWithdrawalStrategy {
  enabled: boolean;
  method: 'proportional' | 'equal';
}

export type AcaFplPreset = 'fpl200' | 'fpl250' | 'fpl300' | 'fpl400' | 'custom';

export interface AcaOptimizationConfig {
  enabled: boolean;
  preset: AcaFplPreset;
  householdSize: 1 | 2;
  customMagilimit?: number;
  targetMagilimit: number;
  unsubsidizedAnnualPremium: number;
  endAge: number;
  prioritizeCashBeforeRoth?: boolean;
  adjustMedicalExpensesWithSubsidy?: boolean;
  creditAccountId?: string;
}

export interface PlannerConfig {
  scenario: ScenarioParams;
  milestones: MilestoneAges;
  rates: RateAssumptions;
  expenses: MonthlyExpenses;
  majorExpenses?: MajorExpense[];
  sources: IncomeSource[];
  projectionYears: number;
  rothConversion?: RothConversionConfig;
  taxDeferredStrategy?: TaxDeferredWithdrawalStrategy;
  acaOptimization?: AcaOptimizationConfig;
}

export interface SavedScenario {
  id: string;
  name: string;
  savedAt: string;
  config: PlannerConfig;
}

export interface YearSimulationResult {
  yr: number;
  calYear: number;
  age: number;
  spouseAge?: number;
  phase: number;
  workFrac: number;
  remFrac: number;
  salary: number;
  primarySalary?: number;
  spouseSalary?: number;
  expenses: number;
  generalExpenses?: number;
  baseMonthlyLivingExpense?: number;
  medicalExpenses?: number;
  majorExpenses?: number;
  majorExpensesList?: {
    name: string;
    amount: number;
    fundingBreakdown?: {
      sourceId: string;
      sourceName: string;
      amount: number;
      pct: number;
      isTaxFreeFallback?: boolean;
    }[];
  }[];
  majorExpenseWithdrawalsBySource?: Record<string, number>;
  isMedicareActive?: boolean;
  guarTotal: number;
  guarTaxable: number;
  taxOther: number;
  wdTotal: number;
  taxTarget: number;
  nonTaxTarget: number;
  fedTax: number;
  stateTax: number;
  capGainTax: number;
  totalTax: number;
  federalMarginalRate?: number;
  effectiveTaxRate?: number;
  standardDeductionUsed?: number;
  taxableSocialSecurity?: number;
  combEndBal: number;
  depleted: boolean;
  effectiveReturnRate?: number;
  effectiveInflationRate?: number;
  effectiveMedicalInflationRate?: number;
  cumGeneralInflation?: number;
  // RMD calculations & surplus redirection
  rmdTotal?: number;
  rmdDivisor?: number;
  rmdSurplusGross?: number;
  rmdSurplusReinvested?: number;
  rmdBySource?: Record<string, number>;
  // Roth conversion tracking
  preTaxBalanceBeforeConv?: number;
  rothConvertedAmount?: number;
  rothConversionTax?: number;
  rothConversionByOwner?: { primary: number; spouse: number };
  rothConvertedBySource?: Record<string, number>;
  rothDepositBySource?: Record<string, number>;
  primaryRothAccountName?: string;
  spouseRothAccountName?: string;
  // ACA Healthcare Subsidy Optimization tracking
  acaMagi?: number;
  acaTargetLimit?: number;
  acaBaseTargetLimit?: number;
  isAcaApplicable?: boolean;
  acaQualified?: boolean;
  acaSubsidySavings?: number;
  acaAgiConstrainedWd?: number;
  acaNonAgiWdUsed?: number;
  isPhase0AcaIncomeOverride?: boolean;
  acaCreditAccountId?: string;
  acaCreditAccountName?: string;
  acaCreditedAmount?: number;
  // Synchronized household pre-tax drawdown tracking
  isSynchronizedTdActive?: boolean;
  tdWithdrawalByOwner?: { primary: number; spouse: number };
  withdrawalsBySource: Record<string, number>;
  guaranteedBySource: Record<string, number>;
  incomeBySource: Record<string, number>;
  endBalanceBySource: Record<string, number>;
  beginBalanceBySource: Record<string, number>;
}

export interface AcaComparisonResult {
  baselineSummary: PlanSummary;
  acaSummary: PlanSummary;
  baselineYears?: YearSimulationResult[];
  acaYears?: YearSimulationResult[];
  totalSubsidiesSaved: number;
  preMedicareYearsSubsidized: number;
  totalPreMedicareYears: number;
  preTaxDrawsDeferredToNonAgi: number;
  finalBalanceDifference: number;
  schedule: {
    year: number;
    age: number;
    spouseAge?: number;
    cumGeneralInflation?: number;
    salaryAndGuaranteed: number;
    baselineMagi: number;
    acaMagi: number;
    targetLimit: number;
    baseTargetLimit?: number;
    qualified: boolean;
    subsidySavings: number;
    preTaxWd: number;
    nonAgiWd: number;
    phase0IncomeOverride?: boolean;
    creditedToAccountName?: string;
  }[];
}

export interface RothComparisonResult {
  baselineSummary: PlanSummary;
  rothSummary: PlanSummary;
  baselineYears?: YearSimulationResult[];
  rothYears?: YearSimulationResult[];
  lifetimeTaxSavings: number;
  finalBalanceDifference: number;
  totalConverted: number;
  totalConversionTaxesPaid: number;
  rmdLifetimeSavings: number;
  peakRmdReduction: number;
  conversionSchedule: {
    year: number;
    age: number;
    spouseAge?: number;
    cumGeneralInflation?: number;
    bracketRoom: number;
    convertedAmount: number;
    primaryConverted?: number;
    spouseConverted?: number;
    primaryRothName?: string;
    spouseRothName?: string;
    conversionTax: number;
    preTaxBalanceBefore: number;
    preTaxBalanceAfter: number;
    rothBalanceAfter: number;
  }[];
}

export interface PlanSummary {
  fundsRunOutYear: number | null;
  yearsFundingLasts: number;
  startingCombinedBalance: number;
  totalTaxesPaid: number;
  totalWithdrawals: number;
  finalBalance: number;
  totalAcaSubsidiesSaved?: number;
  acaYearsQualified?: number;
}

export interface MonteCarloPercentileResult {
  years: number[];
  calYears: number[];
  p10: number[];
  p25: number[];
  p50: number[];
  p75: number[];
  p90: number[];
  successProbability: number;
  runsCount: number;
  volatility: number;
}

