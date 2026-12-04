const PLAIN_UNTAXED = 'plain_untaxed_h_taxed';

function parseQuoteLine(raw, convention) {
  const line = raw.normalize('NFKC').replace(/\*\*/g, '').replace(/^[\s🚩]+/u, '').trim();
  // A price starts at a separator, so the H in a CPU model never labels a price.
  const explicit = /(?:^|[=\s])(?<amount>\d{3,7}(?:\.\d{1,2})?)\s*(?<label>含税|未税|含|未)(?=$|[\s/、,])/;
  const plain = /(?:^|[=\s])(?<amount>\d{3,7}(?:\.\d{1,2})?)(?<label>H)?(?=$|[\s/、,])/i;
  const afterEquals = /=(?<amount>\s*\d{3,7}(?:\.\d{1,2})?)(?=$|[\s/、,含未H])/i;
  const pair = /(?:^|\s)\d{3,7}(?:\.\d{1,2})?\s*\/\s*\d{3,7}(?:\.\d{1,2})?H(?=$|[\s/、,])/i;
  const first = line.match(afterEquals) || line.match(pair) || line.match(explicit) || line.match(plain);
  if (!first) return { raw, configuration: line, taxed: null, untaxed: null, issue: '未识别到报价金额' };

  const configuration = line.slice(0, first.index).trim();
  const pricePart = line.slice(first.index).trimStart().replace(/^=\s*/, '');
  const pricePattern = /^(\d{3,7}(?:\.\d{1,2})?)(?:[ \t]*(含税|未税|含|未|H))?(?=$|[\s/、,])/i;
  const prices = { taxed: null, untaxed: null };
  let remainder = pricePart;
  let issue = configuration ? null : '缺少商品配置';
  let count = 0;
  while (count < 2) {
    const match = remainder.match(pricePattern);
    if (!match) break;
    const label = (match[2] || '').toUpperCase();
    const field = /^(含税?|H)$/.test(label) && (label !== 'H' || convention === PLAIN_UNTAXED)
      ? 'taxed'
      : /^(未税?)$/.test(label) || (!label && convention === PLAIN_UNTAXED) ? 'untaxed' : null;
    if (!field || Number(match[1]) <= 0) issue = '价格或票税待确认';
    else if (prices[field] !== null) issue = '同一票税口径存在多个价格';
    else prices[field] = match[1];
    remainder = remainder.slice(match[0].length).replace(/^[\s/、,]+/, '');
    count += 1;
  }
  return { raw, configuration, ...prices, remarks: remainder, issue };
}

function parseQuoteText(text, convention) {
  return text.split(/(?:\\\s*)?\r?\n|\\(?=\s*\S)/)
    .filter(line => line.replace(/[\s*🚩]/gu, ''))
    .map(line => parseQuoteLine(line, convention));
}

module.exports = { PLAIN_UNTAXED, parseQuoteText };
