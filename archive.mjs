import { createReadStream } from 'node:fs';
import { opendir } from 'node:fs/promises';
import path from 'node:path';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

export async function createSourceArchive(sourceDir) {
  const chunks = [];
  const zip = new Zip((error, data) => {
    if (error) throw error;
    chunks.push(data);
  });

  async function readDirectory(directory, prefix) {
    let empty = true;
    for await (const entry of await opendir(directory)) {
      const filename = path.join(directory, entry.name);
      const archiveName = prefix + entry.name;
      if (entry.isDirectory()) {
        empty = false;
        await readDirectory(filename, archiveName + '/');
      } else if (entry.isFile()) {
        empty = false;
        const member = /\.(?:png|jpe?g|pdf|zip|webp|woff2)$/i.test(entry.name)
          ? new ZipPassThrough(archiveName) : new ZipDeflate(archiveName, { level: 1 });
        zip.add(member);
        for await (const chunk of createReadStream(filename)) member.push(chunk);
        member.push(new Uint8Array(), true);
      }
    }
    if (prefix && empty) {
      const directoryEntry = new ZipPassThrough(prefix);
      zip.add(directoryEntry);
      directoryEntry.push(new Uint8Array(), true);
    }
  }

  await readDirectory(sourceDir, '');
  zip.end();
  return Buffer.concat(chunks);
}
