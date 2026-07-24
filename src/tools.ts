import { z } from "zod";
import { runReadOnlyQuery } from "./db.js";

/**
 * Columns from `users` that are safe to return to an agent.
 * Deliberately excludes: password_hash, otp_code, otp_expires_at.
 */
const SAFE_USER_COLUMNS = `
  id, email, role, secondary_role, first_name, last_name, staff_role,
  reg_no, level, verified, active, must_change_password,
  exam_bypass_granted, exam_bypass_reason, last_login_at,
  pending_approval, is_notifications_owner, created_at, updated_at
`;

const MAX_ROWS = 200;

function clampLimit(limit?: number): number {
  if (!limit || limit <= 0) return 50;
  return Math.min(limit, MAX_ROWS);
}

export const toolDefinitions = [
  {
    name: "list_schema_tables",
    description:
      "Lists all ClinAssess tables in the public schema with row count estimates. Use this first to orient yourself in the database.",
    inputSchema: z.object({}),
    handler: async () => {
      const rows = await runReadOnlyQuery(`
        select relname as table_name, n_live_tup as approx_row_count
        from pg_stat_user_tables
        order by relname asc
      `);
      return rows;
    },
  },
  {
    name: "describe_table",
    description:
      "Returns column names, types, and nullability for a given ClinAssess table. Use before writing a raw_sql_query against an unfamiliar table.",
    inputSchema: z.object({
      table_name: z.string().describe("Exact Postgres table name, e.g. 'assessments', 'users', 'student_histories'"),
    }),
    handler: async ({ table_name }: { table_name: string }) => {
      const rows = await runReadOnlyQuery(
        `select column_name, data_type, is_nullable, column_default
         from information_schema.columns
         where table_schema = 'public' and table_name = $1
         order by ordinal_position`,
        [table_name],
      );
      if (rows.length === 0) {
        return { error: `No table named '${table_name}' found in public schema.` };
      }
      return rows;
    },
  },
  {
    name: "get_users",
    description:
      "Query ClinAssess users (students, staff, admins). Excludes credentials (password_hash, otp_code) by design. Filter by role, reg_no, email, or active/verified/pending status.",
    inputSchema: z.object({
      role: z.enum(["super_admin", "admin", "staff", "student"]).optional(),
      reg_no: z.string().optional().describe("Exact student/staff registration number"),
      email: z.string().optional().describe("Exact email match"),
      pending_approval: z.boolean().optional(),
      active: z.boolean().optional(),
      search_name: z.string().optional().describe("Case-insensitive partial match on first or last name"),
      limit: z.number().int().optional(),
    }),
    handler: async (args: any) => {
      const conditions: string[] = [];
      const params: any[] = [];
      let i = 1;

      if (args.role) { conditions.push(`role = $${i++}`); params.push(args.role); }
      if (args.reg_no) { conditions.push(`reg_no = $${i++}`); params.push(args.reg_no); }
      if (args.email) { conditions.push(`email = $${i++}`); params.push(args.email); }
      if (args.pending_approval !== undefined) { conditions.push(`pending_approval = $${i++}`); params.push(args.pending_approval); }
      if (args.active !== undefined) { conditions.push(`active = $${i++}`); params.push(args.active); }
      if (args.search_name) {
        conditions.push(`(first_name ilike $${i} or last_name ilike $${i})`);
        params.push(`%${args.search_name}%`);
        i++;
      }

      const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
      const limit = clampLimit(args.limit);

      const rows = await runReadOnlyQuery(
        `select ${SAFE_USER_COLUMNS} from users ${where} order by created_at desc limit ${limit}`,
        params,
      );
      return rows;
    },
  },
  {
    name: "get_assessments",
    description:
      "Query clinical assessments (end_rotation, pre_fqe, final, fqe_long_case, etc.) with scores, examiner, site, and fraud/lock flags. Filter by student, type, site, department, or date range.",
    inputSchema: z.object({
      student_id: z.string().optional(),
      reg_no: z.string().optional(),
      assessment_type: z.string().optional(),
      site: z.string().optional(),
      department: z.string().optional(),
      fraud_flagged: z.boolean().optional(),
      date_from: z.string().optional().describe("ISO date, inclusive"),
      date_to: z.string().optional().describe("ISO date, inclusive"),
      limit: z.number().int().optional(),
    }),
    handler: async (args: any) => {
      const conditions: string[] = [];
      const params: any[] = [];
      let i = 1;

      if (args.student_id) { conditions.push(`student_id = $${i++}`); params.push(args.student_id); }
      if (args.reg_no) { conditions.push(`reg_no = $${i++}`); params.push(args.reg_no); }
      if (args.assessment_type) { conditions.push(`assessment_type = $${i++}`); params.push(args.assessment_type); }
      if (args.site) { conditions.push(`site = $${i++}`); params.push(args.site); }
      if (args.department) { conditions.push(`department = $${i++}`); params.push(args.department); }
      if (args.fraud_flagged !== undefined) { conditions.push(`fraud_flagged = $${i++}`); params.push(args.fraud_flagged); }
      if (args.date_from) { conditions.push(`date >= $${i++}`); params.push(args.date_from); }
      if (args.date_to) { conditions.push(`date <= $${i++}`); params.push(args.date_to); }

      const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
      const limit = clampLimit(args.limit);

      const rows = await runReadOnlyQuery(
        `select id, student_id, student_name, reg_no, level, assessment_type, site, department,
                date, examiner, raw_score, max_score, cat2_score, final_score, comment,
                trimester, synced, edit_count, fraud_flagged, fraud_reason, locked, created_at
         from assessments ${where} order by date desc limit ${limit}`,
        params,
      );
      return rows;
    },
  },
  {
    name: "get_student_histories",
    description:
      "Query student clinical case history submissions (used for plagiarism scanning and clinical relevance checks).",
    inputSchema: z.object({
      student_id: z.string().optional(),
      reg_no: z.string().optional(),
      site: z.string().optional(),
      limit: z.number().int().optional(),
    }),
    handler: async (args: any) => {
      const conditions: string[] = [];
      const params: any[] = [];
      let i = 1;

      if (args.student_id) { conditions.push(`student_id = $${i++}`); params.push(args.student_id); }
      if (args.reg_no) { conditions.push(`reg_no = $${i++}`); params.push(args.reg_no); }
      if (args.site) { conditions.push(`site = $${i++}`); params.push(args.site); }

      const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
      const limit = clampLimit(args.limit);

      const rows = await runReadOnlyQuery(
        `select * from student_histories ${where} order by created_at desc limit ${limit}`,
        params,
      );
      return rows;
    },
  },
  {
    name: "get_plagiarism_scans",
    description:
      "Query plagiarism scan runs (status, progress, pairs checked) and optionally their flagged pairs above a similarity score threshold.",
    inputSchema: z.object({
      scan_id: z.string().optional(),
      status: z.string().optional().describe("e.g. 'running', 'completed', 'failed'"),
      include_pairs: z.boolean().optional().describe("If true and scan_id is given, also returns scan pairs"),
      min_score: z.number().optional().describe("Only used with include_pairs; filters pairs by similarity score"),
      limit: z.number().int().optional(),
    }),
    handler: async (args: any) => {
      const conditions: string[] = [];
      const params: any[] = [];
      let i = 1;
      if (args.scan_id) { conditions.push(`id = $${i++}`); params.push(args.scan_id); }
      if (args.status) { conditions.push(`status = $${i++}`); params.push(args.status); }
      const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
      const limit = clampLimit(args.limit);

      const scans = await runReadOnlyQuery(
        `select * from plagiarism_scans ${where} order by started_at desc limit ${limit}`,
        params,
      );

      if (args.include_pairs && args.scan_id) {
        const pairConditions = [`scan_id = $1`];
        const pairParams: any[] = [args.scan_id];
        if (args.min_score !== undefined) {
          pairConditions.push(`score >= $2`);
          pairParams.push(args.min_score);
        }
        const pairs = await runReadOnlyQuery(
          `select * from plagiarism_scan_pairs where ${pairConditions.join(" and ")} order by score desc limit ${MAX_ROWS}`,
          pairParams,
        );
        return { scans, pairs };
      }

      return { scans };
    },
  },
  {
    name: "get_issues",
    description: "Query user-reported issues/bugs (status, reporter, resolution).",
    inputSchema: z.object({
      status: z.enum(["open", "in_progress", "resolved", "closed"]).optional(),
      student_id: z.string().optional(),
      limit: z.number().int().optional(),
    }),
    handler: async (args: any) => {
      const conditions: string[] = [];
      const params: any[] = [];
      let i = 1;
      if (args.status) { conditions.push(`status = $${i++}`); params.push(args.status); }
      if (args.student_id) { conditions.push(`student_id = $${i++}`); params.push(args.student_id); }
      const where = conditions.length ? `where ${conditions.join(" and ")}` : "";
      const limit = clampLimit(args.limit);

      const rows = await runReadOnlyQuery(
        `select * from issues ${where} order by created_at desc limit ${limit}`,
        params,
      );
      return rows;
    },
  },
  {
    name: "get_dashboard_stats",
    description:
      "Returns aggregate counts useful for a quick health check: total users by role, total assessments, open issues, running plagiarism scans, pending approvals.",
    inputSchema: z.object({}),
    handler: async () => {
      const [userCounts, assessmentCount, openIssues, runningScan, pending] = await Promise.all([
        runReadOnlyQuery(`select role, count(*)::int as count from users group by role`),
        runReadOnlyQuery(`select count(*)::int as count from assessments`),
        runReadOnlyQuery(`select count(*)::int as count from issues where status in ('open','in_progress')`),
        runReadOnlyQuery(`select count(*)::int as count from plagiarism_scans where status = 'running'`),
        runReadOnlyQuery(`select count(*)::int as count from users where pending_approval = true`),
      ]);
      return {
        users_by_role: userCounts,
        total_assessments: assessmentCount[0]?.count ?? 0,
        open_issues: openIssues[0]?.count ?? 0,
        running_plagiarism_scans: runningScan[0]?.count ?? 0,
        pending_approvals: pending[0]?.count ?? 0,
      };
    },
  },
  {
    name: "raw_sql_query",
    description:
      "Runs an arbitrary read-only SQL query against the ClinAssess database for cases the structured tools don't cover. " +
      "Enforced as SELECT-only: the query runs inside a READ ONLY transaction, so any write attempt is rejected by Postgres " +
      "itself. Never returns users.password_hash or otp columns -- avoid selecting '*' from users; use get_users instead. " +
      "Results capped at 200 rows.",
    inputSchema: z.object({
      sql: z.string().describe("A single SELECT statement. Do not include a trailing semicolon plus additional statements."),
    }),
    handler: async ({ sql }: { sql: string }) => {
      const trimmed = sql.trim().replace(/;+\s*$/, "");
      const lower = trimmed.toLowerCase();

      if (!lower.startsWith("select") && !lower.startsWith("with")) {
        return { error: "Only SELECT (or SELECT-based WITH) statements are allowed." };
      }
      if (/;/.test(trimmed)) {
        return { error: "Multiple statements are not allowed." };
      }
      if (/password_hash|otp_code|otp_expires_at/i.test(trimmed)) {
        return { error: "Querying credential columns (password_hash, otp_code, otp_expires_at) is not allowed." };
      }

      const limited = /limit\s+\d+/i.test(trimmed) ? trimmed : `${trimmed} limit ${MAX_ROWS}`;

      try {
        const rows = await runReadOnlyQuery(limited);
        return rows;
      } catch (err: any) {
        return { error: err.message ?? String(err) };
      }
    },
  },
];
