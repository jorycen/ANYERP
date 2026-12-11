const { costAmount } = require('../../utils/costKnowledge');

const TAXED = '专票13%';
const UNTAXED = '收据';
const MIXED = '混合票税';
const money = amount => Math.round((amount + Number.EPSILON) * 100) / 100;

function splitReceipt(productId, unitCost, source) {
  return { productId, unitCost, zeroCostConfirmed: costAmount(unitCost) === 0, invoiceType: UNTAXED,
    source, reason: '拆分或拆机回收按未税入库' };
}

function deductibleUnitCost(fact) {
  if (!fact || fact.estimated || fact.unitCost == null) return null;
  if (fact.deductibleUnitCost != null && Number.isFinite(Number(fact.deductibleUnitCost))
    && Number(fact.deductibleUnitCost) >= 0 && Number(fact.deductibleUnitCost) <= Number(fact.unitCost)) {
    return Number(fact.deductibleUnitCost);
  }
  if (fact.invoiceType === UNTAXED) return 0;
  if (fact.invoiceType === TAXED) return Number(fact.unitCost);
  return null;
}

function deductibleCost(layers) {
  const costs = layers.map(deductibleUnitCost);
  if (!layers.length || costs.includes(null)) return null;
  return money(layers.reduce((sum, layer, index) => sum + costs[index] * Number(layer.quantity), 0));
}

function assemblyReceipt(productId, unitCost, totalTargetCost, components, source) {
  const deductible = deductibleCost(components);
  const base = { productId, unitCost, zeroCostConfirmed: costAmount(unitCost) === 0, source, components };
  if (deductible === null || deductible > totalTargetCost) {
    return { ...base, invoiceType: null, reason: '组装组件的票税或成本依据待核实' };
  }
  const deductiblePerUnit = totalTargetCost ? money(deductible * unitCost / totalTargetCost) : 0;
  const invoiceType = deductiblePerUnit === 0 ? UNTAXED : deductiblePerUnit === unitCost ? TAXED : MIXED;
  return { ...base, invoiceType, deductibleUnitCost: deductiblePerUnit, reason: '按组装组件票税和成本承接' };
}

module.exports = { MIXED, splitReceipt, assemblyReceipt, deductibleCost };
