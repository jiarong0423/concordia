/**
 * Forge SQL schema (MySQL engine). One statement per migration: Forge SQL
 * accepts a single statement per query and has no foreign keys.
 *
 * `seq` is the insertion order. Audit, sign-off and arbitration reads order by
 * it, because several rows can share the same millisecond timestamp.
 * Migration names are permanent: add new entries, never edit shipped ones.
 * Every statement says IF NOT EXISTS: a run stopped after a statement but before its checkpoint repeats that statement.
 */
export const MIGRATIONS = Object.freeze([
  {
    name: 'v001_create_proposals',
    sql: `CREATE TABLE IF NOT EXISTS proposals (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      issue_key VARCHAR(32) NOT NULL,
      title VARCHAR(255) NOT NULL,
      summary TEXT,
      required_depts TEXT NOT NULL,
      state VARCHAR(32) NOT NULL,
      version INT NOT NULL,
      round INT NOT NULL,
      created_by VARCHAR(128) NOT NULL,
      created_at BIGINT NOT NULL,
      collect_due_at BIGINT,
      signoff_due_at BIGINT,
      outcome_json TEXT
    )`,
  },
  {
    name: 'v002_create_dept_constraints',
    sql: `CREATE TABLE IF NOT EXISTS dept_constraints (
      proposal_id VARCHAR(64) NOT NULL,
      dept VARCHAR(32) NOT NULL,
      constraints_json TEXT NOT NULL,
      rationale TEXT,
      submitted_by VARCHAR(128) NOT NULL,
      version INT NOT NULL,
      PRIMARY KEY (proposal_id, dept)
    )`,
  },
  {
    name: 'v003_create_arbitrations',
    sql: `CREATE TABLE IF NOT EXISTS arbitrations (
      seq BIGINT AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(64) NOT NULL UNIQUE,
      proposal_id VARCHAR(64) NOT NULL,
      version INT NOT NULL,
      input_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at BIGINT NOT NULL
    )`,
  },
  {
    name: 'v004_create_signoffs',
    sql: `CREATE TABLE IF NOT EXISTS signoffs (
      seq BIGINT AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(64) NOT NULL UNIQUE,
      arbitration_id VARCHAR(64) NOT NULL,
      proposal_id VARCHAR(64) NOT NULL,
      dept VARCHAR(32) NOT NULL,
      solution_id VARCHAR(64) NOT NULL,
      decision VARCHAR(16) NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      reason TEXT,
      status VARCHAR(16) NOT NULL,
      created_at BIGINT NOT NULL
    )`,
  },
  {
    name: 'v005_create_audit_log',
    sql: `CREATE TABLE IF NOT EXISTS audit_log (
      seq BIGINT AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(64) NOT NULL UNIQUE,
      proposal_id VARCHAR(64),
      at BIGINT NOT NULL,
      actor VARCHAR(128) NOT NULL,
      via VARCHAR(64) NOT NULL,
      tool VARCHAR(64) NOT NULL,
      result TEXT NOT NULL,
      version INT
    )`,
  },
  {
    name: 'v006_audit_add_prev_hash',
    sql: `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS prev_hash VARCHAR(64) NOT NULL DEFAULT ''`,
  },
  {
    name: 'v007_audit_add_hash',
    sql: `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS hash VARCHAR(64) NOT NULL DEFAULT ''`,
  },
  {
    name: 'v008_audit_chain_unique',
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_chain ON audit_log (proposal_id, prev_hash)`,
  },
  {
    name: 'v009_create_requests',
    sql: `CREATE TABLE IF NOT EXISTS requests (
      seq BIGINT AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(64) NOT NULL UNIQUE,
      proposal_id VARCHAR(64) NOT NULL,
      kind VARCHAR(24) NOT NULL,
      from_dept VARCHAR(32),
      to_dept VARCHAR(32) NOT NULL,
      ref_id VARCHAR(64),
      body TEXT,
      status VARCHAR(16) NOT NULL,
      due_at BIGINT,
      created_at BIGINT NOT NULL,
      resolved_at BIGINT,
      resolved_by VARCHAR(128),
      answer TEXT
    )`,
  },
  {
    name: 'v010_proposals_add_scope_rev',
    sql: `ALTER TABLE proposals ADD COLUMN IF NOT EXISTS scope_rev INT NOT NULL DEFAULT 0`,
  },
  {
    name: 'v011_create_scope_revisions',
    sql: `CREATE TABLE IF NOT EXISTS scope_revisions (
      seq BIGINT AUTO_INCREMENT PRIMARY KEY,
      id VARCHAR(64) NOT NULL UNIQUE,
      proposal_id VARCHAR(64) NOT NULL,
      rev INT NOT NULL,
      proposed_by VARCHAR(128) NOT NULL,
      proposed_dept VARCHAR(32) NOT NULL,
      status VARCHAR(16) NOT NULL,
      payload_json TEXT NOT NULL,
      reason TEXT,
      archive_json TEXT,
      created_at BIGINT NOT NULL,
      due_at BIGINT,
      resolved_at BIGINT
    )`,
  },
  {
    name: 'v012_create_members',
    sql: `CREATE TABLE IF NOT EXISTS members (
      seq BIGINT AUTO_INCREMENT PRIMARY KEY,
      account_id VARCHAR(128) NOT NULL,
      dept VARCHAR(32) NOT NULL,
      added_by VARCHAR(128) NOT NULL,
      added_at BIGINT NOT NULL,
      UNIQUE (account_id, dept)
    )`,
  },
  {
    name: 'v013_create_admins',
    sql: `CREATE TABLE IF NOT EXISTS admins (
      account_id VARCHAR(128) NOT NULL PRIMARY KEY,
      added_by VARCHAR(128) NOT NULL,
      added_at BIGINT NOT NULL
    )`,
  },
  {
    name: 'v014_create_presence',
    sql: `CREATE TABLE IF NOT EXISTS presence (
      issue_key VARCHAR(32) NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      depts VARCHAR(200) NOT NULL,
      seen_at BIGINT NOT NULL,
      PRIMARY KEY (issue_key, account_id)
    )`,
  },
  { name: 'v015_idx_proposals_issue', sql: `CREATE INDEX IF NOT EXISTS idx_proposals_issue ON proposals (issue_key, created_at)` },
  { name: 'v016_idx_proposals_state', sql: `CREATE INDEX IF NOT EXISTS idx_proposals_state ON proposals (state)` },
  { name: 'v017_idx_requests_proposal', sql: `CREATE INDEX IF NOT EXISTS idx_requests_proposal ON requests (proposal_id, status)` },
  { name: 'v018_idx_arbitrations_proposal', sql: `CREATE INDEX IF NOT EXISTS idx_arbitrations_proposal ON arbitrations (proposal_id, seq)` },
  { name: 'v019_idx_signoffs_arbitration', sql: `CREATE INDEX IF NOT EXISTS idx_signoffs_arbitration ON signoffs (arbitration_id, seq)` },
  { name: 'v020_idx_scope_revisions_proposal', sql: `CREATE INDEX IF NOT EXISTS idx_scope_revisions_proposal ON scope_revisions (proposal_id, seq)` },
  {
    name: 'v021_create_settings',
    sql: `CREATE TABLE IF NOT EXISTS settings (
      k VARCHAR(64) NOT NULL PRIMARY KEY,
      v TEXT NOT NULL,
      updated_by VARCHAR(128) NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
  },
  {
    name: 'v022_create_delegations',
    sql: `CREATE TABLE IF NOT EXISTS delegations (
      from_account VARCHAR(128) NOT NULL PRIMARY KEY,
      to_account VARCHAR(128) NOT NULL,
      until_at BIGINT NOT NULL,
      set_by VARCHAR(128) NOT NULL,
      created_at BIGINT NOT NULL
    )`,
  },
  { name: 'v023_idx_delegations_to', sql: `CREATE INDEX IF NOT EXISTS idx_delegations_to ON delegations (to_account)` },
  {
    name: 'v024_create_drafts',
    sql: `CREATE TABLE IF NOT EXISTS drafts (
      proposal_id VARCHAR(64) NOT NULL,
      dept VARCHAR(32) NOT NULL,
      kind VARCHAR(32) NOT NULL,
      fields_json TEXT NOT NULL,
      updated_by VARCHAR(128) NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (proposal_id, dept, kind)
    )`,
  },
  {
    name: 'v025_create_evidence',
    sql: `CREATE TABLE IF NOT EXISTS evidence (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      proposal_id VARCHAR(64) NOT NULL,
      check_key VARCHAR(60) NOT NULL,
      dept VARCHAR(32) NOT NULL,
      url VARCHAR(500) NOT NULL,
      note VARCHAR(300),
      added_by VARCHAR(128) NOT NULL,
      added_at BIGINT NOT NULL
    )`,
  },
  { name: 'v026_idx_evidence_proposal', sql: `CREATE INDEX IF NOT EXISTS idx_evidence_proposal ON evidence (proposal_id, added_at)` },
  {
    name: 'v027_create_watchers',
    sql: `CREATE TABLE IF NOT EXISTS watchers (
      account_id VARCHAR(128) NOT NULL PRIMARY KEY,
      added_by VARCHAR(128) NOT NULL,
      added_at BIGINT NOT NULL
    )`,
  },
  {
    // Personal data: audit entries store a random reference per person, never the account id; this table maps the
    // reference back for display, and deleting a row (a closed Atlassian account) leaves the hash chain intact.
    name: 'v028_create_account_refs',
    sql: `CREATE TABLE IF NOT EXISTS account_refs (
      ref VARCHAR(40) NOT NULL PRIMARY KEY,
      account_id VARCHAR(128) NOT NULL UNIQUE,
      created_at BIGINT NOT NULL
    )`,
  },
]);
