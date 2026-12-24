// Backup nell'iCloud Drive del dispositivo, tramite l'app iPad. Stessa forma dei servizi in drive.js: list, put, read.
import { base64Of } from './ui.js';

const native = (method, data = {}) => window.Capacitor.nativePromise('Quaderno', method, data);
const CHUNK_BYTES = 3 * 1024 * 1024; // il passaggio all'app è in base64: a pezzi non serve tenere in memoria tutto il quaderno

export const check = () => native('icloudCheck');

export const icloud = {
  async list() {
    return (await native('icloudList')).files.map(f => ({ id: f.name, ...f }));
  },
  async put(old, name, blob) {
    const upload = crypto.randomUUID();
    for (let at = 0; at < blob.size; at += CHUNK_BYTES) {
      await native('icloudAppend', { upload, data: await base64Of(blob.slice(at, at + CHUNK_BYTES)) });
    }
    await native('icloudCommit', { upload, name, ...(old && { previous: old.name }) });
  },
  async read(f) {
    const { path } = await native('icloudRead', { name: f.name });
    const blob = await (await fetch(window.Capacitor.convertFileSrc(path))).blob();
    if (blob.size !== f.size && f.size) throw new Error('la copia non si è letta per intero, riprova');
    return blob;
  },
};
