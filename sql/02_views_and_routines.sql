-- ============================================================================
-- 02_views_and_routines.sql
-- Views, Triggers (Atomic Balance Maintenance + Audit Trail), and Stored Proc
-- ============================================================================

DROP VIEW IF EXISTS v_ledger_details;
DROP VIEW IF EXISTS v_monthly_category_summary;
DROP VIEW IF EXISTS v_weekly_bucket_summary;

-- Clean view with simple bucket labels (needs, enjoyment, savings, other, income)
CREATE VIEW v_ledger_details AS
SELECT
    t.id,
    t.occurred_on,
    t.txn_type,
    c.bucket,
    t.amount,
    t.signed_amount,
    t.note,
    t.transfer_group_id,
    t.created_at,
    a.id AS account_id,
    a.name AS account_name,
    a.account_type,
    c.id AS category_id,
    c.name AS category_name,
    m.name AS merchant_name
FROM transactions t
INNER JOIN accounts a ON a.id = t.account_id
INNER JOIN categories c ON c.id = t.category_id
LEFT JOIN merchants m ON m.id = t.merchant_id;

-- Monthly category actuals vs budget view
CREATE VIEW v_monthly_category_summary AS
SELECT
    DATE_FORMAT(t.occurred_on, '%Y-%m-01') AS month_start,
    c.id AS category_id,
    c.name AS category_name,
    c.bucket,
    c.kind,
    COUNT(*) AS txn_count,
    SUM(t.amount) AS total_amount,
    b.limit_amount,
    CASE
        WHEN b.limit_amount IS NULL THEN NULL
        ELSE ROUND((SUM(t.amount) / b.limit_amount) * 100, 1)
    END AS budget_used_pct
FROM transactions t
INNER JOIN categories c ON c.id = t.category_id
LEFT JOIN budgets b
    ON b.category_id = c.id
    AND b.budget_month = CAST(DATE_FORMAT(t.occurred_on, '%Y-%m-01') AS DATE)
GROUP BY
    DATE_FORMAT(t.occurred_on, '%Y-%m-01'),
    c.id, c.name, c.bucket, c.kind, b.limit_amount;

-- Week-by-week summary across Needs, Enjoyment, Savings, Other
CREATE VIEW v_weekly_bucket_summary AS
SELECT
    DATE_SUB(t.occurred_on, INTERVAL WEEKDAY(t.occurred_on) DAY) AS week_start,
    SUM(CASE WHEN t.txn_type = 'income' THEN t.amount ELSE 0 END) AS income_total,
    SUM(CASE WHEN t.txn_type = 'expense' THEN t.amount ELSE 0 END) AS expense_total,
    SUM(CASE WHEN t.txn_type = 'savings' OR c.bucket = 'savings' THEN t.amount ELSE 0 END) AS savings_total,
    SUM(CASE WHEN c.bucket = 'needs' THEN t.amount ELSE 0 END) AS needs_total,
    SUM(CASE WHEN c.bucket = 'enjoyment' THEN t.amount ELSE 0 END) AS enjoyment_total,
    SUM(CASE WHEN c.bucket = 'other' THEN t.amount ELSE 0 END) AS other_total
FROM transactions t
INNER JOIN categories c ON c.id = t.category_id
GROUP BY DATE_SUB(t.occurred_on, INTERVAL WEEKDAY(t.occurred_on) DAY);

DROP TRIGGER IF EXISTS trg_transactions_after_insert;
DROP TRIGGER IF EXISTS trg_transactions_after_update;
DROP TRIGGER IF EXISTS trg_transactions_after_delete;
DROP PROCEDURE IF EXISTS sp_transfer_funds;

DELIMITER //

CREATE TRIGGER trg_transactions_after_insert
AFTER INSERT ON transactions
FOR EACH ROW
BEGIN
    UPDATE accounts
    SET current_balance = current_balance + NEW.signed_amount
    WHERE id = NEW.account_id;

    INSERT INTO audit_logs (table_name, record_id, action, old_signed_amount, new_signed_amount, details)
    VALUES (
        'transactions',
        NEW.id,
        'INSERT',
        NULL,
        NEW.signed_amount,
        CONCAT('account_id=', NEW.account_id, ', category_id=', NEW.category_id)
    );
END//

CREATE TRIGGER trg_transactions_after_update
AFTER UPDATE ON transactions
FOR EACH ROW
BEGIN
    IF OLD.account_id = NEW.account_id THEN
        UPDATE accounts
        SET current_balance = current_balance + (NEW.signed_amount - OLD.signed_amount)
        WHERE id = NEW.account_id;
    ELSE
        UPDATE accounts
        SET current_balance = current_balance - OLD.signed_amount
        WHERE id = OLD.account_id;

        UPDATE accounts
        SET current_balance = current_balance + NEW.signed_amount
        WHERE id = NEW.account_id;
    END IF;

    INSERT INTO audit_logs (table_name, record_id, action, old_signed_amount, new_signed_amount, details)
    VALUES (
        'transactions',
        NEW.id,
        'UPDATE',
        OLD.signed_amount,
        NEW.signed_amount,
        CONCAT('old_acct=', OLD.account_id, ' -> new_acct=', NEW.account_id)
    );
END//

CREATE TRIGGER trg_transactions_after_delete
AFTER DELETE ON transactions
FOR EACH ROW
BEGIN
    UPDATE accounts
    SET current_balance = current_balance - OLD.signed_amount
    WHERE id = OLD.account_id;

    INSERT INTO audit_logs (table_name, record_id, action, old_signed_amount, new_signed_amount, details)
    VALUES (
        'transactions',
        OLD.id,
        'DELETE',
        OLD.signed_amount,
        NULL,
        CONCAT('reverted account_id=', OLD.account_id)
    );
END//

CREATE PROCEDURE sp_transfer_funds(
    IN p_from_account_id BIGINT UNSIGNED,
    IN p_to_account_id BIGINT UNSIGNED,
    IN p_amount DECIMAL(12, 2),
    IN p_occurred_on DATE,
    IN p_note VARCHAR(255),
    OUT p_transfer_group_id CHAR(36)
)
BEGIN
    DECLARE v_first_lock BIGINT UNSIGNED;
    DECLARE v_second_lock BIGINT UNSIGNED;
    DECLARE v_out_cat_id SMALLINT UNSIGNED;
    DECLARE v_in_cat_id SMALLINT UNSIGNED;

    IF p_from_account_id = p_to_account_id THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Source and destination accounts must differ';
    END IF;

    IF p_amount <= 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Transfer amount must be positive';
    END IF;

    SET p_transfer_group_id = UUID();
    SET v_first_lock = LEAST(p_from_account_id, p_to_account_id);
    SET v_second_lock = GREATEST(p_from_account_id, p_to_account_id);

    SELECT id INTO v_first_lock FROM accounts WHERE id = v_first_lock FOR UPDATE;
    SELECT id INTO v_second_lock FROM accounts WHERE id = v_second_lock FOR UPDATE;

    SELECT id INTO v_out_cat_id FROM categories WHERE name = 'Transfer Out' LIMIT 1;
    SELECT id INTO v_in_cat_id FROM categories WHERE name = 'Transfer In' LIMIT 1;

    IF v_out_cat_id IS NULL OR v_in_cat_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Transfer categories not initialized';
    END IF;

    INSERT INTO transactions (account_id, category_id, txn_type, amount, occurred_on, note, transfer_group_id)
    VALUES (p_from_account_id, v_out_cat_id, 'expense', p_amount, p_occurred_on, COALESCE(p_note, 'Moved money out'), p_transfer_group_id);

    INSERT INTO transactions (account_id, category_id, txn_type, amount, occurred_on, note, transfer_group_id)
    VALUES (p_to_account_id, v_in_cat_id, 'income', p_amount, p_occurred_on, COALESCE(p_note, 'Moved money in'), p_transfer_group_id);
END//

DELIMITER ;
