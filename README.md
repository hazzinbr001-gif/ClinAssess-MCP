# clinassess-mcp

Remote MCP server exposing ClinAssess (Kabarak University School of Medicine
clinical assessment platform) Postgres/Supabase data to any MCP-compatible
agent over HTTP.

Built from the actual schema in `Clinicall-assessment-backend`
(`lib/db/src/schema/*`) — table/column names here are real, not guessed.

## What it exposes

Read-only tools, all enforced via a Postgres `READ ONLY` transaction
(not just a text check):

- `list_schema_tables` — table names + row counts
- `describe_table` — columns for a given table
- `get_users` — students/staff/admins; excludes `password_hash`/`otp_code`
- `get_assessments` — clinical assessments with scores, fraud/lock flags
- `get_student_histories` — case history submissions
- `get_plagiarism_scans` — scan runs + flagged pairs
- `get_issues` — reported bugs/issues
- `get_dashboard_stats` — aggregate counts
- `raw_sql_query` — guarded arbitrary SELECT (no writes, no credential
  columns, 200-row cap)

## Local setup

```bash
npm install
cp .env.example .env
# edit .env: set DATABASE_URL (same Supabase pooler URL as the backend uses)
# and MCP_ACCESS_TOKEN (generate with: openssl rand -hex 32)
npm run dev
```

Note: this was scaffolded without network access, so `npm install` and the
TypeScript build have **not** been run yet. The `@modelcontextprotocol/sdk`
API (`registerTool`, `StreamableHTTPServerTransport`) matches the SDK as of
mid-2025 training data — if the SDK has since changed shape, `npm run build`
will surface it as type errors. Fix those before deploying.

## Deploy to Fly.io

Same region/pattern as `clinicall-assessment-backend`.

```bash
fly launch --copy-config --name clinassess-mcp --no-deploy
fly secrets set \
  DATABASE_URL="postgresql://postgres.sltzjeoitmyiogkrhtcv:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres" \
  MCP_ACCESS_TOKEN="$(openssl rand -hex 32)"
fly deploy
```

Confirm it's up:

```bash
curl https://clinassess-mcp.fly.dev/healthz
```

## Connecting an agent

Point any MCP-over-HTTP client at:

```
URL:     https://clinassess-mcp.fly.dev/mcp
Header:  Authorization: Bearer <MCP_ACCESS_TOKEN>
```

For Claude Code, add to your MCP config:

```json
{
  "mcpServers": {
    "clinassess": {
      "url": "https://clinassess-mcp.fly.dev/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_ACCESS_TOKEN>"
      }
    }
  }
}
```

## Security notes

- `MCP_ACCESS_TOKEN` is required in production — the server logs a warning
  and runs unauthenticated if it's unset. Never deploy publicly without it.
- All queries run inside a `READ ONLY` Postgres transaction, so this server
  cannot write to the database even if a query text check is bypassed.
- `get_users` and `raw_sql_query` both actively block credential columns
  (`password_hash`, `otp_code`, `otp_expires_at`).
- Rotate `MCP_ACCESS_TOKEN` via `fly secrets set` if it ever leaks.
