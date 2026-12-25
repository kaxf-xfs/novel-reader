/* @jest-environment node */
import { THEME_IDS } from '../../settings/settings';
import { resolveTheme } from '../../settings/styles';
import { colorDistance, contrastRatio, dialogueColor, luminance, mixHex } from '../palette';

describe('mixHex', () => {
  it('returns the endpoints at 0 and 1 and the midpoint at 0.5', () => {
    expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000');
    expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff');
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixHex('#102030', '#304050', 0.5)).toBe('#203040');
  });

  it('clamps the ratio', () => {
    expect(mixHex('#102030', '#ffffff', -1)).toBe('#102030');
    expect(mixHex('#102030', '#ffffff', 9)).toBe('#ffffff');
  });
});

describe('luminance / contrastRatio', () => {
  it('matches the WCAG reference points', () => {
    expect(luminance('#000000')).toBe(0);
    expect(luminance('#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
  });
});

describe('dialogueColor', () => {
  it.each(THEME_IDS)('%s：对话色在纸面上足够清楚（对比度 ≥ 4.5）', (id) => {
    const theme = resolveTheme(id);
    expect(contrastRatio(dialogueColor(theme), theme.background)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEME_IDS)('%s：对话色和正文色确实分得开', (id) => {
    const theme = resolveTheme(id);
    // RGB 空间里至少隔这么远，肉眼才分得出是两种字色
    expect(colorDistance(dialogueColor(theme), theme.text)).toBeGreaterThanOrEqual(30);
  });

  it('同一个主题对象只算一次', () => {
    const theme = resolveTheme('dark');
    expect(dialogueColor(theme)).toBe(dialogueColor(theme));
  });

  it('强调色和正文同色相的主题（护眼绿）会自动多掺一些强调色', () => {
    const green = resolveTheme('green');
    const fixed = mixHex(green.heading, green.accent, 0.48);
    expect(colorDistance(fixed, green.text)).toBeLessThan(30); // 固定比例分不开
    expect(colorDistance(dialogueColor(green), green.text)).toBeGreaterThanOrEqual(30);
  });
});
