-- Keep the existing cent unit for historical rows and backups. A fractional cent
-- stores the third TND decimal without rescaling other currencies or old totals.
ALTER TABLE "transactions"
    ALTER COLUMN "total" TYPE DECIMAL(12,1) USING "total"::DECIMAL(12,1),
    ALTER COLUMN "converted_total" TYPE DECIMAL(12,1) USING "converted_total"::DECIMAL(12,1);
