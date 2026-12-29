const RAMAIS_POR_EMAIL = {
  'leticia.garcia@nextfit.com.br': {
    nome: 'Leticia Garcia',
    ramal: '11000010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b4414d3f1f01944d4fd1fafd9c789b85dd6cea091659b6148369a6fbbb50f1be7bbad4b67c038ce95bd6f3c18a3eebdbd854f242b0d3c5838b68a2b3d116ef3e570&dataClient=87561'
  },
  'joaopedro.bittencourt@nextfit.com.br': {
    nome: 'João Pedro',
    ramal: '13900010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b44df3adafe6cad3f69acfac8546afb10b27458fd955b95482739259551877218bbb485412c93d59e809515e44d077a9a56b726bd3b8c7975da2caac5e9e799a4b9&dataClient=87561'
  },
  'aliene.correa@nextfit.com.br': {
    nome: 'Aliene Corrêa',
    ramal: '13600010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b442c741a94e64ed6131651eda60ac2fc8bc0d4ae42d5845539c2bc5cb3680b4ce6bc42efbe6b940a073d55400ac00080a975ac440e990ad7310221c6e0d01334cc&dataClient=87561'
  },
  'leticia.bombazar@nextfit.com.br': {
    nome: 'Leticia Bombazar',
    ramal: '11200010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b445bf1174cf84b49ea6291642a78b1194462a7cf4c20ca07ea2ee228411623f14aeacb37b93fa6976ed1b44bd65193b535699cb24dd8ad24c0d8d1fb3d96f2ca1b&dataClient=87561'
  },
  'karoline.patricio@nextfit.com.br': {
    nome: 'Karoline Patricio',
    ramal: '10400010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b44ac3c7852eab4a964a85fdf9d04631e5b45036d811d61aae828becb5f3c98718faba7ac7c6df59765e53f4eb2f3158bbef65d28e4245b83b4f724db8dd87d7dcf&dataClient=87561'
  },
  'gabriel.rocha@nextfit.com.br': {
    nome: 'Gabriel Rocha',
    ramal: '10100010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b447cbfd1ea87f3fe68d3864b5a1912b23b2c110b15fad3d2bf0f52f402784d82429f7f22fe894df22ef6e39b2f9214863f77b549bc866f6c906775dc864e50d64c&dataClient=87561'
  },
  'cecilia.rufino@nextfit.com.br': {
    nome: 'Cecilia Rufino',
    ramal: '14100010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b440fefe16eb3739c3b8a3e4efbaa81c79600c02f1373ae72f5150a6ec57018cecf4d78540bbb28283803de7dbd112d235540015848b22ada36b3898e5dfcca5841&dataClient=87561'
  },
  'rodrigo.gomes@nextfit.com.br': {
    nome: 'Rodrigo Gomes Marcelo',
    ramal: '14300010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b44a94e1b63dbc1d6323ed69cdbe7dbb26064ba971d13e3f412d4680db6a9566c21cc80d11ad4f1104984993c3e594ee04019947e721056e1b51c6931da204fef2e&dataClient=87561'
  },
  'eduardo.santana@nextfit.com.br': {
    nome: 'Eduardo Santana',
    ramal: '13400010095',
    widgetSrc: 'https://webphone2.sonax.cloud/widget?data=f5a69265f3a299df3c8a4458c30ac476804a71ef0a8b4f305e7c4ab45a2e2b445df0e97f95d63360db93f3facd217f0c8430d07bba71fd69dd7bf90b59aac428ab812a7870c9e49e0e574a75ab13d60b03b92a269a1805bf7f4242401d45be02&dataClient=87561'
  },
  'richard.santana@nextfit.com.br': {
    nome: 'Richard Santana',
    ramal: 'Sem ramal',
    widgetSrc: ''
  }
};

function getRamalPorEmail(email) {
  const key = String(email || '').trim().toLowerCase();
  return RAMAIS_POR_EMAIL[key] || null;
}

module.exports = {
  RAMAIS_POR_EMAIL,
  getRamalPorEmail
};