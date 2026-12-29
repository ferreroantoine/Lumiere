import { createHash } from 'node:crypto';

/**
 * Lecture d'un fichier `.torrent` (bencode) : empreinte (SHA-1 du dictionnaire `info`), nom,
 * fichiers et taille. Sert à vérifier que le tracker a bien renvoyé le torrent attendu avant de
 * le confier au moteur.
 */

export type Bencoded = number | Buffer | Bencoded[] | { [key: string]: Bencoded };

export class TorrentFileError extends Error {}

interface Cursor {
  data: Buffer;
  at: number;
  /** Début et fin du dictionnaire `info` de premier niveau (empreinte). */
  info: { start: number; end: number } | null;
}

const MAX_DEPTH = 64;

function decodeAt(cursor: Cursor, depth: number): Bencoded {
  if (depth > MAX_DEPTH) throw new TorrentFileError('Torrent trop imbriqué.');
  const { data } = cursor;
  const byte = data[cursor.at];
  if (byte === undefined) throw new TorrentFileError('Torrent tronqué.');
  // Entier : i<nombre>e
  if (byte === 0x69) {
    const end = data.indexOf(0x65, cursor.at);
    if (end < 0) throw new TorrentFileError('Entier mal formé.');
    const text = data.toString('ascii', cursor.at + 1, end);
    if (!/^-?\d+$/.test(text)) throw new TorrentFileError('Entier mal formé.');
    cursor.at = end + 1;
    return Number(text);
  }
  // Liste : l…e
  if (byte === 0x6c) {
    cursor.at += 1;
    const list: Bencoded[] = [];
    while (data[cursor.at] !== 0x65) list.push(decodeAt(cursor, depth + 1));
    cursor.at += 1;
    return list;
  }
  // Dictionnaire : d<clé><valeur>…e
  if (byte === 0x64) {
    cursor.at += 1;
    const dict: { [key: string]: Bencoded } = {};
    while (data[cursor.at] !== 0x65) {
      if (data[cursor.at] === undefined) throw new TorrentFileError('Torrent tronqué.');
      const key = decodeAt(cursor, depth + 1);
      if (!Buffer.isBuffer(key)) throw new TorrentFileError('Clé de dictionnaire invalide.');
      const name = key.toString('utf8');
      const start = cursor.at;
      dict[name] = decodeAt(cursor, depth + 1);
      if (depth === 0 && name === 'info') cursor.info = { start, end: cursor.at };
    }
    cursor.at += 1;
    return dict;
  }
  // Chaîne : <longueur>:<octets>
  if (byte >= 0x30 && byte <= 0x39) {
    const colon = data.indexOf(0x3a, cursor.at);
    if (colon < 0) throw new TorrentFileError('Chaîne mal formée.');
    const length = Number(data.toString('ascii', cursor.at, colon));
    if (!Number.isSafeInteger(length) || colon + 1 + length > data.length) {
      throw new TorrentFileError('Torrent tronqué.');
    }
    cursor.at = colon + 1 + length;
    return data.subarray(colon + 1, cursor.at);
  }
  throw new TorrentFileError('Ce fichier n’est pas un torrent.');
}

/** Décode un contenu bencode complet. */
export function decodeBencode(data: Buffer): {
  value: Bencoded;
  info: { start: number; end: number } | null;
} {
  const cursor: Cursor = { data, at: 0, info: null };
  const value = decodeAt(cursor, 0);
  if (cursor.at !== data.length) throw new TorrentFileError('Données en trop après le torrent.');
  return { value, info: cursor.info };
}

export interface TorrentFileEntry {
  /** Chemin dans le torrent, avec des « / » (sans le dossier racine d'un torrent multi-fichiers). */
  path: string;
  size: number;
}

export interface TorrentMeta {
  /** Empreinte v1 (SHA-1 du dictionnaire `info`), en minuscules. */
  infoHash: string;
  /** Nom du torrent (fichier unique, ou dossier racine). */
  name: string;
  files: TorrentFileEntry[];
  totalSize: number;
  /** Torrent de tracker privé (ni DHT ni échange de pairs). */
  private: boolean;
}

function text(value: Bencoded | undefined): string | null {
  return Buffer.isBuffer(value) ? value.toString('utf8') : null;
}

function isDict(value: Bencoded | undefined): value is { [key: string]: Bencoded } {
  return (
    typeof value === 'object' && value !== null && !Buffer.isBuffer(value) && !Array.isArray(value)
  );
}

/** Lit un fichier `.torrent` (refuse tout ce qui n'en est pas un). */
export function readTorrentFile(data: Buffer): TorrentMeta {
  if (data[0] !== 0x64) throw new TorrentFileError('Ce fichier n’est pas un torrent.');
  const { value, info: range } = decodeBencode(data);
  if (!isDict(value) || !range) throw new TorrentFileError('Torrent sans dictionnaire « info ».');
  const info = value.info;
  if (!isDict(info)) throw new TorrentFileError('Torrent sans dictionnaire « info ».');
  const name = text(info['name.utf-8']) ?? text(info.name);
  if (!name) throw new TorrentFileError('Torrent sans nom.');

  let files: TorrentFileEntry[];
  if (Array.isArray(info.files)) {
    files = info.files.map((entry) => {
      if (!isDict(entry) || typeof entry.length !== 'number') {
        throw new TorrentFileError('Liste de fichiers invalide.');
      }
      const parts = (Array.isArray(entry['path.utf-8']) ? entry['path.utf-8'] : entry.path) ?? [];
      if (!Array.isArray(parts) || parts.length === 0) {
        throw new TorrentFileError('Liste de fichiers invalide.');
      }
      return { path: parts.map((part) => text(part) ?? '').join('/'), size: entry.length };
    });
  } else if (typeof info.length === 'number') {
    files = [{ path: name, size: info.length }];
  } else {
    throw new TorrentFileError('Torrent sans fichier.');
  }
  return {
    infoHash: createHash('sha1').update(data.subarray(range.start, range.end)).digest('hex'),
    name,
    files,
    totalSize: files.reduce((sum, file) => sum + file.size, 0),
    private: info.private === 1,
  };
}

// ---------------------------------------------------------------------------
// Écriture (tests et démonstration : fabriquer un torrent)
// ---------------------------------------------------------------------------

/** Encode une valeur en bencode (clés des dictionnaires triées, comme l'exige le format). */
export function encodeBencode(value: Bencoded | string): Buffer {
  if (typeof value === 'number') return Buffer.from(`i${Math.trunc(value)}e`);
  if (typeof value === 'string') return encodeBencode(Buffer.from(value, 'utf8'));
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`), value]);
  if (Array.isArray(value)) {
    return Buffer.concat([
      Buffer.from('l'),
      ...value.map((item) => encodeBencode(item)),
      Buffer.from('e'),
    ]);
  }
  const keys = Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return Buffer.concat([
    Buffer.from('d'),
    ...keys.flatMap((key) => [encodeBencode(key), encodeBencode(value[key] as Bencoded)]),
    Buffer.from('e'),
  ]);
}

/**
 * Fabrique un `.torrent` (pièces factices : le contenu n'est pas vérifiable) pour les tests et la
 * démonstration. `files` : un fichier seul (nom du torrent), ou plusieurs dans un dossier.
 */
export function buildTorrentFile(input: {
  name: string;
  files?: TorrentFileEntry[];
  size?: number;
  announce?: string;
  private?: boolean;
}): Buffer {
  const pieceLength = 256 * 1024;
  const info: { [key: string]: Bencoded } = {
    name: Buffer.from(input.name),
    'piece length': pieceLength,
    pieces: Buffer.alloc(20),
  };
  if (input.files) {
    info.files = input.files.map((file) => ({
      length: file.size,
      path: file.path.split('/').map((part) => Buffer.from(part)),
    }));
  } else {
    info.length = input.size ?? 0;
  }
  if (input.private) info.private = 1;
  return encodeBencode({
    ...(input.announce ? { announce: Buffer.from(input.announce) } : {}),
    info,
  });
}
