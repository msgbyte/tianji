import { Prisma } from '@prisma/client';
import NodeSqlParser from 'node-sql-parser';

const { Parser } = NodeSqlParser;

export type SqlDialect = 'mysql' | 'postgresql';

const quotedIdentifierPathRegex =
  /^"[A-Za-z_][A-Za-z0-9_]*"(\."[A-Za-z_][A-Za-z0-9_]*")*$/;

export function quoteSqlIdentifierText(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function quoteSqlIdentifier(identifier: string) {
  return Prisma.raw(quoteSqlIdentifierText(identifier));
}

export function quoteSqlIdentifierPath(...parts: string[]) {
  if (parts.length === 0) {
    throw new Error('SQL identifier path must contain at least one part');
  }

  return Prisma.raw(parts.map(quoteSqlIdentifierText).join('.'));
}

export function assertQuotedSqlIdentifierPath(path: string) {
  if (!quotedIdentifierPathRegex.test(path)) {
    throw new Error('Invalid SQL identifier path');
  }

  return path;
}

/**
 * High-risk database built-in functions blocked in user-supplied read-only
 * warehouse queries (matched case-insensitively, regardless of schema prefix).
 */
export const BLOCKED_SQL_FUNCTIONS: ReadonlySet<string> = new Set([
  // PostgreSQL / MySQL server filesystem & large object access
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_dir',
  'pg_ls_logdir',
  'pg_ls_waldir',
  'pg_ls_tmpdir',
  'pg_ls_archive_statusdir',
  'pg_ls_logicalmapdir',
  'pg_ls_logicalsnapdir',
  'pg_ls_replslotdir',
  'pg_stat_file',
  'pg_write_file',
  'pg_file_write',
  'pg_file_unlink',
  'pg_file_rename',
  'lo_import',
  'lo_export',
  'lo_from_bytea',
  'lo_put',
  'lo_get',
  'lo_unlink',
  'lo_create',
  'lo_creat',
  'lo_open',
  'lo_write',
  'lo_read',
  'lo_truncate',
  'lo_truncate64',
  'loread',
  'lowrite',
  'load_file',

  // Cluster / session / config / sequence / replication / stats control
  'current_setting',
  'pg_current_logfile',
  'pg_tablespace_location',
  'pg_terminate_backend',
  'pg_cancel_backend',
  'pg_reload_conf',
  'pg_rotate_logfile',
  'pg_log_backend_memory_contexts',
  'pg_log_standby_snapshot',
  'pg_create_logical_replication_slot',
  'pg_create_physical_replication_slot',
  'pg_copy_logical_replication_slot',
  'pg_copy_physical_replication_slot',
  'pg_drop_replication_slot',
  'pg_sync_replication_slots',
  'pg_logical_slot_get_changes',
  'pg_logical_slot_peek_changes',
  'pg_logical_slot_get_binary_changes',
  'pg_logical_slot_peek_binary_changes',
  'pg_replication_origin_create',
  'pg_replication_origin_drop',
  'pg_replication_origin_advance',
  'pg_replication_origin_session_setup',
  'pg_replication_origin_session_reset',
  'pg_replication_origin_xact_setup',
  'pg_replication_origin_xact_reset',
  'pg_switch_wal',
  'pg_switch_xlog',
  'pg_backup_start',
  'pg_backup_stop',
  'pg_start_backup',
  'pg_stop_backup',
  'pg_promote',
  'pg_import_system_collations',
  'pg_export_snapshot',
  'pg_notify',
  'pg_stat_reset',
  'pg_stat_reset_shared',
  'pg_stat_reset_single_table_counters',
  'pg_stat_reset_single_function_counters',
  'pg_stat_reset_slru',
  'pg_stat_reset_replication_slot',
  'pg_stat_clear_snapshot',
  'brin_summarize_new_values',
  'brin_summarize_range',
  'brin_desummarize_range',
  'gin_clean_pending_list',
  'pg_advisory_lock',
  'pg_advisory_lock_shared',
  'pg_advisory_xact_lock',
  'pg_advisory_xact_lock_shared',
  'pg_try_advisory_lock',
  'pg_try_advisory_lock_shared',
  'pg_advisory_unlock',
  'pg_advisory_unlock_shared',
  'pg_advisory_unlock_all',
  'set_config',
  'setval',
  'nextval',
  'get_lock',
  'release_lock',
  'release_all_locks',
  'is_free_lock',
  'is_used_lock',
  'master_pos_wait',
  'source_pos_wait',
  'wait_for_executed_gtid_set',
  'wait_until_sql_thread_after_gtids',

  // External connections & dynamic SQL / XML dump helpers
  'dblink',
  'dblink_exec',
  'dblink_connect',
  'dblink_connect_u',
  'dblink_disconnect',
  'dblink_send_query',
  'dblink_open',
  'dblink_fetch',
  'dblink_get_result',
  'dblink_cancel_query',
  'query_to_xml',
  'query_to_xml_and_xmlschema',
  'query_to_xmlschema',
  'database_to_xml',
  'database_to_xml_and_xmlschema',
  'database_to_xmlschema',
  'schema_to_xml',
  'schema_to_xml_and_xmlschema',
  'schema_to_xmlschema',
  'table_to_xml',
  'table_to_xml_and_xmlschema',
  'table_to_xmlschema',
  'cursor_to_xml',
  'cursor_to_xmlschema',

  // Sleep / DoS / OS command UDFs
  'pg_sleep',
  'pg_sleep_for',
  'pg_sleep_until',
  'sleep',
  'benchmark',
  'sys_exec',
  'sys_eval',
  'xp_cmdshell',
]);

const FORBIDDEN_AST_STATEMENT_TYPES = new Set([
  'insert',
  'update',
  'delete',
  'replace',
  'drop',
  'create',
  'alter',
  'truncate',
  'grant',
  'revoke',
  'call',
  'exec',
  'execute',
  'do',
  'copy',
  'set',
  'lock',
  'unlock',
  'prepare',
  'deallocate',
  'merge',
  'load',
  'use',
  'rename',
  'show',
  'explain',
  'analyze',
  'vacuum',
  'reindex',
  'cluster',
  'comment',
  'begin',
  'commit',
  'rollback',
  'savepoint',
  'release',
  'transaction',
]);

interface SqlToken {
  type:
    | 'word'
    | 'quoted_ident'
    | 'string'
    | 'semicolon'
    | 'lparen'
    | 'rparen'
    | 'dot'
    | 'other';
  value: string;
  start: number;
  end: number;
}

const PG_DOLLAR_TAG_REGEX = /^\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?\$/;

function countTrailingBackslashes(text: string, endExclusive: number): number {
  let count = 0;
  let idx = endExclusive - 1;
  while (idx >= 0 && text[idx] === '\\') {
    count += 1;
    idx -= 1;
  }
  return count;
}

function isIdentChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_$]/.test(ch));
}

function isIdentStart(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z_]/.test(ch));
}

/**
 * Lightweight dialect-accurate SQL lexical scanner.
 * Returns null if the input contains unclosed literals/comments, null bytes,
 * MySQL conditional executable comments, Unicode-escaped identifier tricks,
 * or backslash-quote escapes that diverge from node-sql-parser.
 */
function scanSqlTokens(sql: string, dialect: SqlDialect): SqlToken[] | null {
  if (sql.includes('\0')) {
    return null;
  }

  const tokens: SqlToken[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Single-line -- comment
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // MySQL # line comment
    if (dialect === 'mysql' && ch === '#') {
      i += 1;
      while (i < len && sql[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && sql[i + 1] === '*') {
      // Reject MySQL version-conditional executable comments /*! ... */
      if (sql[i + 2] === '!') {
        return null;
      }

      if (dialect === 'postgresql') {
        // PostgreSQL supports nested /* /* */ */ block comments
        let depth = 1;
        i += 2;
        while (i < len && depth > 0) {
          if (sql[i] === '/' && sql[i + 1] === '*') {
            depth += 1;
            i += 2;
          } else if (sql[i] === '*' && sql[i + 1] === '/') {
            depth -= 1;
            i += 2;
          } else {
            i += 1;
          }
        }
        if (depth !== 0) {
          return null;
        }
      } else {
        const closeIdx = sql.indexOf('*/', i + 2);
        if (closeIdx === -1) {
          return null;
        }
        i = closeIdx + 2;
      }
      continue;
    }

    // Reject PostgreSQL Unicode escape literals/identifiers (U&'...', U&"...")
    // which can smuggle blocked function names past parsers/scanners.
    if (
      dialect === 'postgresql' &&
      (ch === 'u' || ch === 'U') &&
      sql[i + 1] === '&' &&
      (sql[i + 2] === "'" || sql[i + 2] === '"') &&
      !isIdentChar(sql[i - 1])
    ) {
      return null;
    }

    // PostgreSQL C-style escape strings E'...' / e'...'
    if (
      dialect === 'postgresql' &&
      (ch === 'e' || ch === 'E') &&
      sql[i + 1] === "'" &&
      !isIdentChar(sql[i - 1])
    ) {
      const start = i;
      i += 2;
      let closed = false;
      while (i < len) {
        if (sql[i] === '\\') {
          // Reject \' or \\' inside E'...' because node-sql-parser does not
          // parse PostgreSQL E'...' escape strings reliably.
          if (sql[i + 1] === "'") {
            return null;
          }
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return null;
      }
      tokens.push({ type: 'string', value: sql.slice(start, i), start, end: i });
      continue;
    }

    // PostgreSQL dollar-quoted strings $$...$$ or $tag$...$tag$
    if (dialect === 'postgresql' && ch === '$') {
      const match = PG_DOLLAR_TAG_REGEX.exec(sql.slice(i));
      if (match) {
        const tag = match[0];
        const start = i;
        const closeIdx = sql.indexOf(tag, i + tag.length);
        if (closeIdx === -1) {
          return null;
        }
        i = closeIdx + tag.length;
        tokens.push({
          type: 'string',
          value: sql.slice(start, i),
          start,
          end: i,
        });
        continue;
      }
    }

    // Single-quoted string literal '...'
    if (ch === "'") {
      const start = i;
      i += 1;
      let closed = false;

      if (dialect === 'postgresql') {
        // Under standard_conforming_strings = on (PG default), backslash is
        // literal and ONLY '' escapes a single quote.
        while (i < len) {
          if (sql[i] === "'") {
            // An odd number of backslashes directly before ' causes
            // node-sql-parser (which treats \' as escaped) to desync from PG.
            if (countTrailingBackslashes(sql, i) % 2 === 1) {
              return null;
            }
            if (sql[i + 1] === "'") {
              i += 2;
              continue;
            }
            i += 1;
            closed = true;
            break;
          }
          i += 1;
        }
      } else {
        // MySQL default treats \' as an escaped quote, while NO_BACKSLASH_ESCAPES
        // treats \ as literal. Track any \' so ambiguous stacked/function text
        // cannot slip past if NO_BACKSLASH_ESCAPES is active on the server.
        let escapedQuoteOffset = -1;
        while (i < len) {
          if (sql[i] === '\\') {
            if (sql[i + 1] === "'" && escapedQuoteOffset === -1) {
              escapedQuoteOffset = i + 2;
            }
            i += 2;
            continue;
          }
          if (sql[i] === "'") {
            if (sql[i + 1] === "'") {
              i += 2;
              continue;
            }
            i += 1;
            closed = true;
            break;
          }
          i += 1;
        }
        if (closed && escapedQuoteOffset !== -1) {
          const remainder = sql.slice(escapedQuoteOffset, i - 1);
          if (remainder.includes(';')) {
            return null;
          }
          const lowerRemainder = remainder.toLowerCase();
          for (const fn of BLOCKED_SQL_FUNCTIONS) {
            if (lowerRemainder.includes(fn)) {
              return null;
            }
          }
        }
      }

      if (!closed) {
        return null;
      }
      tokens.push({ type: 'string', value: sql.slice(start, i), start, end: i });
      continue;
    }

    // Double-quoted identifier (PG) or string/ANSI_QUOTES identifier (MySQL)
    if (ch === '"') {
      const start = i;
      i += 1;
      let unescaped = '';
      let closed = false;

      if (dialect === 'postgresql') {
        while (i < len) {
          if (sql[i] === '"') {
            if (sql[i + 1] === '"') {
              unescaped += '"';
              i += 2;
              continue;
            }
            i += 1;
            closed = true;
            break;
          }
          unescaped += sql[i];
          i += 1;
        }
      } else {
        let escapedQuoteOffset = -1;
        while (i < len) {
          if (sql[i] === '\\') {
            if (sql[i + 1] === '"' && escapedQuoteOffset === -1) {
              escapedQuoteOffset = i + 2;
            }
            if (i + 1 < len) {
              unescaped += sql[i + 1];
            }
            i += 2;
            continue;
          }
          if (sql[i] === '"') {
            if (sql[i + 1] === '"') {
              unescaped += '"';
              i += 2;
              continue;
            }
            i += 1;
            closed = true;
            break;
          }
          unescaped += sql[i];
          i += 1;
        }
        if (closed && escapedQuoteOffset !== -1) {
          const remainder = sql.slice(escapedQuoteOffset, i - 1);
          if (remainder.includes(';')) {
            return null;
          }
        }
      }

      if (!closed) {
        return null;
      }
      tokens.push({
        type: 'quoted_ident',
        value: unescaped,
        start,
        end: i,
      });
      continue;
    }

    // MySQL backtick-quoted identifier `...`
    if (dialect === 'mysql' && ch === '`') {
      const start = i;
      i += 1;
      let unescaped = '';
      let closed = false;
      while (i < len) {
        if (sql[i] === '`') {
          if (sql[i + 1] === '`') {
            unescaped += '`';
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        unescaped += sql[i];
        i += 1;
      }
      if (!closed) {
        return null;
      }
      tokens.push({
        type: 'quoted_ident',
        value: unescaped,
        start,
        end: i,
      });
      continue;
    }

    // Punctuation
    if (ch === ';') {
      tokens.push({ type: 'semicolon', value: ';', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '.') {
      tokens.push({ type: 'dot', value: '.', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // Unquoted keyword / identifier
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentChar(sql[i])) {
        i += 1;
      }
      tokens.push({ type: 'word', value: sql.slice(start, i), start, end: i });
      continue;
    }

    // Any other single character (digits, operators, commas, etc.)
    tokens.push({ type: 'other', value: ch, start: i, end: i + 1 });
    i += 1;
  }

  return tokens;
}

function hasForbiddenLexerConstruct(tokens: SqlToken[]): boolean {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    // Any blocked function name followed by '(' (covers schema-qualified,
    // quoted, and comment-separated calls independently of node-sql-parser)
    if (
      (token.type === 'word' || token.type === 'quoted_ident') &&
      tokens[i + 1]?.type === 'lparen' &&
      BLOCKED_SQL_FUNCTIONS.has(token.value.toLowerCase())
    ) {
      return true;
    }

    if (token.type !== 'word') {
      continue;
    }

    const lower = token.value.toLowerCase();
    const next = tokens[i + 1];
    const nextLower = next?.type === 'word' ? next.value.toLowerCase() : '';
    const third = tokens[i + 2];
    const thirdLower = third?.type === 'word' ? third.value.toLowerCase() : '';
    const fourth = tokens[i + 3];
    const fourthLower =
      fourth?.type === 'word' ? fourth.value.toLowerCase() : '';

    // INTO OUTFILE / INTO DUMPFILE
    if (
      lower === 'into' &&
      (nextLower === 'outfile' || nextLower === 'dumpfile')
    ) {
      return true;
    }

    // Row locking clauses: FOR UPDATE / FOR SHARE / FOR NO KEY UPDATE / FOR KEY SHARE
    if (lower === 'for') {
      if (nextLower === 'update' || nextLower === 'share') {
        return true;
      }
      if (
        nextLower === 'no' &&
        thirdLower === 'key' &&
        fourthLower === 'update'
      ) {
        return true;
      }
      if (nextLower === 'key' && thirdLower === 'share') {
        return true;
      }
    }

    // MySQL LOCK IN SHARE MODE
    if (
      lower === 'lock' &&
      nextLower === 'in' &&
      thirdLower === 'share' &&
      fourthLower === 'mode'
    ) {
      return true;
    }
  }

  return false;
}

function extractAstFunctionNames(nameNode: unknown): string[] {
  if (typeof nameNode === 'string') {
    return [nameNode.toLowerCase()];
  }
  if (Array.isArray(nameNode)) {
    return nameNode.flatMap(extractAstFunctionNames);
  }
  if (nameNode && typeof nameNode === 'object') {
    const record = nameNode as Record<string, unknown>;
    const names: string[] = [];
    if (typeof record.value === 'string') {
      names.push(record.value.toLowerCase());
    }
    if (record.name !== undefined) {
      names.push(...extractAstFunctionNames(record.name));
    }
    return names;
  }
  return [];
}

function isSafeSelectAst(root: unknown): boolean {
  if (!root || typeof root !== 'object') {
    return false;
  }

  const rootRecord = root as Record<string, unknown>;
  if (rootRecord.type !== 'select') {
    return false;
  }

  const visited = new Set<object>();

  const walk = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') {
      return true;
    }

    if (visited.has(node)) {
      return true;
    }
    visited.add(node);

    if (Array.isArray(node)) {
      return node.every(walk);
    }

    const record = node as Record<string, unknown>;

    if (
      typeof record.type === 'string' &&
      FORBIDDEN_AST_STATEMENT_TYPES.has(record.type.toLowerCase())
    ) {
      return false;
    }

    // Reject data-modifying CTEs (WITH ... AS (INSERT/UPDATE/DELETE ...))
    if (Array.isArray(record.with)) {
      for (const cte of record.with) {
        if (!cte || typeof cte !== 'object') {
          return false;
        }
        const stmt = (cte as Record<string, unknown>).stmt as
          | Record<string, unknown>
          | undefined;
        const innerAst =
          stmt && typeof stmt.ast === 'object' && stmt.ast !== null
            ? (stmt.ast as Record<string, unknown>)
            : stmt;
        if (!innerAst || innerAst.type !== 'select') {
          return false;
        }
      }
    }

    if (record.type === 'select') {
      // Reject SELECT ... INTO table / INTO OUTFILE / INTO DUMPFILE / INTO @var
      if (record.into && typeof record.into === 'object') {
        const intoObj = record.into as Record<string, unknown>;
        if (
          intoObj.type ||
          intoObj.keyword ||
          intoObj.expr ||
          intoObj.position != null
        ) {
          return false;
        }
      }

      // Reject locking clauses
      if (record.locking_read || record.for_update) {
        return false;
      }
    }

    // Reject blocked built-in functions (including schema-qualified/quoted forms)
    if (record.type === 'function' || record.type === 'aggr_func') {
      const names = extractAstFunctionNames(record.name);
      if (names.some((name) => BLOCKED_SQL_FUNCTIONS.has(name))) {
        return false;
      }
    }

    for (const value of Object.values(record)) {
      if (!walk(value)) {
        return false;
      }
    }

    return true;
  };

  return walk(rootRecord);
}

function hasTopLevelLimit(root: Record<string, unknown>): boolean {
  let current: Record<string, unknown> | null = root;
  while (current && current._next && typeof current._next === 'object') {
    current = current._next as Record<string, unknown>;
  }

  const limit = current?.limit as { value?: unknown[] } | null | undefined;
  return Boolean(limit && Array.isArray(limit.value) && limit.value.length > 0);
}

interface ParsedReadOnlyQuery {
  cleanedSql: string;
  hasLimit: boolean;
}

function parseSingleReadOnlySelectForDialect(
  sql: string,
  dialect: SqlDialect
): ParsedReadOnlyQuery | null {
  const tokens = scanSqlTokens(sql, dialect);
  if (!tokens || tokens.length === 0) {
    return null;
  }

  // Reject any semicolon except an optional single trailing semicolon
  let cleanedSql = sql.trim();
  const lastToken = tokens[tokens.length - 1];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type === 'semicolon') {
      if (i !== tokens.length - 1) {
        return null;
      }
      cleanedSql = sql.slice(0, lastToken.start).trim();
    }
  }

  const effectiveTokens =
    lastToken.type === 'semicolon' ? tokens.slice(0, -1) : tokens;
  if (effectiveTokens.length === 0 || !cleanedSql) {
    return null;
  }

  const firstToken = effectiveTokens[0];
  if (firstToken.type !== 'word') {
    return null;
  }
  const firstWord = firstToken.value.toLowerCase();
  if (firstWord !== 'select' && firstWord !== 'with') {
    return null;
  }

  if (hasForbiddenLexerConstruct(effectiveTokens)) {
    return null;
  }

  const parser = new Parser();
  const database = dialect === 'postgresql' ? 'Postgresql' : 'MySQL';

  try {
    const ast = parser.astify(cleanedSql, { database });
    const statements = Array.isArray(ast) ? ast : [ast];
    if (statements.length !== 1) {
      return null;
    }

    const root = statements[0] as unknown as Record<string, unknown>;
    if (!isSafeSelectAst(root)) {
      return null;
    }

    return {
      cleanedSql,
      hasLimit: hasTopLevelLimit(root),
    };
  } catch {
    return null;
  }
}

export function validateSqlIsQuery(sql: string, dialect?: SqlDialect): boolean {
  if (typeof sql !== 'string') {
    return false;
  }

  if (dialect) {
    return parseSingleReadOnlySelectForDialect(sql, dialect) !== null;
  }

  return (
    parseSingleReadOnlySelectForDialect(sql, 'postgresql') !== null &&
    parseSingleReadOnlySelectForDialect(sql, 'mysql') !== null
  );
}

/**
 * Validate a user-supplied warehouse query for a specific dialect, strip any
 * single trailing semicolon, and append a default LIMIT when the top-level
 * SELECT does not already specify one (via AST inspection rather than substring
 * matching, and prefixed with a newline so trailing line comments cannot
 * swallow the injected LIMIT).
 */
export function prepareReadOnlySelectSql(
  sql: string,
  dialect: SqlDialect,
  defaultLimit = 1000
): { sql: string; hasLimit: boolean } {
  const parsed = parseSingleReadOnlySelectForDialect(sql, dialect);
  if (!parsed) {
    throw new Error('Invalid SQL, should only allow read-only SELECT statements');
  }

  const finalSql = parsed.hasLimit
    ? parsed.cleanedSql
    : `${parsed.cleanedSql}\nLIMIT ${defaultLimit}`;

  return {
    sql: finalSql,
    hasLimit: parsed.hasLimit,
  };
}
