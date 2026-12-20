import type { Basis, Nutrition } from './model';

export const labelNutrients = ['caffeine', 'sugar', 'protein', 'calories'] as const;
export type LabelNutrient = typeof labelNutrients[number];
export type LabelValues = Pick<Nutrition, LabelNutrient>;
export interface LabelResult {
  values: LabelValues;
  basis: Basis | null;
  servingMl: number | null;
  warnings: string[];
}

// Only explicit nutrient names and units qualify. Carbohydrate and added sugar
// are not substitutes for total sugar; NRV percentages are never amounts.
const names = /咖啡因|caffeine(?![a-z])|总糖|總糖|(?:total\s+)?sugars?(?![a-z])|糖(?!类|類|醇)|蛋白质|蛋白質|protein(?![a-z])|能量|热量|熱量|energy(?![a-z])|calories(?![a-z])/gi;
const amount = /^\s*[:：]?\s*([<>≤≥~约約-]?\s*\d+(?:\.\d+)?)\s*(千卡|大卡|千焦|干焦|毫克|微克|克|kcal\b|kj\b|mg\b|μg\b|ug\b|g\b)/i;

export function parseLabelNutrition(raw: string): LabelResult {
  const text = raw.normalize('NFKC')
    .replace(/(\d)\s*\.\s*(\d)/g, '$1.$2')
    .replace(/([\u3400-\u9fff])[^\S\n]+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/毫升/g, 'ml').replace(/公克/g, '克');
  const result: LabelResult = {
    values: { caffeine: null, sugar: null, protein: null, calories: null },
    basis: null, servingMl: null, warnings: [],
  };
  const references = [...text.matchAll(/(?:每\s*|per\s*)(\d+(?:\.\d+)?)\s*ml\b/gi)];
  const massBasis = /(?:每\s*|per\s*)\d+(?:\.\d+)?\s*(?:g\b|克)/i.test(text);
  const servingBasis = /每\s*(?:份|瓶|罐|杯)|per\s+serving|serving\s+size/i.test(text);
  const multipleColumns = new Set(references.map(match => Number(match[1]))).size > 1 || (references.length > 0 && servingBasis);
  if (massBasis) {
    result.warnings.push('标签含按重量标示的数值，不能直接按 ml 换算。请核对原图并确认体积基准。');
  } else if (multipleColumns) {
    result.warnings.push('标签包含多个计量基准，请只拍摄需要的一列，或核对原图后手动填写。');
    return result;
  } else if (references.length && Number(references[0][1]) > 0) {
    const ml = Number(references[0][1]);
    result.basis = ml === 100 ? '100ml' : 'serving';
    result.servingMl = ml === 100 ? null : ml;
  } else if (servingBasis) {
    result.basis = 'serving';
    const ml = text.match(/(?:每\s*(?:份|瓶|罐|杯)|serving\s+size)[^\n\d]{0,25}(\d+(?:\.\d+)?)\s*ml\b/i);
    result.servingMl = ml ? Number(ml[1]) : null;
  }
  if (!result.basis) result.warnings.push('未能确定每 100 ml 或每份，请先确认标签的计量基准。');
  const candidates: Partial<Record<LabelNutrient, number[]>> = {};
  for (const line of text.split(/\r?\n/)) {
    const matches = [...line.matchAll(names)];
    matches.forEach((match, index) => {
      const label = match[0].toLowerCase();
      const prefix = line.slice(0, match.index).toLowerCase();
      const suffix = line.slice(match.index! + match[0].length, matches[index + 1]?.index);
      if (/添加\s*$|added\s*$|\bof which added\s*$|[乳果葡萄蔗麦麥半多寡低无無]\s*$/.test(prefix) || /^\s*added\b/i.test(suffix)) return;
      const key: LabelNutrient = /咖啡因|caffeine/.test(label) ? 'caffeine' : /蛋白|protein/.test(label) ? 'protein' : /能量|热量|熱量|energy|calories/.test(label) ? 'calories' : 'sugar';
      // A label's parenthesized unit may precede the value, e.g. Protein (g) 1.2.
      const unitFirst = suffix.match(/^\s*\((g|mg|克|毫克|kcal|kj)\)\s*([<>≤≥~约約-]?\s*\d+(?:\.\d+)?)(?![\d.])(?=\s*(?:$|\d|%|\|))/i);
      const found = suffix.match(amount);
      const numeric = found?.[1] ?? unitFirst?.[2];
      const unit = (found?.[2] ?? unitFirst?.[1])?.toLowerCase();
      if (!numeric || !unit) return;
      // Bounds such as '<0.5 g' are not exact measurements.
      if (/[<>≤≥~约約-]/.test(numeric)) {
        result.warnings.push('有成分标为范围或近似值，请核对后手动填写。');
        return;
      }
      let value = Number(numeric.trim());
      if (!Number.isFinite(value) || value < 0) return;
      if (key === 'calories') {
        if (/^(kj|千焦|干焦)$/.test(unit)) {
          if (unit === '干焦') result.warnings.push('能量单位“干焦”已按常见识别误差修正为“千焦”，请核对原图。');
          value /= 4.184;
        }
        else if (!/^(kcal|千卡|大卡)$/.test(unit)) return;
      } else {
        if (!/^(g|克|mg|毫克|μg|ug|微克)$/.test(unit)) return;
        const grams = value * (/^(mg|毫克)$/.test(unit) ? 0.001 : /^(μg|ug|微克)$/.test(unit) ? 0.000001 : 1);
        value = key === 'caffeine' ? grams * 1000 : grams;
      }
      (candidates[key] ??= []).push(value);
    });
  }
  for (const key of labelNutrients) {
    const values = candidates[key];
    if (!values?.length) continue;
    // Repeated conflicting rows (often multiple columns) need human review.
    if (values.some(value => Math.abs(value - values[0]) > Math.max(0.1, values[0] * 0.02))) {
      result.warnings.push('同一成分出现不同数值，该项留空，请核对原图。');
    } else result.values[key] = Math.round(values[0] * 10000) / 10000;
  }
  result.warnings = [...new Set(result.warnings)];
  return result;
}

export function labelValuesForForm(values: LabelValues, basis: Basis, servingMl: number | null, drinkMl: number): LabelValues {
  if (basis === 'serving' && (!servingMl || servingMl <= 0 || !Number.isFinite(servingMl))) throw new Error('请填写标签上每份的容量。');
  // Keep the form's volume intact: per-label-serving values are scaled to the
  // volume being recorded, which may be different from the package serving.
  const factor = basis === 'serving' ? drinkMl / servingMl! : 1;
  return Object.fromEntries(labelNutrients.map(key => [key, values[key] === null ? null : values[key]! * factor])) as LabelValues;
}
