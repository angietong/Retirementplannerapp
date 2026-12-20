import * as fs from 'fs';
import * as path from 'path';
import {
  DEFAULT_CONFIG,
  STRESS_PRESETS,
  getAcaFplLimit,
} from '../src/defaultData';
import {
  runSimulation,
  compareRothConversion,
  compareAcaOptimization,
  runMonteCarloSimulation,
  isSourceCash,
  isSourceRoth,
  isSourceNonAgi,
  isTaxDeferredSource,
  getIrsRmdDivisor,
  resolveAcaCreditAccount,
  getPhaseDefinitions,
  resolveSourceAccountType,
} from '../src/engine';
import { runWhatIfComparisons } from '../src/whatifEngine';
import { calculateProgressiveAnnualTaxes } from '../src/utils/federalTax';
import { normalizeConfig, normalizeSavedScenarios } from '../src/utils/configNormalizer';
import { exportToExcel } from '../src/exportExcel';
import {
  PlannerConfig,
  StressPreset,
  AcaFplPreset,
  AccountType,
  TaxType,
  AccountOwner,
  SimulationOutput,
} from '../src/types';
import {
  ALL_TEST_SCENARIOS,
  ALL_ACCOUNT_TYPES_COUPLE,
  ALL_ACCOUNT_TYPES_SOURCES,
  EARLY_FIRE_COUPLE,
  SINGLE_HIGH_NET_WORTH_RMD,
  STRESSED_DEPLETION_SCENARIO,
  SWAPPED_MILESTONES_PHASED_EXPENSES,
  MINIMAL_EDGE_CASES,
} from './testScenarios';

let passedChecks = 0;
let failedChecks = 0;
let totalSimulationsRun = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passedChecks++;
  } else {
    failedChecks++;
    console.error(`  [FAIL] ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertApprox(actual: number, expected: number, tol: number, message: string) {
  const diff = Math.abs(actual - expected);
  assert(
    Number.isFinite(actual) && Number.isFinite(expected) && diff <= tol,
    `${message} (actual=${actual}, expected=${expected}, diff=${diff}, tol=${tol})`
  );
}

function assertFiniteNonNeg(val: number, label: string) {
  if (!Number.isFinite(val) || val < -0.01) {
    throw new Error(`Invalid numeric value for ${label}: ${val}`);
  }
}

/**
 * Universal Financial Invariant Verifier executed on EVERY simulation output.
 */
function assertSimulationInvariants(
  config: PlannerConfig,
  preset: StressPreset,
  sim: SimulationOutput,
  contextLabel: string
) {
  totalSimulationsRun++;
  const { years, summary } = sim;

  if (years.length !== config.projectionYears) {
    throw new Error(`[${contextLabel}] Expected ${config.projectionYears} years, got ${years.length}`);
  }

  // Summary sanity
  assertFiniteNonNeg(summary.finalBalance, `${contextLabel}.summary.finalBalance`);
  assertFiniteNonNeg(summary.totalTaxesPaid, `${contextLabel}.summary.totalTaxesPaid`);
  assertFiniteNonNeg(summary.totalWithdrawals, `${contextLabel}.summary.totalWithdrawals`);
  assertFiniteNonNeg(summary.yearsFundingLasts, `${contextLabel}.summary.yearsFundingLasts`);
  assertFiniteNonNeg(summary.totalAcaSubsidiesSaved ?? 0, `${contextLabel}.summary.totalAcaSubsidiesSaved`);

  const hasSpouse = Boolean(config.scenario.hasSpouse);
  const rmdAge = config.milestones.rmdAge || 73;

  let sumTaxes = 0;
  let sumWd = 0;
  let sumAcaSub = 0;
  let expectedRunOutYear: number | null = null;

  for (let i = 0; i < years.length; i++) {
    const y = years[i];
    const rowLabel = `${contextLabel}[yr=${i},cal=${y.calYear},age=${y.age}]`;

    // All numeric row values finite & non-negative
    assertFiniteNonNeg(y.salary, `${rowLabel}.salary`);
    assertFiniteNonNeg(y.guarTotal, `${rowLabel}.guarTotal`);
    assertFiniteNonNeg(y.guarTaxable, `${rowLabel}.guarTaxable`);
    assertFiniteNonNeg(y.wdTotal, `${rowLabel}.wdTotal`);
    assertFiniteNonNeg(y.rmdTotal ?? 0, `${rowLabel}.rmdTotal`);
    assertFiniteNonNeg(y.expenses, `${rowLabel}.expenses`);
    assertFiniteNonNeg(y.fedTax, `${rowLabel}.fedTax`);
    assertFiniteNonNeg(y.stateTax, `${rowLabel}.stateTax`);
    assertFiniteNonNeg(y.capGainTax, `${rowLabel}.capGainTax`);
    assertFiniteNonNeg(y.totalTax, `${rowLabel}.totalTax`);
    assertFiniteNonNeg(y.combEndBal, `${rowLabel}.combEndBal`);
    assertFiniteNonNeg(y.rothConvertedAmount ?? 0, `${rowLabel}.rothConvertedAmount`);
    assertFiniteNonNeg(y.rothConversionTax ?? 0, `${rowLabel}.rothConversionTax`);
    assertFiniteNonNeg(y.acaSubsidySavings ?? 0, `${rowLabel}.acaSubsidySavings`);

    // Phase range
    if (y.phase < 0 || y.phase > 6) {
      throw new Error(`[${rowLabel}] Invalid phase: ${y.phase}`);
    }

    // Tax component sum
    const taxDiff = Math.abs(y.totalTax - (y.fedTax + y.stateTax + y.capGainTax));
    if (taxDiff > 0.05) {
      throw new Error(
        `[${rowLabel}] totalTax (${y.totalTax}) != fedTax (${y.fedTax}) + stateTax (${y.stateTax}) + capGainTax (${y.capGainTax})`
      );
    }

    // Per-source continuity, non-negativity, aggregation, RMD mandate, and Single-mode spouse isolation
    let endBalSum = 0;
    let wdSum = 0;
    let rmdSum = 0;
    let guarSum = 0;

    for (const s of config.sources) {
      const beg = y.beginBalanceBySource[s.id] ?? 0;
      const end = y.endBalanceBySource[s.id] ?? 0;
      const wd = y.withdrawalsBySource[s.id] ?? 0;
      const rmd = y.rmdBySource?.[s.id] ?? 0;
      const guar = y.guaranteedBySource[s.id] ?? 0;

      assertFiniteNonNeg(beg, `${rowLabel}.beg[${s.id}]`);
      assertFiniteNonNeg(end, `${rowLabel}.end[${s.id}]`);
      assertFiniteNonNeg(wd, `${rowLabel}.wd[${s.id}]`);
      assertFiniteNonNeg(rmd, `${rowLabel}.rmd[${s.id}]`);
      assertFiniteNonNeg(guar, `${rowLabel}.guar[${s.id}]`);

      if (s.monthly === 'N') {
        // YoY balance continuity
        if (i === 0) {
          if (Math.abs(beg - s.balance) > 0.01) {
            throw new Error(`[${rowLabel}] Year 0 begin balance mismatch for ${s.id}: ${beg} vs ${s.balance}`);
          }
        } else {
          const prevEnd = years[i - 1].endBalanceBySource[s.id] ?? 0;
          if (Math.abs(beg - prevEnd) > 0.02) {
            throw new Error(`[${rowLabel}] YoY balance discontinuity for ${s.id}: beg=${beg}, prevEnd=${prevEnd}`);
          }
        }

        // Withdrawal cannot exceed beginning balance
        if (wd > beg + 0.05) {
          throw new Error(`[${rowLabel}] Over-withdrawal on ${s.id}: wd=${wd} > beg=${beg}`);
        }

        // Single-person mode must NEVER touch spouse-owned sources
        if (!hasSpouse && s.owner === 'spouse') {
          if (wd > 0.01 || rmd > 0.01) {
            throw new Error(`[${rowLabel}] Single-person mode leaked spouse activity on ${s.id}: wd=${wd}, rmd=${rmd}`);
          }
        }

        // RMD mandate check for tax-deferred accounts
        if (isTaxDeferredSource(s) && (hasSpouse || s.owner !== 'spouse')) {
          let ownerAge = y.age;
          if (s.owner === 'spouse' && y.spouseAge !== undefined) ownerAge = y.spouseAge;
          else if (s.owner === 'joint' && y.spouseAge !== undefined) ownerAge = Math.max(y.age, y.spouseAge);

          if (ownerAge >= rmdAge + 0.05 && beg > 1) {
            const divisor = getIrsRmdDivisor(ownerAge);
            const expectedMinRmd = Math.min(beg, beg / divisor);
            if (rmd < expectedMinRmd - 1.0) {
              throw new Error(
                `[${rowLabel}] RMD shortfall on ${s.id}: rmd=${rmd.toFixed(2)}, expected=${expectedMinRmd.toFixed(2)}`
              );
            }
            if (wd < rmd - 0.05) {
              throw new Error(`[${rowLabel}] Withdrawal (${wd}) < RMD (${rmd}) on ${s.id}`);
            }
          }
        }
      } else {
        // Guaranteed stream must always have 0 balance & 0 withdrawal
        if (beg > 0.01 || end > 0.01 || wd > 0.01 || rmd > 0.01) {
          throw new Error(`[${rowLabel}] Guaranteed stream ${s.id} had balance/wd/rmd activity`);
        }
        if (!hasSpouse && s.owner === 'spouse' && guar > 0.01) {
          throw new Error(`[${rowLabel}] Single-person mode paid spouse guaranteed stream ${s.id}: ${guar}`);
        }
      }

      endBalSum += end;
      wdSum += wd;
      rmdSum += rmd;
      guarSum += guar;
    }

    if (Math.abs(y.combEndBal - endBalSum) > 0.05) {
      throw new Error(`[${rowLabel}] combEndBal (${y.combEndBal}) != sum(endBalanceBySource) (${endBalSum})`);
    }
    if (Math.abs(y.wdTotal - wdSum) > 0.05) {
      throw new Error(`[${rowLabel}] wdTotal (${y.wdTotal}) != sum(withdrawalsBySource) (${wdSum})`);
    }
    if (Math.abs((y.rmdTotal ?? 0) - rmdSum) > 0.05) {
      throw new Error(`[${rowLabel}] rmdTotal (${y.rmdTotal}) != sum(rmdBySource) (${rmdSum})`);
    }
    if (Math.abs(y.guarTotal - guarSum) > 0.05) {
      throw new Error(`[${rowLabel}] guarTotal (${y.guarTotal}) != sum(guaranteedBySource) (${guarSum})`);
    }

    if (y.depleted && expectedRunOutYear === null) {
      expectedRunOutYear = y.calYear;
    }

    sumTaxes += y.totalTax;
    sumWd += y.wdTotal;
    sumAcaSub += y.acaSubsidySavings ?? 0;
  }

  // Summary reconciliation
  if (Math.abs(summary.totalTaxesPaid - sumTaxes) > 0.5) {
    throw new Error(`[${contextLabel}] summary.totalTaxesPaid (${summary.totalTaxesPaid}) != sum (${sumTaxes})`);
  }
  if (Math.abs(summary.totalWithdrawals - sumWd) > 0.5) {
    throw new Error(`[${contextLabel}] summary.totalWithdrawals (${summary.totalWithdrawals}) != sum (${sumWd})`);
  }
  if (Math.abs(summary.finalBalance - years[years.length - 1].combEndBal) > 0.05) {
    throw new Error(`[${contextLabel}] summary.finalBalance mismatch with last year combEndBal`);
  }
  if (Math.abs((summary.totalAcaSubsidiesSaved ?? 0) - sumAcaSub) > 0.5) {
    throw new Error(`[${contextLabel}] summary.totalAcaSubsidiesSaved mismatch`);
  }
  if (summary.fundsRunOutYear !== expectedRunOutYear) {
    throw new Error(
      `[${contextLabel}] summary.fundsRunOutYear (${summary.fundsRunOutYear}) != first depleted calYear (${expectedRunOutYear})`
    );
  }
}

console.log('==============================================================================');
console.log('  EXHAUSTIVE REGRESSION & SETTINGS PERMUTATION SUITE');
console.log('==============================================================================');

// -----------------------------------------------------------------------------
// SECTION 1: Account Type, Tax Type, Owner & Mode Coverage Verification
// -----------------------------------------------------------------------------
console.log('\n[1/6] Verifying Account-Type Coverage in DEFAULT_CONFIG & Test Fixtures...');
{
  const requiredAccountTypes: AccountType[] = ['401k', 'ira', 'roth', 'brokerage', 'cash', 'other'];
  const requiredTaxTypes: TaxType[] = ['Income', 'Capital Gain', 'N/a'];
  const requiredOwners: AccountOwner[] = ['primary', 'spouse', 'joint'];

  // Verify DEFAULT_CONFIG covers all 6 account types explicitly (no missing accountType!)
  const defaultMissingType = DEFAULT_CONFIG.sources.filter(s => !s.accountType);
  assert(
    defaultMissingType.length === 0,
    `All DEFAULT_CONFIG sources have explicit accountType (missing: ${defaultMissingType.map(s => s.id).join(', ')})`
  );
  for (const at of requiredAccountTypes) {
    assert(
      DEFAULT_CONFIG.sources.some(s => s.accountType === at && s.monthly === 'N'),
      `DEFAULT_CONFIG includes depleting account with accountType='${at}'`
    );
  }
  for (const tt of requiredTaxTypes) {
    assert(
      DEFAULT_CONFIG.sources.some(s => s.taxType === tt),
      `DEFAULT_CONFIG includes source with taxType='${tt}'`
    );
  }
  for (const ow of requiredOwners) {
    assert(
      DEFAULT_CONFIG.sources.some(s => s.owner === ow),
      `DEFAULT_CONFIG includes source with owner='${ow}'`
    );
  }

  // Verify ALL_ACCOUNT_TYPES_SOURCES covers all 7 accountTypes (including 'annuity'), every taxType on depleting 'other', every taxType on guaranteed streams
  const allSevenAccountTypes: AccountType[] = ['401k', 'ira', 'roth', 'brokerage', 'cash', 'annuity', 'other'];
  assert(ALL_ACCOUNT_TYPES_SOURCES.length === 20, 'ALL_ACCOUNT_TYPES_SOURCES has 20 comprehensive accounts (max UI cap)');
  for (const at of allSevenAccountTypes) {
    assert(
      ALL_ACCOUNT_TYPES_SOURCES.some(s => s.accountType === at && s.monthly === 'N'),
      `ALL_ACCOUNT_TYPES_SOURCES has depleting accountType='${at}'`
    );
  }
  for (const tt of requiredTaxTypes) {
    assert(
      ALL_ACCOUNT_TYPES_SOURCES.some(s => s.accountType === 'other' && s.monthly === 'N' && s.taxType === tt),
      `ALL_ACCOUNT_TYPES_SOURCES has depleting 'other' with taxType='${tt}'`
    );
    assert(
      ALL_ACCOUNT_TYPES_SOURCES.some(s => s.monthly === 'Y' && s.taxType === tt),
      `ALL_ACCOUNT_TYPES_SOURCES has guaranteed ('Y') stream with taxType='${tt}'`
    );
  }
  console.log(`  [PASS] All 7 account types (including annuity), 3 tax types, 3 owners, and depleting/guaranteed modes verified.`);
}

// -----------------------------------------------------------------------------
// SECTION 2: Targeted Bug-Fix Regression Tests
// -----------------------------------------------------------------------------
console.log('\n[2/6] Running Targeted Regression Tests for All Audited Fixes...');
{
  // 2a. Explicit accountType precedence over name heuristics
  const mmBrokerage = ALL_ACCOUNT_TYPES_SOURCES.find(s => s.id === 'all-brok-prim')!;
  const roth401k = ALL_ACCOUNT_TYPES_SOURCES.find(s => s.id === 'all-roth-prim')!;
  const treasuryCash = ALL_ACCOUNT_TYPES_SOURCES.find(s => s.id === 'all-cash-prim')!;
  const hsaOther = ALL_ACCOUNT_TYPES_SOURCES.find(s => s.id === 'all-other-hsa')!;
  const defCompOther = ALL_ACCOUNT_TYPES_SOURCES.find(s => s.id === 'all-other-defcomp')!;
  const peOther = ALL_ACCOUNT_TYPES_SOURCES.find(s => s.id === 'all-other-pe')!;
  const annuitySp = ALL_ACCOUNT_TYPES_SOURCES.find(s => s.id === 'all-annuity-sp')!;

  assert(!isSourceCash(mmBrokerage), 'Explicit brokerage named "Money Market Brokerage" is NOT classified as cash');
  assert(!isSourceRoth(mmBrokerage), 'Explicit brokerage is NOT classified as Roth');
  assert(!isTaxDeferredSource(mmBrokerage), 'Explicit brokerage is NOT classified as tax-deferred');

  assert(isSourceRoth(roth401k), 'Explicit roth named "401k Roth" IS classified as Roth');
  assert(!isTaxDeferredSource(roth401k), 'Explicit roth named "401k Roth" is NOT tax-deferred');
  assert(!isSourceCash(roth401k), 'Explicit roth is NOT cash');

  assert(isSourceCash(treasuryCash), 'Explicit cash named "Treasury Reserve" IS classified as cash');
  assert(isSourceNonAgi(treasuryCash), 'Explicit cash IS Non-AGI');

  assert(isSourceNonAgi(hsaOther), 'Other Asset with taxType N/a (HSA) IS Non-AGI');
  assert(!isSourceRoth(hsaOther), 'Other Asset (HSA) is NOT Roth');
  assert(!isSourceCash(hsaOther), 'Other Asset (HSA) is NOT Cash');

  assert(!isTaxDeferredSource(defCompOther), 'Other Asset with taxType Income (Deferred Comp) is NOT RMD tax-deferred');
  assert(!isSourceNonAgi(defCompOther), 'Other Asset with taxType Income is NOT Non-AGI');
  assert(!isTaxDeferredSource(peOther), 'Other Asset with taxType Capital Gain is NOT tax-deferred');
  assert(!isSourceNonAgi(peOther), 'Other Asset with taxType Capital Gain is NOT Non-AGI');

  assert(!isTaxDeferredSource(annuitySp), 'Annuity account is NOT forced into IRS RMD tax-deferred bucket');
  assert(!isSourceCash(annuitySp) && !isSourceRoth(annuitySp), 'Annuity account is neither Cash nor Roth');
  assert(!isSourceNonAgi(annuitySp), 'Annuity with taxType Income is NOT Non-AGI');
  assert(resolveSourceAccountType(annuitySp) === 'annuity', 'resolveSourceAccountType resolves explicit annuity');
  assert(
    resolveSourceAccountType({ name: 'Fixed Deferred Annuity', taxType: 'Income' }) === 'annuity',
    'resolveSourceAccountType infers annuity from name when accountType is omitted'
  );

  // 2b. What-If Engine Roth vs Pre-Tax Priority Fix
  for (const cfg of [DEFAULT_CONFIG, ALL_ACCOUNT_TYPES_COUPLE]) {
    const whatIfs = runWhatIfComparisons(cfg, 'baseline');
    assert(whatIfs.length === 6, 'What-If returns all 6 strategic scenarios');
    const minTax = whatIfs.find(w => w.id === 'minTax')!;
    const minRmd = whatIfs.find(w => w.id === 'minRmd')!;
    const maxEstate = whatIfs.find(w => w.id === 'maxEstate')!;

    // Verify Roth accounts (even named "401k Roth" / "IRA Roth") are NEVER assigned priority 1 or 3 when re-sequenced
    for (const s of maxEstate.appliedConfig.sources) {
      if (isSourceRoth(s) && maxEstate.appliedConfig !== cfg) {
        assert(
          s.priority === 99,
          `maxEstate keeps Roth account "${s.name}" at priority 99 (got ${s.priority})`
        );
      }
      if (s.monthly === 'Y') {
        const orig = cfg.sources.find(o => o.id === s.id)!;
        assert(s.priority === orig.priority, `maxEstate leaves guaranteed stream "${s.name}" priority unchanged`);
      }
    }
    for (const s of minRmd.appliedConfig.sources) {
      if (isSourceRoth(s) && minRmd.appliedConfig !== cfg) {
        assert(
          s.priority === 4,
          `minRmd keeps Roth account "${s.name}" at priority 4 instead of Pre-Tax 1 (got ${s.priority})`
        );
      }
    }
    for (const s of minTax.appliedConfig.sources) {
      if (isSourceRoth(s) && minTax.appliedConfig !== cfg) {
        assert(
          s.priority === 4,
          `minTax keeps Roth account "${s.name}" at priority 4 instead of Pre-Tax 3 (got ${s.priority})`
        );
      }
    }
  }

  // 2c. Single-person mode strict spouse isolation
  for (const method of ['progressive', 'flat'] as const) {
    const singleCfg: PlannerConfig = {
      ...SINGLE_HIGH_NET_WORTH_RMD,
      rates: { ...SINGLE_HIGH_NET_WORTH_RMD.rates, federalTaxMethod: method },
      rothConversion: {
        enabled: true,
        startAge: 65,
        endAge: 72,
        targetBracketRate: 0.22,
        bracketRoomMaxIncome: 100525,
        annualCap: 35000,
        taxPaymentMethod: 'outsideBrokerage',
      },
      acaOptimization: {
        ...SINGLE_HIGH_NET_WORTH_RMD.acaOptimization!,
        enabled: true,
      },
    };
    const sim = runSimulation(singleCfg, 'baseline');
    assertSimulationInvariants(singleCfg, 'baseline', sim, `single-isolation-${method}`);
    for (const y of sim.years) {
      assert(
        (y.guaranteedBySource['sng-stray-sp-ss'] || 0) === 0,
        `Single mode (${method}) year ${y.calYear}: stray spouse SS is $0`
      );
      assert(
        (y.rmdBySource['sng-stray-sp-ira'] || 0) === 0,
        `Single mode (${method}) year ${y.calYear}: stray spouse IRA RMD is $0`
      );
      assert(
        (y.withdrawalsBySource['sng-stray-sp-ira'] || 0) === 0,
        `Single mode (${method}) year ${y.calYear}: stray spouse IRA withdrawal is $0`
      );
    }
  }

  // 2d. Guaranteed Capital Gain stream taxation & ACA MAGI
  for (const method of ['progressive', 'flat'] as const) {
    const pureGuarCgBase: PlannerConfig = {
      ...MINIMAL_EDGE_CASES,
      scenario: {
        ...MINIMAL_EDGE_CASES.scenario,
        birthDate: '1970-01-01',
        retDate: '2030-01-01', // Age 60
      },
      rates: {
        ...MINIMAL_EDGE_CASES.rates,
        federalTaxMethod: method,
        filingStatus: 'single',
        stateRate: 0.05,
        capgainRate: 0.15,
        capgainPct: 0.5,
      },
      expenses: {
        ...MINIMAL_EDGE_CASES.expenses,
        expDaily: 3000,
      },
      rothConversion: { ...MINIMAL_EDGE_CASES.rothConversion!, enabled: false },
      sources: [
        {
          id: 'cg-guar-1',
          name: 'Guaranteed LP CapGain',
          balance: 0,
          priority: 1,
          monthly: 'Y',
          taxType: 'Capital Gain',
          annualPayment: 180000, // $90k taxable LTCG clears Single std ded ($15k) + 0% LTCG ceiling ($48,350)
          startAge: 60,
          notes: '',
          owner: 'primary',
          accountType: 'other',
        },
        {
          id: 'cg-cash-1',
          name: 'Cash Buffer',
          balance: 200000,
          priority: 2,
          monthly: 'N',
          taxType: 'N/a',
          annualPayment: 0,
          startAge: 50,
          notes: '',
          owner: 'primary',
          accountType: 'cash',
        },
      ],
      projectionYears: 5,
    };

    const simWithGain = runSimulation(pureGuarCgBase, 'baseline');
    const simZeroGain = runSimulation(
      { ...pureGuarCgBase, rates: { ...pureGuarCgBase.rates, capgainPct: 0 } },
      'baseline'
    );
    assert(
      simWithGain.years[0].capGainTax > 0,
      `Guaranteed Capital Gain stream generates > $0 capGainTax in ${method} mode (got ${simWithGain.years[0].capGainTax.toFixed(2)})`
    );
    assert(
      simZeroGain.years[0].capGainTax === 0,
      `Guaranteed Capital Gain stream generates $0 capGainTax when capgainPct=0 in ${method} mode`
    );
    assert(
      (simWithGain.years[0].acaMagi ?? 0) >= 89999,
      `Guaranteed Capital Gain stream contributes to acaMagi in ${method} mode (got ${simWithGain.years[0].acaMagi})`
    );
    if (method === 'flat') {
      assertApprox(simWithGain.years[0].capGainTax, 180000 * 0.5 * 0.15, 0.05, 'Exact flat capGainTax on guaranteed CG stream');
    }
  }

  // 2e. ACA Stage 3 excludes Ordinary-Income 'other' accounts until Stage 4
  const acaStage3Cfg: PlannerConfig = {
    ...DEFAULT_CONFIG,
    scenario: {
      ...DEFAULT_CONFIG.scenario,
      birthDate: '1970-01-01',
      retDate: '2030-01-01', // Age 60 (pre-Medicare)
      hasSpouse: false,
      currSalary: 0,
    },
    rates: { ...DEFAULT_CONFIG.rates, federalTaxMethod: 'progressive', filingStatus: 'single', capgainPct: 0.4 },
    expenses: { ...DEFAULT_CONFIG.expenses, expDaily: 7000, expMedPremium: 1000, expMedOther: 200 },
    acaOptimization: {
      enabled: true,
      preset: 'fpl250',
      householdSize: 1,
      customMagilimit: 39125,
      targetMagilimit: 39125,
      unsubsidizedAnnualPremium: 12000,
      endAge: 65,
      prioritizeCashBeforeRoth: true,
      adjustMedicalExpensesWithSubsidy: true,
      creditAccountId: 'st3-cash',
    },
    sources: [
      {
        id: 'st3-other-inc',
        name: 'Deferred Comp Ordinary',
        balance: 100000,
        priority: 1, // Higher priority than brokerage — should STILL wait for Stage 4!
        monthly: 'N',
        taxType: 'Income',
        annualPayment: 0,
        startAge: 50,
        notes: '',
        owner: 'primary',
        accountType: 'other',
      },
      {
        id: 'st3-brok',
        name: 'Brokerage',
        balance: 200000,
        priority: 2,
        monthly: 'N',
        taxType: 'Capital Gain',
        annualPayment: 0,
        startAge: 50,
        notes: '',
        owner: 'primary',
        accountType: 'brokerage',
      },
      {
        id: 'st3-cash',
        name: 'Cash',
        balance: 20000,
        priority: 3,
        monthly: 'N',
        taxType: 'N/a',
        annualPayment: 0,
        startAge: 50,
        notes: '',
        owner: 'primary',
        accountType: 'cash',
      },
    ],
    projectionYears: 5,
  };
  const stage3Sim = runSimulation(acaStage3Cfg, 'baseline');
  assert(
    (stage3Sim.years[0].withdrawalsBySource['st3-brok'] || 0) > 0 &&
      (stage3Sim.years[0].withdrawalsBySource['st3-other-inc'] || 0) === 0,
    'ACA Stage 3 draws Brokerage before ordinary-income Other Asset even when Other Asset has priority 1'
  );

  // 2f. compareRothConversion rothBal excludes explicit 'other' HSA
  const rothTestCfg2f = {
    enabled: true,
    startAge: 60,
    endAge: 70,
    targetBracketRate: 0.22,
    bracketRoomMaxIncome: 201050,
    annualCap: 50000,
    taxPaymentMethod: 'outsideBrokerage' as const,
  };
  const rothCompAll = compareRothConversion(ALL_ACCOUNT_TYPES_COUPLE, rothTestCfg2f, 'baseline');
  const withRothSim2f = runSimulation(ALL_ACCOUNT_TYPES_COUPLE, 'baseline', rothTestCfg2f);
  const firstConvRow = rothCompAll.conversionSchedule[0];
  const firstConvSimYr = withRothSim2f.years.find(y => y.calYear === firstConvRow.year)!;
  const exactRothOnlySum = ALL_ACCOUNT_TYPES_COUPLE.sources
    .filter(s => s.accountType === 'roth')
    .reduce((sum, s) => sum + (firstConvSimYr.endBalanceBySource[s.id] || 0), 0);
  assertApprox(
    firstConvRow.rothBalanceAfter,
    exactRothOnlySum,
    0.05,
    'compareRothConversion rothBalanceAfter includes only Roth accounts and excludes HSA (other/N/a)'
  );

  // 2g. Combined Roth Conversion + ACA Optimization respects ACA MAGI cap
  for (const method of ['progressive', 'flat'] as const) {
    for (const payMethod of ['outsideBrokerage', 'withhold'] as const) {
      const comboCfg: PlannerConfig = {
        ...ALL_ACCOUNT_TYPES_COUPLE,
        rates: { ...ALL_ACCOUNT_TYPES_COUPLE.rates, federalTaxMethod: method },
        rothConversion: {
          enabled: true,
          startAge: 60,
          endAge: 72,
          targetBracketRate: 0.22,
          bracketRoomMaxIncome: 201050,
          annualCap: 60000,
          taxPaymentMethod: payMethod,
        },
        acaOptimization: {
          ...ALL_ACCOUNT_TYPES_COUPLE.acaOptimization!,
          enabled: true,
          preset: 'fpl400',
          targetMagilimit: 84600,
        },
      };
      const comboSim = runSimulation(comboCfg, 'baseline');
      assertSimulationInvariants(comboCfg, 'baseline', comboSim, `roth+aca-${method}-${payMethod}`);
      const fullRetiredAcaYears = comboSim.years.filter(
        y => y.phase > 0 && y.acaTargetLimit && y.acaTargetLimit > 0 && y.acaQualified
      );
      assert(
        fullRetiredAcaYears.length > 0,
        `Roth+ACA (${method}/${payMethod}) maintains ACA qualification across pre-Medicare years`
      );
      for (const y of fullRetiredAcaYears) {
        assert(
          (y.acaMagi ?? 0) <= (y.acaTargetLimit ?? 0) + 1.0,
          `Roth+ACA (${method}/${payMethod}) year ${y.calYear}: MAGI (${y.acaMagi}) <= cap (${y.acaTargetLimit})`
        );
      }
    }
  }

  // 2h. configNormalizer round-trip & no cross-contamination & prototype pollution safety
  const normalizedAll = normalizeConfig(JSON.parse(JSON.stringify(ALL_ACCOUNT_TYPES_COUPLE)));
  assert(normalizedAll.sources.length === 20, 'normalizeConfig preserves all 20 sources');
  for (let i = 0; i < ALL_ACCOUNT_TYPES_COUPLE.sources.length; i++) {
    const orig = ALL_ACCOUNT_TYPES_COUPLE.sources[i];
    const norm = normalizedAll.sources[i];
    assert(
      norm.id === orig.id &&
        norm.name === orig.name &&
        norm.accountType === orig.accountType &&
        norm.taxType === orig.taxType &&
        norm.owner === orig.owner &&
        norm.monthly === orig.monthly &&
        norm.balance === orig.balance &&
        norm.annualPayment === orig.annualPayment,
      `normalizeConfig exact round-trip for source ${orig.id}`
    );
  }
  const minimalRaw = {
    sources: [
      { id: 'custom-1', name: 'My Custom Account', balance: 12345 },
      { id: 'custom-2', name: 'My Pension', monthly: 'Y', annualPayment: 15000 },
    ],
  };
  const normMinimal = normalizeConfig(minimalRaw);
  assert(
    normMinimal.sources[0].accountType === undefined &&
      normMinimal.sources[0].owner === 'primary' &&
      normMinimal.sources[0].balance === 12345 &&
      normMinimal.sources[0].startAge === 0,
    'normalizeConfig does NOT leak John 401k fields into unrelated custom source[0]'
  );
  assert(
    normMinimal.sources[1].balance === 0 &&
      normMinimal.sources[1].monthly === 'Y' &&
      normMinimal.sources[1].annualPayment === 15000,
    'normalizeConfig does NOT leak Jane 401k balance into unrelated custom source[1]'
  );
  const pollutedPayload = JSON.parse('{"__proto__":{"polluted":true},"scenario":{"userName":"Safe"}}');
  normalizeConfig(pollutedPayload);
  assert(({} as any).polluted === undefined, 'normalizeConfig blocks __proto__ pollution');
  const normScens = normalizeSavedScenarios([
    { id: 's1', name: 'Valid', config: ALL_ACCOUNT_TYPES_COUPLE },
    { id: 'bad', name: 'MissingConfig' },
  ]);
  assert(normScens.length === 1 && normScens[0].config.sources.length === 20, 'normalizeSavedScenarios filters invalid & normalizes valid');

  // 2i. Swapped Milestones & Phased Expenses
  const swappedSim = runSimulation(SWAPPED_MILESTONES_PHASED_EXPENSES, 'baseline');
  assertSimulationInvariants(SWAPPED_MILESTONES_PHASED_EXPENSES, 'baseline', swappedSim, 'swapped-milestones');
  const swappedMeta = getPhaseDefinitions(SWAPPED_MILESTONES_PHASED_EXPENSES);
  assert(
    swappedMeta[4].key === 'medicare' && swappedMeta[5].key === 'socialSecurity',
    'Swapped milestones place Medicare at Phase 4 and Social Security at Phase 5'
  );
  const age65Row = swappedSim.years.find(y => Math.floor(y.age) === 65)!;
  const age68Row = swappedSim.years.find(y => Math.floor(y.age) === 68)!;
  const age76Row = swappedSim.years.find(y => Math.floor(y.age) === 76)!;
  assert(age65Row.phase === 4 && age65Row.baseMonthlyLivingExpense === 5900, 'Swapped Phase 4 applies Medicare phased expense ($5,900)');
  assert(age68Row.phase === 5 && age68Row.baseMonthlyLivingExpense === 5600, 'Swapped Phase 5 applies SS phased expense ($5,600)');
  assert(age76Row.phase === 6 && age76Row.baseMonthlyLivingExpense === 5100, 'Swapped Phase 6 applies RMD phased expense ($5,100) at age 75+');

  // 2j. Major Expenses one-shot firing (inflated vs fixed nominal)
  const maj1Year = swappedSim.years.filter(y => y.expenses > 0 && Math.floor(y.age) === 62);
  const maj2Year = swappedSim.years.filter(y => y.expenses > 0 && Math.floor(y.age) === 66);
  assert(maj1Year.length === 1 && maj2Year.length === 1, 'Major expense target ages exist uniquely');
  const noMajorSim = runSimulation({ ...SWAPPED_MILESTONES_PHASED_EXPENSES, majorExpenses: [] }, 'baseline');
  const diffAt62 =
    swappedSim.years.find(y => Math.floor(y.age) === 62)!.expenses -
    noMajorSim.years.find(y => Math.floor(y.age) === 62)!.expenses;
  const diffAt66 =
    swappedSim.years.find(y => Math.floor(y.age) === 66)!.expenses -
    noMajorSim.years.find(y => Math.floor(y.age) === 66)!.expenses;
  assert(diffAt62 > 45000, `Inflated major expense ($45k) grew with inflation at age 62 (actual=${diffAt62.toFixed(0)})`);
  assertApprox(diffAt66, 20000, 0.05, 'Fixed nominal major expense ($20k) fired at exact $20,000 at age 66');

  // 2k. Custom Major Expense Funding Sources & % Splits
  {
    for (const method of ['progressive', 'flat'] as const) {
      const customMajCfg: PlannerConfig = {
        ...DEFAULT_CONFIG,
        scenario: {
          ...DEFAULT_CONFIG.scenario,
          birthDate: '1970-01-01',
          retDate: '2030-01-01', // Age 60
          currSalary: 0,
          retSalary: 0,
          hasSpouse: false,
        },
        rates: {
          ...DEFAULT_CONFIG.rates,
          federalTaxMethod: method,
          filingStatus: 'single',
          inflationRate: 0,
          medicalInflationRate: 0,
          investRate: 0,
          fedBracket: 0.22,
          stateRate: 0.05,
          capgainPct: 0.5,
          capgainRate: 0.15,
        },
        expenses: {
          ...DEFAULT_CONFIG.expenses,
          expDaily: 3000, // $36k/yr living
          expMedPremium: 0,
          expMedOop: 0,
          hasMedicarePostExp: false,
        },
        sources: [
          {
            id: 'cm-401k',
            name: 'Primary 401k',
            balance: 500000,
            priority: 1, // Priority 1 handles regular living expenses
            monthly: 'N',
            taxType: 'Income',
            annualPayment: 0,
            startAge: 55,
            owner: 'primary',
            accountType: '401k',
          },
          {
            id: 'cm-brok',
            name: 'Taxable Brokerage',
            balance: 200000,
            priority: 2,
            monthly: 'N',
            taxType: 'Capital Gain',
            annualPayment: 0,
            startAge: 50,
            owner: 'primary',
            accountType: 'brokerage',
          },
          {
            id: 'cm-cash',
            name: 'High-Yield Cash',
            balance: 200000,
            priority: 3, // Lowest priority — should ONLY be drawn via custom major split!
            monthly: 'N',
            taxType: 'N/a',
            annualPayment: 0,
            startAge: 50,
            owner: 'primary',
            accountType: 'cash',
          },
        ],
        majorExpenses: [
          {
            id: 'cm-exp-1',
            name: 'Kitchen Remodel',
            age: 61,
            amount: 50000,
            inflationAdjusted: false,
            fundingSources: [
              { sourceId: 'cm-cash', percentage: 60 }, // $30,000 net
              { sourceId: 'cm-brok', percentage: 40 }, // $20,000 net
            ],
          },
        ],
        projectionYears: 5,
      };

      const sim = runSimulation(customMajCfg, 'baseline');
      assertSimulationInvariants(customMajCfg, 'baseline', sim, `custom-major-split-${method}`);
      const yr61 = sim.years.find(y => Math.floor(y.age) === 61)!;

      // Exact 60% ($30k) from Cash
      assertApprox(
        yr61.withdrawalsBySource['cm-cash'],
        30000,
        0.5,
        `Custom major split (${method}): exact 60% ($30k) withdrawn from Cash`
      );
      // Brokerage: $20k in progressive, $20k / (1 - 0.5*0.15) = $21,621.62 in flat
      const expectedBrok = method === 'flat' ? 20000 / (1 - 0.5 * 0.15) : 20000;
      assertApprox(
        yr61.withdrawalsBySource['cm-brok'],
        expectedBrok,
        0.5,
        `Custom major split (${method}): exact 40% withdrawn from Brokerage`
      );
      // Living expenses still came from Priority 1 (401k)
      assert(
        yr61.withdrawalsBySource['cm-401k'] >= 36000,
        `Custom major split (${method}): regular living expenses still funded from Priority 1 401k`
      );
      // Funding breakdown recorded on year row
      assert(
        (yr61.majorExpensesList?.[0]?.fundingBreakdown?.length ?? 0) === 2,
        `Custom major split (${method}): fundingBreakdown records both designated accounts`
      );
    }

    // Over-100% normalization (60% + 60% = 120% -> scaled to 50%/50% = $25k/$25k)
    const overPctCfg: PlannerConfig = {
      ...DEFAULT_CONFIG,
      scenario: { ...DEFAULT_CONFIG.scenario, birthDate: '1970-01-01', retDate: '2030-01-01', currSalary: 0, retSalary: 0, hasSpouse: false },
      rates: { ...DEFAULT_CONFIG.rates, federalTaxMethod: 'progressive', filingStatus: 'single', inflationRate: 0, medicalInflationRate: 0, investRate: 0 },
      expenses: { ...DEFAULT_CONFIG.expenses, expDaily: 2500, expMedPremium: 0, expMedOop: 0, hasMedicarePostExp: false },
      sources: [
        { id: 'op-401k', name: '401k', balance: 400000, priority: 1, monthly: 'N', taxType: 'Income', annualPayment: 0, startAge: 55, owner: 'primary', accountType: '401k' },
        { id: 'op-cash', name: 'Cash', balance: 100000, priority: 2, monthly: 'N', taxType: 'N/a', annualPayment: 0, startAge: 50, owner: 'primary', accountType: 'cash' },
        { id: 'op-roth', name: 'Roth', balance: 100000, priority: 3, monthly: 'N', taxType: 'N/a', annualPayment: 0, startAge: 60, owner: 'primary', accountType: 'roth' },
      ],
      majorExpenses: [
        {
          id: 'op-exp',
          name: 'Over-allocated Expense',
          age: 61,
          amount: 50000,
          inflationAdjusted: false,
          fundingSources: [
            { sourceId: 'op-cash', percentage: 60 },
            { sourceId: 'op-roth', percentage: 60 },
          ],
        },
      ],
      projectionYears: 4,
    };
    const overSim = runSimulation(overPctCfg, 'baseline');
    const opYr = overSim.years.find(y => Math.floor(y.age) === 61)!;
    assertApprox(opYr.withdrawalsBySource['op-cash'], 25000, 0.5, 'Over-100% split scales 60/60 to exact 50% ($25k) Cash');
    assertApprox(opYr.withdrawalsBySource['op-roth'], 25000, 0.5, 'Over-100% split scales 60/60 to exact 50% ($25k) Roth');

    // Insufficient balance fallback -> deducts shortfall from accessible tax-free accounts in priority order FIRST,
    // and only falls back to taxable/pre-tax accounts if all tax-free accounts also run out.
    for (const method of ['progressive', 'flat'] as const) {
      const tfFallbackCfg: PlannerConfig = {
        ...overPctCfg,
        rates: {
          ...overPctCfg.rates,
          federalTaxMethod: method,
          fedBracket: 0.22,
          stateRate: 0.05,
          capgainPct: 0.5,
          capgainRate: 0.15,
        },
        sources: [
          { id: 'tf-401k', name: 'Priority 1 401k', balance: 400000, priority: 1, monthly: 'N', taxType: 'Income', annualPayment: 0, startAge: 55, owner: 'primary', accountType: '401k' },
          { id: 'tf-brok', name: 'Selected Brokerage', balance: 10000, priority: 2, monthly: 'N', taxType: 'Capital Gain', annualPayment: 0, startAge: 50, owner: 'primary', accountType: 'brokerage' },
          { id: 'tf-cash', name: 'Tax-Free Cash (P3)', balance: 15000, priority: 3, monthly: 'N', taxType: 'N/a', annualPayment: 0, startAge: 50, owner: 'primary', accountType: 'cash' },
          { id: 'tf-roth', name: 'Tax-Free Roth (P4)', balance: 100000, priority: 4, monthly: 'N', taxType: 'N/a', annualPayment: 0, startAge: 60, owner: 'primary', accountType: 'roth' },
          { id: 'tf-hsa', name: 'Tax-Free HSA (P5)', balance: 25000, priority: 5, monthly: 'N', taxType: 'N/a', annualPayment: 0, startAge: 50, owner: 'primary', accountType: 'other' },
        ],
        majorExpenses: [
          {
            id: 'tf-exp',
            name: 'Brokerage-Shortfall Expense',
            age: 61,
            amount: 50000,
            inflationAdjusted: false,
            fundingSources: [{ sourceId: 'tf-brok', percentage: 100 }],
          },
        ],
      };
      const tfSim = runSimulation(tfFallbackCfg, 'baseline');
      assertSimulationInvariants(tfFallbackCfg, 'baseline', tfSim, `custom-major-tf-fallback-${method}`);
      const tfYr = tfSim.years.find(y => Math.floor(y.age) === 61)!;
      const expectedBrokNet = method === 'flat' ? 10000 * (1 - 0.5 * 0.15) : 10000;
      const expectedShortfall = 50000 - expectedBrokNet;
      const expectedRothFallback = expectedShortfall - 15000;

      assertApprox(tfYr.withdrawalsBySource['tf-brok'], 10000, 0.5, `TF fallback (${method}): drains full $10k from designated Brokerage`);
      assertApprox(tfYr.withdrawalsBySource['tf-cash'], 15000, 0.5, `TF fallback (${method}): drains Priority 3 Cash ($15k) first`);
      assertApprox(tfYr.withdrawalsBySource['tf-roth'], expectedRothFallback, 0.5, `TF fallback (${method}): draws remaining shortfall from Priority 4 Roth`);
      assertApprox(tfYr.withdrawalsBySource['tf-hsa'], 0, 0.5, `TF fallback (${method}): leaves lower-priority Priority 5 HSA untouched`);
      assert(
        tfYr.withdrawalsBySource['tf-401k'] < 45000,
        `TF fallback (${method}): Priority 1 401k only covers regular living expenses + tax, NOT the major expense shortfall (got ${tfYr.withdrawalsBySource['tf-401k'].toFixed(0)})`
      );
      const fbItems = (tfYr.majorExpensesList?.[0]?.fundingBreakdown || []).filter(b => b.isTaxFreeFallback);
      assert(fbItems.length === 2, `TF fallback (${method}): fundingBreakdown records both Cash and Roth tax-free fallback draws`);
    }

    // Complete exhaustion of designated AND all tax-free accounts -> remaining shortfall still falls back to Priority 1 401k
    const shortfallCfg: PlannerConfig = {
      ...overPctCfg,
      sources: [
        { id: 'op-401k', name: '401k', balance: 400000, priority: 1, monthly: 'N', taxType: 'Income', annualPayment: 0, startAge: 55, owner: 'primary', accountType: '401k' },
        { id: 'op-cash', name: 'Small Cash', balance: 10000, priority: 2, monthly: 'N', taxType: 'N/a', annualPayment: 0, startAge: 50, owner: 'primary', accountType: 'cash' },
        { id: 'op-roth', name: 'Small Roth', balance: 12000, priority: 3, monthly: 'N', taxType: 'N/a', annualPayment: 0, startAge: 60, owner: 'primary', accountType: 'roth' },
      ],
      majorExpenses: [
        {
          id: 'sf-exp',
          name: 'Shortfall Expense',
          age: 61,
          amount: 50000,
          inflationAdjusted: false,
          fundingSources: [{ sourceId: 'op-cash', percentage: 100 }],
        },
      ],
    };
    const sfSim = runSimulation(shortfallCfg, 'baseline');
    assertSimulationInvariants(shortfallCfg, 'baseline', sfSim, 'custom-major-shortfall');
    const sfYr = sfSim.years.find(y => Math.floor(y.age) === 61)!;
    assertApprox(sfYr.withdrawalsBySource['op-cash'], 10000, 0.5, 'Exhaustion drains full $10k from designated Cash');
    assertApprox(sfYr.withdrawalsBySource['op-roth'], 12000, 0.5, 'Exhaustion drains full $12k from next priority tax-free Roth');
    assert(sfYr.withdrawalsBySource['op-401k'] >= 58000, 'Remaining $28k shortfall + $30k living falls back to Priority 1 401k');

    // ACA MAGI interaction: 100% Cash preserves ACA subsidy vs 100% 401k increases MAGI
    const acaBaseMaj: PlannerConfig = {
      ...overPctCfg,
      expenses: { ...overPctCfg.expenses, expDaily: 4000, expMedPremium: 1000, expMedOop: 0 },
      acaOptimization: {
        enabled: true,
        preset: 'fpl400',
        householdSize: 1,
        customMagilimit: 62600,
        targetMagilimit: 62600,
        unsubsidizedAnnualPremium: 12000,
        endAge: 65,
        prioritizeCashBeforeRoth: true,
        adjustMedicalExpensesWithSubsidy: true,
        creditAccountId: 'op-cash',
      },
      majorExpenses: [
        {
          id: 'aca-maj',
          name: 'Pre-Medicare Roof',
          age: 61,
          amount: 45000,
          inflationAdjusted: false,
          fundingSources: [{ sourceId: 'op-cash', percentage: 100 }],
        },
      ],
    };
    const acaCashMajSim = runSimulation(acaBaseMaj, 'baseline');
    const aca401kMajSim = runSimulation(
      {
        ...acaBaseMaj,
        majorExpenses: [
          {
            ...acaBaseMaj.majorExpenses![0],
            fundingSources: [{ sourceId: 'op-401k', percentage: 100 }],
          },
        ],
      },
      'baseline'
    );
    const acaCashYr = acaCashMajSim.years.find(y => Math.floor(y.age) === 61)!;
    const aca401kYr = aca401kMajSim.years.find(y => Math.floor(y.age) === 61)!;
    assert(
      acaCashYr.acaQualified === true && (acaCashYr.acaSubsidySavings ?? 0) > 0,
      'Designating 100% Cash for pre-Medicare major expense preserves ACA qualification & subsidy'
    );
    assert(
      (aca401kYr.acaMagi ?? 0) <= (aca401kYr.acaTargetLimit ?? 62600) + 1,
      'Designating 401k for major expense counts toward ACA unavoidableAgi so remaining living draw stays under cap'
    );

    // Config normalizer round-trip preserves fundingSources and strips invalid entries
    const normMaj = normalizeConfig({
      ...overPctCfg,
      majorExpenses: [
        {
          id: 'n1',
          name: 'Normalized Split',
          age: 64,
          amount: 40000,
          inflationAdjusted: true,
          fundingSources: [
            { sourceId: 'op-cash', percentage: 30 },
            { sourceId: 'op-cash', percentage: 20 }, // duplicate -> merges to 50
            { sourceId: 'op-roth', percentage: 50 },
            { sourceId: '', percentage: 10 }, // invalid -> stripped
            { sourceId: 'bad-neg', percentage: -5 }, // invalid -> stripped
          ],
        },
      ],
    });
    const normSplits = normMaj.majorExpenses?.[0]?.fundingSources || [];
    assert(
      normSplits.length === 2 &&
        normSplits.find(a => a.sourceId === 'op-cash')?.percentage === 50 &&
        normSplits.find(a => a.sourceId === 'op-roth')?.percentage === 50,
      'normalizeConfig merges duplicates, preserves valid fundingSources, and strips invalid entries'
    );
  }

  // 2l. Per-Account-Type Rates of Return
  {
    const sevenTypeSources = [
      { id: 'rt-401k', name: '401k Plan', balance: 100000, priority: 1, monthly: 'N' as const, taxType: 'Income' as const, annualPayment: 0, startAge: 55, owner: 'primary' as const, accountType: '401k' as const, notes: '' },
      { id: 'rt-ira', name: 'Traditional IRA', balance: 100000, priority: 2, monthly: 'N' as const, taxType: 'Income' as const, annualPayment: 0, startAge: 60, owner: 'primary' as const, accountType: 'ira' as const, notes: '' },
      { id: 'rt-roth', name: 'Roth IRA', balance: 100000, priority: 3, monthly: 'N' as const, taxType: 'N/a' as const, annualPayment: 0, startAge: 60, owner: 'primary' as const, accountType: 'roth' as const, notes: '' },
      { id: 'rt-brok', name: 'Brokerage', balance: 100000, priority: 4, monthly: 'N' as const, taxType: 'Capital Gain' as const, annualPayment: 0, startAge: 50, owner: 'primary' as const, accountType: 'brokerage' as const, notes: '' },
      { id: 'rt-cash', name: 'HYSA Cash', balance: 100000, priority: 5, monthly: 'N' as const, taxType: 'N/a' as const, annualPayment: 0, startAge: 50, owner: 'primary' as const, accountType: 'cash' as const, notes: '' },
      { id: 'rt-annuity', name: 'Deferred Annuity', balance: 100000, priority: 6, monthly: 'N' as const, taxType: 'Income' as const, annualPayment: 0, startAge: 60, owner: 'primary' as const, accountType: 'annuity' as const, notes: '' },
      { id: 'rt-other', name: 'Other Asset', balance: 100000, priority: 7, monthly: 'N' as const, taxType: 'N/a' as const, annualPayment: 0, startAge: 50, owner: 'primary' as const, accountType: 'other' as const, notes: '' },
      // Guaranteed income covers all living expenses so zero withdrawals occur in year 0
      { id: 'rt-pen', name: 'Pension', balance: 0, priority: 8, monthly: 'Y' as const, taxType: 'Income' as const, annualPayment: 60000, startAge: 55, owner: 'primary' as const, accountType: 'other' as const, notes: '' },
    ];

    assert(
      !isTaxDeferredSource(sevenTypeSources[5]),
      'Annuity category is NOT forced into IRS RMD tax-deferred bucket'
    );

    const customTypeRates = {
      '401k': 0.07,
      ira: 0.065,
      roth: 0.08,
      brokerage: 0.055,
      cash: 0.025,
      annuity: 0.05,
      other: 0.04,
    };

    const baseRateCfg: PlannerConfig = {
      ...DEFAULT_CONFIG,
      scenario: {
        ...DEFAULT_CONFIG.scenario,
        birthDate: '1970-01-01',
        retDate: '2030-01-01', // age 60
        retSalary: 0,
        hasSpouse: false,
      },
      rates: {
        ...DEFAULT_CONFIG.rates,
        investRate: 0.06,
        useAccountTypeReturns: false,
        accountTypeReturnRates: customTypeRates,
        inflationRate: 0,
        medicalInflationRate: 0,
        filingStatus: 'single',
      },
      expenses: {
        ...DEFAULT_CONFIG.expenses,
        expDaily: 2000, // $24k/yr easily covered by $60k pension -> $0 withdrawals
        expMedPremium: 0,
        expMedOop: 0,
        hasMedicarePostExp: false,
      },
      majorExpenses: [],
      rothConversion: { ...DEFAULT_CONFIG.rothConversion!, enabled: false },
      acaOptimization: { ...DEFAULT_CONFIG.acaOptimization!, enabled: false },
      sources: sevenTypeSources,
      projectionYears: 10,
    };

    // 1. Toggle OFF: even with accountTypeReturnRates present, all 7 accounts grow at exact investRate (6%)
    const simOff = runSimulation(baseRateCfg, 'baseline');
    assertSimulationInvariants(baseRateCfg, 'baseline', simOff, 'acct-type-returns-off');
    for (const src of sevenTypeSources.filter(s => s.monthly === 'N')) {
      assertApprox(
        simOff.years[0].endBalanceBySource[src.id],
        106000,
        0.01,
        `Toggle OFF: ${src.id} grows at uniform baseline investRate (6%)`
      );
    }

    // 2. Toggle ON: each of the 7 account types grows at its exact configured rate in baseline
    const onRateCfg: PlannerConfig = {
      ...baseRateCfg,
      rates: {
        ...baseRateCfg.rates,
        useAccountTypeReturns: true,
        accountTypeReturnRates: customTypeRates,
      },
    };
    const simOn = runSimulation(onRateCfg, 'baseline');
    assertSimulationInvariants(onRateCfg, 'baseline', simOn, 'acct-type-returns-on');
    assertApprox(simOn.years[0].endBalanceBySource['rt-401k'], 107000, 0.01, 'Toggle ON: 401k grows at 7.0%');
    assertApprox(simOn.years[0].endBalanceBySource['rt-ira'], 106500, 0.01, 'Toggle ON: IRA grows at 6.5%');
    assertApprox(simOn.years[0].endBalanceBySource['rt-roth'], 108000, 0.01, 'Toggle ON: Roth grows at 8.0%');
    assertApprox(simOn.years[0].endBalanceBySource['rt-brok'], 105500, 0.01, 'Toggle ON: Brokerage grows at 5.5%');
    assertApprox(simOn.years[0].endBalanceBySource['rt-cash'], 102500, 0.01, 'Toggle ON: Cash grows at 2.5%');
    assertApprox(simOn.years[0].endBalanceBySource['rt-annuity'], 105000, 0.01, 'Toggle ON: Annuity grows at 5.0%');
    assertApprox(simOn.years[0].endBalanceBySource['rt-other'], 104000, 0.01, 'Toggle ON: Other grows at 4.0%');

    // 3. Stress preset (crash2008): Cash stays insulated at +2.5% while equity accounts drop (-37% + spread)
    const simCrash = runSimulation(onRateCfg, 'crash2008');
    assertSimulationInvariants(onRateCfg, 'crash2008', simCrash, 'acct-type-returns-crash2008');
    assertApprox(
      simCrash.years[0].endBalanceBySource['rt-cash'],
      102500,
      0.01,
      'crash2008 yr 0: Cash stays insulated at +2.5% instead of crashing -37%'
    );
    // 401k spread is +1% (7% - 6%), so -37% + 1% = -36% -> $64,000
    assertApprox(
      simCrash.years[0].endBalanceBySource['rt-401k'],
      64000,
      0.01,
      'crash2008 yr 0: 401k applies market crash (-37%) + relative spread (+1%) = -36%'
    );
    // Roth spread is +2% (8% - 6%), so -37% + 2% = -35% -> $65,000
    assertApprox(
      simCrash.years[0].endBalanceBySource['rt-roth'],
      65000,
      0.01,
      'crash2008 yr 0: Roth applies market crash (-37%) + relative spread (+2%) = -35%'
    );
    // Other spread is -2% (4% - 6%), so -37% - 2% = -39% -> $61,000
    assertApprox(
      simCrash.years[0].endBalanceBySource['rt-other'],
      61000,
      0.01,
      'crash2008 yr 0: Other applies market crash (-37%) + relative spread (-2%) = -39%'
    );

    // 4. Stress preset (earlyBear): Cash insulated at +2.5% across all 3 bear years
    const simBear = runSimulation(onRateCfg, 'earlyBear');
    assertSimulationInvariants(onRateCfg, 'earlyBear', simBear, 'acct-type-returns-earlyBear');
    assertApprox(
      simBear.years[2].endBalanceBySource['rt-cash'],
      100000 * Math.pow(1.025, 3),
      0.05,
      'earlyBear yrs 0-2: Cash compounds steadily at 2.5%/yr through 3-year bear market'
    );

    // 5. Full feature compatibility on ALL_ACCOUNT_TYPES_COUPLE (Monte Carlo, What-If, Roth, ACA)
    const fullAcctRateCfg: PlannerConfig = {
      ...ALL_ACCOUNT_TYPES_COUPLE,
      rates: {
        ...ALL_ACCOUNT_TYPES_COUPLE.rates,
        useAccountTypeReturns: true,
        accountTypeReturnRates: customTypeRates,
      },
    };
    const fullSim = runSimulation(fullAcctRateCfg, 'baseline');
    assertSimulationInvariants(fullAcctRateCfg, 'baseline', fullSim, 'all-acct-types-custom-returns');
    const mcCustom = runMonteCarloSimulation(fullAcctRateCfg, 0.12, 30, 'baseline', 'real');
    assert(
      mcCustom.years.length === fullAcctRateCfg.projectionYears && mcCustom.successProbability >= 0 && mcCustom.successProbability <= 100,
      'Monte Carlo succeeds with per-account-type returns enabled'
    );
    const wiCustom = runWhatIfComparisons(fullAcctRateCfg, 'baseline');
    assert(wiCustom.length === 6 && wiCustom.every(w => Number.isFinite(w.finalBalance)), 'What-If comparisons succeed with per-account-type returns');

    // 6. normalizeConfig round-trip, clamping, and unsafe key stripping
    const normRates = normalizeConfig({
      ...fullAcctRateCfg,
      rates: {
        ...fullAcctRateCfg.rates,
        useAccountTypeReturns: true,
        accountTypeReturnRates: {
          '401k': 0.0725,
          ira: 0.0625,
          roth: 0.085,
          brokerage: 0.055,
          cash: 0.03,
          annuity: 0.0525,
          other: 0.99, // out of bounds -> clamped to 0.5
          invalidType: 0.12, // stripped
        } as any,
      },
    });
    assert(
      normRates.rates.useAccountTypeReturns === true &&
        normRates.rates.accountTypeReturnRates?.['401k'] === 0.0725 &&
        normRates.rates.accountTypeReturnRates?.cash === 0.03 &&
        normRates.rates.accountTypeReturnRates?.annuity === 0.0525 &&
        normRates.rates.accountTypeReturnRates?.other === 0.5 &&
        (normRates.rates.accountTypeReturnRates as any)?.invalidType === undefined,
      'normalizeConfig preserves per-account-type returns, clamps outliers to [-50%, 50%], and strips unknown keys'
    );
  }

  console.log(`  [PASS] All targeted bug-fix regression assertions passed.`);
}

// -----------------------------------------------------------------------------
// SECTION 3: Exhaustive Cartesian Settings Permutation Matrix (2,160+ runs)
// -----------------------------------------------------------------------------
console.log('\n[3/6] Executing Exhaustive Settings Permutation Matrix...');
{
  const taxMethods = ['progressive', 'flat'] as const;
  const filingStatuses = ['mfj', 'single'] as const;
  const stressPresets: StressPreset[] = STRESS_PRESETS.map(p => p.id);
  const tdStrategies = [
    { label: 'tdOff', enabled: false, method: 'proportional' as const },
    { label: 'tdProp', enabled: true, method: 'proportional' as const },
    { label: 'tdEq', enabled: true, method: 'equal' as const },
  ];
  const rothModes = [
    { label: 'rothOff', enabled: false, pay: 'outsideBrokerage' as const },
    { label: 'rothOut', enabled: true, pay: 'outsideBrokerage' as const },
    { label: 'rothWh', enabled: true, pay: 'withhold' as const },
  ];
  const acaModes = [
    { label: 'acaOff', enabled: false, preset: 'fpl400' as AcaFplPreset, cashFirst: true, credit: true },
    { label: 'aca400Cash', enabled: true, preset: 'fpl400' as AcaFplPreset, cashFirst: true, credit: true },
    { label: 'aca250Roth', enabled: true, preset: 'fpl250' as AcaFplPreset, cashFirst: false, credit: false },
  ];
  const expenseModes = [false, true] as const;
  const capgainPcts = [0, 0.5] as const;

  let matrixCount = 0;
  for (const federalTaxMethod of taxMethods) {
    for (const filingStatus of filingStatuses) {
      const hasSpouse = filingStatus === 'mfj';
      const hSize: 1 | 2 = hasSpouse ? 2 : 1;
      for (const preset of stressPresets) {
        for (const td of tdStrategies) {
          for (const roth of rothModes) {
            for (const aca of acaModes) {
              for (const usePhaseExpenses of expenseModes) {
                for (const capgainPct of capgainPcts) {
                  const cfg: PlannerConfig = {
                    ...ALL_ACCOUNT_TYPES_COUPLE,
                    scenario: {
                      ...ALL_ACCOUNT_TYPES_COUPLE.scenario,
                      hasSpouse,
                    },
                    rates: {
                      ...ALL_ACCOUNT_TYPES_COUPLE.rates,
                      federalTaxMethod,
                      filingStatus,
                      capgainPct,
                    },
                    expenses: {
                      ...ALL_ACCOUNT_TYPES_COUPLE.expenses,
                      usePhaseExpenses,
                      phaseExpDaily: usePhaseExpenses
                        ? {
                            retirement: 6800,
                            earlyRetirement: 6500,
                            four01k: 6400,
                            ira: 6100,
                            socialSecurity: 5700,
                            medicare: 5300,
                            rmd: 4900,
                          }
                        : undefined,
                    },
                    taxDeferredStrategy: {
                      enabled: td.enabled,
                      method: td.method,
                    },
                    rothConversion: {
                      enabled: roth.enabled,
                      startAge: 60,
                      endAge: 72,
                      targetBracketRate: 0.22,
                      bracketRoomMaxIncome: hasSpouse ? 201050 : 100525,
                      annualCap: 50000,
                      taxPaymentMethod: roth.pay,
                    },
                    acaOptimization: {
                      enabled: aca.enabled,
                      preset: aca.preset,
                      householdSize: hSize,
                      customMagilimit: getAcaFplLimit(hSize, aca.preset, 55000),
                      targetMagilimit: getAcaFplLimit(hSize, aca.preset, 55000),
                      unsubsidizedAnnualPremium: hasSpouse ? 21600 : 13200,
                      endAge: 65,
                      prioritizeCashBeforeRoth: aca.cashFirst,
                      adjustMedicalExpensesWithSubsidy: aca.credit,
                      creditAccountId: aca.credit ? 'all-cash-joint' : '__none__',
                    },
                  };
                  const sim = runSimulation(cfg, preset);
                  assertSimulationInvariants(
                    cfg,
                    preset,
                    sim,
                    `matrix(${federalTaxMethod}|${filingStatus}|${preset}|${td.label}|${roth.label}|${aca.label}|phased=${usePhaseExpenses}|cg=${capgainPct})`
                  );
                  matrixCount++;
                }
              }
            }
          }
        }
      }
    }
  }
  passedChecks++;
  console.log(`  [PASS] ${matrixCount.toLocaleString()} Cartesian settings permutations passed ALL financial invariants!`);

  // Secondary sweep across all 7 named scenarios × 5 stress presets × 2 tax methods × 2 Medicare toggles
  let scenarioSweepCount = 0;
  for (const sc of ALL_TEST_SCENARIOS) {
    for (const preset of stressPresets) {
      for (const federalTaxMethod of taxMethods) {
        for (const hasMedicarePostExp of [true, false]) {
          const cfg: PlannerConfig = {
            ...sc.config,
            rates: { ...sc.config.rates, federalTaxMethod },
            expenses: { ...sc.config.expenses, hasMedicarePostExp },
          };
          const sim = runSimulation(cfg, preset);
          assertSimulationInvariants(cfg, preset, sim, `${sc.id}|${preset}|${federalTaxMethod}|medPost=${hasMedicarePostExp}`);
          scenarioSweepCount++;
        }
      }
    }
  }
  passedChecks++;
  console.log(`  [PASS] ${scenarioSweepCount} multi-scenario × stress × tax × Medicare runs passed ALL invariants!`);

  // All 5 ACA FPL presets × household sizes × creditAccountId options
  const acaPresets: AcaFplPreset[] = ['fpl200', 'fpl250', 'fpl300', 'fpl400', 'custom'];
  const creditIds = ['all-cash-joint', 'all-brok-joint', '__none__', 'non-existent-id', undefined];
  let acaPermCount = 0;
  for (const preset of acaPresets) {
    for (const hSize of [1, 2] as const) {
      for (const creditId of creditIds) {
        const target = getAcaFplLimit(hSize, preset, 58000);
        const cfg: PlannerConfig = {
          ...EARLY_FIRE_COUPLE,
          scenario: { ...EARLY_FIRE_COUPLE.scenario, hasSpouse: hSize === 2 },
          rates: { ...EARLY_FIRE_COUPLE.rates, filingStatus: hSize === 2 ? 'mfj' : 'single' },
          acaOptimization: {
            ...EARLY_FIRE_COUPLE.acaOptimization!,
            enabled: true,
            preset,
            householdSize: hSize,
            customMagilimit: 58000,
            targetMagilimit: target,
            adjustMedicalExpensesWithSubsidy: creditId !== '__none__',
            creditAccountId: creditId,
          },
        };
        const sim = runSimulation(cfg, 'baseline');
        assertSimulationInvariants(cfg, 'baseline', sim, `acaPerm(${preset}|h=${hSize}|cred=${creditId ?? 'default'})`);
        const resolved = resolveAcaCreditAccount(
          hSize === 2 ? cfg.sources : cfg.sources.filter(s => s.owner !== 'spouse'),
          cfg.acaOptimization
        );
        if (creditId === '__none__') {
          assert(resolved === null, 'resolveAcaCreditAccount returns null for __none__');
        } else {
          assert(resolved !== null, `resolveAcaCreditAccount resolves valid account for creditId=${creditId ?? 'default'}`);
        }
        acaPermCount++;
      }
    }
  }
  passedChecks++;
  console.log(`  [PASS] ${acaPermCount} ACA preset × householdSize × creditAccountId permutations passed!`);

  // Rate sensitivity grid (stateRate × medicalInflationRate × projectionYears × useAccountTypeReturns)
  let ratePermCount = 0;
  for (const stateRate of [0, 0.05, 0.10]) {
    for (const medicalInflationRate of [0, 0.045, 0.085]) {
      for (const projectionYears of [5, 25, 60]) {
        for (const useAccountTypeReturns of [false, true]) {
          const cfg: PlannerConfig = {
            ...ALL_ACCOUNT_TYPES_COUPLE,
            rates: {
              ...ALL_ACCOUNT_TYPES_COUPLE.rates,
              stateRate,
              medicalInflationRate,
              useAccountTypeReturns,
              ...(useAccountTypeReturns
                ? {
                    accountTypeReturnRates: {
                      '401k': 0.065,
                      ira: 0.06,
                      roth: 0.075,
                      brokerage: 0.055,
                      cash: 0.035,
                      annuity: 0.05,
                      other: 0.045,
                    },
                  }
                : {}),
            },
            projectionYears,
          };
          const sim = runSimulation(cfg, 'baseline');
          assertSimulationInvariants(
            cfg,
            'baseline',
            sim,
            `rates(st=${stateRate}|medInf=${medicalInflationRate}|yrs=${projectionYears}|acctRet=${useAccountTypeReturns})`
          );
          ratePermCount++;
        }
      }
    }
  }
  passedChecks++;
  console.log(`  [PASS] ${ratePermCount} stateRate × medicalInflationRate × horizon × per-account-return permutations passed!`);
}

// -----------------------------------------------------------------------------
// SECTION 4: Direct Federal Progressive Tax Engine Verification
// -----------------------------------------------------------------------------
console.log('\n[4/6] Verifying Progressive Federal Tax Engine (IRS Brackets, SS 0/50/85%, LTCG)...');
{
  // Zero income => zero tax
  const zeroTax = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 0,
    ssBenefits: 0,
    capitalGains: 0,
    filingStatus: 'mfj',
    primaryAge: 62,
    spouseAge: 60,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0.05,
  });
  assert(zeroTax.totalTax === 0 && zeroTax.taxableSS === 0, 'Zero income produces $0 tax');

  // Senior 65+ deduction increases standard deduction
  const under65 = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 80000,
    ssBenefits: 0,
    capitalGains: 0,
    filingStatus: 'mfj',
    primaryAge: 62,
    spouseAge: 62,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  const over65 = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 80000,
    ssBenefits: 0,
    capitalGains: 0,
    filingStatus: 'mfj',
    primaryAge: 66,
    spouseAge: 66,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  assert(
    over65.standardDeduction > under65.standardDeduction && over65.fedOrdinaryTax < under65.fedOrdinaryTax,
    'Age 65+ senior bonus increases standard deduction and reduces federal tax'
  );

  // Social Security provisional income tiers (0% vs 50% vs 85%)
  const ssLow = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 10000,
    ssBenefits: 30000,
    capitalGains: 0,
    filingStatus: 'mfj',
    primaryAge: 67,
    spouseAge: 67,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  const ssMid = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 25000,
    ssBenefits: 30000,
    capitalGains: 0,
    filingStatus: 'mfj',
    primaryAge: 67,
    spouseAge: 67,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  const ssHigh = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 150000,
    ssBenefits: 30000,
    capitalGains: 0,
    filingStatus: 'mfj',
    primaryAge: 67,
    spouseAge: 67,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  assert(ssLow.taxableSS === 0, `SS provisional income below $32k MFJ -> 0% taxable (got ${ssLow.taxableSS})`);
  assert(ssMid.taxableSS > 0 && ssMid.taxableSS < 30000 * 0.85, `SS mid tier partially taxable (got ${ssMid.taxableSS})`);
  assertApprox(ssHigh.taxableSS, 30000 * 0.85, 0.05, 'SS high tier capped at 85% taxable');

  // LTCG 0% -> 15% -> 20% stacking
  const ltcg0 = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 30000,
    ssBenefits: 0,
    capitalGains: 40000,
    filingStatus: 'mfj',
    primaryAge: 62,
    spouseAge: 62,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  const ltcg15 = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 150000,
    ssBenefits: 0,
    capitalGains: 50000,
    filingStatus: 'mfj',
    primaryAge: 62,
    spouseAge: 62,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  const ltcg20 = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 700000,
    ssBenefits: 0,
    capitalGains: 100000,
    filingStatus: 'mfj',
    primaryAge: 62,
    spouseAge: 62,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0,
  });
  assert(ltcg0.fedCapGainTax === 0, 'LTCG within 0% MFJ threshold incurs $0 federal cap gain tax');
  assertApprox(ltcg15.fedCapGainTax, 50000 * 0.15, 0.05, 'LTCG in 15% bracket taxed at 15%');
  assertApprox(ltcg20.fedCapGainTax, 100000 * 0.20, 0.05, 'LTCG above 20% MFJ threshold taxed at 20%');

  // Single vs MFJ monotonicity for identical income
  const singleRes = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 120000,
    ssBenefits: 0,
    capitalGains: 20000,
    filingStatus: 'single',
    primaryAge: 62,
    hasSpouse: false,
    cumInflation: 1,
    stateRate: 0.05,
  });
  const mfjRes = calculateProgressiveAnnualTaxes({
    ordinaryExclSS: 120000,
    ssBenefits: 0,
    capitalGains: 20000,
    filingStatus: 'mfj',
    primaryAge: 62,
    spouseAge: 62,
    hasSpouse: true,
    cumInflation: 1,
    stateRate: 0.05,
  });
  assert(singleRes.totalTax > mfjRes.totalTax, 'Single filer pays more federal tax than MFJ on identical income');
  console.log('  [PASS] Progressive federal tax engine passed all bracket, senior, SS, and LTCG checks.');
}

// -----------------------------------------------------------------------------
// SECTION 5: Simulators (Roth, ACA, What-If, Monte Carlo) Across All 7 Scenarios
// -----------------------------------------------------------------------------
console.log('\n[5/6] Verifying Roth, ACA, What-If & Monte Carlo Engines Across All 7 Scenarios...');
{
  for (const sc of ALL_TEST_SCENARIOS) {
    // 5a. compareRothConversion
    for (const payMethod of ['outsideBrokerage', 'withhold'] as const) {
      const rComp = compareRothConversion(
        sc.config,
        {
          enabled: true,
          startAge: 60,
          endAge: 72,
          targetBracketRate: 0.22,
          bracketRoomMaxIncome: sc.config.scenario.hasSpouse ? 201050 : 100525,
          annualCap: 50000,
          taxPaymentMethod: payMethod,
        },
        'baseline'
      );
      assert(Number.isFinite(rComp.totalConverted) && rComp.totalConverted >= 0, `${sc.id} Roth (${payMethod}) totalConverted valid`);
      assert(Number.isFinite(rComp.finalBalanceDifference), `${sc.id} Roth (${payMethod}) finalBalanceDifference finite`);
      assert(Number.isFinite(rComp.lifetimeTaxSavings), `${sc.id} Roth (${payMethod}) lifetimeTaxSavings finite`);
      assert(Number.isFinite(rComp.rmdLifetimeSavings), `${sc.id} Roth (${payMethod}) rmdLifetimeSavings finite`);
    }

    // 5b. compareAcaOptimization
    const aComp = compareAcaOptimization(
      sc.config,
      {
        ...(sc.config.acaOptimization || DEFAULT_CONFIG.acaOptimization!),
        enabled: true,
      },
      'baseline'
    );
    assert(
      Number.isFinite(aComp.totalSubsidiesSaved) && aComp.totalSubsidiesSaved >= 0,
      `${sc.id} ACA totalSubsidiesSaved valid`
    );
    assert(Number.isFinite(aComp.finalBalanceDifference), `${sc.id} ACA finalBalanceDifference finite`);

    // 5c. runWhatIfComparisons (baseline + crash2008)
    for (const preset of ['baseline', 'crash2008'] as StressPreset[]) {
      const whatIfs = runWhatIfComparisons(sc.config, preset);
      assert(whatIfs.length === 6, `${sc.id} What-If (${preset}) returns 6 strategies`);
      for (const w of whatIfs) {
        assert(
          Number.isFinite(w.finalBalance) &&
            Number.isFinite(w.totalTaxesPaid) &&
            Number.isFinite(w.peakRmd) &&
            Number.isFinite(w.maxSustainableAnnualExpense),
          `${sc.id} What-If ${w.id} (${preset}) outputs finite KPIs`
        );
      }
      // Verify stressed depletion scenario scales spending downward in maxSpending
      if (sc.id === 'stressed-depletion' && preset === 'baseline') {
        const baseW = whatIfs.find(w => w.id === 'baseline')!;
        const maxSpendW = whatIfs.find(w => w.id === 'maxSpending')!;
        assert(baseW.summary.fundsRunOutYear !== null, 'Stressed depletion baseline runs out within life horizon');
        assert(
          maxSpendW.maxSustainableAnnualExpense < baseW.maxSustainableAnnualExpense,
          'Stressed depletion What-If maxSpending scales spending downward to restore solvency'
        );
      }
    }

    // 5d. runMonteCarloSimulation (nominal & real)
    for (const dollarMode of ['nominal', 'real'] as const) {
      const mc = runMonteCarloSimulation(sc.config, 0.12, 40, 'baseline', dollarMode);
      assert(
        mc.years.length === sc.config.projectionYears &&
          mc.successProbability >= 0 &&
          mc.successProbability <= 100,
        `${sc.id} Monte Carlo (${dollarMode}) dimensions & success probability valid`
      );
      for (let i = 0; i < mc.years.length; i++) {
        assert(
          mc.p10[i] <= mc.p25[i] + 0.01 &&
            mc.p25[i] <= mc.p50[i] + 0.01 &&
            mc.p50[i] <= mc.p75[i] + 0.01 &&
            mc.p75[i] <= mc.p90[i] + 0.01,
          `${sc.id} Monte Carlo (${dollarMode}) yr=${i} percentiles monotonic`
        );
      }
    }
  }
  console.log(`  [PASS] All 7 scenarios passed Roth, ACA, What-If, and Monte Carlo checks.`);
}

// -----------------------------------------------------------------------------
// SECTION 6: Excel Export Verification (Nominal & Real)
// -----------------------------------------------------------------------------
console.log('\n[6/6] Verifying Excel Export across Multi-Account & Single Scenarios...');
{
  const origCwd = process.cwd();
  const tmpDir = '/tmp/rp-export-test';
  fs.mkdirSync(tmpDir, { recursive: true });
  process.chdir(tmpDir);
  try {
    const customReturnsExportCfg: PlannerConfig = {
      ...ALL_ACCOUNT_TYPES_COUPLE,
      rates: {
        ...ALL_ACCOUNT_TYPES_COUPLE.rates,
        useAccountTypeReturns: true,
        accountTypeReturnRates: {
          '401k': 0.065,
          ira: 0.06,
          roth: 0.075,
          brokerage: 0.055,
          cash: 0.035,
          annuity: 0.05,
          other: 0.045,
        },
      },
    };
    for (const sc of [ALL_ACCOUNT_TYPES_COUPLE, customReturnsExportCfg, SINGLE_HIGH_NET_WORTH_RMD, SWAPPED_MILESTONES_PHASED_EXPENSES]) {
      const sim = runSimulation(sc, 'baseline');
      for (const dollarMode of ['nominal', 'real'] as const) {
        exportToExcel(sc, sim, dollarMode);
      }
    }
    const generated = fs.readdirSync(tmpDir).filter(f => f.endsWith('.xlsx'));
    assert(generated.length >= 2, `Excel export created valid .xlsx workbooks (count=${generated.length})`);
    for (const f of generated) {
      const stat = fs.statSync(path.join(tmpDir, f));
      assert(stat.size > 5000, `Excel workbook ${f} is non-empty (${stat.size} bytes)`);
    }
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  [PASS] Excel export generated valid multi-sheet .xlsx workbooks in Nominal & Real modes.');
}

console.log('\n==============================================================================');
console.log(`  REGRESSION SUITE COMPLETE!`);
console.log(`  Total Simulations Verified: ${totalSimulationsRun.toLocaleString()}`);
console.log(`  Assertions Passed:          ${passedChecks.toLocaleString()}`);
console.log(`  Assertions Failed:          ${failedChecks}`);
console.log('==============================================================================');

if (failedChecks > 0) {
  process.exit(1);
}
