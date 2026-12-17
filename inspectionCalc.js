/**
 * 采购与到货验货标准系统 - 核心计算与文案生成引擎（前后端同构复用）
 * 适用环境：微信小程序前端 / 腾讯云 CloudBase 云函数 / 浏览器 H5 原型
 */

const round2 = (num) => Math.round((Number(num) + Number.EPSILON) * 100) / 100;

/**
 * 1. 全量级抽检建议（按实收净重自动分档）
 * @param {number} netWeight 实收净重（kg / 件）
 * @param {string} category 品类编码：fruit | vegetable | daily | packaging
 */
function getSamplingAdvice(netWeight, category = 'fruit') {
  const w = Number(netWeight) || 0;
  const isCountUnit = category === 'daily' || category === 'packaging';
  const unit = isCountUnit ? '件' : 'kg';

  if (w <= 0) {
    return {
      tier: 'small',
      label: '待称重',
      minSample: 1,
      tip: `请输入到货${isCountUnit ? '数量' : '重量'}，系统自动给出抽检量级建议`
    };
  }

  if (isCountUnit) {
    if (w < 20) {
      return {
        tier: 'small',
        label: '小量级 (<20件)',
        minSample: 2,
        tip: '抽检 1~2 件：核对规格、外箱破损与生产日期/剩余保质期'
      };
    }
    if (w <= 100) {
      return {
        tier: 'medium',
        label: '中量级 (20~100件)',
        minSample: 5,
        tip: '抽检 5%（至少 3~5 件）：随机拆箱核对克重、材质厚度与批号'
      };
    }
    return {
      tier: 'large',
      label: '大量级 (>100件)',
      minSample: 10,
      tip: '抽检 3%~5%（至少 8~10 件）：前中后托盘分层抽查并留批号照片'
    };
  }

  if (w < 50) {
    return {
      tier: 'small',
      label: `小量级 (<50${unit})`,
      minSample: 2,
      tip: '抽检 1~2 件：快速翻看表层与底货，核对新鲜度与修整情况'
    };
  }
  if (w <= 300) {
    return {
      tier: 'medium',
      label: `中量级 (50~300${unit})`,
      minSample: 5,
      tip: '按 10% 抽检（至少 3~5 件）：上中下分层开箱，必测温控与损耗率'
    };
  }
  return {
    tier: 'large',
    label: `大量级 (>300${unit})`,
    minSample: 10,
    tip: '按 5%~8% 抽检（至少 8~12 件）：前中后车厢抽检，必测温/糖度并拍底货留证'
  };
}

/**
 * 2. 统一定损与结算重量计算函数
 * 支持：
 * - A档：全价接收（无超标损耗、无扣水/扣泥、未触红线）
 * - B档：超标损耗扣重 + 扣水率 + 扣泥率 + 可选折价系数
 * - C档：触发拒收红线 / 损耗超上限 / 人工判拒 → 结算重量与金额归零
 */
function calculateInspection(input = {}, standard = {}) {
  const rules = (standard && standard.deduction_rules) || {
    allowed_loss_rate: 0.03,
    grade_b_loss_max: 0.15,
    excess_loss_multiplier: 1.0,
    grade_b_discount_default: 0.85,
    grade_b_discount_min: 0.5
  };
  const specs = (standard && standard.quality_specs) || {};

  const grossWeight = Math.max(0, Number(input.grossWeight) || 0);
  const tareWeight = Math.max(0, Number(input.tareWeight) || 0);
  const netWeight = round2(Math.max(0, grossWeight - tareWeight));
  const unitPrice = Math.max(0, Number(input.unitPrice) || 0);

  const measuredLossRate = Math.min(1, Math.max(0, Number(input.measuredLossRate) || 0));
  const waterRate = Math.min(1, Math.max(0, Number(input.waterDeductionRate) || 0));
  const mudRate = Math.min(1, Math.max(0, Number(input.mudDeductionRate) || 0));
  const hitRedlines = Array.isArray(input.hitRedlines) ? input.hitRedlines.filter(Boolean) : [];

  // 客观自动红线检查
  const autoReasons = [];
  if (measuredLossRate > rules.grade_b_loss_max) {
    autoReasons.push(
      `实测损耗率(${(measuredLossRate * 100).toFixed(1)}%)超过拒收上限(${(rules.grade_b_loss_max * 100).toFixed(1)}%)`
    );
  }

  // 温控超标检测
  const hasTemp = input.measuredTemp !== '' && input.measuredTemp !== null && input.measuredTemp !== undefined;
  let tempAbnormal = false;
  let tempHint = '';
  if (hasTemp && (specs.temp_max !== null && specs.temp_max !== undefined)) {
    const t = Number(input.measuredTemp);
    if (!Number.isNaN(t)) {
      if (t > specs.temp_max) {
        tempAbnormal = true;
        tempHint = `实测温度 ${t}℃ 高于上限 ${specs.temp_max}℃`;
      } else if (specs.temp_min !== null && specs.temp_min !== undefined && t < specs.temp_min) {
        tempAbnormal = true;
        tempHint = `实测温度 ${t}℃ 低于下限 ${specs.temp_min}℃`;
      }
    }
  }

  // 糖度不达标检测（仅水果等配置了 brix_min 的品项）
  const hasBrix = input.measuredBrix !== '' && input.measuredBrix !== null && input.measuredBrix !== undefined;
  let brixAbnormal = false;
  let brixHint = '';
  if (hasBrix && specs.brix_min !== null && specs.brix_min !== undefined) {
    const b = Number(input.measuredBrix);
    if (!Number.isNaN(b) && b < specs.brix_min) {
      brixAbnormal = true;
      brixHint = `实测糖度 ${b}° 低于标准 ${specs.brix_min}°`;
    }
  }

  // 超标损耗扣减率（允许自然损耗以内不扣）
  const rawExcessLoss = Math.max(0, measuredLossRate - (rules.allowed_loss_rate || 0));
  const excessLossRate = round2(rawExcessLoss * (rules.excess_loss_multiplier || 1.0) * 1000) / 1000;

  // 判定 A / B / C 档
  const isForceC = hitRedlines.length > 0 || autoReasons.length > 0 || input.manualGrade === 'C';
  const hasDeduction = excessLossRate > 0 || waterRate > 0 || mudRate > 0 || tempAbnormal || brixAbnormal;
  const isManualB = input.manualGrade === 'B';

  let grade = 'A';
  if (isForceC) {
    grade = 'C';
  } else if (hasDeduction || isManualB) {
    grade = 'B';
  }

  const originalAmount = round2(netWeight * unitPrice);
  const sampling = getSamplingAdvice(netWeight, standard && standard.category);

  // C 档：拒收归零
  if (grade === 'C') {
    return {
      grade: 'C',
      gradeLabel: 'C档 · 拒收退货',
      requirePhoto: true,
      netWeight,
      excessLossRate,
      totalDeductionRate: 1,
      appliedDiscount: 0,
      settlementWeight: 0,
      settlementAmount: 0,
      originalAmount,
      deductedAmount: originalAmount,
      autoReasons,
      tempAbnormal,
      tempHint,
      brixAbnormal,
      brixHint,
      sampling
    };
  }

  // A 档：合格全价
  if (grade === 'A') {
    return {
      grade: 'A',
      gradeLabel: 'A档 · 合格全价',
      requirePhoto: false,
      netWeight,
      excessLossRate: 0,
      totalDeductionRate: 0,
      appliedDiscount: 1,
      settlementWeight: netWeight,
      settlementAmount: originalAmount,
      originalAmount,
      deductedAmount: 0,
      autoReasons: [],
      tempAbnormal: false,
      tempHint: '',
      brixAbnormal: false,
      brixHint: '',
      sampling
    };
  }

  // B 档：扣重（扣水+扣泥+超标损耗）+ 可选折价
  const hasCustomDiscount =
    input.gradeBDiscount !== undefined &&
    input.gradeBDiscount !== null &&
    input.gradeBDiscount !== '';
  const rawDiscount = hasCustomDiscount
    ? Number(input.gradeBDiscount)
    : (rules.grade_b_discount_default || 0.85);
  const appliedDiscount = Math.min(1, Math.max(rules.grade_b_discount_min || 0.5, rawDiscount));

  const totalDeductionRate = Math.min(1, round2((waterRate + mudRate + excessLossRate) * 1000) / 1000);
  const settlementWeight = round2(netWeight * (1 - totalDeductionRate));
  const settlementAmount = round2(settlementWeight * unitPrice * appliedDiscount);
  const deductedAmount = round2(Math.max(0, originalAmount - settlementAmount));

  return {
    grade: 'B',
    gradeLabel: 'B档 · 扣重/折价接收',
    requirePhoto: true,
    netWeight,
    excessLossRate,
    totalDeductionRate,
    appliedDiscount,
    settlementWeight,
    settlementAmount,
    originalAmount,
    deductedAmount,
    autoReasons,
    tempAbnormal,
    tempHint,
    brixAbnormal,
    brixHint,
    sampling
  };
}

/**
 * 3. 一键生成微信群定损通知文案
 */
function buildWechatNotice(payload = {}) {
  const {
    recordNo,
    inspectDate,
    supplierName,
    skuName,
    unit = 'kg',
    grossWeight = 0,
    tareWeight = 0,
    unitPrice = 0,
    measuredLossRate = 0,
    waterDeductionRate = 0,
    mudDeductionRate = 0,
    hitRedlines = [],
    calcResult,
    remark = '',
    inspectorName = '值班收货员',
    photoCount = 0
  } = payload;

  const pct = (v) => `${(Number(v || 0) * 100).toFixed(1)}%`;
  const lines = [
    `【到货验货定损单】${calcResult.gradeLabel}`,
    `单号：${recordNo || '待生成'} | 日期：${inspectDate || ''}`,
    `供应商：${supplierName || '未填写'} | 品名：${skuName || '未填写'}`,
    `到货：毛重${grossWeight}${unit} / 皮重${tareWeight}${unit} → 净重${calcResult.netWeight}${unit}（单价¥${unitPrice}/${unit}）`
  ];

  if (calcResult.grade === 'C') {
    const reasons = [...hitRedlines, ...(calcResult.autoReasons || [])].filter(Boolean).join('；') || '未达验货标准';
    lines.push(`拒收原因：${reasons}`);
    lines.push(`结算结果：拒收归零（结算重量 0${unit}，结算金额 ¥0）`);
  } else if (calcResult.grade === 'B') {
    const details = [];
    if (calcResult.excessLossRate > 0) {
      details.push(`超标损耗扣${pct(calcResult.excessLossRate)}(实测${pct(measuredLossRate)})`);
    }
    if (waterDeductionRate > 0) details.push(`扣水${pct(waterDeductionRate)}`);
    if (mudDeductionRate > 0) details.push(`扣泥${pct(mudDeductionRate)}`);
    if (calcResult.tempHint) details.push(calcResult.tempHint);
    if (calcResult.brixHint) details.push(calcResult.brixHint);
    if (calcResult.appliedDiscount < 1) {
      details.push(`折价${(calcResult.appliedDiscount * 10).toFixed(1)}折`);
    }
    lines.push(`定损明细：${details.join('，') || '按B档折价接收'}`);
    lines.push(
      `结算结果：结算重 ${calcResult.settlementWeight}${unit} | 结算额 ¥${calcResult.settlementAmount}（定损扣减 ¥${calcResult.deductedAmount}）`
    );
  } else {
    lines.push(
      `结算结果：合格全价，结算重 ${calcResult.settlementWeight}${unit} | 结算额 ¥${calcResult.settlementAmount}`
    );
  }

  if (remark) lines.push(`现场备注：${remark}`);
  if (calcResult.requirePhoto) {
    lines.push(`※ 已上传现场留证照片 ${photoCount || 1} 张至云端，请供应商确认。`);
  }
  lines.push(`经办人：${inspectorName}`);

  return lines.join('\n');
}

/**
 * 4. 一键生成【采购标准与要货单】文案（采前发供应商微信群确认标准与拒收红线）
 */
function buildPurchaseOrderNotice(payload = {}) {
  const {
    orderNo = '',
    standard = {},
    skuName,
    supplierName = '供应商',
    stallInfo = '',
    contactInfo = '',
    buyerName = '采购员',
    orderQty = '',
    targetPrice = '',
    deliveryTime = '次日早 06:00 前到货',
    originLocation = '',
    destLocation = '',
    carrierName = '',
    freightTotal = '',
    extraNote = ''
  } = payload;

  const specs = standard.quality_specs || {};
  const rules = standard.deduction_rules || {};
  const timeRules = standard.time_rules || {};
  const unit = standard.unit || 'kg';
  const finalSku = skuName || standard.sku_name || '未指定品名';
  const isFallback = standard.level === 'category_default';

  const tempText = specs.temp_max != null ? `${specs.temp_min ?? 0}~${specs.temp_max}℃` : '常温';
  const brixText = specs.brix_min != null ? `≥${specs.brix_min}°` : null;
  const allowLoss = `${((rules.allowed_loss_rate || 0) * 100).toFixed(0)}%`;
  const maxLoss = `${((rules.grade_b_loss_max || 0.15) * 100).toFixed(0)}%`;

  const lines = [
    `【采购要货与验货标准确认单】${orderNo ? ` ${orderNo}` : ''}`,
    `档口/供应商：${supplierName}${stallInfo ? `（${stallInfo}）` : ''} | 采购员：${buyerName}`
  ];
  if (contactInfo) lines.push(`档口联系：${contactInfo}`);
  lines.push(`采购品名：${finalSku}${isFallback ? `（执行${standard.category_name || ''}通用标准）` : ''}`);

  const orderParts = [];
  if (orderQty) orderParts.push(`预计要货 ${orderQty}${unit}`);
  if (targetPrice) orderParts.push(`核定单价 ¥${targetPrice}/${unit}`);
  if (deliveryTime) orderParts.push(`交期：${deliveryTime}`);
  if (orderParts.length > 0) lines.push(`要货信息：${orderParts.join(' | ')}`);

  if (originLocation || destLocation || carrierName || freightTotal) {
    const route = originLocation || destLocation ? `${originLocation || '待定'} → ${destLocation || '门店总仓'}` : '';
    const logParts = [];
    if (route) logParts.push(`路线：${route}`);
    if (carrierName) logParts.push(`物流/快递：${carrierName}`);
    if (freightTotal !== '' && freightTotal !== null && freightTotal !== undefined) logParts.push(`运费：¥${freightTotal}`);
    lines.push(`运输安排：${logParts.join(' | ')}`);
  }

  lines.push(`--- 核心质检标准 ---`);
  const specSummary = [`温控 ${tempText}`, `允许损耗 ≤${allowLoss}`];
  if (brixText) specSummary.push(`糖度 ${brixText}`);
  if (timeRules.shelf_life_days) specSummary.push(`参考货架期 ${timeRules.shelf_life_days}天`);
  lines.push(`指标要求：${specSummary.join(' | ')}`);
  if (specs.spec_req) lines.push(`规格要求：${specs.spec_req}`);
  if (specs.firmness_req) lines.push(`品质/手感：${specs.firmness_req}`);
  if (specs.trimming_req) lines.push(`修整/效期：${specs.trimming_req}`);

  lines.push(`--- 定损与拒收红线 ---`);
  lines.push(`扣减规则：超标损耗(>${allowLoss})按实扣重；带水/带泥按实扣水扣泥；B档视品相折价结算。`);
  const redlines = standard.reject_redlines || [];
  if (redlines.length > 0) {
    lines.push(`拒收红线（触碰任一条直接 C 档拒收归零）：`);
    redlines.forEach((r, idx) => lines.push(`  ${idx + 1}. ${r}`));
  } else {
    lines.push(`拒收红线：损耗率 > ${maxLoss} 或严重变质直接拒收。`);
  }

  if (extraNote) lines.push(`补充说明：${extraNote}`);
  lines.push(`※ 请按以上标准备货发货，到货现场抽检留证结算，收到请回复确认。`);

  return lines.join('\n');
}

/**
 * 5. 采购现场定价与毛利试算 + 时间/货架期安全采买量计算
 */
function calculateSourcingPricing(input = {}, standard = {}) {
  const rules = (standard && standard.deduction_rules) || {};
  const timeRules = (standard && standard.time_rules) || {};

  const buyPrice = Math.max(0, Number(input.buyPrice) || 0);             // 现场谈成拿货价
  const freightPerUnit = Math.max(0, Number(input.freightPerUnit) || 0); // 单公斤运费/包装杂费
  const estLossRate = Math.min(0.5, Math.max(0, Number(input.estLossRate ?? rules.allowed_loss_rate ?? 0.03)));
  const retailPrice = Math.max(0, Number(input.retailPrice) || 0);       // 门店计划零售价
  const targetMargin = Math.min(0.8, Math.max(0.05, Number(input.targetMargin ?? 0.25))); // 目标毛利率(默认25%)
  const refBuyPrice = Number(input.refBuyPrice || standard.ref_buy_price || 0); // 上次/历史参考拿货价

  // 真实到店综合成本 = (拿货价 + 杂费) / (1 - 预估损耗率)
  const effectiveCost = estLossRate < 1 ? round2((buyPrice + freightPerUnit) / (1 - estLossRate)) : 0;
  // 预估毛利率
  const grossMarginRate = retailPrice > 0 ? round2(((retailPrice - effectiveCost) / retailPrice) * 1000) / 1000 : 0;
  // 按目标毛利率倒推的最高建议拿货封顶价
  const maxAllowedBuyPrice = retailPrice > 0
    ? round2(Math.max(0, retailPrice * (1 - targetMargin) * (1 - estLossRate) - freightPerUnit))
    : 0;

  // 对比历史参考价涨跌
  const priceDiff = refBuyPrice > 0 ? round2(buyPrice - refBuyPrice) : 0;
  const priceDiffRate = refBuyPrice > 0 ? round2((priceDiff / refBuyPrice) * 1000) / 1000 : 0;

  // 定价红绿灯
  let priceSignal = 'green';
  let priceAdvice = '毛利达标，可以拍板拿货';
  if (retailPrice <= 0 || buyPrice <= 0) {
    priceSignal = 'neutral';
    priceAdvice = '请输入拿货价与门店售价进行实时测算';
  } else if (effectiveCost >= retailPrice) {
    priceSignal = 'red';
    priceAdvice = `成本倒挂亏损！建议压价至 ¥${maxAllowedBuyPrice} 以下或放弃`;
  } else if (grossMarginRate < targetMargin - 0.05) {
    priceSignal = 'red';
    priceAdvice = `毛利严重偏低(${(grossMarginRate * 100).toFixed(1)}%)，最高拿货封顶 ¥${maxAllowedBuyPrice}`;
  } else if (grossMarginRate < targetMargin) {
    priceSignal = 'yellow';
    priceAdvice = `略低于目标毛利(${(targetMargin * 100).toFixed(0)}%)，建议再谈低至 ¥${maxAllowedBuyPrice}`;
  }

  // 时间维度：货架期安全采买量 + 日百剩余保质期校验
  const shelfLifeDays = Number(timeRules.shelf_life_days || 3);
  const dailySalesQty = Math.max(0, Number(input.dailySalesQty) || 0);
  // 安全售卖天数：短保生鲜最多按货架期的 60%~70% 备货（至少1天），防止爆损
  const safeCoverDays = shelfLifeDays <= 3 ? Math.max(1, round2(shelfLifeDays * 0.6)) : Math.min(7, Math.max(1, Math.floor(shelfLifeDays * 0.5)));
  const maxSafeOrderQty = dailySalesQty > 0 ? round2(dailySalesQty * safeCoverDays) : 0;
  const plannedQty = Math.max(0, Number(input.plannedQty) || 0);
  const overStockWarning = maxSafeOrderQty > 0 && plannedQty > maxSafeOrderQty;

  // 日百/标品生产日期剩余效期校验
  let shelfRemainRatio = null;
  let shelfExpiredWarning = false;
  if (input.productionDate && timeRules.shelf_life_days && timeRules.min_remain_ratio) {
    const prodTs = new Date(input.productionDate).getTime();
    if (!Number.isNaN(prodTs)) {
      const elapsedDays = Math.max(0, (Date.now() - prodTs) / 86400000);
      const remainDays = Math.max(0, timeRules.shelf_life_days - elapsedDays);
      shelfRemainRatio = round2((remainDays / timeRules.shelf_life_days) * 1000) / 1000;
      if (shelfRemainRatio < timeRules.min_remain_ratio) {
        shelfExpiredWarning = true;
      }
    }
  }

  return {
    effectiveCost,
    grossMarginRate,
    maxAllowedBuyPrice,
    priceDiff,
    priceDiffRate,
    priceSignal,
    priceAdvice,
    shelfLifeDays,
    safeCoverDays,
    maxSafeOrderQty,
    overStockWarning,
    shelfRemainRatio,
    shelfExpiredWarning
  };
}

/**
 * 6. 借鉴 GitHub foodreceivingcheck：效期与最晚可接受生产日期(Cutoff Date) + 50%半衰期清仓日计算
 */
function calculateShelfLifeCompliance(shelfLifeDays, minRemainRatio = 0.67, productionDate = '', nowDate = new Date()) {
  const days = Math.max(1, Number(shelfLifeDays) || 1);
  const ratio = minRemainRatio ? Math.min(0.95, Math.max(0.1, Number(minRemainRatio))) : 0.5;
  const maxAllowedAgeDays = Math.floor(days * (1 - ratio));

  const base = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const cutoffTs = base.getTime() - maxAllowedAgeDays * 86400000;
  const fmt = (ts) => new Date(ts).toISOString().slice(0, 10);
  const cutoffDate = fmt(cutoffTs);

  let remainDays = null;
  let remainRatio = null;
  let expiryDate = null;
  let halfLifeDate = null;
  let isRejected = false;

  if (productionDate) {
    const prodTs = new Date(productionDate).getTime();
    if (!Number.isNaN(prodTs)) {
      const elapsed = Math.max(0, Math.floor((base.getTime() - prodTs) / 86400000));
      remainDays = Math.max(0, days - elapsed);
      remainRatio = round2((remainDays / days) * 1000) / 1000;
      expiryDate = fmt(prodTs + days * 86400000);
      halfLifeDate = fmt(prodTs + Math.floor(days * 0.5) * 86400000);
      isRejected = remainRatio < ratio;
    }
  }

  return {
    shelfLifeDays: days,
    minRemainRatio: ratio,
    maxAllowedAgeDays,
    cutoffDate,
    remainDays,
    remainRatio,
    expiryDate,
    halfLifeDate,
    isRejected
  };
}

/**
 * 7. 借鉴 GitHub aql-sampling-dashboard：AQL 简化抽检计划与不良数反算损耗率
 */
function calculateAqlSampling(lotQty, defectCount = 0, customSampleSize = 0) {
  const lot = Math.max(0, Number(lotQty) || 0);
  // 贴合生鲜/日百收货的简化 ISO 2859-1 抽检表
  let plan = { code: 'C', sampleSize: 5, ac: 0, re: 1 };
  if (lot <= 15) plan = { code: 'B', sampleSize: 3, ac: 0, re: 1 };
  else if (lot <= 50) plan = { code: 'D', sampleSize: 8, ac: 1, re: 2 };
  else if (lot <= 150) plan = { code: 'F', sampleSize: 13, ac: 1, re: 2 };
  else if (lot <= 500) plan = { code: 'G', sampleSize: 20, ac: 2, re: 3 };
  else plan = { code: 'H', sampleSize: 32, ac: 3, re: 4 };

  const sampleSize = customSampleSize > 0 ? Math.max(1, Number(customSampleSize)) : plan.sampleSize;
  const defects = Math.max(0, Number(defectCount) || 0);
  const defectRate = sampleSize > 0 ? Math.round((defects / sampleSize) * 1000) / 1000 : 0;
  const aqlPass = defects <= plan.ac;

  return {
    code: plan.code,
    sampleSize,
    ac: plan.ac,
    re: plan.re,
    defectCount: defects,
    defectRate,
    aqlPass,
    verdict: aqlPass ? `AQL 允收 (不良 ${defects} ≤ Ac ${plan.ac})` : `AQL 超标 (不良 ${defects} ≥ Re ${plan.re}，触发定损/拒收)`
  };
}

const api = {
  getSamplingAdvice,
  calculateInspection,
  buildWechatNotice,
  buildPurchaseOrderNotice,
  calculateSourcingPricing,
  calculateShelfLifeCompliance,
  calculateAqlSampling
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.InspectionCalc = api;
}
