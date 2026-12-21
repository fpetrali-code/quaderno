// Collega il connettore al tuo account GrafiteNote: chiede email e password una volta e salva solo la sessione.
// Uso: node login.mjs        Per scollegare: node login.mjs esci
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { sb } from './client.mjs';

if (process.argv[2] === 'esci') {
  await sb.auth.signOut();
  console.log('Connettore scollegato.');
  process.exit(0);
}

const rl = createInterface({ input: stdin, output: stdout });
const email = (await rl.question('Email dell\'account GrafiteNote: ')).trim();
// la password non viene mostrata mentre la scrivi
const write = rl._writeToOutput;
rl._writeToOutput = s => write.call(rl, s.includes('Password') ? s : '');
const password = await rl.question('Password: ');
rl._writeToOutput = write;
rl.close();
stdout.write('\n');

const { data, error } = await sb.auth.signInWithPassword({ email, password });
if (error) { console.error('Accesso non riuscito: ' + error.message); process.exit(1); }
console.log(`Collegato come ${data.user.email}. Ora Claude può usare i tuoi quaderni.`);
process.exit(0);
