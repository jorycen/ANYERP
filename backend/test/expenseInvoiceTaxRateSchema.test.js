const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../src/utils/dbMigration'), 'utf8');
const helper = source.slice(
  source.indexOf('async function ensureExpenseInvoiceTaxRateSchema()'),
  source.indexOf('async function ensureExpenseAccountingSchema()')
);

test('API startup and full migration both check the invoice tax rate schema', () => {
  const startup = source.slice(source.indexOf('async function runSchemaMigrations()'), source.indexOf('async function runMigrations()'));
  const full = source.slice(source.indexOf('async function runMigrations()'));
  assert.match(startup, /await ensureExpenseInvoiceTaxRateSchema\(\)/);
  assert.match(full, /await ensureExpenseInvoiceTaxRateSchema\(\)/);
});

test('tax rate migration checks both nullable columns and rejects an unreadable snapshot', async () => {
  const tables = new Set();
  const additions = [];
  const reads = [];
  let blockedTable;
  const ensure = vm.runInNewContext(`${helper}; ensureExpenseInvoiceTaxRateSchema`, {
    checkAndAddColumn: async (table, column, definition) => {
      assert.equal(column, 'INVOICE_TAX_RATE');
      assert.match(definition, /^DECIMAL\(5,2\) NULL/);
      if (table === blockedTable || tables.has(table)) return;
      tables.add(table);
      additions.push(table);
    },
    sequelize: {
      query: async sql => {
        const table = sql.match(/^SELECT INVOICE_TAX_RATE FROM (\w+) LIMIT 0$/)?.[1];
        reads.push(table);
        if (!tables.has(table)) throw new Error(`Missing tax rate column on ${table}`);
      }
    }
  });

  await ensure();
  await ensure();
  assert.deepEqual(additions, ['T_EXPENSE', 'T_SETTLEMENT']);
  assert.deepEqual(reads, ['T_EXPENSE', 'T_SETTLEMENT', 'T_EXPENSE', 'T_SETTLEMENT']);

  blockedTable = 'T_SETTLEMENT';
  tables.delete(blockedTable);
  await assert.rejects(ensure(), /Missing tax rate column on T_SETTLEMENT/);
});
