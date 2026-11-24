function iconSvg(color: boolean) {
  const background = color ? '<rect width="512" height="512" rx="112" fill="#F4EFE6"/>' : "";
  const star = color ? "#D97757" : "currentColor";
  const edge = color ? "#F4EFE6" : "currentColor";
  const frame = color ? "#1F1E1D" : "none";
  return `<svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
<g transform="scale(0.046875)">${background}
<g fill="${star}" stroke="${star}" stroke-width="9" stroke-linejoin="round">
<path d="M212.3 217.9 L361.8 232.1 L363.3 221.7 L215.7 194.1 Z"/>
<path d="M206.6 215.5 L303.0 282.2 L309.4 273.9 L221.4 196.5 Z"/>
<path d="M202.9 210.5 L262.5 340.1 L272.2 336.2 L225.1 201.5 Z"/>
<path d="M202.1 204.3 L193.8 312.2 L204.2 313.7 L225.9 207.7 Z"/>
<path d="M204.5 198.6 L117.5 321.0 L125.8 327.4 L223.5 213.4 Z"/>
<path d="M209.5 194.9 L98.0 247.2 L101.9 256.9 L218.5 217.1 Z"/>
<path d="M215.7 194.1 L76.6 181.4 L75.1 191.8 L212.3 217.9 Z"/>
<path d="M221.4 196.5 L134.5 137.2 L128.0 145.5 L206.6 215.5 Z"/>
<path d="M225.1 201.5 L163.8 67.7 L154.1 71.7 L202.9 210.5 Z"/>
<path d="M225.9 207.7 L235.9 87.9 L225.5 86.4 L202.1 204.3 Z"/>
<path d="M223.5 213.4 L301.3 102.9 L293.0 96.4 L204.5 198.6 Z"/>
<path d="M218.5 217.1 L318.9 169.3 L315.0 159.6 L209.5 194.9 Z"/>
</g>
<circle cx="214" cy="206" r="25.5" fill="${star}"/>
<rect x="268" y="282" width="204" height="164" rx="36" fill="${frame}" stroke="${edge}" stroke-width="16"/>
<path d="M312 334 L354 364 L312 394" fill="none" stroke="${edge}" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M374 398 H428" stroke="${star}" stroke-width="22" stroke-linecap="round"/>
</g>
</svg>`;
}

export const adminIcon = {svg: iconSvg(false)};
export const headerIcon = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(iconSvg(true));
