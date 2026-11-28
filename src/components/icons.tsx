/**
 * Íconos del workspace: un solo set, trazo 1.5px, 16px por defecto, `currentColor`.
 * SVG inline (sin dependencias). Todos son decorativos: el control que los usa
 * lleva su propio `aria-label`.
 */

import type { ReactNode, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconSpark = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    <path d="M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z" />
  </Svg>
);
export const IconSearch = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M20 20l-4.2-4.2" />
  </Svg>
);
export const IconClose = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);
export const IconChevronLeft = (p: IconProps) => (
  <Svg {...p}>
    <path d="M15 5l-7 7 7 7" />
  </Svg>
);
export const IconChevronRight = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 5l7 7-7 7" />
  </Svg>
);
export const IconMore = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
  </Svg>
);
export const IconStop = (p: IconProps) => (
  <Svg {...p}>
    <rect x="7" y="7" width="10" height="10" rx="2" />
  </Svg>
);
export const IconExpand = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Svg>
);
export const IconMinus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 12h12" />
  </Svg>
);
export const IconPlus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 6v12M6 12h12" />
  </Svg>
);
export const IconCopy = (p: IconProps) => (
  <Svg {...p}>
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </Svg>
);
export const IconCheck = (p: IconProps) => (
  <Svg {...p}>
    <polyline points="20 6 9 17 4 12" />
  </Svg>
);
export const IconExternal = (p: IconProps) => (
  <Svg {...p}>
    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    <polyline points="15 3 21 3 21 9" />
    <line x1="10" y1="14" x2="21" y2="3" />
  </Svg>
);

/** Íconos de los presets: tres columnas con la proporción de cada layout. */
function LayoutGlyph({ cols, ...p }: IconProps & { cols: [number, number, number] }) {
  const total = cols[0] + cols[1] + cols[2];
  const inner = 16;
  const gap = 1.5;
  const w = (n: number) => ((inner - gap * 2) * n) / total;
  const x1 = 4;
  const x2 = x1 + w(cols[0]) + gap;
  const x3 = x2 + w(cols[1]) + gap;
  return (
    <Svg {...p}>
      <rect x={x1} y="5" width={w(cols[0])} height="14" rx="1.5" />
      <rect x={x2} y="5" width={w(cols[1])} height="14" rx="1.5" fill="currentColor" fillOpacity="0.18" />
      <rect x={x3} y="5" width={w(cols[2])} height="14" rx="1.5" />
    </Svg>
  );
}

export const IconLayoutBalanced = (p: IconProps) => <LayoutGlyph cols={[1, 2, 1]} {...p} />;
export const IconLayoutResearch = (p: IconProps) => <LayoutGlyph cols={[0.4, 3, 0.9]} {...p} />;
export const IconLayoutConverse = (p: IconProps) => <LayoutGlyph cols={[1.6, 2, 0.4]} {...p} />;
export const IconLayoutBuild = (p: IconProps) => <LayoutGlyph cols={[0.4, 1.8, 1.8]} {...p} />;
