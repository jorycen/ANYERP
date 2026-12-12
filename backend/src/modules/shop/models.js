const { DataTypes: D, Op } = require('sequelize');
const { sequelize } = require('../../config/database');
const { randomBytes } = require('crypto');
const id = () => randomBytes(16).toString('hex');
const str = D.STRING(64),
  num = D.INTEGER,
  json = D.JSON;
const unique = (...fields) => ({ fields, unique: true });
function define(name, fields, indexes = []) {
  const tableName = 'T_SHOP_' + name;
  return sequelize.define(
    tableName,
    {
      id: { type: D.STRING(32), primaryKey: true, defaultValue: id },
      created: { type: D.DATE, defaultValue: D.NOW },
      ...fields,
    },
    { tableName, timestamps: false, engine: 'InnoDB', charset: 'utf8mb4', indexes },
  );
}
const Config = define('CONFIG', { data: json, version: num });
const Goods = define('GOODS', {
  title: D.STRING(255),
  category: str,
  online: D.BOOLEAN,
  rank: num,
  featured: D.BOOLEAN,
  info: json,
  version: num,
});
const Sku = define(
  'SKU',
  {
    goods: str,
    product: str,
    label: D.STRING(180),
    stock: num,
    held: { type: num, defaultValue: 0 },
    price: num,
    original: num,
  },
  [unique('product'), { fields: ['goods'] }],
);
const Orders = define(
  'ORDER',
  {
    buyer: str,
    recipient: str,
    phone: str,
    name: str,
    delivery: json,
    lines: json,
    total: D.BIGINT,
    remark: D.STRING(500),
    state: str,
    expires: D.DATE,
    request: str,
    history: json,
    source: str,
  },
  [unique('buyer', 'request'), { fields: ['state', 'expires'] }],
);
const Basket = define('BASKET', { member: str, sku: str, qty: num }, [unique('member', 'sku')]);
const Address = define('ADDRESS', { member: str, name: str, phone: str, address: D.STRING(500) }, [
  { fields: ['member'] },
]);
const Contact = define('CONTACT', { phone: str, member: str }, [unique('phone')]);
const Qr = define('QR', { staff: str, image: D.TEXT, member: str }, [unique('staff'), unique('member')]);
const Link = define('LINK', { owner: str, goods: str, channel: str }, [unique('owner', 'goods', 'channel')]);
const Visit = define(
  'VISIT',
  { link: str, at: D.BIGINT, owner: str, phone: str, staff: str, expires: D.DATE, accepted: D.DATE },
  [{ fields: ['phone', 'at'] }, { fields: ['owner', 'accepted'] }],
);
const Credit = define(
  'CREDIT',
  {
    sale: str,
    owner: str,
    phone: str,
    activePhone: str,
    staff: str,
    visit: str,
    month: str,
    rate: num,
    points: D.DECIMAL(30, 0),
    snapshot: json,
    closed: D.BOOLEAN,
  },
  [unique('sale'), unique('activePhone'), { fields: ['owner', 'month'] }],
);
const tables = [Config, Goods, Sku, Orders, Basket, Address, Contact, Qr, Link, Visit, Credit];
async function migrate() {
  for (const model of tables) await model.sync();
  await Config.findOrCreate({
    where: { id: 'main' },
    defaults: {
      version: 1,
      data: {
        categories: [],
        tags: [],
        banners: [],
        stores: [],
        qr: '',
        minutes: 60,
        days: 30,
        rate: 100,
        cap: 0,
        notice: '提交后由工作人员联系确认，无需在线支付。',
      },
    },
  });
}
const config = async (t, lock = false) => (await Config.findByPk('main', { transaction: t, lock })).data;
module.exports = {
  id,
  Op,
  Config,
  Goods,
  Sku,
  Orders,
  Basket,
  Address,
  Contact,
  Qr,
  Link,
  Visit,
  Credit,
  migrate,
  config,
};
