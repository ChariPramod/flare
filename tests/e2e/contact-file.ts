import ExcelJS from 'exceljs';

type Source = { format: string; data: string; sheet?: string };
type ContactFile = {
  headers: string[];
  rows: string[][];
  rowNumbers: number[];
  sheets?: string[];
  sheet?: string;
};

function table([headers = [], ...rows]: string[][]): ContactFile {
  if (!rows.length) throw new Error('The file must contain at least one contact row');
  return { headers, rows, rowNumbers: rows.map((_row, index) => index + 2) };
}

function jsonTable(data: string): ContactFile {
  const contacts = JSON.parse(data) as Record<string, unknown>[];
  const headers = [...new Set(contacts.flatMap((contact) => Object.keys(contact)))];
  return {
    headers,
    rows: contacts.map((contact) => headers.map((name) => String(contact[name] ?? ''))),
    rowNumbers: contacts.map((_contact, index) => index + 1),
  };
}

async function excelTable({ data, sheet }: Source): Promise<ContactFile> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(data, 'base64') as unknown as ExcelJS.Buffer);
  const chosen = sheet ? book.getWorksheet(sheet) : book.worksheets[0];
  if (!chosen) throw new Error('Selected Excel sheet was not found or is hidden');
  const lines: string[][] = [];
  chosen.eachRow((row) => {
    lines.push(
      Array.from({ length: chosen.columnCount }, (_, index) => row.getCell(index + 1).text),
    );
  });
  return { ...table(lines), sheets: book.worksheets.map(({ name }) => name), sheet: chosen.name };
}

export async function parseContactFile(source: Source): Promise<ContactFile> {
  if (source.format === 'xlsx') return excelTable(source);
  if (source.format === 'json') return jsonTable(source.data);
  const separator = source.format === 'tsv' ? '\t' : ',';
  const lines = source.data.split(/\r?\n/).filter(Boolean);
  return table(lines.map((line) => line.split(separator)));
}
