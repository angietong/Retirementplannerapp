import React, { useMemo, useState } from 'react';
import {
  Plus,
  Trash2,
  Car,
  Home,
  Plane,
  Heart,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  AlertTriangle,
  RotateCcw,
  Percent,
} from 'lucide-react';
import { PlannerConfig, MajorExpense, MajorExpenseFundingAllocation, IncomeSource } from '../../types';
import { formatCurrency } from '../../utils/formatters';
import { NumericInput } from '../NumericInput';

interface MajorExpensesTabProps {
  config: PlannerConfig;
  onAddMajorExpense: (sample?: Partial<MajorExpense>) => void;
  onRemoveMajorExpense: (id: string) => void;
  onUpdateMajorExpense: (id: string, updates: Partial<MajorExpense>) => void;
}

const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  '401k': '401(k)',
  ira: 'IRA',
  roth: 'Roth',
  brokerage: 'Brokerage',
  cash: 'Cash',
  other: 'Other',
};

function getEffectiveStartAge(source: IncomeSource, config: PlannerConfig): number {
  const four01kAge = config.milestones.four01kAge ?? config.milestones.retireAcctAge ?? 55;
  const iraAge = config.milestones.iraAge ?? config.milestones.retireAcctAge ?? 60;
  const spFour01kAge = config.milestones.spouseFour01kAge ?? four01kAge;
  const spIraAge = config.milestones.spouseIraAge ?? iraAge;
  const isSpouse = source.owner === 'spouse';

  if (source.accountType === '401k') return Math.max(source.startAge || 0, isSpouse ? spFour01kAge : four01kAge);
  if (source.accountType === 'ira') return Math.max(source.startAge || 0, isSpouse ? spIraAge : iraAge);
  return source.startAge || 0;
}

export const MajorExpensesTab: React.FC<MajorExpensesTabProps> = ({
  config,
  onAddMajorExpense,
  onRemoveMajorExpense,
  onUpdateMajorExpense,
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const majorExpenses = config.majorExpenses || [];
  const totalBase = majorExpenses.reduce((sum, m) => sum + (m.amount || 0), 0);
  const hasSpouse = Boolean(config.scenario?.hasSpouse);

  const eligibleAccounts = useMemo(() => {
    return config.sources
      .filter(s => s.monthly === 'N' && (hasSpouse || s.owner !== 'spouse'))
      .sort((a, b) => a.priority - b.priority);
  }, [config.sources, hasSpouse]);

  const accountMap = useMemo(() => {
    return new Map(eligibleAccounts.map(s => [s.id, s]));
  }, [eligibleAccounts]);

  const getValidAllocations = (exp: MajorExpense): MajorExpenseFundingAllocation[] => {
    if (!exp.fundingSources || exp.fundingSources.length === 0) return [];
    return exp.fundingSources.filter(a => accountMap.has(a.sourceId));
  };

  const toggleSourceForExpense = (exp: MajorExpense, sourceId: string) => {
    const current = getValidAllocations(exp);
    const exists = current.some(a => a.sourceId === sourceId);

    if (exists) {
      const next = current.filter(a => a.sourceId !== sourceId);
      onUpdateMajorExpense(exp.id, {
        fundingSources: next.length > 0 ? next : undefined,
      });
    } else {
      const currentSum = current.reduce((sum, a) => sum + (a.percentage || 0), 0);
      const suggestedPct = current.length === 0 ? 100 : Math.max(0, Math.round((100 - currentSum) * 10) / 10);
      onUpdateMajorExpense(exp.id, {
        fundingSources: [...current, { sourceId, percentage: suggestedPct }],
      });
    }
  };

  const updateAllocationPct = (exp: MajorExpense, sourceId: string, pct: number) => {
    const clamped = Math.min(100, Math.max(0, pct));
    const current = getValidAllocations(exp);
    const next = current.map(a => (a.sourceId === sourceId ? { ...a, percentage: clamped } : a));
    onUpdateMajorExpense(exp.id, { fundingSources: next });
  };

  const splitEvenly = (exp: MajorExpense) => {
    const current = getValidAllocations(exp);
    if (current.length === 0) return;
    const basePct = Math.floor((100 / current.length) * 10) / 10;
    const next = current.map((a, idx) => {
      if (idx === current.length - 1) {
        const prevSum = basePct * (current.length - 1);
        return { ...a, percentage: Math.round((100 - prevSum) * 10) / 10 };
      }
      return { ...a, percentage: basePct };
    });
    onUpdateMajorExpense(exp.id, { fundingSources: next });
  };

  const normalizeTo100 = (exp: MajorExpense) => {
    const current = getValidAllocations(exp);
    const total = current.reduce((sum, a) => sum + (a.percentage || 0), 0);
    if (total <= 0) {
      splitEvenly(exp);
      return;
    }
    let running = 0;
    const next = current.map((a, idx) => {
      if (idx === current.length - 1) {
        return { ...a, percentage: Math.max(0, Math.round((100 - running) * 10) / 10) };
      }
      const scaled = Math.round(((a.percentage / total) * 100) * 10) / 10;
      running += scaled;
      return { ...a, percentage: scaled };
    });
    onUpdateMajorExpense(exp.id, { fundingSources: next });
  };

  const renderFundingSummary = (exp: MajorExpense) => {
    const allocs = getValidAllocations(exp).filter(a => a.percentage > 0);
    if (allocs.length === 0) {
      return {
        label: 'Default order',
        tone: 'default' as const,
      };
    }
    const totalPct = Math.round(allocs.reduce((s, a) => s + a.percentage, 0) * 10) / 10;
    const hasLocked = allocs.some(a => {
      const acct = accountMap.get(a.sourceId);
      return acct ? getEffectiveStartAge(acct, config) > exp.age : false;
    });

    if (allocs.length === 1) {
      const acct = accountMap.get(allocs[0].sourceId);
      const shortName = acct?.name || '1 account';
      return {
        label: `${shortName} (${totalPct}%)`,
        tone: Math.abs(totalPct - 100) > 0.05 || hasLocked ? ('warn' as const) : ('custom' as const),
      };
    }
    return {
      label: `${allocs.length} accounts · ${totalPct}%`,
      tone: Math.abs(totalPct - 100) > 0.05 || hasLocked ? ('warn' as const) : ('custom' as const),
    };
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
      <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-slate-900">
              Scheduled Major One-Time Expenses ({majorExpenses.length}/10)
            </h3>
            {majorExpenses.length > 0 && (
              <>
                <span className="text-xs text-slate-400">·</span>
                <span className="text-xs font-semibold text-slate-700 font-mono tabular-nums">
                  {formatCurrency(totalBase)} total
                </span>
              </>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Budget for vehicles, home renovations, travel, or care reserves at specific ages. Optionally assign exact accounts and % splits per expense.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onAddMajorExpense()}
          disabled={majorExpenses.length >= 10}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Add Major Expense
        </button>
      </div>

      {/* Quick Presets Bar */}
      <div className="px-4 sm:px-5 py-3 bg-slate-50/70 border-b border-slate-200 flex items-center gap-2 flex-wrap">
        <span className="text-xs font-medium text-slate-500 mr-1">Quick add:</span>
        {[
          { icon: Home, label: 'Home Remodel ($45k @ 65)', sample: { name: 'Home Renovation / Roof', age: 65, amount: 45000, inflationAdjusted: true, notes: 'Kitchen remodel & roof replacement' } },
          { icon: Car, label: 'Vehicle ($35k @ 70)', sample: { name: 'New Vehicle Purchase', age: 70, amount: 35000, inflationAdjusted: true, notes: 'Replacement vehicle' } },
          { icon: Plane, label: 'Milestone Trip ($20k @ 68)', sample: { name: 'Milestone Anniversary Trip', age: 68, amount: 20000, inflationAdjusted: true, notes: 'Extended travel' } },
          { icon: Heart, label: 'LTC Buffer ($60k @ 80)', sample: { name: 'Long-Term Care Buffer', age: 80, amount: 60000, inflationAdjusted: true, notes: 'Care reserve' } },
        ].map(preset => {
          const Icon = preset.icon;
          return (
            <button
              key={preset.label}
              type="button"
              onClick={() => onAddMajorExpense(preset.sample)}
              disabled={majorExpenses.length >= 10}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors disabled:opacity-40"
            >
              <Icon className="w-3.5 h-3.5 text-slate-500" />
              {preset.label}
            </button>
          );
        })}
      </div>

      {majorExpenses.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200 text-[11px]">
                <th className="py-3 px-4 min-w-[180px]">Expense Name</th>
                <th className="py-3 px-3 w-24 text-center">Age</th>
                <th className="py-3 px-3 w-36 text-right">Amount</th>
                <th className="py-3 px-3 w-40">Inflation</th>
                <th className="py-3 px-3 min-w-[190px]">Funding Source</th>
                <th className="py-3 px-3 min-w-[140px]">Notes</th>
                <th className="py-3 px-3 w-12"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {majorExpenses.map(exp => {
                const isExpanded = expandedId === exp.id;
                const summary = renderFundingSummary(exp);
                const validAllocs = getValidAllocations(exp);
                const allocById = new Map(validAllocs.map(a => [a.sourceId, a.percentage]));
                const totalAllocatedPct = Math.round(validAllocs.reduce((sum, a) => sum + (a.percentage || 0), 0) * 10) / 10;
                const remainingAutoPct = Math.max(0, Math.round((100 - totalAllocatedPct) * 10) / 10);

                return (
                  <React.Fragment key={exp.id}>
                    <tr className={isExpanded ? 'bg-slate-50/80' : 'hover:bg-slate-50/70'}>
                      <td className="py-2.5 px-4">
                        <input
                          type="text"
                          value={exp.name}
                          placeholder="e.g. Home Remodel"
                          onChange={e => onUpdateMajorExpense(exp.id, { name: e.target.value })}
                          className="w-full min-h-[38px] font-medium text-slate-900 border border-slate-200 hover:border-slate-300 focus:border-emerald-600 focus:outline-none rounded-lg px-2.5 py-1.5 text-[13px] bg-white"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <NumericInput
                          min={45}
                          max={110}
                          integer
                          fallbackValue={65}
                          value={exp.age}
                          onChange={val => onUpdateMajorExpense(exp.id, { age: val })}
                          className="w-full min-h-[38px] text-center font-mono text-[13px] text-slate-900 border border-slate-200 hover:border-slate-300 focus:border-emerald-600 focus:outline-none rounded-lg px-2 py-1.5 bg-white"
                          ariaLabel={`${exp.name} target age`}
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <NumericInput
                          prefix="$"
                          formatWithCommas
                          step={1000}
                          min={0}
                          fallbackValue={0}
                          value={exp.amount}
                          onChange={val => onUpdateMajorExpense(exp.id, { amount: val })}
                          className="w-full min-h-[38px] text-right font-mono text-[13px] text-slate-900 border border-slate-200 hover:border-slate-300 focus:border-emerald-600 focus:outline-none rounded-lg pr-2.5 py-1.5 bg-white"
                          ariaLabel={`${exp.name} amount`}
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <select
                          value={exp.inflationAdjusted !== false ? 'yes' : 'no'}
                          onChange={e => onUpdateMajorExpense(exp.id, { inflationAdjusted: e.target.value === 'yes' })}
                          className="w-full min-h-[38px] border border-slate-200 hover:border-slate-300 focus:border-emerald-600 focus:outline-none rounded-lg px-2.5 py-1.5 text-[13px] text-slate-800 bg-white"
                        >
                          <option value="yes">Today&apos;s $ + CPI</option>
                          <option value="no">Fixed Future $</option>
                        </select>
                      </td>
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : exp.id)}
                          aria-expanded={isExpanded}
                          className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                            summary.tone === 'custom'
                              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900 hover:bg-emerald-50'
                              : summary.tone === 'warn'
                              ? 'bg-amber-50/80 border-amber-300 text-amber-900 hover:bg-amber-50'
                              : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0 opacity-75" />
                            <span className="truncate">{summary.label}</span>
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5 shrink-0 opacity-70" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
                          )}
                        </button>
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="text"
                          value={exp.notes || ''}
                          placeholder="Optional details"
                          onChange={e => onUpdateMajorExpense(exp.id, { notes: e.target.value })}
                          className="w-full min-h-[38px] text-slate-600 border border-slate-200 hover:border-slate-300 focus:border-emerald-600 focus:outline-none rounded-lg px-2.5 py-1.5 text-[13px] bg-white"
                        />
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            if (expandedId === exp.id) setExpandedId(null);
                            onRemoveMajorExpense(exp.id);
                          }}
                          aria-label={`Remove ${exp.name}`}
                          className="p-2 min-w-[36px] min-h-[36px] text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors flex items-center justify-center mx-auto"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-slate-50/90">
                        <td colSpan={7} className="px-4 py-4 border-t border-slate-200/80">
                          <div className="bg-white rounded-lg border border-slate-200 p-4 space-y-3.5">
                            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100">
                              <div>
                                <div className="text-xs font-bold text-slate-900">
                                  Funding Accounts for &ldquo;{exp.name || 'Major Expense'}&rdquo; ({formatCurrency(exp.amount)} at age {exp.age})
                                </div>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  Select specific depleting accounts and the % to withdraw from each. If selected accounts run out of funds, any remaining shortfall draws from accessible tax-free accounts in priority order first before falling back to your default withdrawal order.
                                </p>
                              </div>

                              <div className="flex items-center gap-2 flex-wrap shrink-0">
                                {validAllocs.length >= 2 && (
                                  <button
                                    type="button"
                                    onClick={() => splitEvenly(exp)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                                  >
                                    <Percent className="w-3 h-3" />
                                    Split Evenly
                                  </button>
                                )}
                                {validAllocs.length > 0 && Math.abs(totalAllocatedPct - 100) > 0.05 && totalAllocatedPct > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => normalizeTo100(exp)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md transition-colors"
                                  >
                                    Normalize to 100%
                                  </button>
                                )}
                                {validAllocs.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => onUpdateMajorExpense(exp.id, { fundingSources: undefined })}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-100 border border-slate-200 rounded-md transition-colors"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    Use Default Order
                                  </button>
                                )}
                              </div>
                            </div>

                            {eligibleAccounts.length === 0 ? (
                              <p className="text-xs text-slate-500 py-2">
                                No depleting accounts configured yet. Add accounts in the Accounts &amp; Income section first.
                              </p>
                            ) : (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                {eligibleAccounts.map(acct => {
                                  const isSelected = allocById.has(acct.id);
                                  const pct = allocById.get(acct.id) ?? 0;
                                  const estDollarShare = ((exp.amount || 0) * pct) / 100;
                                  const effectiveStartAge = getEffectiveStartAge(acct, config);
                                  const isAgeLocked = isSelected && pct > 0 && effectiveStartAge > exp.age;
                                  const typeLabel = ACCOUNT_TYPE_LABELS[acct.accountType || 'other'] || 'Other';

                                  return (
                                    <div
                                      key={acct.id}
                                      className={`rounded-lg border p-2.5 transition-colors ${
                                        isSelected
                                          ? isAgeLocked
                                            ? 'border-amber-300 bg-amber-50/40'
                                            : 'border-emerald-300 bg-emerald-50/40'
                                          : 'border-slate-200 bg-white hover:border-slate-300'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                                          <input
                                            type="checkbox"
                                            checked={isSelected}
                                            onChange={() => toggleSourceForExpense(exp, acct.id)}
                                            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer shrink-0"
                                          />
                                          <div className="min-w-0">
                                            <div className="text-xs font-semibold text-slate-900 truncate">
                                              {acct.name}
                                            </div>
                                            <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                                              {typeLabel} · {acct.taxType} · Bal {formatCurrency(acct.balance)}
                                            </div>
                                          </div>
                                        </label>

                                        {isSelected && (
                                          <div className="flex items-center gap-2 shrink-0">
                                            <div className="w-24">
                                              <NumericInput
                                                min={0}
                                                max={100}
                                                step={5}
                                                suffix="%"
                                                fallbackValue={0}
                                                value={pct}
                                                onChange={val => updateAllocationPct(exp, acct.id, val)}
                                                className="w-full min-h-[34px] text-right font-mono text-xs font-semibold text-slate-900 border border-slate-300 focus:border-emerald-600 focus:outline-none rounded-md pl-2 pr-6 py-1 bg-white"
                                                ariaLabel={`${acct.name} percentage for ${exp.name}`}
                                              />
                                            </div>
                                            <span className="text-[11px] font-mono tabular-nums text-slate-600 w-16 text-right">
                                              {formatCurrency(estDollarShare)}
                                            </span>
                                          </div>
                                        )}
                                      </div>

                                      {isAgeLocked && (
                                        <div className="mt-1.5 pl-6 flex items-center gap-1.5 text-[11px] text-amber-800">
                                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                          <span>
                                            Accessible at age {effectiveStartAge} — before age {effectiveStartAge}, this share falls back to default order.
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* Allocation Total Status Footer */}
                            <div className="pt-2.5 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11px]">
                              {validAllocs.length === 0 ? (
                                <span className="text-slate-500">
                                  Using your <strong className="text-slate-700">default withdrawal priority</strong> (no custom accounts selected).
                                </span>
                              ) : Math.abs(totalAllocatedPct - 100) <= 0.05 ? (
                                <span className="text-emerald-800 font-medium">
                                  Total allocated: <strong className="font-mono">100%</strong> ({formatCurrency(exp.amount)} base dollars designated across {validAllocs.filter(a => a.percentage > 0).length} {validAllocs.filter(a => a.percentage > 0).length === 1 ? 'account' : 'accounts'}).
                                </span>
                              ) : totalAllocatedPct < 100 ? (
                                <span className="text-amber-800 font-medium">
                                  Total allocated: <strong className="font-mono">{totalAllocatedPct}%</strong> — remaining <strong className="font-mono">{remainingAutoPct}%</strong> will withdraw using your default withdrawal order.
                                </span>
                              ) : (
                                <span className="text-rose-700 font-medium">
                                  Total allocated: <strong className="font-mono">{totalAllocatedPct}%</strong> (exceeds 100%) — shares will be scaled proportionally to 100%, or click &ldquo;Normalize to 100%&rdquo;.
                                </span>
                              )}

                              <button
                                type="button"
                                onClick={() => setExpandedId(null)}
                                className="text-xs font-semibold text-slate-600 hover:text-slate-900 self-end sm:self-auto"
                              >
                                Done
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-10 text-center">
          <p className="text-sm font-semibold text-slate-700">No major one-time expenses scheduled</p>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            Use the quick-add templates above or click &ldquo;Add Major Expense&rdquo; to include milestone purchases in your cash flow model.
          </p>
        </div>
      )}
    </div>
  );
};
