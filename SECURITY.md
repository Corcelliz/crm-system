# Política de segurança

O CRM System é um projeto de estudo e portfólio, mantido por uma pessoa só. Mesmo assim, segredos e dados pessoais merecem
cuidado.

## Como relatar uma vulnerabilidade

Use o **relato privado de vulnerabilidades do GitHub**: aba **Security** do repositório → **Report a vulnerability**.
Por favor, **não abra uma issue pública** com detalhes de uma falha de segurança.

## O que nunca deve ir para o repositório

- Arquivos `.env`, o segredo de sessão (`data/jwt-secret.key`) e o banco SQLite (`data/`): todos estão no `.gitignore`.
- Senhas reais de qualquer pessoa. As credenciais de demonstração do README valem só para a base fictícia gerada por `npm run seed`.
- Dados reais de clientes. A base de demonstração é 100% fictícia.

Se algo assim vazar: troque ou revogue a credencial na hora e avise pelo relato privado acima.

## Versões suportadas

Só a versão mais recente da branch `main`.
