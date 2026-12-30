// Original toolbar pictograms. All geometry uses the same optical grid; no
// webfont, external sprite, or Vditor theme-specific assets are required.
const paths={
 paragraph:'M5 8V5h14v3 M12 5v14 M9 19h6',
 bold:'M7 4.5h5.9c5.9 0 6.2 7.3.2 7.3H7 M7 4.5v15h6.5c6.5 0 6.4-7.7-.4-7.7',
 italic:'M11 4.8h7 M6 19.2h7 M14.8 4.8l-5.6 14.4',
 strike:'M17.4 7.3c-.8-1.7-2.7-2.7-5.3-2.7-3 0-5 1.5-5 3.7 0 1.6 1.5 2.7 4 3.4 M16.5 14.1c.9.7 1.2 1.4 1.2 2.2 0 2-2.1 3.4-5.3 3.4-2.8 0-4.9-1.1-5.9-3 M3 12h18',
 link:'M9 14.9l6-5.8 M13 7.5l2-1.9a3.8 3.8 0 0 1 5.3 5.4l-3.5 3.5a3.8 3.8 0 0 1-5.1.3 M11 16.5l-2 1.9a3.8 3.8 0 0 1-5.3-5.4l3.5-3.5a3.8 3.8 0 0 1 5.1-.3',
 'inline-code':'M6.8 7.9 2.6 12l4.2 4.1 M17.2 7.9l4.2 4.1-4.2 4.1 M14.2 4.5l-4.4 15',
 copy:'M8.4 5.4V4.2c0-.8.6-1.4 1.4-1.4h8.4c.8 0 1.4.6 1.4 1.4v11.2c0 .8-.6 1.4-1.4 1.4h-1.1 M5.7 7.4h8.5q1.4 0 1.4 1.4v10.8q0 1.4-1.4 1.4H5.7q-1.4 0-1.4-1.4V8.8q0-1.4 1.4-1.4Z',
 bullet:'M4.3 6.2h.1 M4.3 12h.1 M4.3 17.8h.1 M8.3 6.2h12 M8.3 12h12 M8.3 17.8h12',
 ordered:'M2.7 5.7l1.7-1.1v5.8 M2.8 10.4h3 M2.5 14.7c.5-1.8 3.8-1.9 3.8.1 0 1.5-2.6 3.1-3.9 4.7h4 M9.7 7.5h11 M9.7 16.7h11',
 task:'M2.6 6.1l1.6 1.6 2.9-3.1 M10 6.6h10 M3 14h4v4H3z M10 16h10',
 fold:'M3.5 7.4v9.2l5.8-4.6z M12.4 8h8 M12.4 12h8 M12.4 16h5',
 quote:'M4 4.7v14.6 M8.5 7.6h11 M8.5 12h11 M8.5 16.4h7',
 fence:'M3.2 4.6h17.6v14.8H3.2z M8.9 9.2l-2.7 2.8 2.7 2.8 M15.1 9.2l2.7 2.8-2.7 2.8',
 table:'M3.2 4.6h17.6v14.8H3.2z M3.2 9.6h17.6 M3.2 14.5h17.6 M9.1 4.6v14.8',
 mixed:'M4 6h13 M4 12h16 M4 18h9',
 chevron:'M9 5.5l6.5 6.5L9 18.5',check:'M4.4 12.2l4.8 4.8L19.6 6.7'
} as const
const digits={
 h1:'M15.8 14.5l2.6-1.6v7',
 h2:'M15.1 14.7c.8-2.7 5-2.5 5 .1 0 1.7-3.5 3.5-5.1 5.1h5.4',
 h3:'M15.2 13.8c1.5-1.2 4.7-1.5 4.7.6 0 1.5-1.7 2-3.1 2.1 1.8 0 3.5.3 3.5 1.7 0 2.1-3.6 2.4-5.3 1.1',
 h4:'M19.1 20v-7.1l-4.6 4.8h6.6',
 h5:'M20 13.1h-4.3l-.4 3.3c1.3-.6 4.8-.8 4.8 1.5 0 2.2-3.1 2.6-5 1.3',
 h6:'M19.4 13c-2.8.1-4.4 2.5-4.4 4.8 0 1.5.9 2.3 2.5 2.3 1.5 0 2.7-.8 2.7-2.2s-1.1-2.1-2.4-2.1c-1.1 0-2.1.4-2.7 1'
} as const
type Heading=keyof typeof digits
export type SelectionIcon=keyof typeof paths|Heading
const isHeading=(id:SelectionIcon):id is Heading=>id in digits
export function selectionIcon(id:SelectionIcon):SVGSVGElement{
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg')
 svg.classList.add('lmd-selection-glyph');svg.setAttribute('viewBox','0 0 24 24')
 svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false')
 svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor')
 svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round')
 function line(d:string,w:string){const p=document.createElementNS(ns,'path');p.setAttribute('d',d);p.setAttribute('stroke-width',w);svg.append(p)}
 if(isHeading(id)){line('M3.8 5v13.3 M12 5v13.3 M3.8 11.5H12','2');line(digits[id],'1.45')}
 else line(paths[id],id==='bold'?'2.75':id==='paragraph'?'2.1':'1.85')
 return svg
}
