# Funnel counters (operator baseline)

The epic (prism#251) needs a baseline: signups, first outputs, and the time
between them. prism has no third-party telemetry, so the counts live in this
instance's D1 and you read them with `wrangler d1 execute`. There is no HTTP
route for this, on purpose: prism has no operator role, and a read route would
need a new credential.

## What is stored

| Where | What | Identity |
| --- | --- | --- |
| `users.first_output_at` | When that account first got a finished output. Set once. | The account's own row. Account deletion removes it. |
| `funnel_daily` | One row per UTC day: `signups`, `first_outputs`, and five time buckets. | None. No account id, IP, user agent, model id, conversation id or text. |

The daily table survives account deletion because it names no one. The
per-account column does not, because it is on the `users` row.

## What counts

- **Signup:** counted after the `users` insert succeeds. A refused or failed
  signup is not counted.
- **First output:** the first finished (`done`) row with something to show, for
  any model type, including a video or music job when it finishes. Counted once
  per account: the counter moves only when the `UPDATE ... WHERE
  first_output_at IS NULL` changed a row, so a second output, a retry or a race
  cannot count twice.
- **Time to first output:** `first_output_at` minus the account's `created_at`.
- A counter error never fails a signup or a chat. It is logged as a count-only
  warning line (`funnel counter ... failed`), with no account id or text.

## Limits (read these before you quote a number)

- **The counts include bots.** Signup is rate limited per IP, with no bot check
  until the Sprint 2 work lands. Anyone can write the baseline.
- **Access mode has no signups to count.** With `AUTH_MODE=access` there are no
  `users` rows, so every counter stays at zero.
- **The buckets give a bucket, not a value.** The durable query returns the
  bucket that holds the median (the lower median when the middle falls between
  two buckets). The exact query reads `users`, so it leaves out accounts that
  were deleted.
- **Windows differ.** The exact query is a rolling 7 x 24 hours on
  `first_output_at`. The daily queries cover the 7 UTC days ending today, and
  today is partial.
- Counts start when the migration is applied. Earlier activity is not
  back-filled, so accounts that already had outputs are not counted.

## Queries

Save a query to a file and run it against production (`--remote`) or a local
database (`--local`). Replace `skyphusion-llm` with your D1 database name if you
changed it:

```sh
npx wrangler d1 execute skyphusion-llm --remote --file=median.sql
```

`tests-integration/funnel.test.ts` runs the queries below, read from this file,
against a local D1.

### Median time from signup to first output, last 7 days (exact)

Seconds. `samples` is how many accounts the median is over. With no accounts in
the window, `samples` is 0 and `median_seconds` is null.

<!-- query:median-exact -->
```sql
WITH t AS (
  SELECT CAST(strftime('%s', first_output_at) AS INTEGER) - CAST(strftime('%s', created_at) AS INTEGER) AS secs
  FROM users
  WHERE first_output_at IS NOT NULL AND first_output_at >= datetime('now', '-7 days')
),
o AS (
  SELECT secs, ROW_NUMBER() OVER (ORDER BY secs) AS rn, COUNT(*) OVER () AS n FROM t
)
SELECT (SELECT COUNT(*) FROM t) AS samples,
       (SELECT AVG(secs) FROM o WHERE rn IN ((n + 1) / 2, (n + 2) / 2)) AS median_seconds;
```

### Median bucket, last 7 UTC days (durable, survives account deletion)

<!-- query:median-bucket -->
```sql
WITH w AS (
  SELECT COALESCE(SUM(first_outputs), 0) AS n,
         COALESCE(SUM(ttfo_lt_1m), 0)   AS b1,
         COALESCE(SUM(ttfo_1_5m), 0)    AS b2,
         COALESCE(SUM(ttfo_5_30m), 0)   AS b3,
         COALESCE(SUM(ttfo_30m_24h), 0) AS b4
  FROM funnel_daily
  WHERE day >= date('now', '-6 days')
)
SELECT n AS first_outputs,
       CASE
         WHEN n = 0 THEN NULL
         WHEN b1 * 2 >= n THEN 'under 1 min'
         WHEN (b1 + b2) * 2 >= n THEN '1 to 5 min'
         WHEN (b1 + b2 + b3) * 2 >= n THEN '5 to 30 min'
         WHEN (b1 + b2 + b3 + b4) * 2 >= n THEN '30 min to 24 h'
         ELSE '24 h or more'
       END AS median_bucket
FROM w;
```

### Signups and first outputs, last 7 UTC days

<!-- query:totals -->
```sql
SELECT COALESCE(SUM(signups), 0) AS signups, COALESCE(SUM(first_outputs), 0) AS first_outputs
FROM funnel_daily
WHERE day >= date('now', '-6 days');
```

## Privacy

`users.first_output_at` is a per-account field, so the hosted privacy notice
(`docs/legal/INSTANCE-PRIVACY.md`) lists it. `funnel_daily` holds aggregates
only.
