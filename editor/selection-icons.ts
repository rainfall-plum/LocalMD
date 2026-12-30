// Shared geometry from the approved LocalMD layout; no runtime dependency on the prototype.
const paths = {
  bold: "M7.05 4.65H12.5C18.25 4.65 18.25 11.7 12.5 11.7H7.05M12.5 11.7H13C19.2 11.7 19.2 19.35 13 19.35H7.05V4.65",
  italic: "M11 4.4H17.6M6.4 19.6H13M14.3 4.4 9.7 19.6",
  strike: "M17.6 7.6C17.2 5.25 15.15 3.9 12 3.9 8.85 3.9 6.85 5.45 6.85 7.8 6.85 10.35 9.3 11.25 12.1 12 15.15 12.8 17.4 13.65 17.4 16.15 17.4 18.45 15.2 20.1 11.95 20.1 8.75 20.1 6.45 18.7 6.05 16.05M3 12H21",
  link: "M10.55 8.12Q10.7 7.12 11.4 6.42L14.02 3.8A4.37 4.37 0 0 1 20.2 9.98L17.58 12.6Q16.88 13.3 15.88 13.45M13.45 15.88Q13.3 16.88 12.6 17.58L9.98 20.2A4.37 4.37 0 0 1 3.8 14.02L6.42 11.4Q7.12 10.7 8.12 10.55M8.6 15.4 15.4 8.6",
  "inline-code": "M6.55 6.9 1.65 12 6.55 17.1M17.45 6.9 22.35 12 17.45 17.1M14.3 3.8 9.7 20.2",
  clear: "M2.7 7.65V4.6H15.5V7.65M9.1 4.6V19.2M6.55 19.2H11.65M15.05 12.35 21.1 18.4M21.1 12.35 15.05 18.4",
  copy: "M8.6 5.3V4.4A1.8 1.8 0 0 1 10.4 2.6H18.8A1.8 1.8 0 0 1 20.6 4.4V14.4A1.8 1.8 0 0 1 18.8 16.2H18M5.2 7.8H13.6A1.8 1.8 0 0 1 15.4 9.6V19.6A1.8 1.8 0 0 1 13.6 21.4H5.2A1.8 1.8 0 0 1 3.4 19.6V9.6A1.8 1.8 0 0 1 5.2 7.8Z",
  paragraph: "M5.2 7.7V4.6H18.8V7.7M12 4.6V19.4M9.25 19.4H14.75",
  heading: "M2.65 4.75V19.25M12.45 4.75V19.25M2.65 12H12.45",
  bullet: "M10 6.7H21M10 17.3H21",
  ordered: "M2.55 5.15 4.45 3.95V9.45M2.1 15.85C2.48 13.83 6.12 13.83 6.12 15.97 6.12 17.31 4.2 18.58 2.15 19.95H6.25",
  task: "M1.6 6.2 4 8.85 7.2 3.65M2.65 14.85H6.25Q6.9 14.85 6.9 15.5V19.1Q6.9 19.75 6.25 19.75H2.65Q2 19.75 2 19.1V15.5Q2 14.85 2.65 14.85Z",
  table: "M3 4.8H21V19.2H3ZM3 9.6H21M3 14.4H21M9 4.8V19.2",
  mixed: "M3.5 5.8H17.5M3.5 12H20.5M3.5 18.2H13",
  chevron: "M9.25 5.75 15.5 12 9.25 18.25",
  check: "M3.8 12.1 10.05 18.45 20.1 5.65"
} as const

const solids = {
  bullet: "M5.8 6.7a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 1 1 3.5 0M5.8 17.3a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 1 1 3.5 0",
  fold: "M2.2 4.65Q2.2 3.3 3.38 3.98L7.1 6.11Q8.1 6.7 7.1 7.29L3.38 9.42Q2.2 10.1 2.2 8.75ZM2.2 15.25Q2.2 13.9 3.38 14.58L7.1 16.71Q8.1 17.3 7.1 17.89L3.38 20.02Q2.2 20.7 2.2 19.35Z",
  quote: "M2 14.35C2 9.3 4.75 5.85 9.5 5.25V7C6.1 7.75 4.22 9.9 3.95 12.7A3.95 3.95 0 1 1 2 15.15ZM13 14.35C13 9.3 15.75 5.85 20.5 5.25V7C17.1 7.75 15.22 9.9 14.95 12.7A3.95 3.95 0 1 1 13 15.15Z"
} as const

const digits = {
  h1: "M16.65 12.75 19.75 10.7V19.25",
  h2: "M16.15 12.85C16.5 9.65 21.45 9.7 21.45 12.8 21.45 14.82 18.55 16.85 15.95 19.25H21.7",
  h3: "M16.3 11.78C17.5 10.01 21.2 10.1 21.2 12.6 21.2 14.03 19.97 14.8 18.2 14.8 20.36 14.8 21.55 15.63 21.55 17.05 21.55 19.77 17.48 20.32 15.95 18.05",
  h4: "M20.25 19.25V10.68L15.5 16.72H22.1",
  h5: "M21.08 10.8H16.75L16.33 14.73C18.4 13.48 21.55 14.23 21.55 16.8 21.55 19.65 17.95 20.36 16.05 18.39",
  h6: "M20.8 10.64C17.76 10.75 16.04 13.72 16.04 16.64A2.76 2.76 0 1 0 21.56 16.64C21.56 13.3 16.88 13.03 16.04 16.16"
} as const

type Heading = keyof typeof digits
export type SelectionIcon = Exclude<keyof typeof paths, 'heading'> | keyof typeof solids | Heading | 'fence'
const isHeading = (name: SelectionIcon): name is Heading => name in digits

export function selectionIcon(name: SelectionIcon): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.classList.add('lmd-selection-glyph')
  svg.dataset.glyph = name
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', focusable: 'false'
  })) svg.setAttribute(key, value)
  function draw(d: string, kind?: 'digit' | 'solid') {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', d)
    if (kind === 'digit') path.classList.add('lmd-digit')
    if (kind === 'solid') {
      path.setAttribute('fill', 'currentColor')
      path.setAttribute('stroke', 'none')
    }
    svg.append(path)
  }
  if (isHeading(name)) {
    draw(paths.heading)
    draw(digits[name], 'digit')
  } else if (name === 'ordered' || name === 'task' || name === 'fold') {
    draw(paths.bullet)
    if (name === 'fold') draw(solids.fold, 'solid')
    else draw(paths[name], name === 'ordered' ? 'digit' : undefined)
  } else if (name === 'fence') {
    draw(paths['inline-code'])
  } else if (name === 'quote') {
    draw(solids.quote, 'solid')
  } else {
    draw(paths[name])
    if (name === 'bullet') draw(solids.bullet, 'solid')
  }
  return svg
}
