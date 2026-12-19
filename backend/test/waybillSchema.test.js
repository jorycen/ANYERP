const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../src/utils/dbMigration'), 'utf8');
const helper = source.slice(source.indexOf('async function ensureWaybillSchema()'), source.indexOf('async function runSchemaMigrations()'));
const addColumn = source.slice(source.indexOf('async function checkAndAddColumn('), source.indexOf('async function checkAndCreateTable('));

test('normal startup and full migration use the same waybill compatibility checks', () => {
  const startup = source.slice(source.indexOf('async function runSchemaMigrations()'), source.indexOf('async function runMigrations()'));
  assert.match(startup, /await ensureWaybillSchema\(\)/);
  assert.match(source.slice(source.indexOf('async function runMigrations()')), /await ensureWaybillSchema\(\)/);
});

test('waybill repair adds only missing nullable columns and verifies the result on every startup', async () => {
  const columns = new Set(['T_TRANSFER.EXPRESS_NO']);
  const ddl = [];
  let reads = 0;
  const sequelize = {
    QueryTypes: { SELECT: 'SELECT' },
    async query(sql, options) {
      if (sql.includes('information_schema.COLUMNS')) return [{ cnt: Number(columns.has(options.replacements.join('.'))) }];
      const alter = sql.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+) VARCHAR\((\d+)\) NULL/);
      if (alter) {
        ddl.push(alter[1] + '.' + alter[2] + ':' + alter[3]);
        columns.add(alter[1] + '.' + alter[2]);
        return;
      }
      const read = sql.match(/^SELECT (.+) FROM (\w+) LIMIT 0$/);
      assert.ok(read, sql);
      for (const col of read[1].split(', ')) assert.ok(columns.has(read[2] + '.' + col));
      reads++;
    }
  };
  const ensure = vm.runInNewContext(addColumn + helper + '; ensureWaybillSchema', { sequelize });
  await ensure();
  await ensure();
  assert.deepEqual(ddl.sort(), [
    'T_FREIGHT_RECORD.EXPRESS_NO:128', 'T_ORDER_SUPPLEMENT.EXPRESS_NO:128',
    'T_ORDER_SUPPLEMENT.FREIGHT_PLATFORM_ID:32', 'T_ORDER_SUPPLEMENT.FREIGHT_PLATFORM_NAME:64'
  ]);
  assert.equal(reads, 6);
});

test('a missing waybill column after DDL prevents reporting the schema ready', async () => {
  const ensure = vm.runInNewContext(helper + '; ensureWaybillSchema', {
    checkAndAddColumn: async () => false,
    sequelize: { query: async sql => { if (sql.includes('T_ORDER_SUPPLEMENT')) throw new Error('missing column'); } }
  });
  await assert.rejects(ensure(), /missing column/);
});
