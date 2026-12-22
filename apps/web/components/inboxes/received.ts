const heavy = 400_000;
const dropped =
  'script, iframe, frame, object, embed, applet, form, input, button, select, textarea, meta, link, base, svg, math, video, audio, noscript, template, portal';

export type ReceivedLink = { label: string; address: string };
export type ReceivedHtml = {
  html: string;
  links: ReceivedLink[];
  remoteImages: number;
  shortened: boolean;
  height: number;
  remoteHeight: number;
};

export const looksDesigned = (html: string) => /<(table|img|style|center)\b/i.test(html);

const isWeb = (address: string) => /^https?:\/\//i.test(address);

function pictureHeight(image: HTMLImageElement) {
  const height = Number(image.getAttribute('height')) || Number.parseFloat(image.style.height);
  return Number.isFinite(height) ? Math.min(height, 600) : 160;
}

export function readReceived(source: string): ReceivedHtml {
  const page = new DOMParser().parseFromString(source.slice(0, heavy), 'text/html');
  for (const element of page.querySelectorAll(dropped)) element.remove();
  const links = new Map<string, ReceivedLink>();
  let remoteImages = 0;
  let remoteHeight = 0;
  let ownHeight = 0;
  for (const element of page.querySelectorAll('*')) {
    if (element instanceof HTMLAnchorElement || element.localName === 'area') {
      const address = (element.getAttribute('href') ?? '').trim();
      if (/^(https?|mailto):/i.test(address) && !links.has(address))
        links.set(address, {
          address,
          label: element.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        });
      element.removeAttribute('href');
    }
    if (element.localName === 'img') {
      const image = element as HTMLImageElement;
      const address = image.getAttribute('src')?.trim() ?? '';
      const tiny = [image.getAttribute('width'), image.getAttribute('height')].some(
        (size) => size !== null && Number(size) <= 2,
      );
      image.removeAttribute('srcset');
      if (tiny) {
        image.remove();
        continue;
      }
      const height = pictureHeight(image);
      if (isWeb(address)) {
        remoteImages++;
        remoteHeight += height;
      } else ownHeight += height;
    }
    for (const { name } of [...element.attributes])
      if (/^on/i.test(name) || ['action', 'formaction', 'ping', 'target'].includes(name))
        element.removeAttribute(name);
  }
  const styles = [...page.querySelectorAll('style')].map((style) => style.outerHTML);
  for (const style of page.body.querySelectorAll('style')) style.remove();
  const text = page.body.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const blocks = page.body.querySelectorAll('p, tr, li, h1, h2, h3, br').length;
  const attributes = ['bgcolor', 'style', 'dir', 'class']
    .flatMap((name) => {
      const holder = page.createElement('div');
      const value = page.body.getAttribute(name);
      if (value === null) return [];
      holder.setAttribute(name, value);
      return [holder.outerHTML.slice(5, -7)];
    })
    .join(' ');
  return {
    html: `<style>html{background:Canvas}body{margin:16px;font:14px/1.5 sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}@media (max-width:560px){table,td,th,div{max-width:100%!important}table[width],td[width]{width:auto!important}table[width]{min-width:100%}table[style*="width"],td[style*="width"],div[style*="width"]{width:auto!important;min-width:0!important}}</style>${styles.join('')}<body ${attributes}>${page.body.innerHTML}</body>`,
    links: [...links.values()],
    remoteImages,
    shortened: source.length > heavy,
    height: Math.round(40 + (text.length / 70) * 22 + blocks * 14 + ownHeight),
    remoteHeight,
  };
}
