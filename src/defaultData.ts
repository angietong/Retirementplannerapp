import {
  PlannerConfig,
  StressPresetConfig,
  RothConversionConfig,
  TaxDeferredWithdrawalStrategy,
  MajorExpense,
  AcaOptimizationConfig,
  AcaFplPreset,
} from './types';

export const DEFAULT_TAX_DEFERRED_STRATEGY: TaxDeferredWithdrawalStrategy = {
  enabled: true,
  method: 'proportional',
};

// 2025/2026 Federal Poverty Level (contiguous 48 states)
export const ACA_FPL_BASE: Record<1 | 2, number> = {
  1: 15650, // Single individual
  2: 21150, // Couple / 2-person household
};

export function getAcaFplLimit(householdSize: 1 | 2, preset: AcaFplPreset, customAmount?: number): number {
  const base = ACA_FPL_BASE[householdSize] || 21150;
  switch (preset) {
    case 'fpl200': return Math.round(base * 2.0);
    case 'fpl250': return Math.round(base * 2.5);
    case 'fpl300': return Math.round(base * 3.0);
    case 'fpl400': return Math.round(base * 4.0);
    case 'custom': return customAmount && customAmount > 0 ? customAmount : Math.round(base * 4.0);
    default: return Math.round(base * 4.0);
  }
}

export const DEFAULT_ACA_CONFIG: AcaOptimizationConfig = {
  enabled: false,
  preset: 'fpl400',
  householdSize: 2,
  customMagilimit: 84600,
  targetMagilimit: 84600, // 400% FPL for couple ($84,600)
  unsubsidizedAnnualPremium: 21600, // ~$1,800/mo unsubsidized private Silver policy for couple pre-65
  endAge: 65, // Medicare eligibility milestone
  prioritizeCashBeforeRoth: true,
  adjustMedicalExpensesWithSubsidy: true,
  creditAccountId: 'src-5',
};

export const DEFAULT_MAJOR_EXPENSES: MajorExpense[] = [
  {
    id: 'exp-1',
    name: 'Home Renovation / Roof Replacement',
    age: 65,
    amount: 35000,
    inflationAdjusted: true,
    notes: 'Major home remodel & new energy-efficient roof',
  },
  {
    id: 'exp-2',
    name: 'New Vehicle Replacement',
    age: 70,
    amount: 40000,
    inflationAdjusted: true,
    notes: 'New hybrid vehicle purchase in cash',
  },
];

export const DEFAULT_ROTH_CONFIG: RothConversionConfig = {
  enabled: false,
  startAge: 60,
  endAge: 72,
  targetBracketRate: 0.22,
  bracketRoomMaxIncome: 201050, // 22% bracket upper threshold for MFJ ($100,525 for Single)
  annualCap: 50000,
  taxPaymentMethod: 'outsideBrokerage',
};

export const STRESS_PRESETS: StressPresetConfig[] = [
  {
    id: 'baseline',
    name: 'Baseline Plan',
    description: 'Your user-configured expected market return & inflation rates.',
    tag: 'Standard Plan',
  },
  {
    id: 'crash2008',
    name: '2008 Financial Crisis',
    description: 'Severe early shock: -37% Year 1, -10% Year 2, then rebound (+26%, +15%, +12%).',
    tag: 'Market Crash',
  },
  {
    id: 'stagflation',
    name: '1970s Stagflation',
    description: 'High inflation (7.5% first 5 yrs, then 4%) with stagnant 2.0% market returns.',
    tag: 'High Inflation Shock',
  },
  {
    id: 'earlyBear',
    name: 'Early Bear Sequence',
    description: 'Sequence-of-returns risk: 3 consecutive down years (-12%, -15%, -8%) at retirement.',
    tag: 'Sequence Risk',
  },
  {
    id: 'bull',
    name: 'Optimistic Bull',
    description: 'Strong economic expansion: 8.5% annual return with low 2.0% inflation.',
    tag: 'Growth Scenario',
  },
];

export const DEFAULT_CONFIG: PlannerConfig = {
  scenario: {
    userName: 'John Doe',
    birthDate: '1970-06-15',
    retSalary: 150000,
    retDate: '2030-07-01',
    ssStartDate: '2037-06-15',
    pensionStartDate: '2032-06-15',
    taxablePct: 0.70,
    lifeExpAge: 90,
    // 2-person household default
    hasSpouse: true,
    spouseName: 'Jane Doe',
    spouseBirthDate: '1972-04-20',
    spouseRetSalary: 95000,
    spouseRetDate: '2032-07-01',
    spouseLifeExpAge: 92,
    spouseSsStartDate: '2039-04-20',
  },
  milestones: {
    rmdAge: 73,
    medicareAge: 65,
    ssMinAge: 62,
    four01kAge: 55, // Rule of 55 for employer plans
    iraAge: 60,     // Traditional / Roth IRA standard access age
    spouseFour01kAge: 55,
    spouseIraAge: 60,
    spouseSsMinAge: 62,
  },
  rates: {
    investRate: 0.06,
    inflationRate: 0.025,
    medicalInflationRate: 0.045, // 4.5% decoupled healthcare escalation
    federalTaxMethod: 'progressive',
    filingStatus: 'mfj',
    fedBracket: 0.22,
    stateRate: 0.05,
    capgainRate: 0.15,
    capgainPct: 0.0,
  },
  expenses: {
    expDaily: 5500,
    expMedPremium: 750,
    expMedOop: 350,
    hasMedicarePostExp: true,
    expMedPremiumPost: 320, // Medicare Part B/D + supplement
    expMedOopPost: 180,
  },
  majorExpenses: DEFAULT_MAJOR_EXPENSES,
  rothConversion: DEFAULT_ROTH_CONFIG,
  taxDeferredStrategy: DEFAULT_TAX_DEFERRED_STRATEGY,
  acaOptimization: DEFAULT_ACA_CONFIG,
  sources: [
    {
      id: 'src-1',
      name: "John's 401k Tax deferred",
      balance: 700000,
      priority: 1,
      monthly: 'N',
      taxType: 'Income',
      annualPayment: 0,
      startAge: 55,
      notes: 'taxed as income on withdrawal (Rule of 55 eligible)',
      owner: 'primary',
      accountType: '401k',
    },
    {
      id: 'src-2',
      name: "Jane's 401k Tax deferred",
      balance: 450000,
      priority: 2,
      monthly: 'N',
      taxType: 'Income',
      annualPayment: 0,
      startAge: 55,
      notes: "tapped once Jane reaches 55 (Rule of 55)",
      owner: 'spouse',
      accountType: '401k',
    },
    {
      id: 'src-3',
      name: "John's IRA Tax deferred",
      balance: 250000,
      priority: 3,
      monthly: 'N',
      taxType: 'Income',
      annualPayment: 0,
      startAge: 60,
      notes: 'penalties apply before age 59½',
      owner: 'primary',
      accountType: 'ira',
    },
    {
      id: 'src-4',
      name: 'Joint Investment Brokerage',
      balance: 300000,
      priority: 4,
      monthly: 'N',
      taxType: 'Capital Gain',
      annualPayment: 0,
      startAge: 55,
      notes: 'gains taxed at capital-gain rate',
      owner: 'joint',
      accountType: 'brokerage',
    },
    {
      id: 'src-5',
      name: 'Joint High-Yield Savings',
      balance: 150000,
      priority: 5,
      monthly: 'N',
      taxType: 'N/a',
      annualPayment: 0,
      startAge: 55,
      notes: 'tax-free cash reserve',
      owner: 'joint',
      accountType: 'cash',
    },
    {
      id: 'src-6',
      name: "John's Pension",
      balance: 0,
      priority: 6,
      monthly: 'Y',
      taxType: 'Income',
      annualPayment: 24000,
      startAge: 62,
      notes: 'guaranteed; does not deplete',
      owner: 'primary',
      accountType: 'other',
    },
    {
      id: 'src-7',
      name: "John's Social Security",
      balance: 0,
      priority: 7,
      monthly: 'Y',
      taxType: 'Income',
      annualPayment: 32000,
      startAge: 67,
      notes: 'guaranteed starting at age 67',
      owner: 'primary',
      accountType: 'other',
    },
    {
      id: 'src-8',
      name: "Jane's Social Security",
      balance: 0,
      priority: 8,
      monthly: 'Y',
      taxType: 'Income',
      annualPayment: 26000,
      startAge: 67,
      notes: "guaranteed starting at Jane's age 67",
      owner: 'spouse',
      accountType: 'other',
    },
    {
      id: 'src-9',
      name: "John's 401k Roth",
      balance: 120000,
      priority: 9,
      monthly: 'N',
      taxType: 'N/a',
      annualPayment: 0,
      startAge: 60,
      notes: 'tax-free withdrawals',
      owner: 'primary',
      accountType: 'roth',
    },
    {
      id: 'src-10',
      name: "Jane's IRA Roth",
      balance: 90000,
      priority: 10,
      monthly: 'N',
      taxType: 'N/a',
      annualPayment: 0,
      startAge: 60,
      notes: 'tax-free withdrawals',
      owner: 'spouse',
      accountType: 'roth',
    },
    {
      id: 'src-11',
      name: 'Joint HSA / Health Reserve',
      balance: 40000,
      priority: 11,
      monthly: 'N',
      taxType: 'N/a',
      annualPayment: 0,
      startAge: 55,
      notes: 'tax-free medical reserve (Other Asset)',
      owner: 'joint',
      accountType: 'other',
    },
  ],
  projectionYears: 40,
};

