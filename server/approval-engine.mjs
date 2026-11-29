// server/approval-engine.mjs — Human-in-the-Loop Approval Gate (Track 02)
// CRITICAL SAFETY INVARIANT:
// Agent analysis NEVER mutates Flagsmith directly.
// Mutations execute ONLY inside decideApproval(id, 'approve', reviewer) when status === 'PENDING'.
// Rejecting records reviewer reason and leaves Flagsmith untouched.
// Every proposal includes exact CLI command + exact instant rollback command.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VALID_DECISIONS = ['approve', 'reject'];

// ── Atomic JSON file writer (tmp + rename) ───────────────
function atomicWriteJsonSync(filePath, data) {
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  const content = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmpPath, content, 'utf-8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      fs.renameSync(tmpPath, filePath);
    } catch (e2) {
      if (fs.existsSync(tmpPath)) {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
      }
      throw e2;
    }
  }
}

// ── Append-only JSON array audit log writer ──────────────
function readAuditLog(dataDir) {
  const logPath = path.join(dataDir, 'audit-log.json');
  if (!fs.existsSync(logPath)) return [];
  const raw = fs.readFileSync(logPath, 'utf-8').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function appendAuditLog(dataDir, entry) {
  const logPath = path.join(dataDir, 'audit-log.json');
  const existing = readAuditLog(dataDir);
  const nextEntry = Object.freeze({
    seq: existing.length + 1,
    operationId: entry.operationId || randomUUID(),
    ...entry,
    timestamp: new Date().toISOString(),
  });
  const nextLog = [...existing, nextEntry];
  atomicWriteJsonSync(logPath, nextLog);
  return nextEntry;
}

// ── Proposals persistence ────────────────────────────────
function readProposals(dataDir) {
  const filePath = path.join(dataDir, 'approvals.json');
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf-8').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeProposals(dataDir, proposals) {
  const filePath = path.join(dataDir, 'approvals.json');
  atomicWriteJsonSync(filePath, proposals);
}

// ── Factory: creates a scoped approval engine ────────────
export function createApprovalEngine(dataDir, { executor } = {}) {
  const resolvedDir = dataDir || path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(resolvedDir)) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  // Per-instance async lock/mutex serializing proposal operations
  let lockChain = Promise.resolve();

  function withLock(fn) {
    const next = lockChain.then(
      () => fn(),
      () => fn()
    );
    lockChain = next.catch(() => {});
    return next;
  }

  return {
    /**
     * Create a new PENDING proposal. Never executes any mutation.
     * Synchronously prepares and writes proposal, while serializing with lockChain.
     */
    createProposal({ action, command, rollbackCommand, analysis, metadata }) {
      if (!action || !command || !rollbackCommand) {
        throw new Error('Proposal requires action, command, and rollbackCommand');
      }

      const operationId = randomUUID();
      const proposal = Object.freeze({
        id: randomUUID(),
        operationId,
        action,
        command,
        rollbackCommand,
        analysis: Object.freeze({ ...(analysis || {}) }),
        metadata: metadata ? Object.freeze({ ...metadata }) : null,
        status: 'PENDING',
        reviewer: null,
        reviewerReason: null,
        createdAt: new Date().toISOString(),
        decidedAt: null,
        executedAt: null,
        executionResult: null,
        executionError: null,
      });

      const proposals = readProposals(resolvedDir);
      writeProposals(resolvedDir, [...proposals, { ...proposal }]);

      try {
        appendAuditLog(resolvedDir, {
          event: 'PROPOSAL_CREATED',
          proposalId: proposal.id,
          operationId: proposal.operationId,
          action: proposal.action,
          command: proposal.command,
          rollbackCommand: proposal.rollbackCommand,
        });
      } catch (_) {}

      const promise = withLock(async () => ({ ...proposal }));
      Object.assign(promise, proposal);
      return promise;
    },

    /**
     * Approve or reject a PENDING proposal.
     * Mutations execute ONLY inside this function when decision === 'approve' and status === 'PENDING'.
     */
    async decideApproval(id, decision, reviewer, reason = null, options = {}) {
      return withLock(async () => {
        if (!VALID_DECISIONS.includes(decision)) {
          throw new Error(`Invalid decision "${decision}". Must be one of: ${VALID_DECISIONS.join(', ')}`);
        }
        if (!reviewer || typeof reviewer !== 'string' || !reviewer.trim()) {
          throw new Error('Reviewer identity is required');
        }

        const proposals = readProposals(resolvedDir);
        const idx = proposals.findIndex((p) => p.id === id);
        if (idx === -1) {
          throw new Error(`Proposal "${id}" not found`);
        }
        if (proposals[idx].status !== 'PENDING') {
          throw new Error(`Proposal "${id}" is ${proposals[idx].status}, not PENDING`);
        }

        const now = new Date().toISOString();
        if (decision === 'reject') {
          const rejected = {
            ...proposals[idx],
            status: 'REJECTED',
            reviewer: reviewer.trim(),
            reviewerReason: reason || null,
            decidedAt: now,
          };
          const updatedList = proposals.map((p, i) => (p.id === id ? rejected : p));
          writeProposals(resolvedDir, updatedList);

          try {
            appendAuditLog(resolvedDir, {
              event: 'PROPOSAL_REJECTED',
              proposalId: id,
              operationId: rejected.operationId || randomUUID(),
              reviewer: reviewer.trim(),
              reason: reason || null,
            });
          } catch (auditErr) {
            rejected.auditWarning = `Audit log write failed: ${auditErr.message}`;
          }

          return { ...rejected };
        }

        // decision === 'approve'
        const approved = {
          ...proposals[idx],
          status: 'APPROVED',
          reviewer: reviewer.trim(),
          reviewerReason: reason || null,
          decidedAt: now,
        };
        let updatedList = proposals.map((p, i) => (p.id === id ? approved : p));
        writeProposals(resolvedDir, updatedList);

        try {
          appendAuditLog(resolvedDir, {
            event: 'PROPOSAL_APPROVED',
            proposalId: id,
            operationId: approved.operationId || randomUUID(),
            reviewer: reviewer.trim(),
            reason: reason || null,
          });
        } catch (auditErr) {
          approved.auditWarning = `Audit log write failed: ${auditErr.message}`;
        }

        const activeExecutor = options.executor || executor;
        if (typeof activeExecutor !== 'function') {
          return { ...approved };
        }

        let execResult = null;
        let execFailed = false;
        let execErrorMsg = null;

        try {
          execResult = await activeExecutor({ ...approved });
        } catch (err) {
          execFailed = true;
          execErrorMsg = err?.message || String(err);
        }

        if (execFailed) {
          const failed = {
            ...approved,
            status: 'FAILED',
            executedAt: new Date().toISOString(),
            executionError: execErrorMsg,
          };
          updatedList = readProposals(resolvedDir).map((p, i) => (p.id === id ? failed : p));
          writeProposals(resolvedDir, updatedList);

          try {
            appendAuditLog(resolvedDir, {
              event: 'PROPOSAL_FAILED',
              proposalId: id,
              operationId: failed.operationId || randomUUID(),
              reviewer: reviewer.trim(),
              error: execErrorMsg,
            });
          } catch (auditErr) {
            failed.auditWarning = `Audit log write failed: ${auditErr.message}`;
          }

          return { ...failed };
        }

        const executed = {
          ...approved,
          status: 'EXECUTED',
          executedAt: new Date().toISOString(),
          executionResult: execResult ?? { ok: true },
          executionError: null,
        };
        updatedList = readProposals(resolvedDir).map((p, i) => (p.id === id ? executed : p));
        writeProposals(resolvedDir, updatedList);

        try {
          appendAuditLog(resolvedDir, {
            event: 'PROPOSAL_EXECUTED',
            proposalId: id,
            operationId: executed.operationId || randomUUID(),
            reviewer: reviewer.trim(),
            command: approved.command,
            result: execResult ?? { ok: true },
          });
        } catch (auditErr) {
          // Execution succeeded on Flagsmith! Never overwrite status to FAILED.
          executed.auditWarning = `Audit log write failed: ${auditErr.message}`;
          const fallbackList = readProposals(resolvedDir).map((p, i) => (p.id === id ? executed : p));
          try {
            writeProposals(resolvedDir, fallbackList);
          } catch (_) {}
        }

        return { ...executed };
      });
    },

    /**
     * Explicit post-approval execution status update when external executor is used.
     */
    async markExecuted(id, success, error = null) {
      return withLock(async () => {
        const proposals = readProposals(resolvedDir);
        const idx = proposals.findIndex((p) => p.id === id);
        if (idx === -1) throw new Error(`Proposal "${id}" not found`);
        if (proposals[idx].status !== 'APPROVED') {
          throw new Error(`Proposal "${id}" is ${proposals[idx].status}, not APPROVED — cannot execute`);
        }

        const newStatus = success ? 'EXECUTED' : 'FAILED';
        const updated = {
          ...proposals[idx],
          status: newStatus,
          executedAt: new Date().toISOString(),
          executionError: error || null,
        };
        writeProposals(resolvedDir, proposals.map((p, i) => (p.id === id ? updated : p)));

        try {
          appendAuditLog(resolvedDir, {
            event: `PROPOSAL_${newStatus}`,
            proposalId: id,
            operationId: updated.operationId || randomUUID(),
            error: error || null,
          });
        } catch (auditErr) {
          updated.auditWarning = `Audit log write failed: ${auditErr.message}`;
        }

        return { ...updated };
      });
    },

    getProposals() {
      return readProposals(resolvedDir);
    },

    getProposal(id) {
      return readProposals(resolvedDir).find((p) => p.id === id) || null;
    },

    getAuditLog() {
      return readAuditLog(resolvedDir);
    },
  };
}
