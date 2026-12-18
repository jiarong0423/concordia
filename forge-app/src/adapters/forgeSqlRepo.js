/**
 * Forge SQL repository (MySQL engine). Same contract as MemoryRepo, which is
 * the reference: test/repo.contract.test.js runs one suite against both.
 *
 * Client port: { query(sql, params) -> rows[], exec(sql, params) -> { affectedRows } }.
 * Optimistic locking: UPDATE ... WHERE id = ? AND version = ?; zero affected rows
 * means someone else wrote first.
 */
import { randomBytes } from 'node:crypto';
import { ConcordiaError, Codes } from '../core/errors.js';
import { GENESIS, chainHash } from '../core/auditChain.js';

const GLOBAL_CHAIN = '_global';

/**
 * The chain's own links are the truth about order (an auto-increment column is not guaranteed to be gap-free or monotonic
 * on every MySQL-compatible engine). Follow prev_hash from the start; if the links do not cover every row, keep row order
 * so that verification reports the break instead of hiding it.
 */
function auditOf(r) {
  return { id: r.id, proposalId: r.proposal_id === GLOBAL_CHAIN ? null : r.proposal_id, at: Number(r.at), actor: r.actor, via: r.via, tool: r.tool, result: r.result, version: num(r.version), prevHash: r.prev_hash, hash: r.hash };
}

function linkOrder(events) {
  const byPrev = new Map();
  for (const e of events) { if (byPrev.has(e.prevHash)) return events; byPrev.set(e.prevHash, e); }
  const out = [];
  let cur = byPrev.get(GENESIS);
  while (cur && out.length < events.length) { out.push(cur); cur = byPrev.get(cur.hash); }
  return out.length === events.length ? out : events;
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
const constraintOf = (r) => ({ proposalId: r.proposal_id, dept: r.dept, constraints: JSON.parse(r.constraints_json), rationale: r.rationale ?? '', submittedBy: r.submitted_by, version: Number(r.version) });
const arbitrationOf = (r) => ({ id: r.id, proposalId: r.proposal_id, version: Number(r.version), input: JSON.parse(r.input_json), result: JSON.parse(r.result_json), createdAt: Number(r.created_at) });
const signoffOf = (r) => ({ id: r.id, arbitrationId: r.arbitration_id, proposalId: r.proposal_id, dept: r.dept, solutionId: r.solution_id, decision: r.decision, accountId: r.account_id, reason: r.reason ?? '', status: r.status, createdAt: Number(r.created_at) });
const evidenceOf = (r) => ({ id: r.id, proposalId: r.proposal_id, check: r.check_key, dept: r.dept, url: r.url, note: r.note ?? '', addedBy: r.added_by, addedAt: Number(r.added_at) });

const proposalOf = (row) => ({
  id: row.id,
  issueKey: row.issue_key,
  title: row.title,
  summary: row.summary ?? '',
  requiredDepts: JSON.parse(row.required_depts),
  state: row.state,
  version: Number(row.version),
  round: Number(row.round),
  createdBy: row.created_by,
  createdAt: Number(row.created_at),
  collectDueAt: num(row.collect_due_at),
  signoffDueAt: num(row.signoff_due_at),
  outcome: row.outcome_json ? JSON.parse(row.outcome_json) : null,
  scopeRev: Number(row.scope_rev ?? 0),
});

const requestOf = (r) => ({
  id: r.id,
  proposalId: r.proposal_id,
  kind: r.kind,
  fromDept: r.from_dept ?? null,
  toDept: r.to_dept,
  refId: r.ref_id ?? null,
  body: r.body ?? '',
  status: r.status,
  dueAt: num(r.due_at),
  createdAt: Number(r.created_at),
  resolvedAt: num(r.resolved_at),
  resolvedBy: r.resolved_by ?? null,
  answer: r.answer ?? null,
});

const scopeRevOf = (r) => ({
  id: r.id,
  proposalId: r.proposal_id,
  rev: Number(r.rev),
  proposedBy: r.proposed_by,
  proposedDept: r.proposed_dept,
  status: r.status,
  payload: JSON.parse(r.payload_json),
  reason: r.reason ?? '',
  archive: r.archive_json ? JSON.parse(r.archive_json) : null,
  createdAt: Number(r.created_at),
  dueAt: num(r.due_at),
  resolvedAt: num(r.resolved_at),
});

export class ForgeSqlRepo {
  _db;

  constructor(client) {
    this._db = client;
  }

  async createProposal(p) {
    await this._db.exec(
      `INSERT INTO proposals (
        id, issue_key, title, summary, required_depts, state, version, round,
        created_by, created_at, collect_due_at, signoff_due_at, outcome_json, scope_rev
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.id,
        p.issueKey,
        p.title,
        p.summary ?? '',
        JSON.stringify(p.requiredDepts),
        p.state,
        p.version,
        p.round,
        p.createdBy,
        p.createdAt,
        p.collectDueAt ?? null,
        p.signoffDueAt ?? null,
        p.outcome ? JSON.stringify(p.outcome) : null,
        p.scopeRev ?? 0,
      ],
    );
    return { ...p };
  }

  async getProposal(id) {
    const rows = await this._db.query(`SELECT * FROM proposals WHERE id = ?`, [id]);
    return rows[0] ? proposalOf(rows[0]) : null;
  }

  async updateProposal(id, expectedVersion, updates) {
    const cur = await this.getProposal(id);
    if (!cur) throw new ConcordiaError(Codes.NOT_FOUND, `Proposal ${id} not found`);
    if (cur.version !== expectedVersion) {
      throw new ConcordiaError(Codes.VERSION_CONFLICT, `Version conflict on ${id}: current=${cur.version}, expected=${expectedVersion}`);
    }
    const next = { ...cur, ...updates, version: cur.version + 1 };
    const { affectedRows } = await this._db.exec(
      `UPDATE proposals
         SET state = ?, version = ?, round = ?, collect_due_at = ?, signoff_due_at = ?, outcome_json = ?,
             required_depts = ?, scope_rev = ?
       WHERE id = ? AND version = ?`,
      [
        next.state,
        next.version,
        next.round,
        next.collectDueAt ?? null,
        next.signoffDueAt ?? null,
        next.outcome ? JSON.stringify(next.outcome) : null,
        JSON.stringify(next.requiredDepts),
        next.scopeRev ?? 0,
        id,
        expectedVersion,
      ],
    );
    if (affectedRows === 0) {
      throw new ConcordiaError(Codes.VERSION_CONFLICT, `Concurrent write conflict on ${id}`);
    }
    return next;
  }

  async listProposalsByIssue(issueKey) {
    const rows = await this._db.query(`SELECT * FROM proposals WHERE issue_key = ? ORDER BY created_at ASC, id ASC`, [issueKey]);
    return rows.map(proposalOf);
  }

  /** Everything stored under an issue's old key goes to its new one; `prefixes` name the settings keyed `<prefix><issue key>:...`. Safe to run again. */
  async moveIssue(from, to, prefixes) {
    const like = prefixes.map((x) => `${`${x}${from}:`.replace(/[%_!]/g, '!$&')}%`);
    await this._db.exec(`UPDATE settings SET k = REPLACE(k, ?, ?) WHERE ${prefixes.map(() => "k LIKE ? ESCAPE '!'").join(' OR ')}`, [`:${from}:`, `:${to}:`, ...like]);
    await this._db.exec(`UPDATE proposals SET issue_key = ? WHERE issue_key = ?`, [to, from]);
  }

  async listProposalsByState(states) {
    if (!states || states.length === 0) return [];
    const marks = states.map(() => '?').join(', ');
    const rows = await this._db.query(`SELECT * FROM proposals WHERE state IN (${marks}) ORDER BY created_at ASC, id ASC`, states);
    return rows.map(proposalOf);
  }

  /** Proposals in the given states on any of several issues, newest first, in one statement. */
  async listProposalsByIssues(issueKeys, states) {
    if (!issueKeys?.length || !states?.length) return [];
    const marks = (list) => list.map(() => '?').join(', ');
    const rows = await this._db.query(`SELECT * FROM proposals WHERE issue_key IN (${marks(issueKeys)}) AND state IN (${marks(states)}) ORDER BY created_at DESC, id ASC`, [...issueKeys, ...states]);
    return rows.map(proposalOf);
  }

  async upsertConstraints({ proposalId, dept, constraints, rationale, submittedBy, version }) {
    if (!Array.isArray(constraints)) throw new Error(`refusing to store non-list constraints for ${dept}`); // a department's conditions are never blanked by another call
    await this._db.exec(
      `REPLACE INTO dept_constraints (proposal_id, dept, constraints_json, rationale, submitted_by, version)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [proposalId, dept, JSON.stringify(constraints), rationale ?? '', submittedBy, version],
    );
  }

  async listConstraints(proposalId) {
    const rows = await this._db.query(`SELECT * FROM dept_constraints WHERE proposal_id = ? ORDER BY dept ASC`, [proposalId]);
    return rows.map(constraintOf);
  }

  async saveArbitration(a) {
    await this._db.exec(
      `INSERT INTO arbitrations (id, proposal_id, version, input_json, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [a.id, a.proposalId, a.version, JSON.stringify(a.input), JSON.stringify(a.result), a.createdAt],
    );
  }

  async getLatestArbitration(proposalId) {
    const rows = await this._db.query(`SELECT * FROM arbitrations WHERE proposal_id = ? ORDER BY version DESC, created_at DESC, seq DESC LIMIT 1`, [proposalId]);
    return rows[0] ? arbitrationOf(rows[0]) : null;
  }

  async addSignoff(s) {
    await this._db.exec(
      `INSERT INTO signoffs (id, arbitration_id, proposal_id, dept, solution_id, decision, account_id, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [s.id, s.arbitrationId, s.proposalId, s.dept, s.solutionId, s.decision, s.accountId, s.reason ?? '', s.status, s.createdAt],
    );
  }

  async listSignoffs(arbitrationId) {
    const rows = await this._db.query(`SELECT * FROM signoffs WHERE arbitration_id = ? ORDER BY seq ASC`, [arbitrationId]);
    return rows.map(signoffOf);
  }

  async deleteSignoff(signoffId) {
    const r = await this._db.exec(`DELETE FROM signoffs WHERE id = ?`, [signoffId]);
    return (r?.affectedRows ?? r?.changes ?? 0) > 0; // the Forge SQL port reports affectedRows (red team R4 F03)
  }

  /**
   * Append to the per-proposal hash chain. The unique index on (proposal_id, prev_hash)
   * makes two concurrent writers conflict instead of forking the chain; the loser re-reads and retries.
   */
  async appendAudit(e) {
    const pid = e.proposalId ?? GLOBAL_CHAIN;
    this._tips ??= new Map(); // proposalId -> hash of the entry this instance appended last: saves one read per append; a stale guess simply clashes and falls back to the read
    let guess = this._tips.get(pid) ?? null;
    for (let attempt = 0; attempt < 30; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 15)));
      let prevHash = guess;
      guess = null;
      if (prevHash === null) {
        // The tip is the entry no other entry points back to. Real Forge SQL does not hand out `seq` in write order,
        // so "highest seq" can be a middle entry: every append then clashed with its successor and gave up (found 2026-11-04 on a live Jira).
        const last = await this._db.query(
          `SELECT a.hash AS hash FROM audit_log a LEFT JOIN audit_log b ON b.proposal_id = a.proposal_id AND b.prev_hash = a.hash WHERE a.proposal_id = ? AND b.id IS NULL LIMIT 1`,
          [pid],
        );
        prevHash = last[0]?.hash || GENESIS;
      }
      const hash = chainHash(prevHash, { ...e, proposalId: e.proposalId ?? null });
      try {
        await this._db.exec(
          `INSERT INTO audit_log (id, proposal_id, at, actor, via, tool, result, version, prev_hash, hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [e.id, pid, e.at, e.actor, e.via, e.tool, e.result, e.version ?? null, prevHash, hash],
          { expectConflict: true },
        );
        this._tips.set(pid, hash);
        return { id: e.id, hash };
      } catch (err) {
        this._tips.delete(pid);
        const clash = await this._db.query(`SELECT 1 AS x FROM audit_log WHERE proposal_id = ? AND prev_hash = ? LIMIT 1`, [pid, prevHash]);
        if (clash.length === 0) throw err; // not a chain conflict
      }
    }
    throw new ConcordiaError(Codes.INTERNAL, 'audit chain is busy, please retry');
  }

  async listAudit(proposalId) {
    const rows = await this._db.query(`SELECT * FROM audit_log WHERE proposal_id = ? ORDER BY seq ASC`, [proposalId ?? GLOBAL_CHAIN]);
    return linkOrder(rows.map(auditOf));
  }

  /**
   * Everything the board shows for several proposals, in one batch of queries instead of seven per proposal (11-04 on
   * development: a board read took 29-48 queries and 7-18 s of Forge SQL time; the free tier is one hour and 100,000
   * requests a month). The same rows and order as the single-proposal reads. Returns Map proposalId -> bundle.
   */
  async boardBundle(ids) {
    const out = new Map(ids.map((id) => [id, { constraints: [], arbitration: null, signoffs: [], requests: [], scopeRevisions: [], audit: [], evidence: [], drafts: [] }]));
    if (!ids.length) return out;
    const marks = ids.map(() => '?').join(',');
    const [cons, arbs, reqs, revs, audit, evidence, drafts] = await Promise.all([
      this._db.query(`SELECT * FROM dept_constraints WHERE proposal_id IN (${marks}) ORDER BY dept ASC`, ids),
      // the latest arbitration of each proposal (same order as getLatestArbitration: version, then created_at, then seq;
      // the proposal version only grows, while clocks can differ between function instances)
      this._db.query(`SELECT a.* FROM arbitrations a WHERE a.proposal_id IN (${marks}) AND NOT EXISTS (SELECT 1 FROM arbitrations b WHERE b.proposal_id = a.proposal_id AND (b.version > a.version OR (b.version = a.version AND (b.created_at > a.created_at OR (b.created_at = a.created_at AND b.seq > a.seq)))))`, ids),
      this._db.query(`SELECT * FROM requests WHERE proposal_id IN (${marks}) ORDER BY seq ASC`, ids),
      this._db.query(`SELECT * FROM scope_revisions WHERE proposal_id IN (${marks}) ORDER BY seq ASC`, ids),
      this._db.query(`SELECT * FROM audit_log WHERE proposal_id IN (${marks}) ORDER BY seq ASC`, ids),
      this._db.query(`SELECT * FROM evidence WHERE proposal_id IN (${marks}) ORDER BY added_at ASC, id ASC`, ids),
      this._db.query(`SELECT * FROM drafts WHERE proposal_id IN (${marks}) ORDER BY dept, kind`, ids),
    ]);
    const put = (rows, key, map) => { for (const r of rows) out.get(r.proposal_id)?.[key].push(map(r)); };
    put(cons, 'constraints', constraintOf);
    put(reqs, 'requests', requestOf);
    put(revs, 'scopeRevisions', scopeRevOf);
    put(audit, 'audit', auditOf);
    put(evidence, 'evidence', evidenceOf);
    put(drafts, 'drafts', (r) => this._draft(r));
    for (const b of out.values()) b.audit = linkOrder(b.audit);
    for (const r of arbs) { const b = out.get(r.proposal_id); if (b) b.arbitration = arbitrationOf(r); }
    const arbIds = arbs.map((r) => r.id);
    if (arbIds.length) {
      const sigs = await this._db.query(`SELECT * FROM signoffs WHERE arbitration_id IN (${arbIds.map(() => '?').join(',')}) ORDER BY seq ASC`, arbIds);
      for (const r of sigs) out.get(r.proposal_id)?.signoffs.push(signoffOf(r));
    }
    return out;
  }

  /**
   * What the overview of all releases needs for several proposals, in a fixed number of statements however many there
   * are: their conditions, open requests, latest arbitration and its sign-offs, and (only for the ids named) when each
   * was sent to a person. Returns Map proposalId -> bundle.
   */
  async upcomingBundle(ids, { escalatedIds = [] } = {}) {
    const out = new Map(ids.map((id) => [id, { constraints: [], arbitration: null, signoffs: [], requests: [], escalatedAt: null }]));
    if (!ids.length) return out;
    const marks = (list) => list.map(() => '?').join(',');
    const [cons, arbs, reqs, sent] = await Promise.all([
      this._db.query(`SELECT * FROM dept_constraints WHERE proposal_id IN (${marks(ids)}) ORDER BY dept ASC`, ids),
      // the latest arbitration of each proposal (same order as getLatestArbitration)
      this._db.query(`SELECT a.* FROM arbitrations a WHERE a.proposal_id IN (${marks(ids)}) AND NOT EXISTS (SELECT 1 FROM arbitrations b WHERE b.proposal_id = a.proposal_id AND (b.version > a.version OR (b.version = a.version AND (b.created_at > a.created_at OR (b.created_at = a.created_at AND b.seq > a.seq)))))`, ids),
      this._db.query(`SELECT * FROM requests WHERE status = 'OPEN' AND proposal_id IN (${marks(ids)}) ORDER BY seq ASC`, ids),
      escalatedIds.length ? this._db.query(`SELECT proposal_id, at FROM audit_log WHERE proposal_id IN (${marks(escalatedIds)}) AND tool = 'transition' AND result LIKE ?`, [...escalatedIds, '%→ESCALATED%']) : [],
    ]);
    for (const r of cons) out.get(r.proposal_id)?.constraints.push(constraintOf(r));
    for (const r of reqs) out.get(r.proposal_id)?.requests.push(requestOf(r));
    for (const r of arbs) { const b = out.get(r.proposal_id); if (b) b.arbitration = arbitrationOf(r); }
    for (const r of sent) { const b = out.get(r.proposal_id); if (b) b.escalatedAt = Math.max(b.escalatedAt ?? 0, Number(r.at)); }
    const arbIds = arbs.map((r) => r.id);
    if (arbIds.length) {
      const sigs = await this._db.query(`SELECT * FROM signoffs WHERE arbitration_id IN (${marks(arbIds)}) ORDER BY seq ASC`, arbIds);
      for (const r of sigs) out.get(r.proposal_id)?.signoffs.push(signoffOf(r));
    }
    return out;
  }

  /** The newest `n` entries, oldest first (for display; verification reads the whole chain via listAudit). */
  async listAuditTail(proposalId, n) {
    // The newest entries are found by following the chain (see appendAudit), not by seq.
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(n)) || 1));
    const rows = (await this._db.query(`SELECT * FROM audit_log WHERE proposal_id = ?`, [proposalId ?? GLOBAL_CHAIN]))
      .map((r) => ({ ...r, prevHash: r.prev_hash }));
    const ordered = linkOrder(rows.map((r) => ({ ...r, hash: r.hash })));
    return ordered.slice(-limit).map((r) => ({
      id: r.id, proposalId: r.proposal_id === GLOBAL_CHAIN ? null : r.proposal_id, at: Number(r.at), actor: r.actor, via: r.via,
      tool: r.tool, result: r.result, version: num(r.version), prevHash: r.prev_hash, hash: r.hash,
    }));
  }

  async createRequestIfAbsent(r) {
    try {
      await this._db.exec(
        `INSERT INTO requests (id, proposal_id, kind, from_dept, to_dept, ref_id, body, status, due_at, created_at, resolved_at, resolved_by, answer)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [r.id, r.proposalId, r.kind, r.fromDept ?? null, r.toDept, r.refId ?? null, r.body ?? '', r.status, r.dueAt ?? null, r.createdAt, r.resolvedAt ?? null, r.resolvedBy ?? null, r.answer ?? null],
        { expectConflict: true },
      );
      return true;
    } catch (err) {
      if (await this.getRequest(r.id)) return false; // already there: duplicate id
      throw err;
    }
  }

  async getRequest(id) {
    const rows = await this._db.query(`SELECT * FROM requests WHERE id = ?`, [id]);
    return rows[0] ? requestOf(rows[0]) : null;
  }

  async listRequests({ proposalId, toDept, fromDept, status, kind } = {}) {
    const where = [];
    const params = [];
    for (const [col, v] of [['proposal_id', proposalId], ['to_dept', toDept], ['from_dept', fromDept], ['status', status], ['kind', kind]]) {
      if (v) {
        where.push(`${col} = ?`);
        params.push(v);
      }
    }
    const rows = await this._db.query(`SELECT * FROM requests${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq ASC`, params);
    return rows.map(requestOf);
  }

  /** Close an OPEN request. Returns false when it was not OPEN (someone else closed it first). */
  async resolveRequest(id, { status, answer = null, resolvedBy = null, resolvedAt }) {
    const { affectedRows } = await this._db.exec(
      `UPDATE requests SET status = ?, answer = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'OPEN'`,
      [status, answer, resolvedBy, resolvedAt, id],
    );
    return affectedRows > 0;
  }

  async deleteConstraints(proposalId, dept) {
    await this._db.exec(`DELETE FROM dept_constraints WHERE proposal_id = ? AND dept = ?`, [proposalId, dept]);
  }

  async createScopeRevision(r) {
    await this._db.exec(
      `INSERT INTO scope_revisions (id, proposal_id, rev, proposed_by, proposed_dept, status, payload_json, reason, archive_json, created_at, due_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.id, r.proposalId, r.rev, r.proposedBy, r.proposedDept, r.status, JSON.stringify(r.payload), r.reason ?? '', r.archive ? JSON.stringify(r.archive) : null, r.createdAt, r.dueAt ?? null, r.resolvedAt ?? null],
    );
  }

  async getScopeRevision(id) {
    const rows = await this._db.query(`SELECT * FROM scope_revisions WHERE id = ?`, [id]);
    return rows[0] ? scopeRevOf(rows[0]) : null;
  }

  async listScopeRevisions(proposalId) {
    const rows = await this._db.query(`SELECT * FROM scope_revisions WHERE proposal_id = ? ORDER BY seq ASC`, [proposalId]);
    return rows.map(scopeRevOf);
  }

  /** Move a revision from one status to another. Returns false if it was not in `from` (someone else got there first). */
  async setScopeRevisionStatus(id, from, to, patch = {}) {
    const { affectedRows } = await this._db.exec(
      `UPDATE scope_revisions SET status = ?, resolved_at = ?, archive_json = COALESCE(?, archive_json) WHERE id = ? AND status = ?`,
      [to, patch.resolvedAt ?? null, patch.archive ? JSON.stringify(patch.archive) : null, id, from],
    );
    return affectedRows > 0;
  }

  /** Returns false when the person already holds that department. */
  async addMember(m) {
    try {
      await this._db.exec(`INSERT INTO members (account_id, dept, added_by, added_at) VALUES (?, ?, ?, ?)`, [m.accountId, m.dept, m.addedBy, m.addedAt]);
      return true;
    } catch (err) {
      const there = await this._db.query(`SELECT 1 AS x FROM members WHERE account_id = ? AND dept = ? LIMIT 1`, [m.accountId, m.dept]);
      if (there.length) return false;
      throw err;
    }
  }

  async removeMember(accountId, dept) {
    const { affectedRows } = await this._db.exec(`DELETE FROM members WHERE account_id = ? AND dept = ?`, [accountId, dept]);
    return affectedRows > 0;
  }

  async listMembers({ dept } = {}) {
    const rows = await this._db.query(`SELECT * FROM members${dept ? ' WHERE dept = ?' : ''} ORDER BY seq ASC`, dept ? [dept] : []);
    return rows.map((r) => ({ accountId: r.account_id, dept: r.dept, addedBy: r.added_by, addedAt: Number(r.added_at) }));
  }

  async listMemberDepts(accountId) {
    const rows = await this._db.query(`SELECT dept FROM members WHERE account_id = ? ORDER BY seq ASC`, [accountId]);
    return rows.map((r) => r.dept);
  }

  // ----------------------------------------------------- personal data (account references, reporting, erasure)

  /** The stable random reference for a person (created on first use). Audit entries store this, never the account id. */
  async accountRef(accountId, at = Date.now()) {
    const found = await this._db.query(`SELECT ref FROM account_refs WHERE account_id = ? LIMIT 1`, [accountId]);
    if (found.length) return found[0].ref;
    const ref = `u_${randomBytes(10).toString('hex')}`;
    try {
      await this._db.exec(`INSERT INTO account_refs (ref, account_id, created_at) VALUES (?, ?, ?)`, [ref, accountId, at]);
      return ref;
    } catch (e) {
      const again = await this._db.query(`SELECT ref FROM account_refs WHERE account_id = ? LIMIT 1`, [accountId]); // another request made it first
      if (again.length) return again[0].ref;
      throw e;
    }
  }

  /** { ref: accountId } for the references that still resolve (an erased person's reference no longer does). */
  async accountsForRefs(refs) {
    const list = [...new Set(refs)].filter(Boolean).slice(0, 500);
    if (!list.length) return {};
    const rows = await this._db.query(`SELECT ref, account_id FROM account_refs WHERE ref IN (${list.map(() => '?').join(', ')})`, list);
    return Object.fromEntries(rows.map((r) => [r.ref, r.account_id]));
  }

  /** Every account id Concordia keeps, for Atlassian's personal data reporting. */
  async listStoredAccountIds() {
    const rows = await this._db.query(`SELECT account_id AS id FROM account_refs
      UNION SELECT account_id FROM members UNION SELECT added_by FROM members
      UNION SELECT account_id FROM admins UNION SELECT added_by FROM admins
      UNION SELECT account_id FROM watchers UNION SELECT added_by FROM watchers
      UNION SELECT account_id FROM presence
      UNION SELECT from_account FROM delegations UNION SELECT to_account FROM delegations UNION SELECT set_by FROM delegations
      UNION SELECT created_by FROM proposals UNION SELECT submitted_by FROM dept_constraints UNION SELECT account_id FROM signoffs
      UNION SELECT resolved_by FROM requests UNION SELECT proposed_by FROM scope_revisions UNION SELECT updated_by FROM drafts
      UNION SELECT added_by FROM evidence UNION SELECT updated_by FROM settings`);
    return [...new Set(rows.map((r) => r.id).filter((x) => typeof x === 'string' && x))];
  }

  /**
   * Erase a closed account: its reference row is deleted (audit entries that name it can no longer be resolved) and the
   * id is removed or replaced everywhere else. Audit rows are never edited, so the hash chain stays valid.
   * Returns how many audit rows still hold the raw id (rows written before references existed).
   */
  async forgetAccount(accountId, placeholder) {
    const id = accountId;
    const x = (sql, args) => this._db.exec(sql, args);
    await x(`DELETE FROM account_refs WHERE account_id = ?`, [id]);
    await x(`DELETE FROM members WHERE account_id = ?`, [id]);
    await x(`UPDATE members SET added_by = ? WHERE added_by = ?`, [placeholder, id]);
    await x(`DELETE FROM admins WHERE account_id = ?`, [id]);
    await x(`UPDATE admins SET added_by = ? WHERE added_by = ?`, [placeholder, id]);
    await x(`DELETE FROM watchers WHERE account_id = ?`, [id]);
    await x(`UPDATE watchers SET added_by = ? WHERE added_by = ?`, [placeholder, id]);
    await x(`DELETE FROM presence WHERE account_id = ?`, [id]);
    await x(`DELETE FROM delegations WHERE from_account = ? OR to_account = ?`, [id, id]);
    await x(`UPDATE delegations SET set_by = ? WHERE set_by = ?`, [placeholder, id]);
    await x(`UPDATE proposals SET created_by = ? WHERE created_by = ?`, [placeholder, id]);
    await x(`UPDATE proposals SET outcome_json = REPLACE(outcome_json, ?, ?) WHERE INSTR(outcome_json, ?) > 0`, [id, placeholder, id]);
    await x(`UPDATE dept_constraints SET submitted_by = ? WHERE submitted_by = ?`, [placeholder, id]);
    await x(`UPDATE arbitrations SET input_json = REPLACE(input_json, ?, ?), result_json = REPLACE(result_json, ?, ?) WHERE INSTR(input_json, ?) > 0 OR INSTR(result_json, ?) > 0`, [id, placeholder, id, placeholder, id, id]);
    await x(`UPDATE signoffs SET account_id = ? WHERE account_id = ?`, [placeholder, id]);
    await x(`UPDATE requests SET resolved_by = ? WHERE resolved_by = ?`, [placeholder, id]);
    await x(`UPDATE scope_revisions SET proposed_by = ? WHERE proposed_by = ?`, [placeholder, id]);
    await x(`UPDATE drafts SET updated_by = ? WHERE updated_by = ?`, [placeholder, id]);
    await x(`UPDATE evidence SET added_by = ? WHERE added_by = ?`, [placeholder, id]);
    await x(`UPDATE settings SET updated_by = ? WHERE updated_by = ?`, [placeholder, id]);
    // Values name people too (an approval in advance, who suggested or used an AI suggestion): same treatment as outcome_json.
    await x(`UPDATE settings SET v = REPLACE(v, ?, ?) WHERE INSTR(v, ?) > 0`, [id, placeholder, id]);
    const legacy = await this._db.query(`SELECT COUNT(*) AS n FROM audit_log WHERE actor = ?`, [id]);
    return { legacyAuditRows: Number(legacy[0]?.n ?? 0) };
  }

  async addWatcher(w) {
    if (await this.isWatcher(w.accountId)) return false;
    await this._db.exec(`INSERT INTO watchers (account_id, added_by, added_at) VALUES (?, ?, ?)`, [w.accountId, w.addedBy, w.addedAt]);
    return true;
  }

  async removeWatcher(accountId) {
    const { affectedRows } = await this._db.exec(`DELETE FROM watchers WHERE account_id = ?`, [accountId]);
    return affectedRows > 0;
  }

  async isWatcher(accountId) {
    return (await this._db.query(`SELECT 1 AS x FROM watchers WHERE account_id = ? LIMIT 1`, [accountId])).length > 0;
  }

  async listWatchers() {
    const rows = await this._db.query(`SELECT * FROM watchers ORDER BY added_at ASC, account_id ASC`);
    return rows.map((r) => ({ accountId: r.account_id, addedBy: r.added_by, addedAt: Number(r.added_at) }));
  }

  async addEvidence(e) {
    await this._db.exec(`INSERT INTO evidence (id, proposal_id, check_key, dept, url, note, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [e.id, e.proposalId, e.check, e.dept, e.url, e.note ?? null, e.addedBy, e.addedAt]);
  }

  async listEvidence(proposalId) {
    const rows = await this._db.query(`SELECT * FROM evidence WHERE proposal_id = ? ORDER BY added_at ASC, id ASC`, [proposalId]);
    return rows.map(evidenceOf);
  }

  async upsertDraft(d) {
    await this._db.exec(`REPLACE INTO drafts (proposal_id, dept, kind, fields_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)`, [d.proposalId, d.dept, d.kind, JSON.stringify(d.fields), d.updatedBy, d.updatedAt]);
  }

  async getDraft(proposalId, dept, kind) {
    const rows = await this._db.query(`SELECT * FROM drafts WHERE proposal_id = ? AND dept = ? AND kind = ?`, [proposalId, dept, kind]);
    return rows.length ? this._draft(rows[0]) : null;
  }

  async listDrafts(proposalId, depts) {
    const marks = depts?.length ? ` AND dept IN (${depts.map(() => '?').join(',')})` : '';
    const rows = await this._db.query(`SELECT * FROM drafts WHERE proposal_id = ?${marks} ORDER BY dept, kind`, [proposalId, ...(depts ?? [])]);
    return rows.map((r) => this._draft(r));
  }

  async deleteDraft(proposalId, dept, kind) {
    const { affectedRows } = await this._db.exec(`DELETE FROM drafts WHERE proposal_id = ? AND dept = ? AND kind = ?`, [proposalId, dept, kind]);
    return affectedRows > 0;
  }

  _draft(r) {
    return { proposalId: r.proposal_id, dept: r.dept, kind: r.kind, fields: JSON.parse(r.fields_json), updatedBy: r.updated_by, updatedAt: Number(r.updated_at) };
  }

  async getSetting(key) {
    const rows = await this._db.query(`SELECT v FROM settings WHERE k = ?`, [key]);
    return rows.length ? JSON.parse(rows[0].v) : null;
  }

  async listSettingsPrefix(prefix) {
    // `!` as the escape character: Forge SQL (TiDB) and SQLite (tests) both accept ESCAPE '!', not both a backslash.
    const rows = await this._db.query(`SELECT k, v FROM settings WHERE k LIKE ? ESCAPE '!'`, [`${prefix.replace(/[%_!]/g, '!$&')}%`]);
    return new Map(rows.map((r) => [r.k, JSON.parse(r.v)]));
  }

  /** Several prefixes in one statement (the board's read budget): `k LIKE ? OR k LIKE ? ...`. */
  async listSettingsPrefixes(prefixes) {
    if (!prefixes.length) return new Map();
    const like = (x) => `${x.replace(/[%_!]/g, '!$&')}%`;
    const rows = await this._db.query(`SELECT k, v FROM settings WHERE ${prefixes.map(() => "k LIKE ? ESCAPE '!'").join(' OR ')}`, prefixes.map(like));
    return new Map(rows.map((r) => [r.k, JSON.parse(r.v)]));
  }

  /** The stored JSON text of a setting, or null (for compare-and-set). */
  async getSettingRaw(key) {
    const rows = await this._db.query(`SELECT v FROM settings WHERE k = ?`, [key]);
    return rows.length ? String(rows[0].v) : null;
  }

  /**
   * Compare-and-set: writes `value` only if the stored text is still `expectedRaw` (null = the key must not exist yet).
   * One statement, so two writers cannot both win (AI trust records, red team R1 2026-11-22).
   */
  async casSetting(key, expectedRaw, value, updatedBy, updatedAt) {
    const v = JSON.stringify(value);
    if (expectedRaw === null) {
      try {
        await this._db.exec(`INSERT INTO settings (k, v, updated_by, updated_at) VALUES (?, ?, ?, ?)`, [key, v, updatedBy, updatedAt]);
        return true;
      } catch {
        return false; // someone else created it first
      }
    }
    const { affectedRows } = await this._db.exec(`UPDATE settings SET v = ?, updated_by = ?, updated_at = ? WHERE k = ? AND v = ?`, [v, updatedBy, updatedAt, key, expectedRaw]);
    return affectedRows === 1;
  }

  async setSetting(key, value, updatedBy, updatedAt) {
    await this._db.exec(`REPLACE INTO settings (k, v, updated_by, updated_at) VALUES (?, ?, ?, ?)`, [key, JSON.stringify(value), updatedBy, updatedAt]);
  }

  async setDelegation(d) {
    await this._db.exec(`REPLACE INTO delegations (from_account, to_account, until_at, set_by, created_at) VALUES (?, ?, ?, ?, ?)`, [d.fromAccount, d.toAccount, d.untilAt, d.setBy, d.createdAt]);
  }

  async clearDelegation(fromAccount) {
    const { affectedRows } = await this._db.exec(`DELETE FROM delegations WHERE from_account = ?`, [fromAccount]);
    return affectedRows > 0;
  }

  async listDelegations(now) {
    const rows = await this._db.query(`SELECT * FROM delegations WHERE until_at > ? ORDER BY created_at ASC, from_account ASC`, [now]);
    return rows.map((r) => ({ fromAccount: r.from_account, toAccount: r.to_account, untilAt: Number(r.until_at), setBy: r.set_by, createdAt: Number(r.created_at) }));
  }

  async activeDelegatorsOf(toAccount, now) {
    const rows = await this._db.query(`SELECT from_account FROM delegations WHERE to_account = ? AND until_at > ?`, [toAccount, now]);
    return rows.map((r) => r.from_account);
  }

  async activeDelegatesOf(fromAccounts, now) {
    if (!fromAccounts.length) return [];
    const marks = fromAccounts.map(() => '?').join(',');
    const rows = await this._db.query(`SELECT to_account FROM delegations WHERE from_account IN (${marks}) AND until_at > ?`, [...fromAccounts, now]);
    return rows.map((r) => r.to_account);
  }

  async addAdmin(a) {
    try {
      await this._db.exec(`INSERT INTO admins (account_id, added_by, added_at) VALUES (?, ?, ?)`, [a.accountId, a.addedBy, a.addedAt]);
      return true;
    } catch (err) {
      if (await this.isTableAdmin(a.accountId)) return false;
      throw err;
    }
  }

  async removeAdmin(accountId) {
    const { affectedRows } = await this._db.exec(`DELETE FROM admins WHERE account_id = ?`, [accountId]);
    return affectedRows > 0;
  }

  async isTableAdmin(accountId) {
    return (await this._db.query(`SELECT 1 AS x FROM admins WHERE account_id = ? LIMIT 1`, [accountId])).length > 0;
  }

  async listAdmins() {
    const rows = await this._db.query(`SELECT * FROM admins ORDER BY added_at ASC, account_id ASC`);
    return rows.map((r) => ({ accountId: r.account_id, addedBy: r.added_by, addedAt: Number(r.added_at) }));
  }

  async touchPresence({ issueKey, accountId, depts, seenAt }) {
    await this._db.exec(`REPLACE INTO presence (issue_key, account_id, depts, seen_at) VALUES (?, ?, ?, ?)`, [issueKey, accountId, depts.join(','), seenAt]);
  }

  /** Old presence rows are removed by the sweeper, not on every board read (one write less per read). */
  async prunePresence(beforeMs) {
    await this._db.exec(`DELETE FROM presence WHERE seen_at < ?`, [beforeMs]);
  }

  async listPresence(issueKey, sinceMs) {
    const rows = await this._db.query(`SELECT * FROM presence WHERE issue_key = ? AND seen_at >= ? ORDER BY seen_at DESC`, [issueKey, sinceMs]);
    return rows.map((r) => ({ issueKey: r.issue_key, accountId: r.account_id, depts: r.depts ? r.depts.split(',') : [], seenAt: Number(r.seen_at) }));
  }
}
