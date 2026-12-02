/**
 * Read-only SQL validator for the interactive SQL Lab.
 * Ensures only safe inspection/analytical queries run in the lab.
 */

const ALLOWED_STARTS = /^(SELECT|WITH|EXPLAIN|SHOW|DESCRIBE|DESC)\b/i;

const FORBIDDEN_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|GRANT|REVOKE|CALL|SET|LOAD|LOCK|UNLOCK|RENAME|HANDLER|PREPARE|EXECUTE|DEALLOCATE|INTO\s+OUTFILE|INTO\s+DUMPFILE)\b/i;

function stripCommentsAndStrings(sql) {
  // Remove block comments, line comments, and quoted literals before keyword checks
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--.*$/gm, ' ')
    .replace(/#.*$/gm, ' ')
    .replace(/'(?:''|\\'|[^'])*'/g, "''")
    .replace(/"(?:""|\\"|[^"])*"/g, '""');
}

function validateReadOnlySql(rawSql) {
  if (typeof rawSql !== 'string') {
    return { valid: false, error: 'SQL query must be a string.' };
  }

  const trimmed = rawSql.trim().replace(/;+\s*$/, '');
  if (!trimmed) {
    return { valid: false, error: 'SQL query cannot be empty.' };
  }

  const sanitized = stripCommentsAndStrings(trimmed).trim();

  if (sanitized.includes(';')) {
    return { valid: false, error: 'Only a single SQL statement is allowed per execution.' };
  }

  if (!ALLOWED_STARTS.test(sanitized)) {
    return {
      valid: false,
      error: 'SQL Lab is read-only. Only SELECT, WITH, EXPLAIN, SHOW, and DESCRIBE queries are permitted.'
    };
  }

  const forbiddenMatch = sanitized.match(FORBIDDEN_KEYWORDS);
  if (forbiddenMatch) {
    return {
      valid: false,
      error: `Write or DDL keyword "${forbiddenMatch[1].toUpperCase()}" is not permitted in the read-only SQL Lab.`
    };
  }

  const canExplain = /^(SELECT|WITH)\b/i.test(sanitized);
  return { valid: true, sql: trimmed, canExplain };
}

module.exports = {
  validateReadOnlySql,
  stripCommentsAndStrings
};
