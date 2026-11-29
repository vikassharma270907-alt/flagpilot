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

// ── Append-only JSON array audit log writer ──────────────
function readAuditLog(dataDir) {
  const logPath = path.join(dataDir, 'audit-log.json');
  if (!fs.existsSync(logPath)) return [];
  const raw = fs.readFileSync(logPath, 'utf-8').trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

function appendAuditLog(dataDir, entry) {
  const logPath = path.join(dataDir, 'audit-log.json');
  const existing = readAuditLog(dataDir);
  const nextEntry = Object.freeze({
    seq: existing.length + 1,
    ...entry,
    timestamp: new Date().toISOString(),
  });
  const nextLog = [...existing, nextEntry];
  fs.writeFileSync(logPath, JSON.stringify(nextLog, null, 2) + '\n', 'utf-8');
  return nextEntry;
}

// ── Proposals persistence ────────────────────────────────
function readProposals(dataDir) {
  const filePath = path.join(dataDir, 'approvals.json');
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf-8').trim();
  if (!raw) return [];
  return JSON.parse(raw);
}

function writeProposals(dataDir, proposals) {
  const filePath = path.join(dataDir, 'approvals.json');
  fs.writeFileSync(filePath, JSON.stringify(proposals, null, 2) + '\n', 'utf-8');
}

// ── Factory: creates a scoped approval engine ────────────
export function createApprovalEngine(dataDir, { executor } = {}) {
  const resolvedDir = dataDir || path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(resolvedDir)) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  return {
    /**
     * Create a new PENDING proposal. Never executes any mutation.
     */
    createProposal({ action, command, rollbackCommand, analysis, metadata }) {
      if (!action || !command || !rollbackCommand) {
        throw new Error('Proposal requires action, command, and rollbackCommand');
      }

      const proposals = readProposals(resolvedDir);
      const proposal = Object.freeze({
        id: randomUUID(),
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

      writeProposals(resolvedDir, [...proposals, { ...proposal }]);

      appendAuditLog(resolvedDir, {
        event: 'PROPOSAL_CREATED',
        proposalId: proposal.id,
        action: proposal.action,
        command: proposal.command,
        rollbackCommand: proposal.rollbackCommand,
      });

      return { ...proposal };
    },

    /**
     * Approve or reject a PENDING proposal.
     * Mutations execute ONLY inside this function when decision === 'approve' and status === 'PENDING'.
     */
    async decideApproval(id, decision, reviewer, reason = null, options = {}) {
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
        const updatedList = proposals.map((p, i) => (i === idx ? rejected : p));
        writeProposals(resolvedDir, updatedList);

        appendAuditLog(resolvedDir, {
          event: 'PROPOSAL_REJECTED',
          proposalId: id,
          reviewer: reviewer.trim(),
          reason: reason || null,
        });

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
      let updatedList = proposals.map((p, i) => (i === idx ? approved : p));
      writeProposals(resolvedDir, updatedList);

      appendAuditLog(resolvedDir, {
        event: 'PROPOSAL_APPROVED',
        proposalId: id,
        reviewer: reviewer.trim(),
        reason: reason || null,
      });

      const activeExecutor = options.executor || executor;
      if (typeof activeExecutor !== 'function') {
        return { ...approved };
      }

      try {
        const execResult = await activeExecutor({ ...approved });
        const executed = {
          ...approved,
          status: 'EXECUTED',
          executedAt: new Date().toISOString(),
          executionResult: execResult ?? { ok: true },
          executionError: null,
        };
        updatedList = readProposals(resolvedDir).map((p, i) => (i === idx ? executed : p));
        writeProposals(resolvedDir, updatedList);

        appendAuditLog(resolvedDir, {
          event: 'PROPOSAL_EXECUTED',
          proposalId: id,
          reviewer: reviewer.trim(),
          command: approved.command,
          result: execResult ?? { ok: true },
        });

        return { ...executed };
      } catch (err) {
        const failed = {
          ...approved,
          status: 'FAILED',
          executedAt: new Date().toISOString(),
          executionError: err.message,
        };
        updatedList = readProposals(resolvedDir).map((p, i) => (i === idx ? failed : p));
        writeProposals(resolvedDir, updatedList);

        appendAuditLog(resolvedDir, {
          event: 'PROPOSAL_FAILED',
          proposalId: id,
          reviewer: reviewer.trim(),
          error: err.message,
        });

        return { ...failed };
      }
    },

    /**
     * Explicit post-approval execution status update when external executor is used.
     */
    markExecuted(id, success, error = null) {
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
      writeProposals(resolvedDir, proposals.map((p, i) => (i === idx ? updated : p)));

      appendAuditLog(resolvedDir, {
        event: `PROPOSAL_${newStatus}`,
        proposalId: id,
        error: error || null,
      });

      return { ...updated };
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
