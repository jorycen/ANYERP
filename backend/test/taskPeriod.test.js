const test = require('node:test');
const assert = require('node:assert/strict');
const {taskPeriod, parsePeriod} = require('../src/modules/sales/taskPeriod');
for (const [type,date,key,to] of [
  ['week','2027-01-03','W2026-12-28','2027-01-03'],
  ['week','2027-01-04','W2027-01-04','2027-01-10'],
  ['month','2028-02-03','2028-02','2028-02-29'],
  ['quarter','2027-12-31','2027-Q4','2027-12-31'],
  ['custom','2027-02-01','C2027-02-01~2027-02-01','2027-02-01']
]) test(key, () => {
  const p = taskPeriod(type,date,to);
  assert.equal(p.key,key);
  assert.equal(p.to,to);
  assert.deepEqual(parsePeriod(key),p);
  assert.equal(+p.startAt,Date.parse(p.from+'T00:00:00+08:00'));
  assert.equal(+p.endAt-1,Date.parse(to+'T23:59:59.999+08:00'));
});
test('reject malformed and reversed periods',()=>{
  for(const key of ['2027-02-01','W2027-01-03','2027-13','C2027-02-29~2027-03-01','C2027-03-01~2027-02-28'])
    assert.throws(()=>parsePeriod(key));
});
