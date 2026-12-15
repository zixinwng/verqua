export interface CsvRow {
  values: string[];
  line: number;
}

/** Minimal RFC 4180 parser that tracks the physical start line of each row. */
export function parseCsv(content: string): CsvRow[] {
  const text = content.replace(/^\uFEFF/u, "");
  const rows: CsvRow[] = [];
  let values: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let rowStartLine = 1;
  let index = 0;

  const endRow = (): void => {
    values.push(field);
    rows.push({ values, line: rowStartLine });
    values = [];
    field = "";
  };

  while (index < text.length) {
    const char = text[index]!;
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      field += char;
      if (char === "\n") line += 1;
      index += 1;
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === ",") {
      values.push(field);
      field = "";
      index += 1;
      continue;
    }
    if (char === "\r" || char === "\n") {
      endRow();
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      line += 1;
      rowStartLine = line;
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (field !== "" || values.length > 0) endRow();
  return rows;
}
