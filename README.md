# Ponto Digital (com digital) - Fortem

Sistema web para registro de ponto no celular com confirmação por **digital do próprio aparelho** e geração de relatório mensal no mesmo formato da planilha.

## O que foi criado
- `index.html` — tela do app (registro, configurações, relatório)
- `style.css` — visual
- `app.js` — lógica (digital/PIN, armazenamento, relatório/PDF)
- `manifest.json` + `sw.js` + `icon.svg` — suporte a instalação (PWA)

## Como usar (recomendado no celular)
1. Publique a pasta `ponto-digital` em um servidor **HTTPS** (ou rode em `localhost`).
   - Exemplo rápido (no PC, se tiver Node): `npx serve .` dentro da pasta, ou qualquer hospedagem HTTPS.
2. Abra o `index.html` no navegador do celular (Chrome/Android).
3. Toque em **Configurações** (ícone de engrenagem):
   - Preencha o **Nome do colaborador** e o **CPF**.
   - Ajuste empresa/CNPJ/endereço se quiser.
   - Toque em **Cadastrar digital** e confirme na biometria do aparelho.
   - (Opcional) Defina um **PIN** como alternativa.
4. Na tela principal, toque em **Entrada / Saída intervalo / Volta intervalo / Saída** e confirme com a digital.
5. Em **Relatório mensal**, selecione a competência e clique em **Gerar PDF / Imprimir**.
   - No Android/Chrome: escolha "Salvar como PDF" na impressora.

## Sobre a "digital"
- O app usa a biometria do aparelho via WebAuthn (`platform authenticator`).
- **Nenhuma imagem de digital é salva** pelo app. O aparelho só devolve uma confirmação segura.
- A digital funciona em contexto seguro (**HTTPS** ou **localhost**) e em aparelhos/navegadores compatíveis.
- Se a digital não estiver disponível, o app permite confirmação por **PIN**.

## Armazenamento e backup
- Os registros ficam salvos **neste aparelho** (localStorage do navegador).
- Limpar dados do navegador/app remove os registros. Faça backup periódico (gerando/salvando os PDFs mensais).

## Observação importante (APK Android)
Este projeto é um **app web (PWA)** pronto para uso no navegador. Para virar um **APK instalável** de fato, é preciso empacotar (por exemplo com Capacitor/Trusted Web Activity) e assinar — isso requer ambiente de build Android (Android Studio/SDK). Se quiser, eu posso preparar o projeto para empacotamento em APK no seu ambiente.

