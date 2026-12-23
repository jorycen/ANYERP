CREATE TABLE IF NOT EXISTS T_PREPAID_EXPENSE_ACCOUNT (
  account_id VARCHAR(32) PRIMARY KEY,
  distributor_id VARCHAR(32) NOT NULL,
  company_name VARCHAR(128) NOT NULL,
  account_name VARCHAR(128) NOT NULL,
  expense_type VARCHAR(32) NOT NULL,
  platform_id VARCHAR(32) NOT NULL,
  recharge_account VARCHAR(128) NOT NULL,
  opening_date DATE NOT NULL,
  opening_cents BIGINT NOT NULL,
  opening_evidence VARCHAR(255) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_by VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_prepaid_account (distributor_id, expense_type, platform_id, recharge_account)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS T_PREPAID_EXPENSE_MONTH (
  account_id VARCHAR(32) NOT NULL,
  month_key CHAR(7) NOT NULL,
  book_cents BIGINT NOT NULL,
  platform_cents BIGINT NOT NULL,
  evidence VARCHAR(255) NOT NULL,
  exception_approval_id VARCHAR(32) NULL,
  exception_snapshot JSON NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'closed',
  closed_by VARCHAR(64) NOT NULL,
  closed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (account_id, month_key),
  CONSTRAINT fk_prepaid_month_account FOREIGN KEY (account_id)
    REFERENCES T_PREPAID_EXPENSE_ACCOUNT (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS T_PREPAID_EXPENSE_ENTRY (
  entry_id VARCHAR(32) PRIMARY KEY,
  account_id VARCHAR(32) NOT NULL,
  event_key VARCHAR(128) NOT NULL,
  entry_type VARCHAR(32) NOT NULL,
  signed_cents BIGINT NOT NULL,
  source_type VARCHAR(32) NOT NULL,
  source_id VARCHAR(128) NOT NULL,
  business_date DATE NOT NULL,
  reason VARCHAR(255) NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_prepaid_event (account_id, event_key),
  KEY idx_prepaid_date (account_id, business_date, entry_id),
  KEY idx_prepaid_source (source_type, source_id),
  CONSTRAINT fk_prepaid_entry_account FOREIGN KEY (account_id)
    REFERENCES T_PREPAID_EXPENSE_ACCOUNT (account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS T_FREIGHT_BILL_BATCH (
  batch_id VARCHAR(32) PRIMARY KEY,
  account_id VARCHAR(32) NOT NULL,
  month_key CHAR(7) NOT NULL,
  content_digest CHAR(64) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  original_file MEDIUMBLOB NOT NULL,
  column_mapping JSON NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_freight_bill_batch (account_id, content_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS T_FREIGHT_ATTRIBUTION_UNIT (
  unit_id VARCHAR(32) PRIMARY KEY,
  distributor_id VARCHAR(32) NOT NULL,
  unit_name VARCHAR(128) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  UNIQUE KEY uk_freight_unit_name (distributor_id, unit_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS T_FREIGHT_ATTRIBUTION_MEMBER (
  unit_id VARCHAR(32) NOT NULL,
  staff_id BIGINT NOT NULL,
  PRIMARY KEY (unit_id, staff_id),
  KEY idx_freight_unit_member (staff_id, unit_id),
  CONSTRAINT fk_freight_unit_member FOREIGN KEY (unit_id) REFERENCES T_FREIGHT_ATTRIBUTION_UNIT (unit_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS T_FREIGHT_BILL_LINE (
  batch_id VARCHAR(32) NOT NULL,
  line_no INT NOT NULL,
  account_id VARCHAR(32) NOT NULL,
  platform_transaction_id VARCHAR(128) NULL,
  express_no VARCHAR(128) NULL,
  business_date DATE NULL,
  signed_cents BIGINT NULL,
  status VARCHAR(24) NOT NULL,
  raw_record JSON NOT NULL,
  freight_id VARCHAR(32) NULL,
  confirmed_by VARCHAR(64) NULL,
  confirmed_at DATETIME NULL,
  PRIMARY KEY (batch_id, line_no),
  KEY idx_freight_bill_transaction (account_id, platform_transaction_id),
  KEY idx_freight_bill_freight (freight_id),
  CONSTRAINT fk_freight_bill_batch FOREIGN KEY (batch_id) REFERENCES T_FREIGHT_BILL_BATCH (batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
