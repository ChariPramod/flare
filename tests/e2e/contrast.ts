import type { Locator } from '@playwright/test';

export function textContrast(locator: Locator) {
  return locator.evaluate((element) => {
    let background = 'rgb(255, 255, 255)';
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const sheen = style.backgroundImage !== 'none' && style.getPropertyValue('--sheen-color');
      const color = sheen || style.backgroundColor;
      if (color === 'rgba(0, 0, 0, 0)' || color === 'transparent') continue;
      background = color;
      break;
    }
    const luminance = (color: string) => {
      const channels = color
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map((part) => {
          const value = Number(part) / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
      return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
    };
    const [light, dark] = [luminance(getComputedStyle(element).color), luminance(background)].sort(
      (a, b) => b - a,
    );
    return (light! + 0.05) / (dark! + 0.05);
  });
}
