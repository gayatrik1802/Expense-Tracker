-- ============================================================================
-- 03_analytics_practice.sql
-- Practice queries for Week / Month / Year + Needs / Enjoyment / Savings / Other
-- ============================================================================

-- 1. Week-by-Week Spend vs Savings
SELECT
    DATE_SUB(t.occurred_on, INTERVAL WEEKDAY(t.occurred_on) DAY) AS week_start,
    SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS money_in,
    SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS money_spent,
    SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS saved
FROM transactions t
INNER JOIN categories c ON c.id = t.category_id
GROUP BY DATE_SUB(t.occurred_on, INTERVAL WEEKDAY(t.occurred_on) DAY)
ORDER BY week_start DESC;

-- 2. Month-by-Month Needs vs Enjoyment vs Savings vs Other
SELECT
    DATE_FORMAT(t.occurred_on, '%Y-%m') AS month_key,
    SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END) AS needs,
    SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END) AS enjoyment,
    SUM(CASE WHEN c.bucket = 'savings' OR t.txn_type = 'savings' THEN t.amount ELSE 0 END) AS savings,
    SUM(CASE WHEN c.bucket = 'other' THEN t.amount ELSE 0 END) AS other_things
FROM transactions t
INNER JOIN categories c ON c.id = t.category_id
GROUP BY DATE_FORMAT(t.occurred_on, '%Y-%m')
ORDER BY month_key DESC;

-- 3. Year-by-Year Summary with Savings Rate %
SELECT
    YEAR(t.occurred_on) AS yr,
    SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS money_in,
    SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS money_spent,
    SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS saved,
    ROUND(
        SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END)
        / NULLIF(SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END), 0) * 100,
        1
    ) AS savings_rate_pct
FROM transactions t
INNER JOIN categories c ON c.id = t.category_id
GROUP BY YEAR(t.occurred_on)
ORDER BY yr DESC;
