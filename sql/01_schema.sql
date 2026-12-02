-- ============================================================================
-- 01_schema.sql
-- Simple Expense & Savings Tracker - Normalized 3NF MySQL 8.0+ Schema
-- Organized around: Needs, Enjoyment, Savings, Other + Income
-- ============================================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS quotes;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS transaction_tags;
DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS budgets;
DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS merchants;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS accounts;

SET FOREIGN_KEY_CHECKS = 1;

-- 1. Accounts (Cash, Checking, Savings, Card)
CREATE TABLE accounts (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    name VARCHAR(80) NOT NULL,
    account_type ENUM('checking', 'savings', 'credit', 'cash') NOT NULL,
    currency CHAR(3) NOT NULL DEFAULT 'USD',
    initial_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    current_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_accounts_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Categories grouped into simple buckets: needs, enjoyment, savings, other, income
CREATE TABLE categories (
    id SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
    name VARCHAR(60) NOT NULL,
    bucket ENUM('needs', 'enjoyment', 'savings', 'other', 'income') NOT NULL DEFAULT 'other',
    parent_id SMALLINT UNSIGNED NULL,
    kind ENUM('expense', 'savings', 'income') NOT NULL DEFAULT 'expense',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (id),
    UNIQUE KEY uq_categories_name_kind (name, kind),
    KEY idx_categories_parent (parent_id),
    KEY idx_categories_bucket_kind (bucket, kind),
    CONSTRAINT fk_categories_parent
        FOREIGN KEY (parent_id) REFERENCES categories(id)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Merchants (Optional store/place lookup)
CREATE TABLE merchants (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    name VARCHAR(120) NOT NULL,
    default_category_id SMALLINT UNSIGNED NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_merchants_name (name),
    CONSTRAINT fk_merchants_default_cat
        FOREIGN KEY (default_category_id) REFERENCES categories(id)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Transactions (Core InnoDB Fact Table)
CREATE TABLE transactions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    account_id BIGINT UNSIGNED NOT NULL,
    category_id SMALLINT UNSIGNED NOT NULL,
    merchant_id BIGINT UNSIGNED NULL,
    txn_type ENUM('expense', 'savings', 'income') NOT NULL,
    amount DECIMAL(12, 2) NOT NULL,
    signed_amount DECIMAL(12, 2) GENERATED ALWAYS AS (
        IF(txn_type = 'income', amount, -amount)
    ) STORED,
    occurred_on DATE NOT NULL,
    note VARCHAR(255) NULL,
    transfer_group_id CHAR(36) NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    CONSTRAINT chk_txn_amount_positive CHECK (amount > 0.00),
    CONSTRAINT fk_txn_account
        FOREIGN KEY (account_id) REFERENCES accounts(id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_txn_category
        FOREIGN KEY (category_id) REFERENCES categories(id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_txn_merchant
        FOREIGN KEY (merchant_id) REFERENCES merchants(id)
        ON DELETE SET NULL ON UPDATE CASCADE,

    -- Keyset pagination & chronological history without filesort
    KEY idx_txn_occurred_id (occurred_on DESC, id DESC),
    -- Covering index for account ledger & balance queries
    KEY idx_txn_account_date_cov (account_id, occurred_on DESC, txn_type, amount),
    -- Covering index for week/month/year & bucket rollups
    KEY idx_txn_type_date_cat_cov (txn_type, occurred_on, category_id, amount),
    -- Date + category index for fast SARGable period summaries
    KEY idx_txn_date_cat_type_cov (occurred_on, category_id, txn_type, amount),
    -- Transfer pair lookup
    KEY idx_txn_transfer_group (transfer_group_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Tags & Transaction_Tags
CREATE TABLE tags (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    name VARCHAR(40) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_tags_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE transaction_tags (
    transaction_id BIGINT UNSIGNED NOT NULL,
    tag_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (transaction_id, tag_id),
    KEY idx_tt_tag_txn (tag_id, transaction_id),
    CONSTRAINT fk_tt_txn
        FOREIGN KEY (transaction_id) REFERENCES transactions(id)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_tt_tag
        FOREIGN KEY (tag_id) REFERENCES tags(id)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Monthly Budgets
CREATE TABLE budgets (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    category_id SMALLINT UNSIGNED NOT NULL,
    budget_month DATE NOT NULL,
    limit_amount DECIMAL(12, 2) NOT NULL,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_budgets_cat_month (category_id, budget_month),
    CONSTRAINT chk_budget_limit_positive CHECK (limit_amount > 0.00),
    CONSTRAINT fk_budgets_category
        FOREIGN KEY (category_id) REFERENCES categories(id)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Audit Logs (Populated atomically via triggers)
CREATE TABLE audit_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    table_name VARCHAR(64) NOT NULL,
    record_id BIGINT UNSIGNED NOT NULL,
    action ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
    old_signed_amount DECIMAL(12, 2) NULL,
    new_signed_amount DECIMAL(12, 2) NULL,
    details VARCHAR(255) NULL,
    changed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_audit_table_record (table_name, record_id, changed_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Situated & User-Added Quotes
CREATE TABLE quotes (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    quote_text VARCHAR(240) NOT NULL,
    author VARCHAR(80) NULL,
    mood ENUM('general', 'needs', 'enjoyment', 'savings', 'overspent') NOT NULL DEFAULT 'general',
    is_custom BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_quotes_mood (mood, id DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
