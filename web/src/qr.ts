import make from 'qrcode-generator';

/** Text as a QR picture, always dark on light so cameras can read it. */
export function qr(text: string, label = 'Invoice'): SVGElement {
  const code = make(0, 'L');
  code.addData(text);
  code.make();
  const n = code.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x + 2} ${y + 2}h1v1h-1z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + 4} ${n + 4}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${label} as a QR code`);
  svg.innerHTML = `<path fill="#f4f6f7" d="M0 0h${n + 4}v${n + 4}H0z"/><path fill="#14171a" d="${d}"/>`;
  return svg;
}
