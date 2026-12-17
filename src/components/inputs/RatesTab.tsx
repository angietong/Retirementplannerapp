import React from 'react';
import { PlannerConfig, RateAssumptions } from '../../types';
import {
  IRS_ORDINARY_BRACKETS_2025,
  IRS_STANDARD_DEDUCTION_2025,
  IRS_LTCG_BRACKETS_2025,
  resolveFederalTaxMethod,
  resolveFilingStatus,
} from '../../utils/federalTax';
import { formatCurrency } from '../../utils/formatters';
import { NumericInput } from '../NumericInput';

interface RatesTabProps {
  config: PlannerConfig;
  onUpdateRates: <K extends keyof RateAssumptions>(key: K, value: RateAssumptions[K]) => void;
}

interface RateSliderRowProps {
  label: string;
  helper: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fallbackValue: number;
  onChange: (val: number) => void;
}

const RateSliderRow: React.FC<RateSliderRowProps> = ({
  label,
  helper,
  value,
  min,
  max,
  step,
  fallbackValue,
  onChange,
}) => {
  const pct = Number((value * 100).toFixed(2));
  return (
    <div className="space-y-2 pb-4 border-b border-slate-100 last:border-0 last:pb-0">
      <div className="flex items-center justify-between gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-800">{label}</label>
          <p className="text-xs text-slate-500 mt-0.5">{helper}</p>
        </div>
        <div className="w-28 shrink-0">
          <NumericInput
            suffix="%"
            step={step}
            min={min}
            max={max}
            displayScale={100}
            fallbackValue={fallbackValue}
            value={value}
            onChange={onChange}
            className="w-full min-h-[38px] text-right font-mono text-sm text-slate-900 border border-slate-300 rounded-lg pl-2.5 py-1.5 bg-white focus:border-emerald-600 focus:outline-none"
            ariaLabel={label}
          />
        </div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, pct))}
        onChange={e => onChange(parseFloat(e.target.value) / 100)}
        aria-label={`${label} slider`}
        className="w-full"
      />
    </div>
  );
};

export const RatesTab: React.FC<RatesTabProps> = ({ config, onUpdateRates }) => {
  const taxMethod = resolveFederalTaxMethod(config.rates);
  const filingStatus = resolveFilingStatus(config.rates, Boolean(config.scenario?.hasSpouse));
  const ordinaryTiers = IRS_ORDINARY_BRACKETS_2025[filingStatus];
  const stdDed = IRS_STANDARD_DEDUCTION_2025[filingStatus];
  const ltcgTiers = IRS_LTCG_BRACKETS_2025[filingStatus];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Investment & Inflation */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
        <div className="pb-3 border-b border-slate-100">
          <h3 className="text-sm font-bold text-slate-900">Growth &amp; Inflation Assumptions</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Drag sliders to watch sustainability and ending portfolio respond live above.
          </p>
        </div>

        <RateSliderRow
          label="Annual Investment Return"
          helper="Expected annual portfolio growth rate (nominal)"
          value={config.rates.investRate}
          min={0}
          max={14}
          step={0.25}
          fallbackValue={0.06}
          onChange={val => onUpdateRates('investRate', val)}
        />

        <RateSliderRow
          label="General Living Inflation (CPI)"
          helper="Applies to living costs, major expenses, and annual IRS tax bracket indexing"
          value={config.rates.inflationRate}
          min={0}
          max={10}
          step={0.25}
          fallbackValue={0.025}
          onChange={val => onUpdateRates('inflationRate', val)}
        />

        <RateSliderRow
          label="Healthcare / Medical Inflation"
          helper="Decoupled escalation rate for pre-Medicare and Medicare health costs"
          value={config.rates.medicalInflationRate ?? 0.045}
          min={0}
          max={12}
          step={0.25}
          fallbackValue={0.045}
          onChange={val => onUpdateRates('medicalInflationRate', val)}
        />
      </div>

      {/* Tax Calculation & Rates */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
        <div className="pb-3 border-b border-slate-100">
          <h3 className="text-sm font-bold text-slate-900">Federal &amp; State Tax Calculation</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Choose IRS progressive federal tax brackets or a simplified flat effective rate.
          </p>
        </div>

        {/* Method Segmented Control */}
        <div className="space-y-3 pb-4 border-b border-slate-100">
          <label className="block text-xs font-semibold text-slate-800">
            Federal Tax Calculation Method
          </label>
          <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-lg">
            <button
              type="button"
              onClick={() => onUpdateRates('federalTaxMethod', 'progressive')}
              className={`px-3 py-2 min-h-[38px] rounded-md text-xs font-semibold transition-colors ${
                taxMethod === 'progressive'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              IRS Progressive Brackets
            </button>
            <button
              type="button"
              onClick={() => onUpdateRates('federalTaxMethod', 'flat')}
              className={`px-3 py-2 min-h-[38px] rounded-md text-xs font-semibold transition-colors ${
                taxMethod === 'flat'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Flat Effective Rate
            </button>
          </div>

          {taxMethod === 'progressive' && (
            <div className="pt-2 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-800">
                    Federal Filing Status
                  </label>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sets standard deduction, ordinary brackets, LTCG tiers, and SS thresholds
                  </p>
                </div>
                <div className="inline-flex bg-slate-100 p-1 rounded-lg shrink-0">
                  <button
                    type="button"
                    onClick={() => onUpdateRates('filingStatus', 'mfj')}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                      filingStatus === 'mfj'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Married Joint
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateRates('filingStatus', 'single')}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                      filingStatus === 'single'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Single
                  </button>
                </div>
              </div>

              {/* 2025 IRS Reference Summary */}
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3.5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">
                    2025 IRS Schedule ({filingStatus === 'mfj' ? 'Married Filing Jointly' : 'Single'})
                  </span>
                  <span className="text-[11px] text-slate-500">Indexed annually by CPI</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-600">
                  <div className="bg-white rounded-md border border-slate-200/80 px-2.5 py-1.5">
                    <span className="text-slate-500">Standard Deduction: </span>
                    <span className="font-mono font-semibold text-slate-900">
                      {formatCurrency(stdDed.base)}
                    </span>
                    <span className="text-slate-500">
                      {' '}
                      (+{formatCurrency(stdDed.age65AddonPerPerson)}/person age 65+)
                    </span>
                  </div>
                  <div className="bg-white rounded-md border border-slate-200/80 px-2.5 py-1.5">
                    <span className="text-slate-500">LTCG 0% / 15% / 20%: </span>
                    <span className="font-mono font-semibold text-slate-900">
                      ≤{formatCurrency(ltcgTiers[0].upTo)} / ≤{formatCurrency(ltcgTiers[1].upTo)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] font-mono tabular-nums">
                  {ordinaryTiers.map((tier, idx) => {
                    const prev = idx === 0 ? 0 : ordinaryTiers[idx - 1].upTo;
                    const rangeLabel = Number.isFinite(tier.upTo)
                      ? `≤${Math.round(tier.upTo / 1000)}k`
                      : `>${Math.round(prev / 1000)}k`;
                    return (
                      <div
                        key={tier.rate}
                        className="flex items-center justify-between bg-white rounded border border-slate-200/70 px-2 py-1"
                      >
                        <span className="font-semibold text-emerald-700">
                          {Math.round(tier.rate * 100)}%
                        </span>
                        <span className="text-slate-600">{rangeLabel}</span>
                      </div>
                    );
                  })}
                </div>

                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Applies IRS standard deduction (with age 65+ add-on), tiered ordinary brackets, IRC §86 Social Security provisional-income taxability (0%–85%), and stacked long-term capital gains brackets.
                </p>
              </div>
            </div>
          )}
        </div>

        {taxMethod === 'flat' && (
          <RateSliderRow
            label="Federal Ordinary Tax Bracket (Flat)"
            helper="Flat effective federal rate applied to all taxable ordinary income"
            value={config.rates.fedBracket}
            min={0}
            max={40}
            step={1}
            fallbackValue={0.22}
            onChange={val => onUpdateRates('fedBracket', val)}
          />
        )}

        <RateSliderRow
          label="State Income Tax Rate"
          helper="Set to 0% if retiring in a no-income-tax state (Social Security excluded in progressive mode)"
          value={config.rates.stateRate}
          min={0}
          max={15}
          step={0.5}
          fallbackValue={0.05}
          onChange={val => onUpdateRates('stateRate', val)}
        />

        {taxMethod === 'flat' && (
          <RateSliderRow
            label="Long-Term Capital Gains Tax Rate (Flat)"
            helper="Flat federal tax rate applied to realized investment gains from brokerage sales"
            value={config.rates.capgainRate}
            min={0}
            max={30}
            step={1}
            fallbackValue={0.15}
            onChange={val => onUpdateRates('capgainRate', val)}
          />
        )}

        <RateSliderRow
          label="Capital Gain Share of Brokerage Sales"
          helper="Percentage of brokerage withdrawal treated as taxable gain vs. cost basis"
          value={config.rates.capgainPct}
          min={0}
          max={100}
          step={5}
          fallbackValue={0.6}
          onChange={val => onUpdateRates('capgainPct', val)}
        />
      </div>
    </div>
  );
};
