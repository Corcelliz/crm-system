# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e versionamento semântico.

## [1.0.0] - 2026-12-05

### Adicionado
- CRM com login autenticado no servidor, área do colaborador (meu dia, funil com arrastar e soltar, ficha do cliente, tarefas) e área do administrador (visão geral, usuários e permissões, auditoria, exportação).
- Segurança: scrypt, JWT em cookie `httpOnly`, CSRF, bloqueio por tentativas de login, Helmet e auditoria.
- 43 testes automatizados com banco temporário.
- CI no GitHub Actions (ESLint, Prettier e testes), Dependabot, `SECURITY.md`, `CONTRIBUTING.md` e templates.
- Resumo em inglês e badges no README.

### Alterado
- Fim de linha padronizado em LF (`.gitattributes`, `.editorconfig`).
- Código formatado com Prettier.
