/** Per-invocation cost counters: how many SQL statements and Jira calls an action made and how long they took in total. */
const c = { sql: 0, sqlMs: 0, jira: 0, jiraMs: 0 };

export const noteSql = (ms) => { c.sql += 1; c.sqlMs += ms; };
export const noteJira = (ms) => { c.jira += 1; c.jiraMs += ms; };
export const snapshot = () => ({ ...c });

/** Run fn and log one INFO line: action, total ms, and the SQL / Jira cost it incurred. */
export async function traced(name, fn) {
  const before = snapshot();
  const t0 = Date.now();
  try {
    return await fn();
  } finally {
    const a = snapshot();
    console.log(`INFO timing ${name} total=${Date.now() - t0}ms sql=${a.sql - before.sql}/${a.sqlMs - before.sqlMs}ms jira=${a.jira - before.jira}/${a.jiraMs - before.jiraMs}ms`);
  }
}
