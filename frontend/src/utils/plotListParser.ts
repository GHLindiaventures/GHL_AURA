/** One plot row, as sent to POST /jamin/projects/{id}/plots/bulk. */
export interface PlotListRow {
  plotNumber: string;
  areaSqFt?: number;
  areaSqM?: number;
  dimensions?: string;
  facing?: string;
  price?: number;
  pricePerSqft?: number;
  notes?: string;
}

export interface ParsedPlotList {
  rows: PlotListRow[];
  warnings: string[];
  /** Which columns were recognised (for the preview header). */
  columns: string[];
}

type Col = 'plot' | 'sqft' | 'sqm' | 'dimensions' | 'facing' | 'price' | 'rate' | 'notes' | 'skip';

const toNumber = (v: string): number | undefined => {
  const cleaned = v.replace(/[₹,\s]/g, '').replace(/(sq\.?ft|sqft|sq\.?m|sqm|\/-)/gi, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const classifyHeader = (raw: string): Col => {
  const h = raw.trim().toLowerCase();
  if (!h) return 'skip';
  if (/(sq\.?\s*m\b|sqm|square\s*met)/.test(h)) return 'sqm';
  if (/(sq\.?\s*ft|sqft|square\s*f|\bcents?\b)/.test(h) && !/rate|per/.test(h)) return 'sqft';
  if (/rate|per\s*sq/.test(h)) return 'rate';
  if (/dimension|size|length|\bx\b/.test(h)) return 'dimensions';
  if (/facing|direction|orientation/.test(h)) return 'facing';
  if (/price|total|amount|cost|value/.test(h)) return 'price';
  if (/note|remark|comment/.test(h)) return 'notes';
  if (/plot|site|^no\.?$|^sl\.?\s*no|^s\.?\s*no|number/.test(h)) return 'plot';
  if (/^area/.test(h)) return 'sqft';
  return 'skip';
};

/** Excel copy-paste is tab separated; CSV files use commas (or semicolons). */
const splitLine = (line: string, delimiter: string): string[] => {
  if (delimiter === ',') {
    // simple CSV: honour "quoted, values"
    const out: string[] = [];
    let cur = '';
    let quoted = false;
    for (const ch of line) {
      if (ch === '"') quoted = !quoted;
      else if (ch === ',' && !quoted) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out;
  }
  return line.split(delimiter);
};

const COLUMN_LABEL: Record<Col, string> = {
  plot: 'Plot no', sqft: 'Area (sq.ft)', sqm: 'Area (sq.m)', dimensions: 'Dimensions', facing: 'Facing',
  price: 'Price', rate: 'Rate / sq.ft', notes: 'Notes', skip: '—',
};

/**
 * Turns pasted rows (from Excel / a CSV file) into plots.
 * A header row is detected from its words ("Site no", "Area sq.ft", "Facing", ...). Without one the order is:
 * Plot no, Area (sq.ft), Dimensions, Facing, Price.
 */
export const parsePlotList = (text: string): ParsedPlotList => {
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+$/, '')).filter(l => l.trim().length > 0);
  if (lines.length === 0) return { rows: [], warnings: [], columns: [] };

  const sample = lines.slice(0, 5).join('\n');
  const delimiter = sample.includes('\t') ? '\t' : sample.includes(';') && !sample.includes(',') ? ';' : sample.includes(',') ? ',' : '\t';

  const first = splitLine(lines[0], delimiter);
  const headerCols = first.map(classifyHeader);
  const looksLikeHeader = headerCols.some(c => c !== 'skip') && !/^\d+$/.test(first[0].trim());
  let cols: Col[];
  let dataLines = lines;
  if (looksLikeHeader) {
    cols = headerCols;
    if (!cols.includes('plot')) cols[0] = 'plot';
    dataLines = lines.slice(1);
  } else {
    cols = ['plot', 'sqft', 'dimensions', 'facing', 'price'];
    warnings.push('No header row found: assuming the columns are Plot no, Area (sq.ft), Dimensions, Facing, Price.');
  }

  const rows: PlotListRow[] = [];
  const seen = new Set<string>();
  dataLines.forEach((line, i) => {
    const cells = splitLine(line, delimiter).map(c => c.trim());
    const row: PlotListRow = { plotNumber: '' };
    cols.forEach((col, idx) => {
      const v = cells[idx] ?? '';
      if (!v) return;
      switch (col) {
        case 'plot': row.plotNumber = v.replace(/^plot\s*/i, '').trim(); break;
        case 'sqft': row.areaSqFt = toNumber(v) ? Math.round(toNumber(v)!) : undefined; break;
        case 'sqm': row.areaSqM = toNumber(v); break;
        case 'dimensions': row.dimensions = v; break;
        case 'facing': row.facing = v; break;
        case 'price': row.price = toNumber(v); break;
        case 'rate': row.pricePerSqft = toNumber(v); break;
        case 'notes': row.notes = v; break;
        default: break;
      }
    });
    if (!row.plotNumber) { warnings.push(`Row ${i + (looksLikeHeader ? 2 : 1)} has no plot number and was ignored.`); return; }
    const key = row.plotNumber.toLowerCase();
    if (seen.has(key)) { warnings.push(`Plot ${row.plotNumber} appears more than once; the first row is used.`); return; }
    seen.add(key);
    rows.push(row);
  });

  const used = Array.from(new Set(cols.filter(c => c !== 'skip'))).map(c => COLUMN_LABEL[c]);
  return { rows, warnings, columns: used };
};
