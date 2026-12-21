// Rigenera le icone (web e iOS) da icons/src/*.svg. Usa resvg, già installato per il connettore in mcp/.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { Resvg } = createRequire(import.meta.url)('../mcp/node_modules/@resvg/resvg-js');
const png = (svg, w) => new Resvg(readFileSync(svg, 'utf8'), { fitTo: { mode: 'width', value: w } }).render().asPng();
const ios = 'ios/App/App/Assets.xcassets';
writeFileSync(`${ios}/AppIcon.appiconset/AppIcon-512@2x.png`, png('icons/src/icon.svg', 1024));
for (const w of [180, 192, 512]) writeFileSync(`icons/icon-${w}.png`, png('icons/src/icon.svg', w));
const splash = png('icons/src/splash.svg', 2732);
for (const n of ['', '-1', '-2']) writeFileSync(`${ios}/Splash.imageset/splash-2732x2732${n}.png`, splash);
console.log('icone rigenerate');
