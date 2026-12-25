/**
 * Zero-dependency pure-TypeScript Apache Parquet v1 binary writer.
 *
 * Produces standards-compliant uncompressed Parquet files (`PAR1` magic,
 * PLAIN-encoded data pages, Thrift Compact Protocol `FileMetaData`) readable
 * by PyArrow, DuckDB, Polars, and Spark — runnable identically in Node 22 and
 * Cloudflare Workers.
 */

export type ParquetColumnType = "BYTE_ARRAY" | "DOUBLE" | "INT64" | "BOOLEAN";

export interface ParquetColumnSpec {
  name: string;
  type: ParquetColumnType;
  /** UTF8 logical annotation for BYTE_ARRAY columns. */
  utf8?: boolean;
}

const textEncoder = new TextEncoder();

class ByteBuilder {
  private chunks: Uint8Array[] = [];
  private total = 0;

  writeByte(value: number): void {
    this.chunks.push(Uint8Array.of(value & 0xff));
    this.total += 1;
  }

  writeBytes(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.chunks.push(bytes);
    this.total += bytes.length;
  }

  writeU32LE(value: number): void {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setUint32(0, value >>> 0, true);
    this.writeBytes(new Uint8Array(buf));
  }

  writeI32LE(value: number): void {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setInt32(0, value | 0, true);
    this.writeBytes(new Uint8Array(buf));
  }

  writeI64LE(value: bigint): void {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setBigInt64(0, value, true);
    this.writeBytes(new Uint8Array(buf));
  }

  writeF64LE(value: number): void {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, value, true);
    this.writeBytes(new Uint8Array(buf));
  }

  get length(): number {
    return this.total;
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.total);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

/* ---------------- Thrift Compact Protocol Encoder ---------------- */

const T_BOOLEAN_TRUE = 1;
const T_BOOLEAN_FALSE = 2;
const T_I32 = 5;
const T_I64 = 6;
const T_BINARY = 8;
const T_LIST = 9;
const T_STRUCT = 12;

class CompactWriter {
  private readonly out = new ByteBuilder();
  private lastFieldId = 0;
  private readonly fieldStack: number[] = [];

  private writeVarint(n: bigint): void {
    let v = n;
    while (v >= 0x80n) {
      this.out.writeByte(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    this.out.writeByte(Number(v));
  }

  private writeZigZag(n: bigint): void {
    const zz = (n << 1n) ^ (n >> 63n);
    this.writeVarint(zz < 0n ? BigInt.asUintN(64, zz) : zz);
  }

  private writeFieldHeader(fieldId: number, typeId: number): void {
    const delta = fieldId - this.lastFieldId;
    if (delta > 0 && delta <= 15) {
      this.out.writeByte((delta << 4) | typeId);
    } else {
      this.out.writeByte(typeId);
      this.writeZigZag(BigInt(fieldId));
    }
    this.lastFieldId = fieldId;
  }

  beginStruct(): void {
    this.fieldStack.push(this.lastFieldId);
    this.lastFieldId = 0;
  }

  endStruct(): void {
    this.out.writeByte(0); // T_STOP
    this.lastFieldId = this.fieldStack.pop() ?? 0;
  }

  writeFieldI32(fieldId: number, value: number): void {
    this.writeFieldHeader(fieldId, T_I32);
    this.writeZigZag(BigInt(Math.trunc(value)));
  }

  writeFieldI64(fieldId: number, value: bigint | number): void {
    this.writeFieldHeader(fieldId, T_I64);
    this.writeZigZag(typeof value === "bigint" ? value : BigInt(Math.trunc(value)));
  }

  writeFieldBool(fieldId: number, value: boolean): void {
    this.writeFieldHeader(fieldId, value ? T_BOOLEAN_TRUE : T_BOOLEAN_FALSE);
  }

  writeFieldString(fieldId: number, value: string): void {
    const bytes = textEncoder.encode(value);
    this.writeFieldHeader(fieldId, T_BINARY);
    this.writeVarint(BigInt(bytes.length));
    this.out.writeBytes(bytes);
  }

  writeFieldStruct(fieldId: number, fn: () => void): void {
    this.writeFieldHeader(fieldId, T_STRUCT);
    this.beginStruct();
    fn();
    this.endStruct();
  }

  writeFieldList(fieldId: number, elemType: number, count: number, fn: () => void): void {
    this.writeFieldHeader(fieldId, T_LIST);
    if (count < 15) {
      this.out.writeByte((count << 4) | elemType);
    } else {
      this.out.writeByte(0xf0 | elemType);
      this.writeVarint(BigInt(count));
    }
    fn();
  }

  writeRawI32(value: number): void {
    this.writeZigZag(BigInt(Math.trunc(value)));
  }

  writeRawString(value: string): void {
    const bytes = textEncoder.encode(value);
    this.writeVarint(BigInt(bytes.length));
    this.out.writeBytes(bytes);
  }

  toUint8Array(): Uint8Array {
    return this.out.toUint8Array();
  }
}

/* --------------------- Parquet Encoding Helpers -------------------- */

const PARQUET_TYPE_CODE: Record<ParquetColumnType, number> = {
  BOOLEAN: 0,
  INT64: 2,
  DOUBLE: 5,
  BYTE_ARRAY: 6,
};

const ENCODING_PLAIN = 0;
const ENCODING_RLE = 3;
const COMPRESSION_UNCOMPRESSED = 0;
const PAGE_TYPE_DATA_PAGE = 0;
const REPETITION_REQUIRED = 0;
const CONVERTED_UTF8 = 0;

function encodePlainValues(spec: ParquetColumnSpec, values: unknown[]): Uint8Array {
  const buf = new ByteBuilder();
  if (spec.type === "BYTE_ARRAY") {
    for (const raw of values) {
      const str = raw === null || raw === undefined ? "" : String(raw);
      const bytes = textEncoder.encode(str);
      buf.writeI32LE(bytes.length);
      buf.writeBytes(bytes);
    }
  } else if (spec.type === "DOUBLE") {
    for (const raw of values) {
      const num = typeof raw === "number" && Number.isFinite(raw) ? raw : Number(raw ?? 0);
      buf.writeF64LE(Number.isFinite(num) ? num : 0);
    }
  } else if (spec.type === "INT64") {
    for (const raw of values) {
      const num = typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : Math.trunc(Number(raw ?? 0));
      buf.writeI64LE(BigInt(Number.isFinite(num) ? num : 0));
    }
  } else if (spec.type === "BOOLEAN") {
    // PLAIN boolean encoding packs LSB-first bits.
    let current = 0;
    let bit = 0;
    for (const raw of values) {
      if (raw) current |= 1 << bit;
      bit += 1;
      if (bit === 8) {
        buf.writeByte(current);
        current = 0;
        bit = 0;
      }
    }
    if (bit > 0) buf.writeByte(current);
  }
  return buf.toUint8Array();
}

function encodePageHeader(numValues: number, byteSize: number): Uint8Array {
  const w = new CompactWriter();
  w.beginStruct();
  w.writeFieldI32(1, PAGE_TYPE_DATA_PAGE); // type
  w.writeFieldI32(2, byteSize); // uncompressed_page_size
  w.writeFieldI32(3, byteSize); // compressed_page_size
  w.writeFieldStruct(5, () => {
    // DataPageHeader
    w.writeFieldI32(1, numValues); // num_values
    w.writeFieldI32(2, ENCODING_PLAIN); // encoding
    w.writeFieldI32(3, ENCODING_RLE); // definition_level_encoding
    w.writeFieldI32(4, ENCODING_RLE); // repetition_level_encoding
  });
  w.endStruct();
  return w.toUint8Array();
}

export function writeParquetTable(
  columns: ParquetColumnSpec[],
  rows: Array<Record<string, unknown>>,
): Uint8Array {
  const file = new ByteBuilder();
  const magic = textEncoder.encode("PAR1");
  file.writeBytes(magic);

  const numRows = rows.length;
  interface ChunkMeta {
    spec: ParquetColumnSpec;
    dataPageOffset: number;
    totalSize: number;
  }
  const chunkMetas: ChunkMeta[] = [];

  for (const spec of columns) {
    const startOffset = file.length;
    const values = rows.map((row) => row[spec.name]);
    const payload = encodePlainValues(spec, values);
    const pageHeader = encodePageHeader(numRows, payload.length);
    file.writeBytes(pageHeader);
    file.writeBytes(payload);
    chunkMetas.push({
      spec,
      dataPageOffset: startOffset,
      totalSize: file.length - startOffset,
    });
  }

  const totalByteSize = chunkMetas.reduce((acc, c) => acc + c.totalSize, 0);

  // Encode FileMetaData
  const meta = new CompactWriter();
  meta.beginStruct();
  meta.writeFieldI32(1, 1); // version = 1

  // schema: root + leaf elements
  meta.writeFieldList(2, T_STRUCT, columns.length + 1, () => {
    // root schema element
    meta.beginStruct();
    meta.writeFieldString(4, "schema");
    meta.writeFieldI32(5, columns.length);
    meta.endStruct();

    for (const spec of columns) {
      meta.beginStruct();
      meta.writeFieldI32(1, PARQUET_TYPE_CODE[spec.type]);
      meta.writeFieldI32(3, REPETITION_REQUIRED);
      meta.writeFieldString(4, spec.name);
      if (spec.type === "BYTE_ARRAY" && spec.utf8 !== false) {
        meta.writeFieldI32(6, CONVERTED_UTF8);
      }
      meta.endStruct();
    }
  });

  meta.writeFieldI64(3, numRows); // num_rows

  // row_groups: single row group
  meta.writeFieldList(4, T_STRUCT, 1, () => {
    meta.beginStruct();
    meta.writeFieldList(1, T_STRUCT, chunkMetas.length, () => {
      for (const chunk of chunkMetas) {
        meta.beginStruct();
        meta.writeFieldI64(2, chunk.dataPageOffset); // file_offset
        meta.writeFieldStruct(3, () => {
          // ColumnMetaData
          meta.writeFieldI32(1, PARQUET_TYPE_CODE[chunk.spec.type]); // type
          meta.writeFieldList(2, T_I32, 1, () => {
            meta.writeRawI32(ENCODING_PLAIN);
          });
          meta.writeFieldList(3, T_BINARY, 1, () => {
            meta.writeRawString(chunk.spec.name);
          });
          meta.writeFieldI32(4, COMPRESSION_UNCOMPRESSED); // codec
          meta.writeFieldI64(5, numRows); // num_values
          meta.writeFieldI64(6, chunk.totalSize); // total_uncompressed_size
          meta.writeFieldI64(7, chunk.totalSize); // total_compressed_size
          meta.writeFieldI64(9, chunk.dataPageOffset); // data_page_offset
        });
        meta.endStruct();
      }
    });
    meta.writeFieldI64(2, totalByteSize); // total_byte_size
    meta.writeFieldI64(3, numRows); // num_rows
    meta.endStruct();
  });

  meta.writeFieldString(6, "verqua-ranking-dataset-v1"); // created_by
  meta.endStruct();

  const metaBytes = meta.toUint8Array();
  file.writeBytes(metaBytes);
  file.writeU32LE(metaBytes.length);
  file.writeBytes(magic);

  return file.toUint8Array();
}
