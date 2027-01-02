'use strict';

const day = 86400000;
const offset = 8 * 3600000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const today = () => iso(Date.now() + offset);

function dateValue(value) {
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(ms) || iso(ms) !== value)
    throw new RangeError('日期无效');
  return ms;
}

// Calendar dates are inclusive. Sales queries use [startAt, endAt).
function taskPeriod(type, date = today(), until) {
  let start = dateValue(date);
  const d = new Date(start);
  let end;
  if (type === 'week') {
    start -= ((d.getUTCDay() + 6) % 7) * day;
    end = start + 7 * day;
  } else if (['month','quarter','year'].includes(type)) {
    const step = type === 'month' ? 1 : type === 'year' ? 12 : 3;
    d.setUTCMonth(Math.floor(d.getUTCMonth() / step) * step, 1);
    start = d.getTime();
    end = d.setUTCMonth(d.getUTCMonth() + step);
  } else if (type === 'custom') {
    end = dateValue(until) + day;
    if (end <= start) throw new RangeError('结束日期不能早于开始日期');
  } else throw new RangeError('任务周期无效');
  const from = iso(start), to = iso(end - day);
  const key = type === 'year' ? 'Y'+from.slice(0,4) : type === 'month' ? from.slice(0, 7) : type === 'quarter'
    ? from.slice(0, 4) + '-Q' + Math.ceil(Number(from.slice(5, 7)) / 3)
    : type === 'week' ? 'W' + from : 'C' + from + '~' + to;
  return { type, key, from, to, startAt: new Date(start - offset), endAt: new Date(end - offset) };
}

function parsePeriod(key) {
  let p;
  if (/^Y\d{4}$/.test(key)) p = taskPeriod('year', key.slice(1)+'-01-01');
  else if (/^\d{4}-\d{2}$/.test(key)) p = taskPeriod('month', key + '-01');
  else if (/^\d{4}-Q[1-4]$/.test(key))
    p = taskPeriod('quarter', key.slice(0,5) + String(key[6]*3-2).padStart(2,'0') + '-01');
  else if (/^W/.test(key)) p = taskPeriod('week', key.slice(1));
  else if (/^C/.test(key)) p = taskPeriod('custom', ...key.slice(1).split('~'));
  if (!p || p.key !== key) throw new RangeError('任务周期无效');
  return p;
}

module.exports = { taskPeriod, parsePeriod, today };
