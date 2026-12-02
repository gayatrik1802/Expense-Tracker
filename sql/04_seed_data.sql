-- ============================================================================
-- 04_seed_data.sql
-- Fresh-slate setup: Main Account, Savings Vault, and Cash start at $0.00
-- with organized buckets (Needs, Enjoyment, Savings, Other) & starter quotes
-- ============================================================================

INSERT INTO accounts (name, account_type, currency, initial_balance, current_balance) VALUES
('Main Account', 'checking', 'USD', 0.00, 0.00),
('Savings Vault', 'savings', 'USD', 0.00, 0.00),
('Cash', 'cash', 'USD', 0.00, 0.00);

-- Simple Categories mapped to Needs, Enjoyment, Savings, Other, Income
INSERT INTO categories (name, bucket, kind) VALUES
-- Needs
('Rent & Housing', 'needs', 'expense'),
('Groceries', 'needs', 'expense'),
('Bills & Utilities', 'needs', 'expense'),
('Transport', 'needs', 'expense'),
('Health', 'needs', 'expense'),
-- Enjoyment
('Dining & Coffee', 'enjoyment', 'expense'),
('Fun & Movies', 'enjoyment', 'expense'),
('Shopping', 'enjoyment', 'expense'),
-- Savings
('Emergency Savings', 'savings', 'savings'),
('Investments', 'savings', 'savings'),
('Goal Savings', 'savings', 'savings'),
-- Other
('Other Things', 'other', 'expense'),
('Transfer Out', 'other', 'expense'),
-- Income
('Salary', 'income', 'income'),
('Side Income', 'income', 'income'),
('Transfer In', 'income', 'income');

-- Curated situated quotes for each spending state
INSERT INTO quotes (quote_text, author, mood, is_custom) VALUES
('Where your money flows is where your priorities live.', 'myexpenses', 'general', FALSE),
('Small daily awareness beats big monthly regrets.', 'myexpenses', 'general', FALSE),
('Protect the essentials first; everything else is optional.', 'myexpenses', 'needs', FALSE),
('Needs keep your life steady—track them lightly, pay them calmly.', 'myexpenses', 'needs', FALSE),
('Spend guilt-free on what you love, skip what you barely notice.', 'myexpenses', 'enjoyment', FALSE),
('Joy is part of a good budget—just keep it intentional.', 'myexpenses', 'enjoyment', FALSE),
('Pay your future self before you pay anyone else.', 'myexpenses', 'savings', FALSE),
('Every quiet deposit today buys freedom tomorrow.', 'myexpenses', 'savings', FALSE),
('One heavy week does not break the year—pause, reset, keep going.', 'myexpenses', 'overspent', FALSE),
('Notice the leak without judgment; tomorrow starts fresh.', 'myexpenses', 'overspent', FALSE);
