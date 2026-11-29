import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Brain,
  Shield,
  Layers,
  RefreshCw,
  CheckCircle,
  AlertTriangle,
} from 'lucide-react';
import { fetchSkillAudit, normalizeSkillAudit } from '../api.js';

const STAGES = [
  {
    step: '01',
    name: 'Frontmatter & trigger',
    desc: 'Lean agentskills.io metadata (<150 tokens) matches experiment graduation, kill-switch rollback, and drift audits.',
  },
  {
    step: '02',
    name: 'On-demand references',
    desc: 'Loads references/cli-patterns.md and safety-checklist.md only when executing Flagsmith CLI workflows.',
  },
  {
    step: '03',
    name: 'Deterministic scripts',
    desc: 'Runs Python scripts with --json --jq filtering and blocks Flagsmith mutations unless --approve is provided.',
  },
];

const FALLBACK_AUDIT = normalizeSkillAudit([
  {
    operation: 'flag_list',
    command: 'flagsmith flag list --json --jq "[.[] | {name: .feature, enabled: .enabled}]"',
    raw: { bytes: 24800, tokens_char_div4: 6200 },
    filtered: { bytes: 1120, tokens_char_div4: 280 },
    reduction: { tokens_char_div4_reduction_pct: 95.5 },
  },
  {
    operation: 'segment_blast_radius',
    command: 'flagsmith flag list --feature rate_limiter_v2 --json --jq "{segments: [.[]?]}"',
    raw: { bytes: 8400, tokens_char_div4: 2100 },
    filtered: { bytes: 440, tokens_char_div4: 110 },
    reduction: { tokens_char_div4_reduction_pct: 94.8 },
  },
  {
    operation: 'experiment_results',
    command: 'flagsmith experiment results --id 1 --json --jq "{variants: [.results[]?]}"',
    raw: { bytes: 6400, tokens_char_div4: 1600 },
    filtered: { bytes: 380, tokens_char_div4: 95 },
    reduction: { tokens_char_div4_reduction_pct: 94.1 },
  },
  {
    operation: 'identity_eval',
    command: 'flagsmith evaluate --identity user_42 --json --jq "[.flags | to_entries[] | {name: .key, value: .value.value}]"',
    raw: { bytes: 5200, tokens_char_div4: 1300 },
    filtered: { bytes: 360, tokens_char_div4: 90 },
    reduction: { tokens_char_div4_reduction_pct: 93.1 },
  },
]);

export default function SkillAuditView() {
  const [audit, setAudit] = useState(null);
  const [loading, setLoading] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runAudit = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchSkillAudit();
      if (!mountedRef.current) return;
      if (data) {
        setAudit(data);
        return;
      }
    } catch {
      // Fallback below
    } finally {
      if (mountedRef.current) setLoading(false);
    }
    if (mountedRef.current) {
      setAudit({ ...FALLBACK_AUDIT, source: 'offline-fixture' });
    }
  }, []);

  useEffect(() => {
    runAudit();
  }, [runAudit]);

  return (
    <div className="space-y-6 max-w-5xl">
      {/* 3-stage agentskills.io architecture */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Layers size={16} strokeWidth={1.5} className="text-[#94A3B8] shrink-0" />
          <h2 className="text-sm font-medium text-[#CBD5E1]">
            <span className="font-mono text-[#16A34A] break-all">
              skills/flagsmith-release-autopilot
            </span>{' '}
            progressive disclosure
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {STAGES.map((stage) => (
            <div key={stage.step} className="card p-4 space-y-2">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-[#1A1E2F] text-xs font-mono tabular-nums text-[#16A34A]">
                  {stage.step}
                </span>
                <span className="text-sm font-medium text-[#F8FAFC]">{stage.name}</span>
              </div>
              <p className="text-xs text-[#94A3B8] leading-relaxed">{stage.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Token efficiency audit */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Brain size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
            <h2 className="text-sm font-medium text-[#CBD5E1]">Token efficiency audit</h2>
          </div>

          <button
            type="button"
            onClick={runAudit}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[#16A34A] text-[#020617] hover:bg-[#22C55E] transition-colors disabled:opacity-50"
          >
            <RefreshCw size={13} strokeWidth={1.5} />
            {loading ? 'Running audit...' : 'Run Token Efficiency Audit'}
          </button>
        </div>

        {audit && (
          <div className="card p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center gap-3 text-xs text-[#94A3B8]">
              <span className="font-mono text-[#CBD5E1]">{audit.skill}</span>
              <span className="text-[rgba(148,163,184,0.3)]" aria-hidden="true">|</span>
              <span className="font-mono tabular-nums">v{audit.version}</span>
              <span className="text-[rgba(148,163,184,0.3)]" aria-hidden="true">|</span>
              <span className="font-mono">{audit.source}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)]">
                <span className="block text-xs text-[#94A3B8] mb-1">Raw Flagsmith JSON</span>
                <span className="block text-lg font-mono font-semibold tabular-nums text-[#F8FAFC]">
                  {audit.tokenComparison.rawJson.tokens.toLocaleString()} tokens
                </span>
                <span className="block text-xs text-[#94A3B8] font-mono tabular-nums">
                  {audit.tokenComparison.rawJson.bytes.toLocaleString()} bytes
                </span>
              </div>

              <div className="p-3.5 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)]">
                <span className="block text-xs text-[#94A3B8] mb-1">With --json --jq</span>
                <span className="block text-lg font-mono font-semibold tabular-nums text-[#16A34A]">
                  {audit.tokenComparison.jqFiltered.tokens.toLocaleString()} tokens
                </span>
                <span className="block text-xs text-[#94A3B8] font-mono tabular-nums">
                  {audit.tokenComparison.jqFiltered.bytes.toLocaleString()} bytes
                </span>
              </div>

              <div className="p-3.5 rounded-lg bg-[#16A34A]/10 border border-[#16A34A]/20">
                <span className="block text-xs text-[#CBD5E1] mb-1">Context reduction</span>
                <span className="block text-lg font-mono font-semibold tabular-nums text-[#16A34A]">
                  {audit.tokenComparison.reduction.toFixed(1)}%
                </span>
                <span className="block text-xs text-[#16A34A]">fewer tokens consumed</span>
              </div>
            </div>

            {audit.operations?.length > 0 && (
              <div className="overflow-x-auto border border-[rgba(148,163,184,0.14)] rounded-lg">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[rgba(148,163,184,0.14)] bg-[#1A1E2F]/50">
                      <th className="text-left px-3 py-2 text-[#94A3B8] font-medium">Operation</th>
                      <th className="text-right px-3 py-2 text-[#94A3B8] font-medium">Raw tokens</th>
                      <th className="text-right px-3 py-2 text-[#94A3B8] font-medium">--jq tokens</th>
                      <th className="text-right px-3 py-2 text-[#94A3B8] font-medium">Reduction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.operations.map((op) => (
                      <tr
                        key={op.operation}
                        className="border-b border-[rgba(148,163,184,0.14)] last:border-b-0"
                      >
                        <td className="px-3 py-2 font-mono text-[#F8FAFC]">{op.operation}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#94A3B8]">
                          {op.rawTokens.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#16A34A]">
                          {op.filteredTokens.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#16A34A]">
                          {op.reductionPct.toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* SkillSpector security check summary */}
      {audit?.security && (() => {
        const sec = audit.security;
        const isVerified = sec.status === 'verified';
        const isUnavailable =
          sec.status === 'unavailable' ||
          sec.status === 'skipped' ||
          sec.status === 'timeout' ||
          !sec.status;
        const hasMedium = (sec.medium || 0) > 0;
        const hasHighOrCritical = (sec.critical || 0) > 0 || (sec.high || 0) > 0;

        let railClass = 'status-rail--caution';
        if (isVerified && sec.passed && !hasMedium) {
          railClass = 'status-rail--active';
        } else if (hasHighOrCritical || (!sec.passed && !isUnavailable)) {
          railClass = 'status-rail--incident';
        } else {
          railClass = 'status-rail--caution';
        }

        let statusBadgeText = 'Scan unavailable / skipped';
        if (isVerified && sec.passed) {
          statusBadgeText = 'Zero critical or high risks';
        } else if (sec.status === 'skipped') {
          statusBadgeText = 'Scan skipped';
        } else if (sec.status === 'timeout') {
          statusBadgeText = 'Scan timed out';
        } else if (sec.status === 'unavailable') {
          statusBadgeText = 'Scan unavailable';
        } else if (hasHighOrCritical) {
          statusBadgeText = 'Critical/high findings detected';
        } else if (hasMedium) {
          statusBadgeText = 'Medium findings require caution';
        } else {
          statusBadgeText = 'Findings detected';
        }

        return (
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Shield size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
              <h2 className="text-sm font-medium text-[#CBD5E1]">SkillSpector security scan</h2>
            </div>

            <div className={`card p-4 space-y-3 status-rail ${railClass} pl-5`}>
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    isVerified && sec.passed
                      ? 'text-[#16A34A]'
                      : hasHighOrCritical
                      ? 'text-[#F87171]'
                      : 'text-[#D97706]'
                  }`}
                >
                  {isVerified && sec.passed ? (
                    <CheckCircle size={14} strokeWidth={1.5} />
                  ) : (
                    <AlertTriangle size={14} strokeWidth={1.5} />
                  )}
                  {statusBadgeText}
                </span>

                <span className="text-[#94A3B8] font-mono tabular-nums">
                  Critical:{' '}
                  <span className={sec.critical > 0 ? 'text-[#F87171]' : 'text-[#16A34A]'}>
                    {sec.critical ?? '—'}
                  </span>
                </span>
                <span className="text-[#94A3B8] font-mono tabular-nums">
                  High:{' '}
                  <span className={sec.high > 0 ? 'text-[#F87171]' : 'text-[#16A34A]'}>
                    {sec.high ?? '—'}
                  </span>
                </span>
                <span className="text-[#94A3B8] font-mono tabular-nums">
                  Medium:{' '}
                  <span className={sec.medium > 0 ? 'text-[#D97706]' : 'text-[#16A34A]'}>
                    {sec.medium ?? '—'}
                  </span>
                </span>
                <span className="text-[#94A3B8] font-mono tabular-nums">
                  Low: <span className="text-[#CBD5E1]">{sec.low ?? '—'}</span>
                </span>
              </div>

              {sec.findings?.length > 0 && (
                <div className="space-y-1.5">
                  {sec.findings.map((f, i) => (
                    <div
                      key={i}
                      className="flex items-start gap-2.5 px-3 py-2 rounded-lg bg-[#1A1E2F] text-xs"
                    >
                      <span
                        className={`shrink-0 px-1.5 py-0.5 rounded font-mono ${
                          f.severity === 'critical' || f.severity === 'high'
                            ? 'bg-[#DC2626]/10 text-[#F87171]'
                            : f.severity === 'medium'
                            ? 'bg-[#D97706]/10 text-[#D97706]'
                            : 'bg-[#94A3B8]/10 text-[#CBD5E1]'
                        }`}
                      >
                        {f.severity}
                      </span>
                      <div>
                        <span className="font-mono text-[#F8FAFC]">{f.rule}</span>
                        <span className="text-[#94A3B8] ml-2">{f.message}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        );
      })()}
    </div>
  );
}
