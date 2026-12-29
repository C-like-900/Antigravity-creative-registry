// ============================================================================
// Автономный парсер ZIP для GitHub Actions реестра (0 внешних зависимостей)
// Поддерживает STORED (0) и DEFLATE (8), проверяет CRC-32 и блокирует traversal.
// ============================================================================

import zlib from 'node:zlib';

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIR_HEADER_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const EOCD_SIZE = 22;
const MAX_EOCD_SEARCH_BYTES = 65557;
const COMPRESSION_STORED = 0;
const COMPRESSION_DEFLATE = 8;
const CRC32_POLYNOMIAL = 0xedb88320;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let byteVal = 0; byteVal < 256; byteVal += 1) {
    let checksum = byteVal;
    for (let bit = 0; bit < 8; bit += 1) {
      checksum = (checksum & 1) ? (CRC32_POLYNOMIAL ^ (checksum >>> 1)) : (checksum >>> 1);
    }
    table[byteVal] = checksum >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let checksum = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    checksum = CRC_TABLE[(checksum ^ buffer[i]) & 0xff] ^ (checksum >>> 8);
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

function sanitizeZipPath(rawName) {
  const normalized = String(rawName || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) {
    return null;
  }
  const segments = normalized.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0) {
    return null;
  }
  for (const segment of segments) {
    if (segment === '..' || /^[a-zA-Z]:$/.test(segment)) {
      return null;
    }
  }
  return segments.join('/');
}

export function parseZipBuffer(zipBuffer, { maxFiles = 300, maxTotalBytes = 16 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < EOCD_SIZE) {
    throw new Error('Invalid ZIP buffer');
  }

  const minSearchOffset = Math.max(0, zipBuffer.length - MAX_EOCD_SEARCH_BYTES);
  let eocdOffset = -1;
  for (let offset = zipBuffer.length - EOCD_SIZE; offset >= minSearchOffset; offset -= 1) {
    if (zipBuffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('ZIP End-of-Central-Directory not found');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > maxFiles) {
    throw new Error(`ZIP contains too many entries (${totalEntries} > ${maxFiles})`);
  }
  if (centralOffset + centralSize > eocdOffset) {
    throw new Error('Corrupt ZIP central directory');
  }

  const extractedEntries = [];
  let cursor = centralOffset;
  let totalUncompressedBytes = 0;

  for (let entryIndex = 0; entryIndex < totalEntries; entryIndex += 1) {
    if (cursor + CENTRAL_HEADER_SIZE > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== CENTRAL_DIR_HEADER_SIGNATURE) {
      throw new Error('Corrupt ZIP central directory entry');
    }

    const compressionMethod = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLength = zipBuffer.readUInt16LE(cursor + 28);
    const extraLength = zipBuffer.readUInt16LE(cursor + 30);
    const commentLength = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const rawName = zipBuffer.subarray(cursor + CENTRAL_HEADER_SIZE, cursor + CENTRAL_HEADER_SIZE + nameLength).toString('utf8');
    cursor += CENTRAL_HEADER_SIZE + nameLength + extraLength + commentLength;

    if (rawName.endsWith('/')) {
      continue;
    }

    const cleanName = sanitizeZipPath(rawName);
    if (!cleanName) {
      throw new Error(`Unsafe ZIP entry path: ${rawName}`);
    }

    if (
      localHeaderOffset + LOCAL_HEADER_SIZE > zipBuffer.length ||
      zipBuffer.readUInt32LE(localHeaderOffset) !== LOCAL_FILE_HEADER_SIGNATURE
    ) {
      throw new Error(`Corrupt local header for ${cleanName}`);
    }

    const localNameLength = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStartOffset = localHeaderOffset + LOCAL_HEADER_SIZE + localNameLength + localExtraLength;
    if (dataStartOffset + compressedSize > zipBuffer.length) {
      throw new Error(`Truncated ZIP entry: ${cleanName}`);
    }

    const compressedSlice = zipBuffer.subarray(dataStartOffset, dataStartOffset + compressedSize);
    let fileData;
    if (compressionMethod === COMPRESSION_STORED) {
      fileData = Buffer.from(compressedSlice);
    } else if (compressionMethod === COMPRESSION_DEFLATE) {
      fileData = zlib.inflateRawSync(compressedSlice, { maxOutputLength: maxTotalBytes });
    } else {
      throw new Error(`Unsupported ZIP compression method ${compressionMethod} for ${cleanName}`);
    }

    if (fileData.length !== uncompressedSize || crc32(fileData) !== expectedCrc) {
      throw new Error(`Integrity check failed for ${cleanName}`);
    }

    totalUncompressedBytes += fileData.length;
    if (totalUncompressedBytes > maxTotalBytes) {
      throw new Error('ZIP uncompressed size exceeds safety limit');
    }

    extractedEntries.push({ name: cleanName, data: fileData });
  }

  return extractedEntries;
}
