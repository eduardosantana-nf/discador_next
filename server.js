require('dotenv').config();
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Upload em memória (ideal para Render)
const upload = multer({ storage: multer.memoryStorage() });

// Armazenamento em memória dos últimos atendimentos recebidos via Webhook
// (Se o Render reiniciar, limpa a lista; suficiente para monitorar em tempo real)
const atendimentosRecentes = [];
const clientesSse = [];

// Variáveis de ambiente (configure no painel do Render)
const SONAX_API_URL = process.env.SONAX_API_URL || 'https://api.sonax.net.br/dbdial_webapi.php';
const SONAX_ID_CLIENTE = process.env.SONAX_ID_CLIENTE || '';
const SONAX_TOKEN = process.env.SONAX_TOKEN || '';
const SONAX_ID_CAMPANHA = process.env.SONAX_ID_CAMPANHA || '';

// Limpa telefone deixando apenas dígitos
function limparTelefone(valor) {
  if (!valor) return '';
  return String(valor).replace(/\D/g, '');
}

// Rota para importar planilha (.xlsx ou .csv)
app.post('/api/importar', upload.single('planilha'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ erro: 'Nenhum arquivo enviado.' });
    }

    const idCampanha = req.body.id_campanha || SONAX_ID_CAMPANHA;
    const modoSimulacao = !SONAX_TOKEN || !SONAX_ID_CLIENTE || !idCampanha;

    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const primeiraAba = workbook.SheetNames[0];
    const linhas = XLSX.utils.sheet_to_json(workbook.Sheets[primeiraAba], { defval: '' });

    if (!linhas.length) {
      return res.status(400).json({ erro: 'A planilha está vazia.' });
    }

    const resultados = [];

    for (const linha of linhas) {
      // Aceita variações comuns de nome de coluna
      const nome =
        linha.Nome || linha.nome || linha.NOME || linha.Cliente || linha.cliente || 'Sem nome';
      const telefoneBruto =
        linha.Telefone || linha.telefone || linha.TELEFONE || linha.Celular || linha.celular || linha.Numero || linha.numero || '';
      const telefone = limparTelefone(telefoneBruto);
      const observacao = linha.Observacao || linha.observacao || linha.CPF || linha.cpf || '';

      if (!telefone || telefone.length < 8) {
        resultados.push({ nome, telefone: telefoneBruto, status: 'ignorado', detalhe: 'Telefone inválido' });
        continue;
      }

      if (modoSimulacao) {
        resultados.push({
          nome,
          telefone,
          status: 'simulado',
          detalhe: 'Configure SONAX_ID_CLIENTE, SONAX_TOKEN e ID da Campanha no Render para enviar de verdade.'
        });
        continue;
      }

      // Envio para a API do Sonax (ajuste os nomes dos parâmetros conforme a documentação exata da sua conta)
      const params = new URLSearchParams({
        id_cliente: SONAX_ID_CLIENTE,
        token: SONAX_TOKEN,
        id_campanha: idCampanha,
        nome: String(nome),
        telefone: telefone,
        observacao: String(observacao)
      });

      const response = await fetch(`${SONAX_API_URL}?${params.toString()}`, {
        method: 'GET'
      });

      const textoResposta = await response.text();

      resultados.push({
        nome,
        telefone,
        status: response.ok ? 'enviado' : 'erro',
        detalhe: textoResposta.slice(0, 120)
      });
    }

    res.json({
      total: linhas.length,
      modoSimulacao,
      resultados
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao processar planilha: ' + err.message });
  }
});

// Rota de Webhook para configurar lá na Fila 715881 do Sonax
// Aceita tanto GET quanto POST
function processarWebhook(req, res) {
  const dados = req.method === 'POST' ? { ...req.query, ...req.body } : req.query;

  const evento = {
    recebidoEm: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
    dados
  };

  atendimentosRecentes.unshift(evento);
  if (atendimentosRecentes.length > 50) atendimentosRecentes.pop();

  // Envia em tempo real para todas as abas abertas
  for (const cliente of clientesSse) {
    cliente.write(`data: ${JSON.stringify(evento)}\n\n`);
  }

  console.log('Webhook Sonax recebido:', dados);
  res.status(200).json({ ok: true });
}

app.get('/webhook/sonax', processarWebhook);
app.post('/webhook/sonax', processarWebhook);

// Histórico inicial dos webhooks
app.get('/api/atendimentos', (req, res) => {
  res.json(atendimentosRecentes);
});

// Stream SSE para atualizar a tela automaticamente quando alguém atender
app.get('/api/eventos', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  clientesSse.push(res);
  req.on('close', () => {
    const idx = clientesSse.indexOf(res);
    if (idx !== -1) clientesSse.splice(idx, 1);
  });
});

app.listen(PORT, () => {
  console.log(`Servidor rodando na porta ${PORT}`);
});