/**
 * rae-web · zip.js
 * Creador de ZIP (método STORE, sin compresión) sin dependencias.
 * Funciona en navegador y Node (crc32 + UTF-8 + estructura ZIPX mínima).
 */

/** Tabla CRC32 precomputada. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** Empaqueta archivos [{name, content}] y devuelve Uint8Array del ZIP. */
export function makeZip(files, textEncoder) {
  const enc = textEncoder || new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const dataBytes = enc.encode(f.content ?? '');
    const crc = crc32(dataBytes);

    // Cabecera local (PK\x03\x04)
    const local = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);   // firma
    dv.setUint16(4, 20, true);           // versión necesaria
    dv.setUint16(6, 0x0800, true);       // flags: nombre UTF-8
    dv.setUint16(8, 0, true);            // método STORE
    dv.setUint16(10, 0, true);           // hora
    dv.setUint16(12, 0x21, true);        // fecha (1980-01-01 aprox)
    dv.setUint32(14, crc, true);
    dv.setUint32(18, dataBytes.length, true);
    dv.setUint32(22, dataBytes.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, dataBytes);

    // Entrada central (PK\x01\x02)
    const cent = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cent.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);           // versión hecha con
    cv.setUint16(6, 20, true);           // versión necesaria
    cv.setUint16(8, 0x0800, true);       // flags UTF-8
    cv.setUint16(10, 0, true);           // STORE
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);           // extra
    cv.setUint16(32, 0, true);           // comentario
    cv.setUint16(34, 0, true);           // disco
    cv.setUint16(36, 0, true);           // atributos internos
    cv.setUint32(38, 0, true);           // atributos externos
    cv.setUint32(42, offset, true);      // offset local
    cent.set(nameBytes, 46);
    central.push(cent);

    offset += local.length + dataBytes.length;
  }

  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of [...chunks, ...central, end]) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/** Convierte Uint8Array a base64 (navegador). */
export function zipToBase64(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
