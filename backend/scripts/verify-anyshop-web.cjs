// Run against the built bundle with an isolated browser, no external API traffic.
const { chromium } = require('playwright-core');
const path = require('node:path');
const assert = require('node:assert/strict');
async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const errors = [],
      writes = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.text().includes('Vue Runtime Error')) errors.push(m.text());
    });
    const user = {
      name: '验收',
      roleCode: 'boss',
      roles: ['boss'],
      menus: [{ menuCode: 'home', name: '首页', path: '/' }],
    };
    await page.addInitScript((u) => {
      localStorage.setItem('token', 'test');
      localStorage.setItem('userInfo', JSON.stringify(u));
    }, user);
    const cfg = {
      categories: ['电脑'],
      tags: ['新品'],
      banners: [],
      bannerUrls: [],
      options: [],
      stores: [],
      minutes: 60,
      days: 30,
      rate: 100,
      cap: 0,
      version: 1,
    };
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        p = url.pathname;
      if (p.includes('/api/v1/')) {
        const headers = {
          'access-control-allow-origin': 'https://shop.invalid',
          'access-control-allow-methods': 'POST,GET,OPTIONS',
          'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*',
          'access-control-allow-credentials': 'true',
        };
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (req.method() === 'POST') writes.push([p, req.postDataJSON()]);
        const responses = {
          userinfo: user,
          config: cfg,
          overview: { online: 1, pending: 1, confirmed: 0, completed: 0 },
          goods: {
            total: 1,
            list: [
              {
                title: '测试商品',
                id: 'goods',
                category: '电脑',
                online: true,
                images: [],
                detail: [],
                skus: [],
                tags: [],
              },
            ],
          },
          orders: {
            total: 1,
            list: [
              {
                id: 'order-123',
                buyer: 'buyer1',
                name: '收货测试',
                state: '待联系',
                total: '20.20',
                actions: ['已确认'],
                delivery: { type: '到店自提' },
                history: [],
                lines: [],
              },
            ],
          },
          referrals: { total: 1, list: [{ owner: '推荐测试', buyer: '138****0001', status: '已奖励' }] },
        };
        return route.fulfill({ headers, json: { code: 0, data: responses[p.split('/').pop()] || {} } });
      }
      if (url.host !== 'shop.invalid') return route.abort();
      const file = p.startsWith('/assets/') ? path.basename(p) : 'index.html';
      return route.fulfill({
        path: path.resolve(__dirname, '../public', file === 'index.html' ? '' : 'assets', file),
      });
    });
    const show = async (t) => page.getByText(t, { exact: true }).first().waitFor();
    const click = async (t) => page.getByText(t, { exact: true }).first().click();
    try {
      await page.goto('https://shop.invalid/shop');
      await show('测试商品');
      await click('添加商城商品');
      await show('关联ERP');
      await click('取消');
      await click('分类与标签');
      await show('自定义标签');
      await click('商城设置');
      await show('购买须知');
      await click('商城订单');
      await show('收货测试');
      await page.getByRole('button', { name: '已确认' }).click();
      await page.locator('.el-message-box__btns .el-button--primary').click();
      await page.waitForTimeout(400);
      assert.ok(
        writes.some(([p, v]) => p.endsWith('/state') && v.id === 'order-123' && v.state === '已确认'),
      );
      await page.goto('https://shop.invalid/customer-ops/referrals');
      await show('推荐测试');
      await click('推荐规则');
      await show('推荐奖励比例');
      assert.deepEqual(errors, []);
      console.log(
        'PASS Web navigation, SKU editor, category, settings, order action, referrals and rule editor',
      );
    } catch (e) {
      console.error(errors, (await page.locator('body').innerText()).slice(0, 420));
      throw e;
    }
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
