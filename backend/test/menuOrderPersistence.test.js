const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migrationSource = fs.readFileSync(
  path.join(__dirname, '../src/utils/dbMigration.js'),
  'utf8'
);

test('menu seeding preserves administrator-managed hierarchy and order', () => {
  const ensureChildMenus = migrationSource.match(
    /const ensureChildMenus = async \(\) => \{([\s\S]*?)\n    \};/
  )?.[1];

  assert.ok(ensureChildMenus, 'menu seeding function should exist');

  const existingMenuUpdate = ensureChildMenus.match(
    /UPDATE T_MENU SET ([\s\S]*?) WHERE MENU_ID = \?/
  )?.[1];

  assert.ok(existingMenuUpdate, 'existing menu metadata should be synchronized');
  assert.doesNotMatch(existingMenuUpdate, /PARENT_ID|SORT_ORDER/);
  assert.match(
    ensureChildMenus,
    /INSERT INTO T_MENU \(MENU_ID, MENU_CODE, NAME, PARENT_ID, MENU_TYPE, PATH, ICON, SORT_ORDER, STATUS\)/
  );
});

test('Web navigation checks nested grants and flags only missing page routes', async () => {
  const { missingMenuPaths, menuPaths } = await import('../../frontend/web/src/utils/webMenus.js');
  const menus = [{ path: '/customer-ops/members', children: [{ path: '/customer-ops/referrals' }] }];
  const routes = [{ path: 'customer-ops/referrals' }, { path: 'shop' }, { path: 'old', redirect: '/shop' },
    { path: 'record/:id' }, { path: 'hidden', meta: { hidden: true } }];
  assert.deepEqual(missingMenuPaths(routes, menus), ['/shop']);
  menus.push({ path: '/shop' });
  assert.deepEqual(missingMenuPaths(routes, menus), []);
  assert.equal(menuPaths(menus).includes('/customer-ops/referrals'), true);
});
