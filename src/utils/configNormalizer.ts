import { DEFAULT_CONFIG } from '../defaultData';
import { PlannerConfig, SavedScenario, PhaseKey, AccountType } from '../types';
import { buildDefaultPhaseExpenses, buildDefaultAccountTypeReturns, ACCOUNT_TYPE_ORDER } from '../engine';

function stripUnsafeKeys<T extends Record<string, unknown>>(obj: unknown): Partial<T> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    result[key] = value;
  }
  return result as Partial<T>;
}

export function normalizeConfig(parsed: unknown): PlannerConfig {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return DEFAULT_CONFIG;
  }

  const safeRoot = stripUnsafeKeys<Record<string, any>>(parsed);
  const safeScenario = stripUnsafeKeys<Record<string, any>>(safeRoot.scenario);
  const safeMilestones = stripUnsafeKeys<Record<string, any>>(safeRoot.milestones);
  const safeRates = stripUnsafeKeys<Record<string, any>>(safeRoot.rates);
  const safeExpenses = stripUnsafeKeys<Record<string, any>>(safeRoot.expenses);
  const safeRoth = stripUnsafeKeys<Record<string, any>>(safeRoot.rothConversion);
  const safeTaxDeferred = stripUnsafeKeys<Record<string, any>>(safeRoot.taxDeferredStrategy);
  const safeAca = stripUnsafeKeys<Record<string, any>>(safeRoot.acaOptimization);

  return {
    ...DEFAULT_CONFIG,
    projectionYears:
      typeof safeRoot.projectionYears === 'number' && Number.isFinite(safeRoot.projectionYears)
        ? Math.min(80, Math.max(5, Math.round(safeRoot.projectionYears)))
        : DEFAULT_CONFIG.projectionYears,
    scenario: {
      ...DEFAULT_CONFIG.scenario,
      ...safeScenario,
    },
    milestones: {
      ...DEFAULT_CONFIG.milestones,
      ...safeMilestones,
      rmdAge: Number(safeMilestones.rmdAge) || DEFAULT_CONFIG.milestones.rmdAge,
      medicareAge: Number(safeMilestones.medicareAge) || DEFAULT_CONFIG.milestones.medicareAge,
    },
    rates: (() => {
      const baseInvestRate =
        typeof safeRates.investRate === 'number' && Number.isFinite(safeRates.investRate)
          ? Math.max(-0.5, Math.min(0.5, safeRates.investRate))
          : DEFAULT_CONFIG.rates.investRate;
      const useAccountTypeReturns = Boolean(safeRates.useAccountTypeReturns);
      const rawAcctRateMap = stripUnsafeKeys<Record<string, unknown>>(safeRates.accountTypeReturnRates);
      const validAcctTypes = new Set<string>(ACCOUNT_TYPE_ORDER);
      const sanitizedAcctPartial: Partial<Record<AccountType, number>> = {};
      for (const [k, v] of Object.entries(rawAcctRateMap)) {
        if (!validAcctTypes.has(k)) continue;
        const num = Number(v);
        if (Number.isFinite(num)) {
          sanitizedAcctPartial[k as AccountType] = Math.max(-0.5, Math.min(0.5, num));
        }
      }
      const hasRawAcctEntries = Object.keys(sanitizedAcctPartial).length > 0;
      return {
        ...DEFAULT_CONFIG.rates,
        ...safeRates,
        investRate: baseInvestRate,
        useAccountTypeReturns,
        ...(useAccountTypeReturns || hasRawAcctEntries
          ? { accountTypeReturnRates: buildDefaultAccountTypeReturns(baseInvestRate, sanitizedAcctPartial) }
          : { accountTypeReturnRates: undefined }),
        federalTaxMethod:
          safeRates.federalTaxMethod === 'flat' || safeRates.federalTaxMethod === 'progressive'
            ? safeRates.federalTaxMethod
            : DEFAULT_CONFIG.rates.federalTaxMethod,
        filingStatus:
          safeRates.filingStatus === 'single' || safeRates.filingStatus === 'mfj'
            ? safeRates.filingStatus
            : (safeScenario.hasSpouse === false ? 'single' : 'mfj'),
      };
    })(),
    expenses: (() => {
      const baseExpDaily =
        typeof safeExpenses.expDaily === 'number' && Number.isFinite(safeExpenses.expDaily) && safeExpenses.expDaily >= 0
          ? safeExpenses.expDaily
          : DEFAULT_CONFIG.expenses.expDaily;
      const usePhaseExpenses = Boolean(safeExpenses.usePhaseExpenses);
      const rawPhaseMap = stripUnsafeKeys<Record<string, unknown>>(safeExpenses.phaseExpDaily);
      const hasRawPhaseEntries = Object.keys(rawPhaseMap).length > 0;
      const sanitizedPhasePartial: Partial<Record<PhaseKey, number>> = {};
      for (const [k, v] of Object.entries(rawPhaseMap)) {
        const num = Number(v);
        if (Number.isFinite(num) && num >= 0) {
          sanitizedPhasePartial[k as PhaseKey] = num;
        }
      }
      return {
        ...DEFAULT_CONFIG.expenses,
        ...safeExpenses,
        expDaily: baseExpDaily,
        usePhaseExpenses,
        ...(usePhaseExpenses || hasRawPhaseEntries
          ? { phaseExpDaily: buildDefaultPhaseExpenses(baseExpDaily, sanitizedPhasePartial) }
          : { phaseExpDaily: undefined }),
      };
    })(),
    majorExpenses: Array.isArray(safeRoot.majorExpenses)
      ? safeRoot.majorExpenses.map((item: unknown, idx: number) => {
          const safeItem = stripUnsafeKeys<Record<string, any>>(item);
          let fundingSources: { sourceId: string; percentage: number }[] | undefined;
          if (Array.isArray(safeItem.fundingSources) && safeItem.fundingSources.length > 0) {
            const mergedBySource = new Map<string, number>();
            for (const rawAlloc of safeItem.fundingSources) {
              const safeAlloc = stripUnsafeKeys<Record<string, any>>(rawAlloc);
              const sourceId = typeof safeAlloc.sourceId === 'string' ? safeAlloc.sourceId.trim() : '';
              const rawPct = Number(safeAlloc.percentage);
              if (!sourceId || !Number.isFinite(rawPct) || rawPct < 0) continue;
              const clampedPct = Math.min(100, Math.max(0, rawPct));
              mergedBySource.set(sourceId, Math.min(100, (mergedBySource.get(sourceId) || 0) + clampedPct));
            }
            if (mergedBySource.size > 0) {
              fundingSources = Array.from(mergedBySource.entries()).map(([sourceId, percentage]) => ({
                sourceId,
                percentage,
              }));
            }
          }
          return {
            id: typeof safeItem.id === 'string' && safeItem.id ? safeItem.id : `major-${idx + 1}`,
            name: typeof safeItem.name === 'string' ? safeItem.name : 'Major Expense',
            age: Number.isFinite(Number(safeItem.age)) ? Number(safeItem.age) : 65,
            amount: Number.isFinite(Number(safeItem.amount)) ? Math.max(0, Number(safeItem.amount)) : 0,
            inflationAdjusted: Boolean(safeItem.inflationAdjusted),
            notes: typeof safeItem.notes === 'string' ? safeItem.notes : '',
            ...(fundingSources ? { fundingSources } : {}),
          };
        })
      : DEFAULT_CONFIG.majorExpenses,
    rothConversion: {
      ...DEFAULT_CONFIG.rothConversion!,
      ...safeRoth,
    },
    taxDeferredStrategy: {
      ...DEFAULT_CONFIG.taxDeferredStrategy!,
      ...safeTaxDeferred,
    },
    acaOptimization: {
      ...DEFAULT_CONFIG.acaOptimization!,
      ...safeAca,
      adjustMedicalExpensesWithSubsidy:
        safeAca.creditAccountId !== undefined
          ? Boolean(safeAca.adjustMedicalExpensesWithSubsidy)
          : true,
      creditAccountId:
        typeof safeAca.creditAccountId === 'string'
          ? safeAca.creditAccountId
          : DEFAULT_CONFIG.acaOptimization?.creditAccountId,
    },
    sources:
      Array.isArray(safeRoot.sources) && safeRoot.sources.length > 0
        ? safeRoot.sources.map((s: unknown, idx: number) => {
            const safeSource = stripUnsafeKeys<Record<string, any>>(s);
            const validAccountTypes = new Set(['401k', 'ira', 'roth', 'brokerage', 'cash', 'other']);
            const validTaxTypes = new Set(['Income', 'Capital Gain', 'N/a']);
            const validOwners = new Set(['primary', 'spouse', 'joint']);
            const monthly: 'Y' | 'N' = safeSource.monthly === 'Y' ? 'Y' : 'N';
            const balance =
              typeof safeSource.balance === 'number' && Number.isFinite(safeSource.balance)
                ? Math.max(0, safeSource.balance)
                : 0;
            const priority =
              typeof safeSource.priority === 'number' && Number.isFinite(safeSource.priority)
                ? safeSource.priority
                : idx + 1;
            const annualPayment =
              typeof safeSource.annualPayment === 'number' && Number.isFinite(safeSource.annualPayment)
                ? Math.max(0, safeSource.annualPayment)
                : 0;
            const startAge =
              typeof safeSource.startAge === 'number' && Number.isFinite(safeSource.startAge)
                ? safeSource.startAge
                : 0;
            const accountType =
              typeof safeSource.accountType === 'string' && validAccountTypes.has(safeSource.accountType)
                ? (safeSource.accountType as '401k' | 'ira' | 'roth' | 'brokerage' | 'cash' | 'other')
                : undefined;

            return {
              id: typeof safeSource.id === 'string' && safeSource.id ? safeSource.id : `src-${idx + 1}`,
              name: typeof safeSource.name === 'string' && safeSource.name.trim() ? safeSource.name : `Account ${idx + 1}`,
              balance,
              priority,
              monthly,
              taxType:
                typeof safeSource.taxType === 'string' && validTaxTypes.has(safeSource.taxType)
                  ? (safeSource.taxType as 'Income' | 'Capital Gain' | 'N/a')
                  : 'Income',
              annualPayment,
              startAge,
              notes: typeof safeSource.notes === 'string' ? safeSource.notes : '',
              owner:
                typeof safeSource.owner === 'string' && validOwners.has(safeSource.owner)
                  ? (safeSource.owner as 'primary' | 'spouse' | 'joint')
                  : 'primary',
              ...(accountType ? { accountType } : {}),
            };
          })
        : DEFAULT_CONFIG.sources,
  };
}

export function normalizeSavedScenarios(raw: unknown): SavedScenario[] {
  if (!Array.isArray(raw)) return [];
  const valid: SavedScenario[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = stripUnsafeKeys<Record<string, any>>(raw[i]);
    if (!item.config || typeof item.config !== 'object') continue;
    valid.push({
      id: typeof item.id === 'string' && item.id ? item.id : `scen-${Date.now()}-${i}`,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `Saved Plan ${i + 1}`,
      savedAt: typeof item.savedAt === 'string' ? item.savedAt : new Date().toISOString(),
      config: normalizeConfig(item.config),
    });
  }
  return valid;
}
