// A tiny PDF writer: US Letter pages, Helvetica text, lines and filled boxes.
// It has no dependencies, so it runs unchanged in Deno, Node and the browser.
// That's all a one-page payroll summary needs.

// Advance widths (1/1000 em) for ASCII 32..126.
const W_NORMAL = [280,280,350,550,550,890,660,190,330,330,390,580,280,330,280,280,550,550,550,550,550,550,550,550,550,550,280,280,580,580,580,550,1010,660,660,720,720,660,610,780,720,280,500,660,550,830,720,780,660,780,720,660,610,720,660,940,660,660,610,280,280,280,470,550,330,550,550,500,550,550,280,550,550,220,220,500,220,830,550,550,550,550,330,500,280,550,500,720,500,500,500,330,260,330,580];
const W_BOLD = [280,330,470,550,550,890,720,240,330,330,390,580,280,330,280,280,550,550,550,550,550,550,550,550,550,550,330,330,580,580,580,610,970,720,720,720,720,660,610,780,720,280,550,720,610,830,720,780,660,780,720,660,610,720,660,940,660,660,610,330,280,330,580,550,330,550,610,550,610,550,330,610,610,280,280,550,280,890,610,610,610,610,390,550,330,610,550,780,550,550,500,390,280,390,580];

// WinAnsi codes for the few non-ASCII characters we use; anything else becomes '?'.
const WIN_ANSI: Record<string, [number, number]> = {
  '–': [0x96, 550], // en dash
  '—': [0x97, 1000], // em dash
  '’': [0x92, 220],
  '‘': [0x91, 220],
  '“': [0x93, 330],
  '”': [0x94, 330],
  '•': [0x95, 350],
  '…': [0x85, 1000],
  'é': [0xe9, 550],
  'á': [0xe1, 550],
  'í': [0xed, 280],
  'ó': [0xf3, 550],
  'ú': [0xfa, 550],
  'ñ': [0xf1, 550],
  'ü': [0xfc, 550],
  'É': [0xc9, 660],
  'Ñ': [0xd1, 720]
};

function encode(text: string): { bytes: number[]; width: (bold: boolean) => number } {
  const bytes: number[] = [];
  let wn = 0;
  let wb = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c >= 32 && c < 127) {
      bytes.push(c);
      wn += W_NORMAL[c - 32];
      wb += W_BOLD[c - 32];
    } else if (WIN_ANSI[ch]) {
      bytes.push(WIN_ANSI[ch][0]);
      wn += WIN_ANSI[ch][1];
      wb += WIN_ANSI[ch][1];
    } else {
      bytes.push(63); // '?'
      wn += 550;
      wb += 610;
    }
  }
  return { bytes, width: (bold) => (bold ? wb : wn) };
}

function pdfString(bytes: number[]): string {
  let s = '(';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) s += '\\' + String.fromCharCode(b);
    else if (b < 32 || b > 126) s += '\\' + b.toString(8).padStart(3, '0');
    else s += String.fromCharCode(b);
  }
  return s + ')';
}

export interface TextOptions {
  size?: number;
  bold?: boolean;
  align?: 'left' | 'right' | 'center';
  color?: [number, number, number]; // 0..1
}

const n = (v: number) => (Math.round(v * 100) / 100).toString();

export class PdfDoc {
  readonly width = 612;
  readonly height = 792;
  private pages: string[][] = [[]];

  get pageCount() {
    return this.pages.length;
  }

  addPage() {
    this.pages.push([]);
  }

  private get ops() {
    return this.pages[this.pages.length - 1];
  }

  textWidth(text: string, size = 10, bold = false): number {
    return (encode(text).width(bold) * size) / 1000;
  }

  /** Draw text with its baseline at (x, y), y measured from the top of the page. */
  text(x: number, y: number, text: string, o: TextOptions = {}) {
    const size = o.size ?? 10;
    const enc = encode(text);
    const w = (enc.width(!!o.bold) * size) / 1000;
    const left = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    const [r, g, b] = o.color ?? [0, 0, 0];
    this.ops.push(
      `BT ${n(r)} ${n(g)} ${n(b)} rg /${o.bold ? 'F2' : 'F1'} ${n(size)} Tf ${n(left)} ${n(this.height - y)} Td ${pdfString(enc.bytes)} Tj ET`
    );
  }

  /** Shorten text with '…' until it fits in maxWidth points. */
  fit(text: string, maxWidth: number, size = 10, bold = false): string {
    if (this.textWidth(text, size, bold) <= maxWidth) return text;
    let t = text;
    while (t.length > 1 && this.textWidth(t + '…', size, bold) > maxWidth) t = t.slice(0, -1);
    return t + '…';
  }

  line(x1: number, y1: number, x2: number, y2: number, width = 0.75, gray = 0) {
    this.ops.push(`${n(gray)} G ${n(width)} w ${n(x1)} ${n(this.height - y1)} m ${n(x2)} ${n(this.height - y2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number, color: [number, number, number]) {
    this.ops.push(`${n(color[0])} ${n(color[1])} ${n(color[2])} rg ${n(x)} ${n(this.height - y - h)} ${n(w)} ${n(h)} re f`);
  }

  output(): Uint8Array {
    const objects: string[] = [];
    const add = (body: string) => objects.push(body); // returns the new object number
    const catalog = add('');
    const pagesObj = add('');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const pageNums: number[] = [];
    for (const ops of this.pages) {
      const content = ops.join('\n');
      const c = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      pageNums.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${this.width} ${this.height}] ` +
            `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`
        )
      );
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageNums.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageNums.length} >>`;

    // Every character in the file is a single byte (text was escaped above),
    // so string lengths are byte offsets.
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
    return bytes;
  }
}
