// Copia in www/ i file dell'app web, così Capacitor li impacchetta nell'app iOS.
// Il service worker resta fuori: nell'app i file sono già sul dispositivo.
import { cpSync, rmSync } from 'node:fs';
const FILES = ['index.html', 'style.css', 'config.js', 'manifest.webmanifest', 'js', 'vendor', 'icons'];
rmSync('www', { recursive: true, force: true });
for (const f of FILES) cpSync(f, `www/${f}`, { recursive: true });
console.log('www pronto:', FILES.join(', '));
