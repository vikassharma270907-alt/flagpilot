import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  ShieldCheck,
  Search,
  AlertTriangle,
  Check,
  X,
  Clock,
  GitBranch,
  Terminal,
  ShieldAlert,
} from 'lucide-react';
import {
  fetchApprovals,
  fetchAuditLog,
  runAgentAnalysis,
  submitApprovalDecision,
} from '../api.js';

function normalizeProposal(p) {
  if (!p) return null;
  const status = String(p.status || 'PENDING').toUpperCase();
  const action = p.action || p.type || 'graduate_experiment';
  const analysis = p.analysis || {};
  const meta = p.metadata || {};
  const dataSource = meta.dataSource || p.dataSource || (meta.previewOnly || p.previewOnly ? 'simulated' : 'live');
  const previewOnly = Boolean(meta.previewOnly || p.previewOnly || dataSource !== 'live');

  return {
    id: p.id,
    action,
    status,
    diagnostic:
      analysis.summary ||
      p.diagnostic ||
      (action === 'graduate_experiment'
        ? 'Bayesian safety check passed. Ready to graduate winning variant to production.'
        : 'Incident trace correlated with active feature flag.'),
    command: p.command,
    rollbackCommand: p.rollbackCommand,
    blastRadius: meta.blastRadius || p.blastRadius || {
      dev: 'Development environment verified',
      prod: 'Production rollout pending human approval',
    },
    codeLocations: meta.codeLocations || analysis.codeLocations || p.codeLocations || [],
    removalDiff:
      meta.removalDiff ||
      analysis.removalDiff ||
      p.removalDiff ||
      meta.diffPreview ||
      analysis.diffPreview ||
      null,
    githubIssueMarkdown:
      meta.githubIssueMarkdown ||
      analysis.githubIssueMarkdown ||
      p.githubIssueMarkdown ||
      meta.issueMarkdown ||
      analysis.issueMarkdown ||
      null,
    reviewer: p.reviewer || null,
    reviewerReason: p.reviewerReason || null,
    dataSource,
    previewOnly,
    metadata: meta,
    createdAt: p.createdAt,
    decidedAt: p.decidedAt,
    executedAt: p.executedAt,
  };
}

function buildAuditEntries(proposals) {
  const entries = [];
  for (const p of proposals) {
    if (p.createdAt) {
      entries.push({
        id: p.id,
        event: 'PROPOSAL_CREATED',
        action: p.action,
        actor: 'flagpilot-agent',
        timestamp: p.createdAt,
      });
    }
    if (p.decidedAt) {
      entries.push({
        id: p.id,
        event: p.status === 'REJECTED' ? 'PROPOSAL_REJECTED' : 'PROPOSAL_APPROVED',
        action: p.action,
        actor: p.reviewer || 'operator',
        reason: p.reviewerReason,
        timestamp: p.decidedAt,
      });
    }
    if (p.executedAt) {
      entries.push({
        id: p.id,
        event: p.status === 'FAILED' ? 'PROPOSAL_FAILED' : 'PROPOSAL_EXECUTED',
        action: p.action,
        actor: p.reviewer || 'operator',
        timestamp: p.executedAt,
      });
    }
  }
  return entries.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
}

function formatAuditTime(timestamp) {
  if (!timestamp) return '—';
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleTimeString();
}

export default function ApprovalConsole({ prefill, onClearPrefill }) {
  const [traceInput, setTraceInput] = useState('checkout_retry timeout');
  const [reviewer, setReviewer] = useState('release-lead');
  const [rejectReasons, setRejectReasons] = useState({});
  const [loadingWorkflow, setLoadingWorkflow] = useState(null);
  const [decidingId, setDecidingId] = useState(null);
  const [blockedBanner, setBlockedBanner] = useState(null);
  const [error, setError] = useState(null);
  const [approvals, setApprovals] = useState([]);
  const [auditLog, setAuditLog] = useState([]);

  const mountedRef = useRef(true);
  const mutationEpochRef = useRef(0);
  const processedPrefillRef = useRef(null);
  const analyzeRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadQueue = useCallback(async () => {
    const startEpoch = mutationEpochRef.current;
    try {
      const [list, audit] = await Promise.all([
        fetchApprovals(),
        fetchAuditLog().catch(() => null),
      ]);
      if (!mountedRef.current) return;
      const normalized = list.map(normalizeProposal).filter(Boolean).reverse();

      setApprovals((prev) => {
        if (mutationEpochRef.current === startEpoch) return normalized;
        const mergedMap = new Map(prev.map((item) => [item.id, item]));
        for (const item of normalized) {
          if (!mergedMap.has(item.id)) {
            mergedMap.set(item.id, item);
          }
        }
        return Array.from(mergedMap.values());
      });

      if (mutationEpochRef.current === startEpoch) {
        if (Array.isArray(audit) && audit.length > 0) {
          setAuditLog(
            audit
              .map((entry) => ({
                id: entry.proposalId || entry.id,
                event: entry.event,
                action: entry.action,
                actor: entry.reviewer || entry.actor || 'flagpilot-agent',
                reason: entry.reason || null,
                timestamp: entry.timestamp,
              }))
              .reverse()
          );
        } else {
          setAuditLog(buildAuditEntries(normalized));
        }
      }
    } catch {
      // Backend offline — keep local session queue
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const handleAnalyze = useCallback(
    async (workflow, metricsPayload = null) => {
      mutationEpochRef.current += 1;
      setLoadingWorkflow(workflow);
      setBlockedBanner(null);
      setError(null);

      const body =
        workflow === 'graduate_experiment'
          ? {
              workflow: 'graduate_experiment',
              experiment: 'onboarding_experience_mode',
              ...(metricsPayload ? { metrics: metricsPayload } : {}),
            }
          : {
              workflow: 'incident_killswitch',
              errorTrace: traceInput || 'checkout_retry timeout',
              routeOrKeyword: traceInput || 'checkout_retry',
            };

      try {
        const data = await runAgentAnalysis(body);
        if (!mountedRef.current) return;

        if (data?.blockedBySafetyGate) {
          setBlockedBanner({
            reason:
              data.reason ||
              data.analysis?.summary ||
              'Bayesian credible interval crosses zero or win probability is below 95%. Graduation refused.',
            metrics: data.analysis || metricsPayload || null,
          });
          return;
        }

        if (data?.matched === false) {
          setError(
            data.message ||
              `No matching feature flag found for error trace "${traceInput}". No proposal enqueued.`
          );
          return;
        }

        if (data?.proposal || data?.approval) {
          const norm = normalizeProposal({
            ...(data.proposal || {}),
            ...(data.approval || {}),
            analysis: data.analysis || data.proposal?.analysis,
          });
          setApprovals((prev) => [norm, ...prev.filter((x) => x.id !== norm.id)]);
          await loadQueue();
        } else if (data?.error) {
          setError(data.error);
        }
      } catch (err) {
        if (!mountedRef.current) return;

        if (
          workflow === 'graduate_experiment' &&
          metricsPayload &&
          (metricsPayload.crossesZero || metricsPayload.winProb < 0.95)
        ) {
          setBlockedBanner({
            reason: `Bayesian safety gate blocked graduation: win probability is ${(
              metricsPayload.winProb * 100
            ).toFixed(1)}% and 95% credible interval crosses zero.`,
            metrics: metricsPayload,
          });
          return;
        }

        setError(
          `Agent analysis unavailable (${err.message || 'backend unreachable'}). Offline proposal fabrication disabled — no proposal enqueued.`
        );
      } finally {
        if (mountedRef.current) setLoadingWorkflow(null);
      }
    },
    [traceInput, loadQueue]
  );

  analyzeRef.current = handleAnalyze;

  // Trigger prefilled workflow exactly once per unique prefill (safe under React 19 StrictMode)
  useEffect(() => {
    if (!prefill?.workflow) return;
    const prefillKey = prefill.requestId || prefill;
    if (processedPrefillRef.current === prefillKey) return;
    processedPrefillRef.current = prefillKey;

    analyzeRef.current?.(prefill.workflow, prefill.metrics || null);
    onClearPrefill?.();
  }, [prefill, onClearPrefill]);

  const handleDecision = useCallback(
    async (id, decision) => {
      if (decidingId) return;
      setError(null);
      const activeReviewer = reviewer.trim();
      if (!activeReviewer) {
        setError('Reviewer identity is required before submitting an approval decision.');
        return;
      }

      setDecidingId(id);
      mutationEpochRef.current += 1;
      const reason = rejectReasons[id] || '';

      try {
        await submitApprovalDecision(id, {
          decision,
          reviewer: activeReviewer,
          ...(reason ? { reason } : {}),
        });
        await loadQueue();
      } catch (err) {
        setError(
          `Decision submission failed for ${id}: ${err.message || 'network error'}. Proposal remains in current status.`
        );
      } finally {
        if (mountedRef.current) setDecidingId(null);
      }
    },
    [decidingId, rejectReasons, reviewer, loadQueue]
  );

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Action Launchers */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="card p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <ShieldCheck size={16} strokeWidth={1.5} className="text-[#16A34A] shrink-0" />
              <h2 className="text-sm font-medium text-[#F8FAFC]">
                Analyze experiment graduation
              </h2>
            </div>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Evaluates Bayesian win probability and 95% credible intervals. Refuses to enqueue
              rollout if interval crosses zero.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() => handleAnalyze('graduate_experiment')}
              disabled={loadingWorkflow !== null}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-semibold bg-[#16A34A] text-[#020617] hover:bg-[#22C55E] transition-colors disabled:opacity-50"
            >
              <ShieldCheck size={14} strokeWidth={1.5} />
              {loadingWorkflow === 'graduate_experiment'
                ? 'Analyzing experiment...'
                : 'Analyze Experiment Graduation'}
            </button>
          </div>
        </div>

        <div className="card @container/incident p-4 sm:p-5 space-y-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} strokeWidth={1.5} className="text-[#F87171] shrink-0" />
              <h2 className="text-sm font-medium text-[#F8FAFC]">Run incident kill-switch</h2>
            </div>
            <p className="text-xs text-[#94A3B8]">
              Correlates error trace against git commits and Flagsmith feature states without
              mutating until approved.
            </p>
          </div>

          <div className="flex flex-col @sm/incident:flex-row gap-2">
            <input
              type="text"
              value={traceInput}
              onChange={(e) => setTraceInput(e.target.value)}
              aria-label="Error trace or keyword"
              placeholder="checkout_retry timeout"
              className="flex-1 min-w-0 px-3 py-1.5 rounded-md bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#F8FAFC] placeholder:text-[#94A3B8]/60"
            />
            <button
              type="button"
              onClick={() => handleAnalyze('incident_killswitch')}
              disabled={loadingWorkflow !== null}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium bg-[#DC2626] text-white hover:bg-[#B91C1C] transition-colors disabled:opacity-50 shrink-0"
            >
              <Search size={14} strokeWidth={1.5} />
              {loadingWorkflow === 'incident_killswitch'
                ? 'Tracing...'
                : 'Run Incident Kill-Switch'}
            </button>
          </div>
        </div>
      </div>

      {/* Safety Gate Blocked Notice */}
      {blockedBanner && (
        <div className="card p-4 status-rail status-rail--caution pl-5 space-y-2" role="alert">
          <div className="flex items-center gap-2 text-xs font-medium text-[#D97706]">
            <ShieldAlert size={16} strokeWidth={1.5} className="shrink-0" />
            <span>Safety gate blocked rollout proposal</span>
          </div>
          <p className="text-xs text-[#CBD5E1] leading-relaxed">{blockedBanner.reason}</p>
        </div>
      )}

      {error && (
        <div className="px-3 py-2 rounded-lg bg-[#D97706]/10 text-xs text-[#D97706]" role="status">
          {error}
        </div>
      )}

      {/* Reviewer bar & Pending Human Approval Queue */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Clock size={16} strokeWidth={1.5} className="text-[#94A3B8]" />
            <h3 className="text-sm font-medium text-[#CBD5E1]">Human approval queue</h3>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              ({approvals.length})
            </span>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="reviewer-input" className="text-[#94A3B8]">
              Reviewer
            </label>
            <input
              id="reviewer-input"
              type="text"
              value={reviewer}
              onChange={(e) => setReviewer(e.target.value)}
              className="w-36 px-2.5 py-1 rounded-md bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#F8FAFC]"
            />
          </div>
        </div>

        {approvals.length === 0 ? (
          <div className="card p-6 text-center text-xs text-[#94A3B8]">
            No proposals queued yet. Run experiment graduation or incident kill-switch analysis to
            generate a reviewable Flagsmith change plan.
          </div>
        ) : (
          <div className="space-y-3">
            {approvals.map((approval) => {
              const isPending = approval.status === 'PENDING';
              const isSuccess =
                approval.status === 'APPROVED' || approval.status === 'EXECUTED';
              const railClass = isPending
                ? 'status-rail--caution'
                : isSuccess
                ? 'status-rail--active'
                : 'status-rail--incident';

              return (
                <div key={approval.id} className={`card p-4 sm:p-5 space-y-4 status-rail ${railClass} pl-5`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-xs px-2 py-0.5 rounded font-medium ${
                          approval.action === 'graduate_experiment'
                            ? 'bg-[#16A34A]/10 text-[#16A34A]'
                            : 'bg-[#DC2626]/10 text-[#F87171]'
                        }`}
                      >
                        {approval.action === 'graduate_experiment'
                          ? 'Experiment graduation'
                          : 'Incident kill-switch'}
                      </span>
                      <span
                        className={`text-xs px-2 py-0.5 rounded font-mono ${
                          isPending
                            ? 'bg-[#D97706]/10 text-[#D97706]'
                            : isSuccess
                            ? 'bg-[#16A34A]/10 text-[#16A34A]'
                            : 'bg-[#DC2626]/10 text-[#F87171]'
                        }`}
                      >
                        {approval.status}
                      </span>
                      {approval.previewOnly || approval.dataSource !== 'live' ? (
                        <span className="text-xs px-2 py-0.5 rounded font-mono bg-[#D97706]/10 text-[#D97706] border border-[#D97706]/20">
                          Preview simulation
                        </span>
                      ) : (
                        <span className="text-xs px-2 py-0.5 rounded font-mono bg-[#16A34A]/10 text-[#16A34A] border border-[#16A34A]/20">
                          Live warehouse evidence
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-[#94A3B8] font-mono tabular-nums break-all">
                      {approval.id}
                    </span>
                  </div>

                  <p className="text-xs text-[#CBD5E1] leading-relaxed">{approval.diagnostic}</p>

                  {/* CLI Commands */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Terminal size={14} strokeWidth={1.5} className="text-[#94A3B8] shrink-0" />
                      <span className="text-[#94A3B8] shrink-0">Execute:</span>
                      <kbd>{approval.command}</kbd>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <GitBranch size={14} strokeWidth={1.5} className="text-[#94A3B8] shrink-0" />
                      <span className="text-[#94A3B8] shrink-0">Rollback:</span>
                      <kbd>{approval.rollbackCommand}</kbd>
                    </div>
                  </div>

                  {/* Blast radius */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)]">
                      <span className="text-[#94A3B8]">Dev blast radius</span>
                      <p className="text-[#CBD5E1] mt-1">{approval.blastRadius.dev}</p>
                    </div>
                    <div className="p-3 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)]">
                      <span className="text-[#94A3B8]">Prod blast radius</span>
                      <p className="text-[#CBD5E1] mt-1">{approval.blastRadius.prod}</p>
                    </div>
                  </div>

                  {/* Code locations */}
                  {approval.codeLocations?.length > 0 && (
                    <div className="text-xs text-[#94A3B8] break-words">
                      <span>Impacted call sites: </span>
                      <span className="font-mono text-[#CBD5E1]">
                        {approval.codeLocations.join(', ')}
                      </span>
                    </div>
                  )}

                  {/* Removal diff or incident issue preview */}
                  {approval.removalDiff && (
                    <div className="space-y-1">
                      <span className="text-xs text-[#94A3B8]">Proposed flag cleanup diff</span>
                      <pre className="p-3 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#CBD5E1] overflow-x-auto whitespace-pre-wrap">
                        {approval.removalDiff}
                      </pre>
                    </div>
                  )}

                  {approval.githubIssueMarkdown && (
                    <div className="space-y-1">
                      <span className="text-xs text-[#94A3B8]">Incident follow-up issue draft</span>
                      <pre className="p-3 rounded-lg bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs font-mono text-[#CBD5E1] overflow-x-auto whitespace-pre-wrap">
                        {approval.githubIssueMarkdown}
                      </pre>
                    </div>
                  )}

                  {isPending && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={decidingId === approval.id}
                        onClick={() => handleDecision(approval.id, 'approve')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#16A34A] text-[#020617] hover:bg-[#22C55E] transition-colors disabled:opacity-50"
                      >
                        <Check size={14} strokeWidth={1.5} />
                        {decidingId === approval.id ? 'Executing...' : 'Approve & Execute'}
                      </button>

                      <input
                        type="text"
                        aria-label="Rejection reason"
                        value={rejectReasons[approval.id] || ''}
                        onChange={(e) =>
                          setRejectReasons((r) => ({ ...r, [approval.id]: e.target.value }))
                        }
                        placeholder="Rejection reason (optional)"
                        className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-md bg-[#1A1E2F] border border-[rgba(148,163,184,0.14)] text-xs text-[#CBD5E1] placeholder:text-[#94A3B8]/60"
                      />

                      <button
                        type="button"
                        disabled={decidingId === approval.id}
                        onClick={() => handleDecision(approval.id, 'reject')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[#1A1E2F] text-[#F87171] border border-[rgba(148,163,184,0.14)] hover:bg-[#DC2626]/10 transition-colors disabled:opacity-50"
                      >
                        <X size={14} strokeWidth={1.5} />
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Immutable Audit Log */}
      {auditLog.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-medium text-[#CBD5E1]">Immutable audit log</h3>
          <div className="card overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[rgba(148,163,184,0.14)]">
                  <th className="text-left px-4 py-2.5 text-[#94A3B8] font-medium">Event</th>
                  <th className="text-left px-4 py-2.5 text-[#94A3B8] font-medium">Proposal ID</th>
                  <th className="text-left px-4 py-2.5 text-[#94A3B8] font-medium">Actor</th>
                  <th className="text-left px-4 py-2.5 text-[#94A3B8] font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {auditLog.map((entry, i) => (
                  <tr
                    key={`${entry.id}-${entry.event}-${i}`}
                    className="border-b border-[rgba(148,163,184,0.14)] last:border-b-0"
                  >
                    <td className="px-4 py-2.5 font-mono">
                      <span
                        className={`px-2 py-0.5 rounded ${
                          entry.event.includes('EXECUTED') || entry.event.includes('APPROVED')
                            ? 'bg-[#16A34A]/10 text-[#16A34A]'
                            : entry.event.includes('REJECTED') || entry.event.includes('FAILED')
                            ? 'bg-[#DC2626]/10 text-[#F87171]'
                            : 'bg-[#1A1E2F] text-[#CBD5E1]'
                        }`}
                      >
                        {entry.event}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-[#CBD5E1]">
                      {entry.id}
                    </td>
                    <td className="px-4 py-2.5 text-[#CBD5E1]">
                      {entry.actor}
                      {entry.reason ? ` (${entry.reason})` : ''}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-[#94A3B8]">
                      {formatAuditTime(entry.timestamp)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
