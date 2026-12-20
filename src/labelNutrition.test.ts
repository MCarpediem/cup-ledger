import { describe, expect, it } from 'vitest';
import { labelValuesForForm, parseLabelNutrition } from './labelNutrition';
import { validateLabelImage } from './labelOcr';

describe('nutrition labels', () => {
  it('reads Chinese rows without treating NRV or carbohydrate as sugar', () => {
    const result = parseLabelNutrition('营养成分表\n项目 每100毫升 NRV%\n能量 180千焦 2%\n蛋白质 0克 0%\n碳水化合物 10.6克 4%\n钠 12毫克 1%');
    expect(result.basis).toBe('100ml');
    expect(result.values).toEqual({ caffeine: null, sugar: null, protein: 0, calories: 43.021 });
  });
  it('reads Chinese OCR spaces, fullwidth numbers and split decimal points', () => {
    const result = parseLabelNutrition('每 １００ ml\n蛋 白 质 １. ２ g\n总 糖 １０．６ g\n咖 啡 因 ２０ mg\n热 量 ４０ kcal');
    expect(result.values).toEqual({ caffeine: 20, sugar: 10.6, protein: 1.2, calories: 40 });
  });
  it('corrects the common 千/干 OCR confusion only for energy and flags it for review', () => {
    const result = parseLabelNutrition('每 100 毫 升\n能 量 168 干 焦');
    expect(result.basis).toBe('100ml');
    expect(result.values.calories).toBe(40.153);
    expect(result.warnings.join()).toContain('核对原图');
    expect(parseLabelNutrition('糖 168 干焦').values.sugar).toBeNull();
  });
  it('reads English sugar, protein, energy and caffeine with units', () => {
    const result = parseLabelNutrition('Per 100 ml\nEnergy 168 kJ\nProtein 1.2 g\nTotal Sugars 10.6 g\nCaffeine 0.02 g');
    expect(result.values).toEqual({ caffeine: 20, sugar: 10.6, protein: 1.2, calories: 40.153 });
  });
  it('handles OCR omitting spaces after English nutrient names', () => {
    expect(parseLabelNutrition('Protein1.2 g\nTotal Sugars10.6 g\nCaffeine20 mg\nEnergy168 kJ').values)
      .toEqual({ caffeine: 20, sugar: 10.6, protein: 1.2, calories: 40.153 });
  });
  it('never borrows another ingredient or nutrient amount from later in the row', () => {
    expect(parseLabelNutrition('糖 未标示 钠 100mg\n蛋白质 未标示 脂肪 5g').values)
      .toMatchObject({ sugar: null, protein: null });
  });
  it('converts milligrams and micrograms to the units used by the form', () => {
    expect(parseLabelNutrition('每100ml\n蛋白质 1200 mg\n糖 2000毫克\n咖啡因 20000微克').values).toMatchObject({ caffeine: 20, sugar: 2, protein: 1.2 });
  });
  it('reads units before numbers and ignores daily percentages', () => {
    expect(parseLabelNutrition('每100ml\nProtein (g) 1.2 2%\n糖(g) 10.6 12%\nEnergy (kcal) 40 2%').values).toMatchObject({ protein: 1.2, sugar: 10.6, calories: 40 });
    expect(parseLabelNutrition('Protein 12%\nSugar 5%').values.protein).toBeNull();
  });
  it('recognizes explicit volume bases and requires a volume for unspecified servings', () => {
    expect(parseLabelNutrition('每250ml\n糖 12g')).toMatchObject({ basis: 'serving', servingMl: 250 });
    expect(parseLabelNutrition('每份(330毫升)\n糖 12g')).toMatchObject({ basis: 'serving', servingMl: 330 });
    expect(parseLabelNutrition('Serving size: 250 ml\nSugar 12g')).toMatchObject({ basis: 'serving', servingMl: 250 });
    expect(parseLabelNutrition('Per serving\nSugar 12g')).toMatchObject({ basis: 'serving', servingMl: null });
    expect(parseLabelNutrition('净含量500ml\n糖12g').basis).toBeNull();
  });
  it('does not silently treat mass bases as volume bases', () => {
    const result = parseLabelNutrition('每100g\n蛋白质 3g');
    expect(result.basis).toBeNull();
    expect(result.warnings.join()).toContain('重量');
  });
  it('refuses ambiguous columns and conflicting rows', () => {
    expect(parseLabelNutrition('每100ml 每250ml\n糖 4g 10g').values.sugar).toBeNull();
    expect(parseLabelNutrition('每100ml 每份\n糖 4g 10g').values.sugar).toBeNull();
    expect(parseLabelNutrition('每100ml\n糖 4g\n糖 10g').values.sugar).toBeNull();
  });
  it('never substitutes added sugar, lactose or ingredients for total sugar', () => {
    for (const text of ['添加糖 5g', 'Added Sugars 5g', '乳糖 5g', '果糖 5g', '葡萄糖 5g', '蔗糖 5g', '无糖 0g']) {
      expect(parseLabelNutrition(text).values.sugar, text).toBeNull();
    }
    expect(parseLabelNutrition('Total Sugars 12g\nIncludes 5g Added Sugars').values.sugar).toBe(12);
  });
  it.each(['糖 <0.5 g', '糖 ≤0.5 g', '糖 -1g', '糖 约5g', '糖 5%', '糖 未标示'])('leaves uncertain or invalid measurements unknown: %s', text => {
    expect(parseLabelNutrition(text).values.sugar).toBeNull();
  });
  it('keeps explicit zero and missing values distinct', () => {
    expect(parseLabelNutrition('每100ml\n糖 0g').values).toEqual({ sugar: 0, caffeine: null, protein: null, calories: null });
    expect(parseLabelNutrition('').values.sugar).toBeNull();
  });
  it('scales label servings to the recorded drink without changing nulls', () => {
    const values = { sugar: 12, protein: 0, calories: 80, caffeine: null };
    expect(labelValuesForForm(values, 'serving', 250, 500)).toEqual({ sugar: 24, protein: 0, calories: 160, caffeine: null });
    expect(labelValuesForForm(values, '100ml', null, 500)).toEqual(values);
    expect(() => labelValuesForForm(values, 'serving', null, 500)).toThrow('每份');
    expect(() => labelValuesForForm(values, 'serving', 0, 500)).toThrow('每份');
  });
});

describe('label image validation', () => {
  it('allows supported photos and rejects empty, oversized and unsupported files', () => {
    expect(() => validateLabelImage({ type: 'image/jpeg', size: 2000 })).not.toThrow();
    for (const file of [{ type: 'image/heic', size: 2000 }, { type: 'text/plain', size: 2000 }, { type: 'image/png', size: 0 }, { type: 'image/png', size: 16 * 1024 * 1024 }]) {
      expect(() => validateLabelImage(file)).toThrow();
    }
  });
});
