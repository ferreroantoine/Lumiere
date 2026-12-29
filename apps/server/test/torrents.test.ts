import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { upsertIni } from '../src/modules/torrents/managed-qbittorrent';
import { mapPath, stateOf } from '../src/modules/torrents/qbittorrent.engine';
import {
  TorrentFileError,
  buildTorrentFile,
  encodeBencode,
  readTorrentFile,
} from '../src/modules/torrents/torrent-file';
import {
  parseTorrentRemotePath,
  torrentLibraryPrefix,
  torrentRemotePath,
} from '../src/modules/downloads/torrent-transfer';

describe('fichier .torrent', () => {
  it('lit un torrent d’un seul fichier : nom, taille, empreinte du dictionnaire info', () => {
    const data = buildTorrentFile({
      name: 'Dune.2021.1080p.mkv',
      size: 123456789,
      announce: 'https://tracker.test/announce/passkey',
      private: true,
    });
    const meta = readTorrentFile(data);
    const info = encodeBencode({
      length: 123456789,
      name: Buffer.from('Dune.2021.1080p.mkv'),
      'piece length': 256 * 1024,
      pieces: Buffer.alloc(20),
      private: 1,
    });
    expect(meta).toEqual({
      infoHash: createHash('sha1').update(info).digest('hex'),
      name: 'Dune.2021.1080p.mkv',
      files: [{ path: 'Dune.2021.1080p.mkv', size: 123456789 }],
      totalSize: 123456789,
      private: true,
    });
  });

  it('lit un torrent de plusieurs fichiers (chemins dans le dossier du torrent)', () => {
    const meta = readTorrentFile(
      buildTorrentFile({
        name: 'Serie.S01',
        files: [
          { path: 'Serie.S01E01.mkv', size: 10 },
          { path: 'Extras/Making.Of.mkv', size: 5 },
        ],
      }),
    );
    expect(meta.files).toEqual([
      { path: 'Serie.S01E01.mkv', size: 10 },
      { path: 'Extras/Making.Of.mkv', size: 5 },
    ]);
    expect(meta.totalSize).toBe(15);
    expect(meta.private).toBe(false);
  });

  it('refuse ce qui n’est pas un torrent (page HTML, erreur XML, données tronquées)', () => {
    expect(() => readTorrentFile(Buffer.from('<html>connexion</html>'))).toThrow(TorrentFileError);
    expect(() => readTorrentFile(Buffer.from('<error code="100" />'))).toThrow(TorrentFileError);
    const data = buildTorrentFile({ name: 'x', size: 1 });
    expect(() => readTorrentFile(data.subarray(0, data.length - 3))).toThrow(TorrentFileError);
    expect(() => readTorrentFile(Buffer.from('d4:infoi1ee'))).toThrow(TorrentFileError);
  });
});

describe('chemins des téléchargements par torrent', () => {
  const hash = 'ab'.repeat(20);

  it('donne un chemin virtuel stable, relu ensuite', () => {
    const remote = torrentRemotePath('c411', hash.toUpperCase(), 'Dune / 2021');
    expect(remote).toBe(`/@torrent/c411/${hash}/Dune - 2021`);
    expect(parseTorrentRemotePath(remote)).toEqual({ source: 'c411', hash });
    expect(torrentLibraryPrefix(remote)).toBe(`/@torrent/c411/${hash}/`);
    expect(parseTorrentRemotePath('/@stremio/movie/tt1/x.mkv')).toBeNull();
  });
});

describe('qBittorrent', () => {
  it('traduit ses états', () => {
    expect(stateOf('downloading', 0.3)).toBe('downloading');
    expect(stateOf('stalledDL', 0.3)).toBe('stalled');
    expect(stateOf('metaDL', 0)).toBe('metadata');
    expect(stateOf('stoppedDL', 0.3)).toBe('paused');
    expect(stateOf('pausedDL', 0.3)).toBe('paused');
    expect(stateOf('stalledUP', 1)).toBe('seeding');
    expect(stateOf('stoppedUP', 1)).toBe('completed');
    expect(stateOf('moving', 1)).toBe('moving');
    expect(stateOf('missingFiles', 1)).toBe('failed');
  });

  it('traduit les chemins quand il voit la bibliothèque ailleurs', () => {
    const docker = { lumiere: '/media', engine: 'D:\\Lumiere\\media' };
    expect(mapPath('/media/Films/Dune (2021)', docker, 'toEngine')).toBe(
      'D:\\Lumiere\\media\\Films\\Dune (2021)',
    );
    expect(mapPath('d:\\lumiere\\media\\Films\\Dune (2021)', docker, 'toLumiere')).toBe(
      '/media/Films/Dune (2021)',
    );
    expect(mapPath('/autre/Films', docker, 'toEngine')).toBe('/autre/Films');
    expect(mapPath('/mediatheque/x', docker, 'toEngine')).toBe('/mediatheque/x');
    expect(mapPath('/media/x', null, 'toEngine')).toBe('/media/x');
    const linux = { lumiere: '/media', engine: '/downloads/lumiere/' };
    expect(mapPath('/media/Séries/X/Saison 01', linux, 'toEngine')).toBe(
      '/downloads/lumiere/Séries/X/Saison 01',
    );
  });

  it('écrit sa configuration en gardant le reste du fichier', () => {
    let text = '[Preferences]\nWebUI\\Port=8080\nGeneral\\Locale=en\n\n[Other]\nA=1\n';
    text = upsertIni(text, 'Preferences', 'WebUI\\Port', '8999');
    text = upsertIni(text, 'Preferences', 'WebUI\\LocalHostAuth', 'false');
    text = upsertIni(text, 'LegalNotice', 'Accepted', 'true');
    expect(text).toBe(
      '[Preferences]\nWebUI\\Port=8999\nGeneral\\Locale=en\nWebUI\\LocalHostAuth=false\n\n' +
        '[Other]\nA=1\n\n[LegalNotice]\nAccepted=true\n',
    );
    expect(upsertIni('', 'A', 'b', 'c')).toBe('[A]\nb=c\n');
  });
});
