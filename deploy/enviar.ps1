#Requires -Version 7
<#
.SYNOPSIS
  Empacota o código, envia para a VPS por ssh/scp e roda o deploy/subir.sh remoto.
.EXAMPLE
  pwsh deploy/enviar.ps1 -Servidor 203.0.113.10
  pwsh deploy/enviar.ps1 -Servidor 203.0.113.10 -Chave ~/.ssh/id_ed25519 -ConstruirLocal
.NOTES
  Nunca envia o .env local nem credenciais. O .env de produção é criado na VPS (ver README, seção Deploy).
  -ConstruirLocal: constrói as 3 imagens nesta máquina e as envia com docker save/load
  (para VPS com pouca RAM; o build na VPS pede ~2 GB livres).
#>
param(
  [Parameter(Mandatory)][string]$Servidor,
  [string]$Usuario = 'root',
  [string]$Chave = '',
  [string]$Destino = '/opt/clinica-case/app',
  [switch]$ConstruirLocal
)
$ErrorActionPreference = 'Stop'

$raiz = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$alvo = "$Usuario@$Servidor"
$optSsh = @('-o', 'StrictHostKeyChecking=accept-new')
if ($Chave) { $optSsh += @('-i', $Chave) }

function Invoke-Nativo {
  param([string]$Comando, [string[]]$Argumentos)
  & $Comando @Argumentos
  if ($LASTEXITCODE -ne 0) { throw "Falhou: $Comando $($Argumentos -join ' ') (código $LASTEXITCODE)" }
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) "clinica-case-envio-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  # 1. Pacote do código-fonte (exclusões: dependências, builds, segredos, logs)
  $pacote = Join-Path $tmp 'codigo.tar.gz'
  $excluir = @(
    'node_modules', '.next', 'dist', '.venv', '__pycache__', '.pytest_cache', '.ruff_cache', 'coverage', '.cache',
    '.git', '.env', '.env.[!p]*', 'secrets', '*.log', 'backups',
    'clinica-case-*.json', '*credenciais*.json', 'google*.json', 'service-account*.json', '*-key.json'
  )
  $argsTar = @('-czf', $pacote)
  foreach ($e in $excluir) { $argsTar += "--exclude=$e" }
  $argsTar += @('-C', $raiz, '.')
  Write-Host '==> Empacotando o código'
  Invoke-Nativo 'tar' $argsTar
  Write-Host ("    {0:N1} MB" -f ((Get-Item $pacote).Length / 1MB))

  # 2. Envio e extração (preserva .env e backups/ da VPS; troca só as pastas de código)
  Write-Host "==> Enviando para $alvo`:$Destino"
  Invoke-Nativo 'ssh' ($optSsh + @($alvo, "mkdir -p $Destino"))
  Invoke-Nativo 'scp' ($optSsh + @($pacote, "${alvo}:/tmp/clinica-codigo.tar.gz"))
  $extrair = "cd $Destino && rm -rf api agent painel docs deploy && tar -xzf /tmp/clinica-codigo.tar.gz && rm -f /tmp/clinica-codigo.tar.gz && chmod +x deploy/*.sh"
  Invoke-Nativo 'ssh' ($optSsh + @($alvo, $extrair))

  # 3. (opcional) imagens construídas aqui
  $envRemoto = ''
  if ($ConstruirLocal) {
    Write-Host '==> Construindo as imagens localmente'
    # O build não usa os valores; o compose só exige que as variáveis obrigatórias existam
    $envFalso = Join-Path $tmp 'build.env'
    @('POSTGRES_PASSWORD=x', 'INTERNAL_TOKEN=xxxxxxxx', 'SESSAO_SEGREDO=x', 'ADMIN_EMAIL=x@x', 'ADMIN_SENHA=x', 'DOMINIO=x') | Set-Content $envFalso
    Push-Location $raiz
    try {
      Invoke-Nativo 'docker' @('compose', '-f', 'docker-compose.prod.yml', '--env-file', $envFalso, 'build')
    } finally { Pop-Location }
    $imagens = Join-Path $tmp 'imagens.tar'
    Invoke-Nativo 'docker' @('save', '-o', $imagens, 'clinica-case-api:prod', 'clinica-case-agent:prod', 'clinica-case-painel:prod')
    Write-Host ("==> Enviando imagens ({0:N0} MB)" -f ((Get-Item $imagens).Length / 1MB))
    Invoke-Nativo 'scp' ($optSsh + @($imagens, "${alvo}:/tmp/clinica-imagens.tar"))
    Invoke-Nativo 'ssh' ($optSsh + @($alvo, 'docker load -i /tmp/clinica-imagens.tar && rm -f /tmp/clinica-imagens.tar'))
    $envRemoto = 'SEM_BUILD=1 '
  }

  # 4. Subir (o subir.sh valida o .env da VPS)
  Write-Host '==> Rodando deploy/subir.sh na VPS'
  Invoke-Nativo 'ssh' ($optSsh + @('-t', $alvo, "cd $Destino && ${envRemoto}bash deploy/subir.sh"))
}
finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
