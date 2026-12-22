const assert = require('node:assert');
const { classificarAmd, AMD_FRAME_MS } = require('../public/amd.js');

// monta frames: [['fala', ms], ['silencio', ms], ...]
const audio = (...trechos) =>
  trechos.flatMap(([tipo, ms]) => Array(ms / AMD_FRAME_MS).fill(tipo === 'fala' ? 0.1 : 0.001));

assert.strictEqual(classificarAmd(audio(['silencio', 300], ['fala', 600], ['silencio', 800]), 2500), 'HUMANO');
assert.strictEqual(classificarAmd(audio(['fala', 2600]), 2500), 'CAIXA_POSTAL');
// pausas curtas entre palavras da gravação continuam contando como fala contínua
assert.strictEqual(
  classificarAmd(audio(['fala', 900], ['silencio', 200], ['fala', 900], ['silencio', 250], ['fala', 800]), 2500),
  'CAIXA_POSTAL'
);
assert.strictEqual(classificarAmd(audio(['silencio', 2000]), 2500), null);
assert.strictEqual(classificarAmd(audio(['fala', 1000]), 2500), null);
console.log('amd ok');
// antes de atender: toque de chamada (1s on / 4s off) não é caixa postal; mensagem da operadora é
assert.strictEqual(classificarAmd(audio(['fala', 1000], ['silencio', 4000], ['fala', 1000]), 2500, true), null);
assert.strictEqual(classificarAmd(audio(['fala', 1000], ['silencio', 4000], ['fala', 2600]), 2500, true), 'CAIXA_POSTAL');
console.log('amd antes de atender ok');
