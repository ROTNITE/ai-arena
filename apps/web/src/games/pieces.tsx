export const silhouettes: Record<string, string> = {
  p: 'M17 36c2-4 3-8 4-14-4-1-6-4-6-7a9 9 0 0 1 18 0c0 3-2 6-6 7 1 6 2 10 4 14z',
  r: 'M14 36l3-16-5-4V7h6v5h3V7h6v5h3V7h6v9l-5 4 3 16z',
  n: 'M12 36c0-7 4-15 12-19l-8 2-5 4-4-5L18 7l3 1 3-5 4 5c8 2 12 10 10 19l-2 9z',
  b: 'M14 36l5-13c-6-3-5-8-2-12l7-8 7 8c3 4 4 9-2 12l5 13z',
  q: 'M13 35 8 16l10 9 1-13 5 11 5-11 1 13 10-9-5 19z',
  k: 'M15 36l3-10c-4-3-9-6-9-11 0-6 7-8 15-2 8-6 15-4 15 2 0 5-5 8-9 11l3 10z',
};
const white = '#f5eedb', dark = '#1c2737';
const accents: Record<string, string> = {
  p: 'M19 19c3 2 7 2 10 0', r: 'M17 20h14 M15 16h18', n: 'M19 13l2-1 M27 10c5 5 7 11 5 20', b: 'm26 10-6 7 M19 24h10',
  q: 'M14 30h20', k: 'M18 26h12 M24 13V3 M20 6h8',
};
export function Piece({ code }: { code: string }) {
  const color = code === code.toUpperCase();
  const kind = code.toLowerCase();
  const fill = color ? white : dark;
  const stroke = color ? '#424652' : '#0e1725';
  const detail = color ? '#8f7d69' : '#96a7bb';
  return <svg viewBox="0 0 48 48" aria-hidden="true" className="piece" xmlns="http://www.w3.org/2000/svg">
    <path d={silhouettes[kind]} fill={fill} stroke={stroke} strokeWidth="1.7" strokeLinejoin="round"/>
    {kind === 'q' && [8, 19, 29, 40].map((x, i) => <circle key={x} cx={x} cy={i === 0 || i === 3 ? 14 : 10} r="2.4" fill={fill} stroke={stroke} strokeWidth="1.4"/>)}
    <path d={accents[kind]} fill="none" stroke={detail} strokeWidth={kind === 'k' ? '2' : '1.4'} strokeLinecap="round"/>
    <path d="M13 35h22l4 5v3H9v-3z" fill={fill} stroke={stroke} strokeWidth="1.7" strokeLinejoin="round"/>
    <path d="M12 40h24" stroke={detail} strokeWidth="1.2" strokeLinecap="round"/>
  </svg>;
}
