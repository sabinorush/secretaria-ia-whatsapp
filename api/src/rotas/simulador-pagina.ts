/** Página estática do chat de teste (simulador). Sem dependências externas. */
export const PAGINA_SIMULADOR = /* html */ `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Simulador WhatsApp - Clínica Demo Sorriso</title>
<style>
  :root {
    --verde: #075e54; --verde-claro: #25d366; --balao-paciente: #d9fdd3; --balao-bot: #ffffff;
    --balao-humano: #fff3c4; --fundo: #efeae2; --texto: #111b21; --suave: #667781;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #d1d7db; color: var(--texto);
         min-height: 100vh; display: flex; align-items: center; justify-content: center; }
  .app { width: 100%; max-width: 480px; height: 100vh; max-height: 860px; display: flex; flex-direction: column;
         background: var(--fundo); box-shadow: 0 6px 30px rgba(0,0,0,.25); }
  header { background: var(--verde); color: #fff; padding: 12px 16px; display: flex; align-items: center; gap: 12px; }
  .avatar { width: 40px; height: 40px; border-radius: 50%; background: var(--verde-claro); display: grid; place-items: center; font-size: 20px; }
  header h1 { font-size: 16px; margin: 0; font-weight: 600; }
  header small { opacity: .8; font-size: 12px; }
  .identidade { display: flex; gap: 8px; padding: 8px 12px; background: #f0f2f5; border-bottom: 1px solid #d1d7db; }
  .identidade input { flex: 1; min-width: 0; padding: 7px 10px; border: 1px solid #d1d7db; border-radius: 8px; font-size: 13px; background: #fff; }
  #mensagens { flex: 1; overflow-y: auto; padding: 14px 12px; display: flex; flex-direction: column; gap: 6px;
               background-image: radial-gradient(rgba(0,0,0,.035) 1px, transparent 1px); background-size: 14px 14px; }
  .vazio { margin: auto; color: var(--suave); font-size: 14px; text-align: center; padding: 0 24px; }
  .linha { display: flex; flex-direction: column; max-width: 82%; }
  .linha.paciente { align-self: flex-end; align-items: flex-end; }
  .linha.bot, .linha.humano { align-self: flex-start; align-items: flex-start; }
  .autor { font-size: 11px; font-weight: 600; margin: 0 6px 2px; color: var(--suave); }
  .linha.bot .autor { color: var(--verde); }
  .linha.humano .autor { color: #a16207; }
  .balao { padding: 7px 10px 5px; border-radius: 10px; box-shadow: 0 1px 1px rgba(0,0,0,.13); white-space: pre-wrap; word-break: break-word; font-size: 14.5px; line-height: 1.35; }
  .paciente .balao { background: var(--balao-paciente); border-top-right-radius: 2px; }
  .bot .balao { background: var(--balao-bot); border-top-left-radius: 2px; }
  .humano .balao { background: var(--balao-humano); border-top-left-radius: 2px; }
  .meta { display: block; text-align: right; font-size: 10.5px; color: var(--suave); margin-top: 2px; }
  .meta .lido { color: #53bdeb; }
  .digitando { align-self: flex-start; font-size: 12.5px; color: var(--suave); font-style: italic; padding: 2px 8px; }
  .digitando::after { content: ""; animation: pontos 1.2s steps(4, end) infinite; }
  @keyframes pontos { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75%, 100% { content: "..."; } }
  form { display: flex; gap: 8px; padding: 10px 12px; background: #f0f2f5; }
  form input { flex: 1; min-width: 0; padding: 11px 14px; border: none; border-radius: 22px; font-size: 15px; outline: none; background: #fff; }
  form button { width: 44px; height: 44px; border: none; border-radius: 50%; background: var(--verde); color: #fff; font-size: 18px; cursor: pointer; }
  form button:disabled { opacity: .5; cursor: default; }
  .aviso { background: #fff3c4; color: #7a5b00; font-size: 12px; text-align: center; padding: 6px 12px; display: none; }
  .aviso.visivel { display: block; }
</style>
</head>
<body>
<div class="app">
  <header>
    <div class="avatar">🦷</div>
    <div><h1>Clínica Demo Sorriso</h1><small>Simulador do WhatsApp (sem Meta)</small></div>
  </header>
  <div class="identidade">
    <input id="telefone" placeholder="Telefone (ex.: 5511999990001)" inputmode="tel" autocomplete="off">
    <input id="nome" placeholder="Seu nome (opcional)" autocomplete="off">
  </div>
  <div class="aviso" id="aviso"></div>
  <div id="mensagens"><div class="vazio">Informe um telefone e envie uma mensagem para começar a conversa como paciente.</div></div>
  <form id="form" autocomplete="off">
    <input id="texto" placeholder="Digite uma mensagem" maxlength="4000" autofocus>
    <button id="enviar" type="submit" title="Enviar">&#10148;</button>
  </form>
</div>
<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var elMsgs = $('mensagens'), elTel = $('telefone'), elNome = $('nome'), elTexto = $('texto'), elAviso = $('aviso'), btn = $('enviar');
  var ROTULO = { paciente: 'Você (paciente)', bot: 'Secretária IA (bot)', humano: 'Recepção (humano)' };
  var ultimaAssinatura = '';

  function guardar(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function ler(k, padrao) { try { return localStorage.getItem(k) || padrao; } catch (e) { return padrao; } }
  elTel.value = ler('sim_telefone', '5511999990001');
  elNome.value = ler('sim_nome', '');
  elTel.addEventListener('change', function () { guardar('sim_telefone', elTel.value); ultimaAssinatura = ''; carregar(); });
  elNome.addEventListener('change', function () { guardar('sim_nome', elNome.value); });

  function telefone() { return elTel.value.replace(/\\D/g, ''); }
  function hora(iso) { return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }
  function mostrarAviso(t) { elAviso.textContent = t || ''; elAviso.classList.toggle('visivel', !!t); }

  function renderizar(dados) {
    var msgs = dados.mensagens;
    var assinatura = JSON.stringify([dados.modo, msgs.map(function (m) { return [m.id, m.processada]; })]);
    if (assinatura === ultimaAssinatura) return;
    ultimaAssinatura = assinatura;
    var perto = elMsgs.scrollHeight - elMsgs.scrollTop - elMsgs.clientHeight < 80;
    elMsgs.textContent = '';
    if (!msgs.length) {
      var v = document.createElement('div'); v.className = 'vazio';
      v.textContent = 'Nenhuma mensagem ainda. Envie a primeira como paciente.'; elMsgs.appendChild(v); return;
    }
    msgs.forEach(function (m) {
      var linha = document.createElement('div'); linha.className = 'linha ' + m.autor;
      var autor = document.createElement('span'); autor.className = 'autor'; autor.textContent = ROTULO[m.autor] || m.autor;
      var balao = document.createElement('div'); balao.className = 'balao';
      balao.appendChild(document.createTextNode(m.conteudo));
      var meta = document.createElement('span'); meta.className = 'meta';
      meta.textContent = hora(m.criado_em);
      if (m.autor === 'paciente') {
        var tick = document.createElement('span'); tick.className = m.processada ? 'lido' : '';
        tick.textContent = m.processada ? ' ✓✓' : ' ✓'; tick.title = m.processada ? 'Processada pelo agente' : 'Aguardando o agente';
        meta.appendChild(tick);
      }
      balao.appendChild(meta);
      if (m.botoes && m.botoes.length) {
        var caixa = document.createElement('div'); caixa.style.cssText = 'margin-top:6px;display:flex;gap:6px;flex-wrap:wrap';
        m.botoes.forEach(function (b) {
          var bt = document.createElement('button'); bt.type = 'button'; bt.textContent = b.titulo;
          bt.style.cssText = 'border:1px solid #00a884;background:#fff;color:#00a884;border-radius:16px;padding:4px 12px;cursor:pointer';
          bt.addEventListener('click', function () {
            fetch('/simulador/mensagens', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ telefone: telefone(), nome: elNome.value.trim() || undefined, botaoId: b.id })
            }).then(carregar);
          });
          caixa.appendChild(bt);
        });
        balao.appendChild(caixa);
      }
      linha.appendChild(autor); linha.appendChild(balao); elMsgs.appendChild(linha);
    });
    var ultima = msgs[msgs.length - 1];
    if (dados.modo === 'bot' && ultima.autor === 'paciente') {
      var d = document.createElement('div'); d.className = 'digitando'; d.textContent = 'Secretária IA está digitando';
      elMsgs.appendChild(d);
    }
    if (dados.modo === 'humano') mostrarAviso('Conversa em atendimento humano: o bot está pausado.'); else mostrarAviso('');
    if (perto) elMsgs.scrollTop = elMsgs.scrollHeight;
  }

  function carregar() {
    var tel = telefone();
    if (tel.length < 8) return Promise.resolve();
    return fetch('/simulador/conversas/' + tel + '/mensagens')
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (dados) { mostrarAviso(dados.modo === 'humano' ? 'Conversa em atendimento humano: o bot está pausado.' : ''); renderizar(dados); })
      .catch(function () { mostrarAviso('Sem conexão com a API...'); });
  }

  $('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var texto = elTexto.value.trim(); var tel = telefone();
    if (!texto) return;
    if (tel.length < 8) { mostrarAviso('Informe um telefone válido (8 a 15 dígitos).'); elTel.focus(); return; }
    guardar('sim_telefone', elTel.value); guardar('sim_nome', elNome.value);
    btn.disabled = true;
    fetch('/simulador/mensagens', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telefone: tel, nome: elNome.value.trim() || undefined, texto: texto })
    }).then(function (r) { if (!r.ok) throw new Error(r.status); elTexto.value = ''; mostrarAviso(''); return carregar(); })
      .catch(function () { mostrarAviso('Não foi possível enviar a mensagem.'); })
      .then(function () { btn.disabled = false; elTexto.focus(); elMsgs.scrollTop = elMsgs.scrollHeight; });
  });

  carregar();
  setInterval(carregar, 1500);
})();
</script>
</body>
</html>
`;
